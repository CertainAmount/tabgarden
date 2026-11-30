// Korea Car Depreciation Chart in Node: the table against the directive's PDF (research/car-depreciation/check-table.mjs),
// how years are counted, rows that end or continue, amounts, the address after #, CSV, and the worked examples that the
// page's text quotes (tests/e2e.cjs checks that the page shows these same numbers).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROWS, compute, elapsedYears, parsePrice, cellFor, rowById, toHash, fromHash, toCsv, toTsv, chartSvg, cellAt, milli } from '../src/car-residual.js';
import { TOOLS } from '../tools.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const S = TOOLS.find((x) => x.id === 'car-depreciation').strings.en;
let n = 0; const ok = (f, what) => { f(); n++; void what; };

// 1. the table, cell by cell, against the PDF and the Busan CSV (exit 0 only if all match)
const D = path.join(ROOT, '../improve/data/2026-11-30-simple-tools');
const check = execFileSync(process.execPath, [path.join(ROOT, 'research/car-depreciation/check-table.mjs'), path.join(D, 'primary/moi-hunryeong417-sigapyojun.pdf'), path.join(D, 'public-samples/busan-car-residual.csv')], { encoding: 'utf8' });
ok(() => assert.match(check, /cells: 124\/124 /), 'all cells'); ok(() => assert.match(check, /Busan CSV 2025: 7\/7 rows/), 'busan');

// 2. data shape: rates fall year by year within each row; thousandths
for (const r of ROWS) ok(() => { const m = r.cells.map(milli); for (let i = 1; i < m.length; i++) assert.ok(m[i] <= m[i - 1], `${r.id} ${i}`); });
ok(() => assert.deepEqual([milli('0.06'), milli('0.9'), milli('0.050')], [60, 900, 50]));

// 3. years: whole years from the month of first registration to the month of the date
ok(() => assert.equal(elapsedYears(2022, 3, '2026-11-30'), 4));
ok(() => assert.equal(elapsedYears(2022, 3, '2026-03-01'), 4)); // the same month counts as a full year
ok(() => assert.equal(elapsedYears(2022, 3, '2026-02-28'), 3));
ok(() => assert.equal(elapsedYears(2026, 11, '2026-11-30'), 0));
ok(() => assert.equal(elapsedYears(2026, 12, '2026-11-30'), null)); // before registration
// rows that end (no rate past them) and rows that continue (이하 동일, 이후)
ok(() => assert.deepEqual(cellFor(rowById('car-kr'), 21), { i: 20, past: true }));
ok(() => assert.deepEqual(cellFor(rowById('van-biz'), 8), { i: 7, past: true }));
ok(() => assert.deepEqual(cellFor(rowById('car-biz'), 9), { i: 4, past: false }));
ok(() => assert.deepEqual(cellFor(rowById('moto'), 7), { i: 6, past: false }));
ok(() => assert.deepEqual(cellFor(rowById('camper'), 30), { i: 11, past: false }));

// 4. prices
ok(() => assert.deepEqual(['1,5', '30,00,000', '1,000', ',100'].map((x) => Number.isNaN(parsePrice(x))), [true, true, false, true]));
ok(() => assert.deepEqual(['30,000,000', ' 30000000 ', '₩1,000', '5000원', '', '12.5', '-3', '0', '1000000000001'].map(parsePrice), [30000000, 30000000, 1000, 5000, null, NaN, NaN, NaN, NaN]));

// 5. the worked examples on the page (content/en/car-depreciation.md)
export const EXAMPLES = [
  { in: { kind: 'car-kr', price: 30000000, regYear: 2022, regMonth: 3, ref: '2026-11-30' }, years: 4, rate: '0.437', value: 13110000, last: 2430000, next: 2070000 },
  { in: { kind: 'car-im', price: 50000000, regYear: 2016, regMonth: 1, ref: '2026-11-30' }, years: 10, rate: '0.117', value: 5850000, last: 1250000, next: 1000000 },
  { in: { kind: 'moto', price: 4000000, regYear: 2017, regMonth: 6, ref: '2026-11-30' }, years: 9, rate: '0.100', value: 400000, last: 0, next: 0 },
];
for (const e of EXAMPLES) ok(() => {
  const v = compute(e.in);
  assert.deepEqual([v.years, v.points[v.now].rate, v.points[v.now].value, v.lastDrop, v.nextDrop], [e.years, e.rate, e.value, e.last, e.next], JSON.stringify(e.in));
});
ok(() => { const v = compute({ kind: 'car-kr', price: 30000000, regYear: 2005, regMonth: 12, ref: '2026-11-30' }); assert.deepEqual([v.years, v.now, v.nextPast, v.nextDrop], [20, 20, true, null]); });
ok(() => { const v = compute({ kind: 'car-kr', price: 30000000, regYear: 2005, regMonth: 11, ref: '2026-11-30' }); assert.deepEqual([v.years, v.now, v.past], [21, null, true]); });
ok(() => { const v = compute({ kind: 'car-kr', price: 30000000, regYear: 2026, regMonth: 11, ref: '2026-11-30' }); assert.deepEqual([v.years, v.lastDrop, v.nextDrop], [0, null, 30000000 * (826 - 725) / 1000]); });
// a year's drop is the difference of the shown (rounded) amounts, so the table adds up
ok(() => { const v = compute({ kind: 'camper', price: 123457 }); for (const p of v.points.slice(1)) assert.equal(p.drop, v.points[p.i - 1].value - p.value); });
ok(() => { const v = compute({ kind: 'car-kr', price: 1e12 }); assert.equal(v.points[17].value, 60e9); }); // exact at the largest price

// 6. the address after # (inputs only), CSV and copy text
ok(() => { const i = { kind: 'truck-biz', price: 25000000, regYear: 2020, regMonth: 7, ref: '2026-11-30' }; assert.deepEqual(fromHash(toHash(i)), i); });
ok(() => assert.deepEqual(fromHash('#k=nope&p=abc&y=20x&m=13&d=yesterday'), {}));
ok(() => { const v = compute(EXAMPLES[0].in); const c = toCsv(v, S, [['a', 'b']]); assert.ok(c.startsWith('﻿') && c.includes('\r\n4 years (now),0.437,13110000,2430000\r\n'), c.slice(0, 300)); });
ok(() => { const v = compute(EXAMPLES[0].in); assert.equal(toTsv(v, S).split('\n').length, 22); });

// 7. the chart: one bar per cell, "now" marked by more than colour (label, dashed line), the pointer maps to cells
ok(() => { const v = compute(EXAMPLES[0].in); const c = chartSvg(v, S, 600, 2); assert.equal((c.inner.match(/<rect class="bar/g) || []).length, 21); assert.match(c.inner, /class="bar now"/); assert.match(c.inner, /class="now-label"[^>]*>now</); assert.match(c.inner, /class="now-line"/); assert.match(c.inner, /class="bar sel"/); });
ok(() => { const v = compute({ kind: 'car-biz' }); for (const w of [320, 600, 1100]) { assert.equal(cellAt(v, w, 0), 0); assert.equal(cellAt(v, w, w), 4); } });

console.log(`car-residual (node): ${n} checks; ${check.split('\n').filter((l) => /^cells|^Busan/.test(l)).join('; ')}`);
