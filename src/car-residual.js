// Korea Car Depreciation Chart: the residual-rate table and everything computed from it. No DOM here, so the build
// (build.mjs, the first view of the page) and the page script (src/tools/car-depreciation.js) draw the same thing,
// and tests/car-residual.mjs checks it in Node.
//
// Source, the only basis of every number this tool shows:
//   행정안전부 훈령 제417호(2025. 12. 29.) 「지방세 시가표준액 조사ᆞ산정 기준」, 시행 2026. 1. 1.
//   [별표 15] 차량 잔가율표(제27조 관련), page 40 of the PDF from
//   https://www.law.go.kr/LSW/flDownload.do?flSeq=160477365 (SHA-256 below; downloaded and checked again 2026-11-30).
//   제27조 ①: 「차량의 시가표준액은 아래의 계산식에 따라 산정한다. 이 경우 경과연수별 잔가율은 별표 15에 의한다.
//   기준가격 × 경과연수별 잔가율」
//   제2조 1.: 「"시가표준액"이란 시가 그 자체는 아니지만 지방세 세목별 과세표준의 기준이 되는 물건의 적정가액으로서
//   지방자치단체의 장이 결정한 가액을 말한다.」
// The rates below are the table's cells as printed (text, e.g. "0.06" and "0.9" keep their digits);
// research/car-depreciation/check-table.mjs compares every one with the PDF's text and the Busan open-data CSV.
// Not computed, because the table does not give them: market prices, mileage or accident adjustments, tax amounts,
// vehicles whose use changed (제27조 ②, 별표 16), engine or body changes (제27조 ③).

export const SOURCE = {
  directive: 'Ministry of the Interior and Safety Directive No. 417', // 행정안전부 훈령 제417호
  titleKo: '지방세 시가표준액 조사ᆞ산정 기준', issued: '2025-12-29', inForce: '2026-01-01',
  table: '[별표 15] 차량 잔가율표(제27조 관련)', page: 40,
  url: 'https://www.law.go.kr/LSW/flDownload.do?flSeq=160477365',
  sha256: '85fec81948b0a9b13e781e4e5fd7914e54cdd0d1f39dd13d8bce30712d41ccb5',
  checked: '2026-11-30',
};

// One entry per row of 별표 15, in its order. `life`: the 내용연수 column. `rates`: the cells from 1년 미만 (index 0)
// on. `open`: the row says what happens after its last cell, so that cell holds for every later year: 승용 영업용 has
// 「이하 동일」 in the 5년 column (after 4년 0.100), 이륜 in the 7년 column (after 6년 0.100), 분리형 캠퍼's last column
// is 「11년 이후」. The other rows end at their last column and say nothing after it: past it, this tool shows no rate.
export const ROWS = [
  { id: 'car-kr', ko: '가. 승용 국산', life: 20, open: false, rates: '0.826 0.725 0.614 0.518 0.437 0.368 0.311 0.262 0.221 0.186 0.157 0.132 0.112 0.094 0.079 0.067 0.063 0.06 0.057 0.053 0.050' },
  { id: 'car-im', ko: '가. 승용 외산', life: 20, open: false, rates: '0.842 0.729 0.605 0.500 0.412 0.340 0.281 0.232 0.172 0.142 0.117 0.097 0.080 0.066 0.054 0.050 0.048 0.046 0.044 0.042 0.040' },
  { id: 'van', ko: '가. 승합', life: 20, open: false, rates: '0.810 0.726 0.609 0.510 0.426 0.357 0.298 0.250 0.215 0.184 0.157 0.134 0.113 0.096 0.081 0.067 0.058 0.056 0.054 0.052 0.050' },
  { id: 'truck', ko: '가. 화물', life: 20, open: false, rates: '0.761 0.671 0.597 0.510 0.426 0.357 0.298 0.259 0.229 0.200 0.172 0.149 0.128 0.110 0.098 0.086 0.065 0.063 0.062 0.060 0.058' },
  { id: 'car-biz', ko: '나. 승용자동차 영업용', life: 4, open: true, rates: '0.779 0.618 0.348 0.196 0.100' },
  { id: 'van-biz', ko: '나. 승합자동차 영업용', life: 7, open: false, rates: '0.820 0.644 0.514 0.367 0.288 0.215 0.170 0.100' },
  { id: 'truck-biz', ko: '나. 화물자동차 영업용', life: 7, open: false, rates: '0.702 0.561 0.500 0.377 0.280 0.242 0.172 0.100' },
  { id: 'moto', ko: '나. 이륜자동차 영업 및 비영업용', life: 6, open: true, rates: '0.717 0.562 0.455 0.316 0.215 0.147 0.100' },
  { id: 'camper', ko: '다. 분리형 캠퍼', life: 11, open: true, rates: '0.9 0.80 0.64 0.51 0.41 0.33 0.26 0.21 0.17 0.13 0.11 0.05' },
].map((r) => ({ ...r, cells: r.rates.split(' ') }));
export const rowById = (id) => ROWS.find((r) => r.id === id);
// a cell in thousandths, an integer ("0.06" -> 60, "0.9" -> 900), so amounts are exact integer arithmetic
export const milli = (s) => { const m = /^0\.(\d{1,3})$/.exec(s); if (!m) throw new Error('not a rate: ' + s); return Number(m[1].padEnd(3, '0')); };

