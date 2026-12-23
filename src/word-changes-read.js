// Word Tracked Changes to Excel: reads the tracked changes (revision marks) of a WordprocessingML document (.docx,
// .docm, .dotx, .dotm). No DOM here: the page's worker (src/word-changes-worker.js) and the Node tests
// (tests/word-changes.mjs) use it. The ZIP and XML readers are the docx engine's copies in src/docx/ (unchanged).
// Written from the published descriptions of the revision elements of WordprocessingML (ECMA-376 Part 1, 17.13.5;
// ISO/IEC 29500-1 as given on learn.microsoft.com for ins, del, moveFrom, moveTo and their range marks, rPrChange,
// tblPrChange, cellIns, numberingChange and the paragraph mark's run properties; since 2026-12-22 also pPrChange,
// sectPrChange, trPrChange, tcPrChange, tblPrExChange, tblGridChange, cellDel, cellMerge, the insertion of numbering
// (numPr) and of math control characters (ctrlPr)). Which side is the earlier one: the child of a *Change element holds
// the properties "before this revision", numberingChange original the previous numbering, cellMerge vMerge the revised
// merge (the clause's example) and vMergeOrig the one before.
// research/word-tracked-changes-to-excel/SOURCES.md has the list.
//
// Whatever is not listed is counted: every revision element of a part is counted apart from the walk that lists them
// (revisionsIn), and the difference is said (counts.unread).
//
// What it gives for each file: marks, one per revision element as it is met in reading order (a mark that a nested
// mark or a run of another author splits is still one element), each with the group it joins: adjacent marks of the
// same kind, author, date (and move name, or formatting) with no other text between them form one group, which the
// sheet shows as one row unless the person asks for one row per mark. open(bytes) never throws: a damaged or hostile
// file ends in { error: { code, ... } }.
//
// Page: the page estimate of Word Comments to Excel (src/word-pages.js), counted over the body as that tool counts it;
// each change takes the page where its first character is (a property, row or cell change: where its paragraph, table,
// row or cell starts; a paragraph mark: where its paragraph ends). Given only for changes in the body (text boxes left out)
// and only when the file's count agrees with the one Word stored (pages.mode 'estimated').
import { openZip, DocxError } from './docx/zip.js';
import { parseXml, resolveAlternates, kid, kids, attr } from './docx/xml.js';
import { pageCounter, hasMark, storedPages, pageMode, runPageEvents } from './word-pages.js';

export const LIMITS = {
  file: 256 << 20, // the file itself
  marks: 200000, // revision marks in one file
  chars: 64 << 20, // characters of changed text in one file (every mark's text and context together)
  context: 40, // characters of context before and after a change, within its paragraph
  structText: 200, // characters of text shown for a paragraph, table, row or cell whose properties changed
  heading: 200, // characters kept of one heading in Heading path
};
export class ChangesError extends Error { constructor(code, info = {}) { super(code); this.code = code; this.info = info; } }

// ---------- what a file is, from its first bytes ----------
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

// ---------- dates: kept as written; read only to tell whether they are dates ----------
// (2026-12-09) read on the text without white space at its ends (trim takes off the characters of \s): the same groups
// as /^\s*(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?\s*$/, which looked at a
// long run of white space after the date from each of its places (time in the square of it)
const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/;
export function dateOf(s) {
  const m = DATE.exec(String(s || '').trim());
  if (!m) return null;
  const [y, mo, d, h = 0, mi = 0, se = 0] = m.slice(1, 7).map((v) => (v === undefined ? undefined : Number(v)));
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 60 || y < 1900 || y > 9999) return null;
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const time = m[4] !== undefined;
  // an Excel date number of the wall-clock time written (used for the UTC column only, whose value is UTC by its name)
  return { text: `${pad(y, 4)}-${pad(mo)}-${pad(d)}${time ? ` ${pad(h)}:${pad(mi)}:${pad(Math.min(se, 59))}` : ''}`, serial: Date.UTC(y, mo - 1, d, h, mi, Math.min(se, 59)) / 86400000 + 25569, time, zone: m[7] || '' };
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
// an attribute by its local name, whatever namespace prefix it got (w16du:dateUtc is in a namespace the XML reader
// gives a numbered prefix)
const local = (x, name) => { if (!x) return null; for (const k in x.a) if (k === name || k.endsWith(':' + name)) return x.a[k]; return null; };
const localName = (n) => n.slice(n.indexOf(':') + 1);

// ---------- the characters an equation draws from a property rather than from typed text: the brackets and separators of
// a delimiter (m:d) and the operator of a sum, product or integral (m:nary) are put in as runs where they stand, so every
// reader of text below meets them. Left out of the file they are the defaults of the published descriptions: ( and ),
// | and the integral sign; there without a value, no character. Roots, bars, accents and group characters are not put in
const DRAWN = { __proto__: null, 'm:begChr': '(', 'm:endChr': ')', 'm:sepChr': '|', 'm:chr': '\u222b' };
function drawnCharacters(root) {
  const todo = [root];
  while (todo.length) {
    const x = todo.pop();
    if (x.n === 'm:d' || x.n === 'm:nary') {
      const pr = kid(x, x.n + 'Pr'), out = [];
      const put = (name) => { const e = kid(pr, name), t = e ? attr(e, 'm:val') || '' : DRAWN[name]; if (t) out.push({ n: 'm:r', a: {}, k: [{ n: 'm:t', a: {}, k: [t] }] }); };
      put(x.n === 'm:d' ? 'm:begChr' : 'm:chr');
      let first = true;
      for (const c of x.k) { if (c.n === 'm:e' && x.n === 'm:d') { if (!first) put('m:sepChr'); first = false; } out.push(c); }
      if (x.n === 'm:d') put('m:endChr');
      x.k = out;
    }
    for (const c of x.k) if (typeof c !== 'string') todo.push(c);
  }
}

