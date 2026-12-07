// Search Text in Multiple PDFs: opens one PDF with PDF.js and hands its text over page by page to the search
// (src/pdf-search.js). No DOM: the worker (src/pdf-search-worker.js) passes the PDF.js module of this site, the Node tests
// (tests/pdf-search.mjs) the same PDF.js release from node_modules. One file at a time, one page's text at a time. PDF.js
// reads the file in the pieces it asks for (Blob.slice); for a search, the file is also read whole once to count the text
// of each page before PDF.js reads it (textBytesByPage).
//
// What is read of a page: PDF.js's text content (page.streamTextContent: the letters the page's text operators show, each
// run with "hasEOL" when a line break follows, white space given as spaces, PDF.js's own normalization of ligatures on).
// Not read: annotations, form fields, attachments, letters inside pictures (no OCR).
import { pageText, searchPage, LIMITS as MATCH } from './pdf-search.js';
import { Doc, DEFAULT_LIMITS } from './pdf-append/doc.js';
import { get, isWhite, isDelim } from './pdf-append/parse.js';
import { readEncryption, classify, dropEncryptionLeftovers } from './pdf-password.js';

// bytes: one file's size: 90 MB, the largest file measured (research/search-multiple-pdfs/limits.csv: 552 MiB at most;
// larger files were not made); pages: one file's pages (a file of 10,000 pages measured: 9.8 s of processor time, 388 MiB
// at most in Node); pageChars: letters of one page's text, counted before PDF.js reads the page (a page over it is not
// read) and while it is read (past it, the rest is dropped); a page of 1,500,000 letters measured: its word "a" found
// 750,000 times; the 50 words "a", "a a", … 3,374,387 finds, 152 MiB at most.
// uncheckedBytes: the largest file read when its text cannot be counted before PDF.js reads it (set, not measured: a
// structure the counting below cannot walk, or an encryption it cannot undo without a password the file does not need:
// see textBytesByPage, decryptForCount).
// encryptedBytes: the largest encrypted file decrypted in memory to be counted (limits.csv decrypt-*: a file of
// 30,010,846 bytes, 867 MiB at most; 8,146,727 bytes of 10,000 pages, 573 MiB)
export const LIMITS = { bytes: 90000000, pages: 10000, pageChars: 1500000, uncheckedBytes: 2 << 20, encryptedBytes: 30000000 };

// ---------- the pages the page list names ----------
// The number of pages the file's page list names, read with this site's own PDF reader (src/pdf-append, as
// textBytesByPage; PDF to Text and the search both use it): PDF.js opens a file whose tree points to a page that is not there with fewer pages than that, and
// the pages after the missing one are then not reached at all (a made-up file of 3 pages with its second page missing
// opened as 2 pages, its third page's text not in them). The pages are counted in the tree itself (each leaf, and each
// reference in a Kids list to no dictionary, one page), not taken from its /Count: a /Count over the pages
// there made pages that PDF.js read all of said missing, and one under them left the pages past it out unsaid (PDF.js
// opens as many pages as /Count; 2026-12-07 review). A node met again is not counted again; past `maxNodes` nodes or
// DECLARED_MAX_DEPTH levels, null. -> a whole number, or null (not readable here, or encrypted)
export const DECLARED_MAX_DEPTH = 64;
export async function declaredPages(bytes, maxNodes = 1 << 20) {
  try {
    const d = new Doc(bytes, { ...DEFAULT_LIMITS, maxFileBytes: 1 << 30, maxPages: 1 << 20 });
    await d.load();
    if (d.encrypt) return null;
    const root = await d.resolve(d.rootRef);
    const top = root && root.t === 'dict' ? get(root, 'Pages') : undefined;
    if (!top || (await d.resolve(top)).t !== 'dict') return null;
    let named = 0, nodes = 0;
    const seen = new Set();
    const visit = async (v, depth) => {
      if (++nodes > maxNodes || depth > DECLARED_MAX_DEPTH) throw new Error('page list too large');
      if (v && v.t === 'ref') { if (seen.has(v.n)) return; seen.add(v.n); }
      const node = await d.resolve(v);
      if (!node || node.t !== 'dict') { if (v && v.t === 'ref') named++; return; } // (a reference to nothing: a page the list names)
      const type = get(node, 'Type'), kidsV = get(node, 'Kids');
      const branch = (type && type.t === 'name' && type.v === 'Pages') || (!(type && type.t === 'name' && type.v === 'Page') && kidsV !== undefined);
      if (!branch) { named++; return; }
      const kids = await d.resolve(kidsV);
      if (kids && kids.t === 'arr') for (const k of kids.v) await visit(k, depth + 1);
    };
    await visit(top, 0);
    return named;
  } catch { return null; }
}

