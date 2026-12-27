// Builds dist/index.html: the TypeScript bundled and minified by esbuild, the WGSL
// stripped of comments and spaces, and both inlined into the page, so one file works
// from any path, offline, and opened from disk.
//
//   node build.mjs              the page
//   node build.mjs --readable   the same, not minified
//   node build.mjs --dev        readable, with GPU timing on by default
//   node build.mjs --serve      builds, then serves dist/ on http://localhost:8080

import { build, transformSync } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { readWgsl } from './tools/wgsl.mjs';

const args = new Set(process.argv.slice(2));
const dev = args.has('--dev');
const readable = dev || args.has('--readable');
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
if (typeof version !== 'string' || !/^[0-9A-Za-z.+-]+$/.test(version)) throw Error('Invalid Web version');

// The preview and recordings show the repository revision. A terminal tag or an edit
// outside web/ must not change which pile the browser can restore.
function revision() {
  const git = (...args) => spawnSync('git', args, { encoding: 'utf8', windowsHide: true });
  const head = git('rev-parse', '--verify', 'HEAD');
  if (head.status !== 0 || git('ls-files', '--error-unmatch', '--', 'package.json').status !== 0) return 'unknown';
  const diff = git('status', '--porcelain', '--', '.');
  if (diff.status !== 0) return 'unknown';
  return head.stdout.slice(0, 12) + (diff.stdout ? '-dirty' : '');
}

const wgsl = {
  name: 'wgsl',
  setup(b) {
    b.onLoad({ filter: /\.wgsl$/ }, ({ path }) => {
      return { contents: readWgsl(path, readable), loader: 'text' };
    });
  },
};

const script = { bundle: true, format: 'iife', target: 'es2022', minify: !readable, write: false, legalComments: 'none' };
// The page starts this one in a thread of its own.
const clips = await build({ ...script, entryPoints: ['src/clips.worker.ts'] });
const out = await build({
  ...script,
  entryPoints: ['src/main.ts'],
  define: { __DEV__: String(dev), __SOUND__: JSON.stringify(readFileSync('sound.mp3', 'base64')), __CLIPS__: JSON.stringify(clips.outputFiles[0].text) },
  plugins: [wgsl],
});

let css = (s) => s;
if (!readable) {
  css = (s) =>
    s.replace(/<style>([\s\S]*?)<\/style>/, (_, body) =>
      `<style>${transformSync(body, { loader: 'css', minify: true }).code.trim()}</style>`,
    );
}
const js = out.outputFiles[0].text.replace(/<\/script/g, '<\\/script');
const bundled = css(readFileSync('template.html', 'utf8')).replace('/*BUNDLE*/', () => js.trim());
// Hash the actual page before stamping it, including for builds without Git.
const hash = createHash('sha256').update(bundled).digest('hex').slice(0, 16);
const page = bundled.replace('__VERSION__', `web-v${version}+${hash}`).replace('__COMMIT__', revision());
mkdirSync('dist', { recursive: true });
writeFileSync('dist/index.html', page);
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
console.log(`dist/index.html ${kb(page.length)}, ${kb(gzipSync(page, { level: 9 }).length)} gzipped`);

if (args.has('--serve')) {
  createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path !== '/' && path !== '/index.html') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync('dist/index.html'));
  }).listen(8080, '127.0.0.1', () => console.log('http://localhost:8080/'));
}
