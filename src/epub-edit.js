// Edit EPUB Metadata: the details of one EPUB book (title, authors, language, publisher, date, description, subjects,
// rights, identifier, series) and its cover picture, read for the page and written back. No DOM here: the worker
// (src/epub-edit-worker.js) and the Node tests (tests/epub-edit.mjs) use it.
//
// What is written (rules and sources: research/edit-epub-metadata/SOURCES.md):
//   the package document   only the elements whose value changed are changed, in place; every other character of
//                          it (comments, unknown meta, refines, namespaces, line ends) stays as it was. It is written
//                          back in the encoding it had (UTF-8, or UTF-16 with its byte order mark)
//   the cover picture      the bytes chosen, as they are (not encoded again); a picture of the type the book's cover
//                          already has takes the old picture's name, another type goes in under a new name as a new
//                          manifest item, and the book's cover page is pointed at it
//   the cover page         its reference to the picture and, when it draws the picture in an SVG at the picture's own
//                          size, that size; nothing else of it
//   the NCX                its dtb:uid, when the identifier changes and the NCX had the old one
//   every other file       copied with its compressed bytes as they were (the local header is written again)
//
//   readForEdit(input, { limits, onProgress }) -> { error } or what the page shows (fields, cover, counts)
//   editBook(input, changes, { limits, onProgress, picture, now }) -> { blob, summary, rows, check } or throws EditError
//   checkEdited(output, before, { onProgress }) -> the six checks of a saved file, read back from its bytes
//   pictureInfo(bytes) -> { type, width, height } of a JPEG, PNG, GIF or WebP, or null
import { ReadError, byteSource, openZip, entryChunks, entryBytes, crc32, ZIP_LIMITS } from './sheet-read/zip.js';
import { parseXml, XmlError, NS, attr, kids, kid, textOf, walk, oneSpace } from './epub-xml.js';
import { openBook, resolveHref, exactEntries, LIMITS as BOOK_LIMITS, OBFUSCATION } from './epub-read.js';
import { ZipOut, deflate, dataStart, PACKED, hrefOf, validLanguage, LIMITS as MERGE_LIMITS } from './epub-merge.js';
import { tally } from './heavy.js';
import { xmlText, xmlAttr, xmlCanHold } from './safe-out.js';

// The limits of one book: those of Merge EPUB for one book and for one file unpacked (research/edit-epub-metadata/
// limits.csv). bytes: the file; entries: ZIP entries; part: an XML part read whole (container, package document,
// navigation document, NCX, cover page); picture: a cover picture, old or new; unpacked: every file unpacked while it is
// checked; entry: one file unpacked; outEntries, out: the files and bytes of the saved book.
export const LIMITS = {
  bytes: BOOK_LIMITS.bytes,
  entries: BOOK_LIMITS.entries,
  part: BOOK_LIMITS.part,
  picture: BOOK_LIMITS.cover,
  unpacked: MERGE_LIMITS.unpacked,
  entry: MERGE_LIMITS.entry,
  outEntries: MERGE_LIMITS.outEntries,
  out: MERGE_LIMITS.out,
};

export class EditError extends Error { constructor(code, info = {}) { super(code); this.name = 'EditError'; this.code = code; this.info = info; } }

// What the page says after reading and after saving (each count said on the page: src/tools/edit-epub-metadata.js)
export const newSummary = () => ({
  otherTitles: 0,      // dc:title elements after the one shown (subtitles, other languages), kept as they were
  otherCreators: 0,    // dc:creator elements with a role other than author (illustrator, editor …), kept
  contributors: 0,     // dc:contributor elements, kept
  otherValues: 0,      // second and later dc:language, publisher, date, description, rights, identifier, kept
  refines: 0,          // meta elements that refine another (sort names, roles, title types), kept as they were
  refinesRemoved: 0,   // of those, the ones refining an author, subject or series taken out (taken out with it)
  sortNamesKept: 0,    // authors renamed whose sort name (file-as) was kept as it was
  notXml: 0,           // values typed with characters XML cannot hold (written as U+FFFD)
  unsafe: 0,           // ZIP names with .., an absolute path or a control character (left out)
  dupNames: 0,         // names given twice in the ZIP (the second left out)
  extra: 0,            // files in the ZIP that the manifest does not list (kept as they were)
  mimetypeFixed: 0,    // a mimetype that was missing, not first, compressed or wrong, written first
  signatures: 0,       // META-INF/signatures.xml (kept; it is not made again for the changed files)
  obfuscated: 0,       // obscured fonts (the identifier is locked: their key comes from it)
  coverReplaced: 0,    // the cover picture's file given the new bytes, under its name
  coverAdded: 0,       // the new picture added as a new file and manifest item
  coverImageMoved: 0,  // cover-image properties taken off other items
  coverMetaSet: 0,     // <meta name="cover"> set or added
  coverPages: 0,       // cover pages changed
  coverRefs: 0,        // references to the picture rewritten in them
  coverUsers: 0,       // other pages and style sheets that name the file of a cover replaced in place: they show it too
  coverNoPage: 0,      // a picture of another type put in when no cover page was found (no page pointed at it)
  svgSized: 0,         // SVG cover pages given the new picture's size
  svgNotSized: 0,      // SVG cover pages that draw the picture at a set size this page did not change
  coverPageUnread: 0,  // cover pages that could not be read as XML (not changed)
  ncxUid: 0,           // the NCX's dtb:uid changed with the identifier
  ncxUidOther: 0,      // an NCX whose dtb:uid was not the old identifier (not changed)
  modifiedSet: 0,      // dcterms:modified set to the time of saving (EPUB 3)
  seriesNotAdded: 0,   // a series asked for in an EPUB 2 book that had none (EPUB 2 has no series element)
  notTested: [],       // features carried as they are, not tried in reading apps (fixed layout, media overlays …)
});

const OPF_NS = NS.opf, DC = NS.dc, SVG_NS = 'http://www.w3.org/2000/svg', XLINK = 'http://www.w3.org/1999/xlink';
const NCX_TYPE = 'application/x-dtbncx+xml';
const badChar = /[\u0000-\u001f\u007f\\]/;
const unsafeName = (n) => badChar.test(n) || n.startsWith('/') || n.split('/').includes('..');
const dirOf = (p) => (p.lastIndexOf('/') < 0 ? '' : p.slice(0, p.lastIndexOf('/') + 1));
// a path relative to the folder of `from` (both paths in the ZIP), written as a URL path
export function relHref(from, to) {
  const a = dirOf(from).split('/').filter(Boolean), b = to.split('/');
  let k = 0;
  while (k < a.length && k < b.length - 1 && a[k] === b[k]) k++;
  return hrefOf([...a.slice(k).map(() => '..'), ...b.slice(k)].join('/'));
}
// a date as W3CDTF writes it (EPUB 3.3 5.5.3.2.4 recommends it for dc:date; a date typed here is asked for in it): YYYY, YYYY-MM, YYYY-MM-DD, with a time hh:mm[:ss[.s]] and
// its zone; month, day, hour and minute in their ranges (a day the month has)
const DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):?(\d{2})))?)?)?$/;
export const validDate = (s) => {
  const m = DATE.exec(String(s || '').trim());
  if (!m) return false;
  const [, y, mo, d, h, mi, se, zh, zm] = m.map((x) => (x === undefined ? null : Number(x)));
  if (mo !== null && (mo < 1 || mo > 12)) return false;
  if (d !== null && (d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate())) return false;
  if (h !== null && (h > 23 || mi > 59 || (se !== null && se > 59))) return false;
  return !(zh !== null && (zh > 23 || zm > 59));
};
// group-position (EPUB 3.3 D.3.7: an unsigned integer or decimal-separated numbers); a calibre series index is a number
const POSITION = /^\d+(\.\d+)*$/;
export const validPosition = (s) => POSITION.test(String(s || '').trim());
export const PICTURE_TYPES = ['image/jpeg', 'image/png'];
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };

