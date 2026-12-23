// Check every shader module the page builds. Chrome compiles the readable sources
// on an adapter. CI checks both builds on the CPU, without launching a browser.
//
//   node tools/check-wgsl.mjs
//   node tools/check-wgsl.mjs --offline

import { readWgsl } from './wgsl.mjs';
import { cameraWgsl } from '../src/camera.ts';
import { modules } from '../src/shaders.ts';

function assemble(parts, readable) {
  const lines = [];
  let code = '';
  for (const p of parts) {
    const source = p === 'camera' ? cameraWgsl : readWgsl(new URL(`../src/gpu/${p}.wgsl`, import.meta.url), readable);
    code += source;
    const file = p === 'camera' ? 'camera.ts (generated WGSL)' : `${p}.wgsl`;
    for (const [i] of source.split('\n').slice(0, -1).entries()) lines.push(`${file}:${i + 1}`);
  }
  return { code, lines };
}

if (process.argv.includes('--offline')) {
  await checkOffline();
} else {
  const { withChrome } = await import('./chrome.mjs');
  await withChrome({ page: '<p>check</p>', headers: { 'content-type': 'text/html' } }, check);
}

async function checkOffline() {
  const { parseWgsl, validate, nagaVersion } = await import('naga-wasm');
  for (const readable of [true, false]) {
    for (const [name, parts] of Object.entries(modules)) {
      const { code, lines } = assemble(parts, readable);
      let shader;
      try {
        shader = parseWgsl(code);
        validate(shader).free();
      } catch (error) {
        if (!error.formatted) throw error;
        const pos = error.formatted.match(/wgsl:(\d+):(\d+)/);
        const at = pos ? ` at ${lines[pos[1] - 1] ?? pos[1]}:${pos[2]}` : '';
        console.error(`${name} (${readable ? 'readable' : 'minified'})${at}: ${readable ? error.formatted : error.message}`);
        process.exitCode = 1;
        return;
      } finally {
        shader?.free();
      }
    }
  }
  console.log(`All ${Object.keys(modules).length} modules pass Naga ${nagaVersion}, readable and minified`);
}

async function check(browser, origin) {
  const sources = Object.fromEntries(Object.entries(modules).map(([name, parts]) => [name, assemble(parts, true)]));
  const page = await browser.newPage();
  await page.goto(`${origin}/`);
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
}