// ---------- the text of each page, counted before PDF.js reads it ----------
// PDF.js holds many times the letters of a page while it reads its text (tests/hostile.mjs, 2026-12-06: one text string
// of 3,000,000 letters grew a Node process by 390 to 673 MiB before this count), so a page's text is counted first, with this
// site's own PDF reader (src/pdf-append, the engine of Sign PDF): the bytes of the strings (literal and hex) in the page's
// content streams, and for each form XObject the page draws (Do), the times it is drawn times the string bytes of the
// form (with the forms it draws in turn). A form is read once and its total kept, a form that draws itself back is
// counted once, and the count stops as soon as it is over the limit, so the counting is linear in the bytes read (a
// form drawn 10 times by a form drawn 10 times …: 2026-12-06 review, the count of each form once missed it). The data of
// inline images is left out. A page over the letter limit is then not given to PDF.js.
// -> { sizes: Int32Array of the counted bytes of each page (past `limit`: limit + 1) } or { encrypted: true } (its
// streams cannot be read here: see decryptForCount) or null (its structure cannot be walked).
export async function textBytesByPage(bytes, limit, maxDecoded = 64 << 20) {
  let d;
  try {
    d = new Doc(bytes, { ...DEFAULT_LIMITS, maxFileBytes: 1 << 30, maxPages: 1 << 20, maxDecodedStream: maxDecoded });
    await d.load();
    if (d.encrypt) return { encrypted: true };
    d.root = await d.resolve(d.rootRef);
    if (!d.root || d.root.t !== 'dict') return null;
    await d.walkPages();
  } catch { return null; }
  const over = limit + 1, cap = (n) => (n > limit ? over : n);
  // A form's total is kept by its object number and, for a form without resources of its own (it uses those of what
  // draws it), by those resources too (2026-12-06 review: kept by number alone, a small total of page 1 hid a large one
  // of page 2). A form that draws itself again, directly or through others: PDF.js follows the loop round, so the page
  // is not given to PDF.js (LOOP; 2026-12-06 review: counted as 0, a file of 1.6 KB gave 606,060 letters).
  const LOOP = -1;
  const forms = new Map(), active = new Set(), ids = new WeakMap();
  let nextId = 0;
  const resKey = (v) => (!v ? '-' : v.t === 'ref' ? 'R' + v.n : (ids.has(v) || ids.set(v, ++nextId), 'D' + ids.get(v)));
  const xobject = async (resV, name) => {
    const res = await d.resolve(resV);
    const xo = res && res.t === 'dict' ? await d.resolve(get(res, 'XObject')) : null;
    const ref = xo && xo.t === 'dict' ? get(xo, name) : null;
    return ref && ref.t === 'ref' ? ref : null;
  };
  // the string bytes of content data plus, for each form it draws, the times drawn x the form's total (LOOP passes up)
  const total = async (scans, resV) => {
    let n = 0;
    const uses = new Map();
    for (const sc of scans) { n += sc.n; for (const [k, v] of sc.uses) uses.set(k, (uses.get(k) || 0) + v); if (n > limit) return over; }
    for (const [name, times] of uses) {
      const ref = await xobject(resV, name);
      if (!ref) continue;
      const t = await formTotal(ref, resV);
      if (t === LOOP) return LOOP;
      n = cap(n + (t && times > limit / t ? over : times * t));
      if (n > limit) return over;
    }
    return n;
  };
  const formTotal = async (ref, parentRes) => {
    if (active.has(ref.n)) return LOOP;
    const f = await d.resolve(ref);
    const sub = f && f.t === 'stream' ? await d.resolve(get(f.dict, 'Subtype')) : null;
    if (!sub || sub.t !== 'name' || sub.v !== 'Form') return 0;
    const own = get(f.dict, 'Resources');
    const key = own ? 'F' + ref.n : 'F' + ref.n + '@' + resKey(parentRes);
    if (forms.has(key)) return forms.get(key);
    active.add(ref.n);
    let n;
    try { n = await total([scanContent(await d.streamData(f, false, {}), limit)], own || parentRes); } finally { active.delete(ref.n); }
    forms.set(key, n);
    return n;
  };
  const out = new Int32Array(d.pages.length), loops = new Uint8Array(d.pages.length);
  for (let i = 0; i < d.pages.length; i++) {
    const pg = d.pages[i];
    let n;
    try {
      const c = await d.resolve(get(pg.dict, 'Contents'));
      const parts = c && c.t === 'arr' ? c.v : c ? [get(pg.dict, 'Contents')] : [];
      const scans = [];
      let sum = 0;
      for (const part of parts) {
        const st = await d.resolve(part);
        if (!st || st.t !== 'stream') continue;
        const sc = scanContent(await d.streamData(st, false, {}), limit - sum);
        sum += sc.n; scans.push(sc);
        if (sum > limit) break;
      }
      n = await total(scans, pg.resources);
      if (n === LOOP) { loops[i] = 1; n = over; }
    } catch { n = over; } // a content stream that cannot be read here: not given to PDF.js either
    out[i] = n;
  }
  return { sizes: out, loops };
}

