// Merge EPUB: several EPUB books into one EPUB 3 file, and the six checks of that file read back. No DOM here: the
// worker (src/epub-worker.js) and the Node tests (tests/epub.mjs) use it.
//
// The merged file (rules: research/merge-epub/SOURCES.md):
//   mimetype                 first, stored, no extra field (OCF: a reader finds application/epub+zip at byte 38)
//   META-INF/container.xml   points at content.opf
//   content.opf              EPUB 3 package: the title, authors and language chosen on the page, a new urn:uuid
//                            identifier, dcterms:modified; every book's items under its own id prefix (b01-…); the
//                            books' spines one after the other
//   nav.xhtml, toc.ncx       the contents: one line per book with its own contents under it, or one list
//   b01/…, b02/…             each book's files at their own paths inside its folder, bytes unchanged (a deflated
//                            entry is copied as it is; a stored one is deflated, unless it is a picture, font, sound
//                            or video, which is stored again), so the links inside a book still work
// Left out, and counted: obscured fonts (their key is the book's own identifier), files the manifest does not list, the
// files of META-INF that are of one book only (src/epub-read.js metaWhy), manifest items whose file is missing, unsafe
// paths; summary.left names the files, book by book. Each book's old NCX, package document, container.xml and mimetype
// are replaced by the merged book's own.
//
//   mergeBooks(books, choices, { limits, onProgress }) -> { blob, summary, check }
//     books: [{ input (Blob or bytes), name }] in order; choices: { title, authors: [], language, cover (index of the
//     book or -1), toc: 'grouped' | 'flat', id (a urn:uuid), now (Date) }
//   checkEpub(input) -> the six checks, read back from the bytes of a file (also used on any EPUB by the tests)
import { ReadError, byteSource, openZip, entryChunks, entryBytes, crc32 } from './sheet-read/zip.js';
import { parseXml, XmlError, NS, attr, kids, kid, walk, textOf, oneSpace } from './epub-xml.js';
import { openBook, resolveHref, exactEntries, LIMITS as BOOK_LIMITS, MERGED_FEATURES, lostOf, sortKey } from './epub-read.js';
import { tally } from './heavy.js';
import { xmlText, xmlAttr, fileStem } from './safe-out.js';

// The limits of one merge. books: books merged at once; input: their bytes together; unpacked: the bytes of every file
// unpacked while they are copied (an entry that claims less than it unpacks to is stopped by the shared reader at its
// stated size); entry: one file unpacked; outEntries: files in the merged ZIP (a ZIP without ZIP64 holds at most
// 65,535); out: bytes of the merged file (a ZIP without ZIP64 ends before 4 GiB; this page writes none with ZIP64);
// toc: contents entries of the merged book. Measured: research/merge-epub/limits.csv.
export const LIMITS = {
  books: 1000,
  input: 2000000000,
  unpacked: 4 * 1073741824,
  entry: 1073741824,
  outEntries: 60000,
  out: 2000000000,
  toc: 100000,
};

export class MergeError extends Error { constructor(code, info = {}) { super(code); this.name = 'MergeError'; this.code = code; this.info = info; } }

// pictures, fonts, sounds and videos are compressed already: stored again, not deflated
// stored entries larger than this are stored again as they are (not held in memory to deflate them)
const BIG = 16 * 1048576;
export const PACKED = /^(image\/(jpeg|png|gif|webp|avif)|font\/woff2?|application\/(font-woff2?|x-font-woff)|audio\/|video\/)/;
const enc = new TextEncoder();
const pad = (n, w) => String(n).padStart(w, '0');
// a path in the ZIP written as a URL path: each segment percent-encoded but for the characters a path may hold as they are
export const hrefOf = (p) => p.split('/').map((s) => encodeURIComponent(s).replace(/%(21|24|26|27|28|29|2A|2B|2C|3B|3D|3A|40)/g, (m, h) => String.fromCharCode(parseInt(h, 16)))).join('/');
// an id of the merged package: the book's prefix and its own id with characters an XML name cannot hold as _
const idPart = (s) => String(s || 'item').replace(/[^\p{L}\p{N}._-]/gu, '_') || 'item';
const LANG = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/;
export const validLanguage = (s) => LANG.test(String(s || '').trim());
// the file name of a book written (merge-epub, edit-epub-metadata) from its title: a title is a value, so a slash in it
// stays in the name as _ (fileStem alone takes what is before a slash off, as the folder of a file name)
export const bookName = (title, fallback) => `${fileStem(String(title || '').replace(/[\\/]/g, '_'), { ext: /\.epub$/i, fallback })}.epub`;

