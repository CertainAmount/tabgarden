import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, zipBlob, UserError } from '../common.js';
import { workerJobs, progressLine, zipCounted, StopError, newest } from '../heavy.js';
import { fileStem } from '../safe-out.js';

// ZPL Viewer. ZPL code typed or pasted into the box, or a .zpl / .prn / .txt file opened, is drawn label by label in a
// worker (src/zpl-worker.js, the drawing in src/zpl-engine.js and src/zpl-barcodes.js) at the resolution and size
// chosen; the labels are shown one at a time and saved as PNG (the one shown), one PDF of all of them and a ZIP of the
// PNGs. What the drawing left out or drew only roughly is listed by command and line (WHY below). The code is shown as
// text only (the box's value; sentences through el(), never HTML); the picture is an image made from dots. Nothing of it
// leaves the page: not in its address, not in a request.
const num = (n) => Number(n).toLocaleString('en-US');
const QUIET = 60000;
const EDIT_MS = 600; // a change of the code is drawn this long after the last key
const SHOW_CHARS = 1048576; // a file larger than this is drawn without its text put into the box
const DPI = { 6: 152, 8: 203, 12: 300, 24: 600 };
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
const resolve = (p) => (import.meta.resolve ? import.meta.resolve(p) : new URL(p, import.meta.url).href);
const LIB = { fflate: resolve('../../vendor/fflate.mjs'), fonts: resolve('../../vendor/pdfjs/standard_fonts/') };
const workerUrl = (import.meta.resolve ? import.meta.resolve('../zpl-worker.js') : new URL('../zpl-worker.js', import.meta.url).href) + '?fflate=' + encodeURIComponent(LIB.fflate) + '&fonts=' + encodeURIComponent(LIB.fonts);
const jobs = workerJobs(workerUrl, { quiet: QUIET });
if (!saveData) afterLoad(() => jobs.warm());
preloadZip();

// the sentence of each note code of src/zpl-engine.js (note()) and of each refusal (ZplError)
const WHY = {
  unsupported: 'zvUnsupported', 'no-effect': 'zvNoEffect', outside: 'zvOutside', barcode: 'zvBarcode', 'barcode-mode': 'zvBarcodeMode', 'barcode-data': 'zvBarcodeData',
  'font-missing': 'zvFontMissing', 'named-font': 'zvNamedFont', 'font-stand-in': 'zvFontStandIn', picture: 'zvPicture', 'picture-kind': 'zvPictureKind', 'picture-missing': 'zvPictureMissing',
  unclosed: 'zvUnclosed', quantity: 'zvQuantity', 'off-label': 'zvOffLabel', justify: 'zvJustify', 'block-overflow': 'zvBlockOverflow', charset: 'zvCharset', 'charset-unread': 'zvCharsetUnread',
  'field-long': 'zvFieldLong', 'field-big': 'zvFieldBig', 'not-carried': 'zvNotCarried', 'block-justify': 'zvBlockJustify', 'block-escape': 'zvBlockEscape', 'qr-level': 'zvQrLevel',
  'fields-total': 'zvFieldsTotal',
};
const REFUSED = { 'not-zpl': 'zvNotZpl', binary: 'zvBinary', 'too-big': 'zvTooBig', 'too-many-labels': 'zvTooManyLabels', 'too-many-commands': 'zvTooManyCommands', 'label-dots': 'zvLabelDots', pictures: 'zvPictures', 'not-text': 'zvNotZpl', engine: 'zvEngine', time: 'zvTime', crashed: 'zvCrashed', failed: 'zvFailed' };
const MODE = { U: 'zvModeU', D: 'zvModeD', e: 'zvModeE', 'model 1': 'zvModeModel1', mixed: 'zvModeMixed', switches: 'zvModeSwitches', kanji: 'zvModeKanji', escape: 'zvModeEscape', 'escape-default': 'zvModeEscapeDefault' };
const DATA_WHY = { 'c128-char': 'zvDataC128', 'c39-char': 'zvDataC39', 'qr-mode': 'zvDataQrMode', 'qr-too-long': 'zvDataQrLong', 'qr-level': 'zvDataQrMode', 'dm-too-long': 'zvDataDmLong', 'dm-size': 'zvDataDmSize', empty: 'zvDataEmpty', 'c128-odd': 'zvDataC128Odd' };
// the problems first (what the picture leaves out or changes), then what is good to know
const ORDER = ['font-missing', 'barcode', 'barcode-mode', 'barcode-data', 'qr-level', 'unsupported', 'picture', 'picture-kind', 'picture-missing', 'field-long', 'field-big', 'fields-total', 'unclosed', 'off-label', 'outside',
  'not-carried', 'charset-unread', 'charset', 'named-font', 'font-stand-in', 'justify', 'block-overflow', 'block-justify', 'block-escape', 'quantity', 'no-effect'];
