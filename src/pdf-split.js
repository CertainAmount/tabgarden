// Split PDF's work on the file, for every way of splitting: opening it, reading its bookmarks, and making one new PDF of
// some of its pages (src/pdf-size-split.js, the split by size, makes its parts with the same makeFile). No DOM here: the page
// runs it in a worker (src/pdf-split-worker.js) and the Node tests run the same code (tests/split-pdf-ways.mjs). L is the
// pdf-lib module (passed in).
//
// What a new file holds: its pages, copied by copyPagesClean (src/pdf-pages.js: nothing of the pages left out comes along),
// and what the document says about all its pages, where that still means something for some of them:
//   carried  document information (title, author, …; not Producer and ModDate, which name this save, nor GTS_…, a promise
//            about printing that a part need not keep), language,
//            page labels ("iv", "A-3": each page keeps its own), layer settings (src/pdf-used.js), viewer preferences,
//            page layout, the base address of relative web links
//   said     bookmarks, named places, attached files that no copied page holds, the form, tags, signatures, the view to open
//            with, actions of the document, XMP metadata, output intents, article threads, and every catalog entry this file
//            does not know: counted in the original (leftOf) and said on the page (src/split-plan.js leftLines), only when
//            the original has them
import { copyPagesClean, dropUnreachable, destinations, isTooDeep } from './pdf-pages.js';
import { fileStem, oneLine } from './safe-out.js';

// The largest file opened (1 MB = 1,000,000 bytes). A browser keeps one piece of memory of about 2 GB at most
export const MAX_BYTES = 2000000000;

// A refusal, said in words on the page: code 'empty', 'too-large' (info.limit), 'encrypted', 'damaged' (info.detail: the
// library's message), 'no-pages', 'memory' (out of memory), 'deep' (its objects point on in a chain too long to follow:
// pdf-pages.js isTooDeep); the split by size adds its own (src/pdf-size-split.js)
export class SplitError extends Error {
  constructor(code, info = {}) { super(`${code}${info.detail ? ': ' + info.detail : ''}`); this.name = 'SplitError'; this.code = code; this.info = info; }
}
const isMemory = (e) => /allocation failed|Invalid array length|out of memory|Invalid typed array length|Array buffer allocation/i.test(String((e && e.message) || e));
const refuse = (e) => (e instanceof SplitError ? e : new SplitError(isMemory(e) ? 'memory' : isTooDeep(e) ? 'deep' : 'damaged', { detail: String((e && e.message) || e).slice(0, 300) }));

// ---------- opening ----------
// openPdf(L, bytes, { onRead }) -> { src, pages, size }, or SplitError. onRead(done, total): bytes read so far, about four
// times a second (pdf-lib's parser gives the thread back every 1,500 objects). These are the steps of PDFDocument.load,
// written out so that the place of the parser can be read; the document information is left as the file has it.
export async function openPdf(L, bytes, { onRead = null } = {}) {
  if (!bytes || !bytes.length) throw new SplitError('empty');
  if (bytes.length > MAX_BYTES) throw new SplitError('too-large', { limit: MAX_BYTES, size: bytes.length });
  let src, timer = 0;
  try {
    const parser = L.PDFParser.forBytesWithOptions(bytes, L.ParseSpeeds.Fast, false, false);
    if (onRead) { onRead(0, bytes.length); timer = setInterval(() => onRead(Math.min(parser.bytes.offset(), bytes.length), bytes.length), 250); }
    src = new L.PDFDocument(await parser.parseDocument(), false, false);
    src.getPages();
  } catch (e) {
    if ((e && e.name) === 'EncryptedPDFError' || /is encrypted/i.test(String(e && e.message))) throw new SplitError('encrypted');
    throw refuse(e);
  } finally { clearInterval(timer); }
  const pages = src.getPageCount();
  if (!pages) throw new SplitError('no-pages');
  return { src, pages, size: bytes.length };
}