export const MAX_PRICE = 1e12; // price × 1000 stays below 2^53, so every amount is an exact integer
// "30,000,000", "30 000 000" or "30000000" -> 30000000; '' -> null (no price); anything else -> NaN
export function parsePrice(text) {
  const raw = String(text ?? '').trim();
  if (/,/.test(raw) && !/^\D*\d{1,3}(,\d{3})+\D*$/.test(raw)) return NaN; // 1,5 or 30,00,000: commas not between groups of three
  const t = raw.replace(/[,\s_]/g, '').replace(/^(₩|KRW)/i, '').replace(/(원|won|KRW)$/i, '');
  if (!t) return null;
  if (!/^\d+$/.test(t)) return NaN;
  const n = Number(t);
  return n >= 1 && n <= MAX_PRICE ? n : NaN;
}
// Years since first registration, counted in whole years from the month entered to the month of the date: the table
// gives rates by years elapsed (경과연수) and the directive, in the parts we read, does not say from which day to count.
// regMonth 1-12; ref: 'YYYY-MM-DD'. Returns null if the date is before that month.
export function elapsedYears(regYear, regMonth, ref) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(ref || ''); if (!m) return null;
  const months = (Number(m[1]) - regYear) * 12 + (Number(m[2]) - regMonth);
  return months < 0 ? null : Math.floor(months / 12);
}
// the cell for a number of years: { i: index of the cell, past: true if the row has no cell that far }
export function cellFor(row, years) {
  const last = row.cells.length - 1;
  if (years <= last) return { i: years, past: false };
  return row.open ? { i: last, past: false } : { i: last, past: true };
}

// Everything the page shows for one set of inputs. `price` null: rates only. `years` null: no "now".
// points: one per cell; value and drop (from the cell before) in won, rounded to whole won for display only.
export function compute({ kind, price = null, regYear = null, regMonth = null, ref = null }) {
  const row = rowById(kind) || ROWS[0];
  const points = row.cells.map((rate, i) => ({ i, rate, m: milli(rate), value: price == null ? null : Math.round(price * milli(rate) / 1000) }));
  for (const p of points) p.drop = p.i === 0 || price == null ? null : points[p.i - 1].value - p.value;
  const v = { row, price, points, years: null, now: null, past: false, before: false };
  if (regYear != null && regMonth != null && ref) {
    const y = elapsedYears(regYear, regMonth, ref);
    if (y == null) v.before = true;
    else { v.years = y; const c = cellFor(row, y); v.past = c.past; v.now = c.past ? null : c.i; }
  }
  // the summary: now, the year before and the year after, by years elapsed (a row past its end gives none)
  if (v.now != null) {
    const at = (y) => (y < 0 ? null : cellFor(row, y));
    const before = at(v.years - 1), after = at(v.years + 1);
    const amt = (c) => (c && !c.past && price != null ? points[c.i].value : null);
    v.lastDrop = v.years === 0 || price == null ? null : amt(before) - points[v.now].value;
    v.nextDrop = !after || after.past || price == null ? null : points[v.now].value - amt(after);
    v.nextPast = !!(after && after.past);
  }
  return v;
}

// --- text helpers shared by the page and the build ---
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const fmt = (s, o = {}) => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in o ? o[k] : m));
export const won = (n) => 'KRW ' + Math.round(n).toLocaleString('en-US');
const compact = (n) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
export function yearsLabel(S, row, i) {
  if (row.open && i === row.cells.length - 1) return fmt(S.cdYearsPlus, { n: i });
  return i === 0 ? S.cdYears0 : i === 1 ? S.cdYears1 : fmt(S.cdYearsN, { n: i });
}
const axisLabel = (row, i) => (i === 0 ? '<1' : row.open && i === row.cells.length - 1 ? i + '+' : String(i));
const pct = (m) => (m / 10).toFixed(1).replace(/\.0$/, '') + '%';

