// Merge EPUB: what one EPUB file holds, read for the list (title, authors, cover, chapters, contents) and again for the
// merge (src/epub-merge.js). No DOM here: the worker (src/epub-worker.js) and the Node tests (tests/epub.mjs) use it.
//
// From the EPUB 3.3 recommendation (W3C, 2023: OCF container, package document, navigation document) and EPUB 2.0.1
// (OPF 2.0.1 and the NCX of DAISY Z39.86-2005, which EPUB 2 books use for their contents). The ZIP reader is the site's
// own (src/sheet-read/zip.js: sizes checked against the file, unpacked bytes counted while they come out, CRC-32 of
// every entry read whole); the XML reader is src/epub-xml.js (no entity of a document type declaration expanded).
//
//   readBook(input, { limits, cover }) -> { error: { code, … } } or the book (below)
//   openBook(src, limits) -> the same, with the ZIP entries (for the merge)
//
// A book: { version, opf, title, authors, language, items, spine, toc, tocFrom, cover, fixed, rendition, ownFonts, ppd, counts,
//   notTested, key, left, rawOf } — items: [{ id, path, mediaType, properties, fallback, overlay, entry, remote, keep }]
//   lost: [{ path, why }] what its package document and contents hold that a merge does not take over (lostParts below)
//   left: [{ path, why }] every file of the ZIP that a merge does not copy, by the name the ZIP gives it (the parts the
//     merged book has its own of, mimetype, container.xml, the package document and a listed NCX, are not in it)
//   toc: [{ label, path, frag, kids }] (path: the file in the ZIP, or null for a heading without a link)
import { ReadError, byteSource, openZip, entryBytes, ZIP_LIMITS } from './sheet-read/zip.js';
import { parseXml, XmlError, NS, attr, kids, kid, textOf, walk, oneSpace } from './epub-xml.js';

// The limits of one book. bytes: the file; entries: ZIP entries (the shared reader's); part: an XML part read whole
// (container, encryption, package, navigation document, NCX), unpacked; cover: a cover picture shown in the list (a
// larger one is still used, not shown); toc: contents entries of one book; depth: levels of contents kept (deeper
// entries are put at the last level kept and counted). Measured: research/merge-epub/limits.csv.
export const LIMITS = {
  bytes: 1000000000,
  entries: ZIP_LIMITS.entries,
  part: 16 * 1048576,
  cover: 16 * 1048576,
  toc: 20000,
  depth: 32,
};

// encryption.xml algorithms that only obscure a font (EPUB 3.3 4.4 font obfuscation, and Adobe's older one); any
// other algorithm is encryption of the content (DRM)
export const OBFUSCATION = ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC'];
// files that only a book under DRM holds: Adobe's rights.xml, Apple's sinf.xml, Readium LCP's license.lcpl
const DRM_FILES = ['meta-inf/rights.xml', 'meta-inf/sinf.xml', 'meta-inf/license.lcpl'];

export const newCounts = () => ({
  missing: 0,        // manifest items whose file is not in the ZIP (left out)
  extra: 0,          // files in the ZIP that the manifest does not list (not copied)
                     // META-INF and mimetype apart: a manifest must not list those, EPUB 3.3 4.2.2
  metaInf: 0,        // files of META-INF that are of this one book only (not copied: metaWhy below)
                     // container.xml, signatures.xml and the list of obscured fonts left out with them apart
  unsafe: 0,         // ZIP names with .. or a control character, and manifest addresses with those, a leading / or a \ (left out)
  renamed: 0,        // files copied whose name in the ZIP starts with / or holds a \ (copied under the path with / only)
  remote: 0,         // manifest items on another host (kept as an address; nothing to copy)
  obfuscated: 0,     // obscured fonts (left out: their key is this book's identifier)
  caseFixed: 0,      // manifest items found only with another case in the ZIP (taken under the ZIP's name)
  dupNames: 0,       // ZIP names given twice, letter for letter (only the first is read)
  sameFile: 0,       // manifest items naming a file an earlier item names (one file, under the first item)
  spineTwice: 0,     // spine entries naming an item already in the reading order (left out)
  dupIds: 0,         // manifest ids given twice (the second renamed)
  spineMissing: 0,   // spine entries whose item is not in the manifest or not copied (left out)
  tocDropped: 0,     // contents entries that point at a file not copied (left out, or kept as a heading)
  tocDeep: 0,        // contents entries deeper than the levels kept (moved up)
  tocCut: 0,         // contents entries past the limit of one book (left out)
  rootfiles: 0,      // package documents after the first one (other renditions, not read)
  signatures: 0,     // META-INF/signatures.xml (not copied: a signature means nothing in the merged book)
  noMimetype: 0,     // no mimetype file, or one that does not say application/epub+zip
  guide: 0,          // an EPUB 2 guide (not carried)
});

