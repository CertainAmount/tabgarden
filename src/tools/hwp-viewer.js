// HWP Viewer: opens an HWP 5 or HWPX document (or one chosen inside a ZIP) in this tab and shows it on pages of its own
// paper (size, margins, paragraph and character shapes, table lines and fills as the file gives them), or as text only;
// the text can be copied or saved as TXT, each table saved as CSV, and the pages printed or saved as PDF by the browser.
// 본 제품은 한컴의 HWP 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
// Document text is put on the page as text only (text nodes, textContent); nothing from the file becomes markup. What
// the file says about its look reaches the page as numbers turned into CSS through the CSS object model (element.style
// and the rules of a constructed style sheet whose selectors are made of numbers): no style attribute and no CSS text is
// put together from the file's strings (the page's CSP refuses style attributes anyway); a font name is kept only
// without quotes, backslashes, braces, angle brackets, semicolons and control characters, and goes into a quoted name.
import { T, el, fmt, filePicker, run, addDownload, zipBlob, preloadZip, importAgain, baseName, setStatus, UserError } from '../common.js';
import { detect, checkHwp5, openBytes, listZip, HwpError, setInflater, toText, grid, place, toCsv, LIMITS, PAPER } from '../hwp-read.js';
preloadZip(); // fflate, fetched when idle after load: the ZIP of all tables, and inflating streams the browser refuses
let infl = null, inflTries = 0; // the same module as the ZIP writer's; a new URL only after a failed download
setInflater(() => (infl ||= importAgain('../../vendor/fflate.mjs', import.meta, inflTries++).catch((e) => { infl = null; throw e; })));

const opts = document.getElementById('options');
const num = (n) => Number(n).toLocaleString('en-US');
const ERR = { password: 'hvPassword', distribution: 'hvDistribution', drm: 'hvDrm', hwp3: 'hvHwp3', hwpml: 'hvHwpml', 'not-hwp': 'hvNotHwp', 'not-hwpx': 'hvZipNone', 'too-big': 'hvTooBig', cut: 'hvCut', damaged: 'hvDamaged', empty: 'errEmpty', 'too-many': 'hvTooMany', 'too-deep': 'hvTooDeep', 'cfb-other': 'hvCfbOther' };
const sentence = (e, name) => (e instanceof HwpError ? fmt(T[e.code === 'too-deep' && e.info.xml ? 'hvTooDeepXml' : ERR[e.code] || 'hvDamaged'], { file: name, why: e.info.why || e.code, what: T[{ records: 'hvWhatRecords', paragraphs: 'hvWhatParas', cells: 'hvWhatCells' }[e.info.what]] || '', limit: num(e.info.limit || 0) }) : null);
const extOf = (name) => (/\.([a-z0-9]+)$/i.exec(name || '') || ['', ''])[1].toLowerCase();

// ---------- after choosing: what the file is, before anything is opened ----------
let current = null; // { file, bytes, kind, docs, error }
async function inspect(f) {
  const c = { file: f };
  try {
    if (!f.size) throw new HwpError('empty');
    if (f.size > LIMITS.file) throw new HwpError('too-big');
    const kind = detect(new Uint8Array(await f.slice(0, 32).arrayBuffer()));
    if (kind === 'cfb') { c.bytes = new Uint8Array(await f.arrayBuffer()); checkHwp5(c.bytes); c.kind = 'hwp5'; } // a password or distribution document is refused at once
    else if (kind === 'zip') {
      c.bytes = new Uint8Array(await f.arrayBuffer());
      const l = await listZip(c.bytes);
      if (l.hwpx) c.kind = 'hwpx';
      else if (!l.docs.length) throw new HwpError('not-hwpx');
      else { c.kind = 'zip'; c.docs = l.docs; c.read = l.read; }
    } else throw new HwpError(kind === 'hwp3' ? 'hwp3' : kind === 'xml' ? 'hwpml' : kind === 'empty' ? 'empty' : 'not-hwp');
  } catch (e) {
    c.error = sentence(e, f.name) || fmt(T.errUnknownFile, { file: f.name });
    if (!(e instanceof HwpError)) console.warn(e);
  }
  return c;
}
function describe(c) {
  if (c.error) return [el('p', { class: 'hv-err' }, c.error)];
  const ext = extOf(c.file.name);
  const named = (real) => (ext && ext !== real ? ' ' + fmt(T.hvNamed, { ext, real: real === 'hwp' ? T.hvRealHwp : real === 'hwpx' ? T.hvRealHwpx : T.hvRealZip }) : '');
  if (c.kind === 'hwp5') return [el('p', { class: 'hv-info' }, fmt(T.hvIs5, { file: c.file.name }) + named('hwp'))];
  if (c.kind === 'hwpx') return [el('p', { class: 'hv-info' }, fmt(T.hvIsX, { file: c.file.name }) + named('hwpx'))];
  const pick = el('select', { id: 'hv-doc' }, ...c.docs.map((d, i) => el('option', { value: String(i) }, d.name)));
  return [el('p', { class: 'hv-info' }, fmt(c.docs.length === 1 ? T.hvIsZipOne : T.hvIsZip, { file: c.file.name, n: c.docs.length }) + named('zip')), el('label', { class: 'wide' }, T.hvDocLabel, ' ', pick)];
}
let chosen = 0;
async function choose(files) {
  const f = files[0], n = ++chosen;
  if (!f) { current = null; opts.replaceChildren(); return; }
  const c = { file: f, reading: true };
  current = c;
  c.ready = inspect(f).then((r) => { Object.assign(c, r, { reading: false }); if (n === chosen) opts.replaceChildren(...describe(c)); });
}
const picker = filePicker({ accept: 'application/x-hwp,application/hwp+zip,application/zip', multiple: false, reorder: false, skipped: T.hvSkipped, onChange: (files) => choose(files) });

