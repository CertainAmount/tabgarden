// Word Comments to Excel: reads the review comments of a WordprocessingML document (.docx, .docm, .dotx, .dotm).
// No DOM here: the page's worker (src/word-comments-worker.js) and the Node tests (tests/word-comments.mjs) use it.
// The ZIP and XML readers are a copy of the docx engine's (src/docx/, bets/webtools/engines/docx/src, unchanged).
// Written from the published specifications:
//   ECMA-376 Part 1, 17.13.4 (w:comment with w:id, w:author, w:date, w:initials; w:commentRangeStart,
//   w:commentRangeEnd, w:commentReference), 17.13.5 (w:ins, w:del, w:moveFrom, w:moveTo), 17.3.3.13
//   (w:lastRenderedPageBreak), 17.3.3.1 (w:br), 17.3.1.23 (pageBreakBefore), 17.3.1.20 (outlineLvl), 17.6.22 (section
//   type), 17.7 (styles, basedOn), 22.2.2.18 (Pages in docProps/app.xml); Part 2, 6.2.5 (no DTD); Part 3 (AlternateContent).
//   [MS-DOCX]: commentsExtended (w15:commentEx paraId, paraIdParent, done), commentsIds (w16cid:commentId paraId,
//   durableId), commentsExtensible (w16cex:commentExtensible durableId, dateUtc).
//   [MS-OFFCRYPTO] and [MS-CFB]: only the stream names, to say what an encrypted or a .doc file is.
// open(bytes) never throws: a damaged or hostile file ends in { error: { code, ... } }.
import { openZip, DocxError } from './docx/zip.js';
import { parseXml, resolveAlternates, kid, kids, attr } from './docx/xml.js';

export const LIMITS = {
  file: 256 << 20, // the file itself
  comments: 200000, // comments in one file
  anchor: 32767, // characters kept of one commented passage (an Excel cell holds 32,767)
  heading: 200, // characters kept of one heading in Heading path
};

// ---------- what a file is, from its first bytes (as the docx engine's detect) ----------
const CFB = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
function utf16Has(b, word) { // a stream name in a compound file directory (UTF-16LE)
  const w = []; for (const ch of word) w.push(ch.charCodeAt(0), 0);
  const first = w[0];
  outer: for (let i = b.indexOf(first); i >= 0 && i + w.length <= b.length; i = b.indexOf(first, i + 1)) { for (let j = 1; j < w.length; j++) if (b[i + j] !== w[j]) continue outer; return true; }
  return false;
}
export function detect(b) {
  if (!b.length) return 'empty';
  if (b.length >= 8 && CFB.every((v, i) => b[i] === v)) {
    if (utf16Has(b, 'EncryptedPackage') || utf16Has(b, 'EncryptionInfo')) return 'encrypted';
    if (utf16Has(b, 'WordDocument')) return 'doc';
    return 'cfb-other';
  }
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5) && (b[3] === 4 || b[3] === 6)) return 'zip';
  const head = String.fromCharCode(...b.subarray(0, 64));
  if (head.startsWith('{\\rtf')) return 'rtf';
  if (/^(\xef\xbb\xbf)?\s*</.test(head)) return 'xml';
  return 'other';
}

// ---------- the package ----------
const REL = (t) => t.slice(t.lastIndexOf('/') + 1);
const partDir = (name) => { const i = name.lastIndexOf('/'); return i < 0 ? '' : name.slice(0, i + 1); };
function resolveTarget(source, target) {
  let t = String(target || '').split('#')[0];
  try { t = decodeURIComponent(t); } catch { /* as written */ }
  const parts = (t.startsWith('/') ? t.slice(1) : partDir(source) + t).split('/');
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p !== '.' && p !== '') out.push(p); }
  return out.join('/');
}
async function relsOf(zip, part) {
  const dir = partDir(part), e = zip.get(dir + '_rels/' + part.slice(dir.length) + '.rels');
  const list = [];
  if (!e) return list;
  const root = await parseXml(await zip.read(e));
  for (const r of kids(root, 'pr:Relationship')) {
    if (attr(r, 'TargetMode') === 'External') continue;
    list.push({ id: attr(r, 'Id'), type: REL(attr(r, 'Type') || ''), part: resolveTarget(part, attr(r, 'Target')) });
  }
  return list;
}
async function partXml(zip, name) {
  const e = name && zip.get(name);
  if (!e) return null;
  const root = await parseXml(await zip.read(e));
  resolveAlternates(root);
  return root;
}
// an attribute by its local name, whatever namespace prefix it got (the parts of [MS-DOCX] use namespaces the XML
// reader gives numbered prefixes)
const local = (x, name) => { if (!x) return null; for (const k in x.a) if (k === name || k.endsWith(':' + name)) return x.a[k]; return null; };
const localIs = (x, name) => typeof x !== 'string' && (x.n === name || x.n.endsWith(':' + name));
const onOff = (x) => !!x && !['0', 'false', 'off'].includes(String(attr(x, 'w:val') ?? 'true').toLowerCase());

