// Split CSV for Excel engine (src/csv-split.js) in Node, on the test files of research/split-csv-for-excel/make_samples.py
// (with --big: 1,200,000 data rows with line breaks inside quoted cells at the cuts). Each set of parts is judged by
// research/split-csv-for-excel/check.py (Python's codecs, csv module, zipfile, ElementTree), not by the engine's own
// reader; check.py itself is first shown broken parts and must reject each. The browser runs the same files in
// tests/csv-split-e2e.cjs.
//   node tests/csv-split.mjs
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs'; import path from 'path'; import os from 'os'; import assert from 'assert'; import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import * as fflate from 'fflate';
import { preview, CsvError, LIMITS } from '../src/csv-read.js';
import { detect, setDecoderFactory as setEngineDecoder } from '../src/text-encoding.js';
import { split, plan, maxPart, checkPerPart, setDecoderFactory, MAX_PARTS } from '../src/csv-split.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RES = path.join(HERE, '../research/split-csv-for-excel');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'csv-split-'));
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), TMP, '--big'], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(TMP, 'expected.json'), 'utf8'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const SEP = { ',': 'comma', '\t': 'tab', ';': 'semicolon' };
const code = async (f) => { try { await f(); } catch (e) { return e instanceof CsvError ? [e.code, e.info] : ['other', String(e)]; } return null; };

// CP949 as Python's codec has it (browsers decode it through WHATWG euc-kr; Node's ICU does not know the extension)
{
  const table = JSON.parse(execFileSync('python3', ['-I', '-c', `import json
t={}
for a in range(0x81,0xff):
  for b in range(0x41,0xff):
    try: t['%02x%02x'%(a,b)]=bytes([a,b]).decode('cp949')
    except UnicodeDecodeError: pass
print(json.dumps(t))`], { encoding: 'utf8', maxBuffer: 1 << 24 }));
  const cp949 = (fatal) => { let carry = null; return { decode(b, { stream = false } = {}) {
    let s = '';
    if (carry !== null) { b = new Uint8Array([carry, ...b]); carry = null; }
    for (let i = 0; i < b.length; i++) {
      if (b[i] < 0x80) { s += String.fromCharCode(b[i]); continue; }
      if (i + 1 >= b.length && stream) { carry = b[i]; break; }
      const c = table[b[i].toString(16).padStart(2, '0') + (b[i + 1] ?? 0).toString(16).padStart(2, '0')];
      if (!c) { if (fatal) throw new TypeError('not CP949'); s += '�'; continue; }
      s += c; i++;
    }
    if (!stream && carry !== null) { if (fatal) throw new TypeError('cut'); s += '�'; carry = null; }
    return s;
  } }; };
  const factory = (label, fatal) => (label === 'euc-kr' ? cp949(fatal) : new TextDecoder(label, { fatal }));
  setEngineDecoder(factory); setDecoderFactory(factory);
}
const blobOf = (f) => new Blob([fs.readFileSync(path.join(TMP, f))]);
let saves = 0;
const save = async (parts, ext) => { const dir = path.join(TMP, 'out-' + saves++); fs.mkdirSync(dir); const out = [];
  for (const [i, p] of parts.entries()) { const f = path.join(dir, `part-${String(i + 1).padStart(4, '0')}.${ext}`); fs.writeFileSync(f, Buffer.from(await p.blob.arrayBuffer())); out.push(f); } return out; };
const check = (src, x, files) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), path.join(TMP, src), x.codec, SEP[x.sep], x.header ? 'header' : 'none', ...files], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 600000 }));
const settings = async (f) => { const d = await detect(blobOf(f)); const p = await preview(blobOf(f), { encoding: d.encoding, name: f }); return { encoding: d.encoding, delimiter: p.delimiter }; };

// ---------- plan: where the parts fall ----------
eq(maxPart(true), 1048575, 'a part with a header row holds 1,048,575 data rows'); eq(maxPart(false), LIMITS.rows, 'without: 1,048,576');
{
  const p = plan(1200001, { header: true });
  eq([p.data, p.count, p.part(0), p.part(1)], [1200000, 2, { from: 2, to: 1048576, rows: 1048575 }, { from: 1048577, to: 1200001, rows: 151425 }], 'plan of 1,200,001 rows');
  const q = plan(10, { header: false, perPart: 3 });
  eq([q.count, q.part(0), q.part(3)], [4, { from: 1, to: 3, rows: 3 }, { from: 10, to: 10, rows: 1 }], 'plan without a header');
  eq([plan(1, {}).count, plan(0, { header: false }).count, plan(1048576, {}).count, plan(1048577, {}).count], [0, 0, 1, 2], 'plan edges: header only, empty, exactly one sheet, one row more');
  for (const bad of [0, -1, 1.5, NaN, 1048576]) eq((() => { try { checkPerPart(bad, true); } catch (e) { return e.code; } })(), 'size', 'rows per part refused: ' + bad);
  eq((() => { try { checkPerPart(1048576, false); return 'ok'; } catch (e) { return e.code; } })(), 'ok', '1,048,576 rows per part without a header');
}

