// The 3D solver seen from the side, after 12 s of fire, averaged along the middle half
// of the bed: heat (to 1300 K over the room), soot (to 0.25), and the flow toward the
// viewer (blue) or away from them (yellow, to 0.5 m/s). The back wall is on the left of
// each panel, the open front on the right. Four pixels a cell.
//
//   node tools/volume-side.mjs --out side.png --extra "&intensity=100"

import { chromium } from 'playwright-core';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { deflateSync } from 'node:zlib';

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const out = opt('out', 'local-frames/side.png');
const executablePath = [opt('chrome'), process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && existsSync(p));

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};

const page = readFileSync(new URL('../dist/index.html', import.meta.url));
const server = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page)).listen(0, '127.0.0.1');
await new Promise((r) => server.on('listening', r));
const browser = await chromium.launch({ executablePath, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
try {
  const tab = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  await tab.goto(`http://127.0.0.1:${server.address().port}/?seed=1&still=1&solver=3d${opt('extra', '')}`);
  await tab.waitForFunction(() => window.ttfp?.ready, null, { timeout: 30000 });
  await tab.evaluate(() => window.ttfp.run(12));
  const s = await tab.evaluate(() => window.ttfp.side());
  const S = 4;
  const panel = s.nz * S + S;
  const W = 3 * panel - S;
  const H = s.ny * S;
  const raw = Buffer.alloc((3 * W + 1) * H);
  for (let py = 0; py < H; py++) {
    const y = s.ny - 1 - Math.floor(py / S);
    for (let px = 0; px < W; px++) {
      const p = Math.floor(px / panel);
      const z = Math.floor((px - p * panel) / S);
      if (z >= s.nz) continue;
      const k = y * s.nz + z;
      let rgb = [0, 0, 0];
      if (p === 0) rgb = [255, 102, 0].map((c) => c * Math.min(s.heat[k] / 1300, 1));
      if (p === 1) rgb = [255, 255, 255].map((c) => c * Math.min(s.soot[k] / 0.25, 1));
      if (p === 2) {
        const v = Math.max(-1, Math.min(1, s.w[k] / 0.5));
        rgb = v > 0 ? [0, 0, 255 * v] : [-255 * v, -255 * v, 0];
      }
      raw.set(rgb.map(Math.round), py * (3 * W + 1) + 1 + 3 * px);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
  console.log(out);
} finally {
  await browser.close();
  server.close();
}
