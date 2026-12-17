// Bookmarks to CSV & Excel: the files Firefox keeps itself, next to the bookmarks .html export the engine reads
// (src/bookmarks/, not edited here):
//   - a bookmark backup: bookmarks-YYYY-MM-DD_….jsonlz4 (compressed) or a .json saved with Backup… in the Library window
//   - a session file: recovery.jsonlz4, previous.jsonlz4, sessionstore.jsonlz4 (the windows and tabs that were open)
// A .jsonlz4 file is the 8 bytes "mozLz40\0", the unpacked size as 4 bytes (little-endian), then one LZ4 block (the block
// format, not the frame format: lz4 project, doc/lz4_Block_format.md). The block is unpacked here, written from that
// document; the size in the header is not trusted: it must fit the limit and what the data can unpack to before any
// memory is taken, and the data must unpack to exactly that size.
// No DOM here: the page (src/tools/bookmarks-to-csv.js, through src/bookmarks-sheet.js) and the Node tests
// (tests/bookmarks.mjs) both use it.
import { tally, LimitError } from './heavy.js';
import { classify, markDuplicates } from './bookmarks/index.js';
// the site's one rule for a cell a spreadsheet may take as a formula (also after spaces and line breaks), not the
// bookmarks engine's own first-character test: rows[].formulaLike holds the same answer as the counts the page says
import { formulaLike } from './csv-excel.js';

export const FX_LIMITS = {
  unpacked: 128 * 1048576, // bytes of JSON a .jsonlz4 may unpack to (the text is then parsed whole, in this tab)
  depth: 256, // nested folders, as the engine's limit for .html exports
  bookmarks: 1000000, folders: 200000, // as the engine's
  tabs: 1000000,
};

// A file this module cannot read: code 'lz4-size' (the data does not unpack to the size in its header), 'lz4-broken'
// (a copy from before the start, an offset of 0, data that ends inside a step), 'json-broken' (the unpacked text is not
// JSON), 'firefox-unknown' (JSON, but neither a bookmark backup nor a session file), 'too-deep', 'too-many-bookmarks',
// 'too-many-folders', 'too-many-tabs'
export class FirefoxError extends Error { constructor(code, info = {}) { super(code); this.name = 'FirefoxError'; this.code = code; this.info = info; } }

const MAGIC = [0x6d, 0x6f, 0x7a, 0x4c, 0x7a, 0x34, 0x30, 0x00]; // mozLz40\0
export const isMozLz4 = (b) => b.length >= 8 && MAGIC.every((x, i) => b[i] === x);

// ---------- LZ4 block ----------
// Unpacks src[from, to) into exactly `size` bytes. Each step: a token (high 4 bits: literal count, low 4 bits: match
// length - 4; 15 means more bytes follow, each added, until one is not 255), the literals, then a 2-byte offset back
// into what is already unpacked (1 to 65,535) and the match copied from there, byte by byte in increasing order (so a
// match may overlap what it writes). The last step has literals only and ends the block.
// Every length is checked against what is left of the input and of `size` before anything is copied.
export function lz4Block(src, from, to, size) {
  // at most 255 bytes out for each byte in (a run of 255 bytes adds 255 to a length), plus one token's worth
  if (size > (to - from) * 255 + 16) throw new FirefoxError('lz4-size', { declared: size, why: 'more than the data can unpack to' });
  const out = new Uint8Array(size);
  let ip = from, op = 0;
  const more = (n) => { let x; do { if (ip >= to) throw new FirefoxError('lz4-broken', { at: ip, why: 'the data ends inside a length' }); x = src[ip++]; n += x; } while (x === 255); return n; };
  for (;;) {
    if (ip >= to) throw new FirefoxError('lz4-broken', { at: ip, why: 'the data ends before its last step' });
    const token = src[ip++];
    let lit = token >>> 4;
    if (lit === 15) lit = more(lit);
    if (lit > to - ip) throw new FirefoxError('lz4-broken', { at: ip, why: 'literals past the end of the data' });
    if (lit > size - op) throw new FirefoxError('lz4-size', { declared: size, why: 'unpacks to more bytes than the header says' });
    out.set(src.subarray(ip, ip + lit), op); ip += lit; op += lit;
    if (ip === to) break; // the last step: literals only
    if (to - ip < 2) throw new FirefoxError('lz4-broken', { at: ip, why: 'the data ends inside an offset' });
    const off = src[ip] | (src[ip + 1] << 8); ip += 2;
    if (off === 0 || off > op) throw new FirefoxError('lz4-broken', { at: ip - 2, why: off === 0 ? 'an offset of 0' : 'a copy from before the start' });
    let len = token & 15;
    if (len === 15) len = more(len);
    len += 4;
    if (len > size - op) throw new FirefoxError('lz4-size', { declared: size, why: 'unpacks to more bytes than the header says' });
    const m = op - off;
    // an overlapping match repeats the last `off` bytes: copied in runs that double, each from bytes already written
    for (let done = 0; done < len;) { const n = Math.min(len - done, op + done - m); out.copyWithin(op + done, m, m + n); done += n; }
    op += len;
  }
  if (op !== size) throw new FirefoxError('lz4-size', { declared: size, got: op, why: 'unpacks to fewer bytes than the header says' });
  return out;
}