// ---------- check.py rejects broken parts (otherwise its passes would prove nothing) ----------
{
  const x = EXP['s01-multiline.csv'];
  const r = await split(blobOf('s01-multiline.csv'), { ...(await settings('s01-multiline.csv')), perPart: 10 });
  const files = await save(r.parts, 'csv');
  const good = check('s01-multiline.csv', x, files);
  ok(good.rows_same && good.text_same && good.with_header === 3 && good.bom === 3, 'unbroken parts pass: ' + JSON.stringify(good));
  const broken = (name, f) => { const d = path.join(TMP, 'broken-' + name); fs.mkdirSync(d); const out = files.map((p, i) => { const q = path.join(d, path.basename(p)); fs.writeFileSync(q, f(fs.readFileSync(p), i)); return q; }); return check('s01-multiline.csv', x, out); };
  const drop = broken('row', (b, i) => (i === 1 ? Buffer.from(b.toString('utf8').replace(/\r\n11,[^\r]*\r\n/, '\r\n')) : b));
  ok(!drop.rows_same && !drop.text_same, 'a missing row is found');
  const nohead = broken('head', (b, i) => (i === 1 ? Buffer.from('﻿' + b.toString('utf8').replace(/^﻿[^\r]*\r\n/, '')) : b));
  ok(nohead.with_header === 2 && !nohead.rows_same, 'a part without its header is found');
  const crlf = broken('crlf', (b, i) => (i === 2 ? Buffer.from(b.toString('utf8').replace(/\r\n$/, '\n')) : b));
  ok(crlf.rows_same && !crlf.text_same, 'a changed line end is found by the text check only');
  const nobom = broken('bom', (b, i) => (i === 0 ? b.subarray(3) : b));
  ok(nobom.bom === 2, 'a part without a BOM is found');
  const cut = broken('cut', (b) => Buffer.from(b.toString('utf8').replace('line one, of 13\nline', 'line one, of 13"\r\n"line')));
  ok(!cut.rows_same && cut.multiline_kept < cut.multiline_rows, 'a row cut at its line break is found');
}

// ---------- every test file: default parts, small parts, CSV and .xlsx, judged by check.py ----------
let runs = 0, judged = 0;
for (const [f, x] of Object.entries(EXP)) {
  if (x.refuse || f.startsWith('big-')) continue;
  const s = await settings(f);
  eq(s.delimiter, x.sep, f + ': separator found');
  for (const perPart of [undefined, 1, 4]) {
    for (const to of ['csv', 'xlsx']) {
      const opts = { ...s, header: x.header, perPart, to, fflate, name: f };
      if (x.xlsx_refuse && to === 'xlsx') {
        const c = await code(() => split(blobOf(f), opts));
        eq([c[0], c[1].row], [x.xlsx_refuse, x.xlsx_row], `${f}: .xlsx refused (${x.xlsx_refuse}) at the row of the file`);
        continue;
      }
      const r = await split(blobOf(f), opts);
      runs++;
      const want = plan(x.rows, { header: x.header, perPart: perPart ?? maxPart(x.header) });
      eq([r.records, r.parts.length], [x.rows, want.count], `${f} ${to} ${perPart}: rows and parts`);
      r.parts.forEach((p, i) => eq([p.from, p.to, p.rows], [want.part(i).from, want.part(i).to, want.part(i).rows], `${f}: part ${i + 1} rows as planned`));
      if (!r.parts.length) continue;
      const c = check(f, x, await save(r.parts, to === 'xlsx' ? 'xlsx' : 'csv'));
      ok(c.rows_same && c.fits && c.multiline_kept === c.multiline_rows && c.source_rows === x.rows, `${f} ${to} ${perPart}: ${JSON.stringify(c)}`);
      ok(c.with_header === (x.header ? r.parts.length : 0), `${f}: a header on every part (${c.with_header})`);
      if (to === 'csv') ok(c.text_same && c.bom === r.parts.length, `${f}: same text, a BOM on every part`); else ok(c.text_cells, f + ': text cells');
      judged++;
    }
  }
}

// ---------- slices: any slice size gives the same parts (CR LF, quotes and letters cut between slices) ----------
{
  let same = 0;
  for (const f of ['s01-multiline.csv', 's02-cp949.csv', 's03-utf16-tab.txt', 's05-mixed-ends.csv', 's04-no-header-semicolon.csv']) {
    const s = await settings(f), x = EXP[f];
    const ref = await Promise.all((await split(blobOf(f), { ...s, header: x.header, perPart: 2 })).parts.map(async (p) => Buffer.from(await p.blob.arrayBuffer()).toString('hex')));
    for (const chunk of [1, 2, 3, 5, 7, 13, 64]) {
      const r = await split(blobOf(f), { ...s, header: x.header, perPart: 2, chunk });
      eq(await Promise.all(r.parts.map(async (p) => Buffer.from(await p.blob.arrayBuffer()).toString('hex'))), ref, `${f}: slices of ${chunk} bytes give the same parts`);
      same++;
    }
  }
  ok(same === 35, 'slice sizes');
}