// An encrypted file that opens without a password (also one that does not allow copying its text), decrypted in memory
// only to count its text: the copy is not kept nor handed on (PL: @cantoo/pdf-lib, the library of this site's Unlock
// PDF; readEncryption and dropEncryptionLeftovers of src/pdf-password.js). -> the bytes of an unencrypted copy, or null
// (a password is needed, or the encryption is one the library does not read).
export async function decryptForCount(PL, bytes) {
  try {
    const doc0 = await PL.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    const info = readEncryption(PL, doc0);
    if (!info || info.broken) return null;
    const c = classify(info);
    if (c.kind !== 'standard' && c.kind !== 'standard-aes256') return null;
    const doc = await PL.PDFDocument.load(bytes, { password: '', updateMetadata: false });
    dropEncryptionLeftovers(PL, doc, info.ref);
    return await doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
  } catch { return null; }
}

// One pass over content data: the bytes inside its strings and the names it draws with Do (name -> times), stopping
// once the bytes are over `budget`
export function scanContent(b, budget = Infinity) {
  let n = 0, name = null;
  const uses = new Map(), len = b.length;
  const regular = (c) => !isWhite(c) && !isDelim(c);
  for (let i = 0; i < len; i++) {
    const c = b[i];
    if (c === 0x25) { while (i < len && b[i] !== 10 && b[i] !== 13) i++; continue; } // % comment
    if (c === 0x28) { // ( literal string ), nested parentheses, \\ escapes
      let depth = 1;
      for (i++; i < len; i++) {
        const x = b[i];
        if (x === 0x5c) { i++; n++; continue; }
        if (x === 0x28) depth++;
        else if (x === 0x29 && --depth === 0) break;
        n++;
      }
      if (n > budget) return { n, uses };
      name = null;
      continue;
    }
    if (c === 0x3c) { // < hex string >, not << dictionary
      if (b[i + 1] === 0x3c) { i++; continue; }
      let k = 0;
      for (i++; i < len && b[i] !== 0x3e; i++) if (!isWhite(b[i])) k++;
      n += (k + 1) >> 1;
      if (n > budget) return { n, uses };
      name = null;
      continue;
    }
    if (c === 0x2f) { // /Name (#xx escapes decoded)
      let s = '';
      for (i++; i < len && regular(b[i]); i++) {
        if (b[i] === 0x23 && i + 2 < len) { const h = parseInt(String.fromCharCode(b[i + 1], b[i + 2]), 16); if (h >= 0) { s += String.fromCharCode(h); i += 2; continue; } }
        s += String.fromCharCode(b[i]);
      }
      i--;
      name = s;
      continue;
    }
    if (regular(c)) { // an operator or a number
      const s = i;
      while (i < len && regular(b[i])) i++;
      const op = i - s === 2 ? String.fromCharCode(b[s], b[s + 1]) : '';
      // inline image: from ID to EI (its data is not text and may hold any byte)
      if (op === 'ID') { for (i++; i + 1 < len; i++) if (b[i] === 0x45 && b[i + 1] === 0x49 && (i + 2 >= len || isWhite(b[i + 2]) || isDelim(b[i + 2]))) break; i++; name = null; continue; } // (EI with no white space before it ends the data too: a reader that wants it stops later, and the text after is then counted, not missed — 2026-12-06 review)
      if (op === 'Do' && name !== null) uses.set(name, (uses.get(name) || 0) + 1);
      if (!/^[0-9.+-]/.test(String.fromCharCode(b[s]))) name = null;
      i--;
    }
  }
  return { n, uses };
}
// the bytes inside the strings of a content stream, stopping once over `budget`
export const stringBytes = (b, budget = Infinity) => scanContent(b, budget).n;