// ---------- pictures ----------
const be16 = (b, o) => (b[o] << 8) | b[o + 1], be32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const le16 = (b, o) => b[o] | (b[o + 1] << 8), le24 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));
// the type and size in pixels a picture's header gives (PNG IHDR; JPEG: the first SOFn frame header; GIF logical screen;
// WebP VP8, VP8L or VP8X); null when the bytes are none of these or the header is cut off
export function pictureInfo(b) {
  if (!b || b.length < 12) return null;
  const ok = (type, width, height) => (width > 0 && height > 0 ? { type, width, height } : null);
  if (b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' && b.length >= 24 && ascii(b, 12, 4) === 'IHDR') return ok('image/png', be32(b, 16), be32(b, 20));
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let p = 2; p + 4 <= b.length;) {
      if (b[p] !== 0xff) return null;
      const m = b[p + 1];
      if (m === 0xff) { p++; continue; }
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
      if (m === 0xd9 || m === 0xda) return null;
      const len = be16(b, p + 2);
      if (len < 2) return null;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return p + 9 <= b.length ? ok('image/jpeg', be16(b, p + 7), be16(b, p + 5)) : null;
      p += 2 + len;
    }
    return null;
  }
  if (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a') return ok('image/gif', le16(b, 6), le16(b, 8));
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP' && b.length >= 30) {
    const c = ascii(b, 12, 4);
    if (c === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return ok('image/webp', le16(b, 26) & 0x3fff, le16(b, 28) & 0x3fff);
    if (c === 'VP8L' && b[20] === 0x2f) { const v = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24); return ok('image/webp', (v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1); }
    if (c === 'VP8X') return ok('image/webp', le24(b, 24) + 1, le24(b, 27) + 1);
  }
  return null;
}

// ---------- text of a part: the encoding it came in, and back ----------
// UTF-8 (with or without its byte order mark) or UTF-16 with its byte order mark (EPUB 3.3: XML parts are UTF-8 or
// UTF-16); null for any other encoding a part declares (not written back: the page says so)
function encodingOf(b) {
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return 'utf16le';
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return 'utf16be';
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return 'utf8bom';
  const head = new TextDecoder('latin1').decode(b.subarray(0, 200));
  const m = /^<\?xml[^>]*?encoding\s*=\s*["']([A-Za-z0-9._-]{1,40})["']/.exec(head);
  return !m || /^utf-?8$/i.test(m[1]) ? 'utf8' : null;
}
function encode(text, kind) {
  if (kind === 'utf8') return new TextEncoder().encode(text);
  if (kind === 'utf8bom') { const t = new TextEncoder().encode(text), o = new Uint8Array(t.length + 3); o.set([0xef, 0xbb, 0xbf]); o.set(t, 3); return o; }
  const o = new Uint8Array(2 + text.length * 2), le = kind === 'utf16le';
  o[0] = le ? 0xff : 0xfe; o[1] = le ? 0xfe : 0xff;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); o[2 + 2 * i + (le ? 0 : 1)] = c & 0xff; o[2 + 2 * i + (le ? 1 : 0)] = c >> 8; }
  return o;
}

// ---------- changes to the text of a part, each in place ----------
// edits: { from, to, text } on the text as read; applied from the end, so each keeps its offsets. Two that overlap are a
// fault of this page (thrown). At one offset, an insertion goes after a change that ends there, and insertions keep
// the order they were made in.
export function applyEdits(s, edits) {
  const sorted = edits.map((e, i) => ({ ...e, i })).sort((a, b) => b.from - a.from || b.to - a.to || b.i - a.i);
  const out = [];
  let pos = s.length;
  for (const e of sorted) {
    if (e.to > pos || e.from > e.to) throw new Error(`overlapping edits at ${e.from}`);
    out.push(s.slice(e.to, pos), e.text);
    pos = e.from;
  }
  out.push(s.slice(0, pos));
  return out.reverse().join('');
}
// the attributes of a start tag as written: [{ name, from, to }] (from..to: name="value", offsets in the tag)
function attrSpans(tag) {
  const out = [], isSp = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
  let p = 1;
  while (p < tag.length && !isSp(tag[p]) && tag[p] !== '>' && tag[p] !== '/') p++;
  for (;;) {
    while (p < tag.length && isSp(tag[p])) p++;
    if (p >= tag.length || tag[p] === '>' || tag[p] === '/') return out;
    const from = p;
    while (p < tag.length && tag[p] !== '=' && !isSp(tag[p])) p++;
    const name = tag.slice(from, p);
    while (p < tag.length && isSp(tag[p])) p++;
    if (tag[p] !== '=') return out;
    p++;
    while (p < tag.length && isSp(tag[p])) p++;
    const q = tag[p];
    if (q !== '"' && q !== "'") return out;
    const close = tag.indexOf(q, p + 1);
    if (close < 0) return out;
    p = close + 1;
    out.push({ name, from, to: p });
  }
}

// an empty element's tag as a start tag: /> and the white space before it become > (tag.replace(/\s*\/>$/, '>'), which
// looked from each place of a run of spaces inside the tag to its end; trimEnd takes off the characters of \s)
export const openTag = (tag) => (tag.endsWith('/>') ? tag.slice(0, -2).trimEnd() + '>' : tag);
// One part's text with its edits: element values, attributes, elements taken out or put in after another
export function editor(s) {
  const edits = [];
  const startTag = (el) => s.slice(el.at[0], el.at[1]);
  const empty = (el) => el.at[1] === el.at[3];
  // the white space right before an element (back to the end of what comes before it)
  const wsStart = (el) => { let k = el.at[0]; while (k > 0 && /\s/.test(s[k - 1])) k--; return k; };
  // (the line end the text has: CR LF when it has one, else LF)
  const NL = s.includes('\r\n') ? '\r\n' : '\n';
  const indent = (el) => { const w = s.slice(wsStart(el), el.at[0]), n = w.lastIndexOf('\n'); return n < 0 ? w : w.slice(n > 0 && w[n - 1] === '\r' ? n - 1 : n); };
  const E = {
    edits, s,
    // the element as written, with its value replaced (value: null keeps it)
    withValue(el, value) {
      const whole = s.slice(el.at[0], el.at[3]);
      if (value === null) return whole;
      if (empty(el)) return openTag(startTag(el)) + xmlText(value) + `</${el.name}>`;
      return whole.slice(0, el.at[1] - el.at[0]) + xmlText(value) + whole.slice(el.at[2] - el.at[0]);
    },
    setValue(el, value) {
      if (empty(el)) edits.push({ from: el.at[0], to: el.at[3], text: E.withValue(el, value) });
      else edits.push({ from: el.at[1], to: el.at[2], text: xmlText(value) });
    },
    // an attribute's value set (added at the end of the start tag when it is not there), or taken out (value null)
    setAttr(el, name, value) {
      const tag = startTag(el), a = attrSpans(tag).find((x) => x.name === name);
      if (a) {
        if (value === null) { let f = a.from; while (f > 0 && /\s/.test(tag[f - 1])) f--; edits.push({ from: el.at[0] + f, to: el.at[0] + a.to, text: '' }); }
        else edits.push({ from: el.at[0] + a.from, to: el.at[0] + a.to, text: `${name}="${xmlAttr(value)}"` });
      } else if (value !== null) {
        const end = el.at[1] - (tag.endsWith('/>') ? 2 : 1);
        edits.push({ from: end, to: end, text: ` ${name}="${xmlAttr(value)}"` });
      }
    },
    remove(el) { edits.push({ from: wsStart(el), to: el.at[3], text: '' }); },
    replace(el, text) { edits.push({ from: el.at[0], to: el.at[3], text }); },
    // texts put in after an element, each on its own line with that element's indent
    after(el, texts) { if (texts.length) edits.push({ from: el.at[3], to: el.at[3], text: texts.map((t) => indent(el) + t).join('') }); },
    // put in as the last children of an element (after its last child element, or before its end tag)
    into(parent, texts) {
      const last = parent.kids.filter((x) => typeof x !== 'string').at(-1);
      if (last) return E.after(last, texts);
      const at = parent.at[2] >= 0 ? parent.at[2] : parent.at[1];
      edits.push({ from: at, to: at, text: texts.map((t) => NL + t).join('') });
    },
    text: () => applyEdits(s, edits),
  };
  return E;
}