// ---------- refused ----------
eq((await code(() => split(blobOf('s06-unclosed.csv'), { encoding: 'utf-8', delimiter: ',' })))[1], { row: 3 }, 'unclosed quote: refused with the row it opens in');
eq((await code(() => split(blobOf('s06-unclosed.csv'), { encoding: 'utf-8', delimiter: ',', to: 'count' })))[0], 'unclosed', 'unclosed quote: found when counting');
eq((await code(() => detect(blobOf('r01-zip.csv'))))[0], 'zip', 'a ZIP is not CSV text');
eq((await code(() => split(new Blob([]), { encoding: 'utf-8', delimiter: ',' })))[0], 'empty', 'empty file');
eq((await code(() => split(blobOf('s01-multiline.csv'), { encoding: 'utf-8', delimiter: ',', to: 'xlsx' })))[0], 'engine', '.xlsx without its writer');
eq((await code(() => split(blobOf('s01-multiline.csv'), { encoding: 'utf-8', delimiter: ',', perPart: 0 })))[0], 'size', 'rows per part 0');
{
  const many = 'h\n' + Array.from({ length: MAX_PARTS + 1 }, (_, i) => i).join('\n') + '\n';
  eq((await code(() => split(new Blob([many]), { encoding: 'utf-8', delimiter: ',', perPart: 1 })))[0], 'parts', `more than ${MAX_PARTS} parts`);
  ok((await split(new Blob([many]), { encoding: 'utf-8', delimiter: ',', perPart: 2 })).parts.length === 501, '501 parts are made');
  eq((await code(() => split(new Blob(['"' + 'x'.repeat((4 << 20) + 10) + '"\n1\n']), { encoding: 'utf-8', delimiter: ',', chunk: 1 << 20 })))[0], 'head', 'a header row too long to repeat');
}
{ // a wrong guess of encoding: counted, the copy is still made
  const r = await split(blobOf('s02-cp949.csv'), { encoding: 'utf-8', delimiter: ',', perPart: 5 });
  ok(r.unreadable > 0 && r.parts.length === 3, 'CP949 read as UTF-8: parts made, unreadable letters counted (' + r.unreadable + ')');
}
{ // 0 rows of data: no parts; count mode gives the rows and no parts
  eq((await split(blobOf('s07-small.csv'), { encoding: 'utf-8', delimiter: ',', to: 'count' })).records, 4, 'count');
  eq((await split(new Blob(['only,a,header\r\n']), { encoding: 'utf-8', delimiter: ',' })).parts.length, 0, 'a header row only: no parts');
}

// ---------- 1,200,000 data rows, line breaks in quoted cells at both cuts, as CSV (default) and .xlsx ----------
let bigLine = '';
{
  const f = 'big-1.2m.csv', x = EXP[f];
  const t0 = Date.now();
  const r = await split(blobOf(f), { encoding: 'utf-8', delimiter: ',' });
  const ms = Date.now() - t0;
  eq([r.records, r.parts.length, r.parts[0].rows, r.parts[1].rows], [1200001, 2, 1048575, 151425], 'big: 2 parts, 1,048,575 and 151,425 data rows');
  const c = check(f, x, await save(r.parts, 'csv'));
  ok(c.rows_same && c.text_same && c.with_header === 2 && c.bom === 2 && c.max_rows === 1048576 && c.multiline_kept === x.multiline_rows && c.multiline_rows === x.multiline_rows, 'big CSV: ' + JSON.stringify(c));
  const l = JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'splitl.py'), path.join(TMP, f), 'utf-8', 'comma', path.join(TMP, 'splitl')], { encoding: 'utf8', maxBuffer: 1 << 26 }));
  ok(!l.rows_same && l.with_header === 1 && l.multiline_kept === x.multiline_rows - 1, 'split -l on the same file: a row cut, a part without its header: ' + JSON.stringify(l));
  const t1 = Date.now();
  const rx = await split(blobOf(f), { encoding: 'utf-8', delimiter: ',', to: 'xlsx', fflate, name: f });
  const msx = Date.now() - t1;
  const cx = check(f, x, await save(rx.parts, 'xlsx'));
  ok(cx.rows_same && cx.text_cells && cx.with_header === 2 && cx.max_rows === 1048576 && cx.multiline_kept === x.multiline_rows, 'big .xlsx: ' + JSON.stringify(cx));
  bigLine = `; 1,200,001 rows (${x.multiline_rows} with line breaks in cells): CSV ${ms} ms, .xlsx ${msx} ms, both judged whole by check.py; split -l on it: ${l.multiline_rows - l.multiline_kept} row cut, ${l.parts - l.with_header} of ${l.parts} parts without a header`;
}
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`csv-split (node): ${n} checks; ${runs} runs on ${Object.keys(EXP).length} test files, ${judged} judged by check.py (rows, text, header on every part, BOM, line breaks in cells kept)${bigLine}`);