// Why a file of the ZIP is not copied into a merged book (left, above). Two books' files of META-INF cannot both keep
// their place there, and they speak of the book they came with. EPUB 3.3 4.2.6 reserves the folder for configuration
// files and names six; an application may put others there, and a reader must not fail on one (EPUB Reading Systems 3.3, 4.1.3).
//   display    settings a reading app keeps for a book (com.apple.ibooks.display-options.xml): Apple's Asset Guide 5.3.1
//              has them in this file for EPUB 2 and in the package document for EPUB 3, which a merged book is
//   marks      bookmarks a reading program saved in the file (calibre_bookmarks.txt): places of the book they came with
//   container  metadata.xml and manifest.xml: of the container, and no reader uses the second (EPUB 3.3 4.2.6.3.3, 4.2.6.3.4)
//   meta       any other file of META-INF
//   fontlist   encryption.xml, when it lists obscured fonts only: they are left out too
//   address    listed in the manifest by an address this page does not follow (a leading / or a \): counted in unsafe
//   font, signature, extra, unsafe, twice   counted above as obfuscated, signatures, extra, unsafe (ZIP names), dupNames
// What a merge takes over of a package document and its contents, and what it says it does not (lost, above): the merged
// book has one title, one set of authors and one language of its own (chosen on the page), a new identifier and date, one
// navigation document and one spine.
//   detail  an element of the metadata, by a key the page has words for ('dc:description', 'series', 'accessibility') or
//           by its own name
//   part    an element of the package document beside metadata, manifest, spine and guide (counted: guide)
//   list    a list beside the contents: page numbers of a printed edition, landmarks, a list of pictures … A book may have
//           one page list only (EPUB 3.3, 7.4.3), and page 12 of two books would stand in it twice with nothing to tell
//           which book is meant: so it is said, not joined
const CARRIED = /^(rendition:(layout|orientation|spread|flow)|media:(duration|active-class|playback-active-class)|ibooks:specified-fonts|dcterms:modified)$/;
// The merged book's own words for a book: its title, authors, language and identifier. What such an element holds beside its
// text is said too: a sort name or another spelling ('spellings', in EPUB 2 an attribute, in EPUB 3 an element that refines
// it), and by its own name anything else but title-type main and role aut, which say what the merged book says as well. An
// element that refines one left out goes with that one, however long the chain. An author's sort name has { author, as }:
// a merge can take it over (src/epub-merge.js sortNames), and says it when it does not.
const SPELLING = /^(file-as|alternate-script|alt-rep)$/;
const ITEM_ATTRS = /^(id|href|media-type|properties|fallback|media-overlay|idref|linear)$/;
function lostParts({ pkg, meta, main, uid, isAuthor, manifest, spineEl, navRoot, tocNav, ncxRoot }) {
  const out = [], seen = new Set();
  const say = (why, path) => { const k = `${why}\n${path}`; if (!seen.has(k)) { seen.add(k); out.push({ why, path }); } };
  const els = [], byId = new Map(), fate = new Map(), sorts = new Map(); // fate: 'gone' (said) | 'taken' | what the merged book has its own of
  walk(meta, (x) => { if (x === meta || x.local === 'dc-metadata' || x.local === 'x-metadata') return true; els.push(x); const id = attr(x, 'id'); if (id && !byId.has(id)) byId.set(id, x); return false; });
  const items = new Set([...kids(manifest, 'item'), ...kids(spineEl, 'itemref')].map((x) => attr(x, 'id')).filter(Boolean));
  const spelling = (x, value) => { // a sort name of an author: the first one given can be taken over
    const author = oneSpace(textOf(x)), as = oneSpace(value);
    if (!author || !as || sorts.get(author) === as) return;
    if (sorts.has(author)) say('detail', 'spellings'); else { sorts.set(author, as); out.push({ why: 'detail', path: 'spellings', author, as }); }
  };
  let language = false;
  const plain = (x) => { // an element that refines no other one
    if (x.ns === NS.dc) {
      if (x === main) return 'title';
      if (x === uid) return 'identifier'; // (one is the book's; which one changes nothing here: the others are said by their kind)
      if (x.local === 'creator' && isAuthor(x)) return 'author';
      if (x.local === 'language' && !language) { language = true; return 'language'; }
      say('detail', `dc:${x.local}`); return 'gone';
    }
    if (x.local !== 'meta') { say('detail', x.local); return 'gone'; }
    const p = (attr(x, 'property') || '').trim(), n = (attr(x, 'name') || '').trim();
    if (CARRIED.test(p) || (!p && n === 'cover')) return 'taken';
    say('detail', p === 'belongs-to-collection' || /^calibre:series/.test(n) ? 'series' : /^(schema:access|a11y:)/.test(p || n) ? 'accessibility' : p || n || 'meta');
    return 'gone';
  };
  for (const x of els) if (x.local !== 'meta' || !attr(x, 'refines')) fate.set(x, plain(x));
  for (const x of els) for (const a of x.attrs) if (SPELLING.test(a.local) && a.value.trim()) { const f = fate.get(x); if (f === 'author' && a.local === 'file-as') spelling(x, a.value); else if (f === 'author' || f === 'title') say('detail', 'spellings'); }
  const refining = (x, f, target) => { // what becomes of an element that refines one of this fate (null: a file, a place in the book, or nothing)
    const p = (attr(x, 'property') || '').trim(), v = oneSpace(textOf(x));
    if (f === 'gone' || f === 'identifier' || f === 'taken') return f;
    if ((f === 'title' && p === 'title-type' && v === 'main') || (f === 'author' && p === 'role' && v === 'aut')) return 'taken';
    if (f === null && p === 'media:duration' && target && items.has(target)) return 'taken';
    if (f === 'author' && p === 'file-as') spelling(byId.get(target), v); else say('detail', SPELLING.test(p) ? 'spellings' : p || 'meta');
    return 'gone';
  };
  for (const x of els) {
    const chain = new Set(); let y = x, target = null, f = null;
    while (y && !fate.has(y) && !chain.has(y)) { chain.add(y); const r = attr(y, 'refines').trim(); target = r[0] === '#' ? r.slice(1) : null; y = target ? byId.get(target) : null; }
    if (y && fate.has(y)) f = fate.get(y);
    for (const z of [...chain].reverse()) { const r = attr(z, 'refines').trim(); f = refining(z, f, r[0] === '#' ? r.slice(1) : null); fate.set(z, f); }
  }
  for (const x of pkg.kids) if (typeof x !== 'string' && !['metadata', 'manifest', 'spine', 'guide'].includes(x.local)) say('part', x.local);
  for (const x of [...kids(manifest, 'item'), ...kids(spineEl, 'itemref')]) for (const a of x.attrs) if (!a.ns && a.name !== 'xmlns' && !ITEM_ATTRS.test(a.local)) say('part', a.local);
  if (navRoot) walk(navRoot, (x) => { if (x.local !== 'nav') return true; if (x !== tocNav) say('list', (attr(x, 'type', NS.epub) || '').trim().split(/\s+/)[0] || 'nav'); return false; });
  if (ncxRoot) for (const [el, name] of [['pageList', 'page-list'], ['navList', 'navList']]) if (kid(ncxRoot, el)) say('list', name);
  if (attr(spineEl, 'page-map')) say('list', 'page-list'); // (Adobe's page map: the file is copied, what makes it the book's list of pages is not)
  return out;
}
// the sort names a merge writes: [...] of an author's name and sort name, by the name without upper and lower case
export const sortKey = (author, as) => `${oneSpace(author).toLowerCase()}\n${as}`;
// what is said of a book, each kind once; written: the sort names the merged book has (null: before a merge, all of them)
export function lostOf(lost, written = null) {
  const seen = new Set();
  return lost.filter((x) => { if (x.author && (!written || written.has(sortKey(x.author, x.as)))) return false; const k = `${x.why}\n${x.path}`; return seen.has(k) ? false : seen.add(k); });
}