// ---------- reading the book ----------
const numberOr = (v) => { const s = String(v == null ? '' : v).trim(); return /^\d+(\.\d+)?$/.test(s) ? Number(s) : null; };

// the meta elements that refine an element: el -> [meta …] (grouped by id once; a scan of every meta for each element
// took time with the square of the package: 10,000 creators with their refines, 12.7 s)
export function refinesIndex(metaEls) {
  const byId = new Map();
  for (const m of metaEls) { const r = attr(m, 'refines'); if (r && r[0] === '#') { const k = r.slice(1); if (!byId.has(k)) byId.set(k, []); byId.get(k).push(m); } }
  return (el) => { const id = attr(el, 'id'); return (id && byId.get(id)) || []; };
}

// The book's parts as the page reads them for editing: the reader of Merge EPUB (src/epub-read.js openBook: DRM,
// container, package, manifest, cover) and here the package document again with the offsets of its elements, the cover
// pages and the NCX
async function structure(src, L) {
  const book = await openBook(src, { ...BOOK_LIMITS, bytes: L.bytes, entries: L.entries, part: L.part });
  if (book.error) return book;
  try {
    return await structureOf(src, L, book);
  } catch (e) {
    if (e instanceof ReadError) return { error: { code: e.code === 'encrypted' ? 'zip-encrypted' : e.code === 'too-big' ? 'part-big' : 'damaged', detail: e.why, limit: e.code === 'too-big' ? L.part : undefined } };
    if (e instanceof XmlError) return { error: { code: e.code === 'too-big' ? 'xml-big' : 'damaged', detail: e.why } };
    if (e && e.name === 'NotReadableError') return { error: { code: 'unreadable' } };
    throw e;
  }
}
async function structureOf(src, L, book) {
  const zip = await openZip(src, ZIP_LIMITS.entries === L.entries ? ZIP_LIMITS : { ...ZIP_LIMITS, entries: L.entries });
  const { exact, twice } = await exactEntries(src, zip);
  const get = (name) => exact.get(String(name)) || zip.entries.get(String(name).toLowerCase()) || null;
  const opfEntry = get(book.opf);
  const opfBytes = await entryBytes(src, opfEntry, L.part);
  const kind = encodingOf(opfBytes);
  if (!kind) return { error: { code: 'opf-encoding' } };
  const pkg = parseXml(opfBytes, undefined, { pos: true });
  const s = pkg.source;
  const meta = kid(pkg, 'metadata');
  if (!meta) return { error: { code: 'no-opf' } };
  const metaEls = [], dcEls = [];
  walk(meta, (x) => { if (x === meta || x.local === 'dc-metadata' || x.local === 'x-metadata') return true; if (x.local === 'meta') metaEls.push(x); else if (x.ns === DC) dcEls.push(x); return false; });
  const refinesOf = refinesIndex(metaEls);
  const refineValue = (el, p) => { const r = refinesOf(el).find((m) => attr(m, 'property') === p); return r ? oneSpace(textOf(r)) : null; };
  const dcs = (local) => dcEls.filter((x) => x.local === local);
  const titles = dcs('title');
  const titleEl = titles.find((t) => refineValue(t, 'title-type') === 'main') || titles[0] || null;
  const creators = dcs('creator');
  const isAuthor = (c) => { const r = refineValue(c, 'role'), r2 = attr(c, 'role', OPF_NS); return !((r !== null && r !== 'aut') || (r2 && r2 !== 'aut')); };
  const authorEls = creators.filter(isAuthor);
  const uid = attr(pkg, 'unique-identifier');
  const ids = dcs('identifier');
  const idEl = ids.find((x) => uid && attr(x, 'id') === uid) || ids[0] || null;
  const metaBy = (f) => metaEls.find((m) => f(m) && !attr(m, 'refines')) || null;
  const colls = metaEls.filter((m) => attr(m, 'property') === 'belongs-to-collection' && !attr(m, 'refines'));
  const collEl = colls.find((m) => refineValue(m, 'collection-type') === 'series') || colls.find((m) => refineValue(m, 'collection-type') === null) || null;
  const posEl = collEl ? refinesOf(collEl).find((m) => attr(m, 'property') === 'group-position') || null : null;
  const els = {
    title: titleEl, authors: authorEls, language: dcs('language')[0] || null, publisher: dcs('publisher')[0] || null, date: dcs('date')[0] || null,
    description: dcs('description')[0] || null, subjects: dcs('subject'), rights: dcs('rights')[0] || null, identifier: idEl,
    coll: collEl, pos: posEl, calName: metaBy((m) => attr(m, 'name') === 'calibre:series'), calIndex: metaBy((m) => attr(m, 'name') === 'calibre:series_index'),
    modified: metaBy((m) => attr(m, 'property') === 'dcterms:modified'), coverMeta: metaEls.find((m) => attr(m, 'name') === 'cover') || null,
  };
  const counts = newSummary();
  counts.otherTitles = Math.max(0, titles.length - 1);
  counts.otherCreators = creators.length - authorEls.length;
  counts.contributors = dcs('contributor').length;
  for (const k of ['language', 'publisher', 'date', 'description', 'rights']) counts.otherValues += Math.max(0, dcs(k).length - 1);
  counts.otherValues += Math.max(0, ids.length - 1);
  counts.refines = metaEls.filter((m) => attr(m, 'refines')).length;
  counts.dupNames = twice;
  counts.extra = book.counts.extra;
  counts.signatures = book.counts.signatures;
  counts.obfuscated = book.counts.obfuscated;
  counts.notTested = book.notTested.slice();
  for (const n of exact.keys()) if (unsafeName(n)) counts.unsafe++;
  // the identifier is locked when fonts are obscured: their key is made from it (EPUB 3.3 4.4.3); which method
  let idLock = null;
  if (book.counts.obfuscated) {
    idLock = 'adobe';
    const enc = get('META-INF/encryption.xml');
    if (enc) walk(parseXml(await entryBytes(src, enc, L.part)), (x) => { if (x.local === 'EncryptionMethod' && attr(x, 'Algorithm') === OBFUSCATION[0]) idLock = 'idpf'; return true; });
  }
  // the manifest's item elements by id, and the cover picture's
  const manifest = kid(pkg, 'manifest');
  const itemEls = kids(manifest, 'item');
  const itemById = new Map();
  for (const it of itemEls) { const id = attr(it, 'id'); if (id !== null && !itemById.has(id)) itemById.set(id, it); }
  const cover = book.cover ? { item: book.cover, el: itemById.get(book.cover.oldId) || null, path: book.cover.path, type: book.cover.mediaType, entry: book.cover.entry } : null;
  // the cover pages: the pages a guide, the navigation document's landmarks, a manifest item named cover or the first
  // chapter point at, which show the cover picture (img src, SVG image href); each read with its elements' offsets
  const pages = [], unread = [];
  if (cover) {
    const cand = [];
    const add = (base, href) => { const r = resolveHref(base, href || ''); if (r.path && !cand.includes(r.path)) cand.push(r.path); };
    for (const ref of kids(kid(pkg, 'guide'), 'reference')) if ((attr(ref, 'type') || '').split(/\s+/).includes('cover')) add(book.opf, attr(ref, 'href'));
    const navItem = book.items.find((x) => x.properties.includes('nav') && x.entry);
    if (navItem) {
      try {
        walk(parseXml(await entryBytes(src, navItem.entry, L.part)), (x) => {
          if (x.local === 'a' && (attr(x, 'type', NS.epub) || '').split(/\s+/).includes('cover')) add(navItem.path, attr(x, 'href'));
          return true;
        });
      } catch (e) { if (!(e instanceof XmlError)) throw e; }
    }
    for (const it of book.items) if (it.path && /cover/i.test(`${it.oldId} ${it.href}`) && /xhtml|svg|html/.test(it.mediaType)) if (!cand.includes(it.path)) cand.push(it.path);
    // (the first chapter only when it holds no text of its own: a page that is the picture alone)
    const first = book.spine[0] && !cand.includes(book.spine[0].item.path) ? book.spine[0].item.path : null;
    if (first) cand.push(first);
    for (const path of cand.slice(0, 8)) {
      const e = exact.get(path);
      if (!e || path === cover.path) continue;
      let bytes, k, root;
      try { bytes = await entryBytes(src, e, L.part); k = encodingOf(bytes); root = k ? parseXml(bytes, undefined, { pos: true }) : null; } catch (err) { if (!(err instanceof XmlError || err instanceof ReadError)) throw err; root = null; }
      // (a page that cannot be read as XML: said when it names the picture)
      if (!root) { if (bytes && new TextDecoder().decode(bytes).includes(cover.path.slice(cover.path.lastIndexOf('/') + 1))) unread.push(path); continue; }
      if (path === first) { let body = null; walk(root, (x) => { if (!body && x.local === 'body') body = x; return !body; }); if (body && oneSpace(textOf(body)) !== '') continue; }
      const refs = [];
      const todo = [[root, null]];
      while (todo.length) {
        const [x, parent] = todo.pop();
        let name = null;
        if (x.local === 'img') name = 'src';
        else if (x.local === 'image') name = x.attrs.find((a) => a.local === 'href' && (a.ns === XLINK || a.ns === ''))?.name || null;
        if (name) { const a = x.attrs.find((y) => y.name === name); const r = resolveHref(path, a.value); if (r.path === cover.path) refs.push({ el: x, attr: name, svg: x.local === 'image' ? parent : null }); }
        for (const c of x.kids) if (typeof c !== 'string') todo.push([c, x]);
      }
      if (refs.length) pages.push({ path, entry: e, root, s: root.source, kind: k, refs, type: (book.items.find((it) => it.path === path) || {}).mediaType || '' });
    }
  }
  return { book, zip, exact, twice, get, opf: { name: book.opf, entry: opfEntry, root: pkg, s, kind, meta, metaEls, dcEls, manifest, itemEls, itemById }, els, counts, idLock, cover, pages, unread, refinesOf };
}