// ---------- every revision element below x, wherever it is; not inside the earlier properties a *Change element holds.
// Of the branches of an mc:AlternateContent (called before they are resolved) the one with the most counts, so a change
// that only the branch not read holds is counted too ----------
const REVISION = /^w:(?:ins|del|moveFrom|moveTo|cellIns|cellDel|cellMerge|\w+Change|customXml(?:Ins|Del|MoveFrom|MoveTo)RangeStart)$/;
function revisionsIn(x) {
  let n = 0;
  for (const c of x.k) {
    if (typeof c === 'string') continue;
    if (c.n === 'mc:AlternateContent') { let most = 0; for (const b of kids(c)) most = Math.max(most, revisionsIn(b)); n += most; continue; }
    if (REVISION.test(c.n)) { n++; if (c.n.endsWith('Change')) continue; }
    n += revisionsIn(c);
  }
  return n;
}

// ---------- properties, in words ----------
// A property element as words: the name (LABEL, else its own name), then its values. Toggles (TOGGLE) with val 0,
// false or off say "off"; sizes in half-points (HALF) are given in points. Other values: "name val" for a lone val,
// else "name key=value, …"; child elements in brackets. The same rule is written in research/word-tracked-changes-to-excel/check.py.
const LABEL = { b: 'Bold', bCs: 'Bold (complex script)', i: 'Italic', iCs: 'Italic (complex script)', u: 'Underline', strike: 'Strikethrough', dstrike: 'Double strikethrough',
  caps: 'All caps', smallCaps: 'Small caps', vanish: 'Hidden', sz: 'Size', szCs: 'Size (complex script)', rFonts: 'Font', color: 'Color', highlight: 'Highlight', shd: 'Shading',
  vertAlign: 'Position', rStyle: 'Character style', pStyle: 'Paragraph style', jc: 'Alignment', ind: 'Indent', spacing: 'Spacing', numPr: 'Numbering', ilvl: 'level', numId: 'list',
  keepNext: 'Keep with next', keepLines: 'Keep lines together', pageBreakBefore: 'Page break before', outlineLvl: 'Outline level', tabs: 'Tabs', tab: 'tab', lang: 'Language',
  tblStyle: 'Table style', tblW: 'Table width', tblBorders: 'Table borders', tblLook: 'Table look', tcW: 'Cell width', gridSpan: 'Cell spans columns', vMerge: 'Merged down', trHeight: 'Row height',
  pgSz: 'Page size', pgMar: 'Margins', cols: 'Columns', type: 'Section start', gridCol: 'column', emboss: 'Emboss', imprint: 'Engrave', outline: 'Outline', shadow: 'Shadow', w: 'Character scale', kern: 'Kerning', position: 'Raised/lowered' };
const TOGGLE = new Set(['b', 'bCs', 'i', 'iCs', 'strike', 'dstrike', 'caps', 'smallCaps', 'vanish', 'emboss', 'imprint', 'outline', 'shadow', 'keepNext', 'keepLines', 'pageBreakBefore', 'webHidden', 'specVanish', 'noProof', 'rtl', 'cs']);
const HALF = new Set(['sz', 'szCs', 'kern']);
const OFF = new Set(['0', 'false', 'off']);
// change marks inside a set of properties are not properties
const NOT_PROP = (n) => /Change$/.test(n) || n === 'w:ins' || n === 'w:del' || n === 'w:moveFrom' || n === 'w:moveTo' || n === 'w:cellIns' || n === 'w:cellDel' || n === 'w:cellMerge';
function propWords(c) {
  const name = localName(c.n), label = LABEL[name] || name;
  const at = Object.keys(c.a).map((k) => [localName(k), c.a[k]]);
  const sub = kids(c).filter((x) => !NOT_PROP(x.n));
  if (TOGGLE.has(name) && at.length <= 1 && (!at.length || at[0][0] === 'val') && !sub.length) return at.length && OFF.has(String(at[0][1]).toLowerCase()) ? label + ' off' : label;
  let s = label;
  if (HALF.has(name) && at.length === 1 && at[0][0] === 'val' && /^\d{1,5}$/.test(at[0][1])) s += ' ' + halfPt(Number(at[0][1])) + ' pt';
  else if (at.length === 1 && at[0][0] === 'val') s += ' ' + at[0][1];
  else if (at.length) s += ' ' + at.map(([k, v]) => `${k}=${v}`).join(', ');
  if (sub.length) s += ' (' + sub.map(propWords).join('; ') + ')';
  return s;
}
const halfPt = (n) => String(n / 2);
// what the properties now hold and the previous ones of the same element cannot (their schema types, CT_PPrBase and
// CT_SectPrBase, leave it out), so it is left out of both cells: for a paragraph its mark's run properties and its section,
// for a section the references to its headers and footers
const SKIP = { __proto__: null, 'w:pPrChange': new Set(['w:rPr', 'w:sectPr']), 'w:sectPrChange': new Set(['w:headerReference', 'w:footerReference']) };
export function describe(props, skip = null) {
  if (!props) return '(none)';
  const list = kids(props).filter((x) => !NOT_PROP(x.n) && !(skip && skip.has(x.n)));
  return list.length ? list.map(propWords).join('; ') : '(none)';
}