const LEFT_OUT = new Set(['font-missing', 'barcode', 'barcode-mode', 'barcode-data', 'unsupported', 'picture', 'picture-kind', 'picture-missing', 'field-long', 'field-big', 'fields-total', 'outside', 'off-label',
  'qr-level', 'not-carried', 'block-justify', 'block-escape']);

// ---------- the box, the example and the choices ----------
const text = el('textarea', { id: 'zv-text', rows: '10', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', 'aria-describedby': 'zv-text-hint', class: 'zv-text' });
const example = el('button', { type: 'button', class: 'btn small', id: 'zv-example' }, T.zvExample);
const dpmm = el('select', { id: 'zv-dpmm' }, ...[6, 8, 12, 24].map((d) => el('option', { value: String(d), ...(d === 8 ? { selected: '' } : {}) }, fmt(T.zvDpmm, { d, dpi: DPI[d] }))));
const width = el('input', { id: 'zv-w', type: 'number', min: '0.1', step: 'any', value: '4', inputmode: 'decimal' });
const height = el('input', { id: 'zv-h', type: 'number', min: '0.1', step: 'any', value: '6', inputmode: 'decimal' });
const unit = el('select', { id: 'zv-unit' }, el('option', { value: 'in' }, T.zvInches), el('option', { value: 'mm' }, T.zvMm));
const turnSel = el('select', { id: 'zv-turn' }, ...[0, 90, 180, 270].map((d) => el('option', { value: String(d) }, fmt(T.zvTurnDeg, { d }))));
const fromZpl = el('span', { class: 'hint zv-from', id: 'zv-from', hidden: '' }, T.zvSizeFrom);
opts.replaceChildren(
  el('label', { for: 'zv-text', class: 'zv-label' }, T.zvCode), text,
  el('p', { class: 'hint', id: 'zv-text-hint' }, T.zvTextHint), el('p', { class: 'zv-row' }, example),
  el('div', { class: 'zv-settings' },
    el('label', {}, T.zvResolution + ' ', dpmm),
    el('label', {}, T.width + ' ', width), el('label', {}, T.height + ' ', height), el('label', {}, T.zvUnit + ' ', unit), fromZpl,
    el('label', {}, T.zvTurn + ' ', turnSel)));
let sizeTyped = false; // the person typed a size: it wins over ^PW / ^LL
for (const f of [width, height]) f.addEventListener('input', () => { sizeTyped = true; fromZpl.hidden = true; later(); });
unit.addEventListener('change', () => {
  const k = unit.value === 'mm' ? 25.4 : 1 / 25.4;
  for (const f of [width, height]) if (Number(f.value) > 0) f.value = String(Math.round(Number(f.value) * k * 100) / 100);
});
for (const s of [dpmm, turnSel]) s.addEventListener('change', () => later(0));

// the size in dots from the fields (null when one is not a number above 0)
function sizeDots() {
  const d = Number(dpmm.value), w = Number(width.value), h = Number(height.value);
  if (!(w > 0) || !(h > 0)) return null;
  const dots = (v) => Math.round(unit.value === 'mm' ? v * d : v * DPI[d]);
  return { width: dots(w), height: dots(h) };
}
function showSize(wDots, hDots, d) {
  const toUnit = (v) => (unit.value === 'mm' ? v / d : v / DPI[d]);
  width.value = String(Math.round(toUnit(wDots) * 100) / 100); height.value = String(Math.round(toUnit(hDots) * 100) / 100);
}

// ---------- the file or the code typed ----------
// A file chosen is drawn at once, code typed a moment after the last key, a changed choice at once. Each change is a
// new ask (src/heavy.js newest): a drawing still running for an older one is stopped first; a drawing already running
// for the current one (Draw labels pressed just before) is left to end.
const ask = newest();
const current = { ask: ask(), running: null };
const madeHere = new WeakSet(); // the files this page made from the box (not put back into it)
const input = document.getElementById('file');
let timer = 0;
function later(ms = EDIT_MS, fresh = true) {
  if (fresh) current.ask = ask();
  clearTimeout(timer);
  const go = () => {
    const btn = document.getElementById('run');
    if (btn.disabled) {
      if (current.running === current.ask) return;
      jobs.stop(); timer = setTimeout(go, 50); return;
    }
    if (picker.files.length) btn.click();
  };
  timer = setTimeout(go, ms);
}
text.addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const f = new File([text.value], 'label.zpl', { type: 'application/x-zpl' });
    madeHere.add(f);
    const dt = new DataTransfer(); dt.items.add(f);
    input.files = dt.files; input.dispatchEvent(new Event('change'));
  }, EDIT_MS);
});
example.addEventListener('click', () => { text.value = T.zvExampleCode; text.dispatchEvent(new Event('input')); });
// a file's text: UTF-8 when it is that, else each byte as one character (ISO 8859-1, as a printer reads bytes; the
// browser's "latin1" decoder is windows-1252, which would turn 0x80 to 0x9F into other characters)
async function textOf(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* read byte by byte below */ }
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return s;
}
let pickerMade = false;
const picker = filePicker({ accept: 'application/x-zpl,application/x-prn,text/plain,.zpl,.prn,.txt', multiple: false, reorder: false, skipped: T.zvSkipped, onChange: (files) => {
  const f = files[0];
  if (f && !madeHere.has(f)) {
    if (f.size <= SHOW_CHARS) f.text().then((t) => { if (picker.files[0] === f) text.value = t; }).catch(() => {});
    else text.value = '';
    sizeTyped = false;
  }
  // a file chosen while the page's scripts were still loading is kept and waits for Draw labels (the status line
  // says it was taken); one chosen after that is drawn at once
  if (pickerMade) later(0); // (no file left: a drawing still running is stopped)
} });
pickerMade = true;

