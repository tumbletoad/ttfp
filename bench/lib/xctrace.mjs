// Reads the tables `xctrace export` writes. Each row holds one element per column. A value
// is written once with an id and later only referred to by `ref`, so refs are resolved here.

const TOKEN = /<(\/?)([a-zA-Z0-9-]+)((?:\s+[a-zA-Z0-9-]+=(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;

/** Rows as objects keyed by column mnemonic; each value is {text, fmt, kids}. */
export function table(xml) {
  const names = [...xml.matchAll(/<mnemonic>([^<]*)<\/mnemonic>/g)].map((m) => m[1]);
  const byId = new Map();
  const out = [];
  const stack = []; // open elements inside the current row
  let inRow = false;
  for (let m; (m = TOKEN.exec(xml)); ) {
    const [, close, name, attrs, selfClose, text] = m;
    if (text !== undefined) {
      if (stack.length) stack.at(-1).text += unescape(text);
      continue;
    }
    if (name === 'row') {
      if (close) {
        const cols = stack.pop().kids;
        out.push(Object.fromEntries(names.map((n, i) => [n, cols[i]])));
        inRow = false;
      } else if (selfClose) out.push({});
      else { inRow = true; stack.push({ kids: [] }); }
      continue;
    }
    if (!inRow) continue;
    if (close) {
      const node = stack.pop();
      if (node.ref) continue;
      if (node.id) byId.set(node.id, node);
      stack.at(-1).kids.push(node);
      continue;
    }
    const a = attributes(attrs);
    if (a.ref !== undefined) {
      stack.at(-1).kids.push(byId.get(a.ref) ?? { text: '', fmt: '', kids: [] });
      if (!selfClose) stack.push({ kids: [], ref: true });
      continue;
    }
    const node = { id: a.id, fmt: a.fmt ?? '', text: '', kids: [] };
    if (selfClose) {
      if (node.id) byId.set(node.id, node);
      stack.at(-1).kids.push(node);
    } else stack.push(node);
  }
  return out;
}

function attributes(s) {
  const a = {};
  for (const m of s.matchAll(/([a-zA-Z0-9-]+)=(?:"([^"]*)"|'([^']*)')/g)) a[m[1]] = unescape(m[2] ?? m[3]);
  return a;
}

function unescape(s) {
  return s.replace(/&(lt|gt|amp|quot|apos|#\d+);/g, (_, e) =>
    ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" })[e] ?? String.fromCharCode(Number(e.slice(1))));
}