// ---------- reading the document ----------
// a text string (7.9.2.2): UTF-16 or PDFDocEncoding as pdf-lib reads it, or UTF-8 with its mark (PDF 2.0)
export function textOf(L, v) {
  if (!(v instanceof L.PDFString || v instanceof L.PDFHexString)) return '';
  const b = v.asBytes();
  return b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? new TextDecoder().decode(b) : v.decodeText();
}
const dictAt = (L, d, k) => { const v = d && d.lookup(L.PDFName.of(k)); return v instanceof L.PDFDict ? v : v instanceof L.PDFStream ? v.dict : null; };
const arrayAt = (L, d, k) => { const v = d && d.lookup(L.PDFName.of(k)); return v instanceof L.PDFArray ? v : null; };
const named = (L, d, k) => { const v = d && d.lookup(L.PDFName.of(k)); return v instanceof L.PDFName ? v.decodeText() : null; };
// Every walk below takes each object once, by a list of what it has seen, not down to some depth: a node that names itself
// twice has two ways on at every step, so 50 levels of it have no end (review 2026-12-24).
// the entries of a name or number tree in order: visit(key object, value object)
function tree(L, root, leaf, visit) {
  const seen = new Set(), todo = [root], once = (x) => !!x && !seen.has(x) && !!seen.add(x);
  while (todo.length) {
    const d = todo.pop();
    if (!(d instanceof L.PDFDict) || !once(d)) continue;
    const a = arrayAt(L, d, leaf), kids = arrayAt(L, d, 'Kids');
    if (once(a)) for (let i = 0; i + 1 < a.size(); i += 2) visit(a.lookup(i), a.lookup(i + 1));
    if (once(kids)) for (let i = kids.size() - 1; i >= 0; i--) todo.push(kids.lookup(i));
  }
}

// The bookmarks: { count: all of them, level: which level `list` is (1: the top; the next one down as long as a level has
// one bookmark only, such as the book's title over its chapters), over: the titles of those single ones,
// list: [{ title, stem: the title as part of a file name, page: from 0, null when it leads to no page of this file,
// low: true when it points below the first quarter of its page }] }. A bookmark that leads nowhere itself (a heading over
// others) has the page of the first one under it that does.
const MAX_UNDER = 200000; // bookmarks looked at under headings, for all headings of a file together
export function bookmarksOf(L, doc) {
  const { src } = doc, { PDFDict, PDFArray, PDFName, PDFRef, PDFNumber } = L, N = (s) => PDFName.of(s);
  const root = dictAt(L, src.catalog, 'Outlines'), none = { count: 0, level: 1, over: [], list: [] };
  if (!root) return none;
  const pages = src.getPages(), at = new Map(pages.map((p, i) => [p.ref, i])), find = destinations(L, src);
  const level = (parent) => { const out = [], seen = new Set(); for (let d = dictAt(L, parent, 'First'); d && !seen.has(d); d = dictAt(L, d, 'Next')) { seen.add(d); out.push(d); } return out; };
  const target = (d) => {
    const act = dictAt(L, d, 'A');
    let v = d.lookup(N('Dest'));
    if (v === undefined && act && named(L, act, 'S') === 'GoTo') v = act.lookup(N('D'));
    const a = v instanceof PDFArray ? v : v === undefined ? null : find(v);
    if (!(a instanceof PDFArray) || !a.size()) return null;
    const to = a.get(0), page = to instanceof PDFRef ? at.get(to) : to instanceof PDFNumber ? to.asNumber() : undefined;
    if (page === undefined || !pages[page]) return null;
    const kind = a.size() > 1 && a.lookup(1), y = a.lookup(kind === N('XYZ') ? 3 : kind === N('FitH') || kind === N('FitBH') ? 2 : kind === N('FitR') ? 5 : a.size());
    let low = false;
    if (y instanceof PDFNumber) { try { const b = pages[page].getCropBox(); low = !pages[page].getRotation().angle && y.asNumber() < b.y + b.height * 0.75; } catch { /* a page without a box: not said */ } }
    return { page, low };
  };
  const next = (d) => dictAt(L, d, 'Next'), first = (d) => dictAt(L, d, 'First');
  let under = 0;
  const where = (d) => {
    const own = target(d), seen = new Set([d]), todo = [first(d)];
    if (own) return own;
    while (todo.length && under < MAX_UNDER) {
      const x = todo.pop();
      if (!x || seen.has(x)) continue;
      seen.add(x); under++;
      const t = target(x);
      if (t) return t;
      todo.push(next(x), first(x)); // (what is under it comes before the one after it)
    }
    return { page: null, low: false };
  };
  let count = 0;
  { const seen = new Set([root]), todo = [first(root)]; while (todo.length) { const d = todo.pop(); if (!d || seen.has(d)) continue; seen.add(d); count++; todo.push(next(d), first(d)); } }
  const title = (d) => oneLine(textOf(L, d.lookup(N('Title')))).replace(/\s+/g, ' ').trim();
  let items = level(root), n = 1;
  const over = [];
  while (items.length === 1 && level(items[0]).length && over.length < 20) { over.push(title(items[0])); items = level(items[0]); n++; }
  return { count, level: n, over, list: items.map((d) => { const t = title(d); return { title: t, stem: fileStem(t.replace(/[\\/]/g, '-'), { fallback: 'untitled', maxChars: 60, maxBytes: 120 }), ...where(d) }; }) };
}

