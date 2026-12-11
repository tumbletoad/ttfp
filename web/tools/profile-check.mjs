// Checks the profiler against the page without it. Runs the built page in headless
// Chrome, alternating a plain run, whose passes are timed whole, with a run under
// `profile`, the same fire and the same size each time, and records each with
// `ttfp.record`. For every pass it compares the plain pass's time per run with the sum
// of its stages' under `profile`, and for every CPU stage the time of the stages inside
// it with its own. Never opens a window. Run it under the machine's lock for timed work.
//
//   node tools/profile-check.mjs [--runs 5] [--seconds 20] [--warmup 10] [--size 1280x720]
//     [--profile split] [--extra "&grid=256"] [--args "--use-webgpu-adapter=swiftshader"]
//     [--out check.json] [--chrome PATH]

import { chromium } from 'playwright-core';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const runs = Number(opt('runs', '5'));
const seconds = Number(opt('seconds', '20'));
const warmup = Number(opt('warmup', '10'));
const [w, h] = opt('size', '1280x720').split('x').map(Number);
const profile = opt('profile', '');
const fire = `seed=1&intensity=60&spread=0.9&draft=0.5&chimney=0.5&sparks=0.5&quality=high&fps=60${opt('extra', '')}`;
const executablePath = [
  opt('chrome'),
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
]
  .filter(Boolean)
  .find((p) => existsSync(p));

const page = readFileSync(new URL('../dist/index.html', import.meta.url));
// Cross-origin isolated, so the page's clock steps 5 µs, not 100.
const server = createServer((_, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' });
  res.end(page);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.on('listening', r));
const base = `http://127.0.0.1:${server.address().port}/?${fire}`;

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-webgpu-developer-features', ...opt('args', '').split(' ').filter(Boolean)],
});

async function record(query) {
  const tab = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  try {
    await tab.goto(base + query);
    await tab.waitForFunction(() => window.ttfp?.ready || !document.getElementById('message').hidden, null, { timeout: 120000 });
    await tab.waitForTimeout(warmup * 1000);
    return await tab.evaluate((s) => window.ttfp.record(s), seconds);
  } finally {
    await tab.close();
  }
}

/** Each pass's GPU ms per time it ran: whole, or as the sum of its stages per time the pass ran. */
function perPass(r) {
  const out = {};
  const byParent = {};
  for (const s of r.gpu.stages) (byParent[s.name.split('/')[0]] ??= []).push(s);
  for (const [parent, stages] of Object.entries(byParent)) {
    // Each stage runs once each time its pass does, but for one that runs only at times (`front/quench`).
    const times = Math.max(...stages.map((s) => s.runs));
    out[parent] = { ms: stages.reduce((a, s) => a + s.totalMs, 0) / times, skipped: stages.reduce((a, s) => a + s.skipped, 0) };
  }
  return out;
}

const median = (xs) => {
  const s = xs.slice().sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const r4 = (x) => Math.round(x * 1e4) / 1e4;

const plain = [];
const profiled = [];
let method;
try {
  for (let i = 0; i < runs; i++) {
    plain.push(await record('&timing'));
    const p = await record(profile ? `&profile=${profile}` : '&profile');
    method = p.profile?.method;
    profiled.push(p);
    console.error(`round ${i + 1} of ${runs}`);
  }
} finally {
  await browser.close();
  server.close();
}

const plainPass = plain.map(perPass);
const profPass = profiled.map(perPass);
const gpu = Object.keys(plainPass[0]).map((pass) => {
  const a = plainPass.map((p) => p[pass]?.ms ?? NaN);
  const b = profPass.map((p) => p[pass]?.ms ?? NaN);
  const stages = profiled[0].gpu.stages.filter((s) => s.name.split('/')[0] === pass);
  const diff = median(b) - median(a);
  return {
    pass,
    stages: stages.map((s) => s.name),
    method: stages.length === 1 && stages[0].name === pass ? 'pass' : method,
    plainMs: { median: r4(median(a)), min: r4(Math.min(...a)), max: r4(Math.max(...a)) },
    profiledMs: { median: r4(median(b)), min: r4(Math.min(...b)), max: r4(Math.max(...b)) },
    diffMs: r4(diff),
    diffPct: Math.round((1000 * diff) / median(a)) / 10,
    skipped: { plain: plainPass.reduce((x, p) => x + (p[pass]?.skipped ?? 0), 0), profiled: profPass.reduce((x, p) => x + (p[pass]?.skipped ?? 0), 0) },
  };
});
const frameMs = (rs) => rs.map((r) => {
  const g = r.frames.filter((f) => f.gpuMs !== null).map((f) => f.gpuMs);
  return g.reduce((a, b) => a + b, 0) / g.length;
});
const stepsPerFrame = (rs) => rs.map((r) => {
  const d = r.frames.filter((f) => f.drawn);
  return d.reduce((a, f) => a + f.steps, 0) / d.length;
});
const cpu = {};
for (const r of profiled) {
  for (const s of r.profile.cpu) {
    const c = (cpu[s.name] ??= { parents: s.parents, runs: 0, totalMs: 0, childMs: 0, over: 0 });
    c.runs += s.runs;
    c.totalMs += s.totalMs;
    c.childMs += s.childMs;
    c.over += s.over;
  }
}
const result = {
  size: [w, h],
  fire,
  runs,
  seconds,
  method,
  clockStepMs: profiled[0].clock.stepMs,
  quantumNs: profiled[0].gpu.quantumNs,
  adapter: profiled[0].adapter,
  gpuFrameMs: { plain: frameMs(plain).map(r4), profiled: frameMs(profiled).map(r4) },
  stepsPerFrame: { plain: stepsPerFrame(plain).map(r4), profiled: stepsPerFrame(profiled).map(r4) },
  gpu,
  cpu: Object.entries(cpu).map(([name, c]) => ({
    name,
    parents: c.parents,
    runs: c.runs,
    meanMs: r4(c.totalMs / c.runs),
    childMs: r4(c.childMs / c.runs),
    selfMs: r4((c.totalMs - c.childMs) / c.runs),
    over: c.over,
  })),
};
const out = opt('out');
if (out) writeFileSync(out, JSON.stringify({ result, plain, profiled }));
console.log(JSON.stringify(result, null, 1));