// the line ends at the end taken off (what s.replace(/\n+$/, '') gives, by index: the pattern looked from each line end of
// a run that does not end the text to the end of the run, time in the square of it)
export const noEndLines = (s) => { let e = s.length; while (e > 0 && s[e - 1] === '\n') e--; return s.slice(0, e); };
// ---------- text of a whole element (a paragraph, table, row or cell whose properties changed): every w:t, w:delText
// and m:t (an equation's characters) in order, a tab for w:tab, [picture] and [object] as in runText, a line break after
// each paragraph, at most `cap` characters; a text box is part of a picture or an object, so its text is left out ----------
const OBJECT = { __proto__: null, 'w:drawing': '[picture]', 'w:pict': '[picture]', 'w:object': '[object]' };
function textAll(el, cap) {
  const parts = []; let n = 0, cut = false, obj = 0;
  const walk = (x) => {
    for (const c of x.k) {
      if (n > cap) { cut = true; return; }
      if (typeof c === 'string') { if (x.n === 'w:t' || x.n === 'w:delText' || x.n === 'm:t') { parts.push(c); n += c.length; } continue; }
      if (OBJECT[c.n]) { parts.push(OBJECT[c.n]); n += OBJECT[c.n].length; obj++; continue; }
      if (c.n === 'w:pPr' || c.n === 'w:rPr' || c.n === 'w:tblPr' || c.n === 'w:trPr' || c.n === 'w:tcPr' || c.n === 'w:sectPr') continue;
      if (c.n === 'w:tab') { parts.push('\t'); n++; continue; }
      walk(c);
      if (c.n === 'w:p') { parts.push('\n'); n++; }
    }
  };
  walk(el);
  let s = noEndLines(parts.join(''));
  if (s.length > cap) { s = s.slice(0, cap); cut = true; }
  if (/[\ud800-\udbff]$/.test(s)) s = s.slice(0, -1);
  return { text: s + (cut ? '…' : ''), cut, obj };
}

// ---------- headings: outline level from the paragraph or its style chain (17.3.1.20, 17.7.4.3 basedOn); a built-in
// heading style without an outline level (styleId Heading1-9 or name "heading 1"-"heading 9") counts too ----------
const lvl = (o) => { const v = attr(o, 'w:val'); return v != null && /^[0-8]$/.test(v.trim()) ? Number(v) : null; };
function builtin(s) {
  const m = /^Heading([1-9])$/.exec(attr(s, 'w:styleId') || '') || /^heading ([1-9])$/i.exec(attr(kid(s, 'w:name'), 'w:val') || '');
  return m ? Number(m[1]) - 1 : null;
}
function headingLevels(styles) {
  const by = new Map();
  for (const s of kids(styles, 'w:style')) if (attr(s, 'w:type') === 'paragraph' || attr(s, 'w:type') == null) by.set(attr(s, 'w:styleId'), s);
  const memo = new Map();
  const level = (id, seen = 0) => {
    if (id == null || seen > 50) return null;
    if (memo.has(id)) return memo.get(id);
    const s = by.get(id); let v = null;
    if (s) { const o = kid(kid(s, 'w:pPr'), 'w:outlineLvl'); const b = builtin(s); v = o ? lvl(o) : b != null ? b : level(attr(kid(s, 'w:basedOn'), 'w:val'), seen + 1); }
    memo.set(id, v);
    return v;
  };
  return level;
}
function plainText(p) { // a heading's text: w:t and m:t outside deleted and moved-away text and text boxes
  let s = '';
  const walk = (x) => { for (const c of x.k) { if (typeof c === 'string') { if (x.n === 'w:t' || x.n === 'm:t') s += c; continue; } if (c.n === 'w:txbxContent' || c.n === 'w:del' || c.n === 'w:moveFrom' || c.n === 'w:pPr' || c.n === 'w:rPr' || c.n === 'w:instrText') continue; if (c.n === 'w:tab') s += ' '; else walk(c); } };
  walk(p);
  return s.replace(/\s+/g, ' ').trim();
}

// ---------- reading ----------
// onProgress({ what, … }): 'part' (index, count, name) when a part is started; 'xml' (elements) while a part is parsed
export async function open(input, { onProgress = null } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  try {
    if (bytes.length > LIMITS.file) return { error: { code: 'too-big', limit: LIMITS.file } };
    const kind = detect(bytes);
    if (kind !== 'zip') return { error: { code: kind } };
    return await read(bytes, onProgress);
  } catch (e) {
    if (e instanceof DocxError || e instanceof ChangesError) return { error: { code: e.code, ...e.info } };
    if (e instanceof RangeError) return { error: { code: 'too-big' } }; // out of memory or a string too long
    return { error: { code: 'damaged', why: String(e && e.message || e).slice(0, 200) } };
  }
}

// the kinds of mark, in the order of the Summary sheet; family: what joins (content of one kind, or formatting)
export const KINDS = ['ins', 'del', 'moveFrom', 'moveTo', 'insMark', 'delMark', 'moveFromMark', 'moveToMark', 'rowIns', 'rowDel', 'cellIns', 'cellDel', 'cellMerge', 'rPr', 'markRPr', 'pPr', 'numbering', 'sectPr', 'tblPr', 'tblPrEx', 'trPr', 'tcPr', 'tblGrid', 'style'];
const CONTENT = { 'w:ins': 'ins', 'w:del': 'del', 'w:moveFrom': 'moveFrom', 'w:moveTo': 'moveTo' };
const PROPS_CHANGE = { 'w:pPrChange': 'pPr', 'w:sectPrChange': 'sectPr', 'w:tblPrChange': 'tblPr', 'w:tblPrExChange': 'tblPrEx', 'w:trPrChange': 'trPr', 'w:tcPrChange': 'tcPr', 'w:tblGridChange': 'tblGrid' };
// the kinds that sit on a table, a row or a cell: they take the number of the first paragraph inside
const INSIDE = new Set(['tblPr', 'tblPrEx', 'trPr', 'tcPr', 'tblGrid', 'rowIns', 'rowDel', 'cellIns', 'cellDel', 'cellMerge']);
const CELL = { 'w:cellIns': 'cellIns', 'w:cellDel': 'cellDel', 'w:cellMerge': 'cellMerge' };
const NOT_LISTED = /^w:customXml(Ins|Del|MoveFrom|MoveTo)Range(Start|End)$/;
const STORY = ['body', 'footnote', 'endnote', 'header', 'footer', 'comment'];