const metaWhy = (base) => (/\.display-options\.xml$/.test(base) ? 'display' : base === 'calibre_bookmarks.txt' ? 'marks' : base === 'metadata.xml' || base === 'manifest.xml' ? 'container' : 'meta');

const PKG = 'application/oebps-package+xml', NCX = 'application/x-dtbncx+xml';
// what a font is, by its media type or its name (the font method of encryption.xml is meant for fonts only)
const FONT_TYPE = /^(font\/|application\/(font-|x-font-|vnd\.ms-opentype))/, FONT_NAME = /\.(ttf|otf|woff2?|ttc)$/i;
const remoteRe = /^[a-z][a-z0-9+.-]*:/i;
// a percent-encoded path back to text; null when it is not valid UTF-8 after decoding
const unpct = (s) => { try { return decodeURIComponent(s); } catch { return null; } };
const badChar = /[\u0000-\u001f\u007f\\]/;
const dirOf = (p) => (p.lastIndexOf('/') < 0 ? '' : p.slice(0, p.lastIndexOf('/') + 1));

// href (as written in a part at `base`) -> { path, frag } in the ZIP, { remote: href }, or { unsafe: true }
export function resolveHref(base, href) {
  const h = String(href == null ? '' : href).trim();
  if (remoteRe.test(h)) return { remote: h };
  const hash = h.indexOf('#'), q = h.indexOf('?');
  const cut = Math.min(hash < 0 ? h.length : hash, q < 0 ? h.length : q);
  const frag = hash < 0 ? '' : h.slice(hash + 1);
  const rel = unpct(h.slice(0, cut));
  if (rel === null || badChar.test(rel) || rel.startsWith('/')) return { unsafe: true };
  if (!rel) return { path: base || null, frag: frag ? (unpct(frag) ?? frag) : '', self: true };
  const out = dirOf(base).split('/').filter(Boolean);
  for (const seg of rel.split('/')) {
    if (seg === '..') { if (!out.length) return { unsafe: true }; out.pop(); } else if (seg && seg !== '.') out.push(seg);
  }
  return { path: out.join('/'), frag: frag ? (unpct(frag) ?? frag) : '' };
}
const unsafeName = (n) => badChar.test(n) || n.split('/').includes('..');