// ---------- drawing ----------
function sayNotes(list) {
  // the same code and command together, with every line it was on (the first 12, then how many more)
  const groups = new Map();
  for (const n of list) {
    const k = [n.code, n.cmd || '', n.mode || '', n.why || '', n.name || '', n.font || '', n.ci ?? ''].join('|');
    const g = groups.get(k) || { ...n, lines: [], times: 0 };
    g.times++; if (n.line && !g.lines.includes(n.line)) g.lines.push(n.line);
    if (n.code === 'fields-total') g.fields = (g.fields || 0) + n.n; // (one such note a label: the fields of every label added up)
    groups.set(k, g);
  }
  const lines = (g) => g.lines.slice(0, 12).map(num).join(', ') + (g.lines.length > 12 ? fmt(T.zvAndMore, { n: num(g.lines.length - 12) }) : '');
  const out = [];
  for (const code of ORDER) for (const g of groups.values()) {
    if (g.code !== code) continue;
    if (code === 'no-effect') continue;
    out.push({ code, text: fmt(T[WHY[code]], { cmd: g.cmd, lines: lines(g), times: num(g.times), name: g.name, mode: T[MODE[g.mode]] || fmt(T.zvModeQuality, { mode: g.mode }), why: T[DATA_WHY[g.why]] || g.why, font: g.font, ci: g.ci, n: num(g.n || 0), label: num(g.label || 0), limit: num(32768), fields: num(g.fields || 0) }) + (g.times > 1 ? fmt(T.zvTimes, { n: num(g.times) }) : '') });
  }
  const quiet = [...new Set(list.filter((n) => n.code === 'no-effect').map((n) => n.cmd))];
  if (quiet.length) out.push({ code: 'no-effect', text: fmt(T[WHY['no-effect']], { list: quiet.join(', ') }) });
  return out;
}
// the engine's size limits (src/zpl-engine.js LIMITS.bytes and .pictures, not imported here: the engine loads in the
// worker): a file over BYTES is refused from its size before it is read; a refusal of the engine gives its own limit
const MiB = 1048576, BYTES = 32 * MiB, PICTURES = 64 * MiB;
function refusal(code, info = {}, name = '') {
  // (the size of a file over the limit rounded up to a tenth of a MiB: one byte over is not said as the limit itself)
  return fmt(T[REFUSED[code] || 'zvFailed'], { file: name, mb: num(Math.ceil((info.got || 0) / 104857.6) / 10), limit: num(code === 'too-big' ? (info.limit || BYTES) / MiB : info.limit || 0), w: num(info.w || 0), h: num(info.h || 0), mib: num((code === 'pictures' && info.limit || PICTURES) / MiB), seconds: num(QUIET / 1000) });
}
let shownUrl = null;
function previewBox(c) {
  const img = el('img', { id: 'zv-img', class: 'zv-img', alt: '' });
  const of = el('p', { id: 'zv-of', class: 'zv-of', 'aria-live': 'polite' });
  const prev = el('button', { type: 'button', class: 'btn small', id: 'zv-prev' }, T.zvPrev), next = el('button', { type: 'button', class: 'btn small', id: 'zv-next' }, T.zvNext);
  const dims = el('p', { class: 'hint', id: 'zv-dims' });
  const save = el('a', { class: 'dl btn', id: 'zv-png' });
  const box = el('div', { class: 'zv-view', id: 'zv-view', 'data-result-preview': 'image' }, el('div', { class: 'zv-nav' }, prev, of, next), el('div', { class: 'dl-row' }, save), dims, el('div', { class: 'zv-frame' }, img));
  const show = (k) => {
    const l = c.labels[k]; if (!l) return;
    c.shown = k;
    if (shownUrl) URL.revokeObjectURL(shownUrl); // (also the last one of the run before)
    shownUrl = URL.createObjectURL(l.blob);
    img.src = shownUrl; save.href = shownUrl;
    img.alt = fmt(T.zvAlt, { i: num(k + 1), n: num(c.total) });
    of.textContent = fmt(T.zvLabelOf, { i: num(k + 1), n: num(c.total) });
    prev.disabled = k === 0; next.disabled = k >= c.labels.length - 1;
    const d = l.dpmm;
    dims.textContent = fmt(T.zvDims, { w: num(l.width), h: num(l.height), wi: (l.width / DPI[d]).toFixed(2), hi: (l.height / DPI[d]).toFixed(2), wm: (l.width / d).toFixed(1), hm: (l.height / d).toFixed(1), d });
    save.download = l.file;
    save.textContent = `${T.download}: ${l.file}`;
  };
  prev.addEventListener('click', () => show(c.shown - 1));
  next.addEventListener('click', () => show(c.shown + 1));
  return { box, show };
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.zvNeedCode);
  const file = files[0], mine = current.ask;
  current.running = mine;
  const name = madeHere.has(file) ? 'label' : fileStem(file.name, { ext: /\.(zpl|prn|txt)$/i, fallback: 'label' });
  if (file.size > BYTES) throw new UserError(refusal('too-big', { got: file.size, limit: BYTES }, file.name));
  const code = await textOf(file);
  const size = sizeDots();
  if (!size) throw new UserError(T.zvSizeBad);
  const c = { labels: [], total: 0, shown: 0, name };
  const out = document.getElementById('output');
  const line = progressLine({ id: 'zv-progress', stopId: 'zv-stop', stopLabel: T.zvStop, stopClass: 'btn small', boxClass: 'zv-busy', onStop: () => jobs.stop() });
  out.append(line.box);
  line.say(T.zvReading, true);
  let view = null, fromZ = null;
  const notes = [];
  const r = await jobs.work({ kind: 'render', text: code, lib: LIB, opts: { dpmm: Number(dpmm.value), width: size.width, height: size.height, fromUser: sizeTyped, turn: Number(turnSel.value) } }, { onProgress: (p) => {
    if (p.what === 'parsed') { c.total = p.labels; line.say(fmt(T.zvDrawing, { i: '0', n: num(p.labels) }), true); return; }
    if (p.what !== 'label') return;
    const blob = new Blob([p.png], { type: 'image/png' });
    c.labels.push({ blob, width: p.width, height: p.height, dpmm: p.dpmm, file: `${name}-${p.index}.png`, notes: p.notes });
    for (const n of p.notes) notes.push({ ...n, label: p.index });
    if (p.size && p.size.from === 'zpl' && fromZ === null) fromZ = p.size;
    line.say(fmt(T.zvDrawing, { i: num(p.index), n: num(p.labels) }), p.index === 1 || p.index === p.labels);
    if (!view) { view = previewBox(c); out.append(view.box); view.show(0); }
  } });
  if (r.error) {
    if (r.error.code === 'stopped') { if (!c.labels.length) { line.end(); throw new UserError(fmt(T.zvStoppedNone, {})); } }
    else { line.end(); if (view) view.box.remove(); throw new UserError(refusal(r.error.code, r.error.info, madeHere.has(file) ? T.zvTheCode : file.name)); }
  }
  const stopped = !!r.error;
  if (!sizeTyped && fromZ && c.labels[0]) { showSize(c.labels[0].width, c.labels[0].height, c.labels[0].dpmm); fromZpl.hidden = false; } else fromZpl.hidden = true;
  view.show(0);
  // one PDF of every label drawn (a page each, the size of the label), then the PNGs in one ZIP
  let pdf = null, pdfStopped = false;
  if (!stopped) {
    line.end();
    const pl = progressLine({ id: 'zv-pdf-progress', stopId: 'zv-pdf-stop', stopLabel: T.zvStop, stopClass: 'btn small', boxClass: 'zv-busy', onStop: () => jobs.stop() });
    out.append(pl.box);
    pl.say(fmt(T.zvPdfLine, { i: '0', n: num(c.labels.length) }), true);
    const pngs = await Promise.all(c.labels.map((l) => l.blob.arrayBuffer()));
    const pr = await jobs.work({ kind: 'pdf', pngs, sizes: c.labels.map((l) => ({ width: l.width, height: l.height, dpmm: l.dpmm })), leftOut: sayNotes(notes).filter((x) => LEFT_OUT.has(x.code)).length, lib: LIB }, { transfer: pngs, onProgress: (p) => { if (p.what === 'pdf') pl.say(fmt(T.zvPdfLine, { i: num(p.index), n: num(p.labels) }), p.index === p.labels); } });
    pl.end();
    if (pr.error) { if (pr.error.code === 'stopped') pdfStopped = true; else note(refusal(pr.error.code, pr.error.info, name)); } else pdf = new Blob([pr.pdf], { type: 'application/pdf' });
  } else line.end();
  const said = sayNotes(notes);
  const leftOut = said.filter((s) => LEFT_OUT.has(s.code));
  const top = el('div', { class: 'zv-said', id: 'zv-said' });
  if (stopped) top.append(el('p', { class: 'cx-err', id: 'zv-stopped' }, fmt(T.zvStopped, { done: num(c.labels.length), n: num(c.total) })));
  if (leftOut.length) top.append(el('p', { class: 'cx-err', id: 'zv-left-out' }, fmt(T.zvLeftOut, { n: num(leftOut.length) })));
  top.append(el('p', { class: 'hint zv-approx', id: 'zv-approx' }, T.zvApprox));
  out.insertBefore(top, view.box);
  if (pdf) addDownload(pdf, 'labels.pdf');
  if (pdfStopped) note(T.zvPdfStopped);
  if (c.labels.length > 1) {
    const zctrl = new AbortController();
    const zl = progressLine({ id: 'zv-zip-progress', stopId: 'zv-zip-stop', stopLabel: T.zvStop, stopClass: 'btn small', boxClass: 'zv-busy', onStop: () => zctrl.abort() });
    out.append(zl.box);
    try {
      const z = await zipCounted(zipBlob, c.labels.map((l) => ({ name: l.file, blob: l.blob })), { signal: zctrl.signal, onProgress: (d, t) => zl.say(fmt(T.zvZipLine, { done: num(d), total: num(t) }), d === 0 || d === t) });
      if (z) addDownload(z, 'labels-png.zip', T.downloadAll);
    } catch (e) { if (e instanceof StopError) note(T.zvZipStopped); else note(T.zvZipFailed); }
    zl.end();
  }
  if (leftOut.length) out.append(el('p', { class: 'cx-err zv-near-dl' }, fmt(T.zvLeftOut, { n: num(leftOut.length) })));
  out.append(el('ul', { class: 'notes zv-notes', id: 'zv-notes', 'data-name': name }, ...said.map((s) => el('li', { 'data-code': s.code }, s.text))));
  if (!mine()) return { say: T.zvOlder, kind: 'ok' };
  return { say: (n) => (n > 1 ? fmt(T.zvRunN, { n: num(n) }) + ' ' : '') + fmt(stopped ? T.zvSummaryStopped : T.zvSummary, { n: num(c.labels.length), all: num(c.total), notes: num(said.length) }), kind: 'ok' };
}, { autoSave: false }));
