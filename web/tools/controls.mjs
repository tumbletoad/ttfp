// Drives the tiles, the settings and the keys of dist/index.html in headless Chrome the way
// a mouse, a finger, a keyboard and a remote would, and says what did not behave.
//
//   node tools/controls.mjs [--shots DIR] [--only NAME]

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { opt, withChrome } from './chrome.mjs';

const shots = opt('shots'), only = opt('only');
if (shots) mkdirSync(shots, { recursive: true });

// A phone's two fingers zoom the page. Chrome on a computer needs to be told.
await withChrome({ flags: ['--mute-audio', '--enable-pinch', '--enable-viewport'] }, async (browser, origin) => {
  // Manual tending on bare coals, so only the checks add wood.
  async function open(width, height, { touch = false, store = {}, reduced = false, forced = false, outside, init, preview = false } = {}) {
    const context = await browser.newContext({
      viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: reduced ? 'reduce' : 'no-preference',
      ...(forced && { forcedColors: 'active', colorScheme: 'light' }),
    });
    context.setDefaultTimeout(4000);
    if (preview) await context.route(origin + '/', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace('<html ', '<html data-preview ') });
    });
    // Include requests during startup and the first navigation in a new tab without contacting the site.
    if (outside) await context.route(url => url.origin !== origin, route => {
      outside.push(route.request());
      return route.fulfill({ contentType: 'text/html', body: '<title>away</title>' });
    });
    // Keep sound out of unrelated tool and layout checks. Omit the preference to try a fresh visit.
    await context.addInitScript(s => { localStorage['ttfp-web'] ??= s; }, JSON.stringify({ quality: 'low', tending: { autoFeed: false }, sound: false, ...store }));
    if (init) await context.addInitScript(init);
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
      /** A finger calls the tiles with a tap on the fire, or with the menu button where that tap does something else. */
      async call() {
        if (await page.locator('#menu').isVisible()) await page.tap('#menu');
        else await page.touchscreen.tap(page.viewportSize().width / 2, 20);
        await until('a finger calls the tiles', 'tools', true);
      },
      hidden: (what) => until(what, 'tools', false),
      pressed: () => page.evaluate(() => [...document.querySelectorAll('.tile[aria-pressed=true]')].map(t => t.dataset.tool ?? t.dataset.piece ?? t.id).join()),
      focus: () => page.evaluate(() => { const e = document.activeElement; return e.dataset.tool ?? e.dataset.piece ?? (e.id || e.tagName); }),
      // Leaving the page saves the pile, which is how a reload gets it back.
      wood: () => page.evaluate(() => {
        dispatchEvent(new Event('pagehide'));
        return JSON.parse(sessionStorage['ttfp-web-fire']).fire.scene.logs.length;
      }),
      /** Where the middle of a piece shows. */
      middle: (index = 0) => page.evaluate(i => {
        dispatchEvent(new Event('pagehide'));
        const { a, b } = JSON.parse(sessionStorage['ttfp-web-fire']).fire.scene.logs[i], unit = innerHeight / 0.9;
        const [x, y, z] = a.map((v, i) => (v + b[i]) / 2);
        return [innerWidth / 2 + x * unit, innerHeight - (y - 0.48 * z) * unit];
      }, index),
      async embers() {
        await page.keyboard.press('h');
        await page.click('#embers');
      },
      shot: async (name) => { if (shots) await page.screenshot({ path: join(shots, name + '.png') }); },
      close: () => context.close(),
    };
  }
  /** Presses and moves a mouse or a finger, slowly enough for the wood to follow. */
  const hand = async (page, by) => {
    const cdp = by === 'finger' && await page.context().newCDPSession(page);
    const touch = (type, ...at) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at.length ? [{ x: at[0], y: at[1] }] : [] });
    let last;
    return {
      async down(...at) {
        last = at;
        if (cdp) return touch('touchStart', ...at);
        await page.mouse.move(...at);
        await page.mouse.down();
      },
      async move(...to) {
        for (let i = 1; i <= 12; i++) {
          const at = last.map((v, k) => v + (to[k] - v) * i / 12);
          await (cdp ? touch('touchMove', ...at) : page.mouse.move(...at));
          await settle(page, 16);
        }
        last = to;
        await settle(page, 60);
      },
      up: () => cdp ? touch('touchEnd') : page.mouse.up(),
      cancel: () => touch('touchCancel'),
    };
  };
  const settle = (page, ms = 350) => page.waitForTimeout(ms);
  /** The fireworks in the hearth, and the kind that is chosen in the rack. */
  const lit = page => page.evaluate(() => ttfp.fireworks);
  const chosen = page => page.evaluate(() => [...document.querySelectorAll('[data-firework][aria-checked=true]')].map(b => b.dataset.firework).join());
  /** Fingers at places on the screen, also while the page is zoomed. */
  const screen = async (page) => {
    const cdp = await page.context().newCDPSession(page);
    const lens = () => page.evaluate(() => { const { scale, offsetLeft, offsetTop } = visualViewport; return { scale, x: offsetLeft, y: offsetTop }; });
    // DevTools multiplies by the zoom. These are places on the screen.
    const touch = async (type, ...at) => {
      const { scale } = await lens();
      await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at.map(([x, y], id) => ({ x: x / scale, y: y / scale, id })) });
    };
    /** Two fingers move until they are `to` times as far apart. One always lands first. */
    const pinch = async (a, b, to) => {
      const on = (p, k) => p.map((v, i) => { const mid = (a[i] + b[i]) / 2; return mid + (v - mid) * k; });
      await touch('touchStart', a);
      await settle(page, 36);
      await touch('touchStart', a, b);
      for (let i = 1; i <= 15; i++) {
        const k = 1 + (to - 1) * i / 15;
        await touch('touchMove', on(a, k), on(b, k));
        await settle(page, 16);
      }
      await touch('touchEnd');
      await settle(page);
      return (await lens()).scale;
    };
    return { cdp, lens, touch, pinch };
  };
  /** The meter draws its figures in the first 300 of its 380 pixels. Every visible control lies in the window, is 44 px or more and covers no other. */
  const clear = async ({ page }, what) => {
    await settle(page);
    await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished.catch(() => {}))));
    const boxes = await page.evaluate(() => [...document.querySelectorAll('.tile, .knob, #meter:not([hidden]), #held:not([hidden]), #tend-said:not(.said), #thermo:not([hidden]) #thermo-read, [data-scale]:not([hidden])')]
      .filter(e => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .map(e => { const { left, top, right, bottom } = e.getBoundingClientRect(); return { id: e.dataset.tool ?? e.dataset.piece ?? e.dataset.firework ?? (e.id || 'scale'), tile: e.matches('.tile:not([data-firework])'), press: e.matches('.tile, .knob'), left, top, right: e.id === 'meter' ? left + (right - left) * 300 / 380 : e.id || e.matches('.tile') ? right : right + 42, bottom }; }));
    const size = page.viewportSize();
    for (const [i, a] of boxes.entries()) {
      assert.ok(a.left >= -0.5 && a.top >= -0.5 && a.right <= size.width + 0.5 && a.bottom <= size.height + 0.5, `${what}: ${a.id} leaves the window`);
      if (a.press) assert.ok(a.right - a.left >= 43.9 && a.bottom - a.top >= 43.9, `${what}: ${a.id} is small`);
      for (const b of boxes.slice(i + 1)) {
        assert.ok(a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5, `${what}: ${a.id} covers ${b.id}`);
      }
    }
    return boxes.filter(b => b.tile).length;
  };

  const checks = {
    async repeat() {
      const f = await open(1280, 800, { reduced: true }), { page } = f, { mouse, keyboard } = page;
      await f.embers();
      await keyboard.press('a');
      await settle(page, 1500);
      const at = await f.middle(), symbols = new Set();
      // Remove must not act on the old log target after a click elsewhere.
      await keyboard.press('1');
      await keyboard.press('3');
      await mouse.click(150, 210);
      await keyboard.press('Enter');
      assert.ok(await page.isVisible('#aim'));
      assert.equal(await f.wood(), 1);
      for (const tool of ['move', 'chop', 'sweep']) {
        await mouse.move(640, 40);
        await f.shown(tool);
        await page.click(`[data-tool=${tool}]`);
        await mouse.move(...at);
        await f.hidden(tool);
        await settle(page, 80);
        const [cursor, shown, width] = await page.evaluate(async () => {
          const aim = document.querySelector('#aim');
          const cursor = getComputedStyle(document.querySelector('canvas')).cursor;
          const style = aim.hidden ? cursor : getComputedStyle(aim, '::after').backgroundImage;
          const image = new Image();
          image.src = style.match(/url\("([^"]+)"\)/)?.[1] ?? '';
          await image.decode();
          return [cursor, image.src, image.naturalWidth];
        });
        assert.ok(shown.startsWith('data:image/svg+xml,') && width === 32, tool);
        symbols.add(shown);
        if (tool === 'chop') {
          assert.equal(cursor, 'none');
          assert.ok(await page.isVisible('#cut'));
        } else assert.match(cursor, /6 6, crosshair/);
        await f.shot('repeat-' + tool);
        await mouse.click(...at);
        if (tool === 'move') {
          await page.waitForSelector('body.lifting');
          await mouse.click(...at);
          await page.waitForSelector('body.lifting', { state: 'detached' });
          await settle(page, 500);
          assert.match(await page.textContent('#intent'), /Pick up wood/);
        }
        assert.equal(await f.pressed(), tool);
        await mouse.click(640, 300);
        assert.equal(await f.pressed(), tool, 'a miss keeps the tool');
      }
      assert.equal(symbols.size, 3);
      await keyboard.press('Escape');
      assert.equal(await f.pressed(), '');
      assert.ok(!await f.has('wood-tool'));
      return f;
    },
    async preview() {
      const f = await open(390, 844, { touch: true, preview: true, store: { meter: true, brightness: 'dim', ui: 125 } });
      const { page } = f;
      const defaults = async () => {
        assert.equal(await f.pressed(), 'speaker');
        assert.equal(await page.inputValue('[name=volume]'), '50');
        await page.keyboard.press('h');
        const values = await page.evaluate(() => ['feed', 'brightness', 'quality', 'ui'].map(
          name => document.querySelector(`[name=${name}]:checked`).value,
        ));
        assert.deepEqual(values, ['auto', 'normal', 'auto', '100']);
        assert.ok(!await page.isChecked('[name=meter]'));
      };
      const logs = () => page.evaluate(() => {
        dispatchEvent(new Event('pagehide'));
        return JSON.parse(sessionStorage['ttfp-web-preview-fire']).fire.scene.logs.length;
      });
      const saved = await page.evaluate(() => localStorage['ttfp-web']);
      await defaults();
      await page.keyboard.press('v');
      assert.equal(await f.pressed(), '');
      await page.click('[name=feed][value=manual]');
      await page.click('#embers');
      await page.keyboard.press('m');
      assert.equal(await logs(), 0);
      assert.equal(await page.evaluate(() => JSON.parse(sessionStorage['ttfp-web-preview']).meter), true);
      await page.reload();
      await page.waitForFunction(() => window.ttfp?.ready, null, { timeout: 30000 });
      await defaults();
      assert.ok(await logs() > 0, 'a preview reload starts a fresh pile');
      assert.equal(await page.evaluate(() => localStorage['ttfp-web']), saved);
      return f;
    },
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
      for (const [tile, id] of [['[data-tool=water]', 'water'], ['[data-tool=chop]', 'chop'], ['[data-tool=move]', 'move'], ['#probe', 'probe']]) {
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
      await keyboard.press('Escape');
      assert.equal(await f.pressed(), '');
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
    // Wood gripped by its lower edge leaves the picture at the top before the hand does.
    async carry() {
      const pass = async (w, h, by) => {
        const f = await open(w, h, { touch: by === 'finger', reduced: true }), { page } = f, what = `${w}x${h} by ${by}`;
        await f.embers();
        for (const key of ['4', 'a', 'Escape']) await page.keyboard.press(key);
        await settle(page, 1500);
        const press = await hand(page, by);
        const { x, y, r } = await page.evaluate(() => {
          dispatchEvent(new Event('pagehide'));
          const [{ a, b, ra, rb }] = JSON.parse(sessionStorage['ttfp-web-fire']).fire.scene.logs, unit = innerHeight / 0.9;
          const [x, y, z] = a.map((v, i) => (v + b[i]) / 2);
          return { x: innerWidth / 2 + x * unit, y: innerHeight - (y - 0.48 * z) * unit, r: (ra + rb) / 2 * unit };
        });
        const { left, top, width, height } = await page.evaluate(() => {
          const bar = document.querySelector('#bar'), t = document.querySelector('#sweep');
          return { left: bar.offsetLeft + t.offsetLeft, top: bar.offsetTop + t.offsetTop, width: t.offsetWidth, height: t.offsetHeight };
        });
        const bin = [left + width / 2, top + height / 2], grip = [x, y + 0.7 * r];
        await press.down(...grip);
        await press.move(x, h / 2);
        await press.move(bin[0], h / 2);
        await press.move(...bin);
        assert.ok(await page.evaluate(() => document.querySelector('#sweep').classList.contains('target')), `${what}: Remove is in reach`);
        await press.move(bin[0], top + 2);
        await press.move(bin[0], top + height + 6);
        await press.move(w / 2, h * 0.6);
        assert.ok(await f.has('carrying'), `${what}: the log stays in hand`);
        await press.up();
        await settle(page, 1200);
        assert.equal(await f.wood(), 1, `${what}: passing Remove keeps the log`);
        assert.deepEqual(f.errors, []);
        return f;
      };
      const runs = [[600, 800, 'mouse'], [768, 1024, 'mouse'], [768, 1024, 'finger'], [820, 1180, 'finger'], [960, 1040, 'mouse'], [1080, 1920, 'mouse'], [1080, 1920, 'finger']];
      for (const run of runs.slice(1)) await (await pass(...run)).close();
      return pass(...runs[0]);
    },
    // A new piece goes back to its own tile, and a press beside the settings chooses like any other.
    async tiles() {
      const f = await open(1440, 900), { page } = f, { mouse } = page;
      await f.embers();
      for (const kind of ['log', 'split', 'twig']) {
        await mouse.move(720, 100);
        await settle(page);
        const tile = page.locator(`[data-piece=${kind}]`), { x, y, width, height } = await tile.boundingBox();
        const at = [x + width / 2, y + height / 2];
        await mouse.move(...at);
        await mouse.down();
        await mouse.move(720, 500, { steps: 10 });
        await settle(page, 200);
        assert.equal(await clear(f, `carrying a new ${kind}`), 2, 'its own tile and Remove show');
        await mouse.move(at[0] + 15, at[1], { steps: 10 });
        await settle(page, 100);
        assert.ok(await tile.evaluate(t => t.classList.contains('target')));
        await mouse.up();
        await settle(page, 60);
        assert.equal(await f.wood(), 0, `a ${kind} goes back to its tile`);
        assert.equal(await f.pressed(), '', 'and the click after it chooses nothing');
      }
      const middle = async (sel) => { const b = await page.locator(sel).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
      await mouse.move(720, 110);
      await settle(page);
      await mouse.move(...await middle('[data-piece=log]'));
      await mouse.down();
      await mouse.move(720, 560, { steps: 10 });
      await settle(page, 120);
      await mouse.up();
      await page.keyboard.press('h');
      await settle(page);
      const wood = await f.wood();
      await mouse.click(...await middle('[data-piece=split]'));
      assert.ok(!await page.evaluate(() => document.querySelector('#panel').open));
      await settle(page, 60);
      assert.equal(await f.wood(), wood + 1, 'the first press beside the settings counts');
      await f.shown('a mouse that stays at the top');

      const g = await open(1366, 900, { touch: true });
      await g.embers();
      await g.page.touchscreen.tap(683, 400);
      await settle(g.page);
      await g.page.tap('#gear');
      await g.shown('open settings');
      await settle(g.page);
      await g.page.touchscreen.tap(...await g.page.locator('[data-piece=log]').boundingBox().then(b => [b.x + b.width / 2, b.y + b.height / 2]));
      await settle(g.page, 60);
      assert.equal(await g.wood(), 1, 'a finger beside the settings drops a log');
      assert.ok(!await g.page.evaluate(() => document.querySelector('#panel').open) && await g.has('tools'), 'and keeps the tiles');
      await g.page.touchscreen.tap(683, 500);
      await g.hidden('a tap below the tiles');
      await g.page.touchscreen.tap(683, 250);
      await g.shown('a tap with empty hands');
      assert.deepEqual(g.errors, []);
      await g.close();
      return f;
    },
    // Every click or tap on wood drops one piece, and the tiles wait for the next.
    async drops() {
      // Older pieces can tumble out of the picture, and a twig can snap on impact.
      // Count distinct arrivals since the previous check, including both halves as one.
      const arrivals = page => {
        let next = 0;
        return async () => {
          const { logs, nextGrain } = await page.evaluate(() => {
            dispatchEvent(new Event('pagehide'));
            return JSON.parse(sessionStorage['ttfp-web-fire']).fire.scene;
          });
          const count = new Set(logs.map(l => l.source ?? l.grain).filter(g => g >= next)).size;
          next = nextGrain;
          return count;
        };
      };
      const middle = async (page, sel) => { const b = await page.locator(sel).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
      const opened = page => page.evaluate(() => document.querySelector('#panel').open);
      const desk = async () => {
        const f = await open(1280, 800), { page } = f, { mouse, keyboard } = page;
        await f.embers();
        await keyboard.press('7');
        await mouse.move(640, 100);
        await settle(page);
        const added = arrivals(page);
        for (const kind of ['log', 'twig', 'split']) {
          const at = await middle(page, `[data-piece=${kind}]`);
          await mouse.click(...at, { clickCount: 3, delay: 20 });
          await settle(page, 60);
          assert.equal(await added(), 3, `three quick clicks on ${kind}`);
          assert.equal(await f.pressed(), '', 'nothing stays in hand');
        }
        assert.ok(await f.has('tools'), 'the tiles stay');
        await keyboard.press('a');
        await settle(page, 60);
        assert.equal(await added(), 1, 'A adds another');
        // The mouse can still place a piece that a key chose.
        await keyboard.press('4');
        await mouse.move(500, 300);
        await mouse.click(500, 300);
        await settle(page, 100);
        assert.equal(await added(), 1, 'a press on the hearth');
        await mouse.dblclick(200, 300);
        await settle(page);
        assert.ok(!await opened(page), 'a double-click in open air opens nothing');
        return f;
      };
      const touch = async (w, h) => {
        const f = await open(w, h, { touch: true }), { page } = f, { touchscreen } = page, what = `${w}x${h}`;
        await f.embers();
        await touchscreen.tap(w * 0.5, h * 0.6);
        await f.shown(what);
        await settle(page);
        const log = await middle(page, '[data-piece=log]'), twig = await middle(page, '[data-piece=twig]');
        for (let i = 0; i < 5; i++) await touchscreen.tap(...log);
        for (let i = 0; i < 3; i++) await touchscreen.tap(...twig);
        await settle(page, 60);
        const added = arrivals(page);
        assert.equal(await added(), 8, `${what}: eight quick taps`);
        assert.equal(await f.pressed(), '');
        assert.ok(await f.has('tools'), `${what}: the tiles stay`);
        await f.shot(`drops-${what}`);
        // Chrome directs taps in tiny gaps to the closest button. Aim between groups.
        const { x, y, width } = await page.locator('#sweep').boundingBox();
        const next = await page.locator(w < h ? '#speaker' : '[data-piece=log]').boundingBox();
        await touchscreen.tap((x + width + next.x) / 2, y + 10);
        await settle(page, 100);
        assert.ok(await f.has('tools'), `${what}: a tap between two tiles`);
        assert.equal(await added(), 0, `${what}: the gap adds nothing`);
        assert.equal(await f.pressed(), '', `${what}: the gap changes no setting`);
        const finger = await hand(page, 'finger');
        await finger.down(...log);
        await finger.move(w * 0.5, h * 0.55);
        await finger.up();
        await settle(page, 300);
        assert.equal(await added(), 1, `${what}: a drag from the tile places one`);
        assert.ok(await f.has('tools'), `${what}: and the tiles wait`);
        await touchscreen.tap(...log);
        await settle(page, 60);
        assert.equal(await added(), 1, `${what}: a tap right after a drag`);
        // Each use starts the time again.
        for (let i = 0; i < 2; i++) {
          await settle(page, 5000);
          assert.ok(await f.has('tools'), `${what}: still there after 5 s`);
          await touchscreen.tap(...twig);
          await settle(page, 60);
          assert.equal(await added(), 1, `${what}: one more twig`);
        }
        await touchscreen.tap(w * 0.5, h * 0.6);
        await f.hidden('a tap on the fire');
        await touchscreen.tap(w * 0.15, h * 0.45);
        await touchscreen.tap(w * 0.15, h * 0.45);
        await settle(page);
        assert.ok(!await opened(page), `${what}: a double tap in open air opens nothing`);
        // Without the slide, the second tap hits a tile that was hidden on the first.
        await page.emulateMedia({ reducedMotion: 'reduce' });
        for (const point of [log, await middle(page, '#gear')]) {
          await touchscreen.tap(...point);
          await touchscreen.tap(...point);
          await settle(page, 80);
          assert.ok(!await opened(page), `${what}: a double tap over a hidden gear opens nothing`);
          assert.equal(await added(), 0, `${what}: a double tap over hidden wood adds nothing`);
          await f.shown('the first tap reveals the tiles');
          await touchscreen.tap(...point);
          if (point === log) {
            await settle(page, 60);
            assert.equal(await added(), 1, `${what}: the next tap adds wood`);
            await touchscreen.tap(w * 0.5, h * 0.6);
            await f.hidden('dismiss before testing the gear');
          } else assert.ok(await opened(page), `${what}: the next tap opens Settings`);
        }
        assert.deepEqual(f.errors, []);
        await f.close();
      };
      await Promise.all([touch(390, 844), touch(844, 390)]);
      return desk();
    },
    // Longer than the tiles stay after a tap.
    async rest() {
      const mouse = async () => {
        const f = await open(1280, 800), { page } = f;
        await page.mouse.move(640, 100);
        await f.shown('entering the top');
        await settle(page);
        await page.hover('[data-tool=water]');
        await settle(page, 8600);
        assert.ok(await f.has('tools'), 'a resting mouse holds the tiles');
        await page.mouse.down();
        await page.mouse.up();
        assert.equal(await f.pressed(), 'water', 'the click reaches the tile');
        await page.mouse.move(640, 300);
        assert.ok(!await f.has('tools'), 'leaving hides them at once');
        await page.keyboard.press('Escape');
        // The mouse can wait at the top behind the settings or a photo.
        for (const [show, hide] of [['h', 'h'], ['p', 'p'], ['h', 'Escape']]) {
          await page.mouse.move(640, 100);
          await page.keyboard.press(show);
          await page.keyboard.press(hide);
          await f.shown(`${show} then ${hide} with the mouse at the top`);
          await page.keyboard.press(show);
          await page.mouse.move(640, 700);
          await page.keyboard.press(hide);
          await f.hidden(`${show} then ${hide} with the mouse gone`);
        }
        // Playwright cannot take the mouse out of the window or the focus off it.
        for (const gone of ['pointerleave', 'blur']) {
          await page.mouse.move(640, 110);
          await page.mouse.move(640, 100);
          await f.shown('coming back');
          await page.evaluate(type => type === 'blur' ? dispatchEvent(new Event(type)) :
            document.dispatchEvent(new PointerEvent(type, { pointerType: 'mouse' })), gone);
          await f.hidden(gone);
        }
        return f;
      };
      const touch = async () => {
        const f = await open(390, 844, { touch: true }), { page } = f;
        await page.touchscreen.tap(195, 300);
        await f.shown('a tap');
        await settle(page, 8600);
        assert.ok(!await f.has('tools'), 'the tiles leave a finger by themselves');
        return f;
      };
      const [f, other] = await Promise.all([mouse(), touch()]);
      assert.deepEqual(other.errors, []);
      await other.close();
      return f;
    },
    // Names, hints and the meter share the space under the tiles.
    async names() {
      const f = await open(1280, 800, { reduced: true, store: { meter: true } }), { page } = f;
      const look = (what, id) => page.evaluate(([what, id]) => {
        const seen = e => e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
        const tips = [...document.querySelectorAll('.tip')].filter(seen);
        if (tips.length !== 1 || (tips[0].parentElement.dataset.tool ?? tips[0].parentElement.dataset.piece ?? tips[0].parentElement.id) !== id)
          return `${what}: ${id} shows ${tips.map(t => t.textContent).join(' and ') || 'no name'}`;
        const box = tips[0].getBoundingClientRect();
        if (box.left < 0 || box.right > innerWidth || box.bottom > innerHeight) return `${what}: the name of ${id} leaves the window`;
        for (const e of document.querySelectorAll('.tile, #meter:not([hidden]), #held:not([hidden]), #thermo:not([hidden]) #thermo-read')) {
          const b = e.getBoundingClientRect(), right = e.id === 'meter' ? b.left + b.width * 300 / 380 : b.right;
          if (seen(e) && box.left < right && b.left < box.right && box.top < b.bottom && b.top < box.bottom) return `${what}: the name of ${id} covers ${e.id || e.textContent}`;
        }
        return '';
      }, [what, id]);
      const ids = await page.evaluate(() => [...document.querySelectorAll('.tile:not([data-firework])')].map(t => t.dataset.tool ?? t.dataset.piece ?? t.id));
      const tile = id => page.locator(`[data-tool=${id}], [data-piece=${id}], #${id}`);
      for (const [w, h] of [[1280, 800], [650, 500], [360, 480], [236, 420]]) {
        await page.setViewportSize({ width: w, height: h });
        for (const tool of ['', '4', '0']) {
          if (tool) await page.keyboard.press(tool);
          const what = `${w}x${h}${tool && ' with ' + tool}`;
          await page.mouse.move(w / 2, h - 10);
          await page.mouse.move(w / 2, 20);
          await settle(page, 60);
          for (const id of ids) {
            await tile(id).hover();
            await settle(page, 40);
            assert.equal(await look(`${what}, mouse`, id), '');
          }
          if (tool === '4' && w < 700) await f.shot(`name-${w}x${h}-hover`);
          // The arrows take the name from the resting mouse. As on a remote, the cue stays in sight.
          await page.keyboard.press('Tab');
          for (let i = 0; i < ids.length; i++) {
            await settle(page, 40);
            const id = await f.focus();
            assert.equal(await look(`${what}, focus`, id), '');
            if (!tool && id === 'log') await f.shot(`name-${w}x${h}-focus`);
            await page.keyboard.press('ArrowRight');
          }
          await page.keyboard.press('Escape');
          await page.keyboard.press('Escape');
        }
      }
      return f;
    },
    // What a mouse cannot press must not look like a button. A finger, a remote and Tab get one.
    async hint() {
      const f = await open(1280, 800), { page } = f;
      await f.embers();
      const looks = () => page.evaluate(() => [...document.querySelectorAll('#held, #held button')].map(e => {
        const s = getComputedStyle(e);
        return s.backgroundImage !== 'none' || s.boxShadow !== 'none' ? s.pointerEvents : 'text';
      }));
      await page.keyboard.press('4');
      await page.mouse.move(640, 500);
      await settle(page, 900);
      assert.deepEqual(await looks(), ['text', 'text', 'text']);
      assert.equal(await page.evaluate(() => document.querySelector('#held').innerText.replace(/\s+/g, ' ').trim()), 'Place log — cancel Esc Add for me A');
      await f.shot('wood-hint');
      await page.evaluate(() => document.querySelector('#lay').focus());
      assert.notEqual((await looks())[0], 'text', 'with the focus in it');
      await page.keyboard.press('Enter');
      await settle(page, 60);
      assert.equal(await f.wood(), 1, 'the keyboard can press it');
      return f;
    },
    async contrast() {
      const light = async () => {
        const f = await open(390, 660, { touch: true, forced: true }), { page } = f;
        await page.touchscreen.tap(195, 330);
        await f.shown('a tap');
        await settle(page);
        await f.shot('forced-touch');
        return f;
      };
      const g = await light();
      await g.page.tap('[data-tool=firework]');
      const rows = await g.page.locator('[data-firework]').evaluateAll(tiles => tiles.map(tile => tile.offsetTop));
      assert.equal(rows.filter(top => top === rows[0]).length, 5, 'the high contrast border leaves room for five tiles');
      assert.equal(new Set(rows).size, 2);
      await g.close();
      const f = await open(1280, 800, { forced: true }), { page } = f;
      /** The ground and the ink of a tile. The ground must be plain and opaque, and the two far apart. */
      const paint = (id, what) => page.evaluate(([id, what]) => {
        const tile = document.querySelector(`[data-tool=${id}], [data-piece=${id}], #${id}`), s = getComputedStyle(tile);
        const read = c => c.match(/[\d.]+/g).map(Number);
        const light = c => read(c).slice(0, 3).map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0);
        const [a, b] = [light(s.backgroundColor), light(getComputedStyle(tile.querySelector('svg')).stroke)].sort((a, b) => b - a);
        const ratio = (a + .05) / (b + .05);
        if (s.backgroundImage !== 'none' || (read(s.backgroundColor)[3] ?? 1) < 1 || ratio < 4.5) throw new Error(`${what}: ${s.backgroundImage} ${s.backgroundColor}, contrast ${ratio.toFixed(1)}`);
        return [s.backgroundColor, s.outlineStyle, s.outlineWidth, s.borderTopStyle].join(' ');
      }, [id, what]);
      await page.mouse.move(640, 60);
      await settle(page);
      const plain = await paint('water', 'plain');
      await page.hover('[data-tool=water]');
      const hover = await paint('water', 'hover');
      await page.mouse.down();
      await page.mouse.up();
      const chosen = await paint('water', 'chosen under the mouse');
      await page.hover('[data-tool=fuel]');
      await f.shot('forced-desktop');
      const kept = await paint('water', 'chosen');
      const target = await page.evaluate(() => { document.querySelector('#sweep').classList.add('target'); }).then(() => paint('sweep', 'drag target'));
      assert.equal(new Set([plain, hover, chosen, kept]).size, 4, 'each state looks different');
      assert.equal(target, kept);
      return f;
    },
    async keys() {
      const f = await open(1280, 800), { page } = f, { keyboard } = page;
      await f.embers();
      for (const [keys, id] of [['1g', 'move'], ['2k', 'chop'], ['3x', 'sweep'], ['4', 'log'], ['5', 'split'], ['6', 'twig'], ['7w', 'water'], ['8f', 'fuel'], ['9b', 'torch'], ['c', 'firework']]) {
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
      await settle(page, 8600);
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
      for (let i = 0; i < 7; i++) await keyboard.press('ArrowRight');
      assert.equal(await f.focus(), 'speaker');
      await keyboard.press('ArrowRight');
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
    async sound() {
      const f = await open(390, 844, { touch: true, store: { sound: undefined }, init: () => {
        // Look at the actual mix before the device, with no sound leaving the test.
        const connect = AudioNode.prototype.connect;
        AudioNode.prototype.connect = function (node, ...ports) {
          if (node !== this.context.destination) return connect.call(this, node, ...ports);
          const meter = window.mixMeter = this.context.createAnalyser();
          const mute = this.context.createGain();
          mute.gain.value = 0;
          connect.call(this, meter);
          connect.call(meter, mute);
          connect.call(mute, node);
          return node;
        };
        window.devices = [];
        window.AudioContext = class extends AudioContext {
          constructor(...args) { super(...args); window.devices.push(this); }
        };
      } });
      const { page } = f, { keyboard } = page;
      const devices = () => page.evaluate(() => window.devices.length);
      const quiet = () => page.waitForFunction(() => window.devices[0].state === 'suspended');
      const hear = () => page.waitForFunction(() => {
        if (window.mixMeter?.context.state !== 'running') return false;
        const data = new Float32Array(window.mixMeter.fftSize);
        window.mixMeter.getFloatTimeDomainData(data);
        return data.some(x => Math.abs(x) > 0.0001);
      });
      assert.equal(await f.pressed(), 'speaker');
      assert.equal(await page.inputValue('[name=volume]'), '50');
      await page.touchscreen.tap(195, 300);
      await f.shown('a tap');
      await hear();
      await page.tap('#speaker');
      await quiet();
      assert.equal(await f.pressed(), '');
      await page.tap('#speaker');
      await hear();
      assert.equal(await f.pressed(), 'speaker');
      await page.evaluate(async () => {
        const device = window.devices[0];
        window.beforeInterruption = window.mixMeter;
        const changed = new Promise(resolve => device.addEventListener('statechange', resolve, { once: true }));
        await device.suspend();
        await changed;
        // A call can keep the device busy even after the page is visible again.
        device.resume = async () => {
          window.refused = true;
          throw new DOMException('Interrupted', 'InvalidStateError');
        };
      });
      await quiet();
      await page.touchscreen.tap(195, 300);
      assert.ok(await page.evaluate(() => window.refused));
      assert.equal(await f.pressed(), 'speaker', 'a refused resume should preserve the sound choice');
      await page.evaluate(() => { delete window.devices[0].resume; });
      await keyboard.press('Shift');
      await hear();
      assert.ok(await page.evaluate(() => window.mixMeter !== window.beforeInterruption), 'resume from the current pile');
      await keyboard.press('h');
      await page.focus('[name=volume]');
      await keyboard.press('Home');
      await quiet();
      assert.equal(await f.pressed(), '');
      await keyboard.press('End');
      await hear();
      await keyboard.press('ArrowLeft');
      assert.equal(await page.inputValue('[name=volume]'), '99');
      await keyboard.press('Escape');
      await keyboard.press('p');
      await quiet();
      await keyboard.press('.');
      await quiet();
      await keyboard.press('p');
      await hear();
      await keyboard.press('r');
      await hear();
      assert.equal(await devices(), 1);
      await page.reload();
      await page.waitForFunction(() => window.ttfp?.ready, null, { timeout: 30000 });
      assert.equal(await f.pressed(), 'speaker');
      assert.equal(await page.inputValue('[name=volume]'), '99');
      await keyboard.press('h');
      await hear();
      assert.equal(await page.inputValue('[name=volume]'), '99');
      await keyboard.press('v');
      await quiet();
      await keyboard.press('v');
      await hear();
      // A transient failure must leave the last successful choice intact.
      await page.addInitScript(() => {
        if (sessionStorage.failedOnce) return;
        sessionStorage.failedOnce = 'yes';
        AudioContext.prototype.decodeAudioData = async () => { throw new DOMException('Decode failed', 'EncodingError'); };
      });
      await page.reload();
      await page.waitForFunction(() => window.ttfp?.ready, null, { timeout: 30000 });
      await keyboard.press('Shift');
      await page.waitForSelector('#sound-said:visible');
      assert.equal(await f.pressed(), '');
      assert.equal(await page.evaluate(() => JSON.parse(localStorage['ttfp-web']).sound), true);
      await page.reload();
      await page.waitForFunction(() => window.ttfp?.ready, null, { timeout: 30000 });
      await keyboard.press('Shift');
      await hear();
      assert.equal(await page.inputValue('[name=volume]'), '99');
      await page.evaluate(() => window.ttfp.stop());
      await quiet();
      await keyboard.press('v');
      await page.reload();
      await page.waitForFunction(() => window.ttfp?.ready, null, { timeout: 30000 });
      await page.touchscreen.tap(195, 300);
      await f.shown('a tap after reloading muted');
      assert.equal(await devices(), 0);
      await page.evaluate(() => { window.AudioContext = undefined; });
      await page.tap('#speaker');
      assert.equal(await f.pressed(), '');
      assert.equal(await page.textContent('#sound-said'), 'Sound unavailable');
      assert.ok((await page.locator('#sound-said').boundingBox()).height > 16);
      assert.deepEqual(await page.evaluate(() => {
        const { sound, volume } = JSON.parse(localStorage['ttfp-web']);
        return [sound, volume];
      }), [false, 99]);
      await page.waitForFunction(n => window.ttfp.steps > n, await page.evaluate(() => window.ttfp.steps));
      return f;
    },
    async activation() {
      // Make permission deterministic even on a browser that normally allows autoplay.
      const blocked = () => {
        window.tries = [];
        window.AudioContext = class extends AudioContext {
          get state() { return super.state === 'closed' ? 'closed' : 'suspended'; }
          async resume() {
            window.tries.push('resume');
            throw new DOMException('Denied', 'NotAllowedError');
          }
          decodeAudioData(...args) {
            window.tries.push('decode');
            return super.decodeAudioData(...args);
          }
        };
        addEventListener('pointerdown', e => {
          if (e.target instanceof HTMLCanvasElement) window.tries.push('fire');
        });
      };
      for (const press of ['v', 'speaker', 'touch']) {
        const mobile = press === 'touch';
        const f = await open(mobile ? 320 : 1280, mobile ? 568 : 720, {
          touch: mobile, store: { sound: undefined, volume: 37, meter: true }, init: blocked,
        });
        const { page } = f;
        await page.waitForSelector('#speaker[data-waiting]', { state: 'attached' });
        assert.equal(await f.pressed(), 'speaker');
        const attempts = () => page.evaluate(() => window.tries);
        if (mobile) {
          // A first touch after the toolbar cue fades must still be able to mute.
          await page.evaluate(() => document.body.classList.remove('controls'));
          const mute = await page.locator('#first-mute').boundingBox();
          assert.ok(mute, 'startup mute stays available while waiting for permission');
          const meter = await page.locator('#meter').boundingBox();
          assert.ok(mute.height >= 44 && (mute.x >= meter.x + meter.width * 300 / 380 || mute.y >= meter.y + meter.height));
          const finger = await hand(page, 'finger');
          await finger.down(mute.x + mute.width / 2, mute.y + mute.height / 2);
          await finger.cancel();
          assert.equal(await f.pressed(), 'speaker');
          await finger.down(mute.x + mute.width / 2, mute.y + mute.height / 2);
          // The cue's idle timer expires while the finger is still on Mute.
          await page.evaluate(() => document.body.classList.remove('controls'));
          assert.deepEqual(await attempts(), []);
          await finger.up();
        } else if (press === 'v') await page.keyboard.press('v');
        else {
          await page.mouse.move(640, 20);
          await page.click('#speaker');
        }
        await page.keyboard.press('Shift');
        assert.equal(await f.pressed(), '');
        assert.deepEqual(await attempts(), [], 'mute without starting playback or using the fire');
        assert.equal(await page.evaluate(() => JSON.parse(localStorage['ttfp-web']).sound), false);
        if (press === 'v') {
          // Hold V from the lighting screen into the fire. Key repeat must not turn it back on.
          await page.evaluate(() => localStorage.removeItem('ttfp-web'));
          await page.addInitScript(() => {
            const request = GPU.prototype.requestAdapter;
            GPU.prototype.requestAdapter = async function (...args) {
              await new Promise(resolve => { window.release = resolve; });
              return request.apply(this, args);
            };
          });
          await page.reload();
          await page.waitForFunction(() => !!window.release);
          await page.keyboard.down('v');
          await page.keyboard.down('v');
          await page.evaluate(() => window.release());
          await page.locator('#lighting').waitFor({ state: 'detached', timeout: 30000 });
          await page.keyboard.down('v');
          await page.keyboard.up('v');
          assert.equal(await f.pressed(), '');
          assert.deepEqual(await attempts(), []);
        }
        if (mobile) {
          await page.keyboard.press('v');
          await page.waitForSelector('#sound-said:visible');
          assert.equal(await f.pressed(), '');
          assert.deepEqual(await attempts(), ['resume']);
          assert.equal(await page.evaluate(() => JSON.parse(localStorage['ttfp-web']).sound), false);
          return f;
        }
        assert.deepEqual(f.errors, []);
        await f.close();
      }
    },
    async volume() {
      for (const [width, height, sound] of [[320, 568, false], [667, 331, true]]) {
        const f = await open(width, height, { touch: true, store: { sound, volume: 40 } });
        const { page } = f;
        await page.keyboard.press('h');
        const input = page.locator('#volume input');
        await settle(page);
        const finger = await hand(page, 'finger');
        const state = () => page.evaluate(() => {
          const { volume, sound } = JSON.parse(localStorage['ttfp-web']);
          return [volume, sound, document.querySelector('#volume input').valueAsNumber, document.querySelector('#speaker').ariaPressed];
        });
        const point = async () => {
          if (width > height) await input.evaluate(n => n.scrollIntoView({ block: 'center' }));
          const r = await input.boundingBox();
          return [r.x + r.width * 0.8, r.y + r.height / 2];
        };
        const before = [40, sound, sound ? 40 : 0, String(sound)];
        const [x, y] = await point();
        const top = () => page.locator('#fire').evaluate(el => el.scrollTop);
        const start = await top();
        await finger.down(x, y);
        assert.deepEqual(await state(), before, 'a pending tap makes no change');
        await finger.move(x, y - 90);
        await finger.up();
        assert.ok(await top() > start, 'a vertical gesture scrolls the panel');
        assert.deepEqual(await state(), before);
        const [sx, sy] = await point();
        await finger.down(sx, sy);
        await finger.cancel();
        assert.deepEqual(await state(), before, 'a cancelled tap leaves the old level alone');
        await finger.down(sx, sy);
        await page.evaluate(() => window.dispatchEvent(new Event('blur')));
        await finger.move(sx - 55, sy);
        await finger.up();
        assert.deepEqual(await state(), before, 'a cancelled drag cannot unmute');
        if (!sound) {
          const track = await input.boundingBox();
          await finger.down(sx, sy);
          await finger.move(track.x + 1, sy);
          await finger.up();
          assert.deepEqual(await state(), before, 'swiping straight back to zero stays muted');
        }
        await page.touchscreen.tap(sx, sy);
        assert.ok(Number(await input.inputValue()) > 70, 'the thumb follows the tap');
        // A new choice to play is saved only once the device can play it.
        await page.waitForFunction(() => JSON.parse(localStorage['ttfp-web']).sound);
        const [loud, on] = await state();
        assert.ok(loud > 70 && on);
        await finger.down(sx, sy);
        await finger.move(sx - 55, sy);
        await finger.up();
        const [soft] = await state();
        assert.ok(soft < loud - 15 && soft > 0);
        await finger.down(sx, sy);
        await page.setViewportSize({ width: height, height: width });
        await settle(page);
        await finger.up();
        assert.deepEqual(await state(), [soft, true, soft, 'true']);
        if (sound) return f;
        assert.deepEqual(f.errors, []);
        await f.close();
      }
    },
    async touch() {
      const f = await open(390, 844, { touch: true, store: { meter: true } }), { page } = f;
      assert.ok(await f.has('controls'), 'the cue greets a finger');
      await page.touchscreen.tap(195, 300);
      await f.shown('a tap');
      assert.equal(await clear(f, 'phone'), 13);
      const rows = () => page.evaluate(() => {
        const rows = {};
        for (const t of document.querySelectorAll('.tile:not([data-firework])')) {
          const { left, top } = t.getBoundingClientRect();
          (rows[Math.round(top)] ??= []).push([left, t.dataset.tool ?? t.dataset.piece ?? t.id]);
        }
        return Object.keys(rows).sort((a, b) => a - b).map(k => rows[k].sort((a, b) => a[0] - b[0]).map(t => t[1]).join(' '));
      });
      assert.deepEqual(await rows(), ['move chop sweep speaker probe gear', 'log split twig water fuel torch firework'], 'what you add most is nearest the hand');
      await f.shot('phone-toolbar');
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('.tile kbd')].filter(k => k.checkVisibility()).length), 0, 'no key hints');
      await page.touchscreen.tap(195, 400);
      await f.hidden('a second tap');
      await page.touchscreen.tap(195, 300);
      await settle(page);
      await page.tap('#gear');
      await page.tap('#screen');
      assert.equal(await page.evaluate(() => new Set([...document.querySelectorAll('.row input')].filter(i => i.checkVisibility())
        .map(i => Math.round(i.getBoundingClientRect().right))).size), 1, 'the switches line up');
      await f.shot('phone-display');
      await page.tap('#hearth');
      await page.tap('#fire [value=manual]');
      await f.shot('phone-manual');
      await page.tap('#embers');
      await page.touchscreen.tap(195, 300);
      await settle(page);
      await page.tap('[data-tool=water]');
      assert.equal(await f.pressed(), 'water');
      await f.hidden('a choice clears the hearth');
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('#held kbd')].filter(k => k.checkVisibility()).length), 0, 'no key hints on the cue');
      await page.keyboard.press('4');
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
      await f.call();
      await clear(f, 'phone with the thermometer');
      await f.shot('phone-thermometer');
      return f;
    },
    // With the thermometer or a tool out a tap on the fire no longer brings the tiles. A finger still finds the way back.
    async escape() {
      const pass = async (w, h, ui) => {
        const f = await open(w, h, { touch: true, reduced: true, store: { ui, meter: true } }), { page } = f, what = `${w}x${h} at ${ui}%`;
        await page.keyboard.press('h');
        await page.tap('#embers');
        const out = () => page.evaluate(() => document.querySelector('#thermo').hidden), menu = page.locator('#menu'), off = page.locator('#off');
        const spot = [w * .5, h * .45], read = () => page.evaluate(() => document.querySelector('#thermo').className);
        /** A menu that is not in sight fails here. A tap by hand lets the check see what lies on top of it. */
        const press = async (at) => { const b = await at.boundingBox(); assert.ok(b, `${what}: nothing to press`); await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); };
        const tiles = async () => { await press(menu); await f.shown(`${what}: the menu`); await settle(page, 400); };
        assert.ok(!await menu.isVisible() && !await off.isVisible(), 'the fire alone shows no buttons');
        await page.touchscreen.tap(...spot);
        await f.shown(what);
        await page.tap('#probe');
        await f.hidden('a choice');
        const close = page.locator('#thermo [data-close]');
        if (await close.isVisible()) {
          await clear(f, `${what}, the instrument`);
          await close.tap();
        }
        for (const view of ['fire', 'map']) {
          for (const pinned of [false, true]) {
            const where = `${what}, ${view}${pinned ? ' pinned' : ''}`;
            if ((await read()).includes('pinned') !== pinned) await page.touchscreen.tap(...spot);
            assert.equal((await read()).includes('pinned'), pinned, where);
            assert.equal(await clear(f, where), 0, where);
            await f.shot(`escape-${w}x${h}-${ui}-${view}${pinned ? '-pinned' : ''}`);
            // Again on the same place at once, as an impatient finger does.
            await press(menu);
            const { x, y, width, height } = await page.locator('#gear').boundingBox();
            await page.touchscreen.tap(x + width / 2, y + height / 2);
            await settle(page, 60);
            if (await page.evaluate(() => document.querySelector('#panel').open)) await page.tap('.close');
            else await page.tap('#gear').then(() => page.tap('.close'));
            assert.equal((await read()).includes('pinned'), pinned, `${where}: the menu and Settings leave the pin alone`);
            if (await f.has('tools')) await page.touchscreen.tap(...spot);
          }
          if (view === 'map') break;
          await page.touchscreen.tap(...spot);
          await page.keyboard.press('i');
        }
        // A tool, then wood, with the spot still held.
        await page.touchscreen.tap(...spot);
        if (!(await read()).includes('pinned')) await page.touchscreen.tap(...spot);
        await tiles();
        await page.tap('[data-tool=water]');
        await clear(f, `${what}, with water`);
        await tiles();
        await page.tap('[data-tool=water]');
        await tiles();
        await page.tap('[data-piece=log]');
        await settle(page, 60);
        assert.equal(await f.wood(), 1, `${what}: a log while the thermometer measures`);
        await page.touchscreen.tap(...spot);
        await f.hidden('a tap below the tiles');
        await page.setViewportSize({ width: h, height: w });
        await clear(f, `${what}, turned`);
        await page.setViewportSize({ width: w, height: h });
        await settle(page);
        await press(off);
        assert.ok(await out(), `${what}: × turns it off`);
        assert.ok(!await menu.isVisible(), 'nothing stays over the fire');
        await settle(page, 400);
        await page.touchscreen.tap(...spot);
        await f.shown(`${what}: a tap on the fire works again`);
        assert.deepEqual(f.errors, []);
        return f;
      };
      const sizes = [[390, 844, 100], [320, 568, 100], [844, 390, 100], [390, 844, 150], [568, 320, 125], [360, 640, 67], [820, 1180, 100]];
      for (let i = 1; i < sizes.length; i += 3) for (const f of await Promise.all(sizes.slice(i, i + 3).map(s => pass(...s)))) await f.close();
      return pass(...sizes[0]);
    },
    // A spot low in the window raises the thermometer. A tool's label then still has a place of its own.
    async label() {
      const sizes = [[568, 240], [568, 320], [480, 260], [390, 844], [320, 568], [844, 390], [932, 430], [1148, 700], [1600, 900]];
      const pass = async (ui, meter) => {
        const f = await open(568, 320, { touch: true, reduced: true, store: { ui, meter } }), { page } = f;
        await page.keyboard.press('h');
        await page.tap('#embers');
        await f.call();
        await page.tap('#probe');
        // Only the readings fit here, and a finger reaches past them.
        await page.touchscreen.tap(284, 301);
        const read = () => page.evaluate(() => { const t = document.querySelector('#thermo'); return { look: t.className, spot: t.style.getPropertyValue('--x') + t.style.getPropertyValue('--v') }; });
        const { look, spot } = await read();
        assert.match(look, /pinned/);
        // A new window size puts the tool away.
        const take = async what => {
          if (await f.pressed() !== 'sweep') {
            await f.call();
            await page.tap('[data-tool=sweep]');
          }
          await f.hidden(what);
        };
        let raised = 0;
        for (const bare of [false, true]) {
          if (bare) await page.tap('#thermo [data-close]');
          for (const [w, h] of sizes) {
            await page.setViewportSize({ width: w, height: h });
            await settle(page, 60);
            const what = `${w}x${h} at ${ui}%${meter ? ' with the meter' : ''}${bare ? ', readings' : ''}`;
            await take(what);
            assert.equal(await clear(f, what), 0, what);
            assert.ok(await page.locator('#held').isVisible(), `${what}: the label shows`);
            const now = await read();
            assert.equal(now.spot, spot, `${what}: the pin stays`);
            assert.match(now.look, /pinned/, what);
            if (now.look.includes('lifted')) raised++;
            await f.shot(`label-${w}x${h}-${ui}${meter ? '-meter' : ''}${bare ? '-readings' : ''}`);
          }
          // Back to a window with room for the instrument and its key.
          await page.setViewportSize({ width: 844, height: 390 });
          await settle(page);
        }
        assert.ok(raised >= 12, `only ${raised} raised at ${ui}%`);
        // A mouse has no menu button, and the label is a hint then.
        await take('a mouse');
        await page.mouse.move(422, 250);
        await page.mouse.move(424, 252);
        await clear(f, `a mouse at ${ui}%`);
        assert.ok(await page.locator('#held').isVisible(), 'the hint shows');
        await page.keyboard.press('Escape');
        await settle(page);
        if (meter) assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#meter')).opacity), '1', 'the meter comes back');
        await page.touchscreen.tap(422, 200);
        await page.tap('#off');
        assert.ok(await page.evaluate(() => document.querySelector('#thermo').hidden));
        return f;
      };
      const all = [[100, true], [125, true], [150, true], [100, false], [150, false]];
      const [last, ...rest] = [...await Promise.all(all.slice(0, 3).map(a => pass(...a))), ...await Promise.all(all.slice(3).map(a => pass(...a)))];
      for (const f of rest) {
        assert.deepEqual(f.errors, []);
        await f.close();
      }
      return last;
    },
    // A chop that fails says so in the tool's label, which stays clear of the raised figures and keeps its ×.
    async failure() {
      const pass = async (w, h, ui, meter, notch) => {
        const f = await open(w, h, { touch: true, reduced: true, store: { ui, meter } }), { page } = f, { touchscreen } = page;
        const what = `${w}x${h} at ${ui}%${meter ? '' : ' without the meter'}${notch ? ' with a notch' : ''}`;
        if (notch) {
          await (await page.context().newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34 } });
          await page.evaluate(() => window.dispatchEvent(new Event('resize')));
          assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#meter')).top), '47px', what);
        }
        await f.embers();
        await page.keyboard.press('6');
        await page.keyboard.press('Enter');
        await settle(page, 1200);
        await page.keyboard.press('Escape');
        const take = async tool => {
          if ((await f.pressed()).includes(tool)) return;
          if (!await f.has('tools')) await f.call();
          await page.tap(`[data-tool=${tool}]`);
          await f.hidden(tool);
        };
        // The bare readings hold a spot at the bottom, as far up as they go.
        await page.keyboard.press('t');
        // While the tiles are in sight a tap only sends them away.
        if (await f.has('tools')) await touchscreen.tap(w / 2, h * .55);
        await f.hidden(what);
        await touchscreen.tap(w / 2, h - (notch ? 50 : 16));
        const look = await page.evaluate(() => document.querySelector('#thermo').className);
        assert.ok(/compact/.test(look) && /lifted/.test(look) && /pinned/.test(look), `${what}: ${look}`);
        await take('chop');
        await clear(f, `${what}, chop`);
        const label = () => page.evaluate(() => [document.querySelector('#intent span').textContent, document.querySelector('#tend-said').textContent]);
        // The first blow halves the twig. A half is too short.
        for (let i = 0; i < 3 && !(await label())[1].includes('too short'); i++) {
          const at = await f.middle();
          await take('chop');
          await touchscreen.tap(...at);
          await settle(page, 60);
        }
        assert.equal((await label())[1], 'That piece is too short to chop.', what);
        await clear(f, `${what}, too short`);
        assert.equal((await label())[0], 'Too short to chop', what);
        await f.shot(`failure-${w}x${h}-${ui}${meter ? '-meter' : ''}${notch ? '-notch' : ''}`);
        for (const s of ['#intent', '#off']) assert.ok(await page.evaluate(s => {
          const { x, y, width, height } = document.querySelector(s).getBoundingClientRect();
          return !!document.elementFromPoint(x + width / 2, y + height / 2)?.closest(s);
        }, s), `${what}: ${s} is in reach`);
        assert.match(await f.pressed(), /chop/, what);
        await settle(page, 2400);
        assert.deepEqual(await label(), ['Chop a log', ''], `${what}: the label comes back`);
        await page.tap('#intent');
        assert.doesNotMatch(await f.pressed(), /chop/, what);
        await page.tap('#off');
        assert.ok(await page.evaluate(() => document.querySelector('#thermo').hidden), what);
        return f;
      };
      const all = [[480, 340, 100, true], [320, 320, 100, true], [844, 390, 100, true], [320, 320, 150, false], [360, 560, 150, false], [320, 440, 125, false], [320, 568, 150, true, true]];
      const [last, ...rest] = [...await Promise.all(all.slice(0, 3).map(a => pass(...a))), ...await Promise.all(all.slice(3).map(a => pass(...a)))];
      for (const f of rest) {
        assert.deepEqual(f.errors, []);
        await f.close();
      }
      return last;
    },
    // Calling the tiles or sending them away never uses the tool in hand.
    // Repeated throws need no menu, whatever they come from.
    async fireworks() {
      const f = await open(1280, 720), { page } = f, { mouse, keyboard } = page;
      await f.embers();
      assert.ok(!await page.isVisible('#rack'), 'nothing shows until the tool is chosen');
      await mouse.move(640, 30);
      await f.shown('the mouse at the top');
      await page.click('[data-tool=firework]');
      assert.equal(await f.pressed(), 'firework');
      assert.equal(await page.locator('#rack').getAttribute('role'), 'radiogroup');
      for (const x of [560, 640, 720]) await mouse.click(x, 400);
      await settle(page, 100);
      assert.deepEqual((await lit(page)).map(p => [p.kind, p.state]), Array(3).fill(['cracker', 'ready']), 'every click lays one, unlit');
      await page.click('[data-firework=rocket]');
      assert.equal(await chosen(page), 'rocket');
      assert.equal((await lit(page)).length, 3, 'a choice throws nothing');
      const flick = await hand(page, 'mouse');
      await flick.down(400, 300);
      await flick.move(620, 260);
      const [held] = (await lit(page)).slice(-1);
      assert.ok(held.kind === 'rocket' && held.a[0] > -0.2, 'it follows the hand');
      await flick.up();
      await settle(page, 100);
      assert.equal(await f.pressed(), 'firework', 'the tool stays');
      await mouse.move(640, 300);
      await mouse.wheel(0, 100);
      await settle(page, 60);
      assert.equal(await chosen(page), 'cake', 'the wheel changes the kind');
      await keyboard.press('n');
      assert.equal(await chosen(page), 'candle');
      await keyboard.press('n');
      assert.equal(await chosen(page), 'peacock');
      await keyboard.press('n');
      assert.equal(await chosen(page), 'cracker');
      await keyboard.press('Shift+N');
      assert.equal(await chosen(page), 'peacock');
      const before = (await lit(page)).length;
      await keyboard.press('a');
      await settle(page, 60);
      assert.equal((await lit(page)).length, before + 1, 'A lays one');
      await clear(f, 'the rack');
      await f.shot('fireworks');
      // The paused fire takes no throws and holds the ones in it.
      await keyboard.press('p');
      const still = JSON.stringify(await lit(page));
      await settle(page, 300);
      assert.equal(JSON.stringify(await lit(page)), still, 'a pause holds them');
      await keyboard.press('.');
      await settle(page, 60);
      await keyboard.press('p');
      await keyboard.press('Escape');
      assert.ok(!await page.isVisible('#rack') && await f.pressed() === '', 'Escape puts it away');
      const after = (await lit(page)).length;
      await mouse.click(640, 200);
      await settle(page, 60);
      assert.equal((await lit(page)).length, after, 'and the next click lays none');
      await page.reload();
      await page.waitForFunction(() => window.ttfp?.ready, null, { timeout: 30000 });
      await keyboard.press('c');
      assert.equal(await chosen(page), 'peacock', 'the page remembers the kind');

      const g = await open(1280, 720), keys = g.page.keyboard;
      await g.embers();
      await keys.press('ArrowLeft');
      for (let i = 0; i < 6; i++) await keys.press('ArrowRight');
      assert.equal(await g.focus(), 'firework');
      await keys.press('Enter');
      await keys.press('Enter');
      await settle(g.page, 100);
      assert.equal((await lit(g.page)).length, 1, 'OK lays one where the remote aims');
      await keys.down('ArrowDown');
      for (let i = 0; i < 90; i++) await keys.down('ArrowDown');
      await keys.up('ArrowDown');
      await keys.press('ArrowDown');
      assert.equal(await g.page.evaluate(() => document.activeElement.dataset.firework), 'cracker', 'Down past the bottom reaches the kinds');
      await keys.press('ArrowRight');
      assert.equal(await chosen(g.page), 'bigcracker');
      await keys.press('Enter');
      assert.equal(await g.focus(), 'CANVAS');
      await keys.press('Enter');
      await settle(g.page, 100);
      assert.deepEqual((await lit(g.page)).map(p => p.kind), ['cracker', 'bigcracker']);
      assert.deepEqual(g.errors, []);
      await g.close();

      // On a narrow window the second row reaches well into the hearth.
      const narrow = await open(320, 568), rack = narrow.page.locator('#rack');
      await narrow.page.keyboard.press('c');
      await narrow.page.locator('[data-firework=string]').hover();
      await narrow.page.waitForFunction(() => document.querySelector('#rack').classList.contains('quiet'), null, { timeout: 6000 });
      await settle(narrow.page, 500);
      assert.ok(await rack.evaluate(el => Number(getComputedStyle(el).opacity) > 0), 'the tile under the mouse stays visible');
      await narrow.page.mouse.down();
      await narrow.page.mouse.up();
      assert.equal(await chosen(narrow.page), 'string');
      await narrow.page.mouse.move(160, 280);
      await rack.evaluate(el => el.classList.add('quiet'));
      assert.equal(await rack.evaluate(el => getComputedStyle(el).pointerEvents), 'none', 'the hidden rack lets clicks through');
      assert.deepEqual(narrow.errors, []);
      await narrow.close();

      // One on the cool stone in front stays in sight and waits. The page says how to light it, and the torch does.
      const c = await open(1280, 720), cold = c.page;
      await c.embers();
      await cold.keyboard.press('c');
      await cold.click('[data-firework=fountain]');
      await cold.mouse.click(250, 655);
      await cold.waitForFunction(() => /blowtorch/.test(document.querySelector('#held').textContent), null, { timeout: 12000 }).catch(() => assert.fail('nothing says how to light a cold piece'));
      await c.shot('fireworks-cold');
      const [cool] = await lit(cold), unit = 720 / 0.9;
      assert.equal(cool.state, 'ready', 'it waits');
      await cold.keyboard.press('9');
      await cold.mouse.move(640 + unit * cool.b[0], 720 - unit * (cool.b[1] - 0.48 * cool.b[2]));
      await cold.mouse.down();
      await cold.waitForFunction(() => ttfp.fireworks[0]?.state !== 'ready', null, { timeout: 4000 }).catch(() => assert.fail('the torch lights it'));
      await cold.mouse.up();
      assert.deepEqual(c.errors, []);
      await c.close();

      for (const [w, h] of [[390, 844], [844, 390], [320, 568], [236, 420]]) {
        const t = await open(w, h, { touch: true, reduced: true }), what = `${w}x${h}`;
        await t.page.keyboard.press('h');
        await t.page.tap('#embers');
        await t.page.touchscreen.tap(w / 2, h * 0.45);
        await t.shown(what);
        await clear(t, `${what}, the tiles`);
        await t.page.tap('[data-tool=firework]');
        await t.hidden('a choice');
        await clear(t, `${what}, the rack`);
        await t.shot(`fireworks-${what}`);
        for (const x of [0.4, 0.6]) {
          await t.page.touchscreen.tap(w * x, h * 0.45);
          await settle(t.page, 80);
        }
        assert.equal((await lit(t.page)).length, 2, `${what}: every tap lays one`);
        // The row fades by itself. A tap on it still only chooses.
        await t.page.waitForFunction(() => document.querySelector('#rack').classList.contains('quiet'), null, { timeout: 6000 });
        const laid = (await lit(t.page)).length;
        for (const kind of ['peacock', 'bigcracker', 'cracker', 'fountain']) {
          await t.page.tap(`[data-firework=${kind}]`);
          await settle(t.page, 60);
          assert.equal(await chosen(t.page), kind, `${what}: a tap after a rest chooses`);
        }
        // Those that lay there may have gone off by now.
        const rest = await lit(t.page);
        assert.ok(rest.length <= laid && rest.every(p => p.kind === 'cracker'), `${what}: and throws nothing`);
        const finger = await hand(t.page, 'finger');
        await finger.down(w * 0.3, h * 0.4);
        await finger.move(w * 0.6, h * 0.35);
        await finger.up();
        await settle(t.page, 80);
        assert.deepEqual((await lit(t.page)).map(p => p.kind).filter(k => k !== 'cracker'), ['fountain'], what);
        await t.page.tap('#intent');
        assert.ok(!await t.page.isVisible('#rack'), `${what}: a finger puts it away`);
        assert.deepEqual(t.errors, []);
        await t.close();
      }
      return f;
    },
    /** With the thermometer out the rack leaves its place. It stays in reach there, and covers nothing. */
    async 'fireworks-measured'() {
      const f = await open(1280, 900), { page } = f, { mouse, keyboard } = page;
      const middle = async kind => { const b = await page.locator(`[data-firework=${kind}]`).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
      await f.embers();
      await mouse.move(640, 500);
      await keyboard.press('0');
      await keyboard.press('c');
      await clear(f, 'the rack beside the thermometer');
      await mouse.move(...await middle('rocket'), { steps: 15 });
      await settle(page);
      assert.ok(!await f.has('tools'), 'the way to the rack does not call the tiles');
      await mouse.click(...await middle('rocket'));
      await settle(page, 100);
      assert.equal(await chosen(page), 'rocket');
      assert.equal((await lit(page)).length, 0, 'and the choice throws nothing');
      for (const measuring of [true, false]) {
        if (!measuring) await keyboard.press('Escape').then(() => page.evaluate(() => document.querySelector('#thermo').hidden || document.querySelector('[data-off]').click())).then(() => keyboard.press('c'));
        const what = measuring ? 'with the thermometer' : 'without it', laid = (await lit(page)).length, at = await middle('fountain');
        await mouse.move(...at);
        await mouse.down();
        await mouse.move(640, 480, { steps: 8 });
        await settle(page, 80);
        assert.equal((await lit(page)).length, laid + 1, `${what}: it comes along`);
        await mouse.move(...at, { steps: 8 });
        await mouse.up();
        await settle(page, 100);
        assert.equal((await lit(page)).length, laid, `${what}: back in the rack it throws nothing`);
      }
      const small = async (w, h) => {
        const t = await open(w, h, { touch: true, reduced: true }), what = `${w}x${h}`;
        await t.page.keyboard.press('h');
        await t.page.tap('#embers');
        for (const y of [0.6, 0.9]) {
          await t.page.touchscreen.tap(w / 2, h * 0.5);
          await t.page.keyboard.press('t');
          await t.page.touchscreen.tap(w / 2, h * y);
          await t.page.keyboard.press('c');
          for (const kind of ['string', 'cracker', 'peacock']) {
            await t.page.tap(`[data-firework=${kind}]`);
            assert.equal(await chosen(t.page), kind, what);
            await clear(t, `${what}, ${kind}, aimed at ${y}`);
          }
          const laid = (await lit(t.page)).length;
          await t.page.tap('#lay');
          await settle(t.page, 80);
          assert.equal((await lit(t.page)).length, laid + 1, `${what}: Add for me`);
          await t.shot(`fireworks-measured-${what}-${y}`);
          await t.page.tap('#intent');
          await t.page.evaluate(() => document.querySelector('[data-off]').click());
        }
        assert.deepEqual(t.errors, []);
        await t.close();
      };
      await Promise.all([small(320, 568), small(844, 390), small(236, 420)]);
      return f;
    },
    /** Choosing a firework works its sounds out in a thread that ends with the work. */
    async 'fireworks-heard'() {
      const f = await open(390, 844, { store: { sound: undefined } }), { page } = f;
      await page.mouse.click(195, 300);
      await settle(page, 1500);
      assert.equal(page.workers().length, 0, 'an ordinary fire starts none');
      await page.reload();
      await page.waitForFunction(() => window.ttfp?.ready, null, { timeout: 30000 });
      // The key that chooses is also the first that lets the page make a sound.
      const started = page.waitForEvent('worker', { timeout: 10000 });
      await page.keyboard.press('c');
      const worker = await started;
      if (page.workers().includes(worker)) await worker.waitForEvent('close', { timeout: 30000 });
      assert.deepEqual(f.errors, []);
      return f;
    },
    /** A kept firework shows again by itself, and one that cannot be drawn does not stay unseen. */
    async 'fireworks-kept'() {
      const count = () => {
        const make = GPUDevice.prototype.createRenderPipelineAsync;
        window.made = 0;
        GPUDevice.prototype.createRenderPipelineAsync = function (d) {
          if (d.vertex.entryPoint !== 'piece_vs') return make.call(this, d);
          window.made++;
          return window.name === 'broken' ? Promise.reject(new Error('no fireworks here')) : make.call(this, d);
        };
      };
      const f = await open(1280, 720, { init: count }), { page } = f, clip = { x: 200, y: 580, width: 100, height: 110 };
      /** Red light from the coals can outshine the blue stripes. Blue still exceeds green on the stripes alone. */
      const blue = async () => page.evaluate(async shot => {
        const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + shot)).blob());
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
        context.drawImage(image, 0, 0);
        const { data } = context.getImageData(0, 0, image.width, image.height);
        let n = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i + 2] > data[i + 1] + 10) n++;
        return n;
      }, (await page.screenshot({ clip })).toString('base64'));
      await f.embers();
      await page.mouse.move(640, 350);
      await settle(page, 1200);
      assert.equal(await blue(), 0, 'only coals and stone');
      assert.equal(await page.evaluate(() => window.made), 0, 'an ordinary fire prepares no fireworks');
      await page.keyboard.press('c');
      await page.click('[data-firework=fountain]');
      await page.mouse.click(250, 655);
      await settle(page, 100);
      await page.keyboard.press('Escape');
      await page.mouse.move(640, 350);
      await settle(page, 1400);
      const laid = await blue();
      assert.ok(laid > 100, `the laid one shows: ${laid}`);
      await page.reload();
      await page.waitForFunction(() => window.ttfp?.ready, null, { timeout: 30000 });
      await settle(page, 2000);
      assert.deepEqual(await page.evaluate(() => ttfp.fireworks.map(p => [p.kind, p.state])), [['fountain', 'ready']]);
      await f.shot('fireworks-kept');
      const kept = await blue();
      assert.ok(kept > 0.7 * laid, `the kept one shows without a touch: ${kept} of ${laid}`);
      assert.deepEqual(f.errors, []);

      // The same page on a device that turns the fireworks down.
      await page.evaluate(() => { window.name = 'broken'; });
      await page.reload();
      await page.waitForFunction(() => window.ttfp?.ready && /cannot draw/.test(document.querySelector('#tend-said').textContent), null, { timeout: 30000 });
      assert.equal(await page.evaluate(() => ttfp.fireworks.length), 0, 'none stays unseen');
      await page.keyboard.press('c');
      await page.waitForFunction(() => window.made === 2 && document.querySelector('#rack').hidden);
      assert.equal(await f.pressed(), '', 'the tool goes away');
      assert.ok(f.errors.length && f.errors.splice(0).every(e => /no fireworks here/.test(e)), 'only the console hears why');
      await page.evaluate(() => { window.name = ''; });
      await page.keyboard.press('c');
      await settle(page, 1200);
      assert.equal(await f.pressed(), 'firework', 'a later try works');
      return f;
    },
    async tray() {
      const f = await open(390, 844, { touch: true, reduced: true, store: { ui: 100 } }), { page } = f, { touchscreen } = page;
      await page.keyboard.press('h');
      await page.tap('#embers');
      await touchscreen.tap(195, 300);
      // Some round logs are too thick to halve. A fresh twig always has room for one cut.
      await page.tap('[data-piece=twig]');
      await settle(page, 1500);
      const at = await f.middle();
      const choose = async tool => { if (!await f.has('tools')) await f.call(); await settle(page, 60); await page.tap(`[data-tool=${tool}]`); await f.hidden(tool); };
      for (const tool of ['chop', 'sweep']) {
        await choose(tool);
        await f.call();
        await settle(page, 60);
        await touchscreen.tap(...at);
        await f.hidden(`a tap with ${tool} below the tiles`);
        await settle(page, 60);
        // Reading the wood puts the tool away.
        assert.equal(await f.pressed(), tool, `${tool} stays in hand`);
        assert.equal(await f.wood(), 1, `${tool} waits`);
      }
      // The next tap works at once, and so does a stroke or a hold with the tiles still down.
      await choose('chop');
      await touchscreen.tap(...at);
      await settle(page, 60);
      assert.equal(await f.pressed(), 'chop');
      await page.tap('#intent');
      assert.equal(await f.pressed(), '', 'a finger can put the axe away');
      assert.equal(await f.wood(), 2, 'a tap chops');
      await settle(page, 800);
      // The halves can settle at different heights on the coals.
      const halves = [await f.middle(), await f.middle(1)].sort((a, b) => a[0] - b[0]);
      await choose('sweep');
      await f.call();
      await settle(page, 60);
      const finger = await hand(page, 'finger');
      await finger.down(20, halves[0][1]);
      for (const point of halves) await finger.move(...point);
      await finger.move(370, halves[1][1]);
      await finger.up();
      await settle(page, 60);
      assert.equal(await f.pressed(), 'sweep');
      await choose('sweep');
      assert.equal(await f.pressed(), '', 'tapping the same tile puts the broom away');
      assert.equal(await f.wood(), 0, 'a stroke below the tiles sweeps');
      await f.hidden('a stroke');
      return f;
    },
    async digits() {
      const check = async (w, h, ui) => {
        const f = await open(w, h, { touch: true, reduced: true, store: { ui } }), { page } = f;
        await f.embers();
        await f.call();
        await page.tap('[data-piece=twig]');
        await settle(page, 1900);
        const at = await f.middle(), wood = await f.wood();
        await page.tap('#probe');
        await page.touchscreen.tap(w * .28, h * .4);
        if (await page.locator('[data-close]').isVisible()) await page.tap('[data-close]');
        await f.call();
        await page.tap('[data-tool=sweep]');
        await settle(page, 250);
        const box = await page.locator('#lcd').boundingBox();
        assert.ok(at[0] > box.x && at[0] < box.x + box.width && at[1] > box.y && at[1] < box.y + box.height, 'twig behind compact readings');
        await page.touchscreen.tap(...at);
        assert.match(await f.pressed(), /sweep/);
        // Counting the wood dispatches pagehide, which puts the tool away.
        assert.equal(await f.wood(), wood, 'tapping the readings must not remove wood');
        await page.tap('#off');
        await f.call();
        await page.tap('[data-tool=sweep]');
        await page.touchscreen.tap(...at);
        await settle(page, 100);
        assert.ok(await f.wood() < wood, 'the same tap removes wood with the readings off');
        assert.deepEqual(f.errors, []);
        return f;
      };
      await (await check(320, 480, 150)).close();
      return check(568, 320, 125);
    },
    // Zoom in on the settings and close them. The fire that is left in sight lets a finger look around and two zoom back.
    async zoom() {
      const f = await open(390, 664, { touch: true, reduced: true }), { page } = f;
      const { cdp, lens, touch, pinch } = await screen(page);
      await page.evaluate(() => {
        window.downs = [];
        window.clicks = 0;
        addEventListener('pointerdown', e => downs.push(e.target), true);
        addEventListener('click', () => clicks++, true);
      });
      const press = s => page.evaluate(s => document.querySelector(s).click(), s);
      const middle = s => page.evaluate(s => {
        const { left, top, width, height } = document.querySelector(s).getBoundingClientRect(), { scale, offsetLeft, offsetTop } = visualViewport;
        return [(left + width / 2 - offsetLeft) * scale, (top + height / 2 - offsetTop) * scale];
      }, s);
      const drag = async (from, to) => {
        await touch('touchStart', from);
        for (let i = 1; i <= 12; i++) {
          await touch('touchMove', from.map((v, k) => v + (to[k] - v) * i / 12));
          await settle(page, 16);
        }
        const during = await page.evaluate(() => document.body.className);
        await touch('touchEnd');
        await settle(page);
        return during;
      };
      const left = [20, 330], right = [370, 330];
      const zoomed = async () => {
        await press('#gear');
        for (let i = 0; i < 6 && (await lens()).scale < 2; i++) await pinch([150, 200], [240, 200], 3);
        assert.ok((await lens()).scale >= 2, 'the settings zoom');
        await press('#embers');
        await settle(page);
      };
      /** Chrome ends a pinch when the fingers come close, so it can take several. */
      const back = async what => {
        for (let i = 0; i < 6 && (await lens()).scale > 1; i++) await pinch(left, right, .3);
        assert.equal((await lens()).scale, 1, `two fingers zoom back ${what}`);
        assert.equal(await f.has('zoomed'), false);
      };
      assert.equal(await pinch([150, 330], [240, 330], 2), 1, 'the fire at its own size keeps two fingers');
      await zoomed();
      await drag([195, 420], [195, 200]);
      const { y } = await lens();
      await drag([195, 200], [195, 420]);
      assert.ok((await lens()).y < y, 'a finger looks around');
      await back('with empty hands');
      // A tool keeps its finger, and so does the thermometer.
      for (const [name, take] of [['Remove', '[data-tool=sweep]'], ['the thermometer', '#probe']]) {
        await zoomed();
        await press(take);
        await settle(page);
        const held = await lens(), during = await drag([195, 300], [195, 420]);
        assert.deepEqual(await lens(), held, `${name} keeps its finger`);
        if (name === 'Remove') assert.match(during, /\bsweeping\b/, 'zoomed, Remove works');
        await back(`with ${name}`);
        if (name === 'Remove') assert.equal(await f.pressed(), 'sweep', 'zooming back keeps Remove');
        await page.keyboard.press('Escape');
      }
      // On the tiles and the instrument two fingers only zoom, whatever lies below them.
      for (const [call, a, b] of [[async () => page.touchscreen.tap(195, 330), '[data-piece=log]', '[data-tool=fuel]'], [() => press('#probe'), '[data-unit]', '[data-close]']]) {
        await call();
        await settle(page);
        await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
        await page.evaluate(s => document.querySelector(s).scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }), a);
        await settle(page);
        const look = () => page.evaluate(() => [document.querySelector('#thermo').className, document.querySelector('#thermo').hidden, document.querySelectorAll('.tile[aria-pressed=true]').length].join());
        const was = await look(), from = await middle(a), to = await middle(b);
        await page.evaluate(() => { downs.length = clicks = 0; });
        assert.ok(await pinch(from, to, .3) < 2, `two fingers on ${a} zoom`);
        assert.deepEqual(await page.evaluate(([a, b]) => [a, b].map((s, i) => !!downs[i]?.closest(s)), [a, b]), [true, true], `the fingers land on ${a} and ${b}`);
        assert.equal(await page.evaluate(() => clicks), 0, `${a} is not pressed`);
        assert.equal(await look(), was, `${a} does nothing`);
        await back(`after ${a}`);
      }
      assert.equal(await f.wood(), 0, 'no wood falls');
      return f;
    },
    // Two fingers with a tool in hand zoom. The first one can land on wood, and that wood stays.
    async pinch() {
      const pass = async (w, h) => {
        const f = await open(w, h, { touch: true, reduced: true }), { page } = f, { cdp, lens, touch, pinch } = await screen(page);
        const press = s => page.evaluate(s => document.querySelector(s).click(), s);
        await f.embers();
        await page.keyboard.press('a');
        await settle(page, 1800);
        const take = async (tool, scale) => {
          await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: scale });
          await settle(page);
          const { x, y } = await lens(), [left, top] = await f.middle();
          await press(`[data-tool=${tool}]`);
          // The first tap beside the tiles would only send them away.
          await f.hidden(tool);
          assert.equal(await f.pressed(), tool);
          assert.equal(await page.evaluate(at => document.elementFromPoint(...at).tagName, [left, top]), 'CANVAS', 'the log is in reach');
          return [[(left - x) * scale, (top - y) * scale], [left, top]];
        };
        const free = [w * .27, h * .29];
        for (const tool of ['sweep', 'chop']) for (const scale of [1.16, 1]) for (const first of ['the log', 'the free side']) {
          const what = `${w}×${h}, ${tool} at ${scale}, ${first} first`, [log] = await take(tool, scale);
          const after = await (first === 'the log' ? pinch(log, free, .25) : pinch(free, log, .25));
          assert.equal(after, 1, `${what}: two fingers zoom out`);
          assert.equal(await f.pressed(), tool, `${what}: the tool stays in hand`);
          assert.equal(await f.wood(), 1, `${what}: the log stays`);
        }
        // One finger still works, zoomed or not, and straight after a pinch.
        for (const [scale, after] of [[1.16], [1], [1.16, 'pinch']]) {
          let [at, home] = await take('sweep', scale);
          if (after) {
            assert.equal(await pinch(at, free, .25), 1);
            at = home;
          }
          await touch('touchStart', at);
          await settle(page, 45);
          await touch('touchEnd');
          await settle(page);
          assert.equal(await f.wood(), 0, `${w}×${h}: a tap removes at ${scale} ${after ?? ''}`);
          await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
          await settle(page);
          if (after) break;
          await page.keyboard.press('a');
          await settle(page, 1800);
        }
        return f;
      };
      const [f, g] = await Promise.all([pass(320, 568), pass(390, 664)]);
      await f.close();
      return g;
    },
    // The instrument hides what is behind it, so nothing can be removed there unseen.
    async glass() {
      const f = await open(390, 844, { touch: true, reduced: true }), { page } = f, { touchscreen } = page;
      await page.keyboard.press('h');
      await page.tap('#embers');
      await touchscreen.tap(195, 300);
      // A twig is short and low enough to vanish behind the instrument.
      await page.tap('[data-piece=twig]');
      await settle(page, 1500);
      const at = await f.middle(), wood = await f.wood();
      await page.tap('#probe');
      const box = await page.locator('#thermo-read').boundingBox();
      assert.ok(at[1] > box.y + 20 && at[0] > box.x + 20 && at[0] < box.x + box.width - 20, 'the twig lies behind the instrument');
      for (const pinned of [false, true]) for (const tool of ['sweep', 'chop', 'move']) {
        if (pinned && !await page.evaluate(() => document.querySelector('#thermo').matches('.pinned'))) await touchscreen.tap(195, 398);
        await f.call();
        await settle(page, 60);
        await page.tap(`[data-tool=${tool}]`);
        await touchscreen.tap(...at);
        assert.match(await f.pressed(), new RegExp(tool), `${tool} stays in hand`);
        const finger = await hand(page, 'finger');
        await finger.down(at[0], box.y - 40);
        await finger.move(...at);
        await finger.up();
        await settle(page, 60);
        assert.equal(await f.wood(), wood, `${tool} behind the instrument`);
        if (await page.locator('#intent').isVisible()) await page.tap('#intent');
      }
      await page.tap('#thermo [data-close]');
      const now = await f.middle();
      await f.call();
      await settle(page, 60);
      await page.tap('[data-tool=sweep]');
      await touchscreen.tap(...now);
      await settle(page, 60);
      assert.ok(await f.wood() < wood, 'with the instrument aside the twig can go');
      return f;
    },
    // The thermometer keeps its aim, its pin and its view while everything else goes on.
    async thermo() {
      const state = page => page.evaluate(() => {
        const t = document.querySelector('#thermo'), s = getComputedStyle(t);
        return t.hidden ? 'off' : [t.classList.contains('compact') ? 'readings' : 'instrument',
          document.querySelector('[data-scale]').hidden ? 'fire' : 'map', ...(t.classList.contains('pinned') ? ['pinned'] : [])].join(' ');
      });
      const aimed = page => page.evaluate(() => ['--x', '--v'].map(n => Number(document.querySelector('#thermo').style.getPropertyValue(n)).toFixed(3)).join());
      /** The figures and the reticle side by side, once nothing moves. */
      const apart = async (f, what) => {
        const tiles = await clear(f, what);
        const [spot, face] = await f.page.evaluate(() => ['#reticle', '#thermo.compact #lcd, #thermo:not(.compact) #thermo-read'].map(s => { const { left, top, right, bottom } = document.querySelector(s).getBoundingClientRect(); return { left, top, right, bottom }; }));
        const x = (spot.left + spot.right) / 2, y = (spot.top + spot.bottom) / 2;
        assert.ok(tiles || x + 14 < face.left || x - 14 > face.right || y + 14 < face.top || y - 14 > face.bottom, `${what}: the figures cover the spot`);
        return [x, y];
      };
      const desk = async () => {
        const f = await open(1280, 800), { page } = f, { mouse, keyboard } = page;
        await f.embers();
        const is = async (what, want) => assert.equal(await state(page), want, what);
        const go = async (key, want) => { await keyboard.press(key); await is(key, want); };
        await page.evaluate(() => {
          window.reads = 0;
          const map = GPUBuffer.prototype.mapAsync;
          GPUBuffer.prototype.mapAsync = function (...a) { window.reads++; return map.apply(this, a); };
        });
        const reads = async () => { await page.evaluate(() => { window.reads = 0; }); await settle(page, 900); return page.evaluate(() => window.reads); };
        assert.equal(await reads(), 0, 'nothing is read while it is off');
        for (const [key, look] of [['0', 'instrument'], ['t', 'readings']]) {
          await go(key, `${look} fire`);
          await go(key, `${look} map`);
          await go(key, 'off');
        }
        await go('i', 'readings map');
        await go('i', 'readings fire');
        await go('0', 'instrument fire');
        assert.ok(await reads() > 1, 'it reads while it is on');
        // On the way to its buttons the mouse crosses the fire. The aim goes back to where it held still.
        await mouse.move(400, 420);
        await settle(page);
        const spot = await aimed(page);
        await page.evaluate(() => addEventListener('pointermove', e => window.steps?.push(e.timeStamp), true));
        for (const [button, want] of [['[data-map]', 'instrument map'], ['[data-close]', 'readings map']]) {
          const b = await page.locator('#thermo ' + button).boundingBox();
          // A busy computer can stop the mouse half-way, and where it stops for a quarter second is an aim. Only a walk without a stop counts.
          let stop = Infinity;
          for (let walk = 0; walk < 5 && stop > 200; walk++) {
            if (walk) {
              await mouse.move(400, 420);
              await settle(page);
            }
            await page.evaluate(() => { window.steps = []; });
            await mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 20 });
            stop = await page.evaluate(() => Math.max(...window.steps.slice(1).map((t, i) => t - window.steps[i])));
          }
          assert.ok(stop <= 200, `the mouse stopped for ${stop} ms on every walk to ${button}`);
          assert.equal(await aimed(page), spot, `the way to ${button} is no aim`);
          await mouse.down();
          await mouse.up();
          await is(button, want);
          await mouse.move(400, 420, { steps: 5 });
          await settle(page);
        }
        await go('0', 'instrument map');
        await go('i', 'instrument fire');
        await mouse.click(400, 420);
        await is('a press on the fire', 'instrument fire pinned');
        const pin = await aimed(page);
        const holds = async (what, wood) => {
          await is(what, 'instrument fire pinned');
          assert.equal(await aimed(page), pin, `${what} moves the pin`);
          if (wood !== undefined) assert.equal(await f.wood(), wood, what);
        };
        // f.wood() leaves the page for a moment, which puts the tool away.
        await keyboard.press('4');
        assert.equal(await f.pressed(), 'log,probe');
        await mouse.click(300, 600);
        await settle(page, 100);
        await holds('placing a log', 1);
        await settle(page, 1200);
        await keyboard.press('7');
        await mouse.move(860, 500);
        await mouse.down();
        await mouse.move(900, 520, { steps: 5 });
        await holds('spraying');
        await mouse.up();
        const face = await page.locator('#lcd').boundingBox();
        await f.shot('thermo-pinned-water');
        for (const [key, name] of [['8', 'fuel'], ['9', 'torch'], ['2', 'chop'], ['3', 'sweep'], ['1', 'move']]) {
          await keyboard.press(key);
          assert.equal(await f.pressed(), await page.evaluate(n => [...document.querySelectorAll('.tile')].map(t => t.dataset.tool ?? t.dataset.piece ?? t.id).filter(i => i === n || i === 'probe').join(), name), name);
          await mouse.move(1000, 420);
          await mouse.down();
          await mouse.move(1020, 430, { steps: 4 });
          await mouse.up();
          await settle(page, 60);
          await holds(name);
        }
        // Escape puts the tool away, then the thermometer.
        await keyboard.press('7');
        await keyboard.press('Escape');
        assert.equal(await f.pressed(), 'probe');
        await holds('Escape with a tool');
        await page.setViewportSize({ width: 1100, height: 700 });
        await settle(page);
        await holds('a new window size');
        await page.setViewportSize({ width: 1280, height: 800 });
        await settle(page);
        await mouse.click(500, 420);
        await is('a second press', 'instrument fire');
        await go('Enter', 'instrument fire pinned');
        await go('u', 'instrument fire pinned');
        assert.ok(await page.evaluate(() => document.querySelector('#thermo').classList.contains('fahrenheit')));
        await go('Escape', 'off');
        await settle(page, 300);
        assert.equal(await reads(), 0, 'nothing is read once it is off again');
        return f;
      };
      const finger = async () => {
        const f = await open(390, 844, { touch: true, reduced: true, store: { meter: true } }), { page } = f;
        const is = async (what, want) => assert.equal(await state(page), want, what);
        const tile = async () => { await f.call(); await settle(page, 60); await page.tap('#probe'); };
        await tile();
        await page.touchscreen.tap(100, 400);
        await is('a tap', 'instrument fire pinned');
        const lean = () => page.evaluate(() => getComputedStyle(document.querySelector('#thermo-read')).transform);
        const still = await lean();
        await page.touchscreen.tap(320, 300);
        await is('a second tap', 'instrument fire');
        assert.equal(await lean(), still, 'it holds still with reduced motion');
        await page.tap('#thermo [data-map]');
        await page.tap('#thermo [data-close]');
        await is('its buttons', 'readings map');
        await tile();
        await is('the tile brings it back', 'instrument map');
        await tile();
        await is('and puts it away', 'off');
        assert.deepEqual(f.errors, []);
        await f.close();
      };
      // A larger size chosen before keeps the instrument and its keys on a phone, upright and on its side.
      const phone = async (ui, sideways) => {
        const sizes = [[390, 844], [844, 390]];
        if (sideways) sizes.reverse();
        const f = await open(...sizes[0], { touch: true, store: { meter: true, ui } }), { page } = f;
        const is = async (what, want) => assert.equal(await state(page), want, `${what} at ${ui}%`);
        const tile = async () => { await f.call(); await settle(page); await page.tap('#probe'); await f.hidden('a choice'); };
        const unit = () => page.evaluate(() => document.querySelector('#thermo').classList.contains('fahrenheit'));
        await tile();
        // Beside the instrument, which may stand in the middle.
        await page.touchscreen.tap(sizes[0][0] * .06, sizes[0][1] * .55);
        for (const [w, h] of [...sizes, sizes[0]]) {
          const what = `${w}x${h}`;
          await page.setViewportSize({ width: w, height: h });
          await settle(page);
          await is(what, 'instrument fire pinned');
          await apart(f, `${what} at ${ui}%`);
          const keys = await page.evaluate(() => [...document.querySelectorAll('#triggers button')].filter(b => b.checkVisibility()).map(b => { const r = b.getBoundingClientRect(); return [r.width, r.height, Math.min(r.left, r.top, innerWidth - r.right, innerHeight - r.bottom)]; }));
          assert.ok(keys.length === 3 && keys.every(([a, b, edge]) => a >= 44 && b >= 44 && edge >= 0), `${what} at ${ui}%: keys of ${keys}`);
          const was = await unit();
          await page.tap('#thermo [data-unit]');
          assert.equal(await unit(), !was, `${what} at ${ui}%: the unit`);
          await page.tap('#thermo [data-map]');
          await is(`${what}, the map`, 'instrument map pinned');
          await apart(f, `${what} at ${ui}% with the map`);
          await f.shot(`phone-${what}-${ui}`);
          await page.tap('#thermo [data-map]');
          await is(`${what}, the fire`, 'instrument fire pinned');
          await f.call();
          await clear(f, `${what} at ${ui}% with the tiles`);
          await f.shot(`phone-${what}-${ui}-tiles`);
          await page.touchscreen.tap(w / 2, h * .6);
          await f.hidden('a second tap');
        }
        // Readings alone are a choice, and stay one when the phone turns.
        await page.tap('#thermo [data-close]');
        for (const [w, h] of [...sizes].reverse()) {
          await page.setViewportSize({ width: w, height: h });
          await settle(page);
          await is(`${w}x${h}, closed`, 'readings fire pinned');
        }
        await tile();
        await is('the tile brings it back', 'instrument fire pinned');
        assert.deepEqual(f.errors, []);
        await f.close();
      };
      // Each larger size chosen in the settings leaves the instrument as large or larger, with its keys in reach.
      const larger = async () => {
        const f = await open(480, 700, { touch: true, reduced: true, store: { meter: true, ui: 67 } }), { page } = f;
        const wide = () => page.evaluate(() => document.querySelector('#thermo-read').getBoundingClientRect().width);
        await page.keyboard.press('0');
        for (const [w, h] of [[480, 700], [540, 720]]) {
          await page.setViewportSize({ width: w, height: h });
          let was = 0;
          for (const ui of [67, 100, 125, 150]) {
            const what = `${w}x${h} at ${ui}%`;
            await page.keyboard.press('h');
            await page.tap('#screen');
            await page.tap(`label:has([name=ui][value="${ui}"])`);
            await page.keyboard.press('Escape');
            await clear(f, what);
            const now = await wide();
            assert.ok(now >= was - .5, `${what}: the instrument shrinks from ${was} to ${now}`);
            was = now;
            for (const map of ['instrument map', 'instrument fire']) {
              await page.tap('#thermo [data-map]');
              assert.equal(await state(page), map, what);
            }
            await f.shot(`larger-${w}x${h}-${ui}`);
          }
        }
        assert.deepEqual(f.errors, []);
        await f.close();
      };
      // A finger refines the spot it holds, and nothing but another touch of the fire moves it.
      const drag = async () => {
        const f = await open(390, 844, { touch: true }), { page } = f;
        const is = async (what, want) => assert.equal(await state(page), want, what);
        const cdp = await page.context().newCDPSession(page);
        const touch = (type, ...points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
        const slide = async (from, to) => {
          await touch('touchStart', from);
          for (let i = 1; i <= 8; i++) await touch('touchMove', from.map((v, k) => v + (to[k] - v) * i / 8));
        };
        const at = async (x, y) => assert.equal(await aimed(page), [(x - 195) / 844, y / 844].map(v => v.toFixed(3)).join());
        await page.keyboard.press('0');
        await page.touchscreen.tap(150, 480);
        await is('a tap', 'instrument fire pinned');
        // Check before the next GPU sample can hide a blank display during a drag.
        await page.waitForFunction(() => /\d/.test(document.querySelector('#lcd strong').textContent));
        const readings = await page.evaluateHandle(() => {
          const seen = [], value = document.querySelector('#lcd strong');
          const read = () => seen.push(value.textContent);
          window.addEventListener('pointermove', read);
          window.addEventListener('pointerup', () => window.removeEventListener('pointermove', read), { once: true });
          return seen;
        });
        await slide([150, 480], [230, 520]);
        await is('a drag', 'instrument fire pinned');
        await touch('touchEnd');
        const during = await readings.jsonValue();
        assert.ok(during.length && during.every(text => /\d/.test(text)), `readings during drag: ${during}`);
        await is('a drag that ended', 'instrument fire pinned');
        await at(230, 520);
        await page.keyboard.press('7');
        await slide([90, 400], [110, 440]);
        await touch('touchEnd');
        await is('water elsewhere', 'instrument fire pinned');
        await at(230, 520);
        await page.keyboard.press('Escape');
        // A gesture that the system takes over never happened, and a second finger aims at nothing.
        await slide([230, 520], [300, 420]);
        await touch('touchCancel');
        await is('a cancelled drag', 'instrument fire pinned');
        await at(230, 520);
        await touch('touchStart', [230, 520]);
        await touch('touchStart', [230, 520], [60, 300]);
        await touch('touchMove', [230, 520], [90, 380]);
        await touch('touchEnd', [230, 520]);
        await touch('touchCancel');
        await at(230, 520);
        await is('a second finger', 'instrument fire pinned');
        // The second finger can land on a key of the instrument.
        const key = await page.locator('#thermo [data-map]').boundingBox(), on = [key.x + key.width / 2, key.y + key.height / 2];
        await slide([230, 520], [120, 400]);
        await touch('touchStart', [120, 400], on);
        await touch('touchMove', [150, 380], on);
        await touch('touchEnd', on);
        await touch('touchEnd');
        await at(230, 520);
        await is('a second finger on a key', 'instrument fire pinned');
        // With the tiles down a tap only sends them away.
        await f.call();
        await page.touchscreen.tap(120, 400);
        await f.hidden('a tap below the tiles');
        await at(230, 520);
        await is('that tap', 'instrument fire pinned');
        // A trembling tap is a tap.
        await touch('touchStart', [230, 520]);
        await touch('touchMove', [234, 523]);
        await touch('touchEnd');
        await is('a trembling tap', 'instrument fire');
        await slide([120, 420], [150, 500]);
        await touch('touchEnd');
        await is('a drag from nothing held', 'instrument fire pinned');
        await at(150, 500);
        await page.touchscreen.tap(150, 500);
        await is('a tap that releases', 'instrument fire');
        assert.deepEqual(f.errors, []);
        await f.close();
      };
      // A spot near the lower edge stays in sight, whatever shows the figures and however the window changes.
      const sight = async () => {
        const f = await open(390, 844, { touch: true, store: { meter: true } }), { page } = f, { keyboard } = page;
        const is = async (what, want) => assert.equal(await state(page), want, what);
        await keyboard.press('t');
        await page.touchscreen.tap(195, 680);
        await is('a tap low on the bare readings', 'readings fire pinned');
        const spot = await aimed(page);
        await apart(f, 'low with the readings');
        await keyboard.press('0');
        await is('0', 'instrument fire pinned');
        assert.equal(await aimed(page), spot);
        const at = await apart(f, 'low with the instrument');
        await f.shot('sight-phone');
        await page.touchscreen.tap(...at);
        await is('a tap on the spot', 'instrument fire');
        await page.touchscreen.tap(...at);
        await is('and again', 'instrument fire pinned');
        await page.tap('#thermo [data-map]');
        await is('its key', 'instrument map pinned');
        await apart(f, 'low with the map');
        await f.shot('sight-phone-map');
        for (const [w, h, look] of [[320, 480, 'readings'], [320, 320, 'readings'], [236, 220, 'readings'], [480, 320, 'readings'], [844, 390, 'instrument'], [1280, 800, 'instrument'], [390, 844, 'instrument']]) {
          await page.setViewportSize({ width: w, height: h });
          await apart(f, `held in ${w}x${h}`);
          await is(`${w}x${h}`, `${look} map pinned`);
          assert.equal(await aimed(page), spot, `${w}x${h} moves the pin`);
          await f.shot(`sight-${w}x${h}`);
        }
        for (const [w, h] of [[390, 844], [320, 480], [1280, 800]]) {
          await page.setViewportSize({ width: w, height: h });
          for (const look of w > 320 ? ['0', 't'] : ['0']) {
            await keyboard.press('Escape');
            await keyboard.press(look);
            for (let i = 0; i < 10; i++) {
              await keyboard.press('Shift+ArrowDown');
              if (i % 3 === 0) await apart(f, `arrows in ${w}x${h} with ${look}`);
            }
          }
        }
        // The smallest windows keep the whole round in reach of a finger.
        await keyboard.press('Escape');
        for (const [w, h] of [[320, 480], [320, 320], [236, 220]]) {
          await page.setViewportSize({ width: w, height: h });
          await settle(page);
          for (const want of ['readings fire', 'readings map', 'off']) {
            await f.call();
            await clear(f, `${w}x${h}, ${want} with the tiles`);
            await page.tap('#probe');
            await is(`${w}x${h}`, want);
            await f.hidden('a choice');
            if (want === 'off') continue;
            await page.touchscreen.tap(w / 2, h * .6);
            await is('a tap on the fire', `${want} pinned`);
            await apart(f, `${w}x${h}, ${want}`);
            await f.shot(`small-${w}x${h}-${want.replace(' ', '-')}`);
            await page.touchscreen.tap(w / 2, h * .6);
          }
        }
        assert.deepEqual(f.errors, []);
        await f.close();
      };
      const remote = async () => {
        const f = await open(1280, 720), { page } = f, { keyboard } = page;
        await keyboard.press('ArrowLeft');
        for (let i = 0; i < 7; i++) await keyboard.press('ArrowRight');
        await keyboard.press('Enter');
        assert.equal(await state(page), 'instrument fire');
        await keyboard.down('ArrowUp');
        for (let i = 0; i < 90; i++) await keyboard.down('ArrowUp');
        await keyboard.up('ArrowUp');
        const on = () => page.evaluate(() => { const e = document.activeElement; return ['data-unit', 'data-map', 'data-close'].find(a => e.hasAttribute(a)) ?? (e.id || e.tagName); });
        await keyboard.press('ArrowUp');
        assert.equal(await on(), 'data-close');
        await keyboard.press('ArrowLeft');
        await keyboard.press('Enter');
        assert.equal(await state(page), 'instrument map');
        // Put aside with its own key, it says where Up leads now.
        const hint = (sel) => page.evaluate(s => getComputedStyle(document.querySelector(s), '::before').content, sel);
        await keyboard.press('ArrowRight');
        await keyboard.press('ArrowDown');
        assert.match(await hint('#triggers'), /for buttons/);
        await keyboard.press('ArrowUp');
        await keyboard.press('Enter');
        assert.equal(await state(page), 'readings map');
        assert.match(await hint('#lcd'), /for tools/);
        await f.shot('remote-readings');
        await keyboard.press('ArrowUp');
        assert.equal(await on(), 'probe');
        await keyboard.press('Enter');
        assert.equal(await state(page), 'instrument map');
        for (const want of ['data-close', 'probe']) {
          await keyboard.press('ArrowUp');
          assert.equal(await on(), want);
        }
        await keyboard.press('Enter');
        assert.equal(await state(page), 'off');
        assert.deepEqual(f.errors, []);
        await f.close();
      };
      const sizes = async () => {
        const f = await open(1920, 969, { store: { meter: true } }), { page } = f;
        await page.keyboard.press('0');
        await page.keyboard.press('i');
        for (const [w, h] of [[1920, 969], [1024, 768], [844, 390], [600, 800], [480, 320], [390, 844], [320, 480], [320, 320], [236, 220]]) {
          await page.setViewportSize({ width: w, height: h });
          const bare = w < 350 || h < 360;
          for (const look of bare ? ['readings'] : ['instrument', 'readings']) for (const [x, y] of [[w - 4, h * .7], [4, 4]]) {
            const what = `${w}x${h} ${look}`;
            await page.mouse.move(x, h - 5);
            await page.mouse.move(x, y);
            await clear(f, what);
            assert.equal(await page.evaluate(() => {
              const box = document.querySelector('#lcd').getBoundingClientRect();
              return [...document.querySelectorAll('#lcd > :not(.said, b)')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.left < box.left || r.right > box.right || r.top < box.top || r.bottom > box.bottom); }).length;
            }), 0, `${what}: a reading leaves the display`);
            const keys = await page.evaluate(() => [...document.querySelectorAll('#triggers button')].filter(b => b.checkVisibility()).map(b => { const r = b.getBoundingClientRect(); return Math.min(r.width, r.height); }));
            assert.ok(keys.length === (look === 'readings' ? 0 : 3) && keys.every(k => k >= 44), `${what}: keys of ${keys.map(k => k.toFixed(1))}`);
            if (y > 4) await f.shot(`thermo-${w}x${h}-${look}`);
            else if (look === 'instrument') await page.keyboard.press('t');
          }
          if (!bare) await page.keyboard.press('0');
        }
        return f;
      };
      const [f, g] = await Promise.all([desk().then(async f => (await drag(), f)), sizes(), finger().then(remote), sight(), phone(125).then(() => phone(150, true)), larger()]);
      assert.deepEqual(g.errors, []);
      await g.close();
      return f;
    },
    // What stands over the fire has one scale, whatever the window, the chosen size or the browser's zoom.
    async scale() {
      const sizes = (page) => page.evaluate(() => {
        const px = (s, of = 'fontSize') => parseFloat(getComputedStyle(document.querySelector(s))[of]);
        const tall = s => document.querySelector(s).getBoundingClientRect().height;
        // The lit part of a digit, and what the meter draws of its canvas.
        const glance = document.querySelector('#thermo').classList.contains('compact') ? tall('#lcd .figure svg') * 22 / 26 : 0;
        return { tile: tall('#gear'), hint: px('#held'), key: px('#intent kbd'), name: px('.tip'), glance, meter: tall('#meter') * 22 / 50, map: px('[data-scale]'), reticle: tall('#reticle') };
      });
      const show = async (f) => { for (const key of ['t', 'i', '1']) await f.page.keyboard.press(key); await settle(f.page); return sizes(f.page); };
      const wide = async (ui) => {
        const f = await open(3780, 1500, { store: { meter: true, ui } }), k = ui / 100, now = await show(f);
        const want = { tile: 88, hint: 21, key: 17.85, name: 19.5, meter: 33, map: 18.75, reticle: 51 };
        for (const [part, size] of Object.entries(want)) assert.ok(Math.abs(now[part] - size * k) < 0.5, `${part} is ${now[part]} at ${ui}%`);
        assert.ok(now.glance >= now.meter, `the reading ${now.glance} is no less than the meter ${now.meter}`);
        await clear(f, `wide at ${ui}%`);
        await f.page.mouse.move(1890, 90);
        await f.shown('the top');
        await clear(f, `wide at ${ui}% with the tiles`);
        await f.shot(`scale-wide-${ui}`);
        return f;
      };
      const small = async (...chosen) => {
        for (const ui of chosen) {
          const f = await open(1440, 900, { store: { meter: true, ui } });
          for (const [w, h] of [[1440, 900], [1024, 768], [1280, 600], [844, 390], [600, 800], [390, 844], [320, 480], [320, 320], [480, 320]]) {
            await f.page.setViewportSize({ width: w, height: h });
            // A new size puts the tool away, after a moment.
            await settle(f.page);
            if (await f.pressed() === '') for (const key of ['t', 'i']) await f.page.keyboard.press(key);
            if (!(await f.pressed()).includes('move')) await f.page.keyboard.press('1');
            const what = `${w}x${h} at ${ui}%`;
            await f.page.mouse.move(w / 2, h * .5);
            await clear(f, what);
            assert.ok(await f.page.isVisible('#held'), `${what}: no hint`);
            const now = await sizes(f.page);
            assert.ok(now.hint >= 14 && now.key >= 11.5 && now.name >= 13 && now.map >= 12.5, `${what}: ${JSON.stringify(now)}`);
            assert.ok(now.tile >= 43.9, what);
            // The reading is the first thing to see, also beside the meter.
            assert.ok(now.glance >= 0.85 * now.meter, `${what}: ${now.glance} beside ${now.meter}`);
            const inside = await f.page.evaluate(() => ['#held', '#lcd', '[data-scale]'].every(s => { const r = document.querySelector(s).getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }));
            assert.ok(inside, `${what}: something leaves the window`);
            if (ui > 100) await f.shot(`scale-${w}x${h}-${ui}`);
            await f.page.mouse.move(w / 2, 20);
            await f.shown(what);
            await clear(f, `${what} with the tiles`);
          }
          assert.deepEqual(f.errors, []);
          await f.close();
        }
      };
      const [f] = await Promise.all([wide(100), wide(150).then(async f => (assert.deepEqual(f.errors, []), await f.close())), small(67, 125), small(100, 150)]);
      return f;
    },
    async layout() {
      const f = await open(1920, 969, { store: { meter: true } }), { page } = f;
      for (const [w, h] of [[1920, 969], [1366, 657], [1024, 768], [844, 390], [692, 400], [600, 800], [390, 844], [480, 320], [320, 480], [236, 420]]) {
        await page.setViewportSize({ width: w, height: h });
        await settle(page, 250);
        await page.mouse.move(w / 2, h - 20);
        await page.mouse.move(w / 2, 30);
        await f.shown(`${w}x${h}`);
        assert.equal(await clear(f, `${w}x${h}`), 13);
        await page.click('#gear');
        assert.equal(await page.evaluate(() => document.querySelector('#roomier').checkVisibility()), w <= 600, `${w}x${h}: the hint is for small screens`);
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
    async lighting() {
      // A slow start says so, until the first frame or a failure takes its place.
      const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8'), at = html.indexOf('<script>') + 8, end = html.indexOf('</script>', at);
      let send = '', hold, release = () => {}, reached = () => {};
      const server = createServer(async (_, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.write(html.slice(0, at));
        reached();
        await hold;
        res.end(send);
      }).listen(0, '127.0.0.1');
      await once(server, 'listening');
      const watched = () => {
        const { animate } = Element.prototype;
        window.fades = [];
        Element.prototype.animate = function (...args) { const a = animate.apply(this, args); if (this.matches('canvas')) window.fades.push(a.effect.getTiming().duration); return a; };
      };
      const visit = async (what, { script = html.slice(at, end), address = '', init, wait = true, ...options } = {}) => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...options });
        context.setDefaultTimeout(20000);
        await context.addInitScript(watched);
        if (init) await context.addInitScript(init);
        const page = await context.newPage(), status = page.locator('#lighting'), started = new Promise(resolve => { reached = resolve; });
        send = script + html.slice(end);
        hold = new Promise(resolve => { release = resolve; });
        const loaded = page.goto(`http://127.0.0.1:${server.address().port}/${address}`);
        // A check that fails first closes the page under it.
        loaded.catch(() => {});
        await started;
        if (wait) {
          // The script has not arrived yet.
          const delay = await page.waitForFunction(() => document.querySelector('#lighting')?.getAnimations()[0]?.effect.getTiming().delay).then(d => d.jsonValue());
          assert.ok(delay >= 300, `${what}: a quick start flashes the status`);
          await page.waitForFunction(() => { const e = document.querySelector('#lighting'); return e && getComputedStyle(e).opacity === '1'; });
          assert.equal(await page.getByRole('status').filter({ hasText: 'Lighting the fire…' }).count(), 1, what);
          assert.equal(await status.evaluate(e => getComputedStyle(e).pointerEvents), 'none', what);
          if (shots) await page.screenshot({ path: join(shots, `lighting-${what.replaceAll(' ', '-')}.png`) });
        }
        release();
        await loaded;
        return { page, status, context };
      };
      try {
        // Errors of something else in the page, such as an extension, are no reason to give up.
        const noise = () => { let n = 0; setInterval(() => { if (n++ % 2) JSON.parse('{'); throw new Error('unrelated'); }, 40); };
        for (const [what, options] of [['fire', { init: noise }], ['still', { address: '?still=1', reducedMotion: 'reduce', viewport: { width: 390, height: 844 } }]]) {
          const { page, status, context } = await visit(what, options);
          await status.waitFor({ state: 'detached' });
          const now = await page.evaluate(() => ({ ready: window.ttfp.ready, steps: window.ttfp.steps, message: !document.querySelector('#message').hidden, canvas: !document.querySelector('canvas').hidden }));
          assert.ok(now.ready && now.canvas && !now.message, `${what}: ${JSON.stringify(now)}`);
          // The first fire follows the status soon. A fresh one takes its time, and with less motion neither fades.
          await page.keyboard.press('r');
          const [first, fresh] = await page.evaluate(() => window.fades);
          if (what === 'still') {
            assert.equal(now.steps, 0, what);
            assert.equal(first, undefined, what);
          } else assert.ok(first <= 500 && fresh > first, `${what}: ${first}, ${fresh}`);
          if (shots) await page.screenshot({ path: join(shots, `lighting-${what}-after.png`) });
          await context.close();
        }
        {
          // A pause can come before the first frame of the loop. Its photo is then the first picture.
          const { page, status, context } = await visit('pause', { init: () => {
            const next = window.requestAnimationFrame.bind(window);
            window.requestAnimationFrame = f => window.free || !('started' in (document.body?.dataset ?? {})) ? next(f) : 0;
          } });
          await page.waitForFunction(() => window.ttfp?.ready, null, { polling: 50 });
          assert.equal(await status.count(), 1, 'no frame yet');
          await page.keyboard.press('p');
          await page.locator('#paused[open]').waitFor();
          await status.waitFor({ state: 'detached', timeout: 5000 });
          await page.locator('#photo[href]').waitFor();
          assert.equal(await page.evaluate(() => window.ttfp.steps), 0, 'the loop has not run');
          if (shots) await page.screenshot({ path: join(shots, 'lighting-pause-after.png') });
          await page.evaluate(() => { window.free = true; });
          await page.keyboard.press('p');
          await page.waitForFunction(() => window.ttfp.steps > 0 && !document.querySelector('#paused').open);
          await context.close();
        }
        {
          // A queue that cannot tell when the first frame is done must not leave the status over the fire.
          const { page, status, context } = await visit('queue', { init: () => {
            const { onSubmittedWorkDone } = GPUQueue.prototype;
            window.told = [];
            const { error } = console;
            console.error = (...args) => { window.told.push(args.map(String).join(' ')); error.apply(console, args); };
            GPUQueue.prototype.onSubmittedWorkDone = function () {
              GPUQueue.prototype.onSubmittedWorkDone = onSubmittedWorkDone;
              return Promise.reject(new Error('no word from the queue'));
            };
          } });
          await status.waitFor({ state: 'detached', timeout: 5000 });
          await page.waitForFunction(() => window.ttfp?.steps > 0);
          assert.deepEqual(await page.evaluate(() => window.told), ['Error: no word from the queue']);
          assert.ok(!await page.isVisible('#message'));
          await context.close();
        }
        for (const [what, options, why] of [
          ['no WebGPU', { init: () => delete Navigator.prototype.gpu }, /WebGPU is not available/],
          ['no adapter', { init: () => { GPU.prototype.requestAdapter = async () => null; } }, /no graphics adapter/],
          ['no device', { init: () => { GPUAdapter.prototype.requestDevice = async () => { throw new Error('no device today'); }; } }, /no device today/],
          // The start itself went well, but its picture never comes, in the loop or in the photo of an early pause.
          ['no picture', { init: () => { GPUCanvasContext.prototype.getCurrentTexture = () => { throw new Error('no picture today'); }; } }, /no picture today/],
          ['no picture in a pause', { press: 'p', init: () => {
            const next = window.requestAnimationFrame.bind(window);
            window.requestAnimationFrame = f => 'started' in (document.body?.dataset ?? {}) ? 0 : next(f);
            GPUCanvasContext.prototype.getCurrentTexture = () => { throw new Error('no picture today'); };
          } }, /no picture today/],
          ['a script it cannot read', { script: 'let = = 1;' }, /could not start/],
          ['a script that stops', { script: 'throw new Error("stopped");' }, /could not start/],
        ]) {
          const { press, ...rest } = options, { page, status, context } = await visit(what, rest), thrown = [];
          page.on('pageerror', e => thrown.push(e.message));
          if (press) {
            await page.waitForFunction(() => window.ttfp?.ready, null, { polling: 50 });
            await page.keyboard.press(press);
          }
          await page.locator('#message').waitFor({ state: 'visible' });
          assert.ok(!await page.evaluate(() => document.querySelector('#paused').open), what);
          if (press) assert.deepEqual(thrown, ['no picture today'], `${what}: the console keeps the error`);
          assert.equal(await status.count(), 0, what);
          assert.match(await page.innerText('#message'), why, what);
          await context.close();
        }
        const without = await visit('no scripts', { javaScriptEnabled: false, wait: false });
        assert.ok(!await without.status.isVisible(), 'no scripts');
        await without.context.close();
      } finally {
        release();
        server.close();
        server.closeAllConnections();
      }
      return open(1280, 720);
    },
    async explore() {
      // The links wait in Settings and ask the network for nothing until one is chosen. Then the fire stays as it is.
      const links = [
        ['explore', 'Explore TTasks', 'https://ttasks.app/'],
        ['toad', 'tumbletoad.dev', 'https://tumbletoad.dev/'],
        ['source', 'TT Fireplace on GitHub', 'https://github.com/tumbletoad/ttfp'],
        ['posts', 'TumbleToad on X', 'https://x.com/tumbletoaddev'],
      ];
      const visit = async (width, height, how, options) => {
        const asked = [], went = () => asked.filter(r => r.isNavigationRequest()).map(r => r.url());
        const f = await open(width, height, { ...options, outside: asked }), { page } = f, { keyboard } = page, what = `${width}x${height}, ${how}`;
        assert.equal(await page.title(), 'TT Fireplace');
        assert.equal(await page.locator('meta[property="og:title"]').getAttribute('content'), 'TT Fireplace — An Interactive Fireplace');
        const all = page.locator('#links a[href^="http"]');
        const edition = page.locator('#edition');
        const notes = 'https://github.com/tumbletoad/ttfp/blob/main/web/CHANGELOG.md';
        await settle(page);
        assert.ok(!await edition.isVisible());
        assert.equal(await all.filter({ visible: true }).count(), 0, `${what}: only in Settings`);
        if (how === 'finger') {
          await page.touchscreen.tap(width / 2, height * 0.3);
          await f.shown(what);
          await settle(page);
          await page.touchscreen.tap(...await page.locator('#gear').boundingBox().then(b => [b.x + b.width / 2, b.y + b.height / 2]));
        } else await keyboard.press('h');
        await all.first().scrollIntoViewIfNeeded();
        await settle(page);
        assert.equal(await all.count(), links.length);
        const p = await page.locator('#panel').boundingBox(), tops = new Set();
        for (const [id, name] of links) {
          const link = page.getByRole('link', { name, exact: true }), b = await link.boundingBox();
          assert.equal(await link.getAttribute('id'), id);
          assert.ok(b.height >= 43.9 && b.width >= 43.9, `${what}, ${name}: ${b.width}x${b.height}`);
          assert.ok(b.x >= p.x && b.x + b.width <= p.x + p.width && b.y >= p.y && b.y + b.height <= p.y + p.height + 1, `${what}: ${name} leaves the panel`);
          tops.add(Math.round(b.y));
        }
        assert.equal(tops.size, 1, `${what}: the links wrap`);
        assert.equal(await page.locator('#toad').innerText(), 'tumbletoad.dev', what);
        await f.shot(`explore-${width}x${height}`);
        if (width < 400) {
          // Another system's font is wider. The two marks stay side by side, whatever happens to the words.
          const wider = await page.addStyleTag({ content: '#links a { letter-spacing: .07em; }' });
          for (const w of [width, 236]) {
            await page.setViewportSize({ width: w, height });
            await settle(page);
            await page.locator('#posts').scrollIntoViewIfNeeded();
            const [a, b, q] = await Promise.all(['#source', '#posts', '#panel'].map(id => page.locator(id).boundingBox()));
            assert.ok(Math.abs(a.y - b.y) < 1 && b.x > a.x, `${w}x${height}: the marks part`);
            assert.ok(b.x + b.width <= q.x + q.width && !await page.evaluate(() => { const e = document.querySelector('#fire'); return e.scrollWidth > e.clientWidth + 1; }), `${w}x${height}: the links leave the panel`);
            await f.shot(`explore-${w}x${height}-wide-font`);
          }
          await wider.evaluate(e => e.remove());
          await page.setViewportSize({ width, height });
          await settle(page);
          await all.first().scrollIntoViewIfNeeded();
        }
        assert.deepEqual(asked.map(r => r.url()), [], `${what}: nothing before one is chosen`);
        const version = await page.evaluate(() => document.documentElement.dataset.version.split('+')[0].slice(4));
        assert.equal(await edition.innerText(), version);
        const reading = page.waitForEvent('popup');
        if (how === 'finger') await edition.tap();
        else if (how === 'mouse') await edition.click();
        else {
          for (let i = 0; i < 5 && await f.focus() !== 'edition'; i++) await keyboard.press(how === 'remote' ? 'ArrowUp' : 'Shift+Tab');
          assert.equal(await f.focus(), 'edition');
          await keyboard.press('Enter');
        }
        const tab = await reading;
        await tab.waitForLoadState();
        assert.equal(tab.url(), notes);
        assert.deepEqual(await tab.evaluate(() => [window.opener, document.referrer]), [null, '']);
        await tab.close();
        await page.bringToFront();
        assert.ok(await page.evaluate(() => window.ttfp.ready && document.querySelector('#panel').open));
        assert.deepEqual(went(), [notes]);
        asked.length = 0;
        await page.locator('#hearth').focus();
        const seen = [];
        for (const [id, name, site] of links) {
          const link = page.locator('#' + id), opened = page.waitForEvent('popup');
          if (how === 'finger') await link.tap();
          else if (how === 'mouse') await link.click();
          else {
            // A remote goes down from row to row, then along the links.
            const next = how !== 'remote' ? 'Tab' : id === 'explore' ? 'ArrowDown' : 'ArrowRight';
            for (let i = 0; i < 20 && await f.focus() !== id; i++) seen.push(await f.focus()), await keyboard.press(next);
            assert.equal(await f.focus(), id, what);
            assert.notEqual(await link.evaluate(e => getComputedStyle(e).outlineStyle), 'none', `${what}: the focus shows`);
            if (id === 'toad') await f.shot(`explore-${width}x${height}-focus`);
            await keyboard.press('Enter');
          }
          const away = await opened;
          await away.waitForLoadState();
          assert.equal(away.url(), site);
          assert.deepEqual(await away.evaluate(() => [window.opener, document.referrer]), [null, ''], name);
          assert.equal((await asked.find(r => r.url() === site).allHeaders()).referer, undefined, name);
          await away.close();
          await page.bringToFront();
          assert.ok(page.url().startsWith(origin) && await page.evaluate(() => window.ttfp.ready && document.querySelector('#panel').open), `${what}: the fire stays`);
        }
        if (how === 'remote') {
          assert.ok(seen.includes('relight'), seen.join());
          await keyboard.press('ArrowLeft');
          assert.equal(await f.focus(), 'source', 'Left goes back');
        }
        const sites = links.map(l => l[2]);
        assert.deepEqual(went(), sites, what);
        // Without a network the page still works and only the new tab would fail.
        await page.context().setOffline(true);
        await keyboard.press('Escape');
        await keyboard.press('h');
        assert.equal(await all.filter({ visible: true }).count(), links.length, what);
        assert.doesNotMatch(await page.locator('#panel').textContent(), /support@|email support/i);
        assert.equal(await page.locator('a[href^="mailto:"]').count(), 0);
        for (const tab of ['screen', 'keys', 'hearth']) {
          await page.click('#' + tab);
          assert.ok(await edition.isVisible());
          assert.equal(await edition.getAttribute('href'), notes);
          const footer = page.getByRole('navigation', { name: 'Links' });
          await footer.scrollIntoViewIfNeeded();
          assert.deepEqual(await footer.getByRole('link').evaluateAll(as => as.map(a => a.href)), sites, tab);
          if (how === 'keyboard' || how === 'remote') {
            for (let i = 0; i < 20 && await f.focus() !== 'explore'; i++) await keyboard.press(how === 'keyboard' ? 'Tab' : 'ArrowDown');
            assert.equal(await f.focus(), 'explore', tab);
            await keyboard.press(how === 'keyboard' ? 'Tab' : 'ArrowRight');
            assert.equal(await f.focus(), 'toad', tab);
          }
          await f.shot(`links-${tab}-${width}x${height}`);
        }
        assert.deepEqual(went(), sites, what);
        assert.deepEqual(f.errors, []);
        return f;
      };
      for (const args of [[1920, 969, 'keyboard'], [1280, 720, 'remote'], [390, 844, 'finger', { touch: true }], [320, 480, 'finger', { touch: true }]]) {
        const f = await visit(...args);
        await f.close();
      }
      return visit(1366, 657, 'mouse');
    },
    async settings() {
      // While a size changes with the settings open, only the tiles in sight can be pressed.
      const resized = async () => {
        const f = await open(1280, 720, { reduced: true }), { page } = f, { mouse, keyboard } = page;
        const ui = size => page.click(`[name=ui][value="${size}"]`);
        const show = async () => { await mouse.move(200, 600); await keyboard.press('h'); await page.click('#screen'); };
        const spot = async () => { const b = await page.locator('[data-tool=move]').boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
        const wide = () => page.setViewportSize({ width: 1280, height: 720 }), low = () => page.setViewportSize({ width: 1280, height: 420 });
        await show();
        const seen = await spot();
        for (const [what, away, back] of [['interface size', () => ui(150), () => ui(100)], ['window', low, wide]]) {
          await away();
          await f.hidden(`${what}, no room`);
          await back();
          await f.shown(`${what}, room again`);
          await settle(page);
          await mouse.click(...await spot());
          assert.equal(await f.pressed(), 'move', `${what}: a tile in sight`);
          await keyboard.press('Escape');
          await show();
          for (const where of ['where it was', 'where it waits']) {
            await away();
            await f.hidden(`${what}, no room`);
            await settle(page);
            const [x, y] = where === 'where it was' ? seen : await spot();
            await mouse.click(x, Math.max(2, y));
            assert.equal(await page.evaluate(() => document.querySelector('#panel').open), false, 'a press beside the settings closes them');
            assert.equal(await f.pressed(), '', `${what}: a tile out of sight, ${where}`);
            await show();
            await back();
            await f.shown(`${what}, room again`);
          }
        }
        await mouse.click(...await spot());
        assert.equal(await f.pressed(), 'move', 'a tile in sight after all of it');
        assert.deepEqual(f.errors, []);
        await f.close();
      };
      await resized();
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
  // The longest goes first.
  const queue = Object.entries(checks).filter(([name]) => !only || only === name).sort(([a], [b]) => Number(b === 'carry') - Number(a === 'carry'));
  await Promise.all([0, 1, 2].map(async () => { while (queue.length) await run(queue.shift()); }));
});