// a book's contents entries kept when their file is copied: [{ label, path, frag, kids }]; counts tocDropped/tocDeep/tocCut
function cleanToc(list, copied, counts, L) {
  let n = 0;
  const fix = (entries, depth) => {
    const out = [];
    for (const e of entries) {
      if (n >= L.toc) { counts.tocCut += 1 + countAll(e.kids); continue; }
      n++;
      let kidsOut = fix(e.kids, depth + 1);
      let path = e.path;
      if (path !== null && !copied.has(path)) { path = null; counts.tocDropped++; }
      if (path === null && !kidsOut.length) { if (e.path === null) counts.tocDropped++; continue; }
      // (counted once, by the entry at the last level kept: the entries below it come up as its kidsOut, already flat;
      // counting at each deeper level too counted an entry once for each level above it, 2026-12-10)
      if (depth >= L.depth) { if (depth === L.depth) counts.tocDeep += kidsOut.length; out.push({ label: e.label, path, frag: path ? e.frag : '', kids: [] }, ...kidsOut.map((k) => ({ ...k }))); continue; }
      out.push({ label: e.label, path, frag: path ? e.frag : '', kids: kidsOut });
    }
    return out;
  };
  return fix(list, 1);
}
const countAll = (list) => { let n = 0; const todo = [...list]; while (todo.length) { const e = todo.pop(); n++; for (const k of e.kids) todo.push(k); } return n; };
export const tocSize = countAll;

// the contents of an EPUB 3 navigation document: the nav whose epub:type holds "toc" (else the first nav), its ol
// the nav element that is the contents: the first of type toc, else the first
function tocNavOf(root) {
  let nav = null, first = null;
  walk(root, (x) => {
    if (nav) return false;
    if (x.local === 'nav') {
      first ||= x;
      if ((attr(x, 'type', NS.epub) || '').split(/\s+/).includes('toc')) { nav = x; return false; }
    }
    return true;
  });
  return nav || first;
}
function navToc(nav, base) {
  if (!nav) return null;
  const ol = kid(nav, 'ol');
  if (!ol) return [];
  // without recursion: each ol is read into the list of its li's entries
  const top = [];
  const todo = [[ol, top]];
  while (todo.length) {
    const [list, into] = todo.pop();
    for (const li of kids(list, 'li')) {
      const a = kid(li, 'a'), span = kid(li, 'span');
      const label = oneSpace(textOf(a || span || li));
      const href = a ? attr(a, 'href') : null;
      let path = null, frag = '';
      if (href !== null) { const r = resolveHref(base, href); if (r.path) { path = r.path; frag = r.frag || ''; } else path = '\u0000'; }
      const e = { label, path, frag, kids: [] };
      into.push(e);
      const sub = kid(li, 'ol');
      if (sub) todo.push([sub, e.kids]);
    }
  }
  return top;
}
// the contents of an NCX: navMap's navPoints, nested
function ncxToc(root, base) {
  const map = kid(root, 'navMap');
  if (!map) return null;
  const top = [];
  const todo = [[map, top]];
  while (todo.length) {
    const [parent, into] = todo.pop();
    for (const np of kids(parent, 'navPoint')) {
      const label = oneSpace(textOf(kid(kid(np, 'navLabel'), 'text')));
      const src = attr(kid(np, 'content'), 'src');
      let path = null, frag = '';
      if (src !== null) { const r = resolveHref(base, src); if (r.path) { path = r.path; frag = r.frag || ''; } else path = '\u0000'; }
      const e = { label, path, frag, kids: [] };
      into.push(e);
      todo.push([np, e.kids]);
    }
  }
  return top;
}

// ---------- one book ----------
export async function openBook(src, limits = LIMITS) {
  const L = { ...LIMITS, ...limits };
  if (!src.size) return { error: { code: 'empty' } };
  if (src.size > L.bytes) return { error: { code: 'too-big', limit: L.bytes } };
  let head;
  try { head = await src.read(0, Math.min(src.size, 64)); } catch { return { error: { code: 'unreadable' } }; }
  if (!(head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5))) return { error: { code: 'not-epub', why: 'not-zip' } };
  try {
    return await read(src, L);
  } catch (e) {
    if (e instanceof ReadError) {
      if (e.code === 'too-big' && /entries in the ZIP/.test(e.why)) return { error: { code: 'entries', limit: L.entries } };
      if (e.code === 'too-big') return { error: { code: 'part-big', limit: L.part } };
      if (e.code === 'encrypted') return { error: { code: 'zip-encrypted' } };
      return { error: { code: 'damaged', detail: e.why } };
    }
    if (e instanceof XmlError) return { error: { code: e.code === 'too-big' ? 'xml-big' : 'damaged', detail: e.why } };
    if (e && e.name === 'NotReadableError') return { error: { code: 'unreadable' } };
    return { error: { code: 'damaged', detail: String(e && e.message || e) } };
  }
}

