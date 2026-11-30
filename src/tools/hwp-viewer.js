// HWP Viewer: opens an HWP 5 or HWPX document (or one chosen inside a ZIP) in this tab and shows its text and tables;
// the text can be copied or saved as TXT, each table saved as CSV, and the page printed or saved as PDF by the browser.
// 본 제품은 한컴의 HWP 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
// Document text is put on the page as text only (text nodes, textContent); nothing from the file becomes markup.
import { T, el, fmt, filePicker, run, addDownload, zipBlob, preloadZip, importAgain, baseName, setStatus, UserError } from '../common.js';
import { detect, checkHwp5, openBytes, listZip, HwpError, setInflater, toText, grid, place, toCsv, LIMITS } from '../hwp-read.js';
preloadZip(); // fflate, fetched when idle after load: the ZIP of all tables, and inflating streams the browser refuses
let infl = null, inflTries = 0; // the same module as the ZIP writer's; a new URL only after a failed download
setInflater(() => (infl ||= importAgain('../../vendor/fflate.mjs', import.meta, inflTries++).catch((e) => { infl = null; throw e; })));

const opts = document.getElementById('options');
const num = (n) => Number(n).toLocaleString('en-US');
const ERR = { password: 'hvPassword', distribution: 'hvDistribution', drm: 'hvDrm', hwp3: 'hvHwp3', hwpml: 'hvHwpml', 'not-hwp': 'hvNotHwp', 'not-hwpx': 'hvZipNone', 'too-big': 'hvTooBig', cut: 'hvCut', damaged: 'hvDamaged', empty: 'errEmpty', 'too-many': 'hvTooMany', 'too-deep': 'hvTooDeep', 'cfb-other': 'hvCfbOther' };
const sentence = (e, name) => (e instanceof HwpError ? fmt(T[ERR[e.code] || 'hvDamaged'], { file: name, why: e.info.why || e.code, what: T[{ records: 'hvWhatRecords', paragraphs: 'hvWhatParas', cells: 'hvWhatCells' }[e.info.what]] || '', limit: num(e.info.limit || 0) }) : null);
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
function pacer() { let last = performance.now(); return async () => { if (performance.now() - last > 10) { await new Promise((r) => setTimeout(r, 0)); last = performance.now(); } }; }

function partNode(x, ctx) {
  if (typeof x === 'string') return document.createTextNode(x);
  if (x.t === 'eq') return el('code', { class: 'hv-eq' }, x.script);
  if (x.t === 'note') return el('sup', { class: 'hv-ref' }, `[${x.n}]`);
  if (x.t === 'obj') return el('span', { class: 'hv-gap' }, T.hvObj);
  if (x.t === 'pic') {
    const n = ++ctx.pic;
    if (x.bytes && MIME[x.ext]) {
      const u = URL.createObjectURL(new Blob([x.bytes], { type: MIME[x.ext] })); urls.push(u);
      return el('img', { class: 'hv-pic', src: u, alt: fmt(T.hvPicAlt, { n }), loading: 'lazy', decoding: 'async' });
    }
    return el('span', { class: 'hv-gap' }, fmt(x.ext ? T.hvNoPic : T.hvNoPicLink, { n, ext: (x.ext || '').toUpperCase() }));
  }
  return document.createTextNode('');
}
async function blockNodes(blocks, ctx, into) {
  for (const x of blocks) {
    await ctx.pace();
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

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const f = picker.files[0];
  if (!f) throw new UserError(T.needFile);
  if (!current || current.file !== f) await choose([f]);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  freeUrls(); shown = null; wide.disconnect();
  let doc, name = f.name;
  try {
    let bytes = c.bytes || new Uint8Array(await f.arrayBuffer());
    if (c.kind === 'zip') { const d = c.docs[+(document.getElementById('hv-doc')?.value || 0)] || c.docs[0]; name = d.name.split('/').pop(); bytes = await c.read(d.entry); }
    const t0 = performance.now();
    doc = await openBytes(bytes);
    doc.ms = Math.round(performance.now() - t0);
  } catch (e) {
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
  out.append(el('p', { class: 'hv-summary' }, fmt(T.hvSummary, { file: name, kind: doc.kind === 'hwp5' ? fmt(T.hvKind5, { v: doc.version }) : T.hvKindX, paras: num(s.paragraphs), tables: num(s.tables), cells: num(s.cells), chars: num(s.chars), ms: num(doc.ms) })));
  // the document itself: Korean text is marked as Korean (line breaking, fonts, screen reader voice)
  const plain = text.replace(/\s/g, ''), hangul = (plain.match(/[가-힣]/g) || []).length;
  const box = el('article', { class: 'hv-doc', 'aria-label': fmt(T.hvDocName, { file: name }) });
  if (plain.length && hangul / plain.length > 0.2) box.lang = 'ko';
  out.append(box);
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
  if (!s.chars && !s.tables) note(fmt(s.pictures ? T.hvNoText : T.hvEmpty, { file: name, n: s.pictures }));
  const hidden = s.pictures - s.picturesShown;
  if (hidden) note(fmt(hidden === 1 ? T.hvNoteNoPicOne : T.hvNoteNoPics, { n: hidden }));
  if (s.equations) note(fmt(T.hvNoteEq, { n: s.equations }));
  if (s.objects) note(fmt(T.hvNoteObj, { n: s.objects }));
  if (s.headersFooters) note(fmt(T.hvNoteHf, { n: s.headersFooters }));
  if (s.hidden) note(fmt(T.hvNoteHidden, { n: s.hidden }));
  if (s.picturesOver) note(fmt(T.hvNotePicsBig, { n: s.picturesOver }));
  if (s.overlaps || s.reduced) note(fmt(T.hvNoteGrid, { n: s.overlaps, k: s.reduced }));
}, { autoSave: false }));
