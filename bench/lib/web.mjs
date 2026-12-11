// The web side, the same on every OS: serve the built page, start a Chrome of our own, size
// its window from the page's own report, and talk to the page.

import { spawn } from 'node:child_process';
import { readFileSync, rmSync, mkdtempSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, page as attach } from './cdp.mjs';
import { disown, own, ownDir } from './slot.mjs';

/**
 * Serves `pages` ({path: html}) on a free local port. The isolation headers give
 * performance.now() and rAF times their fine resolution; the page needs nothing else.
 */
export async function serve(pages) {
  const server = createServer((req, res) => {
    const body = pages[new URL(req.url, 'http://x').pathname];
    if (body === undefined) return res.writeHead(404).end();
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
    }).end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

export const BLANK = '<!doctype html><meta charset=utf-8><title>TTFP bench</title><body style="margin:0;background:#000">';

/**
 * Starts Chrome ({path, flags} from the adapter) with a fresh profile of its own on `url`, as
 * an app window with no tab strip.
 * `launched(pid)`, the adapter's focus request (adapters/interface.mjs `focus`), starts at
 * the spawn, so it asks for the focus as the window opens, not after the page is ready.
 * Returns {cdp, page, pid, profile, close()}; on a failure it closes what it opened and throws.
 */
export async function launchChrome({ chrome, url, launched }) {
  const profile = mkdtempSync(join(tmpdir(), 'ttfp-bench-chrome-'));
  ownDir(profile);
  const child = spawn(chrome.path, [
    ...chrome.flags,
    `--user-data-dir=${profile}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-crash-restore-bubble',
    // Timestamp queries at full resolution, as on every machine (PLAN D5).
    '--enable-webgpu-developer-features',
    // The window is ours and in front; these keep a covered window from being throttled.
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--window-position=0,0',
    `--app=${url}`,
  ], { stdio: 'ignore', detached: true });
  own(child.pid);
  const focused = launched?.(child.pid).catch(() => false);
  const exited = new Promise((r) => child.on('exit', r));
  let cdp = null;
  const close = async () => {
    if (cdp) { await cdp.send('Browser.close', {}, undefined, 5000).catch(() => {}); cdp.close(); }
    await Promise.race([exited, sleep(5000)]);
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await Promise.race([exited, sleep(2000)]); }
    disown(child.pid);
    rmSync(profile, { recursive: true, force: true });
  };
  try {
    const portFile = join(profile, 'DevToolsActivePort');
    const portWait = deadline(10_000, () => 'Chrome opened no debugging port in 10 s');
    while (!existsSync(portFile)) await portWait(sleep(50));
    const port = Number(readFileSync(portFile, 'utf8').split('\n')[0]);
    const pageWait = deadline(5000, () => `Chrome showed no page in 5 s (${cdp ? 'no page target' : 'no debugging connection'})`);
    cdp = await pageWait(connect(port));
    let pg = null;
    while (!pg) pg = await pageWait(attach(cdp).catch(() => sleep(50).then(() => null)));
    // The app window may still be committing its first page, with no context to run script in.
    let ready = null, asking = false;
    const readyWait = deadline(5000, () => `Chrome's first page was not complete in 5 s (${asking ? 'its last evaluation went unanswered' : ready ?? 'no context'})`);
    while (ready !== 'complete') {
      asking = true;
      ready = await readyWait(pg.eval('document.readyState').catch(() => null));
      asking = false;
      if (ready !== 'complete') await readyWait(sleep(50));
    }
    await focused;
    return { cdp, page: pg, pid: child.pid, profile, close };
  } catch (e) {
    await close();
    throw e;
  }
}

const VIEW = '({ w: innerWidth, h: innerHeight, ow: outerWidth, oh: outerHeight, dpr: devicePixelRatio, sw: screen.width, sh: screen.height })';

/**
 * Sizes the window so the page's viewport is `px` [w, h] device pixels, or full screen when
 * `px` is null, and returns the viewport the page reports. The whole of it has one deadline,
 * `ms`, so an unanswered call fails it with the step it was on.
 */
export async function sizeWindow({ cdp, page }, px, ms = 10_000) {
  let step = 'finding the window';
  const within = deadline(ms, () => `Chrome's window was not sized in ${ms / 1000} s (${step})`);
  const { windowId } = await within(cdp.send('Browser.getWindowForTarget', { targetId: page.targetId }));
  if (!px) {
    step = 'going full screen';
    await within(cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'fullscreen' } }));
    await within(sleep(1500)); // the full-screen animation
    step = 'reading the viewport';
    return within(page.eval(VIEW));
  }
  step = 'restoring the window';
  await within(cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } }));
  // A window not yet shown reports an outer size of 0 and a stale viewport; sizing from those
  // shrinks it to its minimum, where the page stays hidden.
  let v = {};
  for (;;) {
    step = `waiting for it to be shown, outer size ${v.ow ?? '?'}x${v.oh ?? '?'}`;
    v = await within(page.eval(VIEW).catch(() => ({})));
    if (v.ow > 0 && v.oh > 0) break;
    await within(sleep(50));
  }
  for (let i = 0; i < 4; i++) {
    const want = [px[0] / v.dpr, px[1] / v.dpr];
    if (v.w === want[0] && v.h === want[1]) break;
    step = `resizing, viewport ${v.w}x${v.h} pt for ${want[0]}x${want[1]}`;
    const bounds = { left: 0, top: 0, width: Math.round(want[0] + v.ow - v.w), height: Math.round(want[1] + v.oh - v.h) };
    await within(cdp.send('Browser.setWindowBounds', { windowId, bounds }));
    await within(sleep(300));
    v = await within(page.eval(VIEW));
  }
  return v;
}

/** Loads `url` in the page, within `ms`. */
export async function navigate({ cdp, page }, url, ms = 30_000) {
  const within = deadline(ms, () => `the page did not load in ${ms / 1000} s`);
  const loaded = new Promise((r) => cdp.on((m) => m.method === 'Page.loadEventFired' && m.sessionId === page.sessionId && r()));
  await within(cdp.send('Page.navigate', { url }, page.sessionId));
  await within(loaded);
}

/**
 * One wall-clock deadline of `ms` over a whole wait: each step passed through the returned
 * function settles as itself, or fails with `reason()` once the time is up, so no single
 * unanswered call can hold the wait past it.
 */
export function deadline(ms, reason) {
  const end = Date.now() + ms;
  return (p) => {
    let timer;
    const up = new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(reason())), Math.max(0, end - Date.now())); });
    return Promise.race([p, up]).finally(() => clearTimeout(timer));
  };
}

/** The pids of this Chrome's processes by kind, from the browser itself. */
export async function chromeProcesses({ cdp, pid }) {
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
  const kinds = { browser: [pid], renderer: [], gpu: [], other: [] };
  for (const p of processInfo) {
    if (p.type === 'browser') continue;
    (kinds[p.type === 'GPU' || p.type === 'gpu-process' ? 'gpu' : p.type] ?? kinds.other).push(p.id);
  }
  return kinds;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