// ---------- text of a comment ----------
// Paragraphs are joined with a line break; a paragraph in a list (w:numPr with a numId other than 0) starts with "• "
// (list numbers are not worked out; bullets: false leaves the mark out, for heading text); w:tab is a tab, w:br and
// w:cr a line break; deleted and moved-away text is left out; field instructions are left out (their results are text
// like any other); the annotation mark is left out. A table gives one line per row, its cells joined by a tab (line
// breaks inside a cell become spaces). A picture is "[picture]", or "[picture: <its description>]" when wp:docPr has
// one (Part 1, 20.4.2.5); a VML picture "[picture]", an embedded object "[object]"; equation text (m:t) is kept;
// symbol characters (w:sym) are left out. info counts what was replaced or left out: { objects, symbols }.
const SKIP = new Set(['w:del', 'w:moveFrom', 'w:instrText', 'w:delInstrText', 'w:pPr', 'w:rPr', 'w:annotationRef', 'w:footnoteReference', 'w:endnoteReference', 'w:commentReference', 'w:fldData']);
function listItem(p) { const n = kid(kid(p, 'w:pPr'), 'w:numPr'); const id = attr(kid(n, 'w:numId'), 'w:val'); return !!n && id !== '0'; }
function storyText(el, info = { objects: 0, symbols: 0 }, bullets = true) {
  const paras = [];
  let cur = null;
  const walk = (x) => {
    for (const c of x.k) {
      if (typeof c === 'string') { if ((x.n === 'w:t' || x.n === 'm:t') && cur) cur.s += c; continue; }
      if (SKIP.has(c.n)) continue;
      if (c.n === 'w:p') { const prev = cur; cur = { s: bullets && listItem(c) ? '• ' : '' }; walk(c); paras.push(cur.s); cur = prev; continue; }
      if (c.n === 'w:tbl') {
        for (const tr of kids(c, 'w:tr')) paras.push(kids(tr, 'w:tc').map((tc) => storyText(tc, info, bullets).replace(/\n/g, ' ')).join('\t'));
        continue;
      }
      if (!cur) { walk(c); continue; }
      if (c.n === 'w:tab') cur.s += '\t';
      else if (c.n === 'w:br' || c.n === 'w:cr') cur.s += '\n';
      else if (c.n === 'w:noBreakHyphen') cur.s += '-';
      else if (c.n === 'w:drawing') { const d = findDocPr(c); const alt = d ? (attr(d, 'descr') || attr(d, 'title') || '').replace(/\s+/g, ' ').trim() : ''; cur.s += alt ? `[picture: ${alt}]` : '[picture]'; info.objects++; }
      else if (c.n === 'w:pict') { cur.s += '[picture]'; info.objects++; }
      else if (c.n === 'w:object') { cur.s += '[object]'; info.objects++; }
      else if (c.n === 'w:sym') info.symbols++;
      else walk(c);
    }
  };
  walk({ n: '#', k: [el] });
  return paras.join('\n');
}
function findDocPr(x) { for (const y of x.k) if (typeof y !== 'string') { if (y.n === 'wp:docPr') return y; const z = findDocPr(y); if (z) return z; } return null; }

