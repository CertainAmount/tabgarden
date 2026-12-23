// Remove PDF Metadata: what a PDF says about itself, and taking it out. No browser APIs here, so the measuring scripts
// under research/ and tests/pdf-meta.mjs run the same code in Node. L is the pdf-lib module (passed in).
//
// openPdf(L, bytes) reads the file with pdf-lib and then takes the document information, the catalog and the identifier
// from the current trailer (the one the last startxref names, ISO 32000-1 7.5.5 and 7.5.6). pdf-lib alone goes through
// the trailers in the order they stand in the file: an information dictionary that a later save took out came back, and
// one named only at the front of a linearized file with cross-reference streams was lost.
//
// readMeta(L, doc) lists what the file holds:
//   - every entry of the document information dictionary (trailer /Info), with its value as text; or that the
//     dictionary is damaged;
//   - the XMP packet of the catalog (/Metadata), decoded (Flate and the other filters pdf-lib reads; UTF-8, UTF-16
//     with or without a byte order mark), and its common properties: dc:title, dc:creator, dc:description,
//     dc:subject, pdf:Producer, pdf:Keywords, xmp:CreatorTool, the three xmp dates, xmpMM document and instance IDs;
//   - the file identifier (trailer /ID);
//   - metadata on other parts (counted): /Metadata streams of pages, pictures, fonts and other objects; /PieceInfo
//     (data an editing program keeps for itself) and the /LastModified of a page or a form XObject; page thumbnails
//     (/Thumb); the information dictionary of an article thread (/I); the author (/T), dates (/M, /CreationDate), unique
//     name (/NM) and subject (/Subj) of comments, pop-ups, links and other annotations, and the dates and unique name of
//     form widgets (a widget's /T is its field's name and stays);
//   - things it does not remove (counted among the objects the copy will hold, for the notes): attached files, form
//     fields, XFA form data, signatures, pictures with data of their own inside (Exif, XMP, IPTC, comments), pictures
//     that could not be looked into, optional content (layers), bookmarks, text of structure tags (/T, /Alt,
//     /ActualText, /E), named destinations, JavaScript, output intents, text of comments and links (/Contents, /RC),
//     link addresses, Web Capture and legal data of the catalog (/SpiderInfo, /Legal), damaged objects;
//   - old: earlier document information or XMP that nothing points at any more but the bytes still hold.
// stripMeta(L, doc, choice) removes what was chosen, gives the file a new /ID, then drops every object the saved file
// would no longer reach (src/pdf-reach.js): the earlier versions of objects that an incremental update left behind
// are not parsed into the document at all when a later version has the same number, and those under other numbers
// go with the unreachable ones. The document must be loaded with { updateMetadata: false }, and saved with
// saveOptions, so pdf-lib adds no Producer, Creator or dates of its own.
// leftovers(L, copy, gone) looks through the saved copy for the values that were removed (the same words can stand in a
// page, a bookmark or a damaged object).
// metaJob(L, job, …) is one whole job of the page (read a file, or make its copy and read it back), with counts; the
// worker (src/pdf-meta-worker.js) and, where a browser starts no worker, the page itself run it.
import { reachedSteps, dropUnreachedSteps, drain } from './pdf-reach.js';
import { StopError } from './heavy.js';

export const saveOptions = { useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false };
export const loadOptions = { updateMetadata: false };
const MiB = 1048576;
// Held before the memory is taken (research/remove-pdf-metadata/limits.csv). bytes: the chosen file; objects: the
// objects pdf-lib reads from it; xmp: an XMP packet after its filters; pictureHead: the part of a JPEG looked at before
// its picture data (and after it); needles, needle, search: the search of the copy (leftovers)
export const LIMITS = Object.freeze({ bytes: 256 * MiB, objects: 500000, xmp: 16 * MiB, pictureHead: 16 * MiB, needles: 2000, needle: 6, search: 64 * MiB });
export class MetaError extends Error { constructor(code, info = {}) { super(code); this.name = 'MetaError'; this.code = code; this.info = info; } }

// the XMP properties shown, in this order; the second name is the older prefix some programs write
export const XMP_PROPS = ['dc:title', 'dc:creator', 'dc:description', 'dc:subject', 'pdf:Producer', 'pdf:Keywords', 'xmp:CreatorTool', 'xmp:CreateDate', 'xmp:ModifyDate', 'xmp:MetadataDate', 'xmpMM:DocumentID', 'xmpMM:InstanceID', 'xmpMM:OriginalDocumentID'];
const OLD_PREFIX = { xmp: 'xap', xmpMM: 'xapMM' };
const MAX_SHOWN = 2000; // characters of one value shown in the table (the rest is cut with …)

const N = (L, s) => L.PDFName.of(s);
const dictOf = (L, o) => (o instanceof L.PDFDict ? o : o instanceof L.PDFStream ? o.dict : null);
function look(L, ctx, v) { try { return v instanceof L.PDFRef ? ctx.lookup(v) : v; } catch { return undefined; } }