// ---------- drawing the document ----------
let urls = [];
const freeUrls = () => { for (const u of urls.splice(0)) URL.revokeObjectURL(u); };
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', bmp: 'image/bmp' };
function pacer(ms = 10) { let last = performance.now(); return async () => { if (performance.now() - last > ms) { await new Promise((r) => setTimeout(r, 0)); last = performance.now(); } }; }

const picUrl = new WeakMap(); // one object URL per picture, shared by both views
function partNode(x, ctx) {
  if (typeof x === 'string') return document.createTextNode(x);
  if (x.t === 'eq') return el('code', { class: 'hv-eq' }, x.script);
  if (x.t === 'note') return el('sup', { class: 'hv-ref' }, `[${x.n}]`);
  if (x.t === 'obj') return el('span', { class: 'hv-gap' }, T.hvObj);
  if (x.t === 'pic') {
    const n = ++ctx.pic;
    if (x.bytes && MIME[x.ext]) {
      let u = picUrl.get(x);
      if (!u) { u = URL.createObjectURL(new Blob([x.bytes], { type: MIME[x.ext] })); urls.push(u); picUrl.set(x, u); }
      const img = el('img', { class: 'hv-pic', src: u, alt: fmt(T.hvPicAlt, { n }), loading: 'lazy', decoding: 'async' });
      // on the pages: the size the document gives (width and height attributes keep the space while it loads)
      if (ctx.paper && x.w > 0 && x.h > 0) { const w = Math.round(clamp(x.w / HU, 1, 6000)), h = Math.round(clamp(x.h / HU, 1, 9000)); img.width = w; img.height = h; img.style.aspectRatio = `${w} / ${h}`; } // the document's proportions, not the picture's own
      return img;
    }
    return el('span', { class: 'hv-gap' }, fmt(x.ext ? T.hvNoPic : T.hvNoPicLink, { n, ext: (x.ext || '').toUpperCase() }));
  }
  return document.createTextNode('');
}
async function blockNodes(blocks, ctx, into) {
  for (const x of blocks) {
    await ctx.pace();
    if (x.empty) continue; // a line on the pages, nothing in the text
    if (x.t === 'p') {
      const p = el('p', { class: x.level === 1 ? 'hv-p hv-h1' : x.level === 2 ? 'hv-p hv-h2' : 'hv-p' });
      for (const part of x.parts) p.append(partNode(part, ctx));
      into.append(p);
    } else if (x.t === 'table') into.append(await tableNode(x, ctx));
  }
}
async function tableNode(t, ctx) {
  const { rows, cols, at } = place(t);
  const bar = el('div', { class: 'hv-tbar' }, el('span', {}, fmt(T.hvTable, { n: t.n, cols: num(cols), rows: num(rows) })), ' ',
    el('button', { type: 'button', class: 'btn small hv-csv', 'data-table': String(t.n), 'aria-label': fmt(T.hvCsvN, { n: t.n }) }, T.hvCsv));
  const byRow = Array.from({ length: rows }, () => []);
  for (const a of at) byRow[a.r].push(a);
  const tbody = el('tbody');
  for (const list of byRow) {
    await ctx.pace();
    const tr = el('tr');
    list.sort((a, b) => a.c - b.c);
    for (const a of list) {
      const td = el('td');
      if (a.cs > 1) td.colSpan = a.cs;
      if (a.rs > 1) td.rowSpan = a.rs;
      for (const x of [a.cell, ...a.more]) await blockNodes(x.blocks, ctx, td); // cells a damaged file put on top of this one keep their text here
      tr.append(td);
    }
    tbody.append(tr);
  }
  const wrap = el('div', { class: 'hv-wrap', role: 'region', 'aria-label': fmt(T.hvTableName, { n: t.n }) }, el('table', { class: 'hv-table' }, tbody));
  wide.observe(wrap);
  return el('div', { class: 'hv-tblock' }, bar, wrap);
}
// A table wider than the page scrolls sideways in its box; such a box gets keyboard focus so it can be scrolled.
// Checked when the box is laid out or changes size (a ResizeObserver), not all at once: reading the widths of every
// table forced the whole document to be laid out in one 700 ms task (400 tables, measured 2026-11-30).
const wide = new ResizeObserver((list) => { for (const { target: w } of list) { if (w.scrollWidth > w.clientWidth + 1) w.tabIndex = 0; else w.removeAttribute('tabindex'); } });