// The page's lines from PDF.js's text content, up to `limit` letters (the rest is read to the end of the stream and
// dropped: cancelling PDF.js's stream part way made it throw "Controller is already closed" from its own message
// handler, PDF.js 4.10.38 in Node: tests/pdf-search.mjs). -> { lines: [{ text, y, h }], chars, cut }; y: the vertical
// place of the line's first run with letters (null when none has a place), h: the height of its tallest run. Used by
// both PDF to Text (src/pdf-text.js) and the search (pageLines below).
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
// The search reads its pages the same way (the same spaces left out, a search for "background, and" finds the line PDF.js
// gave as "background , and"); chars: the letters kept, the spaces left out not counted, as in PDF to Text. -> { lines:
// [text], chars, cut }
export async function pageLines(page, limit) {
  const r = await readPage(page, limit);
  return { lines: r.lines.map((l) => l.text), chars: r.chars, cut: r.cut };
}

// Opens a file (a Blob: file.slice gives the pieces PDF.js asks for). options: getDocument options (fonts, character
// maps). -> { task, doc } or { task, error: { code } } (code: empty | not-pdf | locked | encryption | damaged |
// too-big | unreadable)
// the checks before anything is read: empty, over the byte limit, not a PDF (no %PDF- in the first 1,024 bytes)
async function headError(file, limits) {
  if (!file.size) return { code: 'empty' };
  if (file.size > limits.bytes) return { code: 'too-big', limit: limits.bytes };
  let head;
  try { head = new Uint8Array(await file.slice(0, 1024).arrayBuffer()); } catch { return { code: 'unreadable' }; }
  if (!new TextDecoder('latin1').decode(head).includes('%PDF-')) return { code: 'not-pdf' };
  return null;
}
export async function openFile(pdfjs, file, options = {}, limits = LIMITS) {
  const bad = await headError(file, limits);
  if (bad) return { error: bad };
  const range = new pdfjs.PDFDataRangeTransport(file.size, null);
  let task = null, unreadable = false;
  range.requestDataRange = (begin, end) => {
    file.slice(begin, end).arrayBuffer().then((b) => range.onDataRange(begin, new Uint8Array(b)), () => { unreadable = true; if (task) task.destroy().catch(() => {}); });
  };
  task = pdfjs.getDocument({ range, length: file.size, disableAutoFetch: true, disableStream: true, rangeChunkSize: 1 << 18,
    isEvalSupported: false, disableFontFace: true, fontExtraProperties: false, stopAtErrors: false, verbosity: 0, ...options });
  try {
    return { task, doc: await task.promise };
  } catch (e) {
    task.destroy().catch(() => {});
    if (unreadable) return { error: { code: 'unreadable' } };
    const name = (e && e.name) || '', msg = String((e && e.message) || e);
    if (name === 'PasswordException') return { error: { code: 'locked' } };
    if (/encrypt|security handler|crypt filter/i.test(msg)) return { error: { code: 'encryption', why: msg.slice(0, 200) } };
    return { error: { code: 'damaged', why: msg.slice(0, 200) } };
  }
}

// Copying allowed? (ISO 32000-1 7.6.3.2 Table 22 bit 5, as PDF.js gives the permissions: null when the file sets none;
// permissions that cannot be read count as not allowed: no text around the finds)
async function copyAllowed(pdfjs, doc) {
  try { const p = await doc.getPermissions(); return !Array.isArray(p) || p.includes(pdfjs.PermissionFlag.COPY); } catch { return false; }
}

