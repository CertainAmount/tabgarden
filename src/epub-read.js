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
// A book: { version, opf, title, authors, language, items, spine, toc, tocFrom, cover, fixed, rendition, ppd, counts,
//   notTested, key } — items: [{ id, path, mediaType, properties, fallback, overlay, entry, remote, keep }]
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
  extra: 0,          // files in the ZIP that the manifest does not list (not copied; META-INF and mimetype apart)
  unsafe: 0,         // manifest items or ZIP names with .., an absolute path or a control character (left out)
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
function navToc(root, base) {
  let nav = null, first = null;
  walk(root, (x) => {
    if (nav) return false;
    if (x.local === 'nav') {
      first ||= x;
      if ((attr(x, 'type', NS.epub) || '').split(/\s+/).includes('toc')) { nav = x; return false; }
    }
    return true;
  });
  nav ||= first;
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

// The entries of names that differ only in case from an earlier one. The shared reader keeps the first entry of each
// lower-cased name (a spreadsheet's parts are looked up without case); a book can hold A.xhtml and a.xhtml as two
// files, each with its own text. Only when such names are there, the central directory (already checked by the shared
// reader) is read again here for them: the same layout (APPNOTE 4.3.12, 4.3.16, 4.5.3 ZIP64), the same names.
const r16 = (b, o) => b[o] | (b[o + 1] << 8);
const r32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const r64 = (b, o) => r32(b, o) + r32(b, o + 4) * 0x100000000;
async function caseTwins(src, want) {
  const size = src.size, tailLen = Math.min(size, 22 + 0xffff + 20), tail = await src.read(size - tailLen, tailLen);
  let e = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 5 && tail[i + 3] === 6 && i + 22 + r16(tail, i + 20) <= tail.length) { e = i; break; }
  if (e < 0) throw new ReadError('damaged', 'no end of central directory');
  let count = r16(tail, e + 10), cdSize = r32(tail, e + 12), cdOff = r32(tail, e + 16);
  if (e >= 20 && r32(tail, e - 20) === 0x07064b50) { const r = await src.read(r64(tail, e - 12), 56); count = r64(r, 32); cdSize = r64(r, 40); cdOff = r64(r, 48); }
  const cd = await src.read(cdOff, cdSize), dec = new TextDecoder('utf-8'), out = new Map();
  for (let k = 0, p = 0; k < count && p + 46 <= cd.length; k++) {
    const nlen = r16(cd, p + 28), xlen = r16(cd, p + 30), clen = r16(cd, p + 32);
    const name = dec.decode(cd.subarray(p + 46, p + 46 + nlen)).replace(/\\/g, '/').replace(/^\/+/, '');
    if (want.has(name) && !out.has(name)) {
      let csize = r32(cd, p + 20), usize = r32(cd, p + 24), lho = r32(cd, p + 42);
      for (let x = p + 46 + nlen, xe = x + xlen; x + 4 <= xe;) {
        const id = r16(cd, x), len = r16(cd, x + 2);
        if (x + 4 + len > xe) break;
        if (id === 1) { let q = x + 4; if (usize === 0xffffffff) { usize = r64(cd, q); q += 8; } if (csize === 0xffffffff) { csize = r64(cd, q); q += 8; } if (lho === 0xffffffff) lho = r64(cd, q); }
        x += 4 + len;
      }
      out.set(name, { name, flags: r16(cd, p + 8), method: r16(cd, p + 10), crc: r32(cd, p + 16), csize, usize, lho });
    }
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
  if (twins.size) for (const [n, e] of await caseTwins(src, twins)) exact.set(n, e);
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
  const authors = [];
  for (const c of dcs('creator')) {
    const role = (refines.get(attr(c, 'id')) || []).find((r) => r.property === 'role');
    const r2 = attr(c, 'role', NS.opf);
    if ((role && role.value !== 'aut') || (r2 && r2 !== 'aut')) continue;
    const name = oneSpace(textOf(c));
    if (name && !authors.includes(name)) authors.push(name);
  }
  const language = oneSpace(textOf(dcs('language')[0]));
  const rendition = {};
  for (const m of metaEls) { const p = attr(m, 'property') || ''; if (/^rendition:(layout|orientation|spread)$/.test(p) && !attr(m, 'refines')) rendition[p.slice(10)] = oneSpace(textOf(m)); }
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
  const listed = new Set([opf]);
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
    else if (r.unsafe || !r.path || unsafeName(r.path)) counts.unsafe++;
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
  for (const n of exact.keys()) {
    const k = n.toLowerCase();
    if (n.endsWith('/') || k === 'mimetype' || k.startsWith('meta-inf/') || listed.has(n)) continue;
    if (unsafeName(n)) counts.unsafe++; else counts.extra++;
  }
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
  if (navItem) { try { toc = navToc(await xmlOf(navItem.entry), navItem.path); if (toc) tocFrom = 'nav'; } catch (e) { if (!(e instanceof XmlError)) throw e; toc = null; } }
  if (!toc) {
    const ncxItem = byId.get(attr(spineEl, 'toc')) || items.find((x) => x.mediaType === NCX);
    if (ncxItem && ncxItem.entry) { try { toc = ncxToc(await xmlOf(ncxItem.entry), ncxItem.path); if (toc) tocFrom = 'ncx'; } catch (e) { if (!(e instanceof XmlError)) throw e; toc = null; } }
  }
  toc = toc ? cleanToc(toc, copied, counts, L) : [];
  if (tocFrom !== 'none' && !toc.length) tocFrom = 'empty';
  // the features this page carries over without having tried them in a reading app
  const notTested = [];
  if (fixed) notTested.push('fixed-layout');
  if (items.some((x) => x.overlay) || items.some((x) => x.mediaType === 'application/smil+xml')) notTested.push('media-overlays');
  if (kid(pkg, 'bindings')) notTested.push('bindings');
  if (kid(pkg, 'collection')) notTested.push('collections');
  // the same file chosen twice: the ZIP's size and the CRC-32 of every entry
  let h = 0;
  for (const n of zip.names) { const e = zip.entries.get(n.toLowerCase()); if (e) h = (Math.imul(h, 31) + e.crc + e.usize) >>> 0; }
  const key = `${src.size}:${zip.names.length}:${h}`;
  return { version, epub2: /^2\./.test(version), opf, title, authors, language, items, spine, toc, tocFrom, cover, fixed, rendition, ppd, media, counts, notTested, key, entries: zip.entries };
}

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
    chapters: b.spine.length, toc: b.toc, tocFrom: b.tocFrom, hasCover: !!b.cover, picture, pictureOver: !!(withCover && b.cover && b.cover.entry && b.cover.entry.usize > L.cover), fixed: b.fixed, counts: b.counts, notTested: b.notTested, key: b.key,
    files: b.items.filter((x) => x.keep && x.path).length, unpacked: b.items.filter((x) => x.keep && x.entry).reduce((a, x) => a + x.entry.usize, 0),
    firstPath: (b.spine.find((s) => s.linear) || b.spine[0] || {}).item?.path || null,
  };
}