// the values the page shows (and compares with what it is given back)
function fieldsOf(st) {
  const e = st.els, v = (el) => (el ? oneSpace(textOf(el)) : '');
  const sortName = (el) => !!(attr(el, 'file-as', OPF_NS) || st.refinesOf(el).some((m) => attr(m, 'property') === 'file-as'));
  return {
    title: v(e.title), authors: e.authors.map((el, key) => ({ key, name: v(el), sortName: sortName(el) })), language: v(e.language), publisher: v(e.publisher),
    date: v(e.date), description: e.description ? textOf(e.description).replace(/\r\n?/g, '\n').trim() : '', subjects: e.subjects.map(v).filter(Boolean), rights: v(e.rights),
    identifier: v(e.identifier),
    series: { name: e.coll ? v(e.coll) : e.calName ? oneSpace(attr(e.calName, 'content') || '') : '', number: e.coll ? v(e.pos) : e.calIndex ? oneSpace(attr(e.calIndex, 'content') || '') : '', kind: e.coll && e.calName ? 'both' : e.coll ? 'epub3' : e.calName ? 'calibre' : null },
  };
}

// For the page: the book's details, its cover picture and what is kept as it is; every file of the book read through
// once (its CRC-32 checked, unpacked bytes counted), so a damaged file is said before anything is changed.
export async function readForEdit(input, { limits = LIMITS, onProgress = null } = {}) {
  const L = { ...LIMITS, ...limits };
  let src;
  try { src = byteSource(input); } catch { return { error: { code: 'unreadable' } }; }
  if (src.size > L.bytes) return { error: { code: 'too-big', limit: L.bytes } };
  const st = await structure(src, L);
  if (st.error) return st;
  const look = coverLook(st);
  try { await readEvery(src, st, L, onProgress, 'scan', look); } catch (e) {
    if (e instanceof EditError) return { error: { code: e.info.code || e.code, limit: e.info.limit } };
    if (e instanceof ReadError) return { error: { code: e.code === 'encrypted' ? 'zip-encrypted' : e.code === 'too-big' ? 'entry' : 'damaged', detail: e.why, limit: e.code === 'too-big' ? L.entry : undefined } };
    if (e && e.name === 'NotReadableError') return { error: { code: 'unreadable' } };
    throw e;
  }
  if (look) st.counts.coverUsers = look.hits;
  let picture = null, pictureSize = null;
  if (st.cover && st.cover.entry) {
    pictureSize = st.cover.entry.usize;
    if (pictureSize <= L.picture) { try { const bytes = await entryBytes(src, st.cover.entry, L.picture); picture = { type: st.cover.type, bytes, info: pictureInfo(bytes) }; } catch (e) { if (!(e instanceof ReadError)) throw e; } }
  }
  const b = st.book;
  return {
    version: b.version, epub2: b.epub2, opf: b.opf, chapters: b.spine.length, files: [...st.exact.keys()].filter((n) => !n.endsWith('/')).length, size: src.size,
    fields: fieldsOf(st), idLock: st.idLock, counts: st.counts,
    cover: st.cover ? { path: st.cover.path, type: st.cover.type, size: pictureSize, pages: st.pages.map((p) => ({ path: p.path, svg: p.refs.some((r) => r.svg) })) } : null,
    picture, canAddSeries: !b.epub2,
  };
}
// every file of the book unpacked once, its CRC-32 checked by the shared reader; progress by files, and by bytes
// inside a large one
// look (or null): { names: Set, test(text), hits, only } — the files of `names` (up to a part's size) are also read as
// text and counted in hits when test(text) holds; with only, no other file is read
const STEP = 4 * 1048576;
async function readEvery(src, st, L, onProgress, what = 'scan', look = null) {
  const t = tally({ unpacked: { limit: L.unpacked } }, { error: (code, info) => new EditError('limit', { ...info, code }) });
  const names = [...st.exact.keys()].filter((n) => !n.endsWith('/') && !unsafeName(n) && (!look || !look.only || look.names.has(n)));
  for (let k = 0; k < names.length; k++) {
    const e = st.exact.get(names[k]);
    if (onProgress) onProgress({ what, file: k + 1, files: names.length, name: names[k] });
    if (e.usize > L.entry) throw new EditError('limit', { code: 'entry', limit: L.entry });
    const keep = look && look.names.has(names[k]) && e.usize <= L.part ? [] : null;
    let got = 0, told = 0;
    for await (const c of entryChunks(src, e, L.entry)) {
      t.add('unpacked', c.length);
      got += c.length;
      if (keep) keep.push(c);
      if (onProgress && e.usize > STEP && got - told >= STEP && got < e.usize) { told = got; onProgress({ what, file: k + 1, files: names.length, name: names[k], got, size: e.usize }); }
    }
    if (keep && look.test(await new Blob(keep).text(), names[k])) look.hits++;
  }
  return names.length;
}
// the pages and style sheets (not the cover pages) that link to the cover picture's file: each src, href, xlink:href
// and url() they hold, resolved from the folder of that page or style sheet (percent-encoding and ../ as a link has
// them), counted when it is the cover picture's entry; a file of the same name in another folder is not counted
const AMP = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function linksTo(text, from, target) {
  for (const { value } of linksIn(text)) {
    const v = value.replace(/&(amp|lt|gt|quot|apos);/g, (_, k) => AMP[k]);
    if (v && resolveHref(from, v).path === target) return true;
  }
  return false;
}
// Whether the text of a start tag declares the prefix p: white space, xmlns:p, white space, =. What
// new RegExp(`\\sxmlns:${p}\\s*=`).test(tag) gave for a prefix of letters, with p read as plain text: the prefix comes
// from the book, where a name may hold ( + [ . and other characters a pattern reads as its own (a [ made the pattern
// fail to compile, (a+)+ made it slow, a.b matched xmlns:aXb)
export function declaresPrefix(tag, p) {
  const needle = 'xmlns:' + p, n = tag.length;
  for (let k = tag.indexOf(needle, 1); k >= 0; k = tag.indexOf(needle, k + 1)) {
    if (!/\s/.test(tag[k - 1])) continue;
    let j = k + needle.length;
    while (j < n && /\s/.test(tag[j])) j++;
    if (tag[j] === '=') return true;
  }
  return false;
}
// What the pattern /\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')|\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"')]*))\s*\)/gi
// finds ({ index, end, value }: value the group that took part, '' for url() with nothing in it), read once from the
// start: the pattern looked from each url( of a long run of url(url(… or of white space to the end of the run (time in
// its square). From src= / href= (not after a letter, digit or _; white space around =): a quoted value. From url(
// (white space): a quoted value, or characters other than white space, quotes and ), then white space and ). The ends
// that do not depend on where the search began (the next quote, ) or white space) are found once for each place.
const NAME_AT = /\b(?:src|href|url\()/gi;
export function linksIn(s) {
  const out = [], n = s.length, ws = (k) => k < n && /\s/.test(s[k]);
  const skipWs = (k) => { while (ws(k)) k++; return k; };
  let stop = -1;                                          // the first white space, quote or ) at or after a place
  const stopAt = (k) => { if (stop < k) { stop = k; while (stop < n && !/[\s"')]/.test(s[stop])) stop++; } return stop; };
  const tails = new Map();                                // white space and ) after a run: the end, or -1
  const closeAt = (k) => { if (!tails.has(k)) { const j = skipWs(k); tails.set(k, s[j] === ')' ? j + 1 : -1); } return tails.get(k); };
  NAME_AT.lastIndex = 0;
  for (let m; (m = NAME_AT.exec(s));) {
    const p = m.index, url = m[0].endsWith('(');
    let a = skipWs(p + m[0].length), hit = null;
    if (!url) {
      if (s[a] === '=') {
        a = skipWs(a + 1);
        const q = s[a];
        if (q === '"' || q === "'") { const e = s.indexOf(q, a + 1); if (e >= 0) hit = { index: p, end: e + 1, value: s.slice(a + 1, e) }; }
      }
    } else {
      const q = s[a];
      if (q === '"' || q === "'") {
        const e = s.indexOf(q, a + 1);
        if (e >= 0) { const c = closeAt(e + 1); if (c >= 0) hit = { index: p, end: c, value: s.slice(a + 1, e) }; }
      } else {
        const r = stopAt(a), c = closeAt(r);
        if (c >= 0) hit = { index: p, end: c, value: s.slice(a, r) };
      }
    }
    if (hit) { out.push(hit); NAME_AT.lastIndex = hit.end; } else NAME_AT.lastIndex = p + 1;
  }
  return out;
}
function coverLook(st, only = false) {
  if (!st.cover || !st.cover.path) return null;
  const skip = new Set([st.opf.name, st.cover.path, ...st.pages.map((p) => p.path)]);
  const names = new Set(st.book.items.filter((x) => x.path && x.entry && !skip.has(x.path) && /html|svg|css/.test(x.mediaType)).map((x) => x.path));
  return { names, test: (text, from) => linksTo(text, from, st.cover.path), hits: 0, only };
}

// ---------- saving ----------
// changes: { title, authors: [{ key, name }] (key: the index of an author the page was given, or null for a new one),
//   language, publisher, date, description, subjects: [], rights, identifier, seriesName, seriesNumber }
// picture: the new cover picture's bytes (Uint8Array or Blob) or null; now: the time written as dcterms:modified
export async function editBook(input, changes, { limits = LIMITS, onProgress = null, picture = null, now = new Date() } = {}) {
  const L = { ...LIMITS, ...limits };
  const tell = (p) => { if (onProgress) onProgress(p); };
  let src;
  try { src = byteSource(input); } catch { throw new EditError('book', { error: { code: 'unreadable' } }); }
  if (src.size > L.bytes) throw new EditError('book', { error: { code: 'too-big', limit: L.bytes } });
  const st = await structure(src, L);
  if (st.error) throw new EditError('book', { error: st.error });
  const f0 = fieldsOf(st), e = st.els, sum = { ...st.counts, notTested: st.counts.notTested.slice() };
  const epub2 = st.book.epub2, opf = st.opf;
  const O = editor(opf.s);
  const rows = []; // what changed, for the table under the result: { field, before, after }
  const val = (x) => { const s = oneSpace(x == null ? '' : x); if (!xmlCanHold(s)) sum.notXml++; return s; };
  const C = {
    title: val(changes.title), language: val(changes.language), publisher: val(changes.publisher), date: val(changes.date), rights: val(changes.rights), identifier: val(changes.identifier),
    description: String(changes.description == null ? '' : changes.description).replace(/\r\n?/g, '\n').trim(), seriesName: val(changes.seriesName), seriesNumber: val(changes.seriesNumber),
    subjects: (changes.subjects || []).map(val).filter(Boolean), authors: [],
  };
  if (!xmlCanHold(C.description)) sum.notXml++;
  const usedKeys = new Set();
  for (const a of changes.authors || []) { const name = val(a.name); if (!name) continue; const key = Number.isInteger(a.key) && a.key >= 0 && a.key < e.authors.length && !usedKeys.has(a.key) ? a.key : null; if (key !== null) usedKeys.add(key); C.authors.push({ key, name }); }
  // what must hold before anything is written (the page says each before Save; here again)
  if (!C.title) throw new EditError('required', { field: 'title' });
  if (!C.language) throw new EditError('required', { field: 'language' });
  if (!C.identifier) throw new EditError('required', { field: 'identifier' });
  if (C.language !== f0.language && !validLanguage(C.language)) throw new EditError('language', { value: C.language });
  if (C.date && C.date !== f0.date && !validDate(C.date)) throw new EditError('date', { value: C.date });
  if (C.seriesNumber && C.seriesNumber !== f0.series.number && !validPosition(C.seriesNumber)) throw new EditError('position', { value: C.seriesNumber });
  if (C.identifier !== f0.identifier && st.idLock) throw new EditError('locked', { method: st.idLock });
  // the picture
  let pic = null;
  if (picture) {
    const size = picture.size ?? picture.length;
    if (size > L.picture) throw new EditError('picture-big', { limit: L.picture, size });
    const bytes = picture instanceof Uint8Array ? picture : new Uint8Array(await picture.arrayBuffer());
    const info = pictureInfo(bytes);
    if (!info) throw new EditError('picture', {});
    if (!PICTURE_TYPES.includes(info.type) && !(st.cover && st.cover.type === info.type)) throw new EditError('picture-type', { type: info.type });
    pic = { bytes, info, crc: crc32(0, bytes) };
  }

  // the elements: where a new one goes, and how it is written
  const lastDc = opf.dcEls.at(-1) || null, lastMeta = opf.metaEls.at(-1) || null;
  const anyDc = opf.dcEls[0];
  let dcPrefix = anyDc && anyDc.name.includes(':') ? anyDc.name.split(':')[0] : null;
  if (dcPrefix && declaresPrefix(opf.s.slice(anyDc.at[0], anyDc.at[1]), dcPrefix)) dcPrefix = null; // (declared on that element alone)
  const dcNew = (local, value) => (dcPrefix ? `<${dcPrefix}:${local}>${xmlText(value)}</${dcPrefix}:${local}>` : `<dc:${local} xmlns:dc="${DC}">${xmlText(value)}</dc:${local}>`);
  const mp = opf.meta.name.includes(':') ? opf.meta.name.split(':')[0] + ':' : '';
  const metaNew = (attrs, value) => `<${mp}meta${Object.entries(attrs).map(([k, v]) => ` ${k}="${xmlAttr(v)}"`).join('')}${value === null ? '/>' : `>${xmlText(value)}</${mp}meta>`}`;
  const allIds = new Set();
  walk(opf.root, (x) => { const id = attr(x, 'id'); if (id !== null) allIds.add(id); return true; });
  const newId = (base) => { let id = base, k = 2; while (allIds.has(id)) id = `${base}-${k++}`; allIds.add(id); return id; };
  const dcAnchor = (...els) => els.find(Boolean) || lastDc;
  const putDc = (anchor, text) => (anchor ? O.after(anchor, [text]) : O.into(opf.meta, [text]));
  const putMeta = (texts) => (lastMeta ? O.after(lastMeta, texts) : lastDc ? O.after(lastDc, texts) : O.into(opf.meta, texts));
  const removed = new Set();
  const removeWith = (el) => { O.remove(el); removed.add(el); for (const m of st.refinesOf(el)) if (!removed.has(m)) { O.remove(m); removed.add(m); sum.refinesRemoved++; } };

  // one value: changed in place, put in (after the elements it belongs with), or taken out
  const single = (field, el, local, anchor) => {
    const before = f0[field], after = C[field];
    if (before === after) return;
    if (!el) { if (after) putDc(anchor, dcNew(local, after)); }
    else if (!after) removeWith(el);
    else O.setValue(el, after);
    rows.push({ field, before, after });
  };
  // a list of elements: the values given go into the places the old elements held, in order; more are put in after the
  // last, fewer take the last places out. rows: [{ key (old element) or null, text, changed }]
  const slots = (els, list, local, anchor) => {
    const k = els.length, n = list.length;
    const text = (r) => (r.key !== null ? O.withValue(els[r.key], r.changed ? r.text : null) : dcNew(local, r.text));
    for (let i = 0; i < Math.min(k, n); i++) { const r = list[i]; if (r.key === i && !r.changed) continue; O.replace(els[i], text(r)); }
    if (n > k) { const ref = k ? els[k - 1] : anchor; const texts = list.slice(k).map(text); if (ref) O.after(ref, texts); else O.into(opf.meta, texts); }
    for (let i = n; i < k; i++) O.remove(els[i]);
    const kept = new Set(list.map((r) => r.key).filter((x) => x !== null));
    for (let j = 0; j < k; j++) if (!kept.has(j)) for (const m of st.refinesOf(els[j])) if (!removed.has(m)) { O.remove(m); removed.add(m); sum.refinesRemoved++; }
  };

  single('title', e.title, 'title', lastDc);
  // authors
  const authorRows = C.authors.map((a) => ({ key: a.key, text: a.name, changed: a.key !== null && a.name !== f0.authors[a.key].name }));
  const authorsBefore = f0.authors.map((a) => a.name), authorsAfter = C.authors.map((a) => a.name);
  if (authorRows.length !== e.authors.length || authorRows.some((r, i) => r.key !== i || r.changed)) {
    slots(e.authors, authorRows, 'creator', dcAnchor(e.title));
    for (const r of authorRows) if (r.changed && f0.authors[r.key].sortName) sum.sortNamesKept++;
    rows.push({ field: 'authors', before: authorsBefore.join('; '), after: authorsAfter.join('; ') });
  }
  single('language', e.language, 'language', e.title);
  single('publisher', e.publisher, 'publisher', lastDc);
  single('date', e.date, 'date', lastDc);
  single('description', e.description, 'description', lastDc);
  // subjects: an old element kept for each value that is still there (the first unused one with that value)
  {
    const shown = e.subjects.map((x) => oneSpace(textOf(x))), used = new Set();
    const list = C.subjects.map((t) => { const j = shown.findIndex((v, i) => !used.has(i) && v === t); if (j >= 0) { used.add(j); return { key: j, text: t, changed: false }; } return { key: null, text: t, changed: false }; });
    const before = shown.filter(Boolean);
    if (list.length !== e.subjects.length || list.some((r, i) => r.key !== i)) { slots(e.subjects, list, 'subject', lastDc); rows.push({ field: 'subjects', before: before.join('; '), after: C.subjects.join('; ') }); }
  }
  single('rights', e.rights, 'rights', lastDc);
  // the identifier, and the NCX's copy of it
  const otherParts = new Map(); // path -> bytes of a changed part other than the package document
  if (C.identifier !== f0.identifier) {
    O.setValue(e.identifier, C.identifier);
    rows.push({ field: 'identifier', before: f0.identifier, after: C.identifier });
    const spine = kid(opf.root, 'spine');
    const ncxItem = st.book.items.find((x) => x.oldId === attr(spine, 'toc') && x.entry) || st.book.items.find((x) => x.mediaType === NCX_TYPE && x.entry);
    if (ncxItem) {
      const bytes = await entryBytes(src, ncxItem.entry, L.part), kind = encodingOf(bytes);
      let root = null;
      try { root = kind ? parseXml(bytes, undefined, { pos: true }) : null; } catch (err) { if (!(err instanceof XmlError)) throw err; }
      let uidEl = null;
      if (root) walk(root, (x) => { if (!uidEl && x.local === 'meta' && attr(x, 'name') === 'dtb:uid') uidEl = x; return !uidEl; });
      if (uidEl && (attr(uidEl, 'content') || '').trim() === f0.identifier) {
        const N = editor(root.source); N.setAttr(uidEl, 'content', C.identifier);
        otherParts.set(ncxItem.path, encode(N.text(), kind)); sum.ncxUid++;
      } else sum.ncxUidOther++;
    }
  }
  // the series
  {
    const s0 = f0.series, name = C.seriesName, num = C.seriesNumber;
    if (name !== s0.name || num !== s0.number) {
      if (!name) { if (e.coll) removeWith(e.coll); if (e.calName) O.remove(e.calName); if (e.calIndex) O.remove(e.calIndex); }
      else {
        if (e.coll) {
          if (name !== s0.name) O.setValue(e.coll, name);
          // (a collection without an id cannot be refined: its position is then given by a new id on it)
          if (num !== s0.number) {
            if (e.pos) { if (num) O.setValue(e.pos, num); else O.remove(e.pos); }
            else if (num) { let id = attr(e.coll, 'id'); if (!id) { id = newId('series'); O.setAttr(e.coll, 'id', id); } O.after(e.coll, [metaNew({ refines: `#${id}`, property: 'group-position' }, num)]); }
          }
        }
        if (e.calName) {
          if (name !== s0.name) O.setAttr(e.calName, 'content', name);
          if (num !== s0.number) { if (e.calIndex) { if (num) O.setAttr(e.calIndex, 'content', num); else O.remove(e.calIndex); } else if (num) O.after(e.calName, [metaNew({ name: 'calibre:series_index', content: num }, null)]); }
        }
        if (!e.coll && !e.calName) {
          if (epub2) sum.seriesNotAdded++;
          else { const id = newId('series'); putMeta([metaNew({ property: 'belongs-to-collection', id }, name), metaNew({ refines: `#${id}`, property: 'collection-type' }, 'series'), ...(num ? [metaNew({ refines: `#${id}`, property: 'group-position' }, num)] : [])]); }
        }
      }
      if (!(epub2 && !e.coll && !e.calName && name)) rows.push({ field: 'series', before: [s0.name, s0.number].filter(Boolean).join(' #'), after: [name, num].filter(Boolean).join(' #') });
    }
  }
  // the cover picture
  let coverOut = null; // { path, id, bytes, type } of the picture the saved book names as its cover
  const newFiles = []; // [{ name, bytes, type }]
  if (pic) {
    const old = st.cover, type = pic.info.type;
    const same = !!(old && old.type === type && old.el);
    let itemId, path;
    if (same) {
      itemId = attr(old.el, 'id'); path = old.path; otherParts.set(path, pic.bytes); sum.coverReplaced++;
      // the other pages that show the same file show the new picture too: counted (read as text, with progress)
      const look = coverLook(st, true);
      if (look && look.names.size) {
        try { await readEvery(src, st, L, tell, 'look', look); } catch (err) {
          if (err instanceof EditError) throw err;
          if (err instanceof ReadError) throw new EditError('book', { error: { code: err.code === 'encrypted' ? 'zip-encrypted' : 'damaged', detail: err.why } });
          throw err;
        }
        sum.coverUsers = look.hits;
      }
    } else {
      // (no cover page found: none is pointed at the new picture; a page that shows the old one stays as it was)
      if (old && !st.pages.length) sum.coverNoPage++;
      // a new file next to the old picture (or next to the package document), named like it, and a new manifest item
      const dir = old ? dirOf(old.path) : dirOf(opf.name);
      const stem = old ? old.path.slice(dir.length).replace(/\.[^.]*$/, '') || 'cover' : 'cover';
      const taken = new Set([...st.exact.keys()].map((n) => n.toLowerCase()));
      path = `${dir}${stem}.${EXT[type]}`;
      for (let k = 2; taken.has(path.toLowerCase()); k++) path = `${dir}${stem}-${k}.${EXT[type]}`;
      itemId = newId(old && old.el ? `${attr(old.el, 'id')}-new` : 'cover-image');
      const ip = opf.itemEls[0] && opf.itemEls[0].name.includes(':') ? opf.itemEls[0].name.split(':')[0] + ':' : '';
      const item = `<${ip}item id="${xmlAttr(itemId)}" href="${xmlAttr(relHref(opf.name, path))}" media-type="${type}"${epub2 ? '' : ' properties="cover-image"'}/>`;
      if (old && old.el) O.after(old.el, [item]); else if (opf.itemEls.length) O.after(opf.itemEls.at(-1), [item]); else O.into(opf.manifest, [item]);
      newFiles.push({ name: path, bytes: pic.bytes, type });
      sum.coverAdded++;
    }
    // EPUB 3: one item with cover-image, the cover's (taken off the others)
    if (!epub2) {
      for (const it of opf.itemEls) {
        const props = (attr(it, 'properties') || '').split(/\s+/).filter(Boolean);
        const isCover = attr(it, 'id') === itemId;
        if (props.includes('cover-image') && !isCover) { const rest = props.filter((p) => p !== 'cover-image'); O.setAttr(it, 'properties', rest.length ? rest.join(' ') : null); sum.coverImageMoved++; }
        if (isCover && !props.includes('cover-image')) O.setAttr(it, 'properties', [...props, 'cover-image'].join(' '));
      }
    }
    // <meta name="cover"> names the cover's item (EPUB 3.3 5.9.3: how EPUB 2 reading systems find a cover)
    if (e.coverMeta) { if (attr(e.coverMeta, 'content') !== itemId) { O.setAttr(e.coverMeta, 'content', itemId); sum.coverMetaSet++; } }
    else { putMeta([metaNew({ name: 'cover', content: itemId }, null)]); sum.coverMetaSet++; }
    // the cover pages: pointed at a new file, and an SVG drawn at the picture's own size given the new size
    for (const page of st.pages) {
      const P = editor(page.s);
      let changedPage = false;
      for (const r of page.refs) {
        if (!same) { P.setAttr(r.el, r.attr, relHref(page.path, path)); sum.coverRefs++; changedPage = true; }
        if (r.svg) {
          const w = numberOr(attr(r.el, 'width')), h = numberOr(attr(r.el, 'height'));
          const vb = (attr(r.svg, 'viewBox') || '').trim().split(/[\s,]+/).map(numberOr);
          const sizedAsPicture = w !== null && h !== null && vb.length === 4 && vb[0] === 0 && vb[1] === 0 && vb[2] === w && vb[3] === h;
          if (w === null && h === null && vb.length < 4) continue;
          if (w === pic.info.width && h === pic.info.height) continue;
          if (sizedAsPicture) {
            P.setAttr(r.el, 'width', String(pic.info.width)); P.setAttr(r.el, 'height', String(pic.info.height));
            P.setAttr(r.svg, 'viewBox', `0 0 ${pic.info.width} ${pic.info.height}`);
            sum.svgSized++; changedPage = true;
          } else sum.svgNotSized++;
        }
      }
      if (changedPage) { otherParts.set(page.path, encode(P.text(), page.kind)); sum.coverPages++; }
    }
    sum.coverPageUnread += st.unread.length;
    coverOut = { path, id: itemId, type, crc: pic.crc, size: pic.bytes.length };
    rows.push({ field: 'cover', before: old ? { type: old.type, path: old.path } : null, after: { type, width: pic.info.width, height: pic.info.height, size: pic.bytes.length, path } });
  }
  if (!rows.length) throw new EditError('nothing', {});
  // EPUB 3: the time of this change (EPUB 3.3 5.5.5: exactly one dcterms:modified, YYYY-MM-DDThh:mm:ssZ)
  if (!epub2) {
    const stamp = now.toISOString().replace(/\.\d+Z$/, 'Z');
    if (e.modified) O.setValue(e.modified, stamp); else putMeta([metaNew({ property: 'dcterms:modified' }, stamp)]);
    sum.modifiedSet++;
    rows.push({ field: 'modified', before: e.modified ? oneSpace(textOf(e.modified)) : '', after: stamp });
  }
  otherParts.set(opf.name, encode(O.text(), opf.kind));

  // the ZIP: the mimetype first, then every name in the order it had, the changed ones with their new bytes (counted)
  const t = tally({ outEntries: { limit: L.outEntries }, out: { limit: L.out } }, { error: (code, info) => new EditError('limit', { ...info, code }) });
  const out = new ZipOut(t);
  const mt = new TextEncoder().encode('application/epub+zip');
  const mtEntry = st.exact.get('mimetype');
  const firstOk = st.zip.names[0] === 'mimetype' && mtEntry && mtEntry.method === 0 && mtEntry.usize === mt.length && new TextDecoder('latin1').decode(await entryBytes(src, mtEntry, 64)) === 'application/epub+zip';
  out.add('mimetype', { method: 0, crc: crc32(0, mt), csize: mt.length, usize: mt.length, data: mt });
  if (!firstOk) sum.mimetypeFixed++;
  const changedNames = new Set(otherParts.keys()), copied = [];
  const sliceOf = (start, n) => (input instanceof Blob ? input.slice(start, start + n) : src.bytes.slice(start, start + n));
  const addBytes = async (name, bytes, type) => {
    const crc = crc32(0, bytes);
    if (PACKED.test(type || '') || /^image\//.test(type || '')) { out.add(name, { method: 0, crc, csize: bytes.length, usize: bytes.length, data: bytes }); return; }
    const packed = await deflate(bytes);
    if (packed.length < bytes.length) out.add(name, { method: 8, crc, csize: packed.length, usize: bytes.length, data: packed });
    else out.add(name, { method: 0, crc, csize: bytes.length, usize: bytes.length, data: bytes });
  };
  const typeOf = (name) => (st.book.items.find((x) => x.path === name) || {}).mediaType || '';
  const toWrite = [...st.exact.keys()].filter((name) => name !== 'mimetype' && !unsafeName(name)).length + newFiles.length;
  let written = 0;
  try {
    for (const [name, en] of st.exact) {
      if (name === 'mimetype' || unsafeName(name)) continue;
      tell({ what: 'write', file: ++written, files: toWrite, name });
      if (changedNames.has(name)) { await addBytes(name, otherParts.get(name), typeOf(name)); continue; }
      const start = await dataStart(src, en);
      out.add(name, { method: en.method, crc: en.crc, csize: en.csize, usize: en.usize, data: sliceOf(start, en.csize) });
      copied.push(name);
    }
    for (const f of newFiles) { tell({ what: 'write', file: ++written, files: toWrite, name: f.name }); await addBytes(f.name, f.bytes, f.type); }
  } catch (err) {
    if (err instanceof EditError) throw err;
    if (err instanceof ReadError) throw new EditError('book', { error: { code: err.code === 'encrypted' ? 'zip-encrypted' : 'damaged', detail: err.why } });
    throw err;
  }
  const blob = out.blob();
  // read back: what the six checks need to know of the book before
  const before = { entries: new Map(copied.map((n) => [n, st.exact.get(n)])), unlisted: unlistedOf(st.exact.keys(), st.opf.name, st.book.items), missing: missingOf(st), epub2, cover: coverOut };
  tell({ what: 'check', file: 0, files: copied.length });
  const check = await checkEdited(blob, before, { onProgress: (p) => tell(p) });
  return { blob, summary: sum, rows, check, kept: copied.length, before };
}
// the manifest hrefs of the book before that name no file in it (a fault the book had: not counted against the save)
function missingOf(st) {
  const out = new Set();
  for (const it of kids(st.opf.manifest, 'item')) { const h = resolveHref(st.opf.name, attr(it, 'href') || ''); if (h.path && !st.exact.has(h.path) && !st.zip.entries.has(h.path.toLowerCase())) out.add(h.path); }
  return out;
}
// the names of a ZIP that its manifest does not list (mimetype, META-INF/, the package document and folders apart)
function unlistedOf(names, opfName, items) {
  const listed = new Set(items.map((x) => x.path).filter(Boolean));
  const out = new Set();
  for (const n of names) { const k = n.toLowerCase(); if (n.endsWith('/') || k === 'mimetype' || k.startsWith('meta-inf/') || n === opfName || listed.has(n) || unsafeName(n)) continue; out.add(n); }
  return out;
}

// ---------- the six checks, read back from the saved file's bytes ----------
//   mimetype   the first entry is mimetype, stored, no extra field, holding application/epub+zip
//   package    META-INF/container.xml names a package document that is in the ZIP, and it reads as XML
//   required   the package has the details EPUB asks for: dc:identifier (the one unique-identifier names), dc:title,
//              dc:language and, in EPUB 3, dcterms:modified, each with a value
//   cover      the cover picture: one item with cover-image (EPUB 3), <meta name="cover"> names it, its file is in the
//              ZIP, and (when one was chosen) it holds the bytes of the picture chosen
//   same       each file not changed has the compressed bytes, sizes and CRC-32 it had, and its bytes unpack to that CRC
//   manifest   every manifest href is in the ZIP, no name is in the ZIP twice, and no file is unlisted that was listed
// Each: { checked, wrong }. Not a check of the whole EPUB specification.
export const CHECKS = ['mimetype', 'package', 'required', 'cover', 'same', 'manifest'];
export async function checkEdited(output, before, { onProgress = null, part = 16 * 1048576 } = {}) {
  const r = Object.fromEntries(CHECKS.map((k) => [k, { checked: 0, wrong: 0 }]));
  const src = byteSource(output);
  const head = await src.read(0, Math.min(src.size, 58));
  const at = (o) => head[o] | (head[o + 1] << 8);
  r.mimetype.checked = 1;
  const ok1 = head.length >= 58 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 3 && head[3] === 4 && at(8) === 0 && at(26) === 8 && at(28) === 0
    && new TextDecoder('latin1').decode(head.subarray(30, 38)) === 'mimetype' && new TextDecoder('latin1').decode(head.subarray(38, 58)) === 'application/epub+zip';
  let zip;
  try { zip = await openZip(src); } catch { for (const k of CHECKS) { r[k].checked = Math.max(1, r[k].checked); r[k].wrong = 1; } return r; }
  if (!ok1 || zip.names[0] !== 'mimetype') r.mimetype.wrong = 1;
  const { exact } = await exactEntries(src, zip);
  const read = async (n) => { const e = exact.get(n); return e ? entryBytes(src, e, part) : null; };
  // the package
  r.package.checked = 1;
  let pkg = null, opfPath = null;
  try {
    const c = await read('META-INF/container.xml');
    let rf = null;
    if (c) walk(parseXml(c), (x) => { if (!rf && x.local === 'rootfile') rf = x; return !rf; });
    opfPath = rf ? attr(rf, 'full-path') : null;
    if (opfPath && exact.has(opfPath)) pkg = parseXml(await read(opfPath));
  } catch (e) { if (!(e instanceof XmlError || e instanceof ReadError)) throw e; pkg = null; }
  if (!pkg || pkg.local !== 'package') { r.package.wrong = 1; for (const k of ['required', 'cover', 'manifest']) { r[k].checked = 1; r[k].wrong = 1; } pkg = null; }
  if (pkg) {
    const meta = kid(pkg, 'metadata');
    const dc = [], metas = [];
    if (meta) walk(meta, (x) => { if (x === meta || x.local === 'dc-metadata' || x.local === 'x-metadata') return true; if (x.local === 'meta') metas.push(x); else if (x.ns === DC) dc.push(x); return false; });
    const has = (el) => !!el && oneSpace(textOf(el)) !== '';
    const uid = attr(pkg, 'unique-identifier');
    const need = [dc.find((x) => x.local === 'identifier' && attr(x, 'id') === uid), dc.find((x) => x.local === 'title'), dc.find((x) => x.local === 'language')];
    if (!before.epub2) need.push(metas.find((m) => attr(m, 'property') === 'dcterms:modified' && !attr(m, 'refines')));
    for (const el of need) { r.required.checked++; if (!has(el)) r.required.wrong++; }
    // the manifest and the ZIP
    const items = kids(kid(pkg, 'manifest'), 'item');
    const listed = new Set();
    for (const it of items) {
      const h = resolveHref(opfPath, attr(it, 'href') || '');
      if (h.remote) continue;
      r.manifest.checked++;
      const en = h.path ? exact.get(h.path) || zip.entries.get(h.path.toLowerCase()) : null;
      if (en) listed.add(en.name); else if (!h.path || !before.missing.has(h.path)) r.manifest.wrong++;
    }
    const seen = new Set();
    for (const n of zip.names) {
      r.manifest.checked++;
      const k = n.toLowerCase();
      const unlistedNow = !(n.endsWith('/') || k === 'mimetype' || k.startsWith('meta-inf/') || n === opfPath || listed.has(n));
      if (seen.has(n) || (unlistedNow && !before.unlisted.has(n))) r.manifest.wrong++;
      seen.add(n);
    }
    // the cover
    if (before.cover) {
      const byId = new Map(items.map((it) => [attr(it, 'id'), it]));
      const withProp = items.filter((it) => (attr(it, 'properties') || '').split(/\s+/).includes('cover-image'));
      const metaCover = metas.find((m) => attr(m, 'name') === 'cover');
      const target = before.epub2 ? (metaCover ? byId.get(attr(metaCover, 'content')) : null) : withProp[0];
      if (!before.epub2) { r.cover.checked++; if (withProp.length !== 1) r.cover.wrong++; }
      r.cover.checked++;
      if (!metaCover || !target || byId.get(attr(metaCover, 'content')) !== target || attr(target, 'id') !== before.cover.id) r.cover.wrong++;
      r.cover.checked++;
      const h = target ? resolveHref(opfPath, attr(target, 'href') || '') : {};
      const en = h.path ? exact.get(h.path) : null;
      if (!en || h.path !== before.cover.path || (attr(target, 'media-type') || '') !== before.cover.type) r.cover.wrong++;
      if (before.cover.crc !== undefined) { r.cover.checked++; if (!en || en.crc !== before.cover.crc || en.usize !== before.cover.size || en.method !== 0) r.cover.wrong++; }
    }
  }
  // the files not changed: their entries as they were, and their bytes unpacked to their CRC-32 again
  const list = [...before.entries];
  for (let k = 0; k < list.length; k++) {
    const [name, was] = list[k];
    if (onProgress) onProgress({ what: 'check', file: k + 1, files: list.length, name });
    r.same.checked++;
    const en = exact.get(name);
    if (!en || en.crc !== was.crc || en.csize !== was.csize || en.usize !== was.usize || en.method !== was.method) { r.same.wrong++; continue; }
    try {
      let got = 0, told = 0;
      for await (const c of entryChunks(src, en, Math.max(en.usize, 1))) { got += c.length; if (onProgress && en.usize > STEP && got - told >= STEP && got < en.usize) { told = got; onProgress({ what: 'check', file: k + 1, files: list.length, name, got, size: en.usize }); } }
    } catch (e) { if (!(e instanceof ReadError)) throw e; r.same.wrong++; }
  }
  return r;
}