// line ends taken off both ends (what s.replace(/^\n+|\n+$/g, '') gives; the second pattern looked from each line end of a
// run that does not end the text to the end of the run: time in the square of it)
export function trimLines(s) {
  let a = 0, b = s.length;
  while (a < b && s[a] === '\n') a++;
  while (b > a && s[b - 1] === '\n') b--;
  return s.slice(a, b);
}
// ---------- dates ----------
// xsd:dateTime as Word writes it. The value is kept as written (no time zone is applied): text "2026-12-01 09:30:00"
// (with the zone suffix when the file gives one other than Z; "2026-12-01" when it has no time), and the Excel date
// number of that wall-clock time (used for the UTC column only).
export function dateOf(s) {
  // (2026-12-09) on the text without white space at its ends: the same groups as
  // /^\s*(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?\s*$/, which looked at a long run of white space
  // after the date from each of its places
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(String(s || '').trim());
  if (!m) return null;
  const [y, mo, d, h = 0, mi = 0, se = 0] = m.slice(1, 7).map((v) => (v === undefined ? undefined : Number(v)));
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 60 || y < 1900 || y > 9999) return null;
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const zone = m[7] && m[7] !== 'Z' ? ' ' + m[7] : '';
  const ms = Date.UTC(y, mo - 1, d, h, mi, Math.min(se, 59));
  const time = m[4] !== undefined; // a date without a time is shown without one
  return { text: `${pad(y, 4)}-${pad(mo)}-${pad(d)}${time ? ` ${pad(h)}:${pad(mi)}:${pad(Math.min(se, 59))}` : ''}${zone}`, serial: ms / 86400000 + 25569, time };
}

// A built-in heading style without an outline level of its own: styleId Heading1 to Heading9 or name "heading 1" to
// "heading 9" (the names Word gives its built-in heading styles; the clause that lists them was not re-read [CHECK])
// counts as level 0 to 8.
function builtin(s) {
  const m = /^Heading([1-9])$/.exec(attr(s, 'w:styleId') || '') || /^heading ([1-9])$/i.exec(attr(kid(s, 'w:name'), 'w:val') || '');
  return m ? Number(m[1]) - 1 : null;
}
// outline level 0-8 = a heading level; 9, a missing or another value = body text
const lvl = (o) => { const v = attr(o, 'w:val'); return v != null && /^[0-8]$/.test(v.trim()) ? Number(v) : null; };
// ---------- headings: outline level from the paragraph or its style chain (17.3.1.20, 17.7.4.3 basedOn) ----------
function headingLevels(styles) {
  const by = new Map();
  for (const s of kids(styles, 'w:style')) if (attr(s, 'w:type') === 'paragraph' || attr(s, 'w:type') == null) by.set(attr(s, 'w:styleId'), s);
  const memo = new Map();
  const level = (id, seen = 0) => {
    if (id == null || seen > 50) return null;
    if (memo.has(id)) return memo.get(id);
    const s = by.get(id); let v = null;
    if (s) {
      const o = kid(kid(s, 'w:pPr'), 'w:outlineLvl');
      const b = builtin(s);
      v = o ? lvl(o) : b != null ? b : level(attr(kid(s, 'w:basedOn'), 'w:val'), seen + 1);
    }
    memo.set(id, v);
    return v;
  };
  return level;
}

// ---------- reading ----------
export async function open(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  try {
    if (bytes.length > LIMITS.file) return { error: { code: 'too-big', limit: LIMITS.file } };
    const kind = detect(bytes);
    if (kind !== 'zip') return { error: { code: kind } };
    return await read(bytes);
  } catch (e) {
    if (e instanceof DocxError) return { error: { code: e.code, ...e.info } };
    if (e instanceof RangeError) return { error: { code: 'too-big' } }; // out of memory or a string too long
    return { error: { code: 'damaged', why: String(e && e.message || e).slice(0, 200) } };
  }
}