// What is known of a file before searching: its pages and whether its text may be copied. -> { pages, copy } or
// { error: { code, … } } (over the page limit: code too-many-pages)
export async function scanFile(pdfjs, file, options = {}, limits = LIMITS) {
  const o = await openFile(pdfjs, file, options, limits);
  if (o.error) return { error: o.error };
  try {
    const pages = o.doc.numPages;
    if (pages > limits.pages) return { pages, error: { code: 'too-many-pages', limit: limits.pages, pages } };
    return { pages, copy: await copyAllowed(pdfjs, o.doc) };
  } catch (e) {
    return { error: { code: 'damaged', why: String((e && e.message) || e).slice(0, 200) } };
  } finally { await o.task.destroy().catch(() => {}); }
}

// Searches one file page by page. m: compile() of the words; opts: { matchCase, wholeWord, context }; keep(): how many
// finds with their text are still wanted (the rest are counted only; none when the file does not allow copying its text).
// onPage({ page, pages, counts, across, hits, noText, failed, over, cut, chars, copy }) after each page (await-ed: the
// caller may send it on; over: a page whose text is over the letter limit, not read). -> { pages, copy, read, noText,
// failed, cutPages, overPages, loopPages, declared (the pages the page list names: declaredPages, null when not
// readable), missing (of those, the ones PDF.js did not open: not searched) } or { error } (code unchecked: a file whose text cannot be counted first, over
// uncheckedBytes; decrypt-unloaded: the same for an encrypted file whose decrypting library could not be fetched;
// encrypted-big: an encrypted file over encryptedBytes; nothing was searched). decrypt(bytes): the bytes of an
// unencrypted copy of an encrypted file that opens without a password, null, or { unloaded: true } (library not fetched).
// loop: a page with a form that draws itself again (textBytesByPage), not read.
export async function searchFile(pdfjs, file, m, opts, { options = {}, limits = LIMITS, keep = () => Infinity, onPage = async () => {}, decrypt = null } = {}) {
  // the text of each page counted before PDF.js opens the file (a file whose text cannot be counted is read only when
  // small; PDF.js is not given it otherwise, also not to open it: a damaged file is read whole to be opened)
  const bad = await headError(file, limits);
  if (bad) return { error: bad };
  let sizes = null, loops = null, counted = null, unloaded = false, declared = null;
  try {
    let bytes = new Uint8Array(await file.arrayBuffer());
    counted = await textBytesByPage(bytes, limits.pageChars);
    declared = await declaredPages(bytes);
    // an encrypted file: decrypted in memory to be counted (up to encryptedBytes, the largest measured), then let go
    if (counted && counted.encrypted) {
      if (file.size > limits.encryptedBytes) return { error: { code: 'encrypted-big', limit: limits.encryptedBytes } };
      const plain = decrypt ? await decrypt(bytes) : null;
      bytes = null;
      if (plain && plain.unloaded) unloaded = true; // the library could not be fetched (offline)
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
    const copy = await copyAllowed(pdfjs, doc);
    // pages the page list names that PDF.js did not open (a /Count under them): not searched, said as a count
    const missing = declared !== null && declared > pages ? declared - pages : 0;
    let read = 0, noText = 0, failed = 0, cutPages = 0, overPages = 0, loopPages = 0;
    for (let p = 1; p <= pages; p++) {
      let r = null, text = null, cut = false, chars = 0;
      if (sizes && loops && loops[p - 1]) { loopPages++; await onPage({ page: p, pages, loop: true, copy }); continue; }
      if (sizes && sizes[p - 1] > limits.pageChars) { overPages++; await onPage({ page: p, pages, over: true, copy }); continue; }
      try {
        const page = await doc.getPage(p);
        const got = await pageLines(page, limits.pageChars);
        page.cleanup();
        cut = got.cut; chars = got.chars;
        text = pageText(got.lines);
        r = searchPage(m, text, opts, copy ? keep() : 0);
      } catch (e) {
        if (e && e.name === 'StopError') throw e;
        failed++;
        await onPage({ page: p, pages, failed: true, copy });
        continue;
      }
      read++;
      if (!text.hasText) noText++;
      if (cut) cutPages++;
      await onPage({ page: p, pages, counts: r.counts, across: r.across, hits: r.hits, noText: !text.hasText, cut, chars, units: r.units, copy });
    }
    return { pages, copy, read, noText, failed, cutPages, overPages, loopPages, declared, missing };
  } catch (e) {
    return { error: { code: 'damaged', why: String((e && e.message) || e).slice(0, 200) } };
  } finally { await o.task.destroy().catch(() => {}); }
}

export { MATCH };