// ---------- a ZIP with sizes and CRC in every local header (no data descriptors) ----------
// (also used by Edit EPUB Metadata, src/epub-edit.js, with deflate, dataStart and PACKED)
// Each entry is written whole once its bytes are known: a stored mimetype has its sizes where a reader of the
// container looks for them. Parts are Blobs where the data is a slice of a chosen file (no copy is made of it).
export class ZipOut {
  constructor(t) { this.parts = []; this.dir = []; this.at = 0; this.t = t; const d = new Date(); this.time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1); this.date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(); }
  add(name, { method, crc, csize, usize, data }) {
    const n = enc.encode(name), utf = /[^\x20-\x7e]/.test(name) ? 0x800 : 0;
    this.t.add('outEntries', 1);
    this.t.add('out', 30 + n.length + csize + 46 + n.length);
    const h = new Uint8Array(30 + n.length), v = new DataView(h.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, utf, true); v.setUint16(8, method, true);
    v.setUint16(10, this.time, true); v.setUint16(12, this.date, true); v.setUint32(14, crc, true); v.setUint32(18, csize, true); v.setUint32(22, usize, true);
    v.setUint16(26, n.length, true); v.setUint16(28, 0, true); h.set(n, 30);
    this.dir.push({ n, utf, method, crc, csize, usize, at: this.at });
    this.parts.push(h, data);
    this.at += h.length + csize;
  }
  blob() {
    const cd = [];
    let size = 0;
    for (const e of this.dir) {
      const h = new Uint8Array(46 + e.n.length), v = new DataView(h.buffer);
      v.setUint32(0, 0x02014b50, true); v.setUint16(4, 20, true); v.setUint16(6, 20, true); v.setUint16(8, e.utf, true); v.setUint16(10, e.method, true);
      v.setUint16(12, this.time, true); v.setUint16(14, this.date, true); v.setUint32(16, e.crc, true); v.setUint32(20, e.csize, true); v.setUint32(24, e.usize, true);
      v.setUint16(28, e.n.length, true); v.setUint32(42, e.at, true); h.set(e.n, 46);
      cd.push(h); size += h.length;
    }
    const end = new Uint8Array(22), v = new DataView(end.buffer);
    v.setUint32(0, 0x06054b50, true); v.setUint16(8, this.dir.length, true); v.setUint16(10, this.dir.length, true); v.setUint32(12, size, true); v.setUint32(16, this.at, true);
    return new Blob([...this.parts, ...cd, end], { type: 'application/epub+zip' });
  }
}
export async function deflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
// where an entry's data starts in its file (after its local header)
export async function dataStart(src, e) {
  const h = await src.read(e.lho, 30);
  if (h.length < 30 || h[0] !== 0x50 || h[1] !== 0x4b || h[2] !== 3 || h[3] !== 4) throw new ReadError('damaged', `local header of ${e.name}`);
  const start = e.lho + 30 + (h[26] | (h[27] << 8)) + (h[28] | (h[29] << 8));
  if (start + e.csize > src.size) throw new ReadError('damaged', `data of ${e.name} runs past the end of the file`);
  return start;
}
// the ids a document gives its elements (id="…"), for the links of the contents that end in #id: read from the
// document's text, so a file that is not well-formed XML still gives its ids
const ID_RE = /\sid\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
export function idsIn(text) { const s = new Set(); for (const m of text.matchAll(ID_RE)) s.add(m[1] !== undefined ? m[1] : m[2]); return s; }

// media overlay clock values (SMIL 3.0 clock values, as EPUB Media Overlays use them) in seconds; null if not one
export function clockSeconds(v) {
  const s = String(v || '').trim();
  let m = /^(?:(\d+):)?([0-5]?\d):([0-5]\d(?:\.\d+)?)$/.exec(s);
  if (m) return (m[1] ? Number(m[1]) * 3600 : 0) + Number(m[2]) * 60 + Number(m[3]);
  m = /^(\d+(?:\.\d+)?)(h|min|s|ms)?$/.exec(s);
  if (m) return Number(m[1]) * ({ h: 3600, min: 60, s: 1, ms: 0.001 }[m[2] || 's']);
  return null;
}
const clockText = (t) => { const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t - h * 3600 - m * 60; return `${h}:${pad(m, 2)}:${s.toFixed(3).padStart(6, '0')}`; };

// the unpacked bytes of one large file are told every STEP bytes
const STEP = 4 * 1048576;