// a PDF date (D:YYYYMMDDHHmmSSOHH'mm') as 2019-01-02 03:04:05 +09:00; anything else as it is
export function pdfDate(s) {
  const m = /^D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?([Zz]|[+-]\d\d'?(?:\d\d'?)?)?/.exec(s);
  if (!m) return s;
  let t = `${m[1]}-${m[2] || '01'}-${m[3] || '01'}`;
  if (m[4]) t += ` ${m[4]}:${m[5] || '00'}:${m[6] || '00'}`;
  if (m[7]) { const z = m[7].replace(/'/g, ''); t += /^[Zz]$/.test(z) ? ' UTC' : ` ${z.slice(0, 3)}:${z.slice(3, 5) || '00'}`; }
  return t;
}
const cut = (s) => (s.length > MAX_SHOWN ? s.slice(0, MAX_SHOWN) + '…' : s);

// one value of the information dictionary as text
function infoValue(L, ctx, v) {
  v = look(L, ctx, v);
  if (v instanceof L.PDFString || v instanceof L.PDFHexString) { try { const b = v.asBytes(); return b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? new TextDecoder('utf-8').decode(b) : v.decodeText(); } // (PDF 2.0: UTF-8 after its byte order mark, which pdf-lib reads as Latin letters)
    catch { return v.asString ? v.asString() : String(v); } }
  if (v instanceof L.PDFName) return v.decodeText ? v.decodeText() : String(v).slice(1);
  if (v instanceof L.PDFNumber || v instanceof L.PDFBool) return String(v);
  if (v === undefined || v === L.PDFNull) return '';
  return String(v);
}

// the bytes of a stream after its filters, at most `max` of them: { bytes, cut } (cut: there are more), or null when
// pdf-lib cannot undo them. A small first step, so a short stream does not take the room of a long one
function streamBytes(L, s, max = LIMITS.xmp) {
  try {
    if (!(s instanceof L.PDFRawStream)) { const b = s instanceof L.PDFStream && s.getContents ? s.getContents() : null; return b && { bytes: b.subarray(0, max), cut: b.length > max }; }
    for (const n of [65536, max]) {
      if (n > max) continue;
      const b = L.decodePDFRawStream(s).getBytes(n + 1);
      if (b.length <= n || n === max) return { bytes: b.subarray(0, n), cut: b.length > n };
    }
  } catch { /* a filter pdf-lib does not know, or damaged data */ }
  return null;
}
// XMP text: UTF-8 unless a byte order mark or the zero bytes of the first characters say UTF-16
export function xmpText(b) {
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b.length >= 2 && b[0] === 0 && b[1] !== 0) return new TextDecoder('utf-16be').decode(b);
  if (b.length >= 2 && b[0] !== 0 && b[1] === 0) return new TextDecoder('utf-16le').decode(b);
  return new TextDecoder('utf-8').decode(b);
}
const unescapeXml = (s) => s.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(lt|gt|amp|quot|apos));/g, (m, h, d, n) => {
  if (n) return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[n];
  const c = h ? parseInt(h, 16) : +d;
  return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : m;
});
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The bodies of the elements <q …>…</q> in the text, in order: what the pattern <q(?:\s[^>]*)?>([\s\S]*?)</q\s*> (global)
// finds, found by indexes. The pattern looked from each start tag with no end tag after it to the end of the text, the
// square of its length for a text of start tags only
const isSpace = (ch) => /\s/.test(ch);
export function elementBodies(text, q) {
  const out = [], open = '<' + q, close = '</' + q;
  for (let i = 0; ;) {
    const a = text.indexOf(open, i);
    if (a < 0) return out;
    let gt = a + open.length;
    if (text[gt] !== '>') {
      if (gt >= text.length || !isSpace(text[gt])) { i = a + 1; continue; }
      gt = text.indexOf('>', gt);
      if (gt < 0) return out; // no > after this start: none after a later one
    }
    let k = text.indexOf(close, gt + 1), end = -1;
    while (k >= 0) {
      let e = k + close.length;
      while (e < text.length && isSpace(text[e])) e++;
      if (text[e] === '>') { end = e + 1; break; }
      k = text.indexOf(close, k + 1);
    }
    if (end < 0) return out; // no end tag after this start: none after a later one
    out.push(text.slice(gt + 1, k));
    i = end;
  }
}
// the text with its tags (<…>) taken out, as replace(/<[^>]*>/g, '') does: only up to the last > (after it no < has a >
// to end at; the pattern looked from each such < to the end of the text)
export function noTags(v) {
  const k = v.lastIndexOf('>');
  return k < 0 ? v : v.slice(0, k + 1).replace(/<[^>]*>/g, '') + v.slice(k + 1);
}
// the value of one property, element form (<dc:title><rdf:Alt><rdf:li>…</rdf:li></rdf:Alt></dc:title>, or plain text)
// or attribute form (xmp:CreatorTool="…"); several list items are joined with "; "
export function xmpProp(text, name) {
  const [pre, local] = name.split(':');
  const out = [];
  for (const p of [pre, OLD_PREFIX[pre]].filter(Boolean)) {
    const q = esc(`${p}:${local}`);
    for (const body of elementBodies(text, `${p}:${local}`)) {
      const items = elementBodies(body, 'rdf:li');
      for (const v of items.length ? items : [body]) { const t = unescapeXml(noTags(v)).trim(); if (t) out.push(t); }
    }
    const at = new RegExp(`(?:^|[\\s<])${q}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'g');
    for (const m of text.matchAll(at)) { const t = unescapeXml(m[1] ?? m[2]).trim(); if (t) out.push(t); }
  }
  return out.length ? out.join('; ') : null;
}

// (the short names belong to inline pictures, but readers take them on a stream too)
const SHORT_FILTER = { DCT: 'DCTDecode', Fl: 'FlateDecode', LZW: 'LZWDecode', AHx: 'ASCIIHexDecode', A85: 'ASCII85Decode', RL: 'RunLengthDecode', CCF: 'CCITTFaxDecode' };
const filterNames = (L, ctx, d) => {
  const f = look(L, ctx, d.get(N(L, 'Filter'))), full = (x) => SHORT_FILTER[x] || x;
  if (f instanceof L.PDFName) return [full(f.asString().slice(1))];
  if (f instanceof L.PDFArray) return f.asArray().map((x) => full(String(look(L, ctx, x)).slice(1)));
  return [];
};

// ---------- the current trailer ----------
// The trailer dictionary the last startxref names: of a classic cross-reference table (also of a hybrid file, whose
// /XRefStm stream is only an addition to it) or the dictionary of a cross-reference stream. In a linearized file that
// is the one at the front. When it is not where startxref says, the last one in the file that names the catalog, as readers
// that rebuild a broken file take it (of a linearized file, whose last one is not the current one: the last that also
// names an information dictionary, so that what is there is shown). null: none found, and what pdf-lib took is left.
const isWhite = (c) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0;
const isDigit = (c) => c >= 0x30 && c <= 0x39;
const wordAt = (b, i, w) => { for (let k = 0; k < w.length; k++) if (b[i + k] !== w.charCodeAt(k)) return false; return true; };
export function currentTrailer(L, ctx, bytes) {
  const skip = (i) => { while (i < bytes.length && isWhite(bytes[i])) i++; return i; };
  const number = (i) => { let k = i, n = 0; while (k < bytes.length && k - i < 12 && isDigit(bytes[k])) n = n * 10 + bytes[k++] - 0x30; return k > i ? [n, k] : null; };
  const dictAt = (i) => { const o = L.PDFObjectParser.forBytes(bytes.subarray(i), ctx, false).parseObject(); return dictOf(L, o); };
  let s = bytes.length - 9;
  while (s >= 0 && !(bytes[s] === 0x73 && wordAt(bytes, s, 'startxref'))) s--;
  const at = s >= 0 && number(skip(s + 9));
  // startxref does not lead to a trailer: the last one from the end that names the catalog. 50 places are tried, each read up
  // to its stream or 64 KB (a trailer is short; places that never close would each be read to the end of the file). None
  // found: null, and what pdf-lib put together from every trailer stands, so that information of an earlier one is shown
  // and can be removed rather than passed over.
  const shortDict = (i) => { let e = i; const most = Math.min(bytes.length, i + 65536); while (e < most && !(bytes[e] === 0x73 && wordAt(bytes, e, 'stream'))) e++; return dictOf(L, L.PDFObjectParser.forBytes(bytes.subarray(i, e), ctx, false).parseObject()); };
  const last = () => {
    let linear = false, tries = 50;
    for (let i = 0; i < Math.min(1024, bytes.length); i++) if (wordAt(bytes, i, '/Linearized')) linear = true;
    for (let i = bytes.length - 5; i >= 0 && tries > 0; i--) {
      let from = -1;
      if (bytes[i] === 0x74 && wordAt(bytes, i, 'trailer')) from = i + 7;
      else if (bytes[i] === 0x2f && wordAt(bytes, i, '/XRef') && !(bytes[i + 5] === 0x53)) { let k = i; while (k > 0 && i - k < 4096 && !wordAt(bytes, k, 'obj')) k--; if (wordAt(bytes, k, 'obj')) from = k + 3; else tries--; } // (not /XRefStm)
      if (from < 0) continue;
      tries--;
      try { const d = shortDict(skip(from)); if (d && d.has(N(L, 'Root')) && (!linear || d.has(N(L, 'Info')))) return d; } catch { /* not a trailer there */ }
    }
    return null;
  };
  if (!at) return last();
  let head = 0; // some files have bytes before %PDF-, and their offsets count from it
  while (head < 1024 && head < bytes.length && !wordAt(bytes, head, '%PDF-')) head++;
  for (const from of head && head < 1024 ? [at[0], at[0] + head] : [at[0]]) {
    try {
      let i = skip(from);
      if (wordAt(bytes, i, 'xref')) {
        i += 4;
        while (i < bytes.length && (isWhite(bytes[i]) || isDigit(bytes[i]) || bytes[i] === 0x6e || bytes[i] === 0x66)) i++; // the rows: digits, n, f
        if (!wordAt(bytes, i, 'trailer')) continue;
        const d = dictAt(skip(i + 7));
        if (d) return d;
        continue;
      }
      const a = number(i), g = a && number(skip(a[1])), o = g && skip(g[1]);
      if (!g || !wordAt(bytes, o, 'obj')) continue;
      const d = dictAt(skip(o + 3));
      if (d && typeOf(L, ctx, d, 'Type') === 'XRef') return d;
    } catch { /* not a trailer there */ }
  }
  return last();
}

// ---------- counting while pdf-lib works ----------
// run: { tell(step), pace(step), signal, slice, limits } (metaJob); null for direct calls (tests, scripts).
// pdf-lib's reader and writer ask shouldWaitForTick() after the objects they did, and wait for a timer when it says
// true. ticks() answers that question from the clock (true once a slice of time has gone, on the page only: a worker has
// nothing to draw), tells the count each time another 32nd is done, and stops the reading at the object limit. (pdf-lib's
// own answer counts to a fixed number of objects, which a writer adding 50 at a time can step over for good.)
function ticks(run, what, total, done, most = 0) {
  let n = 0, told = 0, last = Date.now(), waited = false;
  return (k = 1) => {
    n += k;
    if (waited) { waited = false; last = Date.now(); } // (the slice is counted from the end of the wait: a timer of a tab in the background comes late, and each object would wait again)
    if (most && n > most) throw new MetaError('objects', { limit: most });
    if (!run) return false;
    if (run.signal && run.signal.aborted) throw new StopError();
    const at = Math.min(done(n), total), part = Math.floor((at * 32) / Math.max(total, 1));
    if (part > told) { told = part; run.tell({ what, done: at, total }); }
    if (!run.slice || Date.now() - last < run.slice) return false;
    return (waited = true);
  };
}
const EARLIER = new WeakMap(); // document -> { infos: references trailers name as /Info, again: references of objects given more than once }
export async function openPdf(L, bytes, { run = null, what = 'open', limits = LIMITS } = {}) {
  const parser = L.PDFParser.forBytesWithOptions(bytes, Infinity, false, false);
  parser.shouldWaitForTick = ticks(run, what, bytes.length, () => parser.bytes.offset(), limits.objects);
  if (run) run.tell({ what, done: 0, total: bytes.length });
  // what is written over while reading is an earlier version: the information dictionary each trailer names, and the
  // objects given more than once
  const own = parser.context, infos = new Set(), again = new Set(), assign = own.assign;
  let info = own.trailerInfo;
  Object.defineProperty(own, 'trailerInfo', { configurable: true, enumerable: true, get: () => info, set: (v) => { info = v; if (v && v.Info instanceof L.PDFRef) infos.add(v.Info); } });
  own.assign = (ref, o) => { if (own.indirectObjects.has(ref)) again.add(ref); assign.call(own, ref, o); };
  let ctx;
  try { ctx = await parser.parseDocument(); } finally { delete own.assign; Object.defineProperty(own, 'trailerInfo', { configurable: true, enumerable: true, writable: true, value: info }); }
  const t = currentTrailer(L, ctx, bytes);
  if (t) {
    const N1 = (k) => t.get(N(L, k));
    ctx.trailerInfo.Info = N1('Info');
    if (N1('ID')) ctx.trailerInfo.ID = N1('ID');
    if (N1('Encrypt')) ctx.trailerInfo.Encrypt = N1('Encrypt');
    const root = look(L, ctx, N1('Root'));
    if (root instanceof L.PDFDict && root.has(N(L, 'Pages'))) ctx.trailerInfo.Root = N1('Root');
  }
  const doc = new L.PDFDocument(ctx, false, false); // (as PDFDocument.load makes it: an encrypted file is refused here)
  EARLIER.set(doc, { infos, again });
  if (run) run.tell({ what, done: bytes.length, total: bytes.length });
  return doc;
}
export async function savePdf(L, doc, { run = null } = {}) {
  const W = L.PDFStreamWriter.forContext(doc.context, Infinity), total = Math.max(1, doc.context.enumerateIndirectObjects().length);
  W.shouldWaitForTick = ticks(run, 'write', total, (n) => Math.floor(n / 2)); // (each object is measured, then written)
  if (run) run.tell({ what: 'write', done: 0, total });
  const out = await W.serializeToBuffer();
  if (run) run.tell({ what: 'write', done: total, total });
  return out;
}

// walk every object of the file once: indirect objects and the dictionaries and arrays inside them.
// fn(dictionary, the object it belongs to, the reference of the indirect object it is in)
const EVERY = 2000;
// Dictionaries whose keys are names the file made up (a picture can be called /Metadata there): they go into `named`. Only
// at their own places: the kinds of resources straight under a /Resources (or a form's /DR), the glyphs of a font, the old
// destinations of the catalog, the roles and classes of a structure tree, the states of an appearance. The same word
// elsewhere (the /Shading of a pattern) is an ordinary dictionary, and what it holds is counted and removed.
const RESOURCES = ['XObject', 'Properties', 'Font', 'ExtGState', 'ColorSpace', 'Pattern', 'Shading'], STATES = ['N', 'R', 'D'];
function addNamed(L, ctx, d, named) {
  const at = (from, k) => { const v = from.get(N(L, k)), x = v === undefined ? v : look(L, ctx, v); return x instanceof L.PDFDict ? x : null; };
  const add = (from, k) => { const x = at(from, k); if (x) named.add(x); };
  for (const k of ['Resources', 'DR']) { const res = at(d, k); if (res) for (const kind of RESOURCES) add(res, kind); }
  if (d.has(N(L, 'CharProcs'))) add(d, 'CharProcs');
  if (d.has(N(L, 'Dests')) && typeOf(L, ctx, d, 'Type') === 'Catalog') add(d, 'Dests'); // (elsewhere /Dests is a tree of names)
  for (const k of ['RoleMap', 'ClassMap']) add(d, k);
  const ap = at(d, 'AP');
  if (ap) for (const k of STATES) add(ap, k);
}
function* eachDictSteps(L, ctx, fn, named = null) {
  const { PDFDict, PDFArray, PDFStream } = L, seen = new Set(), holds = (v) => v instanceof PDFDict || v instanceof PDFArray || v instanceof PDFStream;
  let n = 0;
  for (const [ref, top] of ctx.enumerateIndirectObjects()) {
    const todo = [top];
    while (todo.length) {
      const o = todo.pop();
      if (!holds(o) || seen.has(o)) continue;
      seen.add(o);
      const d = dictOf(L, o);
      if (d) { if (named) addNamed(L, ctx, d, named); fn(d, o, ref); for (const [, v] of d.entries()) if (holds(v)) todo.push(v); }
      else for (let i = 0; i < o.size(); i++) { const v = o.get(i); if (holds(v)) todo.push(v); }
    }
    if (++n % EVERY === 0) yield n;
  }
}
const typeOf = (L, ctx, d, key) => { const t = look(L, ctx, d.get(N(L, key))); return t instanceof L.PDFName ? t.asString().slice(1) : ''; };
// An annotation other than a form widget: its /T is an author (on a comment, a pop-up, a link that a program marked),
// its /NM a unique name, /Subj a subject line, /M and /CreationDate dates. A widget's /T is its form field's name, so
// only its dates and unique name are taken out.
export const ANNOT_WHO = ['T', 'M', 'CreationDate', 'NM', 'Subj'];
export const WIDGET_WHO = ['M', 'CreationDate', 'NM'];
const annotKind = (L, ctx, d) => {
  const sub = typeOf(L, ctx, d, 'Subtype'), type = typeOf(L, ctx, d, 'Type');
  if (!sub || !(type === 'Annot' || (!type && d.has(N(L, 'Rect'))))) return '';
  return sub === 'Widget' || d.has(N(L, 'FT')) ? 'widget' : 'comment';
};
const whoKeys = (L, d, kind) => (kind === 'comment' ? ANNOT_WHO : kind === 'widget' ? WIDGET_WHO : []).filter((k) => d.has(N(L, k)));
// a file specification with a file inside, with or without its /Type (the /EF of a usage-rights signature is a list of names)
const holdsFile = (L, ctx, d) => look(L, ctx, d.get(N(L, 'EF'))) instanceof L.PDFDict;
const isForm = (L, ctx, d, o) => o instanceof L.PDFStream && typeOf(L, ctx, d, 'Subtype') === 'Form'; // a form XObject: a drawing used on pages
// the article threads of the catalog that have an information dictionary (/I: title, author …)
function threadsOf(L, ctx, cat) {
  const list = look(L, ctx, cat.get(N(L, 'Threads'))), out = new Set();
  if (list instanceof L.PDFArray) for (let i = 0; i < list.size(); i++) { const t = look(L, ctx, list.get(i)); if (t instanceof L.PDFDict) out.add(t); }
  return out;
}
const isThread = (L, ctx, d, threads) => d.has(N(L, 'I')) && (threads.has(d) || typeOf(L, ctx, d, 'Type') === 'Thread');

const outlineCount = (L, ctx, root) => { // bookmarks with a title, following /First and /Next
  let n = 0; const seen = new Set(), todo = [];
  const r = look(L, ctx, root); if (r instanceof L.PDFDict) todo.push(r.get(N(L, 'First')));
  while (todo.length) {
    const d = look(L, ctx, todo.pop());
    if (!(d instanceof L.PDFDict) || seen.has(d)) continue;
    seen.add(d); if (d.has(N(L, 'Title'))) n++;
    todo.push(d.get(N(L, 'Next')), d.get(N(L, 'First')));
  }
  return n;
};
const nameTreeCount = (L, ctx, root) => { // entries of a name tree (/Names pairs, /Kids)
  let n = 0; const seen = new Set(), todo = [root];
  while (todo.length) {
    const d = look(L, ctx, todo.pop()); if (!(d instanceof L.PDFDict) || seen.has(d)) continue; seen.add(d);
    const names = look(L, ctx, d.get(N(L, 'Names'))), kids = look(L, ctx, d.get(N(L, 'Kids')));
    if (names instanceof L.PDFArray) n += Math.floor(names.size() / 2);
    if (kids instanceof L.PDFArray) for (let i = 0; i < kids.size(); i++) todo.push(kids.get(i));
  }
  return n;
};

// a structure element: its /Type may be left out, its kind (/S) and parent (/P) may not
const isElem = (L, ctx, d, type) => type === 'StructElem' || (!type && d.has(N(L, 'P')) && !!typeOf(L, ctx, d, 'S'));

// ---------- data inside pictures ----------
// The blocks of a JPEG, up to its end mark and what is written after that. 'data': one that is not part of the picture's own format (a comment, or
// an application block other than JFIF, an ICC profile and Adobe's colour mark: Exif, XMP, IPTC, thumbnails, content
// credentials …), or 8 bytes or more after the end of the picture (a second picture, a phone's own data); '': none; 'unsure': not the blocks of a JPEG; 'more': b ends first (whole: there is no more)
export function jpegBlocks(b, whole = true) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return 'unsure';
  for (let i = 2; ;) {
    while (i < b.length && b[i] === 0xff && b[i + 1] === 0xff) i++; // fill bytes
    if (i + 4 > b.length) return b[i + 1] === 0xd9 ? '' : whole ? 'unsure' : 'more';
    if (b[i] !== 0xff) return 'unsure';
    const m = b[i + 1];
    if (m === 0xd9) { // the end: what follows it, without the filling some programs add
      let n = 0;
      for (let k = i + 2; k < b.length && n < 8; k++) if (!(isWhite(b[k]) || b[k] === 0xff)) n++;
      return n >= 8 ? 'data' : whole ? '' : 'more';
    }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) return 'unsure';
    if (m === 0xfe || (m >= 0xe0 && m <= 0xef)) {
      if (i + 16 > b.length && !whole) return 'more';
      const mark = String.fromCharCode(...b.subarray(i + 4, Math.min(i + 15, i + 2 + len)));
      if (len > 2 && !(m === 0xe0 && /^JF(IF|XX)/.test(mark)) && !(m === 0xe2 && mark === 'ICC_PROFILE') && !(m === 0xee && mark.startsWith('Adobe'))) return 'data';
    }
    i += 2 + len;
    if (m !== 0xda) continue;
    // picture data: up to the next mark (FF 00 is a data byte, FF D0 to FF D7 stand between its parts)
    for (;;) {
      i = b.indexOf(0xff, i);
      if (i < 0 || i + 1 >= b.length) return whole ? '' : 'more'; // (cut short: nothing more to look at)
      const x = b[i + 1];
      if (x === 0xff) { i++; continue; }
      if (x === 0 || (x >= 0xd0 && x <= 0xd7)) { i += 2; continue; }
      break;
    }
  }
}
// The boxes of a JPEG 2000 file (JP2): 'data' with an XML, UUID or UUID-info box; '' without (also for a bare
// codestream, FF 4F, which has no boxes); 'unsure': neither
export function jp2Boxes(b) {
  if (b[0] === 0xff && b[1] === 0x4f) return '';
  const u32 = (i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  if (b.length < 12 || !wordAt(b, 4, 'jP  ')) return 'unsure';
  for (let i = 0; i + 8 <= b.length;) {
    if (wordAt(b, i + 4, 'xml ') || wordAt(b, i + 4, 'uuid') || wordAt(b, i + 4, 'uinf')) return 'data';
    let len = u32(i);
    if (len === 0) return '';
    if (len === 1) len = u32(i + 8) * 4294967296 + u32(i + 12);
    if (len < 8) return 'unsure';
    i += len;
  }
  return '';
}
function pictureData(L, ctx, s) {
  const f = filterNames(L, ctx, s.dict), k = f.findIndex((x) => x === 'DCTDecode' || x === 'JPXDecode');
  if (k < 0) return '';
  if (f[k] === 'JPXDecode') return k ? 'unsure' : jp2Boxes(s.contents);
  if (!k) return jpegBlocks(s.contents);
  // the filters before the JPEG one undone, only as far as the blocks go
  const dict = L.PDFDict.withContext(ctx), parms = look(L, ctx, s.dict.get(N(L, 'DecodeParms')));
  dict.set(N(L, 'Filter'), ctx.obj(f.slice(0, k)));
  if (parms instanceof L.PDFArray) dict.set(N(L, 'DecodeParms'), ctx.obj(parms.asArray().slice(0, k)));
  for (const n of [65536, MiB, LIMITS.pictureHead]) {
    const r = streamBytes(L, L.PDFRawStream.of(dict, s.contents), n);
    if (!r) return 'unsure';
    const said = jpegBlocks(r.bytes, !r.cut);
    if (said !== 'more') return said;
  }
  return 'unsure';
}

// ---------- what the file holds ----------
const INFO_KEYS = ['Author', 'Creator', 'Producer', 'CreationDate', 'ModDate'];
export const DAMAGED = '(damaged)'; // the key of the one row of an information dictionary that could not be read
export function* readMetaSteps(L, doc) {
  const ctx = doc.context, cat = doc.catalog;
  const info = [];
  const infoRef = ctx.trailerInfo.Info, infoDict = look(L, ctx, infoRef);
  if (infoDict instanceof L.PDFDict) for (const [k, v] of infoDict.entries()) {
    const key = k.asString().slice(1); let value = infoValue(L, ctx, v);
    if (/Date$/.test(key)) value = pdfDate(value);
    info.push({ key, value: cut(value) });
  } else if (infoDict && infoDict !== L.PDFNull) info.push({ key: DAMAGED, value: '', damaged: true });
  let xmp = null;
  const metaRef = cat.get(N(L, 'Metadata')), ms = look(L, ctx, metaRef);
  if (ms instanceof L.PDFStream) {
    const r = streamBytes(L, ms);
    const filters = filterNames(L, ctx, ms.dict);
    xmp = { bytes: r && !r.cut ? r.bytes.length : null, filters, props: [], why: !r ? 'filter' : r.cut ? 'big' : '' };
    if (r && !r.cut) {
      const t = xmpText(r.bytes);
      for (const p of XMP_PROPS) { const v = xmpProp(t, p); if (v != null) xmp.props.push({ name: p, value: cut(v) }); }
    }
  } else if (ms && ms !== L.PDFNull) xmp = { bytes: null, filters: [], props: [], why: 'damaged' };
  const idArr = look(L, ctx, ctx.trailerInfo.ID);
  let id = null;
  if (idArr instanceof L.PDFArray && idArr.size()) { const a = look(L, ctx, idArr.get(0)); id = a instanceof L.PDFHexString ? a.asString() : a instanceof L.PDFString ? [...a.asString()].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('') : String(a); }

  // what the copy will hold (an attachment, a form or a comment of an earlier version that nothing points at does not go
  // into it, so it is not said to stay)
  const live = yield* reachedSteps(L, doc, { raw: true }), before = live.size;
  const parts = { metadata: 0, pieceInfo: 0, thumbs: 0, threads: 0, authors: 0 };
  // left in the copy and said per file: attached files; form fields (names, values, tooltips); XFA form data; signatures;
  // pictures with data of their own; pictures not looked into; layers; bookmarks; text of structure tags; named
  // destinations; JavaScript; output intents; text of comments and links; link addresses; Web Capture and legal data;
  // damaged objects
  const keep = { attachments: 0, formFields: 0, xfa: false, signatures: 0, jpegMeta: 0, pictureUnread: 0, layers: false, bookmarks: 0, structure: 0, dests: 0, scripts: 0, intents: 0, commentText: 0, links: 0, catalogData: false, damaged: 0 };
  const threads = threadsOf(L, ctx, cat), signed = new Set(), named = new Set(), marked = []; // marked: [dictionary, part], counted when every named one is known
  let old = false;
  const steps = eachDictSteps(L, ctx, (d, o, ref) => {
    if (d !== cat && d.has(N(L, 'Metadata'))) marked.push([d, 'metadata']);
    const type = typeOf(L, ctx, d, 'Type'), sub = typeOf(L, ctx, d, 'Subtype');
    if (type === 'Page' && d.has(N(L, 'Thumb'))) parts.thumbs++;
    if (d.has(N(L, 'PieceInfo'))) marked.push([d, 'pieceInfo']); else if ((type === 'Page' || isForm(L, ctx, d, o)) && d.has(N(L, 'LastModified'))) parts.pieceInfo++;
    if (isThread(L, ctx, d, threads)) parts.threads++;
    const kind = annotKind(L, ctx, d);
    if (whoKeys(L, d, kind).length) parts.authors++;
    if (!live.has(ref)) {
      if (d === dictOf(L, ctx.lookup(ref)) && ((type === 'Metadata' && o instanceof L.PDFStream) || (!type && !d.has(N(L, 'Parent')) && INFO_KEYS.some((k) => d.has(N(L, k)))))) old = true;
      return;
    }
    if (kind === 'comment') {
      if (d.has(N(L, 'Contents')) || d.has(N(L, 'RC'))) keep.commentText++;
      if (sub === 'Link') keep.links++;
    }
    if (holdsFile(L, ctx, d)) keep.attachments++;
    if (isElem(L, ctx, d, type) && ['T', 'Alt', 'ActualText', 'E'].some((k) => d.has(N(L, k)))) keep.structure++;
    if (d.has(N(L, 'JS'))) keep.scripts++;
    if (type === 'OutputIntent' || (!type && /^(GTS_|ISO_PDFE)/.test(typeOf(L, ctx, d, 'S')))) keep.intents++;
    const ft = typeOf(L, ctx, d, 'FT');
    if (ft === 'Sig') { const v = look(L, ctx, d.get(N(L, 'V'))); if (v) signed.add(v); } else if (ft) keep.formFields++;
    if (d.has(N(L, 'ByteRange')) && d.has(N(L, 'Contents'))) signed.add(d); // (also a usage-rights signature, which has no field)
    if (o instanceof L.PDFRawStream && sub === 'Image') { const x = pictureData(L, ctx, o); if (x === 'data') keep.jpegMeta++; else if (x) keep.pictureUnread++; }
  }, named);
  for (const n of steps) yield before + n;
  for (const [d, part] of marked) if (!named.has(d)) parts[part]++;
  const was = EARLIER.get(doc); // (also an earlier dictionary with a title only, or one an update wrote over)
  if (was) {
    if (was.again.has(infoRef) || was.again.has(metaRef)) old = true;
    for (const r of was.infos) if (r !== infoRef && !live.has(r)) { const d = look(L, ctx, r); if (d instanceof L.PDFDict && d.entries().length) old = true; }
  }
  keep.signatures = signed.size;
  for (const ref of live) if (ref !== infoRef && ref !== metaRef && ctx.lookup(ref) instanceof L.PDFInvalidObject) keep.damaged++;
  // a file attachment named only in the catalog's /Names /EmbeddedFiles tree is counted through its Filespec above
  if (cat.has(N(L, 'OCProperties'))) keep.layers = true;
  if (cat.has(N(L, 'SpiderInfo')) || cat.has(N(L, 'Legal'))) keep.catalogData = true;
  const form = look(L, ctx, cat.get(N(L, 'AcroForm')));
  if (form instanceof L.PDFDict && form.has(N(L, 'XFA'))) keep.xfa = true;
  keep.bookmarks = outlineCount(L, ctx, cat.get(N(L, 'Outlines')));
  const names = look(L, ctx, cat.get(N(L, 'Names'))), dests = look(L, ctx, cat.get(N(L, 'Dests')));
  keep.dests = (names instanceof L.PDFDict ? nameTreeCount(L, ctx, names.get(N(L, 'Dests'))) : 0) + (dests instanceof L.PDFDict ? dests.entries().length : 0);
  return { info, xmp, id, parts, keep, old };
}
export const readMeta = (L, doc) => drain(readMetaSteps(L, doc));

// ---------- taking it out ----------
// choice: { info: true | [keys to remove], xmp: bool, parts: bool, authors: bool, random(n) -> Uint8Array }
// Returns what was removed: { info: n, xmp: bool, xmpShared: bool, parts: n, authors: n, id: bool, gone: [{ name, text }] }
// xmpShared: the packet was taken from the document, but another part that was kept uses the same one, so it is still in
// the copy. gone: the values taken out, for leftovers().
export function* stripMetaSteps(L, doc, choice) {
  const ctx = doc.context, cat = doc.catalog, done = { info: 0, xmp: false, xmpShared: false, parts: 0, authors: 0, id: false, gone: [] };
  const lost = (name, v) => { const text = infoValue(L, ctx, v); if (text) done.gone.push({ name, text }); };
  const infoRef = ctx.trailerInfo.Info, infoDict = look(L, ctx, infoRef);
  const all = choice.info === true, keys = all ? null : new Set(choice.info || []);
  if (infoDict instanceof L.PDFDict) {
    for (const [k, v] of [...infoDict.entries()]) { const key = k.asString().slice(1); if (all || keys.has(key)) { lost(key, v); infoDict.delete(k); done.info++; } }
    if (!infoDict.entries().length) ctx.trailerInfo.Info = undefined; // nothing left: no information dictionary at all
  } else if (infoRef) { // a broken entry (not a dictionary)
    if (!infoDict || infoDict === L.PDFNull) ctx.trailerInfo.Info = undefined;
    else if (all || keys.has(DAMAGED)) { ctx.trailerInfo.Info = undefined; done.info++; }
  }
  const packet = cat.get(N(L, 'Metadata'));
  if (choice.xmp && packet) {
    const s = look(L, ctx, packet), r = s instanceof L.PDFStream ? streamBytes(L, s) : null;
    if (r && !r.cut) { const t = xmpText(r.bytes); for (const p of XMP_PROPS) for (const text of (xmpProp(t, p) || '').split('; ')) if (text) done.gone.push({ name: p, text }); }
    cat.delete(N(L, 'Metadata')); done.xmp = true;
  }
  let before = 0;
  if (choice.parts || choice.authors) {
    const threads = threadsOf(L, ctx, cat), named = new Set(), marked = [];
    const take = (d, k) => { if (!d.has(N(L, k))) return; d.delete(N(L, k)); done.parts++; };
    for (const n of eachDictSteps(L, ctx, (d, o) => {
      if (choice.parts) {
        if (d.has(N(L, 'Metadata')) || d.has(N(L, 'PieceInfo'))) marked.push(d); // taken below, when every named dictionary is known
        const page = typeOf(L, ctx, d, 'Type') === 'Page';
        if (page) take(d, 'Thumb');
        if (page || isForm(L, ctx, d, o)) take(d, 'LastModified');
        if (isThread(L, ctx, d, threads)) {
          const i = look(L, ctx, d.get(N(L, 'I')));
          if (i instanceof L.PDFDict) for (const [k, v] of i.entries()) lost(k.asString().slice(1), v);
          take(d, 'I');
        }
      }
      if (choice.authors) {
        const who = whoKeys(L, d, annotKind(L, ctx, d));
        for (const k of who) { lost('/' + k, d.get(N(L, k))); d.delete(N(L, k)); }
        if (who.length) done.authors++;
      }
    }, named)) yield n;
    for (const d of marked) if (!named.has(d)) { if (d !== cat) take(d, 'Metadata'); take(d, 'PieceInfo'); }
    before = ctx.enumerateIndirectObjects().length;
  }
  // the file identifier cannot be left out of most files (encryption and some readers use it): a new random one
  const idArr = look(L, ctx, ctx.trailerInfo.ID);
  if (idArr instanceof L.PDFArray) {
    const hex = () => L.PDFHexString.of([...choice.random(16)].map((x) => x.toString(16).padStart(2, '0')).join(''));
    const first = hex();
    ctx.trailerInfo.ID = ctx.obj([first, first]);
    done.id = true;
  }
  const steps = dropUnreachedSteps(L, doc, { raw: true });
  for (;;) {
    const s = steps.next();
    if (!s.done) { yield before + s.value; continue; }
    if (done.xmp && s.value.has(packet)) { done.xmp = false; done.xmpShared = true; }
    return done;
  }
}
export const stripMeta = (L, doc, choice) => drain(stripMetaSteps(L, doc, choice));

// ---------- the removed values, looked for in the copy ----------
// The copy is searched for the values taken out (gone), in the text strings of its objects and in the bytes of its
// streams after their filters (written as UTF-8 or Latin-1, UTF-16, or hexadecimal digits). It says where the same words still
// stand: [{ place, names: [the entries they were removed from] }], and whether the search ended early (partial: the
// streams unpack to more than LIMITS.search). It is a help, not a proof: words drawn letter by letter or with a font's
// own codes are not seen.
// Looked for: names, titles, programs and identifiers, not dates and the unique names of comments (the same second written
// elsewhere, such as in a signature, says nothing about who). At least LIMITS.needle letters and digits (a letter outside
// ASCII counts as two), as whole words; a name of a person (NAMES) from two letters outside ASCII or three of ASCII, where no letter or
// digit of any script stands next to it, and only in text (not among the bytes of an attached picture, nor in the drawing orders
// of a page: inside its strings). Not one that also stands in an information entry that was kept. A title, subject or keyword found
// in the pages, the bookmarks or the tags is not reported: it is usually meant to be there.
// At most LIMITS.needles different values, names first; `over` counts the others, `short` lists the entries whose name
// was too short to look for.
const NAMES = new Set(['Author', 'dc:creator', '/T']);
const TOPIC = new Set(['Title', 'Subject', 'Keywords', 'dc:title', 'dc:description', 'dc:subject', 'pdf:Keywords', '/Subj']);
const PROGRAM = new Set(['Creator', 'Producer', 'xmp:CreatorTool', 'pdf:Producer']);
const NOT_SOUGHT = /Date$|^\/(M|NM)$/;
const rank = (n) => (NAMES.has(n) ? 0 : TOPIC.has(n) ? 2 : PROGRAM.has(n) ? 3 : /^xmpMM:/.test(n) ? 4 : 1); // (1: an entry a program or company added, such as Company or Manager)
const DOCUMENT_TEXT = new Set(['content', 'bookmarks', 'tags']);
const weight = (s) => { let n = 0; for (const c of s) n += c.charCodeAt(0) > 127 ? 2 : /[A-Za-z0-9]/.test(c) ? 1 : 0; return n; };
const wordy = (c) => c !== undefined && c !== '' && /[A-Za-z0-9]/.test(c), letter = (c) => c !== undefined && c !== '' && /[\p{L}\p{N}\p{M}]/u.test(c), notAscii = (c) => wordy(c) || (c !== undefined && c > '\x7f');
// Looks for many words in one pass over a text. The first two characters of each are marked in a table; the words that start
// with them are in order, so the last one not after the text here is found by halving, and every other word that stands here
// is a beginning of that one (`up`: the longest such word). So the time is in step with the text and hardly with the number
// of words, also when they share their first characters and the text says those over and over.
// words: [word (two characters or more), item, edge]: edge(c) says which neighbours make it part of a longer word (none: no such test).
// scan(text, found, from, to) puts the items of words that start at from … to - 1 into the set `found`.
export function finder(words) {
  const first = new Uint8Array(65536), by = new Map(), key = (a, b) => (a * 257 + b) & 0xffff, all = new Map();
  for (const [w, item, edge] of words) { if (!all.has(w)) all.set(w, { w, items: [], up: null }); all.get(w).items.push([item, edge]); }
  for (const w of [...all.keys()].sort()) { // (sorted by character code, as < compares)
    const k = key(w.charCodeAt(0), w.charCodeAt(1)); first[k] = 1;
    if (!by.has(k)) by.set(k, []);
    const list = by.get(k), x = all.get(w);
    let up = list.at(-1) || null; while (up && !w.startsWith(up.w)) up = up.up;
    x.up = up; list.push(x);
  }
  const most = Math.max(0, ...[...all.keys()].map((w) => w.length));
  return (s, found, from = 0, to = s.length) => {
    if (!words.length) return;
    for (let i = from, a = s.charCodeAt(from), e = Math.min(to, s.length - 1); i < e; i++) {
      const b = s.charCodeAt(i + 1), k = key(a, b); a = b;
      if (!first[k]) continue;
      const list = by.get(k); let x = list[0];
      if (list.length > 1) { const t = s.slice(i, i + most); let lo = 0, hi = list.length; while (lo < hi) { const m = (lo + hi) >> 1; if (list[m].w <= t) lo = m + 1; else hi = m; } x = lo ? list[lo - 1] : null; }
      while (x && !s.startsWith(x.w, i)) x = x.up;
      for (; x; x = x.up) for (const [item, edge] of x.items) if (!found.has(item) && !(edge && ((edge(x.w[0]) && edge(s[i - 1])) || (edge(x.w.at(-1)) && edge(s[i + x.w.length]))))) found.add(item);
    }
  };
}
// true when s holds the word(s) w, not as a part of a longer word
export const holdsWord = (s, w) => { const found = new Set(); finder([[w, 1, wordy]])(s, found); return found.size > 0; };
const latin1 = (b) => new TextDecoder('latin1').decode(b);
// the strings of a page's drawing orders, (…) and <…>, as characters of one byte, a line for each
const PIECE = MiB; // characters looked through between two counts
export const drawnStrings = (s) => drain(drawnSteps(s));
function* drawnSteps(s) {
  const out = []; let next = PIECE;
  let e = -1, open = 0; // e: the next >; open: brackets met that have no end (after 64 of them each one is stepped over whole)
  for (let i = 0; i < s.length; i++) {
    if (i >= next) { next = i + PIECE; yield; }
    if (s[i] === '<') {
      if (s[i + 1] === '<') { i++; continue; }
      if (e < i) { e = s.indexOf('>', i); if (e < 0) e = Infinity; }
      if (e - i < 65536) { const h = s.slice(i + 1, e).replace(/\s/g, ''); if (/^[0-9a-fA-F]+$/.test(h)) out.push((h.length % 2 ? h + '0' : h).replace(/../g, (x) => String.fromCharCode(parseInt(x, 16)))); i = e; }
    } else if (s[i] === '(') {
      let t = '', k = i + 1, deep = 1;
      for (; k < s.length && k - i < 65536; k++) {
        const c = s[k];
        if (c === '\\') { const o = /^[0-7]{1,3}/.exec(s.slice(k + 1, k + 4)); if (o) { t += String.fromCharCode(parseInt(o[0], 8) & 255); k += o[0].length; } else { k++; t += { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '\n': '', '\r': '' }[s[k]] ?? s[k] ?? ''; } continue; }
        if (c === '(') deep++; else if (c === ')' && !--deep) break;
        t += c;
      }
      if (!deep) { out.push(t); i = k; } else if (++open > 64) i = k; // (no end within 64 KB: not a string, the bytes of a small picture)
    }
  }
  return out.join('\n');
}
function needlesOf(gone, kept) {
  const by = new Map(), short = new Set(); // text -> names
  for (const { name, text } of gone.filter((x) => !NOT_SOUGHT.test(x.name)).sort((a, b) => rank(a.name) - rank(b.name))) {
    const t = text.trim();
    if (!t || t.length > 500 || kept.some((v) => v.includes(t))) continue;
    if (weight(t) < LIMITS.needle) { if (!NAMES.has(name)) continue; if (weight(t) < 3 || !/\p{L}/u.test(t)) { short.add(name); continue; } }
    if (!by.has(t)) by.set(t, new Set());
    by.get(t).add(name);
  }
  const all = [...by].slice(0, LIMITS.needles), inText = [], inBytes = [], inPage = [], inFile = [];
  for (const [text, set] of all) {
    const x = { names: [...set] }, brief = weight(text) < LIMITS.needle, wide = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); wide[2 * i] = c >> 8; wide[2 * i + 1] = c & 255; }
    const hex = (b) => [...b].map((c) => c.toString(16).padStart(2, '0')).join('');
    const utf8 = new TextEncoder().encode(text), one = /^[\x20-\xff]*$/.test(text) ? Uint8Array.from(text, (c) => c.charCodeAt(0)) : utf8;
    const words = [...new Set([latin1(utf8), latin1(one)])], coded = [...new Set([latin1(wide), hex(wide), hex(wide).toUpperCase(), hex(one), hex(one).toUpperCase()])];
    if (brief) {
      if (NAMES_ONLY(x.names).length) x.names = NAMES_ONLY(x.names); // (a short name that is also a program's or a title's: said as the name)
      inText.push([text, x, letter]);
      for (const w of words) { inPage.push([w, x, notAscii]); inFile.push([w, x, notAscii]); }
      inPage.push([latin1(wide), x, null]);
    } else {
      inText.push([text, x, wordy]);
      for (const w of words) inBytes.push([w, x, wordy]);
      for (const w of coded) inBytes.push([w, x, null]);
    }
  }
  return { n: all.length, over: by.size - all.length, short: [...short], inText: finder(inText), inBytes: finder(inBytes), inPage: inPage.length ? finder(inPage) : null, inFile: inFile.length ? finder(inFile) : null };
}
const NAMES_ONLY = (names) => names.filter((n) => NAMES.has(n));
// XML without its own words: the text and the values of attributes, a line for each; not the names of elements and
// attributes, namespaces, and <? … ?> (an XMP packet closes with <?xpacket end="w"?>: not a person called End)
export function markupWords(s) {
  const out = [];
  for (let i = 0; i < s.length;) {
    const a = s.indexOf('<', i);
    if (a < 0) { out.push(s.slice(i)); break; }
    if (a > i) out.push(s.slice(i, a));
    if (s[a + 1] === '?') { const e = s.indexOf('?>', a); if (e < 0) { out.push(s.slice(a + 2)); break; } i = e + 2; continue; }
    if (s[a + 1] === '!') { i = a + (s.startsWith('<![CDATA[', a) ? 9 : 2); continue; } // (what a comment or CDATA says is text)
    let k = a + 1, name = k; // name: where the name of the attribute starts
    for (; k < s.length && s[k] !== '>'; k++) {
      if (/\s/.test(s[k])) name = k + 1;
      if (s[k] !== '"' && s[k] !== "'") continue;
      const e = s.indexOf(s[k], k + 1), end = e < 0 ? s.length : e;
      if (!s.startsWith('xmlns', name)) out.push(s.slice(k + 1, end));
      k = end; name = end + 1;
    }
    i = k + 1;
  }
  return out.join('\n');
}
const isText = (s) => !/[\x00-\x08\x0e-\x1a\x1c-\x1f]/.test(s.slice(0, 4096)); // no control characters at its start
export function* leftoverSteps(L, doc, gone) {
  const ctx = doc.context, found = new Map();
  const infoDict = look(L, ctx, ctx.trailerInfo.Info), kept = infoDict instanceof L.PDFDict ? infoDict.entries().map(([, v]) => infoValue(L, ctx, v)) : [];
  const list = needlesOf(gone, kept);
  let left = LIMITS.search, partial = false;
  const say = (place, names) => { const mine = DOCUMENT_TEXT.has(place) ? names.filter((n) => !TOPIC.has(n)) : names; if (!mine.length) return; if (!found.has(place)) found.set(place, new Set()); for (const n of mine) found.get(place).add(n); };
  const tell = (place, scan, s) => { const set = new Set(); scan(s, set); for (const x of set) say(place, x.names); };
  // the bytes of a stream, a piece at a time: { n: objects done, searched: bytes searched } after each
  let n = 0, searched = 0; const at = () => ({ n, searched });
  const pieces = function* (place, scan, s) { const set = new Set(); for (let i = 0; i < s.length; i += PIECE) { scan(s, set, i, i + PIECE); if (i + PIECE < s.length) yield; } for (const x of set) say(place, x.names); };
  const inBytes = function* (place, b) {
    const s = latin1(b), before = searched, steps = pieces(place, list.inBytes, s); let k = 0;
    while (!steps.next().done) { searched = before + ++k * PIECE; yield at(); }
    searched = before + s.length;
    if (!list.inFile) return;
    // short names: in the strings a page draws, and in text; not in the map of a font from codes to characters, whose own
    // words are short (def, end)
    let t = null;
    if (place === 'content') { const d = drawnSteps(s); for (;;) { const x = d.next(); if (x.done) { t = x.value; break; } yield at(); } }
    else if (isText(s) && !(place === 'other' && s.includes('begincmap'))) t = place === 'xmp' || place === 'xfa' || /^\W{0,8}<[?!\w]/.test(s.slice(0, 64)) ? markupWords(s) : s;
    if (t) for (const more = pieces(place, place === 'content' ? list.inPage : list.inFile, t); !more.next().done;) yield at();
  };
  if (list.n) {
    const pageText = new Set(), all = ctx.enumerateIndirectObjects(); // the streams pages draw from
    for (const [, o] of all) if (o instanceof L.PDFDict && typeOf(L, ctx, o, 'Type') === 'Page') { const c = o.get(N(L, 'Contents')), a = look(L, ctx, c); for (const v of a instanceof L.PDFArray ? a.asArray() : [c]) pageText.add(look(L, ctx, v)); }
    const xfa = new Set(), form = look(L, ctx, doc.catalog.get(N(L, 'AcroForm'))), x = form instanceof L.PDFDict ? look(L, ctx, form.get(N(L, 'XFA'))) : null; // (the parts of the XFA data: one of them can be a copy of the XMP packet)
    for (const v of x instanceof L.PDFArray ? x.asArray() : [x]) { const s = look(L, ctx, v); if (s instanceof L.PDFStream) xfa.add(s); }
    const placeOf = (d, o) => {
      if (xfa.has(o)) return 'xfa';
      const type = typeOf(L, ctx, d, 'Type'), sub = typeOf(L, ctx, d, 'Subtype');
      if (pageText.has(o) || isForm(L, ctx, d, o)) return 'content';
      if (d === infoDict) return 'info';
      if (type === 'Metadata') return 'xmp';
      if (holdsFile(L, ctx, d) || type === 'EmbeddedFile') return 'attachments';
      if (type === 'Sig' || d.has(N(L, 'ByteRange'))) return 'signatures';
      if (d.has(N(L, 'FT'))) return 'formFields';
      if (annotKind(L, ctx, d)) return sub === 'Widget' ? 'formFields' : 'comments';
      if (isElem(L, ctx, d, type)) return 'tags';
      if (d.has(N(L, 'Title')) && d.has(N(L, 'Parent'))) return 'bookmarks';
      return 'other';
    };
    for (const [, top] of all) {
      const todo = [[top, 'other']];
      if (top instanceof L.PDFInvalidObject) yield* inBytes('damaged', top.data);
      while (todo.length) {
        const [o, up] = todo.pop();
        if (o instanceof L.PDFString || o instanceof L.PDFHexString) { tell(up, list.inText, infoValue(L, ctx, o)); continue; }
        const d = dictOf(L, o);
        if (d) {
          const own = placeOf(d, o), place = own === 'other' ? up : own;
          for (const [, v] of d.entries()) if (!(v instanceof L.PDFRef)) todo.push([v, place]);
          // (not the picture data and font programs, which hold no text of this kind; pictures are looked into above)
          if (o instanceof L.PDFRawStream && typeOf(L, ctx, d, 'Subtype') !== 'Image' && !d.has(N(L, 'Length1')) && !/^(Type1C|CIDFontType0C|OpenType)$/.test(typeOf(L, ctx, d, 'Subtype'))) {
            if (left <= 0) partial = true;
            else { const r = streamBytes(L, o, left); if (r) { left -= r.bytes.length; if (r.cut) partial = true; yield* inBytes(place, r.bytes); } else yield* inBytes(place, o.contents); }
          }
        } else if (o instanceof L.PDFArray) for (let i = 0; i < o.size(); i++) { const v = o.get(i); if (!(v instanceof L.PDFRef)) todo.push([v, up]); }
      }
      if (++n % 500 === 0) yield at();
    }
  }
  return { left: [...found].map(([place, names]) => ({ place, names: [...names].sort((a, b) => rank(a) - rank(b)) })), partial, over: list.over, short: list.short };
}
export const leftovers = (L, doc, gone) => drain(leftoverSteps(L, doc, gone));

// ---------- one job of the page ----------
// job: { op: 'read', file } -> { read: readMeta's answer }
//      { op: 'copy', file, pick: { info, xmp, parts, authors } } -> { copy: { blob, done, after, left, partial, over, short } }
// or { error: { code, … } }: 'empty', 'big' and 'objects' (over LIMITS, with the limit), 'unreadable' (the browser could not read
// the file), 'encrypted', 'bad' (not read as a PDF), 'nopages', 'memory', 'stopped', 'failed'.
// While it works: tell({ what, done, total }), counted in bytes for 'read', 'open' and 'reopen', in objects for 'look', 'remove',
// 'write' and 'check'. pace(step): the same, and gives the page's thread back when it is time (src/heavy.js pacer).
export async function metaJob(L, job, { random, tell = () => {}, pace = null, signal = null, slice = 0, limits = LIMITS } = {}) {
  const run = { tell, pace: pace || (async (step) => tell(step)), signal, slice };
  // a step that goes `rounds` times through the objects (total): counted in objects, each round its share of them
  const go = async (steps, what, total, rounds, from = 0) => {
    if (!from) run.tell({ what, done: 0, total });
    for (let told = 0, heard = 0; ;) {
      const s = steps.next();
      if (s.done) return s.value;
      const n = s.value.n ?? s.value, searched = s.value.searched; // (the search counts the bytes too: one stream can be long)
      const done = Math.min(Math.floor((from + n) / rounds), total), part = Math.floor((done * 32) / total);
      if (slice || part > told || searched > heard) { told = part; heard = searched || 0; await run.pace(searched ? { what, done, total, searched } : { what, done, total }); }
    }
  };
  const size = (doc) => Math.max(1, doc.context.enumerateIndirectObjects().length);
  let step = 'open';
  try {
    const f = job.file;
    if (!f.size) return { error: { code: 'empty' } };
    if (f.size > limits.bytes) return { error: { code: 'big', limit: limits.bytes } };
    let bytes;
    try { bytes = new Uint8Array(await f.arrayBuffer()); } catch (e) { if (isMemory(e)) throw e; return { error: { code: 'unreadable' } }; }
    let doc = await openPdf(L, bytes, { run, what: job.op === 'copy' ? 'open' : 'read', limits });
    if (!doc.getPageCount()) return { error: { code: 'nopages' } };
    bytes = null;
    step = 'work';
    if (job.op !== 'copy') {
      const total = size(doc), read = await go(readMetaSteps(L, doc), 'look', total, 2);
      run.tell({ what: 'look', done: total, total });
      return { read };
    }
    let total = size(doc);
    const done = await go(stripMetaSteps(L, doc, { ...job.pick, random }), 'remove', total, 2);
    run.tell({ what: 'remove', done: total, total });
    let out = await savePdf(L, doc, { run });
    const blob = new Blob([out], { type: 'application/pdf' });
    doc = await openPdf(L, out, { run, what: 'reopen', limits: { ...limits, objects: 0 } }); // the saved copy, read back
    out = null;
    total = size(doc);
    const after = await go(readMetaSteps(L, doc), 'check', total, 3);
    const { left, partial, over, short } = await go(leftoverSteps(L, doc, done.gone), 'check', total, 3, 2 * total);
    run.tell({ what: 'check', done: total, total });
    delete done.gone; // (values of the file: not needed on the page)
    return { copy: { blob, done, after, left, partial, over, short } };
  } catch (e) {
    if (e instanceof StopError) return { error: { code: 'stopped' } };
    if (e instanceof MetaError) return { error: { code: e.code, ...e.info } };
    if (isMemory(e)) return { error: { code: 'memory' } };
    if (/is encrypted/i.test(String(e && e.message))) return { error: { code: 'encrypted' } };
    return { error: { code: step === 'open' ? 'bad' : 'failed', detail: String((e && e.message) || e).slice(0, 300) } };
  }
}
const isMemory = (e) => /allocation failed|Invalid array length|out of memory|Invalid typed array length|Array buffer allocation|Invalid string length/i.test(String(e && e.message));

// ---------- the example ----------
// A small PDF written here, for trying the page without a file of one's own: document information, an XMP packet, an
// identifier, a comment with an author and a date, a bookmark. Every name in it is made up.
export function examplePdf() {
  const enc = new TextEncoder(), xmp = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:CreatorTool="Example Writer 5.1" xmp:CreateDate="2024-03-05T09:12:00+09:00"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Garden plan, second draft</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>Dana Example</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
  const text = 'BT /F1 18 Tf 40 220 Td (Garden plan) Tj /F1 11 Tf 0 -28 Td (An example page. The names and dates in this file are made up.) Tj ET';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R /Metadata 7 0 R /Outlines 9 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 280] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R /Annots [8 0 R] >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    "<< /Title (Garden plan, second draft) /Author (Dana Example) /Company (Example Gardens) /Creator (Example Writer 5.1) /Producer (Example PDF Maker) /CreationDate (D:20240305091200+09'00') /ModDate (D:20240312170530+09'00') >>",
    `<< /Type /Metadata /Subtype /XML /Length ${enc.encode(xmp).length} >>\nstream\n${xmp}\nendstream`,
    "<< /Type /Annot /Subtype /Text /Rect [360 230 380 250] /Contents (Is the path wide enough?) /T (Sam Example) /M (D:20240311083000+09'00') >>",
    '<< /Type /Outlines /First 10 0 R /Last 10 0 R /Count 1 >>', '<< /Title (Garden plan) /Parent 9 0 R /Dest [3 0 R /Fit] >>',
  ];
  let out = '%PDF-1.7\n', rows = '';
  objs.forEach((o, i) => { rows += `${String(out.length).padStart(10, '0')} 00000 n \n`; out += `${i + 1} 0 obj\n${o}\nendobj\n`; }); // (ASCII only: a character is a byte)
  const id = '<3d5b8c1f20a94e6cb7d1f0a2938475e6>';
  return enc.encode(`${out}xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${rows}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 6 0 R /ID [${id} ${id}] >>\nstartxref\n${out.length}\n%%EOF\n`);
}
