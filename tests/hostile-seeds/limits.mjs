// Shared by the `over` declarations of the hostile seeds (tests/hostile.mjs: inputs over each limit of a reader).
// A change here runs the e2e sections of every tool whose seed file imports it (tests/scope.mjs).
import fs from 'node:fs';

const TOOLS_MJS = new URL('../../tools.mjs', import.meta.url);
const PAGE = (id) => new URL(`../../src/tools/${id}.js`, import.meta.url);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');

// The sentence a tool's page shows for a refusal code: the page script src/tools/<id>.js must map the code to a string
// key (written there as `'<code>': '<key>'`, `<code>: '<key>'` or `<code>: T.<key>`), and the key must be a string of the tool (tools.mjs
// strings.en, else UI.en); vars fill its {placeholders} ({file} is a.file; numbers written as the page writes them).
// null when the page maps no key to that code.
export async function pageSays(id, code, vars = {}) {
  const page = fs.readFileSync(PAGE(id), 'utf8');
  const m = new RegExp(`(?:'${esc(code)}'|(?<![\\w-])${esc(code)}(?![\\w-]))\\s*:\\s*(?:'([A-Za-z0-9]+)'|T\\.([A-Za-z0-9]+)\\b)`).exec(page);
  if (!m) return null;
  return toolString(id, m[1] || m[2], vars);
}
// The page's own code (2026-12-10 review: a note or cut whose sentence a seed put together from the tool's strings
// still passed with the page's line taken out, mapped to another sentence or written without its value): the named
// functions and constants of src/tools/<id>.js, cut out of the file as they are written there (definitionOf) and run
// with T (the tool's English strings over UI.en), fmt and humanSize of src/common.js and the page's own num, and with
// scope: what the page imports that they use ({ LIMITS, HwpError … }); T and fmt are given back with them, for a
// module the page hands its strings to (pageNotes(…, T, fmt)). A seed's says calls them with the reader's
// outcome, so a sentence the page no longer makes, or makes without its value, fails the case.
const COMMON = new URL('../../src/common.js', import.meta.url);
export async function pageCode(id, names, scope = {}) {
  const { definitionOf } = await import('../tool-tests.mjs');
  const page = fs.readFileSync(PAGE(id), 'utf8'), common = fs.readFileSync(COMMON, 'utf8');
  const { TOOLS, UI } = await import(TOOLS_MJS.href), entry = TOOLS.find((t) => t.id === id);
  const T = { ...UI.en, ...((entry && entry.strings && entry.strings.en) || {}) };
  const take = (text, name, where) => { const d = definitionOf(text, name); if (!d) throw new Error(`${where} has no function or constant ${name}`); return d.replace(/^export /, ''); };
  const own = [...(!names.includes('num') && definitionOf(page, 'num') ? ['num'] : []), ...names];
  const body = [take(common, 'fmt', 'src/common.js'), take(common, 'humanSize', 'src/common.js'), ...own.map((n) => take(page, n, `src/tools/${id}.js`))].join('\n');
  const all = { T, ...scope };
  return new Function(...Object.keys(all), `${body}\nreturn { T, fmt, ${own.join(', ')} };`)(...Object.values(all));
}
// a string of the tool by key, its {placeholders} filled from vars
export async function toolString(id, key, vars = {}) {
  const { TOOLS, UI } = await import(TOOLS_MJS.href), entry = TOOLS.find((t) => t.id === id);
  const s = ((entry && entry.strings && entry.strings.en) || {})[key] ?? UI.en[key];
  if (typeof s !== 'string') return null;
  const all = { file: 'a.file', ...vars };
  return s.replace(/\{([a-z]+)\}/gi, (x, k) => (k in all ? (typeof all[k] === 'number' ? all[k].toLocaleString('en-US') : String(all[k])) : x));
}