export const newSummary = () => ({
  books: 0, chapters: 0, toc: 0, files: 0, images: 0, fonts: 0, styles: 0, deflated: 0, copied: 0, stored: 0,
  obfuscated: 0, missing: 0, extra: 0, metaInf: 0, unsafe: 0, renamed: 0, remote: 0, spineMissing: 0, tocDropped: 0, tocDeep: 0, tocCut: 0, fragments: 0,
  rootfiles: 0, signatures: 0, guide: 0, epub2: 0, fixed: 0, noToc: 0, noCover: 0, covers: 0, dupIds: 0, dupNames: 0, sameFile: 0, spineTwice: 0, caseFixed: 0, noMimetype: 0,
  directionDropped: 0, mediaClasses: 0, durationNotSummed: 0, languageReplaced: 0, coverDropped: 0, notTested: [],
  fixedWhole: 0, ownFonts: 0, fontsWhole: 0, // fixed layout and the specified-fonts of Apple Books written for the whole merged book; ownFonts: the books that have the second
  left: [], // what of the books is not in the merged book: [{ book, name, kinds: [{ why, n, names }] }], one line for each book that has some
});

// what of one book is not in the merged book (src/epub-read.js left and lost), put together by why, with the first names of
// each: file names, or the kinds of details, parts and lists (these few by nature: more are shown)
export const LEFT_NAMES = 5, LOST_NAMES = 24;
export function leftKinds(left) {
  const kinds = new Map();
  for (const { path, why } of left) {
    if (!kinds.has(why)) kinds.set(why, { why, n: 0, names: [] });
    const k = kinds.get(why);
    k.n++;
    if (k.names.length < (/^(detail|part|list)$/.test(why) ? LOST_NAMES : LEFT_NAMES)) k.names.push(path);
  }
  return [...kinds.values()];
}