// The central directory (already checked by the shared reader) read again: the same layout (APPNOTE 4.3.12, 4.3.16, 4.5.3
// ZIP64), for two things the shared reader does not give. (1) It keeps the first entry of each lower-cased name (a
// spreadsheet's parts are looked up without case); a book can hold A.xhtml and a.xhtml as two files, each with its own
// text (exactEntries). (2) It reads a \ in a name as / and drops a / in front (APPNOTE 4.4.17.1 allows neither): the name
// as the ZIP has it is wanted to say which files were left out and how many are copied under another path (read, below).
const r16 = (b, o) => b[o] | (b[o + 1] << 8);
const r32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const r64 = (b, o) => r32(b, o) + r32(b, o + 4) * 0x100000000;
// name: as the shared reader gives it; raw: as the ZIP has it.
async function directory(src) {
  const size = src.size, tailLen = Math.min(size, 22 + 0xffff + 20), tail = await src.read(size - tailLen, tailLen);
  let e = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 5 && tail[i + 3] === 6 && i + 22 + r16(tail, i + 20) <= tail.length) { e = i; break; }
  if (e < 0) throw new ReadError('damaged', 'no end of central directory');
  let count = r16(tail, e + 10), cdSize = r32(tail, e + 12), cdOff = r32(tail, e + 16);
  if (e >= 20 && r32(tail, e - 20) === 0x07064b50) { const r = await src.read(r64(tail, e - 12), 56); count = r64(r, 32); cdSize = r64(r, 40); cdOff = r64(r, 48); }
  const cd = await src.read(cdOff, cdSize), dec = new TextDecoder('utf-8'), out = [];
  for (let k = 0, p = 0; k < count && p + 46 <= cd.length; k++) {
    const nlen = r16(cd, p + 28), xlen = r16(cd, p + 30), clen = r16(cd, p + 32);
    const raw = dec.decode(cd.subarray(p + 46, p + 46 + nlen)), name = raw.replace(/\\/g, '/').replace(/^\/+/, '');
    let csize = r32(cd, p + 20), usize = r32(cd, p + 24), lho = r32(cd, p + 42);
    for (let x = p + 46 + nlen, xe = x + xlen; x + 4 <= xe;) {
      const id = r16(cd, x), len = r16(cd, x + 2);
      if (x + 4 + len > xe) break;
      if (id === 1) { let q = x + 4; if (usize === 0xffffffff) { usize = r64(cd, q); q += 8; } if (csize === 0xffffffff) { csize = r64(cd, q); q += 8; } if (lho === 0xffffffff) lho = r64(cd, q); }
      x += 4 + len;
    }
    out.push({ raw, name, flags: r16(cd, p + 8), method: r16(cd, p + 10), crc: r32(cd, p + 16), csize, usize, lho });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

// name -> its entry, for every name of the ZIP (the first entry of a name given twice; twice: how many were)
export async function exactEntries(src, zip) {
  const exact = new Map(), twins = new Set(), firstOf = new Set();
  let twice = 0;
  for (const n of zip.names) {
    if (exact.has(n)) { twice++; continue; }
    const k = n.toLowerCase(), e = zip.entries.get(k);
    if (e && e.name === n && !firstOf.has(k)) { exact.set(n, e); firstOf.add(k); } else { exact.set(n, null); twins.add(n); }
  }
  if (twins.size) for (const e of await directory(src)) if (twins.has(e.name) && !exact.get(e.name)) exact.set(e.name, e);
  for (const n of twins) if (!exact.get(n)) exact.delete(n);
  return { exact, twice };
}

async function read(src, L) {
  const zip = await openZip(src, ZIP_LIMITS.entries === L.entries ? ZIP_LIMITS : { ...ZIP_LIMITS, entries: L.entries });
  const counts = newCounts();
  // every name once: a name given twice exactly is read once (the first; the others counted); names that differ only
  // in case are files of their own, each found by its exact name first (a link in another case finds the first one)
  const { exact, twice } = await exactEntries(src, zip);
  counts.dupNames += twice;
  const get = (name) => exact.get(String(name)) || zip.entries.get(String(name).toLowerCase()) || null;
  const xmlOf = async (entry) => parseXml(await entryBytes(src, entry, L.part));
  // mimetype: an ODF document or another ZIP with its own mimetype is not an EPUB
  const mt = get('mimetype');
  if (mt) {
    const t = new TextDecoder('latin1').decode(await entryBytes(src, mt, 4096)).trim();
    if (t !== 'application/epub+zip') { if (!get('META-INF/container.xml')) return { error: { code: 'not-epub', why: t ? 'mimetype' : 'no-container' } }; counts.noMimetype++; }
  } else counts.noMimetype++;
  const cont = get('META-INF/container.xml');
  if (!cont) return { error: { code: 'not-epub', why: 'no-container' } };
  // DRM: a file only such books hold, or encryption that is not font obfuscation
  if (DRM_FILES.some((n) => get(n))) return { error: { code: 'drm' } };
  const obscured = new Set();
  const encEntry = get('META-INF/encryption.xml');
  if (encEntry) {
    const enc = await xmlOf(encEntry);
    let drm = false;
    walk(enc, (x) => {
      if (x.local !== 'EncryptedData') return true;
      const alg = attr(kid(x, 'EncryptionMethod'), 'Algorithm') || '';
      const uri = attr(kid(kid(x, 'CipherData'), 'CipherReference'), 'URI');
      if (!OBFUSCATION.includes(alg)) drm = true;
      else if (uri !== null) { const r = resolveHref('', uri); if (r.path) obscured.add(r.path); }
      return false;
    });
    if (drm) return { error: { code: 'drm' } };
  }
  if (get('META-INF/signatures.xml')) counts.signatures++;
  // the package document: the first rootfile of the OPF type (others: renditions, counted)
  const croot = await xmlOf(cont);
  const rootfiles = [];
  walk(croot, (x) => { if (x.local === 'rootfile') rootfiles.push(x); return true; });
  const pkgFiles = rootfiles.filter((r) => { const t = attr(r, 'media-type'); return !t || t === PKG; });
  if (!pkgFiles.length) return { error: { code: 'no-opf' } };
  counts.rootfiles = pkgFiles.length - 1;
  const opfName = (attr(pkgFiles[0], 'full-path') || '').trim();
  const opfRes = resolveHref('', opfName.split('/').map(encodeURIComponent).join('/'));
  const opfEntry = opfRes.path ? get(opfRes.path) : null;
  if (!opfEntry) return { error: { code: 'no-opf' } };
  const opf = opfEntry.name;
  const pkg = await xmlOf(opfEntry);
  if (pkg.local !== 'package') return { error: { code: 'no-opf' } };
  const version = (attr(pkg, 'version') || '').trim() || '2.0';
  const meta = kid(pkg, 'metadata') || { kids: [], attrs: [] };
  const manifest = kid(pkg, 'manifest');
  const spineEl = kid(pkg, 'spine');
  if (!manifest || !spineEl) return { error: { code: 'no-opf' } };
  // metadata the page shows (the merged book takes its own title, authors and language from the page)
  const refines = new Map(); // id -> [{ property, value }]
  const metaEls = [];
  const dcEls = [];
  // (OPF 2.0 books may wrap their metadata in dc-metadata and x-metadata)
  walk(meta, (x) => { if (x === meta || x.local === 'dc-metadata' || x.local === 'x-metadata') return true; if (x.local === 'meta') metaEls.push(x); else if (x.ns === NS.dc) dcEls.push(x); return false; });
  for (const m of metaEls) { const r = attr(m, 'refines'); if (r && r[0] === '#') { const k = r.slice(1); if (!refines.has(k)) refines.set(k, []); refines.get(k).push({ property: attr(m, 'property') || '', value: oneSpace(textOf(m)) }); } }
  const dcs = (local) => dcEls.filter((x) => x.local === local);
  const titles = dcs('title');
  const main = titles.find((t) => (refines.get(attr(t, 'id')) || []).some((r) => r.property === 'title-type' && r.value === 'main'));
  const title = oneSpace(textOf(main || titles[0]));
  // (a creator with no role given is taken as an author)
  const roleOf = (c) => { const role = (refines.get(attr(c, 'id')) || []).find((r) => r.property === 'role'), r2 = attr(c, 'role', NS.opf); return role && role.value !== 'aut' ? role.value : r2 || 'aut'; };
  const authors = [];
  for (const c of dcs('creator')) {
    if (roleOf(c) !== 'aut') continue;
    const name = oneSpace(textOf(c));
    if (name && !authors.includes(name)) authors.push(name);
  }
  const language = oneSpace(textOf(dcs('language')[0]));
  const rendition = {};
  for (const m of metaEls) { const p = attr(m, 'property') || ''; if (/^rendition:(layout|orientation|spread|flow)$/.test(p) && !attr(m, 'refines')) rendition[p.slice(10)] = oneSpace(textOf(m)); }
  // Apple Books' settings for a whole book. Its Asset Guide 5.3.1 has them in the package document of an EPUB 3 book and
  // calls ibooks:specified-fonts (the book's own fonts and text alignment are used) and rendition:layout equivalent to
  // specified-fonts and fixed-layout in the display options file of an EPUB 2 book
  const apple = await appleOptions(get('META-INF/com.apple.ibooks.display-options.xml'), xmlOf);
  const fontsMeta = metaEls.find((m) => attr(m, 'property') === 'ibooks:specified-fonts' && !attr(m, 'refines'));
  const ownFonts = (fontsMeta ? oneSpace(textOf(fontsMeta)) : apple.get('specified-fonts')) === 'true';
  if (/^2\./.test(version) && !rendition.layout && apple.get('fixed-layout') === 'true') rendition.layout = 'pre-paginated';
  let fixed = rendition.layout === 'pre-paginated'; // (or on spine entries, below)
  const coverMeta = metaEls.find((m) => attr(m, 'name') === 'cover');
  // media overlays: the durations the package gives (copied with the items they refine), and the class names
  const media = { durations: [], total: null, classes: {} };
  for (const m of metaEls) {
    const p = attr(m, 'property') || '';
    if (p === 'media:duration') { const r = attr(m, 'refines'); if (r && r[0] === '#') media.durations.push({ id: r.slice(1), value: oneSpace(textOf(m)) }); else media.total = oneSpace(textOf(m)); }
    else if (/^media:(active-class|playback-active-class)$/.test(p)) media.classes[p] = oneSpace(textOf(m));
  }
  // the manifest. Two items naming the same file: the file is written once, under the first item (EPUB 3.3: a
  // resource is declared by one manifest item); the second item's id leads to the first (spine, fallbacks), its
  // properties (cover-image, …) are joined to the first's, and it is counted
  const items = [], byId = new Map(), copied = new Set(), byFile = new Map();
  const ids = new Set();
  const obscuredNames = new Set([...obscured].map((p) => (get(p) || {}).name).filter(Boolean));
  const listed = new Set([opf]), addressed = new Set();
  for (const it of kids(manifest, 'item')) {
    let id = (attr(it, 'id') || '').trim();
    if (!id || ids.has(id)) { counts.dupIds++; let k = 2; const b = id || 'item'; while (ids.has(`${b}-${k}`)) k++; id = `${b}-${k}`; }
    ids.add(id);
    const href = attr(it, 'href') || '';
    const mediaType = (attr(it, 'media-type') || '').trim().toLowerCase();
    const props = (attr(it, 'properties') || '').split(/\s+/).filter(Boolean);
    const item = { id, oldId: attr(it, 'id'), href, mediaType, properties: props, fallback: attr(it, 'fallback'), overlay: attr(it, 'media-overlay'), path: null, entry: null, remote: null, keep: false };
    const r = resolveHref(opf, href);
    if (r.remote) { item.remote = r.remote; counts.remote++; item.keep = true; }
    else if (r.unsafe || !r.path || unsafeName(r.path)) {
      counts.unsafe++;
      // the file it means, when it only starts with / or holds a \ (to say why that file is not copied)
      const h = href.trim().replace(/%5c|\\/gi, '/'), m = resolveHref(h.startsWith('/') ? '' : opf, h.replace(/^\/+/, '')), e = m.path && !m.self ? get(m.path) : null;
      if (e) addressed.add(e.name);
    }
    else {
      const e = get(r.path);
      if (!e) counts.missing++;
      else {
        listed.add(e.name);
        if (e.name !== r.path) counts.caseFixed++;
        const first = byFile.get(e.name);
        if (first) {
          counts.sameFile++;
          for (const pr of props) if (!first.properties.includes(pr)) first.properties.push(pr);
          if (attr(it, 'id') && !byId.has(attr(it, 'id'))) byId.set(attr(it, 'id'), first);
          item.sameAs = first;
          items.push(item);
          continue;
        }
        item.path = e.name; item.entry = e; byFile.set(e.name, item);
        if (obscuredNames.has(e.name)) {
          // the font method on a file that is not a font (a page, a picture): that file cannot be read, so the book is not merged
          if (!FONT_TYPE.test(mediaType) && !FONT_NAME.test(e.name)) return { error: { code: 'obscured-content' } };
          counts.obfuscated++;
        } else if (mediaType !== NCX) item.keep = true;
      }
    }
    items.push(item);
    if (attr(it, 'id') && !byId.has(attr(it, 'id'))) byId.set(attr(it, 'id'), item); // (an id given twice: the first item keeps it)
    if (item.keep && item.path) copied.add(item.path);
  }
  // every file of the ZIP that is not copied, with why (folders apart: they hold no bytes)
  const left = [], rawOf = new Map();
  const fonts = new Set(items.filter((x) => x.entry && obscuredNames.has(x.path)).map((x) => x.path));
  for (const { raw, name: n } of await directory(src)) {
    if (n.endsWith('/')) continue;
    if (rawOf.has(n)) { left.push({ path: raw, why: 'twice' }); continue; }
    rawOf.set(n, raw);
    const k = n.toLowerCase();
    if (fonts.has(n)) { left.push({ path: raw, why: 'font' }); continue; }
    if (listed.has(n) || k === 'mimetype' || n === cont.name) continue;
    let why = 'extra';
    if (unsafeName(n)) { why = 'unsafe'; counts.unsafe++; }
    else if (k === 'meta-inf/signatures.xml') why = 'signature';
    else if (k === 'meta-inf/encryption.xml') { why = 'fontlist'; if (!fonts.size) counts.metaInf++; }
    else if (k.startsWith('meta-inf/')) { why = metaWhy(k.slice(9)); counts.metaInf++; }
    else if (addressed.has(n)) why = 'address';
    else counts.extra++;
    left.push({ path: raw, why });
  }
  for (const it of items) if (it.keep && it.entry && !it.sameAs && rawOf.get(it.path) !== it.path) counts.renamed++;
  // the spine
  const spine = [], inSpine = new Set();
  for (const ir of kids(spineEl, 'itemref')) {
    const item = byId.get(attr(ir, 'idref'));
    if (!item || !item.keep || item.remote) { counts.spineMissing++; continue; }
    if (inSpine.has(item)) { counts.spineTwice++; continue; } // (one item once in a reading order: EPUB 3.3)
    inSpine.add(item);
    spine.push({ item, linear: (attr(ir, 'linear') || '').trim() !== 'no', properties: (attr(ir, 'properties') || '').split(/\s+/).filter(Boolean) });
  }
  // fixed layout given page by page (spine entries) rather than for the whole book
  if (spine.some((s) => s.properties.includes('rendition:layout-pre-paginated'))) fixed = true;
  const ppd = (attr(spineEl, 'page-progression-direction') || '').trim();
  if (kid(pkg, 'guide')) counts.guide++;
  // the cover picture: properties cover-image, then <meta name="cover"> (an id, or a path some books write instead)
  let cover = items.find((x) => x.properties.includes('cover-image') && x.keep && x.path) || null;
  if (!cover && coverMeta) {
    const c = attr(coverMeta, 'content') || '';
    cover = byId.get(c) || items.find((x) => x.href === c) || null;
    if (cover && cover.sameAs) cover = cover.sameAs;
    if (cover && (!cover.keep || !cover.path || !/^image\//.test(cover.mediaType))) cover = null;
  }
  // the contents: the navigation document, else the NCX, else none (the page gives the book one line)
  let toc = null, tocFrom = 'none';
  const navItem = items.find((x) => x.properties.includes('nav') && x.entry);
  let navRoot = null, tocNav = null, ncxRoot = null;
  if (navItem) { try { navRoot = await xmlOf(navItem.entry); tocNav = tocNavOf(navRoot); toc = navToc(tocNav, navItem.path); if (toc) tocFrom = 'nav'; } catch (e) { if (!(e instanceof XmlError)) throw e; toc = null; } }
  // (the NCX beside a navigation document is read for its other lists only: one that cannot be read has none)
  const ncxItem = byId.get(attr(spineEl, 'toc')) || items.find((x) => x.mediaType === NCX);
  if (ncxItem && ncxItem.entry) {
    try { ncxRoot = await xmlOf(ncxItem.entry); if (!toc) { toc = ncxToc(ncxRoot, ncxItem.path); if (toc) tocFrom = 'ncx'; } } catch (e) { if (!(e instanceof XmlError || (toc && e instanceof ReadError))) throw e; }
  }
  const lost = lostParts({ pkg, meta, main: main || titles[0], uid: dcs('identifier')[0], isAuthor: (c) => roleOf(c) === 'aut', manifest, spineEl, navRoot, tocNav, ncxRoot });
  toc = toc ? cleanToc(toc, copied, counts, L) : [];
  if (tocFrom !== 'none' && !toc.length) tocFrom = 'empty';
  // the book's features not tried in a reading app (Edit EPUB Metadata keeps them all; a merge, those of MERGED_FEATURES)
  const notTested = [];
  if (fixed) notTested.push('fixed-layout');
  if (items.some((x) => x.overlay) || items.some((x) => x.mediaType === 'application/smil+xml')) notTested.push('media-overlays');
  if (kid(pkg, 'bindings')) notTested.push('bindings');
  if (kid(pkg, 'collection')) notTested.push('collections');
  // the same file chosen twice: the ZIP's size and the CRC-32 of every entry
  let h = 0;
  for (const n of zip.names) { const e = zip.entries.get(n.toLowerCase()); if (e) h = (Math.imul(h, 31) + e.crc + e.usize) >>> 0; }
  const key = `${src.size}:${zip.names.length}:${h}`;
  return { version, epub2: /^2\./.test(version), opf, title, authors, language, items, spine, toc, tocFrom, cover, fixed, rendition, ownFonts, ppd, media, counts, notTested, key, left, lost, rawOf, entries: zip.entries };
}

// the options Apple's display options file gives for every device (platform "*"); a file that cannot be read gives none
async function appleOptions(entry, xmlOf) {
  const out = new Map();
  if (!entry) return out;
  let root;
  try { root = await xmlOf(entry); } catch (e) { if (e instanceof XmlError || e instanceof ReadError) return out; throw e; }
  walk(root, (x) => {
    if (x.local === 'platform') return attr(x, 'name') === '*';
    if (x.local === 'option') { const n = attr(x, 'name') || ''; if (!out.has(n)) out.set(n, oneSpace(textOf(x))); return false; }
    return true;
  });
  return out;
}

const countToc = (list) => { let n = 0; const todo = [...list]; while (todo.length) { const e = todo.pop(); n++; for (const c of e.kids) todo.push(c); } return n; };
// what a merge takes over of the features in notTested (bindings and collections are in lost)
export const MERGED_FEATURES = ['fixed-layout', 'media-overlays'];

// For the list: the book without its ZIP entries (what a worker sends to the page), with the cover picture's bytes
export async function readBook(input, { limits = LIMITS, cover: withCover = true } = {}) {
  let src;
  try { src = byteSource(input); } catch { return { error: { code: 'unreadable' } }; }
  const b = await openBook(src, limits);
  if (b.error) return b;
  const L = { ...LIMITS, ...limits };
  let picture = null;
  if (withCover && b.cover && b.cover.entry && b.cover.entry.usize <= L.cover) {
    try { picture = { type: b.cover.mediaType, bytes: await entryBytes(src, b.cover.entry, L.cover) }; } catch (e) { if (!(e instanceof ReadError)) throw e; }
  }
  return {
    version: b.version, epub2: b.epub2, title: b.title, authors: b.authors, language: b.language,
    chapters: b.spine.length, toc: b.toc, tocFrom: b.tocFrom, hasCover: !!b.cover, picture, pictureOver: !!(withCover && b.cover && b.cover.entry && b.cover.entry.usize > L.cover), fixed: b.fixed, counts: b.counts, notTested: b.notTested.filter((x) => MERGED_FEATURES.includes(x)), key: b.key,
    leaves: b.left.length, lost: lostOf(b.lost).length, tocEntries: countToc(b.toc), largest: b.items.reduce((a, x) => (x.keep && x.entry ? Math.max(a, x.entry.usize) : a), 0), files: b.items.filter((x) => x.keep && x.path).length, unpacked: b.items.filter((x) => x.keep && x.entry).reduce((a, x) => a + x.entry.usize, 0),
    firstPath: (b.spine.find((s) => s.linear) || b.spine[0] || {}).item?.path || null,
  };
}
