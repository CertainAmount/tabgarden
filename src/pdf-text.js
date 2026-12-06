// PDF to Text: the text of each page of a PDF, as lines or as paragraphs, written into one plain-text file per PDF. No
// DOM: the worker (src/pdf-text-worker.js) passes the PDF.js module of this site, the Node tests (tests/pdf-text.mjs)
// the same PDF.js release from node_modules. One file at a time, one page at a time. The opening and the limits are
// those of Search Text in Multiple PDFs (src/pdf-search-read.js): the file is read whole once to count the text of each
// page before PDF.js reads it (textBytesByPage), an encrypted file that opens without a password is decrypted in memory
// for that count only.
//
// What is read of a page: PDF.js's text content (page.streamTextContent: the letters the page's text operators show,
// in the order the file draws them, each run with "hasEOL" when a line break follows; white space given as spaces).
// A line is the runs up to a run with hasEOL, as src/pdf-search-read.js pageLines reads them; here each line also keeps
// where it stands on the page (the vertical place of its first run and the height of its tallest run), for paragraphs.
// Not read: annotations, form fields, attachments, letters inside pictures (no OCR).
//
// The file written (UTF-8 without a byte order mark, \n line ends):
//   with page lines   "----- Page 3 -----" above each page's text, a blank line between pages
//   without them      a blank line between pages
//   a page with no text            [no text on this page] (without page lines: [no text on page 3])
//   a page that could not be read  [could not read this page] (… page 3)
//   a page over the letter limit   [not read: more than 1,500,000 letters of text on this page] (… on page 3)
//   a page whose drawing draws itself again  [not read: a drawing on this page draws itself again] (… on page 3)
//   a page cut at the letter limit           its text, then [the rest of this page was not read: …]
// Text kept as given: no letter is changed, added or taken out, but for these (each counted and said):
//   control characters (C0 and C1, and the line and paragraph separators U+2028 and U+2029) -> a space, so a letter
//   of the file cannot start a line of its own (the rule of src/safe-out.js oneLine); half of a UTF-16 pair alone ->
//   U+FFFD (UTF-8 cannot hold it); spaces at the end of a line are left out.
import { textBytesByPage, openFile, LIMITS as READ } from './pdf-search-read.js';
import { oneLine } from './safe-out.js';
import { Doc, DEFAULT_LIMITS } from './pdf-append/doc.js';
import { get } from './pdf-append/parse.js';

export { READ };

// ---------- the page range ----------
// "1-3, 7", "5-" (to the last page), "-4" (from the first); spaces anywhere, the full-width comma and the dashes
// U+2010 to U+2015 read as ',' and '-'. -> { ranges: [[a, b]] (b Infinity for "5-"), merged and in order } | null
// (empty: every page) | { error: { part } }
export function parseRange(text) {
  const s = String(text == null ? '' : text).replace(/\uff0c/g, ',').replace(/[\u2010-\u2015\u2212]/g, '-');
  if (!s.trim()) return null;
  const out = [];
  for (const raw of s.split(',')) {
    const part = raw.trim();
    if (!part) continue;
    const m = /^(\d{0,9})\s*(-)?\s*(\d{0,9})$/.exec(part);
    if (!m || (!m[1] && !m[3]) || (!m[2] && m[3])) return { error: { part: part.slice(0, 40) } };
    const a = m[1] ? Number(m[1]) : 1, b = m[2] ? (m[3] ? Number(m[3]) : Infinity) : a;
    if (a < 1 || b < a) return { error: { part: part.slice(0, 40) } };
    out.push([a, b]);
  }
  if (!out.length) return null;
  out.sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const r of out) { const last = merged.at(-1); if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]); else merged.push([r[0], r[1]]); }
  return { ranges: merged };
}
// The pages of a file of n pages that the ranges name, in order, each once, and how many pages they name past its last
// page. ranges null: every page. -> { list: Int32Array, outside }
export function pagesOf(ranges, n) {
  if (!ranges) { const list = new Int32Array(n); for (let i = 0; i < n; i++) list[i] = i + 1; return { list, outside: 0 }; }
  const pages = [];
  let outside = 0;
  for (const [a, b] of ranges) {
    for (let p = a; p <= Math.min(b, n); p++) pages.push(p);
    if (b !== Infinity && b > n) outside += b - Math.max(a, n + 1) + 1;
  }
  return { list: Int32Array.from(pages), outside };
}
// [2, 5, 6, 7, 8, 9] -> "2, 5-9"
export function pageGroups(list) {
  const out = [];
  for (let i = 0; i < list.length;) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    out.push(j > i ? `${list[i]}-${list[j]}` : String(list[i]));
    i = j + 1;
  }
  return out.join(', ');
}

