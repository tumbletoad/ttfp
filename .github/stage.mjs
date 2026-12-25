// Run from a clean checkout after the release build. CI uses --check to
// verify the same files without creating an artifact or needing a tag.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8', windowsHide: true }).trim();
const git = (...args) => run('git', ...args);
const edition = process.argv[2];
const preflight = process.argv[3] === '--check-release';
const check = preflight || process.argv[3] === '--check';
const { GITHUB_REF, GITHUB_SHA, GITHUB_OUTPUT } = process.env;
const windows = process.platform === 'win32';

function packageVersion() {
  if (edition === 'web') {
    const pkg = JSON.parse(readFileSync('web/package.json', 'utf8'));
    const lock = JSON.parse(readFileSync('web/package-lock.json', 'utf8'));
    for (const entry of [pkg, lock, lock.packages['']]) {
      if (entry.name !== 'ttfp-web' || entry.version !== pkg.version) throw Error('Web package and lock must agree');
    }
    return pkg.version;
  }
  if (edition !== 'terminal') throw Error('Expected web or terminal');
  const metadata = run('cargo', 'metadata', '--locked', '--no-deps', '--format-version', '1', '--manifest-path', 'terminal/Cargo.toml');
  const { packages } = JSON.parse(metadata);
  if (packages.length !== 1 || packages[0].name !== 'ttfp') throw Error('Expected the ttfp package');
  return packages[0].version;
}

const version = packageVersion();
const tag = `${edition}-v${version}`;
const number = '(0|[1-9][0-9]*)';
const release = new RegExp(`^${number}[.]${number}[.]${number}(-(alpha|beta|rc)[.]${number})?$`);
if (typeof version !== 'string' || !release.test(version)) throw Error(`Invalid version for ${edition}`);
if (version === '0.0.0' && (!check || preflight)) throw Error('Choose a release version before tagging');
if (!check && GITHUB_REF !== `refs/tags/${tag}`) {
  throw Error(`Expected a release version and its exact tag (${tag})`);
}

// Peel annotated tags as well as lightweight ones. An unrelated branch or
// a moved tag must never supply an artifact for the triggering revision.
const commit = git('rev-parse', 'HEAD');
if (!check) {
  if (git('rev-parse', '--verify', `${GITHUB_REF}^{commit}`) !== commit ||
      git('rev-parse', '--verify', `${GITHUB_SHA}^{commit}`) !== commit ||
      git('status', '--porcelain')) throw Error('Expected a clean checkout of the tagged commit');
  git('merge-base', '--is-ancestor', commit, 'refs/remotes/origin/main');
}

// Keep one set of notes per edition. Development builds can still be undated.
if (version !== '0.0.0' && !version.includes('-')) {
  const path = `${edition}/CHANGELOG.md`;
  const sections = readFileSync(path, 'utf8').split(/^## /m).slice(1);
  const entries = sections.filter(s => s.startsWith(version + ' '));
  const [heading, ...lines] = (entries[0] ?? '').trim().split(/\r?\n/);
  const date = heading.slice(version.length + 1);
  const day = /^\((\d{4}-\d{2}-\d{2})\)$/.exec(date)?.[1];
  const dated = day && new Date(day).toJSON()?.startsWith(day);
  const draft = check && !preflight && date === '(unreleased)';
  if (entries.length !== 1 || !(dated || draft) || !lines.some(line => /^[-*+] +\S/.test(line))) {
    throw Error(`Expected one section in ${path} with at least one bullet under "## ${version} (YYYY-MM-DD)"`);
  }
  if (!check && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${tag} ${date}\n\n${lines.join('\n').trim()}\n`);
  }
}

let name = `ttfireplace-${tag}`;
let file;
const preview = 'web/fireplace.jpg';
if (edition === 'web') {
  file = 'web/dist/index.html';
  const page = readFileSync(file, 'utf8');
  // WhatsApp needs the preview metadata early, before the inline app.
  const head = page.match(/<head>[\s\S]*?<\/head>/)?.[0] ?? '';
  const tags = new Map(Array.from(head.matchAll(/<meta property="og:([^"]+)" content="([^"]+)">/g),
    ([, key, value]) => [key, value]));
  const image = readFileSync(preview);
  if (Buffer.byteLength(head) >= 300_000 || !tags.get('title') || !tags.get('description') ||
      tags.get('url') !== 'https://fire.ttasks.app/' ||
      tags.get('image') !== `https://fire.ttasks.app/${basename(preview)}`) {
    throw Error('Check the Web link preview metadata in the page head');
  }
  if (image.length >= 600_000 || image.length < 2 || image.readUInt16BE(0) !== 0xffd8) {
    throw Error('Expected a JPEG under 600 KB for the Web link preview');
  }
  const unstamped = page.replace(/data-version="[^"]*" data-commit="[^"]*"/, 'data-version="__VERSION__" data-commit="__COMMIT__"');
  const hash = createHash('sha256').update(unstamped).digest('hex').slice(0, 16);
  if (!page.includes(`data-version="${tag}+${hash}" data-commit="${commit.slice(0, 12)}"`)) {
    throw Error('Web page does not match the tag, content or commit');
  }
} else {
  const host = run('rustc', '-vV').match(/^host: (\S+)$/m)?.[1];
  if (!host) throw Error('Missing Rust host triple');
  name += `-${host}`;
  file = windows ? 'terminal/target/release/ttfp.exe' : 'terminal/target/release/ttfp';
  if (run(file, '--version') !== `ttfp ${version}`) throw Error('Binary version does not match the tag');
  if (!check) {
    // The short --version output deliberately omits the source revision.
    const report = run(file, '--bench', 'quick', '--headless');
    const rows = report.split(/\r?\n/).filter(line => line.startsWith('{')).map(line => JSON.parse(line));
    if (!rows.length || rows.some(row => row.version !== `${version} ${commit.slice(0, 12)}`)) {
      throw Error('Binary was built from a different commit');
    }
  }
}

console.log(`Checked ${name} at ${commit}`);
if (check) process.exit(0);

const dir = join(mkdtempSync(join(tmpdir(), 'ttfireplace-')), name);
mkdirSync(dir);
const files = [file, 'LICENSE-APACHE', 'LICENSE-MIT'];
if (edition === 'web') files.push(preview);
for (const path of files) copyFileSync(path, join(dir, basename(path)));
writeFileSync(join(dir, 'SOURCE.txt'), `${tag}\n${commit}\n`);
const sums = [...files, 'SOURCE.txt'].map((source) => {
  const path = basename(source);
  const sha = createHash('sha256').update(readFileSync(join(dir, path))).digest('hex');
  return `${sha}  ${path}\n`;
});
writeFileSync(join(dir, 'SHA256SUMS'), sums.join(''));

// Actions' zip drops Unix executable bits. Upload the tarball directly there.
const tar = edition === 'terminal' && !windows;
if (tar) run('tar', '-czf', `${dir}.tar.gz`, '-C', dir, '.');
appendFileSync(GITHUB_OUTPUT, `name=${name}\npath=${tar ? dir + '.tar.gz' : dir}\nzip=${!tar}\n`);
if (edition === 'web' && !version.includes('-')) appendFileSync(GITHUB_OUTPUT, 'stable=true\n');