// mozLz40\0, size, block -> the unpacked bytes. t: a tally with an `unpacked` limit (src/heavy.js); over it: LimitError
// (code 'unpacked', info.limit) before any memory is taken
export function unpackMozLz4(b, t = tally({ unpacked: { limit: FX_LIMITS.unpacked, code: 'unpacked' } })) {
  if (!isMozLz4(b)) throw new FirefoxError('lz4-broken', { why: 'no mozLz40 header' });
  if (b.length < 13) throw new FirefoxError('lz4-broken', { why: 'shorter than a header and one step' });
  const size = (b[8] | (b[9] << 8) | (b[10] << 16) | (b[11] << 24)) >>> 0;
  t.add('unpacked', size, { declared: size });
  return lz4Block(b, 12, b.length, size);
}

// ---------- JSON ----------
const DAY_MAX = 4102444800; // 2100-01-01 UTC: dates are kept within 1970-2099, as the engine keeps them
// microseconds (bookmarks) or milliseconds (tabs) since 1970 -> whole seconds, or null; units counts what was not used
function seconds(v, per, units) {
  if (v === undefined || v === null || v === 0) return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) { units.invalid++; return null; }
  const s = Math.floor(v / per);
  if (s <= 0 || s >= DAY_MAX) { units.outOfRange++; return null; }
  return s;
}
const str = (v) => (typeof v === 'string' ? v : '');
// the four folders at the top of a Firefox bookmark tree, by the `root` name the backup gives them, as Firefox names
// them in English (the backup itself titles them menu, toolbar, unfiled and mobile)
export const ROOT_NAMES = { bookmarksMenuFolder: 'Bookmarks Menu', toolbarFolder: 'Bookmarks Toolbar', unfiledBookmarksFolder: 'Other Bookmarks', mobileFolder: 'Mobile Bookmarks' };
const isFolder = (n) => n.type === 'text/x-moz-place-container' || n.typeCode === 2;
const isSeparator = (n) => n.type === 'text/x-moz-place-separator' || n.typeCode === 3;
const isBookmark = (n) => n.type === 'text/x-moz-place' || n.typeCode === 1;
const NO_TAGS = Object.freeze([]), NO_ATTRS = Object.freeze({}), NO_FOLDERS = Object.freeze([]);
const FORMULA = new Map();
const formulaFlags = (title, url, folders) => { const k = (title ? 4 : 0) | (url ? 2 : 0) | (folders ? 1 : 0); if (!FORMULA.has(k)) FORMULA.set(k, Object.freeze({ title, url, folders })); return FORMULA.get(k); };