// ---------- one page ----------
// The page's lines from PDF.js's text content, up to `limit` letters (the rest is read to the end of the stream and
// dropped, as pageLines does: cancelling PDF.js's stream part way made it throw). -> { lines: [{ text, y, h }], chars,
// cut }; y: the vertical place of the line's first run with letters (null when none has a place), h: the height of its
// tallest run.
// A space PDF.js adds where it sees a gap between two runs of a line (an item of spaces only and no height, between runs
// in different fonts or over a gap wider than a space in the flow) is kept only when the gap is at least SPACE_GAP times
// the height of the run before it. PDF.js adds one from 0.102 of the font size, and the small move a typesetter puts
// after a word in italics or bold (its italic correction, about 0.17) gave a space before the comma after it
// ("background , and"). 0.18: on the bash manuals of this machine compared with pdftotext -raw page by page, the pages
// alike were 169 of 266 with each such space kept, 238 from 0.17 to 0.2, 236 at 0.22 and 115 at 0.25, where word spaces
// start to go (research/pdf-to-text/SOURCES.md). A space PDF.js puts inside one run (a gap within one font) is part of
// that run's text and stays.
export const SPACE_GAP = 0.18;
const flat = (t) => Array.isArray(t) && t.length >= 6 && t[1] === 0 && t[2] === 0;
const spaceItem = (it) => !Number(it.height) && /^ +$/.test(it.str);
// the gap between `before` and `after`, two runs on one baseline, is narrower than SPACE_GAP of the height of `before`
function smallGap(before, after) {
  if (!before || !after || !after.str || spaceItem(after) || !flat(before.transform) || !flat(after.transform)) return false;
  const w = Number(before.width), h = Number(before.height);
  if (!(w >= 0) || !(h > 0) || Math.abs(before.transform[5] - after.transform[5]) > 0.01 * h) return false;
  const gap = after.transform[4] - (before.transform[4] + w);
  return gap >= 0 && gap < SPACE_GAP * h;
}
export async function readPage(page, limit) {
  const reader = page.streamTextContent({ includeMarkedContent: false }).getReader();
  const lines = [];
  let parts = [], y = null, h = 0, chars = 0, cut = false;
  let before = null, held = null; // the last run with letters of this line; a space item waiting for the run after it
  const end = () => { lines.push({ text: parts.join(''), y, h }); parts = []; y = null; h = 0; before = null; };
  const put = (it) => {
    if (it.str && y === null && Array.isArray(it.transform)) y = Number(it.transform[5]);
    if (it.str && Number(it.height) > h) h = Number(it.height);
    chars += it.str.length;
    if (chars > limit) { cut = true; parts.push(it.str.slice(0, Math.max(0, it.str.length - (chars - limit)))); chars = limit; return; }
    parts.push(it.str);
    if (it.str && !spaceItem(it)) before = it;
    if (it.hasEOL) end();
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (cut) continue;
      for (const it of value.items) {
        if (typeof it.str !== 'string') continue;
        if (held) { const sp = held; held = null; if (!smallGap(before, it)) put(sp); if (cut) break; }
        if (before && spaceItem(it) && !it.hasEOL) { held = it; continue; }
        put(it);
        if (cut) break;
      }
    }
  } finally { try { reader.releaseLock(); } catch { /* released */ } }
  if (held && !cut) put(held);
  if (parts.length) end();
  return { lines, chars, cut };
}