// what the chart says for one cell (the readout under it and the slider's value text)
export function readout(v, S, i) {
  const p = v.points[i];
  return fmt(S.cdRead, { years: yearsLabel(S, v.row, i), rate: p.rate, pct: pct(p.m) })
    + (p.value != null ? fmt(S.cdReadValue, { value: won(p.value) }) : '')
    + (p.drop != null ? fmt(S.cdReadDrop, { drop: won(p.drop) }) : '')
    + (v.now === i ? ' ' + S.cdNowMark : '');
}

// the three summary lines (dt/dd pairs)
export function summaryHtml(v, S) {
  let now, last, next;
  if (v.before) now = S.cdBefore;
  else if (v.years == null) now = S.cdNeedReg;
  else if (v.past) now = fmt(S.cdPast, { years: fmt(S.cdYearsN, { n: v.years }), n: v.row.cells.length - 1 });
  else { const p = v.points[v.now]; now = fmt(S.cdSumNowText, { years: fmt(v.years === 1 ? S.cdYears1 : v.years === 0 ? S.cdYears0 : S.cdYearsN, { n: v.years }), rate: p.rate }) + (p.value != null ? ', ' + won(p.value) : ''); }
  const dash = '—';
  if (v.now == null) { last = next = dash; } else {
    last = v.years === 0 ? S.cdNoEarlier : v.price == null ? S.cdNoPrice : won(v.lastDrop);
    next = v.nextPast ? fmt(S.cdNoLater, { n: v.row.cells.length - 1 }) : v.price == null ? S.cdNoPrice : won(v.nextDrop);
  }
  return `<div><dt>${esc(S.cdSumNow)}</dt><dd id="cd-now">${esc(now)}</dd></div><div><dt>${esc(S.cdSumLast)}</dt><dd id="cd-last">${esc(last)}</dd></div><div><dt>${esc(S.cdSumNext)}</dt><dd id="cd-next">${esc(next)}</dd></div>`;
}

