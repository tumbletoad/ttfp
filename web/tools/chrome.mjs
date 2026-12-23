// The Chrome the tools launch, and the flags this system needs for WebGPU on its real GPU.

import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';

const PLACES = {
  win32: ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'],
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  linux: ['/usr/bin/google-chrome'],
};

// Without these, headless Chrome on Linux gives WebGPU its CPU adapter, SwiftShader, which
// compiles shaders without the driver and is too slow for the checks.
const FLAGS = {
  linux: ['--enable-features=Vulkan', '--use-angle=vulkan'],
};

/**
 * `chosen` (a tool's --chrome), else CHROME, else this system's usual place, and the flags
 * this system needs: {executablePath, args}. Each tool adds its own flags to `args`.
 */
export function chrome(chosen) {
  const executablePath = [chosen, process.env.CHROME, ...(PLACES[process.platform] ?? [])].find((p) => p && existsSync(p));
  return { executablePath, args: FLAGS[process.platform] ?? [] };
}

export function opt(name, fallback) {
  const i = process.argv.indexOf(`--${name}`, 2);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

/** A fresh context per fire. A failed start displays a reason and never installs the hooks. */
export async function openFire(browser, url, [width, height], { errors, timeout = 30000 } = {}) {
  const tab = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  if (errors) {
    tab.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text());
    });
    tab.on('pageerror', (e) => errors.push(String(e)));
  }
  await tab.goto(url);
  await tab.waitForFunction(() => {
    const message = document.getElementById('message');
    if (message && !message.hidden) throw new Error(`the page failed: ${message.innerText.trim()}`);
    return window.ttfp?.ready;
  }, null, { timeout });
  return tab;
}

/** Give each tool its own loopback origin for WebGPU, including tools that open several pages. */
export async function withChrome(options, run) {
  const { page = readFileSync(new URL('../dist/index.html', import.meta.url)), flags = [], headers } = options;
  const { executablePath, args } = chrome(opt('chrome'));
  const server = createServer((_, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers });
    res.end(page);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  try {
    browser = await chromium.launch({ executablePath, headless: true, args: [...args, '--enable-unsafe-webgpu', ...flags] });
    return await run(browser, `http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
    await browser?.close();
  }
}