// The letters a text file holds as they are; the others replaced (see the top of this file) and counted.
// -> { text, replaced }
const HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g;
export function clean(s) {
  let replaced = 0;
  let t = s.replace(HALF, () => { replaced++; return '\ufffd'; });
  if (CONTROL.test(t)) { CONTROL.lastIndex = 0; t = t.replace(CONTROL, (c) => { replaced++; return oneLine(c); }); }
  // (tab and line ends: PDF.js gives white space as spaces, so a tab or line end here came from the font's own map)
  if (/[\t\n\r]/.test(t)) t = t.replace(/[\t\n\r]/g, () => { replaced++; return ' '; });
  return { text: t, replaced };
}

// a line without the spaces at its end (a loop, not / +$/: that pattern goes over each run of spaces again from every
// space in it)
export function endSpaces(t) { let e = t.length; while (e > 0 && t.charCodeAt(e - 1) === 32) e--; return e === t.length ? t : t.slice(0, e); }

const SIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const lastOf = (s) => [...s.slice(-2)].pop() || '';
const firstOf = (s) => [...s.slice(0, 2)][0] || '';
// Lines joined into paragraphs. A paragraph ends at an empty line, where the next line moves up the page (another
// column or box), and where the step down to it is more than 1.5 times the page's usual step between lines (the median
// of its steps down). Within a paragraph a line is joined to the next with one space, with none when the line ends in
// a hyphen after a letter or digit (the hyphen is kept: "inter-" + "national" -> "inter-national"), and none between two
// Chinese or Japanese letters (they do not put spaces between words). -> [paragraph text]
export function paragraphs(lines) {
  const steps = [];
  for (let i = 1; i < lines.length; i++) {
    const a = lines[i - 1], b = lines[i];
    if (a.text.trim() && b.text.trim() && a.y !== null && b.y !== null && a.y > b.y) steps.push(a.y - b.y);
  }
  steps.sort((x, y) => x - y);
  const usual = steps.length ? steps[Math.floor((steps.length - 1) / 2)] : 0;
  // a paragraph is gathered as pieces joined once at its end, and its last letters kept apart (tail): reading the end of
  // a string built by += makes the engine copy all of it each time, once for every line (2026-12-07: 300,000 lines
  // took minutes)
  const out = [];
  let cur = null, tail = '', prev = null;
  const close = () => { if (cur !== null) out.push(cur.join('')); cur = null; };
  for (const l of lines) {
    const t = l.text.trim();
    if (!t) { close(); prev = null; continue; }
    let starts = cur === null;
    if (!starts && prev && prev.y !== null && l.y !== null) {
      const step = prev.y - l.y;
      if (step <= 0 || (usual > 0 && step > 1.5 * usual)) starts = true;
    }
    if (starts) { close(); cur = [t]; tail = t.slice(-3); }
    else {
      const hyphen = /[\p{L}\p{N}][-\u2010]$/u.test(tail);
      const join = hyphen || (SIDE.test(lastOf(tail)) && SIDE.test(firstOf(t))) ? '' : ' ';
      cur.push(join, t);
      tail = (tail + join + t.slice(-3)).slice(-3);
    }
    prev = l;
  }
  close();
  return out;
}

// the letters of a text: its UTF-16 units less the second half of each pair (no array of its letters is made)
export function letters(t) { let n = t.length; for (let i = 0; i < t.length - 1; i++) { const c = t.charCodeAt(i); if (c >= 0xd800 && c <= 0xdbff) { const d = t.charCodeAt(i + 1); if (d >= 0xdc00 && d <= 0xdfff) { n--; i++; } } } return n; }