// ---------- the pages: the document on sheets of its own paper ----------
// Lengths in the file are HWPUNIT (1/7200 inch); CSS px are 1/96 inch, so 75 HWPUNIT make a px. Every value is a
// number, clamped to a range before it becomes a CSS length.
const HU = 75;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(+v) ? +v : 0));
const len = (hu, lo = -3000, hi = 6000) => `${Math.round(clamp(hu / HU, lo, hi) * 100) / 100}px`;
const rgb = (c) => (Array.isArray(c) && c.length === 3 ? `rgb(${c.map((v) => Math.round(clamp(v, 0, 255))).join(' ')})` : '');
const fontName = (s) => String(s || '').replace(/["'\\{}<>;\u0000-\u001f\u007f]/g, '').trim().slice(0, 64);
const SANS = ['Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans KR', 'Noto Sans CJK KR', 'NanumGothic', 'sans-serif'];
const SERIF_KO = ['AppleMyungjo', 'Batang', 'Noto Serif KR', 'Noto Serif CJK KR', 'NanumMyeongjo', 'serif'];
const quoted = (n) => (/^(sans-serif|serif)$/.test(n) ? n : `"${n}"`);
let sheet = null; // the style sheet of the document shown (replaced when another is opened)
// One rule per character shape (.hv-c<id>), paragraph shape (.hv-q<id>) and border/fill (td.hv-b<id>): the selectors are
// made of the numeric ids only, and the declarations are set one property at a time (CSSStyleDeclaration), from numbers.
function docSheet(doc, pages) {
  const s = new CSSStyleSheet();
  const rule = (sel) => s.cssRules[s.insertRule(`${sel} {}`, s.cssRules.length)].style;
  for (const [id, c] of doc.styles.char) {
    if (!Number.isInteger(id)) continue;
    const st = rule(`.hv-paper .hv-c${id}`);
    let pt = c.size > 0 ? clamp(c.size / 100, 1, 300) : null;
    if (c.sup || c.sub) { st.verticalAlign = c.sup ? 'super' : 'sub'; if (pt) pt *= 0.7; }
    if (pt) st.fontSize = `${Math.round(pt * 4 / 3 * 100) / 100}px`;
    if (c.bold) st.fontWeight = '700';
    if (c.italic) st.fontStyle = 'italic';
    const deco = [c.under === 1 && 'underline', c.under === 2 && 'overline', c.strike && 'line-through'].filter(Boolean);
    if (deco.length) st.textDecorationLine = deco.join(' ');
    if (c.color) st.color = rgb(c.color);
    if (c.spacing) st.letterSpacing = `${clamp(c.spacing, -50, 50) / 100}em`;
    const names = (c.fonts || []).map(fontName).filter(Boolean);
    st.fontFamily = [...names, ...(c.serif ? SERIF_KO : SANS)].map(quoted).join(', ');
  }
  for (const [id, q] of doc.styles.para) {
    if (!Number.isInteger(id)) continue;
    const st = rule(`.hv-paper .hv-q${id}`);
    st.textAlign = q.align === 'distribute' ? 'justify' : q.align;
    if (q.align === 'distribute') st.textAlignLast = 'justify';
    // a negative indent hangs the lines after the first (내어쓰기): they start that much further in
    st.paddingLeft = len(q.left + Math.max(0, -q.indent), 0); st.paddingRight = len(q.right, 0);
    st.textIndent = len(q.indent); st.paddingTop = len(q.top, 0, 600); st.paddingBottom = len(q.bottom, 0, 600);
    const l = q.line || {};
    if (l.type === 'percent' && l.v > 0) st.lineHeight = String(clamp(l.v, 50, 500) / 100);
    else if (l.type === 'fixed' && l.v > 0) st.lineHeight = len(l.v, 1, 400);
    else if (l.type === 'space') st.lineHeight = `calc(1.15em + ${len(l.v, 0, 400)})`;
  }
  for (const [id, b] of doc.styles.border) {
    if (!Number.isInteger(id)) continue;
    const st = rule(`.hv-paper td.hv-b${id}, .hv-paper table.hv-b${id}`); // a cell's, or a whole table's, lines and fill
    ['Left', 'Right', 'Top', 'Bottom'].forEach((side, k) => {
      const x = b.sides[k] || {}, none = !x.type || x.type === 'none';
      st[`border${side}Style`] = none ? 'none' : x.type;
      if (!none) { st[`border${side}Width`] = `${Math.round(Math.max(x.type === 'double' ? 3 : 1, clamp(x.mm, 0, 10) * 96 / 25.4) * 100) / 100}px`; st[`border${side}Color`] = rgb(x.color) || '#000'; }
    });
    if (b.fill) st.backgroundColor = rgb(b.fill);
  }
  // printing: the first section's paper for every printed page, other papers by name (CSS named pages); the margins
  // of the paper become the printed page's margins, so a section longer than a sheet breaks onto more sheets
  pages.forEach((pg, i) => {
    const mm = (hu) => Math.round(clamp(hu, 0, 2e6) / 7200 * 25.4 * 100) / 100;
    const size = `size: ${mm(pg.w)}mm ${mm(pg.h)}mm; margin: ${mm(pg.top + pg.header)}mm ${mm(pg.right)}mm ${mm(pg.bottom + pg.footer)}mm ${mm(pg.left + pg.gutter)}mm`;
    if (i === 0) s.insertRule(`@page { ${size} }`, s.cssRules.length);
    s.insertRule(`@page hvs${i} { ${size} }`, s.cssRules.length);
  });
  document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter((x) => x !== sheet), s];
  sheet = s;
}
// a paper as the page uses it: sizes in HWPUNIT within reason, margins smaller than the sheet
function sheetOf(p) {
  const w = clamp(p.w, 3750, 450000), h = clamp(p.h, 3750, 675000), m = (v, of) => clamp(v, 0, of * 0.45);
  return { w, h, left: m(p.left, w), right: m(p.right, w), top: m(p.top, h), bottom: m(p.bottom, h), header: m(p.header, h * 0.2), footer: m(p.footer, h * 0.2), gutter: m(p.gutter, w * 0.2) };
}
// Text the file colours white or nearly so is meant to stand on a dark ground: a cell or table fill, or a picture,
// gradation, drawing or page background. When the ground this page actually draws behind it (the nearest cell or table
// fill, else the white paper) is light, such text would vanish, so it is shown in black and counted (ctx.inked).
const luma = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
const PALE = 0.7, DARK = 0.25; // relative luminance: text at 0.7 or more is "nearly white" (#DBDBDB and lighter); a ground under 0.25 is dark (#898989 and darker)
// (ctx.back 'picture': a picture fill the page did draw; whether it is light or dark is not known, so the colour stays)
const lost = (ctx, cs) => { const c = ctx.styles.char.get(cs); return ctx.back !== 'picture' && !!(c && c.color && luma(c.color) >= PALE && luma(ctx.back || [255, 255, 255]) >= DARK); };
// A picture fill (a cell's or table's background) stored in the document as JPG, PNG, GIF or BMP: drawn as the box's CSS
// background from the same kind of object URL the pictures use (the CSP allows blob: images), stretched, tiled or
// placed as the file says. Returns whether it was drawn.
function fillPicture(node, b, ctx) {
  const p = b && b.pic;
  if (!p || !p.bytes || !MIME[p.ext]) return false;
  let u = picUrl.get(p);
  if (!u) { u = URL.createObjectURL(new Blob([p.bytes], { type: MIME[p.ext] })); urls.push(u); picUrl.set(p, u); }
  node.style.backgroundImage = `url("${u}")`; // an object URL this page made: blob:, the page's origin and a UUID
  if (p.mode === 'tile') node.style.backgroundRepeat = 'repeat';
  else { node.style.backgroundRepeat = 'no-repeat'; if (p.mode === 'stretch') node.style.backgroundSize = '100% 100%'; else node.style.backgroundPosition = p.mode; }
  ctx.fills++;
  return true;
}
const ink = (node, ctx, text) => { node.classList.add('hv-ink'); ctx.inked += String(text).replace(/\s/g, '').length; };
function paperPara(x, ctx) {
  const st = ctx.styles, cls = ['hv-p'];
  if (x.ps != null && st.para.has(x.ps)) cls.push(`hv-q${x.ps}`);
  const strings = x.ss.filter((v, i) => typeof x.parts[i] === 'string');
  const one = strings.length && strings.every((v) => v === strings[0]) ? strings[0] : x.empty ? x.cs : null;
  if (one != null && st.char.has(one)) cls.push(`hv-c${one}`); // one character shape for the whole paragraph: on the paragraph
  const p = el('p', { class: cls.join(' ') });
  if (x.empty) { p.classList.add('hv-blank'); p.append(el('br')); return p; }
  if (one != null && lost(ctx, one)) ink(p, ctx, x.parts.filter((v) => typeof v === 'string').join(''));
  x.parts.forEach((part, i) => {
    const cs = x.ss[i];
    if (typeof part === 'string' && one == null && cs != null && st.char.has(cs)) { const sp = el('span', { class: `hv-c${cs}` }, part); if (lost(ctx, cs)) ink(sp, ctx, part); p.append(sp); }
    else p.append(partNode(part, ctx));
  });
  return p;
}
async function paperTable(t, ctx) {
  const { rows, cols, at, mode } = place(t);
  // column widths: from the cells one column wide, then from wider cells over the columns still without one
  const cw = new Array(cols).fill(0);
  if (mode === 'spans') {
    for (const a of at) if (a.cs === 1 && a.cell.w > 0 && !cw[a.c]) cw[a.c] = a.cell.w;
    for (const a of at.filter((a) => a.cs > 1 && a.cell.w > 0).sort((a, b) => a.cs - b.cs)) {
      let known = 0; const open = [];
      for (let c = a.c; c < a.c + a.cs; c++) if (cw[c]) known += cw[c]; else open.push(c);
      for (const c of open) cw[c] = Math.max(1, a.cell.w - known) / open.length;
    }
  }
  const sized = cw.every((w) => w > 0);
  const table = el('table', { class: 'hv-table' });
  const border = (id) => (id != null && ctx.styles.border.has(id) ? ctx.styles.border.get(id) : null);
  const tb = border(t.bf);
  if (tb) table.classList.add(`hv-b${t.bf}`); // the table's own lines and fill (behind cells without a fill)
  const back = ctx.back, tableBack = fillPicture(table, tb, ctx) ? 'picture' : (tb && tb.fill) || back;
  let spot = null; // a table at the top of the sheet: where across the sheet, and drawn smaller when wider than it may be
  if (sized) {
    const total = cw.reduce((s, w) => s + w, 0);
    table.style.width = len(total, 0, 20000); table.style.tableLayout = 'fixed';
    const cg = el('colgroup'); for (const w of cw) { const col = el('col'); col.style.width = len(w, 0, 20000); cg.append(col); } table.append(cg);
    if (!ctx.depth && ctx.sheet) {
      // measured from the paper's edge (or from the page's margins) by the file, a table keeps that place; one measured
      // from the column or paragraph sits left, centred or right in the text area. A table wider than its room (the
      // paper for one measured from the paper, else the text area) is drawn smaller (zoom) so that all of it shows.
      const sh = ctx.sheet, bodyL = sh.left + sh.gutter, bw = Math.max(1, sh.w - bodyL - sh.right);
      const fromPaper = !t.inline && t.rel === 'paper', fromPage = !t.inline && t.rel === 'page';
      // (150 HWPUNIT, 2 px, for the outer lines: with collapsed borders half of each is drawn outside the columns)
      const room = (fromPaper ? sh.w : bw) - 150, z = Math.min(1, room / total), w = total * z;
      const align = t.inline ? ctx.styles.para.get(t.ps)?.align : t.halign;
      const origin = fromPaper ? -bodyL : 0, dx = fromPaper || fromPage ? t.dx || 0 : 0;
      let x = align === 'center' ? origin + (room - w) / 2 + dx : align === 'right' ? origin + room - w - dx : origin + dx;
      x = Math.min(Math.max(x, -bodyL + 75), sh.w - bodyL - w - 75); // on the paper (with the 1 px of its outer line)
      spot = { x, w, z };
      if (z < 0.999) table.style.zoom = String(Math.round(z * 10000) / 10000);
      if (z < 0.99) ctx.shrunk++; // smaller by 1 % or more: said in the note
    }
  }
  if (t.inline ? ctx.styles.para.get(t.ps)?.align === 'center' : t.halign === 'center') table.classList.add('hv-mid');
  else if (t.inline ? ctx.styles.para.get(t.ps)?.align === 'right' : t.halign === 'right') table.classList.add('hv-end');
  const byRow = Array.from({ length: rows }, () => []);
  for (const a of at) byRow[a.r].push(a);
  const tbody = el('tbody');
  for (const list of byRow) {
    await ctx.pace();
    const tr = el('tr');
    list.sort((a, b) => a.c - b.c);
    for (const a of list) {
      const c = a.cell, td = el('td');
      if (a.cs > 1) td.colSpan = a.cs;
      if (a.rs > 1) td.rowSpan = a.rs;
      if (c.bf != null && ctx.styles.border.has(c.bf)) td.className = `hv-b${c.bf}`;
      const picCell = fillPicture(td, border(c.bf), ctx);
      if (c.va) td.style.verticalAlign = c.va;
      if (a.rs === 1 && c.h > 0) td.style.height = len(c.h, 0, 9000);
      if (c.pad) { const [l, r, tp, b] = c.pad; td.style.padding = `${len(tp, 0, 200)} ${len(r, 0, 200)} ${len(b, 0, 200)} ${len(l, 0, 200)}`; }
      const cb = border(c.bf);
      ctx.back = picCell ? 'picture' : (cb && cb.fill) || tableBack; // the ground drawn behind this cell's text
      ctx.depth++;
      for (const x of [c, ...a.more]) await paperBlocks(x.blocks, ctx, td);
      ctx.depth--; ctx.back = back;
      tr.append(td);
    }
    tbody.append(tr);
  }
  table.append(tbody);
  const wrap = el('div', { class: 'hv-wrap', role: 'region', 'aria-label': fmt(T.hvTableName, { n: t.n }) }, table);
  if (spot) { wrap.classList.add('hv-placed'); wrap.style.width = len(spot.w, 0, 20000); wrap.style.marginLeft = len(spot.x, -6000, 6000); }
  else wide.observe(wrap);
  if (!ctx.depth && rows > 1) {
    // where the table may be split between sheets: after row r unless a cell merged down over rows r and r + 1 (that
    // block of rows stays together); its title rows (the leading rows whose cells the file marks as header cells), drawn
    // again on each sheet it goes on to when the file asks for that (HWPX repeatHeader)
    const okAfter = new Array(rows).fill(true);
    for (const a of at) for (let r = a.r; r < a.r + a.rs - 1; r++) okAfter[r] = false;
    let head = 0;
    if (t.repeat) while (head < rows - 1 && byRow[head].length && byRow[head].every((a) => a.cell.head)) head++;
    splits.set(wrap, { okAfter, head });
  }
  return wrap;
}
const splits = new WeakMap(); // a sheet table -> { okAfter, head }
// A copy of a drawn node made with the DOM and CSSOM only (no style attribute is copied as text: the CSP refuses it)
function copyNode(n) {
  if (n.nodeType !== 1) return n.cloneNode(false);
  const c = document.createElement(n.tagName);
  for (const a of n.attributes) if (a.name !== 'style') c.setAttribute(a.name, a.value);
  if (n.style.cssText) c.style.cssText = n.style.cssText;
  for (const k of n.childNodes) c.append(copyNode(k));
  return c;
}
// Splits a sheet table (wrap) at row boundaries into parts: the rows' heights are read once (after one layout), and
// the parts are made from them: the first fits in `first` px, every next one in `full` px with the title rows drawn
// again (aria-hidden copies: their text is in the first part). Returns the parts' wraps, the first being `wrap` itself;
// null when the table cannot be split.
function splitTable(wrap, first, full, scale) {
  const info = splits.get(wrap), table = wrap.querySelector('table'), tbody = table && table.tBodies[0];
  if (!info || !tbody) return null;
  const trs = [...tbody.rows], top = table.getBoundingClientRect().top;
  const bottom = trs.map((tr) => (tr.getBoundingClientRect().bottom - top) / scale);
  const at = (i) => (i < 0 ? 0 : bottom[i]);
  const headH = info.head ? at(info.head - 1) : 0;
  const cuts = []; let from = 0, room = first;
  while (from < trs.length) {
    let end = -1;
    for (let i = from; i < trs.length; i++) { if (at(i) - at(from - 1) + (from ? headH : 0) > room) break; if (info.okAfter[i] || i === trs.length - 1) end = i; }
    if (end < 0) {
      if (!cuts.length && from === 0 && room < full) { cuts.push(-1); room = full; continue; } // nothing fits here: all of it starts on the next sheet
      end = from; while (end < trs.length - 1 && !info.okAfter[end]) end++; // a block of rows taller than a sheet: it stays together
    }
    cuts.push(end); from = end + 1; room = full;
  }
  if (cuts.length < 2) return null;
  const parts = [];
  let start = 0;
  cuts.forEach((end, k) => {
    if (end < start) { parts.push(null); return; }
    if (k === 0 || (k === 1 && cuts[0] < 0)) { start = end + 1; parts.push(wrap); return; } // the table's own box holds its first rows
    const t2 = document.createElement('table'); t2.className = table.className; t2.style.cssText = table.style.cssText;
    const cg = table.querySelector('colgroup'); if (cg) t2.append(copyNode(cg));
    const b2 = document.createElement('tbody');
    for (let h = 0; h < info.head; h++) { const c = copyNode(trs[h]); c.setAttribute('aria-hidden', 'true'); c.classList.add('hv-repeat'); b2.append(c); }
    for (let i = start; i <= end; i++) b2.append(trs[i]); // the rows themselves move: their text is on the page once
    t2.append(b2);
    const w2 = document.createElement('div'); w2.className = wrap.className + ' hv-cont'; w2.style.cssText = wrap.style.cssText;
    w2.append(t2); parts.push(w2);
    start = end + 1;
  });
  return parts;
}
async function paperBlocks(blocks, ctx, into) {
  for (const x of blocks) { await ctx.pace(); into.append(x.t === 'table' ? await paperTable(x, ctx) : paperPara(x, ctx)); }
}
// The pages: a section starts a new sheet of its paper, and so does a page break the file marks (a paragraph that
// starts a page, or a paragraph shape "page break before"). Within a section a block (a paragraph or a whole table)
// that would end below the sheet's text area goes to a new sheet; a block is never cut, so a table or paragraph taller
// than the text area makes its sheet longer. Where lines break inside a paragraph is the browser's doing.
async function drawPages(doc, box, ctx) {
  const holder = el('div', { class: 'hv-pages' });
  box.append(holder);
  const papers = doc.sections.map((s) => sheetOf(s.page || PAPER));
  docSheet(doc, papers);
  // the sheet being filled waits in a hidden box of its own: measuring it then lays out that box only, not every sheet
  // drawn before it (a 400-table document took 51 s when the sheet was measured among 800 others); a full sheet moves
  // to the others
  // (outside the article, with the same classes and language: choosing Text only while the pages are drawn hides the
  // article, and a hidden box measures 0)
  const stage = el('div', { class: 'hv-paper hv-stage', 'aria-hidden': 'true' });
  if (box.lang) stage.lang = box.lang;
  document.body.append(stage);
  let refit = null;
  ctx.stop = () => { stage.remove(); if (refit) refit.disconnect(); }; // another document opened meanwhile
  const avail = () => Math.max(100, holder.clientWidth);
  let page = null, body = null, used = 0, room = 0, wpx = 0, done = [];
  const fit = (p) => { p.style.zoom = String(Math.min(1, avail() / (parseFloat(p.style.width) || 1))); };
  const finish = () => { if (page) { page.classList.add('hv-done'); holder.append(page); done.push(page); } };
  const newPage = (pg, i, why) => { // why: what started the sheet (section, break, flow), for our page counts
    finish();
    page = el('div', { class: 'hv-page', 'data-start': why }); body = el('div', { class: 'hv-body' }); page.append(body);
    wpx = pg.w / HU;
    page.style.width = len(pg.w, 50, 6000); page.style.minHeight = len(pg.h, 50, 9000);
    page.style.padding = `${len(pg.top + pg.header, 0)} ${len(pg.right, 0)} ${len(pg.bottom + pg.footer, 0)} ${len(pg.left + pg.gutter, 0)}`;
    page.style.page = `hvs${i}`;
    room = (pg.h - pg.top - pg.header - pg.bottom - pg.footer) / HU; used = 0;
    fit(page); stage.append(page);
  };
  // A block that ends below the text area moves to a new sheet, unless it is the first on its sheet. Blocks are added
  // 12 at a time and measured together (one layout for 12; measuring each alone cost 1.4 ms a block on a 400-table
  // document); those from the first that does not fit on move on.
  let pending = [];
  const settle = (si) => {
    while (pending.length) {
      const scale = page.getBoundingClientRect().width / wpx || 1, top = body.getBoundingClientRect().top;
      // (the first block on a sheet stays even if it does not fit, unless it is a table that can be split)
      const j = pending.findIndex((n, k) => (used + k > 0 || splits.has(n)) && (n.getBoundingClientRect().bottom - top) / scale > room + 0.5);
      if (j < 0) { used += pending.length; pending = []; return; }
      const move = pending.slice(j);
      // a table that does not fit: split between rows, as much as fits staying on this sheet
      const parts = splits.has(move[0]) && splitTable(move[0], room - (move[0].getBoundingClientRect().top - top) / scale, room, scale);
      if (!parts && used + j === 0) { used = 1; pending = pending.slice(1); continue; } // a table first on its sheet that cannot be split: the sheet grows
      if (parts) {
        const rest = move.slice(1);
        for (const n of rest) n.remove();
        let first = true;
        for (const part of parts) {
          if (!part) { move[0].remove(); newPage(papers[si], si, 'flow'); first = false; continue; } // all of it on the next sheet
          if (part === move[0]) { if (!first) body.append(part); first = false; continue; }
          newPage(papers[si], si, 'flow'); body.append(part); first = false;
        }
        used = 1; // the last part, on this sheet; what came after it follows
        for (const n of rest) body.append(n);
        pending = rest;
        continue;
      }
      // only empty lines left over: they would start a sheet with nothing on it (4 such sheets in the public samples),
      // so they are left out; they hold no text
      if (move.every((n) => n.classList.contains('hv-blank'))) { for (const n of move) n.remove(); used += j; pending = []; return; }
      newPage(papers[si], si, 'flow'); for (const n of move) body.append(n);
      pending = move;
    }
  };
  const place1 = (node, si) => { body.append(node); pending.push(node); if (pending.length >= 12) settle(si); };
  const breakPage = (si) => { settle(si); if (used) newPage(papers[si], si, 'break'); };
  for (let si = 0; si < doc.sections.length; si++) {
    const from = doc.sections[si].from, to = si + 1 < doc.sections.length ? doc.sections[si + 1].from : doc.blocks.length;
    if (si) settle(si - 1);
    newPage(papers[si], si, 'section');
    ctx.sheet = papers[si];
    for (let i = from; i < to; i++) {
      await ctx.pace();
      const x = doc.blocks[i];
      if (x.brk) breakPage(si);
      place1(x.t === 'table' ? await paperTable(x, ctx) : paperPara(x, ctx), si);
    }
  }
  const last = doc.sections.length - 1;
  if (doc.notes.length) { // notes after the text, on the last sheet (or the next ones)
    place1(el('p', { class: 'hv-p hv-h2' }, T.hvNotes), last);
    const ol = el('ol', { class: 'hv-notes' });
    for (const n of doc.notes) { const li = el('li'); await paperBlocks(n, ctx, li); ol.append(li); }
    place1(ol, last);
  }
  settle(last);
  finish(); stage.remove();
  // narrower than a sheet (a phone): each sheet is drawn smaller, to the width there is (CSS zoom), never wider
  let queued = false;
  refit = new ResizeObserver(() => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; for (const p of done) fit(p); }); });
  refit.observe(holder);
  return holder;
}

