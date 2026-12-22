// Compiles every shader module the page builds, in headless Chrome, and prints the
// compiler's messages with the file and line they point at. Never opens a window.
//
//   node tools/check-wgsl.mjs

import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chrome } from './chrome.mjs';
import { cameraWgsl } from '../src/camera.ts';

const modules = {
  plume: ['camera', 'noise', 'grid', 'plume'],
  voxel: ['camera', 'noise', 'scene', 'voxel'],
  fire: ['noise', 'grid', 'fire'],
  sparks: ['noise', 'grid', 'sparks'],
  emit: ['camera', 'noise', 'view', 'light', 'emit'],
  pyramid: ['pyramid'],
  frame: ['view', 'frame'],
  composite: ['camera', 'view', 'light', 'material', 'composite', 'heat-map'],
  surfaces: ['camera', 'noise', 'scene', 'material', 'carry', 'surfaces'],
  tone: ['tone'],
  roast: ['camera', 'view', 'light', 'held', 'roast'],
  chestnuts: ['camera', 'view', 'light', 'held', 'chestnuts'],
  letter: ['camera', 'view', 'light', 'held', 'letter'],
};
const sources = Object.fromEntries(
  Object.entries(modules).map(([name, parts]) => {
    const lines = [];
    let code = '';
    for (const p of parts) {
      const source = p === 'camera' ? cameraWgsl : readFileSync(new URL(`../src/gpu/${p}.wgsl`, import.meta.url), 'utf8');
      code += source;
      for (const [i] of source.split('\n').slice(0, -1).entries()) lines.push(p === 'camera' ? 'camera.ts' : `${p}.wgsl:${i + 1}`);
    }
    return [name, { code, lines }];
  }),
);

const server = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<p>check</p>')).listen(0, '127.0.0.1');
await new Promise((r) => server.on('listening', r));
const asked = process.argv.indexOf('--chrome');
const { executablePath, args } = chrome(asked > 0 ? process.argv[asked + 1] : undefined);
const browser = await chromium.launch({ executablePath, headless: true, args: [...args, '--enable-unsafe-webgpu'] });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const result = await page.evaluate(async (src) => {
    const adapter = await navigator.gpu.requestAdapter();
    const device = await adapter.requestDevice();
    const out = { adapter: `${adapter.info.vendor} ${adapter.info.architecture}`, modules: {} };
    for (const [name, { code }] of Object.entries(src)) {
      const m = device.createShaderModule({ code });
      const info = await m.getCompilationInfo();
      out.modules[name] = info.messages.map((x) => ({ type: x.type, line: x.lineNum, col: x.linePos, text: x.message }));
    }
    return out;
  }, Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, { code: v.code }])));
  let bad = 0;
  for (const [name, msgs] of Object.entries(result.modules)) {
    for (const m of msgs) {
      if (m.type === 'error') bad++;
      console.log(`${name}: ${m.type} at ${sources[name].lines[m.line - 1] ?? m.line}:${m.col}: ${m.text}`);
    }
  }
  // The adapter shows whether the driver compiled them, or a CPU fallback such as SwiftShader.
  console.log(`${bad ? `${bad} errors` : 'all modules compile'} on ${result.adapter}`);
  process.exitCode = bad ? 1 : 0;
} finally {
  await browser.close();
  server.close();
}