// What one page puts in the file. read: { lines, cut } of readPage, or { failed } / { over } / { loop }; first: the first
// page of the file written (no blank line before it); sep: page lines; join: paragraphs. -> { text, chars, noText,
// replaced } (chars: the letters of the page's text, line ends and the lines this file adds not counted)
export function pageBlock(page, read, { first, sep, join, pageChars = READ.pageChars }) {
  const at = sep ? 'this page' : `page ${page}`;
  let body, chars = 0, noText = false, replaced = 0;
  if (read.failed) body = `[could not read ${at}]`;
  else if (read.over) body = `[not read: more than ${pageChars.toLocaleString('en-US')} letters of text on ${at}]`;
  else if (read.loop) body = `[not read: a drawing on ${at} draws itself again]`;
  else {
    const kept = [];
    for (const l of read.lines) { const c = clean(l.text); replaced += c.replaced; kept.push({ ...l, text: endSpaces(c.text) }); }
    const all = join ? paragraphs(kept) : kept.map((l) => l.text);
    // (leading and trailing empty lines of the page are left out; empty lines between are kept)
    let a = 0, b = all.length;
    while (a < b && !all[a].trim()) a++;
    while (b > a && !all[b - 1].trim()) b--;
    const parts = a === 0 && b === all.length ? all : all.slice(a, b);
    for (const l of kept) chars += letters(l.text); // (the letters of the lines as read: the same in both choices)
    if (!parts.length) { noText = true; body = `[no text on ${at}]`; }
    else body = parts.join(join ? '\n\n' : '\n');
    if (read.cut) body += `\n[the rest of ${at} was not read: more than ${pageChars.toLocaleString('en-US')} letters of text]`;
  }
  const text = (first ? '' : '\n\n') + (sep ? `----- Page ${page} -----\n` : '') + body;
  return { text, chars, noText, replaced };
}
// the last line of a file whose reading ended before its last page
export const endLine = (how, page, pages) => (how === 'stopped' ? `\n\n[stopped at page ${page} of ${pages}: the pages after it were not read]\n` : how === 'out' ? `\n\n[the text stops after page ${page} of ${pages}: the files chosen gave more text than this page keeps at once]\n` : `\n\n[reading ended at page ${page} of ${pages}: the pages after it were not read]\n`);

// the last line of a file whose page list names more pages than could be opened (declaredPages)
export const missingLine = (declared, missing) => `\n\n[the file's page list names ${declared} pages; ${missing} of them could not be opened and ${missing === 1 ? 'is' : 'are'} not in this text]\n`;
// The end of a file's text: the line of why it ends early (how: 'stopped', 'out' or another reason; none when read to
// the end), then the line of the pages missing from the file when there are some: both when both are so
export function fileEnd({ how = null, page = 0, pages = 0, declared = 0, missing = 0 } = {}) {
  const a = how ? endLine(how === 'stopped' || how === 'out' ? how : 'ended', page, pages) : '', b = missing ? missingLine(declared, missing) : '';
  return a && b ? a + b.slice(1) : a || b || '\n';
}

// ---------- one file ----------
// The number of pages the file's page list says it has (/Count of its root page tree node), read with this site's own
// PDF reader (src/pdf-append, as textBytesByPage), without following the tree: PDF.js opens a file whose tree points to
// a page that is not there with fewer pages than that, and the pages after the missing one are then not reached at all
// (a made-up file of 3 pages with its second page missing opened as 2 pages, its third page's text not in them). ->
// a whole number, or null (not readable here, or encrypted)
export async function declaredPages(bytes) {
  try {
    const d = new Doc(bytes, { ...DEFAULT_LIMITS, maxFileBytes: 1 << 30, maxPages: 1 << 20 });
    await d.load();
    if (d.encrypt) return null;
    const root = await d.resolve(d.rootRef);
    const tree = root && root.t === 'dict' ? await d.resolve(get(root, 'Pages')) : null;
    const c = tree && tree.t === 'dict' ? await d.resolve(get(tree, 'Count')) : null;
    return c && c.t === 'num' && Number.isInteger(c.v) && c.v >= 0 ? c.v : null;
  } catch { return null; }
}