// ---------- the merge ----------
export async function mergeBooks(books, choices, { limits = LIMITS, bookLimits = BOOK_LIMITS, onProgress = null } = {}) {
  const L = { ...LIMITS, ...limits };
  const t = tally({ books: { limit: L.books }, input: { limit: L.input }, unpacked: { limit: L.unpacked }, outEntries: { limit: L.outEntries }, out: { limit: L.out }, toc: { limit: L.toc } }, { error: (code, info) => new MergeError('limit', { ...info, code }) });
  const sum = newSummary();
  const w = Math.max(2, String(books.length).length);
  const zip = new ZipOut(t);
  const tell = (p) => { if (onProgress) onProgress(p); };
  // the first entry: mimetype, stored
  const mt = enc.encode('application/epub+zip');
  zip.add('mimetype', { method: 0, crc: crc32(0, mt), csize: mt.length, usize: mt.length, data: mt });
  const out = []; // per book: { folder, label, items (new id, href, …), spine, toc, firstHref, media, ppd }
  const used = new Set(['nav', 'ncx']);
  for (let k = 0; k < books.length; k++) {
    const b = books[k], folder = `b${pad(k + 1, w)}`;
    t.add('books', 1, { book: k + 1 });
    t.add('input', b.input.size ?? b.input.length, { book: k + 1 });
    const src = byteSource(b.input);
    const book = await openBook(src, bookLimits);
    if (book.error) throw new MergeError('book', { book: k + 1, name: b.name, error: book.error });
    tell({ what: 'book', book: k + 1, books: books.length, name: b.name });
    sum.books++;
    for (const key of Object.keys(book.counts)) if (key in sum) sum[key] += book.counts[key];
    if (book.epub2) sum.epub2++;
    if (book.fixed) sum.fixed++;
    for (const x of book.notTested) if (MERGED_FEATURES.includes(x) && !sum.notTested.includes(x)) sum.notTested.push(x);
    if (book.tocFrom === 'none' || book.tocFrom === 'empty') sum.noToc++;
    if (!book.cover) sum.noCover++;
    // the files: unpacked once through the shared reader (CRC checked, sizes counted), then copied
    const files = book.items.filter((x) => x.keep && x.entry);
    const want = new Set(); // documents whose ids the contents need
    const walkToc = (list) => { const todo = [...list]; while (todo.length) { const e = todo.pop(); if (e.path && e.frag) want.add(e.path); for (const c of e.kids) todo.push(c); } };
    walkToc(book.toc);
    const idsOf = new Map();
    const newId = new Map(); // old id -> new id
    for (const it of book.items) {
      if (!it.keep) continue;
      let id = `${folder}-${idPart(it.id)}`;
      if (used.has(id)) { let n = 2; while (used.has(`${id}-${n}`)) n++; id = `${id}-${n}`; }
      used.add(id); it.newId = id;
      if (it.oldId) newId.set(it.oldId, id);
    }
    // a second item naming a kept file: its id leads to the first item's new id
    for (const it of book.items) if (it.sameAs && it.sameAs.newId && it.oldId && !newId.has(it.oldId)) newId.set(it.oldId, it.sameAs.newId);
    try { await copyFiles(); } catch (err) {
      if (err instanceof MergeError) throw err;
      if (err instanceof ReadError) throw new MergeError('book', { book: k + 1, name: b.name, error: { code: err.code === 'encrypted' ? 'zip-encrypted' : 'damaged', detail: err.why } });
      if (err && err.name === 'NotReadableError') throw new MergeError('book', { book: k + 1, name: b.name, error: { code: 'unreadable' } });
      throw err;
    }
    async function copyFiles() { for (let p = 0; p < files.length; p++) {
      const it = files[p], e = it.entry;
      tell({ what: 'file', book: k + 1, books: books.length, file: p + 1, files: files.length, name: b.name });
      // a stored entry is deflated when it is not a picture, font, sound or video and not over BIG (then it is stored
      // again from a slice of the file, like a deflated one is copied: no copy of it is held)
      const deflateIt = e.method === 0 && !PACKED.test(it.mediaType) && e.usize > 0 && e.usize <= BIG;
      const keepBytes = deflateIt || want.has(it.path);
      const chunks = [];
      // the size an entry states is held to the limits first (with its limit's own words); what it really unpacks to
      // is counted as it comes out (the shared reader stops an entry at its stated size)
      if (e.usize > L.entry) throw new MergeError('limit', { code: 'entry', limit: L.entry, book: k + 1 });
      if (e.usize > t.left('unpacked')) t.add('unpacked', e.usize, { book: k + 1 });
      // a large file: its unpacked bytes are told as they come out (every STEP), so the line moves inside one file
      let got = 0, told = 0;
      for await (const c of entryChunks(src, e, L.entry)) {
        t.add('unpacked', c.length, { book: k + 1 });
        if (keepBytes) chunks.push(c);
        got += c.length;
        if (e.usize > STEP && got - told >= STEP && got < e.usize) { told = got; tell({ what: 'bytes', book: k + 1, books: books.length, name: b.name, got, size: e.usize }); }
      }
      if (want.has(it.path)) idsOf.set(it.path, idsIn(new TextDecoder().decode(await new Blob(chunks).arrayBuffer())));
      const name = `${folder}/${e.name}`;
      const packed = deflateIt ? await deflate(new Uint8Array(await new Blob(chunks).arrayBuffer())) : null;
      if (packed && packed.length < e.usize) { zip.add(name, { method: 8, crc: e.crc, csize: packed.length, usize: e.usize, data: packed }); sum.deflated++; }
      else {
        const start = await dataStart(src, e);
        const data = b.input instanceof Blob ? b.input.slice(start, start + e.csize) : src.bytes.slice(start, start + e.csize);
        zip.add(name, { method: e.method, crc: e.crc, csize: e.csize, usize: e.usize, data });
        if (e.method === 8) sum.copied++; else sum.stored++;
      }
      sum.files++;
      if (/^image\//.test(it.mediaType)) sum.images++;
      else if (/^(font\/|application\/(font-|x-font-|vnd\.ms-opentype))/.test(it.mediaType)) sum.fonts++;
      else if (it.mediaType === 'text/css') sum.styles++;
    } }
    // the contents: links to an id the document does not give lose the #id (the file is still the target)
    const fix = (list) => list.map((e) => {
      let frag = e.frag;
      if (e.path && frag && !(idsOf.get(e.path) || new Set()).has(frag)) { frag = ''; sum.fragments++; }
      return { label: e.label, href: e.path ? `${folder}/${hrefOf(e.path)}${frag ? '#' + encodeURIComponent(frag) : ''}` : null, kids: fix(e.kids) };
    });
    const first = book.spine.find((s) => s.linear) || book.spine[0];
    out.push({
      folder, label: book.title || b.name.replace(/\.epub$/i, ''), book, toc: fix(book.toc), newId,
      firstHref: first ? `${folder}/${hrefOf(first.item.path)}` : null,
    });
  }
  // the merged package and its contents
  const C = { ...choices };
  if (!validLanguage(C.language)) { if (String(C.language || '').trim()) sum.languageReplaced++; C.language = 'und'; }
  C.title = oneSpace(C.title || '') || out[0].label;
  const tocList = buildToc(out, C.toc);
  t.add('toc', countEntries(tocList));
  sum.toc = countEntries(tocList);
  const sorts = sortNames(out, C.authors || []);
  const opf = packageText(out, C, sum, sorts);
  const written = new Set([...sorts].map(([name, as]) => sortKey(name, as)));
  out.forEach((o, k) => { const kinds = leftKinds([...o.book.left, ...lostOf(o.book.lost, written)]); if (kinds.length) sum.left.push({ book: k + 1, name: books[k].name, kinds }); });
  const nav = navText(tocList, C);
  const ncx = ncxText(tocList, C);
  const container = '<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n  <rootfiles>\n    <rootfile full-path="content.opf" media-type="application/oebps-package+xml"/>\n  </rootfiles>\n</container>\n';
  tell({ what: 'write' });
  for (const [name, text] of [['META-INF/container.xml', container], ['content.opf', opf], ['nav.xhtml', nav], ['toc.ncx', ncx]]) {
    const raw = enc.encode(text), packed = await deflate(raw);
    zip.add(name, { method: 8, crc: crc32(0, raw), csize: packed.length, usize: raw.length, data: packed });
  }
  sum.chapters = out.reduce((a, o) => a + o.book.spine.length, 0);
  const blob = zip.blob();
  tell({ what: 'check' });
  const check = await checkEpub(blob);
  return { blob, summary: sum, check };
}

function buildToc(out, mode) {
  if (mode === 'flat') return out.flatMap((o) => (o.toc.length ? o.toc : [{ label: o.label, href: o.firstHref, kids: [] }]));
  return out.map((o) => ({ label: o.label, href: o.firstHref, kids: o.toc }));
}
function countEntries(list) { let n = 0; const todo = [...list]; while (todo.length) { const e = todo.pop(); n++; for (const c of e.kids) todo.push(c); } return n; }

// The settings of a whole book, by the values a page of a merged book can be given (EPUB 3.3 8.2.2, 8.3.1). When every
// book has the same one, it is written once for the merged book: Apple Books takes fixed layout for a whole book only,
// from the package's metadata, and not page by page (Asset Guide 5.3.1). Otherwise each page of a book gets its book's.
const SETTINGS = { layout: ['pre-paginated'], orientation: ['landscape', 'portrait'], spread: ['none', 'landscape', 'both'], flow: ['paginated', 'scrolled-continuous', 'scrolled-doc'] };
const settingOf = (o, k) => (SETTINGS[k].includes(o.book.rendition[k]) ? o.book.rendition[k] : null);

// the sort name (file-as) of each author of the merged book: when the books that name this author give one and the same;
// two different ones are not chosen from, and are said as left out
function sortNames(out, authors) {
  const given = new Map(), of = new Map();
  for (const o of out) for (const x of o.book.lost) if (x.author) { const k = x.author.toLowerCase(); if (!given.has(k)) given.set(k, new Set()); given.get(k).add(x.as); }
  for (const a of authors) { const k = oneSpace(a).toLowerCase(), v = given.get(k); if (v && v.size === 1) of.set(k, [...v][0]); }
  return of;
}

function packageText(out, C, sum, sorts) {
  const L = [];
  const shared = Object.keys(SETTINGS).filter((k) => settingOf(out[0], k) && out.every((o) => settingOf(o, k) === settingOf(out[0], k)));
  // Apple's ibooks:specified-fonts is for a whole book too, with no form for one page: only when every book has it
  sum.ownFonts = out.filter((o) => o.book.ownFonts).length;
  const fonts = sum.ownFonts === out.length;
  L.push('<?xml version="1.0" encoding="UTF-8"?>');
  L.push(`<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"${fonts ? ' prefix="ibooks: http://vocabulary.itunes.apple.com/rdf/ibooks/vocabulary-extensions-1.0/"' : ''} xml:lang="${xmlAttr(C.language)}">`);
  L.push('  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">');
  L.push(`    <dc:identifier id="uid">${xmlText(C.id)}</dc:identifier>`);
  L.push(`    <dc:title>${xmlText(C.title)}</dc:title>`);
  L.push(`    <dc:language>${xmlText(C.language)}</dc:language>`);
  (C.authors || []).map(oneSpace).filter(Boolean).forEach((a, k) => {
    const as = sorts.get(a.toLowerCase());
    L.push(`    <dc:creator${as ? ` id="author-${k + 1}"` : ''}>${xmlText(a)}</dc:creator>`);
    if (as) L.push(`    <meta refines="#author-${k + 1}" property="file-as">${xmlText(as)}</meta>`);
  });
  L.push(`    <meta property="dcterms:modified">${(C.now || new Date()).toISOString().replace(/\.\d+Z$/, 'Z')}</meta>`);
  for (const k of shared) L.push(`    <meta property="rendition:${k}">${settingOf(out[0], k)}</meta>`);
  if (shared.includes('layout')) sum.fixedWhole = 1;
  if (fonts) { L.push('    <meta property="ibooks:specified-fonts">true</meta>'); sum.fontsWhole = 1; }
  const coverBook = C.cover >= 0 ? out[C.cover] : null;
  const coverId = coverBook && coverBook.book.cover ? coverBook.book.cover.newId : null;
  if (coverId) { L.push(`    <meta name="cover" content="${xmlAttr(coverId)}"/>`); sum.covers = 1; }
  // media overlays: each item's duration with its new id, the total when every book's adds up, the class names of the first book that gives them
  const overlays = out.filter((o) => o.book.media.durations.length || o.book.media.total);
  if (overlays.length) {
    let total = 0, ok = true;
    for (const o of overlays) { const s = clockSeconds(o.book.media.total); if (s === null) ok = false; else total += s; }
    if (ok) L.push(`    <meta property="media:duration">${clockText(total)}</meta>`); else sum.durationNotSummed++;
    for (const o of overlays) for (const d of o.book.media.durations) { const id = o.newId.get(d.id); if (id) L.push(`    <meta property="media:duration" refines="#${xmlAttr(id)}">${xmlText(d.value)}</meta>`); }
    const classes = {};
    for (const o of out) for (const [p, v] of Object.entries(o.book.media.classes)) { if (!(p in classes)) classes[p] = v; else if (classes[p] !== v) sum.mediaClasses++; }
    for (const [p, v] of Object.entries(classes)) L.push(`    <meta property="${p}">${xmlText(v)}</meta>`);
  }
  L.push('  </metadata>');
  L.push('  <manifest>');
  L.push('    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>');
  L.push('    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>');
  for (const o of out) {
    for (const it of o.book.items) {
      if (!it.keep) continue;
      const props = it.properties.filter((p) => p !== 'nav' && (p !== 'cover-image' || it.newId === coverId));
      if (it.properties.includes('cover-image') && it.newId !== coverId) sum.coverDropped++;
      if (it.newId === coverId && !props.includes('cover-image')) props.push('cover-image');
      const href = it.remote ? it.remote : `${o.folder}/${hrefOf(it.path)}`;
      const fb = it.fallback && o.newId.get(it.fallback), mo = it.overlay && o.newId.get(it.overlay);
      L.push(`    <item id="${xmlAttr(it.newId)}" href="${xmlAttr(href)}" media-type="${xmlAttr(it.mediaType || 'application/octet-stream')}"${props.length ? ` properties="${xmlAttr(props.join(' '))}"` : ''}${fb ? ` fallback="${xmlAttr(fb)}"` : ''}${mo ? ` media-overlay="${xmlAttr(mo)}"` : ''}/>`);
    }
  }
  L.push('  </manifest>');
  // one page direction for the whole spine: kept when every book gives the same one
  const dirs = new Set(out.map((o) => o.book.ppd || 'default'));
  const ppd = dirs.size === 1 ? [...dirs][0] : 'default';
  if (dirs.size > 1) sum.directionDropped++;
  L.push(`  <spine toc="ncx"${ppd !== 'default' ? ` page-progression-direction="${xmlAttr(ppd)}"` : ''}>`);
  for (const o of out) {
    // a book's layout, orientation, spread and flow, given to each of its spine entries when the books do not share them
    // (an entry's own value goes before its book's)
    const extra = Object.keys(SETTINGS).filter((k) => !shared.includes(k) && settingOf(o, k));
    for (const s of o.book.spine) {
      const own = s.properties;
      const props = [...own, ...extra.filter((k) => !own.some((p) => p.startsWith(`rendition:${k}-`))).map((k) => `rendition:${k}-${settingOf(o, k)}`)];
      L.push(`    <itemref idref="${xmlAttr(s.item.newId)}"${s.linear ? '' : ' linear="no"'}${props.length ? ` properties="${xmlAttr(props.join(' '))}"` : ''}/>`);
    }
  }
  L.push('  </spine>');
  L.push('</package>');
  return L.join('\n') + '\n';
}

// the text before the fragment: before the first # that no line end follows (what s.replace(/#.*$/, '') leaves; the
// pattern looked from each # of a line that does not end the text to the end of the line: time in the square of it)
export function beforeHash(s) {
  const k = s.indexOf('#', Math.max(s.lastIndexOf('\n'), s.lastIndexOf('\r'), s.lastIndexOf('\u2028'), s.lastIndexOf('\u2029')) + 1);
  return k < 0 ? s : s.slice(0, k);
}
const labelOf = (e) => e.label || (e.href ? decodeURIComponent(beforeHash(e.href).replace(/^.*\//, '')) : '');
function navText(list, C) {
  const L = [];
  L.push('<?xml version="1.0" encoding="UTF-8"?>');
  L.push('<!DOCTYPE html>');
  L.push(`<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${xmlAttr(C.language)}" lang="${xmlAttr(C.language)}">`);
  L.push(`<head><meta charset="utf-8"/><title>${xmlText(C.title)}</title></head>`);
  L.push('<body>');
  L.push('<nav epub:type="toc" id="toc">');
  L.push(`<h1>${xmlText(C.title)}</h1>`);
  // without recursion: a stack of lists still to write
  const parts = [];
  const todo = [{ list, depth: 0, i: 0 }];
  parts.push('<ol>');
  while (todo.length) {
    const f = todo[todo.length - 1];
    if (f.i >= f.list.length) { todo.pop(); parts.push('</ol>'); if (todo.length) parts.push('</li>'); continue; }
    const e = f.list[f.i++];
    const label = xmlText(labelOf(e) || '…');
    parts.push(e.href ? `<li><a href="${xmlAttr(e.href)}">${label}</a>` : `<li><span>${label}</span>`);
    if (e.kids.length) { parts.push('<ol>'); todo.push({ list: e.kids, depth: f.depth + 1, i: 0 }); } else parts.push('</li>');
  }
  L.push(parts.join('\n'));
  L.push('</nav>');
  L.push('</body>');
  L.push('</html>');
  return L.join('\n') + '\n';
}
function ncxText(list, C) {
  // playOrder: one number per target, in the order the targets first come (two entries to one place share it)
  const order = new Map();
  let depth = 0, n = 0;
  const parts = [];
  const firstHref = (e) => { const todo = [e]; while (todo.length) { const x = todo.shift(); if (x.href) return x.href; todo.push(...x.kids); } return null; };
  const todo = [{ list, depth: 1, i: 0 }];
  while (todo.length) {
    const f = todo[todo.length - 1];
    if (f.i >= f.list.length) { todo.pop(); if (todo.length) parts.push('</navPoint>'); continue; }
    const e = f.list[f.i++];
    const src = e.href || firstHref(e);
    if (!src) continue;
    if (!order.has(src)) order.set(src, order.size + 1);
    depth = Math.max(depth, f.depth);
    parts.push(`<navPoint id="np-${++n}" playOrder="${order.get(src)}"><navLabel><text>${xmlText(labelOf(e) || '…')}</text></navLabel><content src="${xmlAttr(src)}"/>`);
    if (e.kids.length) todo.push({ list: e.kids, depth: f.depth + 1, i: 0 }); else parts.push('</navPoint>');
  }
  const L = [];
  L.push('<?xml version="1.0" encoding="UTF-8"?>');
  L.push(`<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="${xmlAttr(C.language)}">`);
  L.push(`<head><meta name="dtb:uid" content="${xmlAttr(C.id)}"/><meta name="dtb:depth" content="${Math.max(1, depth)}"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>`);
  L.push(`<docTitle><text>${xmlText(C.title)}</text></docTitle>`);
  L.push('<navMap>');
  L.push(parts.join('\n'));
  L.push('</navMap>');
  L.push('</ncx>');
  return L.join('\n') + '\n';
}

// ---------- the six checks, read back from the file's bytes ----------
// Done on the finished file through the ZIP reader and the XML reader (not from what the writer above holds):
//   mimetype   the first entry is mimetype, stored, no extra field, holding application/epub+zip
//   container  META-INF/container.xml names a package document that is in the ZIP
//   manifest   every manifest href is in the ZIP and named by one item only, every file in the ZIP (mimetype,
//              META-INF/ and the package document apart) is in the manifest, and no name is in the ZIP twice
//   spine      every spine idref is a manifest id, and no item is in the spine twice
//   links      every link of the navigation document and of the NCX points at a file in the ZIP, and at an id it
//              gives when the link ends in #id
//   ids        no manifest id is given twice
// Each: { checked, wrong } (wrong: how many did not hold). Not a check of the whole EPUB specification.
export const CHECKS = ['mimetype', 'container', 'manifest', 'spine', 'links', 'ids'];
export async function checkEpub(input, { part = 16 * 1048576 } = {}) {
  const r = Object.fromEntries(CHECKS.map((k) => [k, { checked: 0, wrong: 0 }]));
  const src = byteSource(input);
  const head = await src.read(0, Math.min(src.size, 58));
  const at = (o) => head[o] | (head[o + 1] << 8);
  r.mimetype.checked = 1;
  const ok1 = head.length >= 58 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 3 && head[3] === 4 && at(8) === 0 && at(26) === 8 && at(28) === 0
    && new TextDecoder('latin1').decode(head.subarray(30, 38)) === 'mimetype' && new TextDecoder('latin1').decode(head.subarray(38, 58)) === 'application/epub+zip' && (head[18] | (head[19] << 8)) === 20;
  let zip;
  try { zip = await openZip(src); } catch { for (const k of CHECKS) r[k].wrong = Math.max(1, r[k].wrong); r.mimetype.checked = 1; return r; }
  if (!ok1 || zip.names[0] !== 'mimetype') r.mimetype.wrong = 1;
  const names = new Set(zip.names);
  const { exact } = await exactEntries(src, zip);
  const read = async (n) => { const e = exact.get(n); return e ? entryBytes(src, e, part) : null; };
  r.container.checked = 1;
  let opfPath = null;
  try {
    const c = await read('META-INF/container.xml');
    const root = c && parseXml(c);
    let rf = null;
    if (root) walk(root, (x) => { if (!rf && x.local === 'rootfile') rf = x; return !rf; });
    opfPath = rf ? attr(rf, 'full-path') : null;
    if (!opfPath || !names.has(opfPath)) { r.container.wrong = 1; opfPath = null; }
  } catch (e) { if (!(e instanceof XmlError || e instanceof ReadError)) throw e; r.container.wrong = 1; }
  if (!opfPath) { for (const k of ['manifest', 'spine', 'links', 'ids']) r[k].wrong = 1; return r; }
  let pkg;
  try { pkg = parseXml(await read(opfPath)); } catch (e) { if (!(e instanceof XmlError || e instanceof ReadError)) throw e; for (const k of ['manifest', 'spine', 'links', 'ids']) r[k].wrong = 1; return r; }
  const items = kids(kid(pkg, 'manifest'), 'item');
  const byId = new Map(), inManifest = new Set();
  for (const it of items) {
    const id = attr(it, 'id');
    r.ids.checked++;
    if (byId.has(id)) r.ids.wrong++; else byId.set(id, it);
    const h = resolveHref(opfPath, attr(it, 'href') || '');
    if (h.remote) continue;
    r.manifest.checked++;
    if (!h.path || !names.has(h.path) || inManifest.has(h.path)) r.manifest.wrong++; else inManifest.add(h.path);
  }
  const seen = new Set();
  for (const n of zip.names) {
    if (n === 'mimetype' || n.startsWith('META-INF/') || n === opfPath || n.endsWith('/')) { if (seen.has(n)) { r.manifest.checked++; r.manifest.wrong++; } seen.add(n); continue; }
    r.manifest.checked++;
    if (!inManifest.has(n) || seen.has(n)) r.manifest.wrong++;
    seen.add(n);
  }
  const spine = kid(pkg, 'spine');
  const inSpine = new Set();
  for (const ir of kids(spine, 'itemref')) { r.spine.checked++; const id = attr(ir, 'idref'); if (!byId.has(id) || inSpine.has(id)) r.spine.wrong++; inSpine.add(id); }
  // the links of the contents
  const idCache = new Map();
  const target = async (base, href) => {
    r.links.checked++;
    const h = resolveHref(base, href);
    if (!h.path || !names.has(h.path)) { r.links.wrong++; return; }
    if (!h.frag) return;
    if (!idCache.has(h.path)) { let ids; try { ids = idsIn(new TextDecoder().decode(await read(h.path))); } catch (e) { if (!(e instanceof ReadError)) throw e; ids = new Set(); } idCache.set(h.path, ids); }
    if (!idCache.get(h.path).has(h.frag)) r.links.wrong++;
  };
  const navItem = items.find((x) => (attr(x, 'properties') || '').split(/\s+/).includes('nav'));
  const ncxItem = byId.get(attr(spine, 'toc')) || items.find((x) => attr(x, 'media-type') === 'application/x-dtbncx+xml');
  for (const [it, kind] of [[navItem, 'nav'], [ncxItem, 'ncx']]) {
    if (!it) { r.links.checked++; r.links.wrong++; continue; }
    const h = resolveHref(opfPath, attr(it, 'href') || '');
    let doc;
    try { doc = h.path && names.has(h.path) ? parseXml(await read(h.path)) : null; } catch (e) { if (!(e instanceof XmlError || e instanceof ReadError)) throw e; doc = null; }
    if (!doc) { r.links.checked++; r.links.wrong++; continue; }
    const hrefs = [];
    walk(doc, (x) => { if (kind === 'nav' && x.local === 'a' && attr(x, 'href') !== null) hrefs.push(attr(x, 'href')); if (kind === 'ncx' && x.local === 'content' && attr(x, 'src') !== null) hrefs.push(attr(x, 'src')); return true; });
    for (const href of hrefs) await target(h.path, href);
  }
  return r;
}
// the merged contents read back from the file's navigation document, for the table under the result: [{ depth, label, href }]
export async function contentsOf(input, { max = 100000 } = {}) {
  const src = byteSource(input);
  const zip = await openZip(src);
  const e = zip.entries.get('nav.xhtml');
  if (!e) return [];
  const doc = parseXml(await entryBytes(src, e, 16 * 1048576));
  let nav = null;
  walk(doc, (x) => { if (!nav && x.local === 'nav') nav = x; return !nav; });
  const rows = [];
  const stack = [];
  // depth first, in order
  const visit = (ol, depth) => { const lis = kids(ol, 'li'); for (let i = lis.length - 1; i >= 0; i--) stack.push([lis[i], depth]); };
  if (nav && kid(nav, 'ol')) visit(kid(nav, 'ol'), 1);
  while (stack.length && rows.length < max) {
    const [li, depth] = stack.pop();
    const a = kid(li, 'a'), span = kid(li, 'span');
    rows.push({ depth, label: oneSpace(textOf(a || span)), href: a ? attr(a, 'href') : '' });
    const ol = kid(li, 'ol');
    if (ol) visit(ol, depth + 1);
  }
  return rows;
}
void NS;