async function read(bytes) {
  const zip = openZip(bytes);
  const pkg = await relsOf(zip, '');
  const mainRel = pkg.find((r) => r.type === 'officeDocument');
  if (!mainRel || !zip.get(mainRel.part)) {
    if (zip.get('xl/workbook.xml')) return { error: { code: 'xlsx' } };
    if (zip.get('ppt/presentation.xml')) return { error: { code: 'pptx' } };
    if (zip.get('content.xml') && zip.get('mimetype')) return { error: { code: 'odf' } };
    return { error: { code: 'not-word' } };
  }
  const main = mainRel.part;
  const doc = await partXml(zip, main);
  if (!doc || !localIs(doc, 'document') || doc.n !== 'w:document') return { error: { code: 'not-word' } };
  const rels = await relsOf(zip, main);
  const relPart = (type) => (rels.find((r) => r.type === type) || {}).part;
  // Pages Word stored when it last saved (22.2.2.18)
  let stored = null;
  const appRel = pkg.find((r) => r.type === 'extended-properties');
  const app = appRel ? await partXml(zip, appRel.part).catch(() => null) : null;
  if (app) { const p = kid(app, 'ep:Pages'); const t = p ? p.k.join('').trim() : ''; if (/^\d{1,7}$/.test(t)) stored = Number(t); }

  // comments part and the [MS-DOCX] parts
  const cRoot = await partXml(zip, relPart('comments'));
  const all = cRoot ? kids(cRoot, 'w:comment') : [];
  if (all.length > LIMITS.comments) return { error: { code: 'too-many', limit: LIMITS.comments } };
  const ext = new Map(), ids = new Map(), utc = new Map(), placeholder = new Set();
  const xRoot = await partXml(zip, relPart('commentsExtended'));
  if (xRoot) for (const c of xRoot.k) if (localIs(c, 'commentEx')) { const p = local(c, 'paraId'); if (p) ext.set(p.toUpperCase(), { parent: (local(c, 'paraIdParent') || '').toUpperCase() || null, done: ['1', 'true', 'on'].includes(String(local(c, 'done') || '').toLowerCase()) }); }
  const iRoot = await partXml(zip, relPart('commentsIds'));
  if (iRoot) for (const c of iRoot.k) if (localIs(c, 'commentId')) { const p = local(c, 'paraId'), d = local(c, 'durableId'); if (p && d) ids.set(p.toUpperCase(), d.toUpperCase()); }
  const uRoot = await partXml(zip, relPart('commentsExtensible'));
  if (uRoot) for (const c of uRoot.k) if (localIs(c, 'commentExtensible')) { const d = local(c, 'durableId'), u = local(c, 'dateUtc'); if (d && u) utc.set(d.toUpperCase(), u); if (d && ['1', 'true', 'on'].includes(String(local(c, 'intelligentPlaceholder') || '').toLowerCase())) placeholder.add(d.toUpperCase()); }

  const comments = all.map((c, i) => {
    const paraIds = [];
    const walkIds = (x) => { for (const y of x.k) if (typeof y !== 'string') { if (y.n === 'w:p') { const p = attr(y, 'w14:paraId'); if (p) paraIds.push(p.toUpperCase()); } walkIds(y); } };
    walkIds(c);
    let px = null, key = null;
    for (let j = paraIds.length - 1; j >= 0; j--) if (ext.has(paraIds[j])) { key = paraIds[j]; px = ext.get(key); break; }
    if (!key && paraIds.length) key = paraIds[paraIds.length - 1];
    const durable = key ? ids.get(key) : null;
    const u = durable ? dateOf(utc.get(durable)) : null;
    const info = { objects: 0, symbols: 0 };
    return { i, id: attr(c, 'w:id'), author: attr(c, 'w:author') ?? '', initials: attr(c, 'w:initials') ?? '', date: dateOf(attr(c, 'w:date')), dateRaw: attr(c, 'w:date') ?? '', dateUtc: u, text: storyText(c, info), info, placeholder: !!durable && placeholder.has(durable), key, ext: px, at: null, anchor: '', anchorCut: false, deletedInAnchor: false, insertedInAnchor: false, onDeleted: false, ranged: false, referenced: false };
  });
  const byId = new Map();
  let duplicateIds = 0;
  for (const c of comments) { if (byId.has(c.id)) { byId.get(c.id).push(c); duplicateIds++; } else byId.set(c.id, [c]); }

  // ---------- the stories: where each comment is anchored and the passage it covers ----------
  const level = headingLevels(await partXml(zip, relPart('styles')).catch(() => null));
  const orphan = new Set(); // ids marked in the document with no comment of that id
  const seenStart = new Set();
  let order = 0;
  // page estimate (body only): as research/word-comments-to-excel/pages.py
  const pg = { page: 1, content: false, afterHard: false, marks: 0 };
  const mark = () => { pg.marks++; if (pg.content && !pg.afterHard) { pg.page++; pg.content = false; } };
  const hard = () => { if (pg.content) pg.page++; pg.content = false; pg.afterHard = true; };
  const shown = () => { pg.content = true; pg.afterHard = false; };
  let para = 0; const heads = [];
  const lastSect = kid(kid(doc, 'w:body'), 'w:sectPr');

  const place = (ctx) => ({ story: ctx.story, where: ctx.box ? 'box' : ctx.cell ? 'table' : ctx.story, para: ctx.story === 'body' && !ctx.box ? para : null, page: ctx.story === 'body' && !ctx.box ? pg.page : null, heading: ctx.story === 'body' ? heads.filter((h) => h != null).join(' > ') : '' });
  const anchorAt = (id, ctx, how) => {
    const list = byId.get(id);
    if (!list) { orphan.add(id); return; }
    for (const c of list) {
      if (how === 'start') c.ranged = true; else c.referenced = true;
      if (ctx.del && how === 'ref') c.onDeleted = true;
      if (!c.at) { c.at = place(ctx); c.order = order++; }
    }
  };
  // The text of the story being walked is kept once, as pieces with their start offsets; a range keeps its start and
  // end offsets and the passage is cut out when the story ends, so overlapping or unclosed ranges cost no copies.
  let pieces = [], starts = [], pos = 0, delSeen = 0, insSeen = 0;
  const ranges = new Map(); // id -> { from, del, ins } while open
  const done = []; // [comment, from, to, del, ins] of this story
  const add = (s, ctx) => {
    if (ctx.del) { delSeen++; return; }
    if (ctx.ins) insSeen++;
    if (!s) return;
    pieces.push(s); starts.push(pos); pos += s.length;
  };
  const slice = (from, to) => {
    if (to <= from) return '';
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= from) lo = m; else hi = m - 1; }
    let out = '';
    for (let k = lo; k < pieces.length && starts[k] < to; k++) out += pieces[k].slice(Math.max(0, from - starts[k]), to - starts[k]);
    return out;
  };
  const openRange = (id) => { if (byId.has(id) && !ranges.has(id) && !seenStart.has(id)) { seenStart.add(id); ranges.set(id, { from: pos, del: delSeen, ins: insSeen }); } };
  const closeRange = (id) => { const r = ranges.get(id); if (!r) return; ranges.delete(id); for (const c of byId.get(id)) done.push([c, r.from, pos, r.del !== delSeen, r.ins !== insSeen]); };
  const endStory = () => {
    for (const id of [...ranges.keys()]) closeRange(id);
    for (const [c, from, to, del, ins] of done) {
      const cut = to - from > LIMITS.anchor;
      c.anchor = slice(from, cut ? from + LIMITS.anchor : to);
      c.anchorCut = cut; c.deletedInAnchor = del; c.insertedInAnchor = ins;
    }
    pieces = []; starts = []; pos = 0; done.length = 0;
  };
  const PAGE_SHOWN = new Set(['w:drawing', 'w:pict', 'w:sym', 'w:object', 'w:tab']);
  const hasMark = (x) => { for (const y of x.k) if (typeof y !== 'string' && y.n !== 'w:txbxContent' && (y.n === 'w:lastRenderedPageBreak' || hasMark(y))) return true; return false; };
  const walk = (x, ctx) => {
    for (const c of x.k) {
      if (typeof c === 'string') { if (x.n === 'w:t' || x.n === 'w:delText') { add(c, x.n === 'w:delText' ? { del: true } : ctx); if (ctx.pages && x.n === 'w:t' && c.trim()) shown(); } continue; }
      const n = c.n;
      if (n === 'w:pPr' || n === 'w:rPr' || n === 'w:instrText' || n === 'w:delInstrText') continue;
      if (n === 'w:commentRangeStart') { const id = attr(c, 'w:id'); anchorAt(id, ctx, 'start'); openRange(id); continue; }
      if (n === 'w:commentRangeEnd') { closeRange(attr(c, 'w:id')); continue; }
      if (n === 'w:commentReference') { anchorAt(attr(c, 'w:id'), ctx, 'ref'); continue; }
      if (n === 'w:txbxContent') { walk(c, { ...ctx, box: true, pages: false }); continue; }
      if (n === 'w:del' || n === 'w:moveFrom') { walk(c, { ...ctx, del: true }); continue; }
      if (n === 'w:ins' || n === 'w:moveTo') { walk(c, { ...ctx, ins: true }); continue; }
      if (n === 'w:tr' && ctx.pages && !ctx.cell) { if (hasMark(c)) mark(); walk(c, { ...ctx, cell: true, rowDone: true }); continue; }
      if (n === 'w:tc') { walk(c, { ...ctx, cell: true }); continue; }
      if (n === 'w:p') { paragraph(c, ctx); continue; }
      if (n === 'w:lastRenderedPageBreak') { if (ctx.pages && !ctx.rowDone) mark(); continue; }
      if (n === 'w:br') { if (ctx.pages && attr(c, 'w:type') === 'page') hard(); add('\n', ctx); continue; }
      if (n === 'w:cr') { add('\n', ctx); continue; }
      if (n === 'w:tab') { if (ctx.pages) shown(); add('\t', ctx); continue; }
      if (n === 'w:noBreakHyphen') { add('-', ctx); continue; }
      if (ctx.pages && PAGE_SHOWN.has(n)) shown();
      walk(c, ctx);
    }
  };
  const paragraph = (p, ctx) => {
    const ppr = kid(p, 'w:pPr');
    const body = ctx.story === 'body' && !ctx.box;
    if (body) {
      para++;
      const lv = ppr && kid(ppr, 'w:outlineLvl') ? lvl(kid(ppr, 'w:outlineLvl')) : level(attr(kid(ppr, 'w:pStyle'), 'w:val'));
      if (Number.isInteger(lv) && lv >= 0 && lv <= 8) {
        const t = storyText(p, undefined, false).replace(/\s+/g, ' ').trim(); /* no list mark in a heading path */
        if (t) { heads.length = Math.min(heads.length, lv); while (heads.length < lv) heads.push(null); heads.push(t.length > LIMITS.heading ? t.slice(0, LIMITS.heading) + '…' : t); }
      }
    }
    if (ctx.pages && onOff(kid(ppr, 'w:pageBreakBefore'))) hard();
    walk(p, ctx);
    add('\n', ctx);
    const s = kid(ppr, 'w:sectPr');
    if (ctx.pages && s && s !== lastSect) { const t = attr(kid(s, 'w:type'), 'w:val'); if (t == null || t === 'nextPage' || t === 'oddPage' || t === 'evenPage') hard(); }
  };
  const docBody = kid(doc, 'w:body');
  if (docBody) walk(docBody, { story: 'body', pages: true });
  endStory();
  const others = [];
  for (const r of rels) if (r.type === 'footnotes' || r.type === 'endnotes') others.push([r.type.slice(0, -1), r.part]);
  for (const r of rels) if (r.type === 'header' || r.type === 'footer') others.push([r.type, r.part]);
  others.sort((a, b) => ['footnote', 'endnote', 'header', 'footer'].indexOf(a[0]) - ['footnote', 'endnote', 'header', 'footer'].indexOf(b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const walked = new Set();
  for (const [story, part] of others) {
    if (walked.has(part)) continue; walked.add(part);
    const root = await partXml(zip, part).catch(() => null);
    if (root) walk(root, { story, pages: false });
    endStory();
  }

  // ---------- pages ----------
  const counted = pg.page;
  // Page is given only when the count can be checked against Word's: page marks and the count they give = the count
  // Word stored, or a stored count of 1 and a count of 1 (with or without marks). Otherwise the column stays empty and
  // the reason is said: 'mismatch' (the count differs from Word's), 'no-count' (marks, but no stored count to check
  // them against), 'no-marks' (no marks, and Word stored no count or more than one page).
  const pageMode = (pg.marks > 0 && stored != null && counted === stored) || (stored === 1 && counted === 1) ? 'estimated'
    : stored != null && counted !== stored && (pg.marks > 0 || stored === 1) ? 'mismatch' : pg.marks > 0 ? 'no-count' : 'no-marks';

  // ---------- replies (paraIdParent), depth, resolved ----------
  const byKey = new Map();
  for (const c of comments) if (c.key && !byKey.has(c.key)) byKey.set(c.key, c);
  let cycles = 0;
  for (const c of comments) {
    c.parent = c.ext && c.ext.parent ? byKey.get(c.ext.parent) || null : null;
    if (c.parent === c) c.parent = null;
    c.missingParent = !!(c.ext && c.ext.parent && !c.parent);
  }
  // depth: walking up from each comment in the order of the comments part; the first comment met twice on one walk
  // (a loop of replies) loses its parent and counts as a comment of its own. Each comment is settled once.
  const depth = new Map();
  for (const c of comments) {
    for (;;) {
      const path = [], on = new Set();
      let r = c;
      while (r && !depth.has(r) && !on.has(r)) { on.add(r); path.push(r); r = r.parent; }
      if (r && on.has(r)) { cycles++; r.parent = null; r.loop = true; continue; }
      for (let k = path.length - 1; k >= 0; k--) {
        const x = path[k];
        if (x.parent) { depth.set(x, depth.get(x.parent) + 1); x.root = x.parent.root; } else { depth.set(x, 0); x.root = x; }
      }
      break;
    }
    c.depth = depth.get(c);
  }
  // order: where each comment is first anchored, in reading order; comments anchored nowhere after them, in the order
  // of the comments part
  const sorted = comments.slice().sort((a, b) => (a.at ? 0 : 1) - (b.at ? 0 : 1) || (a.at ? a.order - b.order : a.i - b.i));
  sorted.forEach((c, k) => { c.no = k + 1; });
  const out = sorted.map((c) => {
    const flags = [];
    if (!c.at) flags.push('not-in-document');
    else if (!c.ranged) flags.push('no-range');
    if (c.onDeleted) flags.push('on-deleted');
    if (c.deletedInAnchor) flags.push('deleted-text');
    if (c.insertedInAnchor) flags.push('inserted-text');
    if (c.anchorCut) flags.push('anchor-cut');
    if ((byId.get(c.id) || []).length > 1) flags.push('duplicate-id');
    if (!c.author.trim()) flags.push('no-author');
    if (c.missingParent) flags.push('parent-missing');
    if (c.loop) flags.push('reply-loop');
    if (c.dateRaw && !c.date) flags.push('date-unread');
    if (c.placeholder) flags.push('placeholder');
    if (c.info.objects) flags.push('comment-objects');
    if (c.info.symbols) flags.push('comment-symbols');
    if (c.at && c.at.page != null && pageMode !== 'estimated') flags.push('page-' + pageMode);
    const page = c.at && c.at.page != null && pageMode === 'estimated' ? c.at.page : null;
    return {
      no: c.no, id: c.id, author: c.author, initials: c.initials, date: c.date, dateRaw: c.dateRaw, dateUtc: c.dateUtc, text: c.text,
      anchor: trimLines(c.anchor) /* line breaks at either end: a range that starts at a paragraph's end or ends at the next one's start */, page, heading: c.at ? c.at.heading : '', para: c.at ? c.at.para : null, where: c.at ? c.at.where : '',
      parent: c.parent ? c.parent.no : null, depth: c.depth, done: !!(c.ext && c.ext.done), resolved: !!((c.ext && c.ext.done) || (c.root.ext && c.root.ext.done)), flags,
    };
  });
  return {
    comments: out,
    hasPart: !!cRoot,
    extended: !!xRoot, utc: !!uRoot,
    pages: { mode: pageMode, stored, counted, marks: pg.marks },
    paragraphs: para,
    orphanMarks: orphan.size, duplicateIds, cycles,
  };
}
