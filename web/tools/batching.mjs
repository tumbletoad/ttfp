// Checks that the fire does not depend on how a display's frames hand out its solver
// steps. One to four steps at a time, each on a fresh page with the same seed,
// must leave the projection and the picture the same to the bit.
// Check a fresh fire, a change of spread and a warm grid transfer between steps.
// Builds the page first, then runs it in headless Chrome with WebGPU and never opens a
// window.
//
//   node tools/batching.mjs [--steps 60] [--chrome <path>]

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { opt, withChrome } from './chrome.mjs';

const steps = Number(opt('steps', '60'));
if (!Number.isSafeInteger(steps) || steps < 1) throw Error('--steps needs a positive whole number');

const built = spawnSync(process.execPath, ['build.mjs'], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: 'inherit' });
if (built.status !== 0) process.exit(built.status ?? 1);

// Each case: a canvas, the address's settings, and what happens, in steps and changes.
const cases = [
  { name: 'a fresh fire', size: [1280, 720], query: '', script: [steps] },
  { name: 'spread 0.9 to 0.8, 128 rows', size: [960, 360], query: '&grid=128&spread=0.9', script: [steps, { spread: 0.8 }, 42] },
  { name: 'hot wood, 192 rows to 128', size: [720, 450], query: '&grid=192', script: [481, { grid: 128 }, 30] },
];

let failed = false;
await withChrome({ flags: ['--ignore-gpu-blocklist'] }, async (browser, origin) => {
  for (const c of cases) {
    const runs = [];
    for (const per of [1, 2, 3, 4]) {
      const context = await browser.newContext({ viewport: { width: c.size[0], height: c.size[1] }, deviceScaleFactor: 1 });
      const tab = await context.newPage();
      await tab.goto(`${origin}/?seed=1&still=1${c.query}`);
      await tab.waitForFunction(() => window.ttfp?.ready || !document.getElementById('message').hidden, null, { timeout: 30000 });
      const fields = await tab.evaluate(
        async ([script, k]) => {
          const t = window.ttfp;
          if (!t?.ready) throw Error(document.getElementById('message').textContent);
          for (const s of script) {
            const step = t.steps;
            if (typeof s === 'number') {
              await t.batched(s, k);
              if (t.steps !== step + s) throw Error(`expected step ${step + s}, reached ${t.steps}`);
            } else if ('grid' in s) {
              t.grid(s.grid);
              const { grid, volume, flow, solver } = t.size;
              if (grid[1] !== s.grid || solver !== '3d' || volume[1] !== s.grid / 2 || flow[1] !== s.grid / 4) throw Error('wrong grid');
              const { light } = await t.lightRows(0, s.grid);
              if (t.steps !== step || !light.some(x => x > 0.1)) throw Error('fire went out between steps');
            } else t.set(s);
          }
          const { f, at, gas } = await t.readFront();
          // Half floats: an all-ones exponent is infinity or not a number.
          if (!f.every(Number.isFinite) || gas.some(x => (x & 0x7c00) === 0x7c00)) throw Error('non-finite projection');
          // A stale lighting pass can change the picture alone. Blend both steps as the display does.
          const { rgba } = await t.capture(0.5);
          const hash = async (data) => new Uint8Array(await crypto.subtle.digest('SHA-256', data)).join();
          const hashes = { picture: await hash(rgba), gas: await hash(gas) };
          const starts = Object.entries(at).sort((x, y) => x[1] - y[1]);
          for (let i = 0; i < starts.length; i++) {
            const [name, from] = starts[i];
            hashes[name] = await hash(f.subarray(from, starts[i + 1]?.[1]));
          }
          return hashes;
        },
        [c.script, per],
      );
      runs.push({ per, fields });
      await context.close();
    }
    const [first, ...rest] = runs;
    const steps = c.script.filter((s) => typeof s === 'number').reduce((a, b) => a + b, 0);
    for (const r of rest) {
      const differ = Object.keys(first.fields).filter((k) => first.fields[k] !== r.fields[k]);
      const verdict = differ.length ? `differ in ${differ.join(', ')}` : 'the same to the bit';
      console.log(`${c.name}, ${steps} steps, ${r.per} at a time against 1 at a time: ${verdict}`);
      if (differ.length) failed = true;
    }
  }
});
process.exitCode = failed ? 1 : 0;