// Reads the pages `list` (pagesOf) of one file in order. opts: { sep, join }; decrypt(bytes): the bytes of an
// unencrypted copy of an encrypted file that opens without a password, null, or { unloaded: true } (src/pdf-search-
// read.js decryptForCount through the worker). onPage({ page, k, of, pages, text, chars, noText, replaced, failed,
// over, loop, cut }) after each page (await-ed; k: how many of the pages asked are done). -> { pages, copy, read,
// noText, noTextPages, failed, failedPages, overPages, loopPages, cutPages, chars, replaced, asked } or { error } (codes
// as src/pdf-search-read.js searchFile; nocopy: the file does not allow copying its text, nothing read)
export async function textFile(pdfjs, file, { ranges = null, sep = true, join = false, options = {}, limits = READ, decrypt = null, onPage = async () => {} } = {}) {
  if (!file.size) return { error: { code: 'empty' } };
  if (file.size > limits.bytes) return { error: { code: 'too-big', limit: limits.bytes } };
  let sizes = null, loops = null, unloaded = false, declared = null;
  try {
    let bytes = new Uint8Array(await file.arrayBuffer());
    if (!new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')) return { error: { code: 'not-pdf' } };
    let counted = await textBytesByPage(bytes, limits.pageChars);
    declared = await declaredPages(bytes);
    if (counted && counted.encrypted) {
      if (file.size > limits.encryptedBytes) return { error: { code: 'encrypted-big', limit: limits.encryptedBytes } };
      const plain = decrypt ? await decrypt(bytes) : null;
      bytes = null;
      if (plain && plain.unloaded) unloaded = true;
      counted = plain instanceof Uint8Array ? await textBytesByPage(plain, limits.pageChars) : null;
      if (plain instanceof Uint8Array) declared = await declaredPages(plain);
    }
    sizes = counted && counted.sizes ? counted.sizes : null;
    loops = counted && counted.loops ? counted.loops : null;
  } catch { sizes = null; }
  if (!sizes && file.size > limits.uncheckedBytes) return { error: { code: unloaded ? 'decrypt-unloaded' : 'unchecked', limit: limits.uncheckedBytes } };
  const o = await openFile(pdfjs, file, options, limits);
  if (o.error) return { error: o.error };
  const doc = o.doc;
  try {
    const pages = doc.numPages;
    if (pages > limits.pages) return { pages, error: { code: 'too-many-pages', limit: limits.pages, pages } };
    if (sizes && sizes.length !== pages) { sizes = null; if (file.size > limits.uncheckedBytes) return { pages, error: { code: 'unchecked', limit: limits.uncheckedBytes } }; }
    // copying not allowed (ISO 32000-1 7.6.3.2 Table 22 bit 5; permissions that cannot be read count as not allowed):
    // nothing is read, as Search Text in Multiple PDFs gives no text of such a file
    let copy = false;
    try { const p = await doc.getPermissions(); copy = !Array.isArray(p) || p.includes(pdfjs.PermissionFlag.COPY); } catch { copy = false; }
    if (!copy) return { pages, copy, error: { code: 'nocopy' } };
    const { list, outside } = pagesOf(ranges, pages);
    // pages the page list names that PDF.js did not open (said, and in the file's last line)
    const missing = declared !== null && declared > pages ? declared - pages : 0;
    const r = { pages, copy, asked: list.length, outside, missing, declared, read: 0, noText: 0, noTextPages: [], failed: 0, failedPages: [], overPages: 0, loopPages: 0, cutPages: 0, chars: 0, replaced: 0 };
    for (let k = 0; k < list.length; k++) {
      const p = list[k];
      let got;
      if (sizes && loops && loops[p - 1]) { got = { loop: true }; r.loopPages++; }
      else if (sizes && sizes[p - 1] > limits.pageChars) { got = { over: true }; r.overPages++; }
      else {
        try {
          const page = await doc.getPage(p);
          got = await readPage(page, limits.pageChars);
          page.cleanup();
        } catch (e) {
          if (e && (e.name === 'StopError' || e.name === 'LimitError')) throw e;
          got = { failed: true }; r.failed++; r.failedPages.push(p);
        }
      }
      const b = pageBlock(p, got, { first: k === 0, sep, join, pageChars: limits.pageChars });
      if (!got.failed && !got.over && !got.loop) {
        r.read++;
        if (b.noText) { r.noText++; r.noTextPages.push(p); }
        if (got.cut) r.cutPages++;
      }
      r.chars += b.chars; r.replaced += b.replaced;
      await onPage({ page: p, k: k + 1, of: list.length, pages, text: b.text, chars: b.chars, noText: b.noText, replaced: b.replaced, failed: !!got.failed, over: !!got.over, loop: !!got.loop, cut: !!got.cut });
    }
    return r;
  } catch (e) {
    if (e && (e.name === 'StopError' || e.name === 'LimitError')) throw e; // (Stop, or the text of all files over its limit: from onPage)
    return { error: { code: 'damaged', why: String((e && e.message) || e).slice(0, 200) } };
  } finally { await o.task.destroy().catch(() => {}); }
}
