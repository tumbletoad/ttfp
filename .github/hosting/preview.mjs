// Run after stage.mjs has verified the standalone page. Change only metadata,
// keeping the production files and the entire inline app intact.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const page = readFileSync('web/dist/index.html', 'utf8');
const start = page.indexOf('<style>');
const head = page.slice(0, start);
const stamp = head.match(/data-version="(web-v[^"+]+)\+[a-f0-9]{16}" data-commit="([a-f0-9]{12})"/);
if (start < 0 || !stamp || !head.includes('<title>TT Fireplace</title>') ||
    !head.includes('property="og:title" content="TT Fireplace') ||
    !head.includes('property="og:url" content="https://fire.ttasks.app/"') ||
    !head.includes('property="og:image" content="https://fire.ttasks.app/fireplace.jpg"')) {
  throw Error('Check the Web preview metadata before publishing');
}

const preview = head
  .replace('<title>TT Fireplace</title>', '<meta name="robots" content="noindex">\n<title>TT Fireplace Preview</title>')
  .replace('property="og:title" content="TT Fireplace', 'property="og:title" content="TT Fireplace Preview')
  .replaceAll('https://fire.ttasks.app/', 'https://tumbletoad.github.io/ttfp/')
  .replace(stamp[0], 'data-preview data-version="__VERSION__" data-commit="__COMMIT__"') + page.slice(start);

// As in web/build.mjs, unrelated commits must not invalidate saved piles.
const hash = createHash('sha256').update(preview).digest('hex').slice(0, 16);
const stamped = preview.replace('__VERSION__', `${stamp[1]}+${hash}`).replace('__COMMIT__', stamp[2]);
mkdirSync(dir);
writeFileSync(join(dir, 'index.html'), stamped);
writeFileSync(join(dir, 'version.txt'), `${stamp[1]}+${hash}\n${stamp[2]}\n`);
copyFileSync('web/fireplace.jpg', join(dir, 'fireplace.jpg'));
for (const name of ['LICENSE-APACHE', 'LICENSE-MIT']) copyFileSync(name, join(dir, name + '.txt'));