// The label of each page as { S, P, n } (its style, prefix and number in that style), null when the file has no labels;
// lost: true when it has them in a form that cannot be read
function labelsOf(L, doc) {
  const { src, pages } = doc, v = src.catalog.lookup(L.PDFName.of('PageLabels'));
  if (v === undefined) return { of: null, lost: false };
  const from = new Map();
  tree(L, v, 'Nums', (k, d) => { if (k instanceof L.PDFNumber && d instanceof L.PDFDict && !from.has(k.asNumber())) from.set(k.asNumber(), d); });
  if (!from.size) return { of: null, lost: true };
  const out = [];
  let d = null, start = 0;
  for (let i = 0; i < pages; i++) {
    if (from.has(i)) { d = from.get(i); start = i; }
    if (!d) { out.push({ S: 'D', P: '', n: i + 1 }); continue; } // (before the first range, which should be at page 1)
    const st = d.lookup(L.PDFName.of('St')), p = d.lookup(L.PDFName.of('P'));
    out.push({ S: named(L, d, 'S'), P: p, n: (st instanceof L.PDFNumber && st.asNumber() >= 1 ? st.asNumber() : 1) + i - start });
  }
  return { of: out, lost: false };
}

// Every entry of the catalog and its names, and what becomes of it here: 'carried', 'said' (counted by leftOf), or why it
// needs no word. An entry that is not in these lists is said by its name.
const CATALOG = {
  Type: 'the file\'s own frame', Pages: 'the file\'s own frame', Version: 'the new file has its own', Extensions: 'goes with Version',
  Lang: 'carried', PageLabels: 'carried', OCProperties: 'carried', ViewerPreferences: 'carried', PageLayout: 'carried', URI: 'carried',
  PageMode: 'which side panel opens: carried when the new file has what it shows; full screen: said', OpenAction: 'said: a view to open with, or an action',
  Outlines: 'said', AcroForm: 'said', StructTreeRoot: 'said', MarkInfo: 'goes with the tags', AA: 'said', Metadata: 'said', OutputIntents: 'said', Threads: 'said', AF: 'said', Perms: 'goes with the signatures', DSS: 'goes with the signatures',
  Dests: 'said; links on the pages are given their page directly', Names: 'see NAMES', PieceInfo: 'notes of the program that made the file to itself', SpiderInfo: 'where a web capture came from',
};
const NAMES = { Dests: 'as in the catalog', EmbeddedFiles: 'said', JavaScript: 'said' };