// A ZIP whose entry of that name declares another unpacked size, and deflate (a stored entry's two sizes must agree), in
// its local and central headers (the bytes stay as they are): a limit on an entry's size is held from what it
// declares, before anything is unpacked
export function declare(z, name, usize) {
  const n = new TextEncoder().encode(name), d = new DataView(z.buffer, z.byteOffset, z.length);
  for (let i = 0; i + 46 <= z.length; i++) {
    const sig = d.getUint32(i, true);
    if (sig === 0x04034b50 && d.getUint16(i + 26, true) === n.length && z.subarray(i + 30, i + 30 + n.length).every((x, k) => x === n[k])) { d.setUint32(i + 22, usize, true); d.setUint16(i + 8, 8, true); }
    if (sig === 0x02014b50 && d.getUint16(i + 28, true) === n.length && z.subarray(i + 46, i + 46 + n.length).every((x, k) => x === n[k])) { d.setUint32(i + 24, usize, true); d.setUint16(i + 10, 8, true); }
  }
  return z;
}
// A stand-in of a file too large to make (test inputs stay under 100 MB), for a size limit held before the file is read
// (tests/hostile.mjs over: make() may give it in place of bytes). It has the size given and the name, and its first
// bytes are head and its last bytes tail (zeros between); a slice reads them, and reading all of it (arrayBuffer, text,
// stream, or a slice of more than 16 MiB) throws, so a reader that reads the file before it looks at the size fails.
export class ReadPastLimit extends Error {}
export function bigFile(size, head = new Uint8Array(0), name = 'a.file', tail = new Uint8Array(0)) {
  const most = 16 << 20, whole = () => { throw new ReadPastLimit(`the whole ${size.toLocaleString('en-US')}-byte file was read before its size was looked at`); };
  const put = (out, a, b, part, at) => { const from = Math.max(a, at), to = Math.min(b, at + part.length); if (from < to) out.set(part.subarray(from - at, to - at), from - a); };
  return {
    size, name, type: '', lastModified: 0,
    slice(a = 0, b = size) {
      a = a < 0 ? Math.max(0, size + a) : Math.min(a, size); b = b < 0 ? Math.max(0, size + b) : Math.min(b, size);
      if (b - a > most) whole();
      const out = new Uint8Array(Math.max(0, b - a));
      put(out, a, b, head, 0); put(out, a, b, tail, size - tail.length);
      return new Blob([out]);
    },
    arrayBuffer: whole, text: whole, stream: whole, bytes: whole,
  };
}

// A job given to a worker script of the site (src/<name>-worker.js) in this process, as the page gives it
// (postMessage({ id, job })): its answer, the first message that is not progress (an error of the worker's own
// handler is its answer too). The worker module runs as it is, with this process as its self (loaded once each, its
// onmessage kept); no answer in 10 s fails.
// (a worker imports ../vendor/fflate.mjs, the copy the build puts there: here the same package from node_modules)
const workers = new Map();
let vendorMapped = false;
export async function workerJob(src, job) {
  if (!globalThis.self) globalThis.self = globalThis;
  if (!vendorMapped) {
    const { register } = await import('node:module'), to = new URL('../../node_modules/fflate/esm/index.mjs', import.meta.url).href;
    register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) { return /(^|\\/)vendor\\/fflate\\.mjs$/.test(s) ? next(${JSON.stringify(to)}, c) : next(s, c); }`));
    vendorMapped = true;
  }
  if (!workers.has(src)) {
    const before = globalThis.onmessage;
    await import(new URL(`../../${src}`, import.meta.url).href);
    workers.set(src, globalThis.onmessage);
    globalThis.onmessage = before;
  }
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${src}: no answer to ${job.type} in 10 s`)), 10000);
    const done = (f) => (x) => { clearTimeout(t); delete globalThis.postMessage; f(x); };
    globalThis.postMessage = (m) => { if (m && m.progress === undefined) done(resolve)(m); };
    Promise.resolve(workers.get(src)({ data: { id: 1, job } })).catch(done(reject));
  });
}
