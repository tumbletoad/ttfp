// Drives the tiles, the settings and the keys of dist/index.html in headless Chrome the way
// a mouse, a finger, a keyboard and a remote would, and says what did not behave.
//
//   node tools/controls.mjs [--shots DIR] [--only NAME]

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { opt, withChrome } from './chrome.mjs';

const shots = opt('shots'), only = opt('only');
if (shots) mkdirSync(shots, { recursive: true });

await withChrome({}, async (browser, origin) => {
  // Manual tending on bare coals, so only the checks add wood.
  async function open(width, height, { touch = false, store = {}, reduced = false } = {}) {
    const context = await browser.newContext({
      viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: reduced ? 'reduce' : 'no-preference',
    });
    context.setDefaultTimeout(4000);
    await context.addInitScript(s => { localStorage['ttfp-web'] ??= s; }, JSON.stringify({ quality: 'low', tending: { autoFeed: false }, ...store }));
    const page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(origin);
    await page.waitForFunction(() => window.ttfp?.ready, null, { timeout: 30000 });
    const has = (name) => page.evaluate(c => document.body.classList.contains(c), name);
    const until = (what, name, value) => page.waitForFunction(([c, v]) => document.body.classList.contains(c) === v, [name, value])
      .catch(() => assert.fail(`${what}: expected ${value ? '' : 'no '}"${name}"`));
    return {
      page, errors, has,
      shown: (what) => until(what, 'tools', true),
      hidden: (what) => until(what, 'tools', false),
      pressed: () => page.evaluate(() => [...document.querySelectorAll('.tile[aria-pressed=true]')].map(t => t.dataset.tool ?? t.dataset.piece ?? t.id).join()),
      focus: () => page.evaluate(() => { const e = document.activeElement; return e.dataset.tool ?? e.dataset.piece ?? (e.id || e.tagName); }),
      // Leaving the page saves the pile, which is how a reload gets it back.
      wood: () => page.evaluate(() => {
        dispatchEvent(new Event('pagehide'));
        return JSON.parse(sessionStorage['ttfp-web-fire']).fire.scene.logs.length;
      }),
      async embers() {
        await page.keyboard.press('h');
        await page.click('#embers');
      },
      shot: async (name) => { if (shots) await page.screenshot({ path: join(shots, name + '.png') }); },
      close: () => context.close(),
    };
  }
  const settle = (page, ms = 350) => page.waitForTimeout(ms);
  /** The meter draws its figures in the first 300 of its 380 pixels. Every visible control lies in the window, is 44 px or more and covers no other. */
  const clear = async ({ page }, what) => {
    await settle(page);
    const boxes = await page.evaluate(() => [...document.querySelectorAll('.tile, #meter:not([hidden]), #held:not([hidden]), #thermo:not([hidden]) #thermo-read')]
      .filter(e => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .map(e => { const { left, top, right, bottom } = e.getBoundingClientRect(); return { id: e.dataset.tool ?? e.dataset.piece ?? e.id, tile: e.matches('.tile'), left, top, right: e.id === 'meter' ? left + (right - left) * 300 / 380 : right, bottom }; }));
    const size = page.viewportSize();
    for (const [i, a] of boxes.entries()) {
      assert.ok(a.left >= -0.5 && a.top >= -0.5 && a.right <= size.width + 0.5 && a.bottom <= size.height + 0.5, `${what}: ${a.id} leaves the window`);
      if (a.tile) assert.ok(a.right - a.left >= 43.9 && a.bottom - a.top >= 43.9, `${what}: ${a.id} is small`);
      for (const b of boxes.slice(i + 1)) {
        assert.ok(a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5, `${what}: ${a.id} covers ${b.id}`);
      }
    }
    return boxes.filter(b => b.tile).length;
  };

  const checks = {
    async mouse() {
      const f = await open(1280, 800), { page } = f, { mouse, keyboard } = page;
      await f.embers();
      await mouse.move(640, 500);
      await mouse.move(645, 500);
      assert.ok(await f.has('controls') && !await f.has('tools'), 'moving low shows only the cue');
      await mouse.move(645, 150);
      await f.shown('entering the top fifth');
      await mouse.move(645, 200);
      await f.hidden('leaving the top fifth');
      for (const [tile, id] of [['[data-tool=water]', 'water'], ['[data-tool=chop]', 'chop'], ['[data-piece=twig]', 'twig'], ['#probe', 'probe']]) {
        await mouse.move(640, 100);
        await settle(page);
        await page.click(tile);
        assert.equal(await f.pressed(), id);
await page.waitForFunction(() => { const e = document.querySelector('#held'); return e.hidden || getComputedStyle(e).opacity === '0'; })
          .catch(() => assert.fail('the cue repeats a tile in sight'));
        await mouse.move(640, 300);
        await f.hidden(`leaving after choosing ${id}`);
        await keyboard.press('Shift');
        await settle(page, 50);
        assert.ok(!await f.has('tools'), `a key after choosing ${id} keeps the tiles away`);
      }
      // The same tile puts its tool away.
      await mouse.move(640, 100);
      await settle(page);
      await page.click('[data-tool=fuel]');
      assert.equal(await f.pressed(), 'fuel');
      await page.click('[data-tool=fuel]');
      assert.equal(await f.pressed(), '');
      // A press that slips off a tile leaves nothing behind.
      await page.hover('[data-tool=water]');
      await mouse.down();
      await mouse.move(640, 400);
      await mouse.up();
      await f.hidden('a press that slipped off');
      assert.equal(await f.pressed(), '');
      // Drag a piece from its tile, then back out over Remove.
      const at = async (sel) => { const b = await page.locator(sel).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
      await mouse.move(640, 100);
      await settle(page);
      const log = await at('[data-piece=log]'), bin = await at('#sweep');
      const drag = async (from, ...to) => {
        await mouse.move(...from);
        await settle(page, 60);
        await mouse.down();
        for (const p of to) await mouse.move(...p, { steps: 12 });
        await settle(page, 120);
        await mouse.up();
        await settle(page, 60);
      };
      assert.equal(await f.wood(), 0);
      await drag(log, [640, 560]);
      assert.equal(await f.wood(), 1, 'a log dragged from its tile');
      assert.equal(await f.pressed(), '');
      await settle(page, 900);
      const find = async () => {
        for (let y = 780; y > 300; y -= 12) {
          await mouse.move(640, y);
          await settle(page, 40);
          if (await page.evaluate(() => document.querySelector('canvas').classList.contains('pick'))) return [640, y - 8];
        }
        assert.fail('no log to pick up');
      };
      let spot = await find();
      await mouse.move(...spot);
      await mouse.down();
      await mouse.move(640, 300, { steps: 10 });
      await settle(page);
      assert.equal(await clear(f, 'carrying'), 1, 'only Remove shows while you carry');
      await f.shot('carrying');
      // Across the tile and on without letting go.
      await mouse.move(...bin, { steps: 10 });
      await settle(page, 100);
      assert.ok(await page.evaluate(() => document.querySelector('#sweep').classList.contains('target')));
      await mouse.move(640, 560, { steps: 10 });
      await settle(page, 100);
      await mouse.up();
      await settle(page, 1200);
      assert.equal(await f.wood(), 1, 'crossing Remove keeps the log');
      spot = await find();
      await drag(spot, [bin[0], 300], bin);
      assert.equal(await f.wood(), 0, 'dropping on Remove takes it');
      // A stroke into the top is not interrupted.
      await keyboard.press('7');
      await mouse.move(640, 400);
      await mouse.down();
      await mouse.move(640, 60, { steps: 5 });
      assert.ok(!await f.has('tools'), 'a stroke keeps the tiles away');
      await mouse.up();
      return f;
    },
    async keys() {
      const f = await open(1280, 800), { page } = f, { keyboard } = page;
      await f.embers();
      for (const [keys, id] of [['1g', 'move'], ['2k', 'chop'], ['3x', 'sweep'], ['4', 'log'], ['5', 'split'], ['6', 'twig'], ['7w', 'water'], ['8f', 'fuel'], ['9b', 'torch'], ['0t', 'probe']]) {
        for (const key of keys) {
          await keyboard.press(key);
          assert.equal(await f.pressed(), id, key);
          await keyboard.press(key);
          assert.equal(await f.pressed(), '', `${key} again`);
        }
      }
      await keyboard.press('5');
      await keyboard.press('a');
      await keyboard.press('a');
      assert.equal(await f.pressed(), 'split');
      await keyboard.press('Escape');
      await settle(page, 60);
      assert.equal(await f.wood(), 2, 'A adds the chosen kind');
      // Tab reaches the tiles once, then Settings. The arrows move between tiles.
      await keyboard.press('4');
      await keyboard.press('Escape');
      await keyboard.press('Tab');
      assert.equal(await f.focus(), 'log');
      await f.shown('focus on a tile');
      await settle(page, 5400);
      assert.ok(await f.has('tools'), 'focus holds the tiles');
      await f.shot('focus');
      await keyboard.press('Tab');
      assert.equal(await f.focus(), 'gear');
      await keyboard.press('Enter');
      assert.ok(await page.evaluate(() => document.querySelector('#panel').open));
      await f.shown('open settings');
      await keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement.id === 'gear');
      await keyboard.press('Escape');
      assert.equal(await f.focus(), 'CANVAS');
      await f.hidden('Escape from a tile');
      await keyboard.press('h');
      await keyboard.press('h');
      assert.ok(!await page.evaluate(() => document.querySelector('#panel').open), 'H closes settings');
      await f.hidden('closed settings');
      return f;
    },
    async remote() {
      const f = await open(1280, 720), { page } = f, { keyboard } = page;
      await f.embers();
      await keyboard.press('ArrowLeft');
      assert.equal(await f.focus(), 'log');
      await keyboard.press('ArrowRight');
      assert.equal(await f.focus(), 'split');
      for (let i = 0; i < 6; i++) await keyboard.press('ArrowRight');
      assert.equal(await f.focus(), 'gear');
      await keyboard.press('ArrowRight');
      assert.equal(await f.focus(), 'move');
      await keyboard.press('ArrowDown');
      assert.equal(await f.focus(), 'CANVAS');
      await f.hidden('Down leaves the tiles');
      await keyboard.press('Enter');
      assert.equal(await f.focus(), 'move', 'it remembers the tile');
      for (let i = 0; i < 3; i++) await keyboard.press('ArrowRight');
      await keyboard.press('Enter');
      assert.equal(await f.pressed(), 'log');
      await keyboard.press('Enter');
      await settle(page, 100);
      assert.equal(await f.wood(), 1, 'OK places a log');
      // Past the top of the picture the cue takes the focus, and OK puts the tool away.
      await keyboard.press('ArrowUp');
      for (let i = 0; i < 4; i++) await keyboard.press('ArrowRight');
      assert.equal(await f.focus(), 'fuel');
      await keyboard.press('Enter');
      await keyboard.down('ArrowUp');
      for (let i = 0; i < 90; i++) await keyboard.down('ArrowUp');
      await keyboard.up('ArrowUp');
      await keyboard.press('ArrowUp');
      assert.equal(await f.focus(), 'intent');
      await f.shot('remote');
      await keyboard.press('Enter');
      assert.equal(await f.pressed(), '');
      return f;
    },
    async touch() {
      const f = await open(390, 844, { touch: true, store: { meter: true } }), { page } = f;
      assert.ok(await f.has('controls'), 'the cue greets a finger');
      await page.touchscreen.tap(195, 300);
      await f.shown('a tap');
      assert.equal(await clear(f, 'phone'), 11);
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('.tile kbd')].filter(k => k.checkVisibility()).length), 0, 'no key hints');
      await page.touchscreen.tap(195, 400);
      await f.hidden('a second tap');
      await page.touchscreen.tap(195, 300);
      await settle(page);
      await page.tap('#gear');
      await page.tap('#fire [value=manual]');
      await f.shot('phone-manual');
      await page.tap('#embers');
      await page.touchscreen.tap(195, 300);
      await settle(page);
      await page.tap('[data-piece=log]');
      assert.equal(await f.pressed(), 'log');
      await f.hidden('a choice clears the hearth');
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('#held kbd')].filter(k => k.checkVisibility()).length), 0, 'no key hints on the cue');
      await clear(f, 'phone, holding a log');
      await f.shot('phone-held');
      await page.tap('#lay');
      await page.tap('#lay');
      assert.equal(await f.pressed(), 'log');
      await page.tap('#intent');
      assert.equal(await f.pressed(), '');
      await settle(page, 60);
      assert.equal(await f.wood(), 2, 'Add for me');
      await page.touchscreen.tap(195, 300);
      await settle(page);
      await page.tap('#probe');
      await page.touchscreen.tap(195, 60);
      await f.shown('a tap at the top with the thermometer out');
      await clear(f, 'phone with the thermometer');
      await f.shot('phone-thermometer');
      return f;
    },
    async layout() {
      const f = await open(1920, 969, { store: { meter: true } }), { page } = f;
      for (const [w, h] of [[1920, 969], [1366, 657], [1024, 768], [844, 390], [692, 400], [600, 800], [480, 320], [320, 480], [236, 420]]) {
        await page.setViewportSize({ width: w, height: h });
        await settle(page, 250);
        await page.mouse.move(w / 2, h - 20);
        await page.mouse.move(w / 2, 30);
        await f.shown(`${w}x${h}`);
        assert.equal(await clear(f, `${w}x${h}`), 11);
        await page.click('#gear');
        for (const tab of ['#hearth', '#screen', '#keys']) {
          await page.click(tab);
          const over = await page.evaluate(() => {
            const p = document.querySelector('#panel').getBoundingClientRect(), s = document.querySelector('[role=tabpanel]:not([hidden])');
            const wrapped = [...s.querySelectorAll('summary')].filter(e => e.checkVisibility() && e.offsetHeight > 48).length;
            return { inside: p.left >= 0 && p.top >= 0 && p.right <= innerWidth + 1 && p.bottom <= innerHeight + 1, wide: s.scrollWidth > s.clientWidth + 1, tall: s.scrollHeight > s.clientHeight + 1, wrapped };
          });
          assert.ok(over.inside && !over.wide, `${w}x${h} ${tab} leaves the window`);
          if (h >= 650 && w >= 600 && tab !== '#keys') assert.ok(!over.tall && !over.wrapped, `${w}x${h} ${tab} scrolls or wraps`);
        }
        await f.shot(`settings-${w}x${h}`);
        await page.keyboard.press('Escape');
      }
      return f;
    },
    async settings() {
      const f = await open(1440, 900, { reduced: true }), { page } = f, { mouse, keyboard } = page;
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#bar')).transitionProperty), 'none');
      await mouse.move(700, 100);
      await page.click('#gear');
      await f.shown('settings hold the tiles');
      const pick = (name, value) => page.click(`[name=${name}][value="${value}"]`);
      await pick('burn', '0.75');
      await pick('draft', '0.1');
      await page.click('#shape summary');
      await pick('sparks', '0');
      assert.match(await page.textContent('#form'), /No sparks/);
      await page.click('#screen');
      await pick('brightness', 'bright');
      await pick('ui', '125');
      await page.click('#speed summary');
      await pick('quality', 'medium');
      await pick('fps', '30');
      assert.equal(await page.textContent('#pace'), 'Medium · 30 fps');
      await page.click('[name=meter]');
      // A press on a tile beside the open settings closes them and counts.
      const b = await page.locator('[data-tool=water]').boundingBox();
      await mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      assert.ok(!await page.evaluate(() => document.querySelector('#panel').open));
      assert.equal(await f.pressed(), 'water');
      await mouse.move(700, 600);
      await f.hidden('leaving after settings');
      await page.reload();
      await page.waitForFunction(() => window.ttfp?.ready, null, { timeout: 30000 });
      await keyboard.press('h');
      const kept = await page.evaluate(() => Object.fromEntries(['feed', 'burn', 'draft', 'sparks', 'brightness', 'ui', 'quality', 'fps']
        .map(n => [n, document.querySelector(`[name=${n}]:checked`).value]).concat([['meter', document.querySelector('[name=meter]').checked]])));
      assert.deepEqual(kept, { feed: 'manual', burn: '0.75', draft: '0.1', sparks: '0', brightness: 'bright', ui: '125', quality: 'medium', fps: '30', meter: true });
      return f;
    },
  };
  const run = async ([name, check]) => {
    const t0 = Date.now();
    try {
      const f = await check();
      assert.deepEqual(f.errors, []);
      await f.close();
      console.log(`ok   ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    } catch (e) {
      process.exitCode = 1;
      console.log(`FAIL ${name}: ${e.stack.split('\n').filter(l => !l.includes('node_modules')).slice(0, 12).join('\n')}`);
    }
  };
  // Three pages at a time, so a slow GPU does not stall the timers under test.
  const queue = Object.entries(checks).filter(([name]) => !only || only === name);
  await Promise.all([0, 1, 2].map(async () => { while (queue.length) await run(queue.shift()); }));
});