async function read(bytes, onProgress) {
  const tell = onProgress || (() => {});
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
  const appRel = pkg.find((r) => r.type === 'extended-properties');
  const rels = await relsOf(zip, main);
  const relPart = (type) => (rels.find((r) => r.type === type) || {}).part;
  // the parts read, in this order: the document, footnotes, endnotes, headers, footers, comments, styles, settings,
  // numbering (only counted)
  const plan = [['body', main]];
  for (const t of ['footnotes', 'endnotes']) { const p = relPart(t); if (p) plan.push([t.slice(0, -1), p]); }
  const hf = rels.filter((r) => r.type === 'header' || r.type === 'footer').sort((a, b) => (a.type === b.type ? 0 : a.type === 'header' ? -1 : 1) || (a.part < b.part ? -1 : a.part > b.part ? 1 : 0)); // headers, then footers, each by part name
  for (const r of hf) plan.push([r.type, r.part]);
  if (relPart('comments')) plan.push(['comment', relPart('comments')]);
  if (relPart('styles')) plan.push(['styles', relPart('styles')]);
  if (relPart('settings')) plan.push(['settings', relPart('settings')]);
  if (relPart('numbering')) plan.push(['numbering', relPart('numbering')]);
  const seenParts = new Set();
  const todo = plan.filter(([, p]) => { if (seenParts.has(p) || !zip.get(p)) return false; seenParts.add(p); return true; });
  let elements = 0, lastTold = 0;
  const pace = async () => { elements += 4096; const now = Date.now(); if (now - lastTold >= 100) { lastTold = now; tell({ what: 'xml', elements }); } };
  const held = new Map(); // a part's root -> the revision elements in it
  const partXml = async (name) => { const root = await parseXml(await zip.read(zip.get(name)), pace); held.set(root, revisionsIn(root)); resolveAlternates(root); drawnCharacters(root); return root; };

  // comments: w:comment elements (said when a file has no tracked changes); notListed: custom XML revision ranges;
  // numberingDefs: change marks in the numbering definitions; emptyMarks: insertions, deletions and moves around no
  // text or object; unread: revision elements the walk below does not meet (document defaults, conditions of a table
  // style, a content control's own formatting, …); stylesUnread: 1 when the styles part could not be read (style changes
  // and headings left out)
  const counts = { comments: 0, notListed: 0, numberingDefs: 0, emptyMarks: 0, unread: 0, stylesUnread: 0 };
  let met = 0; // the revision elements of a part met so far, listed or counted above
  let trackOn = false;
  let level = () => null;
  const marks = [];
  let chars = 0;
  const addChars = (n) => { chars += n; if (chars > LIMITS.chars) throw new ChangesError('too-many', { what: 'characters of changed text', limit: LIMITS.chars }); };
  let group = 0;
  const stylesIdx = todo.findIndex(([s]) => s === 'styles');
  // styles first (for the heading path), but its rows come after the stories
  let stylesRoot = null;
  if (stylesIdx >= 0) { stylesRoot = await partXml(todo[stylesIdx][1]).catch(() => null); if (stylesRoot) level = headingLevels(stylesRoot); else counts.stylesUnread = 1; }

  const doc = await partXml(main);
  if (!doc || doc.n !== 'w:document') return { error: { code: 'not-word' } };
  // Pages Word stored when it last saved (22.2.2.18); the page count of the body (src/word-pages.js)
  const stored = storedPages(appRel && zip.get(appRel.part) ? await partXml(appRel.part).catch(() => null) : null);
  const pg = pageCounter();
  const lastSect = kid(kid(doc, 'w:body'), 'w:sectPr');
  const PAGE_EV = { m: pg.mark, h: pg.hard, s: pg.shown };

  let para = 0; const heads = [];
  const newMark = (m) => {
    if (marks.length >= LIMITS.marks) throw new ChangesError('too-many', { what: 'tracked changes', limit: LIMITS.marks });
    marks.push(m); return m;
  };
  const who = (el) => {
    const author = attr(el, 'w:author'), date = attr(el, 'w:date'), utc = local(el, 'dateUtc');
    const flags = [];
    if (author == null || !author.trim()) flags.push('no-author');
    if (date == null || !date.trim()) flags.push('no-date'); else if (!dateOf(date)) flags.push('date-unread');
    const u = utc ? dateOf(utc) : null;
    if (utc && !u) flags.push('utc-unread');
    return { author: author ?? '', dateRaw: (date ?? '').trim(), dateUtc: u, utcRaw: utc ?? '', id: attr(el, 'w:id') ?? '', flags };
  };

  // ---------- one story (the body, a part of notes, a header, footer or the comments) ----------
  async function story(root, storyName) {
    // A flow of text: the story, or one text box in it, whose text is not part of the text around the box. pieces: its final
    // text (inserted text kept, deleted and moved-away text out), for the context of each mark; mine: the marks that take
    // context from it; open: joining key -> the mark open for more of the same (content); fmtOpen: the same for formatting,
    // { key, group }; par: the number of the paragraph being read
    const newFlow = () => ({ pieces: [], starts: [], pos: 0, mine: [], open: new Map(), fmtOpen: null, par: 0 });
    let flow = newFlow();
    const put = (s) => { if (!s) return; flow.pieces.push(s); flow.starts.push(flow.pos); flow.pos += s.length; };
    const slice = (from, to) => {
      const { pieces, starts } = flow;
      if (to <= from || !pieces.length) return '';
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= from) lo = m; else hi = m - 1; }
      const out = [];
      for (let k = lo; k < pieces.length && starts[k] < to; k++) out.push(pieces[k].slice(Math.max(0, from - starts[k]), to - starts[k]));
      return out.join('');
    };
    const moves = { from: [], to: [] }; // open move ranges: [{ id, name }]
    const recent = { from: null, to: null }; // the range of each side closed last: { name, para } (a paragraph mark's move may close inside its paragraph)
    let pserial = 0; // paragraphs of this story, all of them
    const closeAll = () => flow.open.clear();
    const closeBoth = () => { closeAll(); flow.fmtOpen = null; };
    const keyOf = (kind, w, extra = '') => `${kind}\u0000${w.author}\u0000${w.dateRaw}\u0000${extra}`;
    // (inside: a table, row or cell takes the number of its first paragraph, the next one read)
    const place = (ctx, inside = false) => ({ where: storyName === 'body' ? (ctx.box ? 'body-box' : ctx.cell ? 'body-table' : 'body') : storyName + (ctx.box ? '-box' : ctx.cell ? '-table' : ''), para: storyName === 'body' && !ctx.box ? para + (inside ? 1 : 0) : null, page: ctx.pages ? pg.page : null, heading: storyName === 'body' ? heads.filter((h) => h != null).join(' > ') : '' });
    // a mark that takes text: started (or continued) by the chain of revision elements around a piece of text
    // chain: [{ el, kind, who, name, extra, mark? }]
    const touch = (chain, ctx, piece, isMark) => {
      const keep = new Set(), open = flow.open;
      for (const w of chain) {
        const key = keyOf(w.kind, w.who, w.extra);
        keep.add(key);
        let m = w.mark;
        if (!m) {
          // the same element again (after a nested mark) continues its mark; another element joins the open group
          const g = open.get(key);
          m = w.mark = newMark({ kind: w.kind, ...w.who, flags: [...w.who.flags], text: [], len: 0, before: w.before ?? '', now: w.now ?? '', name: w.name ?? null, group: g ? g.group : ++group, story: storyName, ...place(ctx), flow, from: flow.pos, to: flow.pos, marks: 0, objects: 0, nested: chain.length > 1 });
          if (w.kind === 'moveFrom' || w.kind === 'moveTo') { if (w.name == null) m.flags.push('move-no-name'); }
          flow.mine.push(m);
        }
        open.set(key, m);
        if (chain.length > 1) m.nested = true;
        if (isMark) { m.marks++; m.text.push('¶'); m.len++; addChars(1); }
        else if (piece.text) { m.text.push(piece.text); m.len += piece.text.length; addChars(piece.text.length); if (piece.obj) m.objects++; }
      }
      for (const k of [...open.keys()]) if (!keep.has(k)) open.delete(k);
    };

    // the chain of content revision elements around the walk (outer to inner)
    const chain = [];
    // formatting of runs (rPrChange): one mark per run; runs with the same change one after another share a group
    const fmtRun = (r, text, ctx) => {
      const rpr = kid(r, 'w:rPr'), ch = kid(rpr, 'w:rPrChange');
      if (!ch) { if (text) flow.fmtOpen = null; return; }
      met++;
      const w = who(ch), before = describe(kid(ch, 'w:rPr')), now = describe(rpr);
      const key = keyOf('rPr', w, before + '\u0000' + now);
      if (!flow.fmtOpen || flow.fmtOpen.key !== key) flow.fmtOpen = { key, group: ++group };
      const gone = chain.some((c) => c.kind === 'del' || c.kind === 'moveFrom');
      const m = newMark({ kind: 'rPr', ...w, text: [text], len: text.length, before, now, name: null, group: flow.fmtOpen.group, story: storyName, ...place(ctx), from: flow.pos, to: flow.pos + (gone ? 0 : text.length), marks: 0, objects: 0, nested: chain.length > 0 });
      addChars(text.length);
      flow.mine.push(m);
    };
    // a mark that does not take running text: a property change, a table row or cell, a paragraph's numbering
    const single = (kind, el, ctx, { text = '', before = '', now = '', cut = false, obj = 0 } = {}) => {
      met++;
      const w = who(el);
      const m = newMark({ kind, ...w, text: [text], len: text.length, before, now, name: null, group: ++group, story: storyName, ...place(ctx, INSIDE.has(kind)), from: flow.pos, to: flow.pos, marks: 0, objects: obj, nested: false });
      addChars(text.length);
      if (cut) m.flags.push('short-text');
      flow.mine.push(m);
      return m;
    };
    const props = (el, ctx, what) => { // *PrChange inside a set of properties
      if (!el) return;
      for (const c of el.k) if (typeof c !== 'string' && PROPS_CHANGE[c.n] && c.n !== 'w:tblGridChange') {
        const t = what ? textAll(what, LIMITS.structText) : null;
        single(PROPS_CHANGE[c.n], c, ctx, { ...t, before: describe(kids(c)[0] || null), now: describe(el, SKIP[c.n]) });
      }
    };
    const runText = (r) => { // the text a run shows (or showed, when deleted); obj: pictures and objects in it
      let s = '', obj = 0;
      const walk = (x) => {
        for (const c of x.k) {
          if (typeof c === 'string') { if (x.n === 'w:t' || x.n === 'w:delText' || x.n === 'm:t') s += c; continue; }
          const n = c.n;
          if (n === 'w:rPr' || n === 'w:instrText' || n === 'w:delInstrText' || n === 'w:fldChar' || n === 'w:annotationRef' || n === 'w:commentReference' || n === 'w:lastRenderedPageBreak' || n === 'w:softHyphen') continue;
          if (n === 'w:tab' || n === 'w:ptab') s += '\t';
          else if (n === 'w:br' || n === 'w:cr') s += '\n';
          else if (n === 'w:noBreakHyphen') s += '-';
          else if (n === 'w:drawing' || n === 'w:pict') { s += '[picture]'; obj++; }
          else if (n === 'w:object') { s += '[object]'; obj++; }
          else if (n === 'w:sym') { s += '[symbol]'; obj++; }
          else if (n === 'w:footnoteReference') { s += '[footnote]'; obj++; }
          else if (n === 'w:endnoteReference') { s += '[endnote]'; obj++; }
          else if (n === 'w:txbxContent') continue; // walked as a story of its own (below)
          else walk(c);
        }
      };
      walk(r);
      return { text: s, obj };
    };
    // a text box: its own flow of text (the text around it, and the pieces open there, go on after it as if it were not there)
    const box = (c, ctx) => { const outer = flow; flow = newFlow(); walk(c, { ...ctx, box: true, pages: false }); contexts(); flow = outer; };
    const boxes = (x, ctx) => { // text boxes inside a run: walked after the run
      for (const c of x.k) if (typeof c !== 'string') { if (c.n === 'w:txbxContent') box(c, ctx); else if (c.n !== 'w:rPr') boxes(c, ctx); }
    };
    const deletedNow = () => chain.some((c) => c.kind === 'del' || c.kind === 'moveFrom');
    const run = (r, ctx) => {
      // page events of the run: those before its first character now, the rest after it
      let after = null;
      if (ctx.pages) { const ev = runPageEvents(r, ctx.rowDone); const c = ev.indexOf('c'); for (const e of c < 0 ? ev : ev.slice(0, c)) PAGE_EV[e](); if (c >= 0) after = ev.slice(c + 1); }
      const rpr = kid(r, 'w:rPr');
      const nc = rpr && kid(rpr, 'w:numberingChange');
      if (nc) single('numbering', nc, ctx, { before: attr(nc, 'w:original') ?? '', now: '' });
      for (const c of kids(r, 'w:fldChar')) { const fc = kid(c, 'w:numberingChange'); if (fc) single('numbering', fc, ctx, { before: attr(fc, 'w:original') ?? '' }); } // (a LISTNUM field: the number it showed before)
      const t = runText(r);
      if (t.text) {
        if (chain.length) touch(chain, ctx, t, false);
        else closeAll();
        fmtRun(r, t.text, ctx);
        if (!deletedNow()) put(t.text);
        for (const w of chain) if (w.mark && w.mark.flow === flow) w.mark.to = flow.pos;
      } else fmtRun(r, '', ctx);
      if (after) for (const e of after) if (e !== 'c') PAGE_EV[e]();
      boxes(r, ctx);
    };
    const enterMoveRange = (c, side) => { (side === 'from' ? moves.from : moves.to).push({ id: attr(c, 'w:id'), name: attr(c, 'w:name') }); };
    const leaveMoveRange = (c, side) => { const list = side === 'from' ? moves.from : moves.to; const id = attr(c, 'w:id'); for (let i = list.length - 1; i >= 0; i--) if (list[i].id === id) { recent[side] = { name: list[i].name, para: flow.par }; list.splice(i, 1); break; } };
    // the move name of a move mark: its innermost open range; for a paragraph mark also a range closed in the same paragraph
    const moveName = (kind, mark = false) => {
      const side = kind === 'moveFrom' ? 'from' : 'to', list = moves[side];
      if (list.length) return list[list.length - 1].name;
      return mark && recent[side] && recent[side].para === flow.par ? recent[side].name : null;
    };

    const walk = (x, ctx) => {
      for (const c of x.k) {
        if (typeof c === 'string') continue;
        const n = c.n;
        if (CONTENT[n]) {
          met++;
          const kind = CONTENT[n], w = who(c);
          const name = kind === 'moveFrom' || kind === 'moveTo' ? moveName(kind) : null;
          const link = { el: c, kind, who: w, name, extra: name ?? '' };
          chain.push(link);
          walk(c, ctx);
          chain.pop();
          if (!link.mark) counts.emptyMarks++;
          continue;
        }
        if (n === 'w:moveFromRangeStart') { enterMoveRange(c, 'from'); continue; }
        if (n === 'w:moveToRangeStart') { enterMoveRange(c, 'to'); continue; }
        if (n === 'w:moveFromRangeEnd') { leaveMoveRange(c, 'from'); continue; }
        if (n === 'w:moveToRangeEnd') { leaveMoveRange(c, 'to'); continue; }
        if (NOT_LISTED.test(n)) { if (/Start$/.test(n)) { counts.notListed++; met++; } continue; }
        if (n === 'w:p') { paragraph(c, ctx); continue; }
        if (n === 'w:r' || n === 'm:r') { run(c, ctx); continue; } // (m:r: a run of an equation, its text in m:t)
        if (n === 'w:tbl') { table(c, ctx); continue; }
        if (n === 'w:tr') { row(c, ctx); continue; } // (inside a content control or custom XML element around rows)
        if (n === 'w:tc') { cell(c, { ...ctx, cell: true }); continue; }
        if (n === 'w:tcPr' || n === 'w:trPr' || n === 'w:tblPr' || n === 'w:tblGrid' || n === 'w:tblPrEx') continue;
        if (n === 'w:sectPr') { props(c, ctx, null); continue; }
        if (n === 'w:pPr' || n === 'w:rPr' || n === 'w:sdtPr' || n === 'w:sdtEndPr') continue;
        if (n === 'w:txbxContent') { box(c, ctx); continue; }
        walk(c, ctx);
      }
    };
    const paragraph = (p, ctx) => {
      const ppr = kid(p, 'w:pPr');
      flow.par = ++pserial;
      const body = storyName === 'body' && !ctx.box;
      if (body) {
        para++;
        const lv = ppr && kid(ppr, 'w:outlineLvl') ? lvl(kid(ppr, 'w:outlineLvl')) : level(attr(kid(ppr, 'w:pStyle'), 'w:val'));
        if (Number.isInteger(lv) && lv >= 0 && lv <= 8) {
          const t = plainText(p);
          if (t) { heads.length = Math.min(heads.length, lv); while (heads.length < lv) heads.push(null); heads.push(t.length > LIMITS.heading ? t.slice(0, LIMITS.heading) + '…' : t); }
        }
      }
      if (ctx.pages && kid(ppr, 'w:pageBreakBefore') && !OFF.has(String(attr(kid(ppr, 'w:pageBreakBefore'), 'w:val') ?? 'true').toLowerCase())) pg.hard();
      if (ppr) {
        props(ppr, ctx, p);
        // numbering changed (numberingChange: the numbering before), or put on a paragraph that had none (numPr ins)
        const np = kid(ppr, 'w:numPr'), nc = kid(np, 'w:numberingChange') || kid(ppr, 'w:numberingChange'), ni = kid(np, 'w:ins');
        const nnow = np ? describe({ k: [np] }) : '(none)';
        if (nc) single('numbering', nc, ctx, { ...textAll(p, LIMITS.structText), before: attr(nc, 'w:original') ?? '', now: nnow });
        if (ni) single('numbering', ni, ctx, { ...textAll(p, LIMITS.structText), before: '(none)', now: nnow });
        const s = kid(ppr, 'w:sectPr');
        if (s) props(s, ctx, null);
      }
      walk(p, ctx);
      // the paragraph mark: its own run properties may hold an insertion, deletion or move of the mark itself, and a
      // change of its formatting
      const mrpr = kid(ppr, 'w:rPr');
      const markChain = [];
      if (mrpr) for (const c of mrpr.k) if (typeof c !== 'string' && CONTENT[c.n]) {
        const kind = CONTENT[c.n], name = kind === 'moveFrom' || kind === 'moveTo' ? moveName(kind, true) : null;
        met++;
        markChain.push({ el: c, kind, who: who(c), name, extra: name ?? '', mark: null });
      }
      if (markChain.length) touch(markChain, ctx, null, true);
      else closeAll();
      const rc = mrpr && kid(mrpr, 'w:rPrChange');
      if (rc) single('markRPr', rc, ctx, { text: '¶', before: describe(kid(rc, 'w:rPr')), now: describe(mrpr) });
      flow.fmtOpen = null;
      for (const w of markChain) w.mark.to = flow.pos; // (the context after a paragraph mark is empty: the paragraph ends there)
      if (!markChain.some((w) => w.kind === 'del' || w.kind === 'moveFrom')) put('\n'); // a deleted mark joins the paragraphs
      const sp = ctx.pages && kid(ppr, 'w:sectPr'); // a section that starts on a new page ends this one
      if (sp && sp !== lastSect) { const t = attr(kid(sp, 'w:type'), 'w:val'); if (t == null || t === 'nextPage' || t === 'oddPage' || t === 'evenPage') pg.hard(); }
    };
    const table = (tbl, ctx) => {
      closeBoth();
      const tctx = { ...ctx, cell: true };
      const tprops = kid(tbl, 'w:tblPr');
      if (tprops) props(tprops, tctx, tbl);
      const grid = kid(tbl, 'w:tblGrid'), gc = grid && kid(grid, 'w:tblGridChange');
      if (gc) single('tblGrid', gc, tctx, { ...textAll(tbl, LIMITS.structText), before: describe(kid(gc, 'w:tblGrid')), now: describe(grid) });
      for (const c of tbl.k) {
        if (typeof c === 'string') continue;
        if (c.n === 'w:tr') row(c, ctx);
        else if (c.n !== 'w:tblPr' && c.n !== 'w:tblGrid') walk({ n: '#', k: [c] }, { ...ctx, cell: true }); // (sdt or custom XML around rows, range marks)
      }
      closeBoth();
    };
    const row = (tr, ctx) => {
      // a row not inside another table's cell counts its page marks once, at its start
      if (ctx.pages && !ctx.tc && !ctx.rowDone) { if (hasMark(tr)) pg.mark(); ctx = { ...ctx, rowDone: true }; }
      const c2 = { ...ctx, cell: true };
      const trpr = kid(tr, 'w:trPr'), ex = kid(tr, 'w:tblPrEx');
      if (trpr) {
        for (const c of trpr.k) if (typeof c !== 'string' && (c.n === 'w:ins' || c.n === 'w:del')) single(c.n === 'w:ins' ? 'rowIns' : 'rowDel', c, c2, textAll(tr, LIMITS.structText));
        props(trpr, c2, tr);
      }
      if (ex) props(ex, c2, tr);
      for (const c of tr.k) {
        if (typeof c === 'string' || c.n === 'w:trPr' || c.n === 'w:tblPrEx') continue;
        if (c.n === 'w:tc') cell(c, c2);
        else walk({ n: '#', k: [c] }, c2); // (a content control or custom XML around cells, range marks)
      }
    };
    const cell = (tc, c2) => {
      closeBoth();
      const tcpr = kid(tc, 'w:tcPr');
      if (tcpr) {
        // (cellMerge: vMerge is the merge after the change, vMergeOrig the one before; blank when the file does not say)
        const merge = (x, name) => (x.n === 'w:cellMerge' && attr(x, 'w:' + name) ? `${name}=${attr(x, 'w:' + name)}` : '');
        for (const x of tcpr.k) if (typeof x !== 'string' && CELL[x.n]) single(CELL[x.n], x, c2, { ...textAll(tc, LIMITS.structText), before: merge(x, 'vMergeOrig'), now: merge(x, 'vMerge') });
        props(tcpr, c2, tc);
      }
      walk(tc, { ...c2, tc: true });
      closeBoth();
    };

    // context: up to LIMITS.context characters of the final text of its flow before and after, within the paragraph
    function contexts() { for (const m of flow.mine) {
      m.flow = null; // (the text of a text box is not needed after it)
      if (m.kind === 'pPr' || m.kind === 'sectPr' || INSIDE.has(m.kind) || (m.kind === 'numbering' && m.len)) { m.ctxBefore = ''; m.ctxAfter = ''; continue; }
      let b = slice(Math.max(0, m.from - LIMITS.context), m.from); const nb = b.lastIndexOf('\n'); if (nb >= 0) b = b.slice(nb + 1);
      let a = slice(m.to, m.to + LIMITS.context); const na = a.indexOf('\n'); if (na >= 0) a = a.slice(0, na);
      if (/^[\udc00-\udfff]/.test(b)) b = b.slice(1);
      if (/[\ud800-\udbff]$/.test(a)) a = a.slice(0, -1);
      m.ctxBefore = b; m.ctxAfter = a; addChars(a.length + b.length);
    } }
    walk(root, { box: false, cell: false, pages: storyName === 'body' });
    contexts();
  }

  // ---------- the parts ----------
  const stories = todo.filter(([s]) => STORY.includes(s));
  const total = stories.length + (stylesRoot ? 1 : 0);
  let k = 0;
  for (const [s, p] of stories) {
    tell({ what: 'part', index: ++k, count: total, name: p });
    const root = s === 'body' ? doc : await partXml(p);
    if (s === 'comment') counts.comments = kids(root, 'w:comment').length;
    met = 0;
    await story(s === 'body' ? (kid(doc, 'w:body') || doc) : root, s);
    counts.unread += Math.max(0, (held.get(root) || 0) - met); held.delete(root);
  }
  // styles: a change to a style's formatting (rPrChange, pPrChange, … in a style definition)
  if (stylesRoot) {
    tell({ what: 'part', index: ++k, count: total, name: todo[stylesIdx][1] });
    met = 0;
    for (const st of kids(stylesRoot, 'w:style')) {
      const label = attr(kid(st, 'w:name'), 'w:val') ?? attr(st, 'w:styleId') ?? '';
      for (const pr of kids(st)) {
        if (!/Pr$/.test(pr.n)) continue;
        for (const c of pr.k) if (typeof c !== 'string' && (c.n === 'w:rPrChange' || PROPS_CHANGE[c.n])) {
          met++;
          const w = who(c);
          newMark({ kind: 'style', ...w, text: [label], len: label.length, before: describe(kids(c)[0] || null), now: describe(pr), name: null, group: ++group, story: 'styles', where: 'styles', para: null, heading: '', from: 0, to: 0, marks: 0, objects: 0, nested: false, ctxBefore: '', ctxAfter: '' });
          addChars(label.length);
        }
      }
    }
    counts.unread += Math.max(0, (held.get(stylesRoot) || 0) - met);
  }
  // settings: whether Track Changes is on (w:trackRevisions); numbering definitions: changes there are counted only
  const settingsPart = todo.find(([s]) => s === 'settings');
  if (settingsPart) { const st = await partXml(settingsPart[1]).catch(() => null); const tr = st && kid(st, 'w:trackRevisions'); trackOn = !!tr && !OFF.has(String(attr(tr, 'w:val') ?? 'true').toLowerCase()); }
  const numPart = todo.find(([s]) => s === 'numbering');
  if (numPart) {
    const nr = await partXml(numPart[1]).catch(() => null);
    if (nr) { const walkN = (x) => { for (const c of x.k) if (typeof c !== 'string') { if (/Change$/.test(c.n) || CONTENT[c.n]) counts.numberingDefs++; walkN(c); } }; walkN(nr); }
  }

  // ---------- each mark as given ----------
  const counted = pg.page, mode = pageMode(pg.marks, stored, counted);
  const out = marks.map((m) => {
    let text = m.text.join('');
    let kind = m.kind;
    if (CONTENT['w:' + kind] && m.marks && m.marks === m.len) kind = kind + 'Mark'; // only paragraph marks: a mark kind
    if (m.objects) m.flags.push('objects');
    if (m.nested) m.flags.push('nested');
    if (text.length > 32767) { text = text.slice(0, 32767); if (/[\ud800-\udbff]$/.test(text)) text = text.slice(0, -1); m.flags.push('text-cut'); }
    return { kind, author: m.author, dateRaw: m.dateRaw, dateUtc: m.dateUtc, utcRaw: m.utcRaw, id: m.id, text, before: m.before, now: m.now, ctxBefore: m.ctxBefore ?? '', ctxAfter: m.ctxAfter ?? '', where: m.where, para: m.para, page: mode === 'estimated' && m.page != null ? m.page : null, heading: m.heading, name: m.name, group: m.group, flags: m.flags };
  });
  // moves: pairs by name (a name on one side only: unpaired)
  const sides = new Map();
  for (const m of out) if (m.kind.startsWith('move') && m.name != null) { const s = sides.get(m.name) || { from: 0, to: 0 }; if (m.kind.startsWith('moveFrom')) s.from++; else s.to++; sides.set(m.name, s); }
  for (const m of out) if (m.kind.startsWith('move') && m.name != null) { const s = sides.get(m.name); if (!s.from || !s.to) m.flags.push('move-unpaired'); }
  return { marks: out, trackOn, counts, parts: total, chars, pages: { mode, stored, counted, marks: pg.marks } }; // chars: the characters of text and context kept (the page's totals)
}
