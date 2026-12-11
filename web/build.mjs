// Builds dist/index.html: the TypeScript bundled and minified by esbuild, the WGSL
// stripped of comments and spaces, and both inlined into the page, so one file works
// from any path, offline, and opened from disk.
//
//   node build.mjs              the page
//   node build.mjs --readable   the same, not minified
//   node build.mjs --dev        readable, with GPU timing on by default
//   node build.mjs --serve      builds, then serves dist/ on http://localhost:8080

import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';

const args = new Set(process.argv.slice(2));
const dev = args.has('--dev');
const readable = dev || args.has('--readable');
// The commit the page was built from, `-dirty` with uncommitted changes, for records.
const version = spawnSync('git', ['describe', '--always', '--dirty', '--abbrev=7'], { encoding: 'utf8' }).stdout?.trim() || 'unknown';

const wgsl = {
  name: 'wgsl',
  setup(b) {
    b.onLoad({ filter: /\.wgsl$/ }, ({ path }) => {
      let code = readFileSync(path, 'utf8');
      if (!readable) {
        code = code
          .replace(/\/\/[^\n]*/g, '')
          .replace(/\s+/g, ' ')
          .replace(/ ?([{}()[\],;:=<>+\-*/%&|^!@.]) ?/g, '$1')
          .trim();
      }
      return { contents: code + '\n', loader: 'text' };
    });
  },
};

const out = await build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  minify: !readable,
  write: false,
  legalComments: 'none',
  define: { __DEV__: String(dev), __VERSION__: JSON.stringify(version) },
  plugins: [wgsl],
});

let css = (s) => s;
if (!readable) {
  css = (s) =>
    s.replace(/<style>([\s\S]*?)<\/style>/, (_, body) =>
      `<style>${body.replace(/\s+/g, ' ').replace(/ ?([{};:,>]) ?/g, '$1').replace(/;}/g, '}').trim()}</style>`,
    );
}
const js = out.outputFiles[0].text.replace(/<\/script/g, '<\\/script');
const page = css(readFileSync('template.html', 'utf8')).replace('/*BUNDLE*/', () => js.trim());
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
