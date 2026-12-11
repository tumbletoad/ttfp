// Compiles every shader module the page builds, in headless Chrome, and prints the
// compiler's messages with the file and line they point at. Never opens a window.
//
//   node tools/check-wgsl.mjs

import { chromium } from 'playwright-core';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const read = (f) => readFileSync(new URL(`../src/gpu/${f}.wgsl`, import.meta.url), 'utf8');
const modules = {
  solver: ['noise', 'grid', 'solver'],
  fire: ['noise', 'grid', 'scene', 'fire'],
  sparks: ['noise', 'grid', 'sparks'],
  emit: ['noise', 'light', 'emit'],
  pyramid: ['pyramid'],
  frame: ['noise', 'light', 'frame'],
  composite: ['light', 'composite'],
  surfaces: ['noise', 'scene', 'surfaces'],
  tone: ['tone'],
  volume: ['noise', 'grid', 'vol', 'volume'],
  voxel: ['noise', 'scene', 'vol', 'voxel'],
  march: ['light', 'vol', 'march'],
};
const sources = Object.fromEntries(
  Object.entries(modules).map(([name, parts]) => {
    const lines = [];
    for (const p of parts) for (const [i] of read(p).split('\n').entries()) lines.push(`${p}.wgsl:${i + 1}`);
    return [name, { code: parts.map(read).join(''), lines }];
  }),
);

const server = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<p>check</p>')).listen(0, '127.0.0.1');
await new Promise((r) => server.on('listening', r));
const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe', process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--enable-unsafe-webgpu'] });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const result = await page.evaluate(async (src) => {
    const adapter = await navigator.gpu.requestAdapter();
    const device = await adapter.requestDevice();
    const out = {};
    for (const [name, { code }] of Object.entries(src)) {
      const m = device.createShaderModule({ code });
      const info = await m.getCompilationInfo();
      out[name] = info.messages.map((x) => ({ type: x.type, line: x.lineNum, col: x.linePos, text: x.message }));
    }
    return out;
  }, Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, { code: v.code }])));
  let bad = 0;
  for (const [name, msgs] of Object.entries(result)) {
    for (const m of msgs) {
      if (m.type === 'error') bad++;
      console.log(`${name}: ${m.type} at ${sources[name].lines[m.line - 1] ?? m.line}:${m.col}: ${m.text}`);
    }
  }
  console.log(bad ? `${bad} errors` : 'all modules compile');
  process.exitCode = bad ? 1 : 0;
} finally {
  await browser.close();
  server.close();
}