// What the document has that new files do not (counted once for a document; what depends on the pages is in makeFile)
function documentOf(L, doc) {
  if (doc.facts) return doc.facts;
  const { src } = doc, cat = src.catalog, N = (s) => L.PDFName.of(s), names = dictAt(L, cat, 'Names');
  const count = (d, leaf) => { let n = 0; if (d) tree(L, d, leaf, () => { n++; }); return n; };
  // attached files: each file's entry -> the streams that hold its bytes (a note on a page may have the same file)
  const files = new Map();
  const spec = (v) => { if (v instanceof L.PDFDict) { const ef = dictAt(L, v, 'EF'); files.set(v, ef ? ef.keys().map((k) => ef.lookup(k)).filter((x) => x instanceof L.PDFStream) : []); } };
  if (names) tree(L, dictAt(L, names, 'EmbeddedFiles'), 'Names', (k, v) => spec(v));
  const af = arrayAt(L, cat, 'AF'); if (af) for (let i = 0; i < af.size(); i++) spec(af.lookup(i));
  const open = dictAt(L, cat, 'OpenAction'), aa = dictAt(L, cat, 'AA'), goes = !!open && named(L, open, 'S') === 'GoTo', form = dictAt(L, cat, 'AcroForm'), old = dictAt(L, cat, 'Dests');
  const view = goes || named(L, cat, 'PageMode') === 'FullScreen' || !!arrayAt(L, cat, 'OpenAction') || !!named(L, cat, 'OpenAction') || !!textOf(L, cat.lookup(N('OpenAction')));
  // the fields of the form that hold a digital signature
  let signatures = 0;
  { const seen = new Set(), todo = [];
    const kids = (d, k) => { const a = arrayAt(L, d, k); if (a && !seen.has(a) && seen.add(a)) for (let i = 0; i < a.size(); i++) { const x = a.lookup(i); if (x instanceof L.PDFDict) todo.push(x); } };
    if (form) kids(form, 'Fields');
    while (todo.length) { const f = todo.pop(); if (seen.has(f)) continue; seen.add(f); if (named(L, f, 'FT') === 'Sig' && dictAt(L, f, 'V')) signatures++; kids(f, 'Kids'); } }
  const tags = dictAt(L, cat, 'StructTreeRoot'), labels = labelsOf(L, doc);
  const other = [...cat.keys().map((k) => k.decodeText()).filter((k) => !Object.hasOwn(CATALOG, k)), ...(names ? names.keys().map((k) => k.decodeText()).filter((k) => !Object.hasOwn(NAMES, k)) : [])];
  return (doc.facts = {
    labels: labels.of, files,
    redrawn: !!form && form.lookup(N('NeedAppearances')) === L.PDFBool.True, // the reader is to draw what the fields hold: their stored pictures may be old
    left: {
      bookmarks: bookmarksOf(L, doc).count, places: count(names && dictAt(L, names, 'Dests'), 'Names') + (old ? old.keys().length : 0), view, xfa: !!form && form.lookup(N('XFA')) !== undefined, tags: !!tags && tags.lookup(N('K')) !== undefined && !(tags.lookup(N('K')) instanceof L.PDFArray && !tags.lookup(N('K')).size()), signatures,
      actions: count(names && dictAt(L, names, 'JavaScript'), 'Names') + (open && !goes ? 1 : 0) + (aa ? aa.keys().length : 0),
      xmp: !!dictAt(L, cat, 'Metadata'), intents: !!arrayAt(L, cat, 'OutputIntents')?.size(), threads: arrayAt(L, cat, 'Threads') ? arrayAt(L, cat, 'Threads').size() : 0,
      labels: labels.lost, other: other.sort(),
    },
  });
}