// ---------- saving and copying ----------
let shown = null; // { doc, name, text }
function save(blob, name) { const u = URL.createObjectURL(blob); const a = el('a', { href: u, download: name, hidden: '' }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); }
document.getElementById('output').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b || !shown) return;
  if (b.classList.contains('hv-csv')) {
    const n = +b.dataset.table, t = shown.doc.tables[n - 1];
    const { text, guarded } = toCsv(grid(t));
    const name = `${shown.name}-table-${n}.csv`;
    save(new Blob([text], { type: 'text/csv;charset=utf-8' }), name);
    setStatus(fmt(T.hvCsvSaved, { n, name }) + (guarded ? ' ' + fmt(T.hvGuarded, { k: guarded }) : ''), 'ok');
  } else if (b.id === 'hv-copy') {
    let ok = false;
    try { await navigator.clipboard.writeText(shown.text); ok = true; } catch {
      const ta = el('textarea', { class: 'vh', 'aria-hidden': 'true' }); ta.value = shown.text; document.body.append(ta); ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; } ta.remove(); b.focus();
    }
    setStatus(ok ? fmt(T.hvCopied, { n: num([...shown.text].length) }) : T.hvCopyFailed, ok ? 'ok' : 'err');
  } else if (b.id === 'hv-print') print();
});

