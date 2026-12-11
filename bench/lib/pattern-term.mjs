// Runs in the terminal under test: redraws the whole window at known rates, one segment
// after another, and writes when each frame's write finished. The screen observer must
// report the same pattern.
//   node pattern-term.mjs OUT.json '[[fps, seconds], ...]'

import { writeFileSync, writeSync } from 'node:fs';

const [out, plan] = process.argv.slice(2);
const segments = JSON.parse(plan);
const writes = [];
const write = (s) => { for (let b = Buffer.from(s); b.length; ) b = b.subarray(writeSync(1, b)); };

write('\x1b[?1049h\x1b[?25l');
const wall = () => performance.timeOrigin + performance.now();
const spin = (until) => { while (performance.now() < until); };
const marks = [];
let n = 0;
for (const [fps, seconds] of segments) {
  const start = performance.now();
  marks.push({ fps, from: wall() });
  if (fps === 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);
  else for (let k = 0; ; k++) {
    const at = start + (k * 1000) / fps;
    if (at > start + seconds * 1000) break;
    const wait = at - performance.now() - 2;
    if (wait > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    spin(at);
    // A new colour every frame, the whole window, inside synchronized output.
    const c = 16 + (n++ % 216);
    const { columns: cols, rows } = process.stdout;
    write(`\x1b[?2026h\x1b[H\x1b[48;5;${c}m${' '.repeat(cols * rows)}\x1b[0m\x1b[?2026l`);
    writes.push(wall());
  }
  marks.at(-1).to = wall();
}
write('\x1b[?25h\x1b[?1049l');
writeFileSync(out, JSON.stringify({ marks, writes }));
