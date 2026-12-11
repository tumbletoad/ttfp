// Checks the profiler against the page without it. Runs the built page in headless
// Chrome, alternating a plain run, whose passes are timed whole, with a run under
// `profile`, the same fire and the same size each time, and records each with
// `ttfp.record`. A frame's GPU work depends on its solver steps (0 to 3), so it compares
// like with like: for each number of steps, each plain pass's time per frame with the
// sum of its stages' under `profile`, over the frames whose every stage was timed, both
// as spans and as own times; and the frame's union of spans, its GPU time, on both
// sides. Where the GPU runs passes side by side a span holds the work beside it, which
// splitting a pass changes; own times share that work out. A number of steps that only
// one side has is named, not compared. For every CPU stage it
// compares the time of the stages inside it with its own. Never opens a window. Run it
// under the machine's lock for timed work.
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

/**
 * For each number of steps a drawn frame had: the frames drawn, the fully timed ones, each
 * pass's GPU ms per timed frame (whole, or the sum of its stages) as spans and as own
 * times, and the frame's sum of spans and their union per timed frame, the work of
 * changes (`event/`) included.
 */
function perPass(r) {
  const out = {};
  const blank = () => ({ drawn: 0, frames: 0, ms: {}, own: {}, sumMs: 0, unionMs: 0 });
  for (const f of r.frames) if (f.drawn) (out[f.steps] ??= blank()).drawn++;
  for (const g of r.gpu.bySteps) {
    const o = (out[g.steps] ??= blank());
    o.frames = g.frames;
    o.sumMs = g.sumMs / g.frames;
    o.unionMs = g.unionMs / g.frames;
    for (const key of ['ms', 'own']) {
      for (const [name, total] of Object.entries(g[key])) {
        const pass = name.split('/')[0];
        // The work of a change is in no pass of the step or the frame, and only the profiled side times it.
        if (pass === 'event') continue;
        o[key][pass] = (o[key][pass] ?? 0) + total / g.frames;
      }
    }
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

// Fewer timed frames than this in a run, and a number of steps does not count for it.
const FEWEST = 20;
const plainPass = plain.map(perPass);
const profPass = profiled.map(perPass);
const allSteps = [...new Set([...plainPass, ...profPass].flatMap((p) => Object.keys(p).map(Number)))].sort((a, b) => a - b);
const methodOf = (pass) => {
  const names = profiled[0].gpu.stages.filter((s) => s.name.split('/')[0] === pass).map((s) => s.name);
  return names.length === 1 && names[0] === pass ? 'pass' : method;
};
const range = (xs) => ({ median: r4(median(xs)), min: r4(Math.min(...xs)), max: r4(Math.max(...xs)) });
const gpu = allSteps.map((steps) => {
  const of = (ps, k) => ps.map((p) => p[steps]?.[k] ?? 0);
  const a = plainPass.map((p) => p[steps]).filter((g) => g && g.frames >= FEWEST);
  const b = profPass.map((p) => p[steps]).filter((g) => g && g.frames >= FEWEST);
  const group = { steps, drawn: { plain: of(plainPass, 'drawn'), profiled: of(profPass, 'drawn') }, frames: { plain: of(plainPass, 'frames'), profiled: of(profPass, 'frames') } };
  if (a.length === 0 || b.length === 0) {
    const sides = [a.length ? '' : 'without profile', b.length ? '' : 'under profile'].filter(Boolean).join(' or ');
    return { ...group, matched: false, why: `no run ${sides} has ${FEWEST} fully timed frames of ${steps} steps` };
  }
  const compare = (pa, pb) => {
    const diff = median(pb) - median(pa);
    return { plainMs: range(pa), profiledMs: range(pb), diffMs: r4(diff), diffPct: Math.round((1000 * diff) / median(pa)) / 10 };
  };
  const side = (key, pass) => [a.map((g) => g[key][pass] ?? NaN), b.map((g) => g[key][pass] ?? NaN)];
  const passes = Object.keys(a[0].ms).map((pass) => ({ pass, method: methodOf(pass), span: compare(...side('ms', pass)), own: compare(...side('own', pass)) }));
  const frameMs = { sum: compare(a.map((g) => g.sumMs), b.map((g) => g.sumMs)), union: compare(a.map((g) => g.unionMs), b.map((g) => g.unionMs)) };
  return { ...group, matched: true, runs: { plain: a.length, profiled: b.length }, frameMs, passes };
});
const coverage = (rs) => rs.map((r) => ({ timed: r.gpu.framesTimed, partial: r.gpu.framesPartial, untimed: r.gpu.framesUntimed }));
const cpu = {};
for (const r of profiled) {
  for (const s of r.profile?.cpu ?? []) {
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
  gpuUnavailable: profiled[0].profile?.gpuUnavailable ?? null,
  coverage: { plain: coverage(plain), profiled: coverage(profiled) },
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
for (const g of gpu) {
  console.log(`\n${g.steps} steps a frame, drawn / fully timed frames per run: plain ${g.drawn.plain.map((d, i) => `${d}/${g.frames.plain[i]}`).join(' ')}, profiled ${g.drawn.profiled.map((d, i) => `${d}/${g.frames.profiled[i]}`).join(' ')}`);
  if (!g.matched) {
    console.log(`not compared: ${g.why}`);
    continue;
  }
  const cell = (c) => `${c.plainMs.median} [${c.plainMs.min}–${c.plainMs.max}] | ${c.profiledMs.median} [${c.profiledMs.min}–${c.profiledMs.max}] | ${c.diffMs >= 0 ? '+' : ''}${c.diffMs} ms, ${c.diffPct >= 0 ? '+' : ''}${c.diffPct}%`;
  const { sum, union } = g.frameMs;
  console.log(`frame, median ms per timed frame, plain against profiled with the work of changes: union ${union.plainMs.median} against ${union.profiledMs.median} (${union.diffPct}%), sum of spans ${sum.plainMs.median} against ${sum.profiledMs.median}; the passes overlap by ${r4(sum.plainMs.median - union.plainMs.median)} ms plain, ${r4(sum.profiledMs.median - union.profiledMs.median)} ms profiled`);
  console.log('| pass | method | span plain median [min–max] ms | span profiled | diff | own plain | own profiled | diff |');
  console.log('|---|---|---|---|---|---|---|---|');
  for (const p of g.passes) console.log(`| ${p.pass} | ${p.method} | ${cell(p.span)} | ${cell(p.own)} |`);
}