// The text only: paragraphs and tables in reading order, headings marked by size, each table with its CSV button.
// Drawn the first time it is chosen.
async function drawText(doc, box, out) {
  box.hidden = true; out.append(box);
  const ctx = { pic: 0, pace: pacer() };
  // the top-level blocks go in groups of about 40 (a table ends its group): groups off screen are laid out only when
  // scrolled to (style.css .hv-chunk), which kept the main thread free while a document of 400 tables was drawn
  for (let i = 0; i < doc.blocks.length;) {
    const chunk = el('div', { class: 'hv-chunk' }), part = [];
    while (i < doc.blocks.length && part.length < 40) { const x = doc.blocks[i++]; part.push(x); if (x.t === 'table') break; }
    box.append(chunk);
    await blockNodes(part, ctx, chunk);
  }
  if (doc.notes.length) {
    const ol = el('ol', { class: 'hv-notes' });
    for (const n of doc.notes) { const li = el('li'); await blockNodes(n, ctx, li); ol.append(li); }
    box.append(el('p', { class: 'hv-p hv-h2' }, T.hvNotes), ol);
  }
  return box;
}
document.getElementById('output').addEventListener('change', async (e) => {
  if (e.target.name !== 'hv-view' || !shown) return;
  const me = shown, text = e.target.value === 'text';
  if (text && !me.flow) me.flow = me.textView();
  const flow = me.flow && await me.flow;
  if (shown !== me) return;
  document.querySelector('#output .hv-paper').hidden = text;
  if (flow) flow.hidden = !text;
});