// ---------- one new file ----------
// what a copy says for itself, added up over the files made (add(total, one))
export const nothing = () => ({ links: 0, buttons: 0, files: new Set(), fields: new Set(), bare: new Set(), cleared: new Set(), unsure: new Set(), hidden: new Set(), layers: false });
export function add(to, x) {
  to.links += x.links; to.buttons += x.buttons; to.layers ||= x.layers;
  for (const k of ['files', 'fields', 'bare', 'cleared', 'unsure', 'hidden']) for (const v of x[k]) to[k].add(v);
  return to;
}
// makeFile(L, doc, pages) -> { bytes, said }: a PDF of these pages (from 0, in this order), saved
export async function makeFile(L, doc, pages) {
  const { src } = doc, said = nothing();
  try {
    const d = await L.PDFDocument.create(), copied = await copyPagesClean(L, src, d, pages);
    for (const p of copied) d.addPage(p);
    carry(L, doc, d, pages);
    dropUnreachable(L, d);
    said.links = copied.links; said.buttons = copied.actions;
    for (const f of copied.cleared) said.cleared.add(f);
    for (const i of copied.unsure) said.unsure.add(i + 1);
    if (copied.layers) { for (const n of copied.layers.hidden) said.hidden.add(n); said.layers = copied.layers.lost; }
    fieldsOn(L, doc, pages, said);
    for (const [f, streams] of documentOf(L, doc).files) if (copied.reached.has(f) || streams.some((x) => copied.reached.has(x))) said.files.add(f);
    return { bytes: await d.save({ updateFieldAppearances: false, objectsPerTick: 1000 }), said };
  } catch (e) { throw refuse(e); }
}
// The form fields whose boxes are on these pages. bare: those that may show nothing, or something else than they hold, now that
// the form is gone: the field has a value and its box no picture of one; or the file leaves the drawing to the reader
// (/NeedAppearances) and the field has a value or a picture of one
function fieldsOn(L, doc, pages, said) {
  const { src } = doc, { redrawn } = documentOf(L, doc), all = src.getPages(), N = (s) => L.PDFName.of(s);
  const holds = (v) => !(v === undefined || v === N('Off') || ((v instanceof L.PDFString || v instanceof L.PDFHexString) && !textOf(L, v)) || (v instanceof L.PDFArray && !v.size()));
  for (const i of pages) {
    const an = all[i].node.Annots();
    if (an) for (let j = 0; j < an.size(); j++) {
      const w = an.lookup(j);
      if (!(w instanceof L.PDFDict) || w.get(N('Subtype')) !== N('Widget')) continue;
      let f = w, v, type;
      for (let x = w, at = new Set(); x && !at.has(x); x = dictAt(L, x, 'Parent')) { at.add(x); if (v === undefined) v = x.lookup(N('V')); type ||= named(L, x, 'FT'); if (f === x || !f.has(N('T'))) f = x; }
      if (type === 'Sig' && v !== undefined) continue; // (said as a signature)
      said.fields.add(f);
      const ap = dictAt(L, w, 'AP'), shows = type === 'Btn' ? !!ap : !!ap && drawsText(L, ap.lookup(N('N')));
      if (redrawn ? holds(v) || (type !== 'Btn' && shows) : holds(v) && !shows) said.bare.add(f);
    }
  }
}
// whether an appearance writes any text (a form of its own may hold it); one that cannot be read does not count as doing so
function drawsText(L, s) {
  if (!(s instanceof L.PDFStream)) return false;
  if (s.getContentsSize() > 20000) return true;
  try {
    const b = s instanceof L.PDFRawStream ? L.decodePDFRawStream(s).decode() : s.getUnencodedContents();
    return /['"]|(?:^|[^A-Za-z])(?:T[jJ]|Do)(?![A-Za-z*])/.test(new TextDecoder('latin1').decode(b));
  } catch { return false; }
}
// what goes along with any pages of the document
function carry(L, doc, d, pages) {
  const { src } = doc, from = src.catalog, to = d.catalog, N = (s) => L.PDFName.of(s), { labels } = documentOf(L, doc);
  const plain = (v) => (v instanceof L.PDFName || v instanceof L.PDFBool || v instanceof L.PDFNumber || v instanceof L.PDFString || v instanceof L.PDFHexString ? v.clone() : null);
  const take = (a, b, k) => { const v = plain(a.lookup(N(k))); if (v) b.set(N(k), v); };
  // document information: as the file has it. pdf-lib has put in Producer, ModDate, Creator and CreationDate: the last
  // two say who made the document and when, so they are the original's or none
  const info = d.getInfoDict(), old = src.context.trailerInfo.Info && src.context.lookup(src.context.trailerInfo.Info);
  for (const k of ['Creator', 'CreationDate']) info.delete(N(k));
  if (old instanceof L.PDFDict) for (const k of old.keys()) if (k !== N('Producer') && k !== N('ModDate') && !/^\/GTS_/.test(String(k))) { const v = plain(old.lookup(k)); if (v) info.set(k, v); }
  take(from, to, 'Lang'); take(from, to, 'PageLayout');
  const mode = named(L, from, 'PageMode');
  if (mode === 'UseThumbs' || (mode === 'UseOC' && to.has(N('OCProperties')))) take(from, to, 'PageMode');
  const base = dictAt(L, from, 'URI'); if (base && base.has(N('Base'))) { const u = d.context.obj({}); take(base, u, 'Base'); to.set(N('URI'), u); }
  const prefs = dictAt(L, from, 'ViewerPreferences');
  if (prefs) { const p = d.context.obj({}); for (const k of prefs.keys()) take(prefs, p, k.decodeText()); if (p.keys().length) to.set(N('ViewerPreferences'), p); } // (a list of pages to print, its one array, names pages of the original)
  if (labels) {
    const nums = [];
    let was = null;
    pages.forEach((i, at) => {
      const l = labels[i];
      if (!was || was.S !== l.S || String(was.P || '') !== String(l.P || '') || l.n !== was.n + 1) {
        const r = d.context.obj({}); // (a label without a style is its prefix alone)
        if (l.S) { r.set(N('S'), N(l.S)); if (l.n !== 1) r.set(N('St'), L.PDFNumber.of(l.n)); }
        const p = l.P ? plain(l.P) : null; if (p) r.set(N('P'), p);
        nums.push(L.PDFNumber.of(at), r);
      }
      was = l;
    });
    to.set(N('PageLabels'), d.context.obj({ Nums: nums }));
  }
}
// leftOf(L, doc, said) -> everything there is to say about the files made, as counts and lists (src/split-plan.js says them)
export function leftOf(L, doc, said) {
  const { left } = documentOf(L, doc), sorted = (s) => [...s].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { bookmarks: left.bookmarks, places: left.places, view: left.view, files: documentOf(L, doc).files.size - said.files.size, xfa: left.xfa, tags: left.tags, signatures: left.signatures, actions: left.actions, xmp: left.xmp, intents: left.intents, threads: left.threads, labels: left.labels, other: left.other,
    links: said.links, buttons: said.buttons, fields: said.fields.size - said.bare.size, bare: said.bare.size, cleared: [...said.cleared], unsure: [...said.unsure].sort((a, b) => a - b), hidden: sorted(said.hidden), layers: said.layers };
}

// splitFiles(L, doc, files, { onStart, onFile }) -> leftOf(): one new PDF for each list of pages (from 0) in files.
// onStart(k, files.length, pages in it) before each; onFile(k, bytes) hands it over (nothing is kept here)
export async function splitFiles(L, doc, files, { onStart = null, onFile }) {
  const said = nothing();
  for (const [k, pages] of files.entries()) {
    if (onStart) onStart(k, files.length, pages.length);
    const f = await makeFile(L, doc, pages);
    add(said, f.said);
    onFile(k, f.bytes);
  }
  return leftOf(L, doc, said);
}
