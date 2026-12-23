// XLS to XLSX: writes the workbook that src/sheet-read/xls-book.js read from an .xls file as an .xlsx package
// (ECMA-376 Part 1, 5th edition: 18.2 workbook, 18.3 worksheets, 18.4 shared strings, 18.8 styles; Part 2: the
// package, content types and relationships). The ZIP is fflate's (passed in).
//
//   xlsxOf(book, { fflate, notes, notesSheet, onProgress }) -> { blob, carried }
// onProgress({ phase: 'write', sheet, sheets, done, total }): cells written of all cells, after every 1 MB of a sheet's XML
// notes: the sentences about what was left out or changed (shown on the page too); with notesSheet they are also a
// last sheet, "Conversion notes", and they are always in the file's description (docProps/core.xml).

import { colName, linkKind } from './sheet-read/xls-formula.js';
import { rgbOf } from './sheet-read/xls-book.js';
import { localFormat } from './sheet-read/xls-parts.js';
import { BUILTIN } from './sheet-read/numfmt.js';
import { xlsxText, xlsxAttr } from './safe-out.js';

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

// XML text (ST_Xstring, 22.9.2.19: cells, formula results, headers, footers) and attribute values: the site's list of
// what each place may hold, src/safe-out.js xlsxText and xlsxAttr (&, < and > escaped; CR as &#13;; what XML 1.0 cannot
// hold as _xHHHH_, and a literal _xHHHH_ kept by escaping its underscore; in attributes also " and the tab and LF)
export const xText = xlsxText;
export const xAttr = xlsxAttr;
const esc = (s) => String(s).replace(/[&<>\r]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&#13;'));
// formula text (ST_Formula: <f>, defined names): no _xHHHH_ rule, so only &, <, > and CR are escaped; it holds no other
// characters XML cannot carry (FORMULA_BAD, checked before)
export const xFormula = (s) => esc(s);
// formula text holds no characters XML cannot carry (checked before it is written)
const FORMULA_BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
// characters no XML 1.0 text can hold (document properties, which have no _xHHHH_ rule)
const NOT_XML = new RegExp(FORMULA_BAD.source, 'g');
const num = (v) => (Object.is(v, -0) ? '0' : String(v));

const FILLS = ['none', 'solid', 'mediumGray', 'darkGray', 'lightGray', 'darkHorizontal', 'darkVertical', 'darkDown', 'darkUp', 'darkGrid', 'darkTrellis', 'lightHorizontal', 'lightVertical', 'lightDown', 'lightUp', 'lightGrid', 'lightTrellis', 'gray125', 'gray0625'];
const BORDERS = [null, 'thin', 'medium', 'dashed', 'dotted', 'thick', 'double', 'hair', 'mediumDashed', 'dashDot', 'mediumDashDot', 'dashDotDot', 'mediumDashDotDot', 'slantDashDot'];
const HALIGN = ['general', 'left', 'center', 'right', 'fill', 'justify', 'centerContinuous', 'distributed'];
const VALIGN = ['top', 'center', 'bottom', 'justify', 'distributed'];
const UNDERLINE = { 1: 'single', 2: 'double', 0x21: 'singleAccounting', 0x22: 'doubleAccounting' };

// built-in number formats a file may name without defining them: the ones ISO/IEC 29500-1 18.8.30 lists for all languages
// (numfmt.js BUILTIN), and the currency and accounting forms Excel keeps at 5 to 8 and 41 to 44
const EXCELS_OWN = new Set([5, 6, 7, 8, 41, 42, 43, 44]);

// the styles the cells use, as styles.xml, and the map from the .xls XF index to the cellXfs index
function styles(book, used) {
  const color = (icv, tag) => {
    if (icv === 64 || icv === 65) return `<${tag} indexed="${icv}"/>`;
    const rgb = rgbOf(book, icv);
    return rgb ? `<${tag} rgb="FF${rgb}"/>` : '';
  };
  const fontOf = (i) => book.fonts[i < 4 ? i : i - 1] || book.fonts[0] || { sz: 10, name: 'Arial', icv: 0x7fff };
  const fontXml = (f) => {
    let s = '<font>';
    if (f.b) s += '<b/>';
    if (f.i) s += '<i/>';
    if (f.strike) s += '<strike/>';
    if (f.outline) s += '<outline/>';
    if (f.shadow) s += '<shadow/>';
    if (UNDERLINE[f.u]) s += f.u === 1 ? '<u/>' : `<u val="${UNDERLINE[f.u]}"/>`;
    if (f.va === 1 || f.va === 2) s += `<vertAlign val="${f.va === 1 ? 'superscript' : 'subscript'}"/>`;
    s += `<sz val="${f.sz}"/>`;
    if (f.icv !== 0x7fff && f.icv !== 64) s += color(f.icv, 'color');
    s += `<name val="${xAttr(f.name || 'Arial')}"/>`;
    // bFamily is 0 to 5 in [MS-XLS] 2.4.122; some writers put the Windows pitch-and-family byte there (family in the high 4 bits)
    const fam = f.family > 5 ? f.family >> 4 : f.family;
    if (fam > 0 && fam <= 5) s += `<family val="${fam}"/>`;
    if (f.charset) s += `<charset val="${f.charset}"/>`;
    return s + '</font>';
  };
  const fonts = [], fontIx = new Map(), fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'], fillIx = new Map(), borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'], borderIx = new Map();
  const numFmts = [], fmtIx = new Map();
  const intern = (list, map, x) => { let i = map.get(x); if (i === undefined) { i = list.length; list.push(x); map.set(x, i); } return i; };
  const fmtOf = (id) => {
    // a format the file states, or a date format it names by number only whose form depends on the language (27 to 36, 50 to
    // 58): given an id of its own, so its meaning does not depend on the language
    const code = book.fmts[id] !== undefined ? book.fmts[id] : (localFormat(id, book.countries || []) || {}).code;
    if (code !== undefined) {
      if (code === 'General') return 0;
      let k = fmtIx.get(code);
      if (k === undefined) { k = 164 + numFmts.length; numFmts.push(`<numFmt numFmtId="${k}" formatCode="${xAttr(code)}"/>`); fmtIx.set(code, k); }
      return k;
    }
    return BUILTIN[id] || EXCELS_OWN.has(id) ? id : 0; // (0: counted by prepare)
  };
  const xfXml = (x) => {
    if (!x) return '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>';
    const fontId = intern(fonts, fontIx, fontXml(fontOf(x.font)));
    const fillId = x.fls === 0 ? 0 : intern(fills, fillIx, `<fill><patternFill patternType="${FILLS[x.fls] || 'solid'}">${color(x.fg, 'fgColor')}${color(x.bg, 'bgColor')}</patternFill></fill>`);
    const side = (tag, st, icv) => (BORDERS[st] ? `<${tag} style="${BORDERS[st]}">${color(icv, 'color')}</${tag}>` : `<${tag}/>`);
    const bx = `<border${x.diag & 1 ? ' diagonalDown="1"' : ''}${x.diag & 2 ? ' diagonalUp="1"' : ''}>${side('left', x.bl, x.cl)}${side('right', x.br, x.cr)}${side('top', x.bt, x.ct)}${side('bottom', x.bb, x.cb)}${x.diag ? side('diagonal', x.bd, x.cd) : '<diagonal/>'}</border>`;
    const borderId = bx === borders[0] ? 0 : intern(borders, borderIx, bx);
    const numFmtId = fmtOf(x.fmt);
    let al = '';
    if (x.h) al += ` horizontal="${HALIGN[x.h]}"`;
    if (x.v !== 2 && VALIGN[x.v]) al += ` vertical="${VALIGN[x.v]}"`;
    if (x.wrap) al += ' wrapText="1"';
    if (x.rot) al += ` textRotation="${x.rot}"`;
    if (x.indent) al += ` indent="${x.indent}"`;
    if (x.shrink) al += ' shrinkToFit="1"';
    if (x.order) al += ` readingOrder="${x.order}"`;
    const pr = !x.locked || x.hidden ? `<protection${x.locked ? '' : ' locked="0"'}${x.hidden ? ' hidden="1"' : ''}/>` : '';
    return `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"${numFmtId ? ' applyNumberFormat="1"' : ''}${fontId ? ' applyFont="1"' : ''}${fillId ? ' applyFill="1"' : ''}${borderId ? ' applyBorder="1"' : ''}${al ? ' applyAlignment="1"' : ''}${pr ? ' applyProtection="1"' : ''}>${al ? `<alignment${al}/>` : ''}${pr}</xf>`;
  };
  // font 0 of the .xlsx is the workbook's default font (column widths are measured in it): the .xls file's font 0
  intern(fonts, fontIx, fontXml(fontOf(0)));
  const def = book.xfs.length > 15 ? 15 : 0;
  const xfs = [], xfIx = new Map(), map = new Map();
  const add = (i) => { if (map.has(i)) return map.get(i); const k = intern(xfs, xfIx, xfXml(book.xfs[i])); map.set(i, k); return k; };
  add(def);
  for (const i of [...used].sort((a, b) => a - b)) add(i);
  const xml = `${XML}<styleSheet xmlns="${NS}">${numFmts.length ? `<numFmts count="${numFmts.length}">${numFmts.join('')}</numFmts>` : ''}<fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="${borders.length}">${borders.join('')}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  return { xml, map, def };
}

// Before the sentences are made: formulas whose text an .xlsx cannot hold become values, links of other kinds than
// web, mail and file links are left out (each counted), and a workbook whose every sheet is hidden gets its first
// sheet shown (an .xlsx must show one).
export function prepare(book) {
  const c = book.counts;
  c.linksUnsafe = 0; c.linksFile = 0; c.localDates = 0; c.formatsUnknown = 0; c.notNumbers = 0;
  // the cell formats whose number format the file names by a number it does not define: a date format of a language the
  // file does not tell (shown as 2025-01-31), or a number this page has no format for (shown as General)
  const odd = new Map();
  (book.xfs || []).forEach((x, i) => {
    if (!x || book.fmts[x.fmt] !== undefined || BUILTIN[x.fmt] || EXCELS_OWN.has(x.fmt)) return;
    const l = localFormat(x.fmt, book.countries || []);
    if (!l) odd.set(i, 'formatsUnknown'); else if (l.guessed) odd.set(i, 'localDates');
  });
  for (const s of book.sheets) {
    for (const r of s.rows.values()) for (const cell of r.cells) {
      if (cell && cell.t === 'n' && odd.size && odd.has(cell.s)) c[odd.get(cell.s)]++;
      // (NaN or an infinity stored as a number, by a program that is not Excel: an .xlsx has no such number)
      if (cell && cell.t === 'n' && !Number.isFinite(cell.v)) { cell.t = 'e'; cell.v = '#NUM!'; c.notNumbers++; }
      if (cell && cell.f !== undefined && FORMULA_BAD.test(cell.f)) { delete cell.f; delete cell.arr; cell.fwhy = 'characters'; s.kept--; c.kept--; s.values.set('characters', (s.values.get('characters') || 0) + 1); c.formulaValues.set('characters', (c.formulaValues.get('characters') || 0) + 1); }
    }
    for (const l of s.links) {
      if (l.url === undefined) continue;
      // only web, mail, file, network and relative addresses are kept (src/sheet-read/xls-formula.js linkKind); file
      // links counted, and with them network paths (//host/…, which Windows opens as the share \\host\…, a browser as
      // another host): kept as written, as a \\server\share link is
      const kind = linkKind(l.url);
      if (kind === 'unsafe') { l.left = true; c.linksUnsafe++; continue; }
      if (kind === 'file' || kind === 'network-path') c.linksFile++;
      l.target = l.file && /^[A-Za-z]:\\|^\\\\/.test(l.url) ? 'file:///' + l.url : l.url;
    }
  }
  c.shownFirst = book.sheets.every((s) => s.state !== 'visible') ? 1 : 0;
  if (c.shownFirst) book.sheets[0].state = 'visible';
  return book;
}

// what a protected sheet still lets be done ([MS-XLS] 2.5.104 EnhancedProtection: a bit is 1 when it may), as the
// attributes of sheetProtection (0 when it may); without the record, Excel's defaults: only cells can be selected
const MAY = ['formatCells', 'formatColumns', 'formatRows', 'insertColumns', 'insertRows', 'insertHyperlinks', 'deleteColumns', 'deleteRows', 'selectLockedCells', 'sort', 'autoFilter', 'pivotTables', 'selectUnlockedCells'];
const allowed = (fl) => (fl === null || fl === undefined ? '' : MAY.map((n, k) => { const may = !!(fl & (4 << k)), sel = n.startsWith('select'); return may !== sel ? ` ${n}="${sel ? 1 : 0}"` : ''; }).join(''));

const ref = (r, c) => `${colName(c)}${r + 1}`;
const range = (r1, c1, r2, c2) => (r1 === r2 && c1 === c2 ? ref(r1, c1) : `${ref(r1, c1)}:${ref(r2, c2)}`);

export async function xlsxOf(book, { fflate, notes = [], notesSheet = false, onSheet, onProgress } = {}) {
  if (!fflate) throw new Error('no zip engine');
  const enc = new TextEncoder(), chunks = [];
  let failed = null;
  const zip = new fflate.Zip((err, dat) => { if (err) failed = err; else chunks.push(dat); });
  const part = (name, text) => { const f = new fflate.ZipDeflate(name, { level: 6 }); zip.add(f); f.push(enc.encode(text), true); };
  const carried = { formulas: 0, arrays: 0, links: 0 };

  // styles of every cell, row and column
  const used = new Set();
  for (const s of book.sheets) {
    for (const r of s.rows.values()) { if (r.s !== undefined) used.add(r.s); for (const c of r.cells) if (c) used.add(c.s); }
    for (const c of s.cols) used.add(c.s);
  }
  for (const i of [...used]) if (!book.xfs[i]) used.delete(i);
  const st = styles(book, used);
  const sOf = (i) => (st.map.has(i) ? st.map.get(i) : 0);

  // shared strings
  const sst = [], sstIx = new Map();
  const sIndex = (v) => { let i = sstIx.get(v); if (i === undefined) { i = sst.length; sst.push(v); sstIx.set(v, i); } return i; };

  const sheetsOut = [...book.sheets];
  let total = 0, done = 0;
  for (const sh of sheetsOut) for (const r of sh.rows.values()) total += r.cells.length;
  const tell = (k) => { if (onProgress) onProgress({ phase: 'write', sheet: k + 1, sheets: sheetsOut.length, done, total }); };
  const noteRows = notesSheet && notes.length ? notes : null;
  for (const [k, s] of sheetsOut.entries()) {
    const f = new fflate.ZipDeflate(`xl/worksheets/sheet${k + 1}.xml`, { level: 6 });
    zip.add(f);
    let x = `${XML}<worksheet xmlns="${NS}" xmlns:r="${REL}">`;
    // sheetPr
    const pr = [];
    if (s.tabColor !== null && s.tabColor !== undefined && rgbOf(book, s.tabColor)) pr.push(`<tabColor rgb="FF${rgbOf(book, s.tabColor)}"/>`);
    if (s.outline.below === false || s.outline.right === false) pr.push(`<outlinePr${s.outline.below === false ? ' summaryBelow="0"' : ''}${s.outline.right === false ? ' summaryRight="0"' : ''}/>`);
    if (s.fitToPage) pr.push('<pageSetUpPr fitToPage="1"/>');
    const tr = s.transition || {}; // (Lotus 1-2-3 rules for reading and entering formulas)
    if (pr.length || tr.eval || tr.entry) x += `<sheetPr${tr.eval ? ' transitionEvaluation="1"' : ''}${tr.entry ? ' transitionEntry="1"' : ''}>${pr.join('')}</sheetPr>`;
    // view
    const v = s.view;
    let sv = '<sheetView';
    if (k === book.activeTab) sv += ' tabSelected="1"';
    if (v.grid === false) sv += ' showGridLines="0"';
    if (v.formulas) sv += ' showFormulas="1"';
    if (v.headers === false) sv += ' showRowColHeaders="0"';
    if (v.zeros === false) sv += ' showZeros="0"';
    if (v.rtl) sv += ' rightToLeft="1"';
    if (v.outline === false) sv += ' showOutlineSymbols="0"';
    if (v.gridIcv !== undefined && v.gridIcv !== 64 && v.gridIcv < 64) sv += ` defaultGridColor="0" colorId="${v.gridIcv}"`;
    if (v.pageLayout || v.pageBreaks) sv += ` view="${v.pageLayout ? 'pageLayout' : 'pageBreakPreview'}"`;
    const zoom = (v.pageLayout && v.plvZoom) || v.scl || v.zoom;
    if (zoom && zoom !== 100 && zoom >= 10 && zoom <= 400) sv += ` zoomScale="${zoom}"`;
    if ((v.top || v.left) && !s.pane) sv += ` topLeftCell="${ref(v.top || 0, v.left || 0)}"`;
    sv += ' workbookViewId="0"';
    if (s.pane && (s.pane.x || s.pane.y)) {
      const p = s.pane, pane = p.x && p.y ? 'bottomRight' : p.y ? 'bottomLeft' : 'topRight';
      sv += `><pane${p.x ? ` xSplit="${p.x}"` : ''}${p.y ? ` ySplit="${p.y}"` : ''} topLeftCell="${ref(Math.min(p.y, 65535), Math.min(p.x, 255))}" activePane="${pane}" state="frozen"/><selection pane="${pane}"/></sheetView>`;
    } else sv += '/>';
    x += `<sheetViews>${sv}</sheetViews>`;
    // default sizes
    let lvR = 0, lvC = 0;
    for (const r of s.rows.values()) if (r.level > lvR) lvR = r.level;
    for (const c of s.cols) if (c.level > lvC) lvC = c.level;
    const fp = s.format;
    x += `<sheetFormatPr${fp.baseColWidth !== undefined ? ` baseColWidth="${fp.baseColWidth}"` : ''}${fp.colWidth ? ` defaultColWidth="${fp.colWidth}"` : ''} defaultRowHeight="${fp.rowHeight || 12.75}"${fp.customHeight ? ' customHeight="1"' : ''}${fp.zeroHeight ? ' zeroHeight="1"' : ''}${lvR ? ` outlineLevelRow="${lvR}"` : ''}${lvC ? ` outlineLevelCol="${lvC}"` : ''}/>`;
    if (s.cols.length) {
      x += '<cols>' + [...s.cols].sort((a, b) => a.min - b.min).map((c) => `<col min="${c.min + 1}" max="${c.max + 1}" width="${c.width}"${st.map.has(c.s) && sOf(c.s) ? ` style="${sOf(c.s)}"` : ''}${c.hidden ? ' hidden="1"' : ''}${c.custom || c.width ? ' customWidth="1"' : ''}${c.level ? ` outlineLevel="${c.level}"` : ''}${c.collapsed ? ' collapsed="1"' : ''}/>`).join('') + '</cols>';
    }
    x += '<sheetData>';
    const keys = [...s.rows.keys()].sort((a, b) => a - b);
    for (const r of keys) {
      const row = s.rows.get(r);
      let rx = `<row r="${r + 1}"`;
      if (row.ht !== undefined && (row.custom || row.ht !== fp.rowHeight)) rx += ` ht="${row.ht}"${row.custom ? ' customHeight="1"' : ''}`;
      if (row.hidden) rx += ' hidden="1"';
      if (row.s !== undefined && st.map.has(row.s)) rx += ` s="${sOf(row.s)}" customFormat="1"`;
      if (row.level) rx += ` outlineLevel="${row.level}"`;
      if (row.collapsed) rx += ' collapsed="1"';
      let body = '';
      done += row.cells.length;
      for (let c = 0; c < row.cells.length; c++) {
        const cell = row.cells[c];
        if (!cell) continue;
        const s1 = sOf(cell.s);
        const sa = s1 ? ` s="${s1}"` : '';
        let fx = '';
        if (cell.f !== undefined) { fx = cell.arr ? `<f t="array" ref="${cell.arr}">${xFormula(cell.f)}</f>` : `<f>${xFormula(cell.f)}</f>`; carried.formulas++; if (cell.arr) carried.arrays++; }
        const at = ref(r, c);
        if (cell.t === 'z') { if (s1) body += `<c r="${at}"${sa}/>`; continue; }
        if (cell.t === 'n') body += `<c r="${at}"${sa}>${fx}<v>${num(cell.v)}</v></c>`;
        else if (cell.t === 'b') body += `<c r="${at}"${sa} t="b">${fx}<v>${cell.v ? 1 : 0}</v></c>`;
        else if (cell.t === 'e') body += `<c r="${at}"${sa} t="e">${fx}<v>${cell.v}</v></c>`;
        else if (fx) body += `<c r="${at}"${sa} t="str">${fx}<v>${xText(cell.v)}</v></c>`;
        else body += `<c r="${at}"${sa} t="s"><v>${sIndex(cell.v)}</v></c>`;
      }
      if (!body && rx === `<row r="${r + 1}"`) continue;
      x += rx + (body ? `>${body}</row>` : '/>');
      if (x.length >= 1 << 20) { f.push(enc.encode(x), false); x = ''; if (failed) throw failed; tell(k); }
    }
    tell(k);
    x += '</sheetData>';
    if (s.protect && s.protect.sheet) x += `<sheetProtection${s.protect.password ? ` password="${s.protect.password.toString(16).toUpperCase().padStart(4, '0')}"` : ''} sheet="1"${s.protect.objects ? ' objects="1"' : ''}${s.protect.scenarios ? ' scenarios="1"' : ''}${allowed(s.protectFlags)}/>`;
    if (s.autoFilter) {
      const n = book.names.find((m) => m.name === '_xlnm._FilterDatabase' && m.local === k);
      const a = n && /!(\$?[A-Z]+\$?\d+(?::\$?[A-Z]+\$?\d+)?)$/.exec(n.text);
      if (a) x += `<autoFilter ref="${a[1].replace(/\$/g, '')}"/>`;
    }
    // merged ranges and links are written into the sheet's stream a megabyte at a time (a million of them would
    // otherwise be a million small strings at once: 70 times the file's size in memory, research/xls-to-xlsx/amplify.txt)
    const flush = () => { if (x.length >= 1 << 20) { f.push(enc.encode(x), false); x = ''; if (failed) throw failed; } };
    if (s.merges.length) { x += `<mergeCells count="${s.merges.length}">`; for (const [r1, c1, r2, c2] of s.merges) { x += `<mergeCell ref="${range(r1, c1, r2, c2)}"/>`; flush(); } x += '</mergeCells>'; }
    const rels = []; // the relationships part, in pieces of about a megabyte
    let relText = '', relCount = 0, linked = 0;
    for (const l of s.links) {
      let attr = `ref="${range(l.r1, l.c1, l.r2, l.c2)}"`;
      if (l.left) continue;
      if (l.url !== undefined) {
        relText += `<Relationship Id="rId${++relCount}" Type="${REL}/hyperlink" Target="${xAttr(l.target)}" TargetMode="External"/>`;
        if (relText.length >= 1 << 20) { rels.push(relText); relText = ''; }
        attr += ` r:id="rId${relCount}"`;
      }
      if (l.location) attr += ` location="${xAttr(l.location)}"`;
      if (l.tooltip) attr += ` tooltip="${xAttr(l.tooltip)}"`;
      x += `${linked++ ? '' : '<hyperlinks>'}<hyperlink ${attr}/>`;
      flush();
      carried.links++;
    }
    if (relText) rels.push(relText);
    if (linked) x += '</hyperlinks>';
    const po = s.print;
    if (po.h || po.v || po.grid || po.headings) x += `<printOptions${po.h ? ' horizontalCentered="1"' : ''}${po.v ? ' verticalCentered="1"' : ''}${po.headings ? ' headings="1"' : ''}${po.grid ? ' gridLines="1"' : ''}/>`;
    const m = s.margins, su = s.setup;
    if (Object.keys(m).length || su) {
      const ok = (n, d) => (Number.isFinite(n) && n >= 0 && n < 50 ? n : d);
      x += `<pageMargins left="${ok(m.left, 0.75)}" right="${ok(m.right, 0.75)}" top="${ok(m.top, 1)}" bottom="${ok(m.bottom, 1)}" header="${ok(su && su.header, 0.5)}" footer="${ok(su && su.footer, 0.5)}"/>`;
    }
    if (su) {
      let ps = '<pageSetup';
      if (!su.noPrinter) { if (su.paper) ps += ` paperSize="${su.paper}"`; if (su.scale >= 10 && su.scale <= 400) ps += ` scale="${su.scale}"`; ps += ` orientation="${su.portrait ? 'portrait' : 'landscape'}"`; if (su.copies > 1) ps += ` copies="${su.copies}"`; }
      if (su.usePage) ps += ` firstPageNumber="${su.start}" useFirstPageNumber="1"`;
      if (s.fitToPage) ps += ` fitToWidth="${su.fitW}" fitToHeight="${su.fitH}"`;
      if (su.ltr) ps += ' pageOrder="overThenDown"';
      if (su.bw) ps += ' blackAndWhite="1"';
      if (su.draft) ps += ' draft="1"';
      x += ps + '/>';
    }
    // a header or footer without &L, &C or &R is all centre text in .xls; written with &C so every reader takes it so
    const hf = (t) => xText(/&[LCR]/.test(t.replace(/&&/g, '')) ? t : `&C${t}`);
    const h = s.hf || { scale: true, align: true };
    if (s.header || s.footer || h.even || h.first) x += `<headerFooter${h.even ? ' differentOddEven="1"' : ''}${h.first ? ' differentFirst="1"' : ''}${h.scale ? '' : ' scaleWithDoc="0"'}${h.align ? '' : ' alignWithMargins="0"'}>${[['oddHeader', s.header], ['oddFooter', s.footer], ['evenHeader', h.even && h.evenHeader], ['evenFooter', h.even && h.evenFooter], ['firstHeader', h.first && h.firstHeader], ['firstFooter', h.first && h.firstFooter]].map(([tag, t]) => (t ? `<${tag}>${hf(t)}</${tag}>` : '')).join('')}</headerFooter>`;
    const brk = (tag, list, max) => (list.length ? `<${tag} count="${list.length}" manualBreakCount="${list.length}">${list.map(([id, a, z]) => `<brk id="${id}"${a ? ` min="${a}"` : ''} max="${Math.min(z, max)}" man="1"/>`).join('')}</${tag}>` : '');
    x += brk('rowBreaks', s.rowBreaks, 255) + brk('colBreaks', s.colBreaks, 65535);
    x += '</worksheet>';
    f.push(enc.encode(x), true);
    if (rels.length) { const r = new fflate.ZipDeflate(`xl/worksheets/_rels/sheet${k + 1}.xml.rels`, { level: 6 }); zip.add(r); r.push(enc.encode(`${XML}<Relationships xmlns="${PKG}">`), false); for (const t of rels) r.push(enc.encode(t), false); r.push(enc.encode('</Relationships>'), true); }
    if (failed) throw failed;
    if (onSheet) await onSheet(k, sheetsOut.length);
  }
  const names = sheetsOut.map((s) => s.name);
  if (noteRows) {
    let nm = 'Conversion notes';
    for (let i = 2; names.some((n) => n.toLowerCase() === nm.toLowerCase()); i++) nm = `Conversion notes (${i})`;
    names.push(nm);
    const rows = noteRows.map((t, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>${sIndex(t)}</v></c></row>`).join('');
    part(`xl/worksheets/sheet${names.length}.xml`, `${XML}<worksheet xmlns="${NS}"><cols><col min="1" max="1" width="120" customWidth="1"/></cols><sheetData>${rows}</sheetData></worksheet>`);
  }
  // shared strings
  {
    const f = new fflate.ZipDeflate('xl/sharedStrings.xml', { level: 6 });
    zip.add(f);
    let x = `${XML}<sst xmlns="${NS}" count="${sst.length}" uniqueCount="${sst.length}">`;
    for (const s of sst) {
      x += `<si><t${/^\s|\s$|\n/.test(s) ? ' xml:space="preserve"' : ''}>${xText(s)}</t></si>`;
      if (x.length >= 1 << 20) { f.push(enc.encode(x), false); x = ''; }
    }
    f.push(enc.encode(x + '</sst>'), true);
  }
  part('xl/styles.xml', st.xml);
  // workbook
  const pw = book.protect;
  const wbp = pw.structure || pw.windows ? `<workbookProtection${pw.password ? ` workbookPassword="${pw.password.toString(16).toUpperCase().padStart(4, '0')}"` : ''}${pw.structure ? ' lockStructure="1"' : ''}${pw.windows ? ' lockWindows="1"' : ''}/>` : '';
  const sheetsXml = names.map((n, i) => `<sheet name="${xAttr(n)}" sheetId="${i + 1}"${i < sheetsOut.length && sheetsOut[i].state !== 'visible' ? ` state="${sheetsOut[i].state}"` : ''} r:id="rId${i + 1}"/>`).join('');
  // at least one sheet must be visible; the active one must be visible
  let active = book.activeTab;
  if (sheetsOut[active] && sheetsOut[active].state !== 'visible') active = sheetsOut.findIndex((s) => s.state === 'visible');
  if (active < 0) active = 0;
  const dn = book.names.map((n) => `<definedName name="${xAttr(n.name)}"${n.local !== null ? ` localSheetId="${n.local}"` : ''}${n.hidden ? ' hidden="1"' : ''}${n.comment ? ` comment="${xAttr(n.comment)}"` : ''}>${xFormula(n.text)}</definedName>`).join('');
  // read-only recommended, and the password for saving changes; how the workbook is calculated (calcId 0: worked out
  // again when it is opened, unless it is set to manual)
  const sh = book.sharing, cv = book.calc || {};
  const share = sh && (sh.readOnly || sh.password) ? `<fileSharing${sh.readOnly ? ' readOnlyRecommended="1"' : ''}${sh.user ? ` userName="${xAttr(sh.user)}"` : ''}${sh.password ? ` reservationPassword="${sh.password.toString(16).toUpperCase().padStart(4, '0')}"` : ''}/>` : '';
  const calc = `<calcPr calcId="0"${cv.mode === 0 ? ' calcMode="manual"' : cv.mode === 2 ? ' calcMode="autoNoTable"' : ''}${cv.a1 === false ? ' refMode="R1C1"' : ''}${cv.iterate ? ' iterate="1"' : ''}${cv.count !== undefined && cv.count !== 100 ? ` iterateCount="${cv.count}"` : ''}${cv.delta > 0 && cv.delta !== 0.001 && Number.isFinite(cv.delta) ? ` iterateDelta="${num(cv.delta)}"` : ''}${cv.full === false ? ' fullPrecision="0"' : ''}${cv.onSave === false ? ' calcOnSave="0"' : ''}/>`;
  part('xl/workbook.xml', `${XML}<workbook xmlns="${NS}" xmlns:r="${REL}">${share}<workbookPr${book.date1904 ? ' date1904="1"' : ''}/>${wbp}<bookViews><workbookView activeTab="${active}"/></bookViews><sheets>${sheetsXml}</sheets>${dn ? `<definedNames>${dn}</definedNames>` : ''}${calc}</workbook>`);
  const n = names.length;
  part('xl/_rels/workbook.xml.rels', `${XML}<Relationships xmlns="${PKG}">${names.map((x, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${n + 1}" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId${n + 2}" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`);
  // the document properties of the file; the notes go into the description, after the file's own
  const p = book.props || {}, own = (t) => esc(String(t).replace(NOT_XML, ''));
  const core = [['dc:title', p.title], ['dc:subject', p.subject], ['dc:creator', p.creator], ['cp:keywords', p.keywords], ['cp:lastModifiedBy', p.lastModifiedBy], ['cp:category', p.category]].map(([t, v]) => (v ? `<${t}>${own(v)}</${t}>` : '')).join('');
  const dates = [['created', p.created], ['modified', p.modified]].map(([t, v]) => (v ? `<dcterms:${t} xsi:type="dcterms:W3CDTF">${v}</dcterms:${t}>` : '')).join('');
  const about = [p.description ? own(p.description) : '', notes.length ? xText(notes.join('\n')) : ''].filter(Boolean).join('\n');
  part('docProps/core.xml', `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${core}${about ? `<dc:description>${about}</dc:description>` : ''}${dates}</cp:coreProperties>`);
  const app = p.manager || p.company;
  if (app) part('docProps/app.xml', `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">${p.manager ? `<Manager>${own(p.manager)}</Manager>` : ''}${p.company ? `<Company>${own(p.company)}</Company>` : ''}</Properties>`);
  part('_rels/.rels', `${XML}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>${app ? `<Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/>` : ''}</Relationships>`);
  part('[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/>${names.map((x, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${CT}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${CT}.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="${CT}.sharedStrings+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${app ? '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' : ''}</Types>`);
  zip.end();
  if (failed) throw failed;
  return { blob: new Blob(chunks, { type: `${CT}.sheet` }), carried };
}