export const captionText = (v, S) => fmt(S.cdTableCap, { kind: S.cdKinds[v.row.id] }) + (v.price != null ? fmt(S.cdTableCapPrice, { price: won(v.price) }) : '');
export function rowsHtml(v, S) {
  return v.points.map((p) => `<tr${v.now === p.i ? ' class="now"' : ''}><th scope="row">${esc(yearsLabel(S, v.row, p.i))}${v.now === p.i ? ' ' + esc(S.cdNowMark) : ''}</th><td class="n">${p.rate}</td><td class="n">${p.value == null ? '—' : p.value.toLocaleString('en-US')}</td><td class="n">${p.drop == null ? '—' : p.drop.toLocaleString('en-US')}</td></tr>`).join('');
}
// rows for Copy values (tab-separated) and Save CSV: a source line, the inputs, then the table
export function tableLines(v, S) {
  const head = [S.cdColYears, S.cdColRate, S.cdColValue, S.cdColDrop];
  const rows = v.points.map((p) => [yearsLabel(S, v.row, p.i) + (v.now === p.i ? ' ' + S.cdNowMark : ''), p.rate, p.value ?? '', p.drop ?? '']);
  return { head, rows };
}
export function toCsv(v, S, inputs) {
  const q = (x) => (/[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : String(x));
  const { head, rows } = tableLines(v, S);
  return '﻿' + [[S.cdSrcShort], ...inputs.map(([k, x]) => [k, x]), [], head, ...rows].map((r) => r.map(q).join(',')).join('\r\n') + '\r\n';
}
export function toTsv(v, S) { const { head, rows } = tableLines(v, S); return [head, ...rows].map((r) => r.join('\t')).join('\n'); }

// the address after "#": the inputs only (they stay in the browser; a fragment is not sent to the server)
export function toHash({ kind, price, regYear, regMonth, ref }) {
  const q = new URLSearchParams(); q.set('k', kind);
  if (price != null && !Number.isNaN(price)) q.set('p', String(price));
  if (regYear != null) q.set('y', String(regYear)); if (regMonth != null) q.set('m', String(regMonth));
  if (ref) q.set('d', ref);
  return '#' + q.toString();
}
export function fromHash(hash) {
  const q = new URLSearchParams(String(hash || '').replace(/^#/, '')); const o = {};
  if (rowById(q.get('k'))) o.kind = q.get('k');
  const p = parsePrice(q.get('p')); if (p != null && !Number.isNaN(p)) o.price = p;
  if (/^\d{4}$/.test(q.get('y') || '')) o.regYear = Number(q.get('y'));
  if (/^(1[0-2]|[1-9])$/.test(q.get('m') || '')) o.regMonth = Number(q.get('m'));
  if (/^\d{4}-\d\d-\d\d$/.test(q.get('d') || '')) o.ref = q.get('d');
  return o;
}

// The chart: one bar per cell, a line through their tops, a rate axis on the left (and the same ticks in won on the
// right when a price is given). The cell for "now" is marked by a filled bar, a "now" label and a dashed line, not
// by colour alone; the cell being read (keyboard, mouse, touch) by an outline. Sized to the box it is drawn in (w px).
export const CHART_H = 240;
export function chartSvg(v, S, w, sel) {
  const H = CHART_H, top = 26, bottom = 30, left = 40, right = v.price != null ? 56 : 14;
  const pw = Math.max(40, w - left - right), ph = H - top - bottom, n = v.points.length, band = pw / n;
  const x = (i) => left + band * i, y = (m) => top + ph * (1 - m / 1000), r1 = (z) => Math.round(z * 10) / 10;
  const out = [];
  for (const t of [0, 200, 400, 600, 800, 1000]) {
    out.push(`<line class="grid" x1="${left}" x2="${r1(left + pw)}" y1="${r1(y(t))}" y2="${r1(y(t))}"/>`);
    out.push(`<text class="ax" x="${left - 6}" y="${r1(y(t) + 4)}" text-anchor="end">${(t / 1000).toFixed(1)}</text>`);
    if (v.price != null) out.push(`<text class="ax" x="${r1(left + pw + 6)}" y="${r1(y(t) + 4)}">${esc(compact(v.price * t / 1000))}</text>`);
  }
  const every = band >= 22 ? 1 : band >= 11 ? 2 : 5;
  const gap = Math.min(4, band * 0.2);
  for (const p of v.points) {
    const cls = 'bar' + (v.now === p.i ? ' now' : '') + (sel === p.i ? ' sel' : '');
    out.push(`<rect class="${cls}" x="${r1(x(p.i) + gap / 2)}" y="${r1(y(p.m))}" width="${r1(band - gap)}" height="${r1(Math.max(0.5, ph * p.m / 1000))}"/>`);
    const nearNow = v.now != null && p.i !== v.now && Math.abs(p.i - v.now) * band < 22; /* the "now" year's label wins */
    if (v.now === p.i || (!nearNow && (p.i % every === 0 || p.i === n - 1))) out.push(`<text class="ax" x="${r1(x(p.i) + band / 2)}" y="${H - bottom + 16}" text-anchor="middle">${esc(axisLabel(v.row, p.i))}</text>`);
  }
  out.push(`<polyline class="line" points="${v.points.map((p) => `${r1(x(p.i) + band / 2)},${r1(y(p.m))}`).join(' ')}"/>`);
  for (const p of v.points) out.push(`<circle class="dot" cx="${r1(x(p.i) + band / 2)}" cy="${r1(y(p.m))}" r="${sel === p.i ? 4.5 : 2.5}"/>`);
  if (v.now != null) {
    const cx = x(v.now) + band / 2;
    out.push(`<line class="now-line" x1="${r1(cx)}" x2="${r1(cx)}" y1="${top - 8}" y2="${top + ph}"/>`);
    out.push(`<text class="now-label" x="${r1(Math.min(Math.max(cx, left + 14), left + pw - 14))}" y="${top - 12}" text-anchor="middle">${esc(S.cdNowLabel)}</text>`);
  }
  if (sel != null) { const cx = x(sel) + band / 2; out.push(`<line class="sel-line" x1="${r1(cx)}" x2="${r1(cx)}" y1="${top}" y2="${top + ph}"/>`); }
  out.push(`<text class="ax" x="${r1(left + pw / 2)}" y="${H - 2}" text-anchor="middle">${esc(S.cdAxisX)}</text>`);
  return { viewBox: `0 0 ${Math.round(w)} ${H}`, inner: out.join('') };
}
// which cell is under a point x (px from the chart's left edge) in a chart drawn w px wide
export function cellAt(v, w, px) {
  const left = 40, right = v.price != null ? 56 : 14, pw = Math.max(40, w - left - right), band = pw / v.points.length;
  return Math.min(v.points.length - 1, Math.max(0, Math.floor((px - left) / band)));
}