// the two columns of a wide screen (style.css .tool.hv-open) start with the press of Open document, so the buttons move
// at once, as part of the press, and not later when the document is drawn (a layout shift of 0.26 at 1280 px)
const tool = document.querySelector('.tool');
document.getElementById('run').addEventListener('click', () => { if (picker.files[0]) tool.classList.add('hv-open'); }, { capture: true });
document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const f = picker.files[0];
  if (!f) throw new UserError(T.needFile);
  if (!current || current.file !== f) await choose([f]);
  const c = current;
  await c.ready;
  if (c.error) { if (!shown) tool.classList.remove('hv-open'); throw new UserError(c.error); }
  if (shown && shown.stop) shown.stop();
  freeUrls(); shown = null; wide.disconnect();
  let doc, name = f.name;
  try {
    let bytes = c.bytes || new Uint8Array(await f.arrayBuffer());
    if (c.kind === 'zip') { const d = c.docs[+(document.getElementById('hv-doc')?.value || 0)] || c.docs[0]; name = d.name.split('/').pop(); bytes = await c.read(d.entry); }
    const t0 = performance.now();
    doc = await openBytes(bytes);
    doc.ms = Math.round(performance.now() - t0);
  } catch (e) {
    tool.classList.remove('hv-open'); // nothing to show on the right
    const s = sentence(e, name);
    if (s) throw new UserError(s);
    if (/allocation|memory|array length/i.test(String(e && e.message))) throw new UserError(fmt(T.errMemory, { file: name }));
    throw e;
  }
  const s = doc.stats, stem = baseName(name);
  const text = toText(doc);
  shown = { doc, name: stem, text };
  const out = document.getElementById('output');
  // what can be done with it, before the document (the first link stays in view after Open)
  addDownload(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${stem}.txt`, T.hvTxt);
  if (doc.tables.length) {
    const files = doc.tables.map((t) => ({ name: `${stem}-table-${t.n}.csv`, blob: new Blob([toCsv(grid(t)).text], { type: 'text/csv' }) }));
    try { const z = await zipBlob(files); if (z) addDownload(z, `${stem}-tables.zip`, T.hvAllCsv); else note(T.zipTooBig); } catch { note(T.zipNotLoaded); }
  }
  out.append(el('div', { class: 'hv-actions' }, el('button', { type: 'button', class: 'btn', id: 'hv-copy' }, T.hvCopy), el('button', { type: 'button', class: 'btn', id: 'hv-print' }, T.hvPrint)));
  // how to show it: the pages (first) or the text only, as before (for reading aloud, copying, one table's CSV)
  const radio = (value, label, on) => el('label', {}, Object.assign(el('input', { type: 'radio', name: 'hv-view', value }), { checked: on }), ' ', label);
  out.append(el('fieldset', { class: 'hv-view' }, el('legend', {}, T.hvView), radio('pages', T.hvViewPages, true), radio('text', T.hvViewText, false)));
  out.append(el('p', { class: 'hv-summary' }, fmt(T.hvSummary, { file: name, kind: doc.kind === 'hwp5' ? fmt(T.hvKind5, { v: doc.version }) : T.hvKindX, paras: num(s.paragraphs), tables: num(s.tables), cells: num(s.cells), chars: num(s.chars), ms: num(doc.ms) })));
  // the document itself: Korean text is marked as Korean (line breaking, fonts, screen reader voice)
  const plain = text.replace(/\s/g, ''), hangul = (plain.match(/[가-힣]/g) || []).length;
  const article = (cls) => { const a = el('article', { class: `hv-doc ${cls}`, 'aria-label': fmt(T.hvDocName, { file: name }) }); if (plain.length && hangul / plain.length > 0.2) a.lang = 'ko'; return a; };
  const box = article('hv-paper');
  box.tabIndex = 0; // on a wide screen the pages scroll inside this box (style.css); a box that scrolls is reached by Tab
  out.append(box);
  // the sheets give the browser a turn every 25 ms, not 10: each turn restyles and lays out the growing document (a
  // 400-table document took 7.7 s with 10 ms between turns)
  const ctx = { pic: 0, pace: pacer(25), paper: true, styles: doc.styles, back: null, inked: 0, depth: 0, sheet: null, fills: 0, shrunk: 0 };
  shown.stop = () => ctx.stop && ctx.stop();
  shown.textView = () => drawText(doc, article('hv-flow'), out); // before the pages are drawn: Text only can be chosen while they are
  await drawPages(doc, box, ctx);
  if (ctx.inked) note(fmt(T.hvNoteInk, { n: num(ctx.inked) }));
  if (ctx.shrunk) note(fmt(ctx.shrunk === 1 ? T.hvNoteShrunkOne : T.hvNoteShrunk, { n: num(ctx.shrunk) }));
  if (!s.chars && !s.tables) note(fmt(s.pictures ? T.hvNoText : T.hvEmpty, { file: name, n: s.pictures }));
  const hidden = s.pictures - s.picturesShown;
  if (hidden) note(fmt(hidden === 1 ? T.hvNoteNoPicOne : T.hvNoteNoPics, { n: hidden }));
  if (s.equations) note(fmt(T.hvNoteEq, { n: s.equations }));
  if (s.objects) note(fmt(T.hvNoteObj, { n: s.objects }));
  if (s.headersFooters) note(fmt(T.hvNoteHf, { n: s.headersFooters }));
  if (s.hidden) note(fmt(T.hvNoteHidden, { n: s.hidden }));
  for (const n of overNotes(s)) note(n);
}, { autoSave: false }));
// the notes of what went past a limit of the reader (its stats): pictures past the memory pictures may take, tables laid
// out without their merged cells
const overNotes = (s) => [s.picturesOver ? fmt(T.hvNotePicsBig, { n: s.picturesOver }) : null, s.overlaps || s.reduced ? fmt(T.hvNoteGrid, { n: s.overlaps, k: s.reduced }) : null].filter(Boolean);