// A bookmark backup's tree -> the engine's shape of a result (rows, folders, notes, stats …), so the table, the notes
// and merge() take it as they take an .html export. Walked with a stack (no recursion), in file order.
function bookmarksOf(root, { source, limits, bytes }) {
  const rows = [], folders = [], notes = [];
  const units = { invalid: 0, outOfRange: 0 };
  let separators = 0, icons = 0;
  const stack = [[root, NO_FOLDERS, 0, -1]];
  while (stack.length) {
    const [node, path, depth, parent] = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (isFolder(node)) {
      let here = path, index = parent;
      if (node !== root) {
        if (depth > limits.depth) throw new FirefoxError('too-deep', { limit: limits.depth });
        if (folders.length >= limits.folders) throw new FirefoxError('too-many-folders', { limit: limits.folders });
        const name = path === NO_FOLDERS && ROOT_NAMES[node.root] ? ROOT_NAMES[node.root] : str(node.title);
        index = folders.length;
        here = Object.freeze([...path, name]);
        folders.push({ index, title: name, depth, parent, added: seconds(node.dateAdded, 1e6, units), modified: seconds(node.lastModified, 1e6, units), bookmarks: 0, subfolders: 0 });
        if (parent >= 0) folders[parent].subfolders++;
      }
      const kids = Array.isArray(node.children) ? node.children : [];
      for (let i = kids.length - 1; i >= 0; i--) stack.push([kids[i], here, depth + 1, index]);
      continue;
    }
    if (isSeparator(node)) { separators++; continue; }
    if (!isBookmark(node)) continue;
    if (rows.length >= limits.bookmarks) throw new FirefoxError('too-many-bookmarks', { limit: limits.bookmarks });
    const url = str(node.uri), icon = str(node.iconUri || node.iconuri);
    const tags = typeof node.tags === 'string' ? node.tags.split(',').map((x) => x.trim()).filter(Boolean) : NO_TAGS;
    let attrs = NO_ATTRS;
    for (const [k, name] of [['postData', 'POST_DATA'], ['charset', 'LAST_CHARSET']]) if (typeof node[k] === 'string' && node[k]) { if (attrs === NO_ATTRS) attrs = {}; attrs[name] = node[k]; }
    const desc = Array.isArray(node.annos) ? node.annos.find((a) => a && a.name === 'bookmarkProperties/description' && typeof a.value === 'string') : null;
    const row = {
      index: rows.length, title: str(node.title), url, ...classify(url), folders: path, folder: parent,
      added: seconds(node.dateAdded, 1e6, units), modified: seconds(node.lastModified, 1e6, units), visited: null,
      tags, keyword: str(node.keyword), description: desc ? desc.value : '',
      hasIcon: !!icon, iconBytes: 0, iconUriBytes: icon.length, hasHref: typeof node.uri === 'string', attrs,
    };
    if (icon) icons++;
    if (parent >= 0) folders[parent].bookmarks++;
    if (source !== undefined) row.source = source;
    row.formulaLike = formulaFlags(formulaLike(row.title), formulaLike(row.url), path.some(formulaLike));
    rows.push(row);
  }
  notes.push({ code: 'firefox-backup' });
  if (units.invalid) notes.push({ code: 'dates-invalid', count: units.invalid });
  if (units.outOfRange) notes.push({ code: 'dates-out-of-range', count: units.outOfRange });
  const empty = folders.filter((f) => !f.bookmarks && !f.subfolders).length;
  if (empty) notes.push({ code: 'empty-folders', count: empty });
  if (separators) notes.push({ code: 'separators', count: separators });
  const noHref = rows.filter((r) => !r.hasHref).length;
  if (noHref) notes.push({ code: 'missing-href', count: noHref });
  const noDate = rows.filter((r) => r.added === null).length;
  if (noDate) notes.push({ code: 'missing-add-date', count: noDate });
  const dupGroups = markDuplicates(rows);
  if (dupGroups) notes.push({ code: 'duplicate-urls', groups: dupGroups, rows: rows.filter((r) => r.duplicate).length });
  return {
    kind: 'bookmarks', rows, folders, notes, title: null, heading: null, encoding: 'utf-8', encodingFrom: 'firefox-json',
    hints: { doctype: false, cspMeta: false },
    stats: { bookmarks: rows.length, folders: folders.length, emptyFolders: empty, separators, icons, iconBytes: 0, descriptions: rows.filter((r) => r.description).length, maxDepth: folders.reduce((m, f) => Math.max(m, f.depth), 0), bytes },
  };
}

