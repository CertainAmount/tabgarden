// Korea Car Depreciation Chart: reads the form, redraws the summary, chart and table (src/car-residual.js, the same code
// that drew the first view at build time), keeps the inputs in the address after # (never sent to the server), and
// lets the chart be read with the keyboard (it is a slider over the years), a mouse or a finger. Nothing is fetched.
import { ROWS, compute, parsePrice, chartSvg, cellAt, readout, summaryHtml, captionText, rowsHtml, toCsv, toTsv, toHash, fromHash, fmt } from '../car-residual.js';

const S = JSON.parse(document.getElementById('ui-strings').textContent);
const $ = (id) => document.getElementById(id);
const kindEl = $('cd-kind'), priceEl = $('cd-price'), yearEl = $('cd-year'), monthEl = $('cd-month'), dateEl = $('cd-date');
const status = $('status'), chart = $('cd-chart'), svg = $('cd-svg'), read = $('cd-read'), out = $('output');
let view = null, sel = 0;

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function setStatus(msg, kind = '') { if (status.textContent !== msg) status.textContent = msg; status.className = 'status' + (kind ? ' ' + kind : ''); }

// the form as values: problems are reported, and what can still be shown is shown
function inputs() {
  const errs = [];
  const price = parsePrice(priceEl.value);
  if (Number.isNaN(price)) errs.push(S.cdErrPrice);
  const yt = yearEl.value.trim();
  const regYear = /^\d{4}$/.test(yt) ? Number(yt) : null;
  if (yt && regYear == null) errs.push(S.cdErrYear);
  const regMonth = monthEl.value ? Number(monthEl.value) : null;
  if (regYear != null && regMonth == null) errs.push(S.cdNeedMonth);
  let ref = dateEl.value || null; const refY = ref ? Number(ref.slice(0, 4)) : null;
  if (ref && (refY < 1950 || refY > 2099)) { errs.push(S.cdErrDate); ref = null; }
  const tooOld = regYear != null && ref && regYear < refY - 50;
  if (tooOld) errs.push(S.cdErrYearRange);
  return { kind: kindEl.value, price: Number.isNaN(price) ? null : price, regYear: tooOld ? null : regYear, regMonth, ref, errs, rawPrice: price };
}

function drawChart() {
  const w = Math.max(200, Math.round(svg.getBoundingClientRect().width) || 640);
  const c = chartSvg(view, S, w, sel);
  svg.setAttribute('viewBox', c.viewBox); svg.innerHTML = c.inner;
  const text = readout(view, S, sel);
  chart.setAttribute('aria-valuemax', String(view.points.length - 1)); chart.setAttribute('aria-valuenow', String(sel)); chart.setAttribute('aria-valuetext', text);
  read.textContent = text;
}

// everything below the form, from the form. The address gets the inputs once the visitor changes one (or came with them)
function render(writeHash = true) {
  const f = inputs();
  view = compute(f);
  sel = view.now ?? Math.min(sel, view.points.length - 1);
  sel = Math.min(Math.max(0, sel), view.points.length - 1);
  setStatus(f.errs.join(' '), f.errs.length ? 'err' : '');
  $('cd-sum').innerHTML = summaryHtml(view, S);
  $('cd-cap').textContent = captionText(view, S);
  $('cd-rows').innerHTML = rowsHtml(view, S);
  drawChart();
  const h = toHash({ kind: f.kind, price: Number.isNaN(f.rawPrice) ? null : f.price, regYear: f.regYear, regMonth: f.regMonth, ref: f.ref });
  if (writeHash && location.hash !== h) history.replaceState(null, '', h);
}

// --- the form: a shared address fills it; otherwise the date is today ---
function fill(o) {
  kindEl.value = o.kind || ROWS[0].id;
  priceEl.value = o.price != null ? o.price.toLocaleString('en-US') : '';
  yearEl.value = o.regYear != null ? String(o.regYear) : '';
  monthEl.value = o.regMonth != null ? String(o.regMonth) : '';
  dateEl.value = o.ref || today();
}
fill(fromHash(location.hash));
render(!!location.hash);
for (const el of [kindEl, priceEl, yearEl, monthEl, dateEl]) el.addEventListener('input', () => render());
kindEl.addEventListener('change', () => render());
priceEl.addEventListener('blur', () => { const p = parsePrice(priceEl.value); if (p != null && !Number.isNaN(p)) priceEl.value = p.toLocaleString('en-US'); });
addEventListener('hashchange', () => { fill(fromHash(location.hash)); render(); });
document.getElementById('cd-form').addEventListener('submit', (e) => e.preventDefault());

// --- reading the chart: keys on the slider, a mouse over it, a finger on it ---
const move = (i) => { sel = Math.min(Math.max(0, i), view.points.length - 1); drawChart(); };
chart.addEventListener('keydown', (e) => {
  const last = view.points.length - 1;
  const to = { ArrowLeft: sel - 1, ArrowDown: sel - 1, ArrowRight: sel + 1, ArrowUp: sel + 1, Home: 0, End: last, PageDown: sel - 5, PageUp: sel + 5 }[e.key];
  if (to === undefined) return;
  e.preventDefault(); move(to);
});
const at = (e) => { const b = svg.getBoundingClientRect(); return cellAt(view, b.width, e.clientX - b.left); };
chart.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || e.buttons) move(at(e)); });
chart.addEventListener('pointerdown', (e) => { move(at(e)); });
new ResizeObserver(() => { if (view) drawChart(); }).observe(svg);

// --- copy, save, print, share ---
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* below */ }
  const ta = Object.assign(document.createElement('textarea'), { value: text, readOnly: true });
  ta.className = 'vh'; document.body.append(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove(); return ok;
}
$('cd-copy').addEventListener('click', async () => { const ok = await copyText(toTsv(view, S)); setStatus(ok ? fmt(S.cdCopied, { n: view.points.length + 1 }) : S.cdCopyFail, ok ? 'ok' : 'err'); });
$('cd-link').addEventListener('click', async () => { render(); const ok = await copyText(location.href); setStatus(ok ? S.cdLinkCopied : S.cdLinkFail, ok ? 'ok' : 'err'); });
$('cd-print').addEventListener('click', () => print());
let lastUrl = null;
$('cd-csv').addEventListener('click', () => {
  const f = inputs();
  const rows = [[S.cdCsvKind, S.cdKinds[view.row.id]], [S.cdCsvPrice, f.price ?? ''], [S.cdCsvReg, f.regYear != null && f.regMonth != null ? `${f.regYear}-${String(f.regMonth).padStart(2, '0')}` : ''], [S.cdCsvDate, f.ref ?? '']];
  const name = `car-residual-${view.row.id}${f.ref ? '-' + f.ref : ''}.csv`;
  if (lastUrl) URL.revokeObjectURL(lastUrl);
  lastUrl = URL.createObjectURL(new Blob([toCsv(view, S, rows)], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: lastUrl, download: name, textContent: name });
  a.className = 'dl'; out.replaceChildren(a); a.click();
  setStatus(fmt(S.cdSaved, { file: name }), 'ok');
});
chart.dataset.ready = '1'; // tests: the script has taken over the first view