// A session file -> one row per open tab: window, tab, the page it shows (its current history entry), last accessed.
// Closed windows and closed tabs are counted, not listed.
function sessionOf(s, { limits, bytes }) {
  const rows = [], notes = [];
  const units = { invalid: 0, outOfRange: 0 };
  let closedTabs = 0, noEntry = 0;
  const windows = Array.isArray(s.windows) ? s.windows : [];
  windows.forEach((w, wi) => {
    if (!w || typeof w !== 'object') return;
    if (Array.isArray(w._closedTabs)) closedTabs += w._closedTabs.length;
    const tabs = Array.isArray(w.tabs) ? w.tabs : [];
    tabs.forEach((tab, ti) => {
      if (rows.length >= limits.tabs) throw new FirefoxError('too-many-tabs', { limit: limits.tabs });
      const entries = tab && Array.isArray(tab.entries) ? tab.entries : [];
      // index: 1-based, the entry the tab shows; missing or outside the list: the last entry
      const k = Number.isInteger(tab && tab.index) && tab.index >= 1 && tab.index <= entries.length ? tab.index - 1 : entries.length - 1;
      const e = k >= 0 && entries[k] && typeof entries[k] === 'object' ? entries[k] : null;
      if (!e) noEntry++;
      const url = e ? str(e.url) : '';
      rows.push({ index: rows.length, window: wi + 1, tab: ti + 1, title: e ? str(e.title) : '', url, ...classify(url), folders: NO_FOLDERS, lastAccessed: seconds(tab && tab.lastAccessed, 1e3, units), pinned: !!(tab && tab.pinned), duplicate: null });
    });
  });
  const closedWindows = Array.isArray(s._closedWindows) ? s._closedWindows.length : 0;
  if (closedWindows) notes.push({ code: 'closed-windows', count: closedWindows });
  if (closedTabs) notes.push({ code: 'closed-tabs', count: closedTabs });
  if (noEntry) notes.push({ code: 'tabs-without-page', count: noEntry });
  if (units.invalid) notes.push({ code: 'dates-invalid', count: units.invalid });
  if (units.outOfRange) notes.push({ code: 'dates-out-of-range', count: units.outOfRange });
  return { kind: 'session', rows, notes, windows: windows.length, stats: { tabs: rows.length, windows: windows.length, bytes } };
}

// Bytes of a chosen file -> a result like the engine's (kind 'bookmarks'), a session (kind 'session'), or null when the
// file is neither a .jsonlz4 nor JSON from Firefox (the engine reads it, or refuses it with its own code).
// Throws FirefoxError or LimitError (from unpackMozLz4).
export function readFirefox(b, { source, limits = FX_LIMITS } = {}) {
  let bytes = b, packed = false;
  if (isMozLz4(b)) { bytes = unpackMozLz4(b, tally({ unpacked: { limit: limits.unpacked, code: 'unpacked' } })); packed = true; } else {
    let i = b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0;
    while (i < b.length && (b[i] === 32 || b[i] === 9 || b[i] === 10 || b[i] === 13)) i++;
    if (b[i] !== 0x7b) return null; // not an object: not Firefox's
    const head = new TextDecoder('utf-8').decode(b.subarray(i, i + 4096));
    if (!/text\/x-moz-place|"windows"\s*:/.test(head)) return null; // other JSON: the engine says what it is
  }
  let data;
  const text = new TextDecoder('utf-8').decode(bytes);
  // (text: the page finds the line and column where it stops with placeOf below, then lets it go)
  try { data = JSON.parse(text); } catch { throw new FirefoxError('json-broken', { packed, text }); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new FirefoxError('firefox-unknown', { packed });
  if (isFolder(data) && Array.isArray(data.children)) return bookmarksOf(data, { source, limits, bytes: bytes.length });
  if (Array.isArray(data.windows)) return sessionOf(data, { limits, bytes: bytes.length });
  throw new FirefoxError('firefox-unknown', { packed });
}

// Where text that JSON.parse refused stops being JSON: { line, col, code, atEnd } (code: the reader's, 'string' for text
// in quotes not closed, said at its opening quote; atEnd: the text ends inside an object or array, as a copy cut short
// does), or null. read: the module src/json-read.js (JSON to Excel's reader,
// RFC 8259, lines and columns as Python's json module gives them), passed in so the page loads it only for such a file.
// No limit of that reader on depth or length applies here: JSON.parse has read the text that far already.
export function placeOf(text, read) {
  const none = () => {}, lx = new read.Lexer({ begin: none, end: none, key: none, scalar: none }, { limits: { depth: Infinity, value: Infinity } });
  try { lx.push(text); lx.end(); } catch (e) {
    if (e instanceof read.JsonError && e.info.line) return { line: e.info.line, col: e.info.col, code: e.code, atEnd: !!e.info.atEnd };
    throw e;
  }
  return null;
}
export { LimitError };
