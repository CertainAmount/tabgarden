// Convert Excel 1904 Date System to 1900 in Node: every made-up workbook (research/convert-excel-1904-date-system-to-1900/
// make_samples.py) read and written in both modes through src/xlsx-date-system.js; each copy judged by
// research/convert-excel-1904-date-system-to-1900/check.py (Python's zipfile, ElementTree, re and datetime, nothing
// shared with the page) against the original and the answers make_samples.py wrote down. Then: the file given is not
// changed, the refusals and the page's sentences for them, each limit with one input over it, the examples of the
// standard and of Microsoft's page, the pieces of the engine (numbers moved as text, date-sized numbers in formulas,
// kinds of number formats), the planted bugs of mutation.csv, the measured numbers on the page (measure.csv), and the
// time against the number of date cells, styles and rules (tests/timing.mjs, twice the size).
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { linear } from './timing.mjs';
import { pageCode } from './hostile-seeds/limits.mjs';
import { zip } from './hostile-seeds/common.mjs';
import { pageRules } from './xlsx-date-system-rules.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ID = 'convert-excel-1904-date-system-to-1900';
const RES = path.join(ROOT, 'research', ID);
const E = await import(path.join(ROOT, 'src/xlsx-date-system.js'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

// the limits are Break Links in Excel's (the same values, said the same way)
{
  const B = await import(path.join(ROOT, 'src/xlsx-break-limits.js'));
  for (const k of Object.keys(E.LIMITS)) eq(E.LIMITS[k], B.LIMITS[k], `LIMITS.${k} is Break Links in Excel's`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-d19-'));
const DEV = path.join(tmp, 'samples');
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV, '--heavy'], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const bytes = (f) => new Uint8Array(fs.readFileSync(f));
const D = (f) => path.join(DEV, f);
const T = { ...(await import(path.join(ROOT, 'tools.mjs'))).UI.en, ...(await import(path.join(ROOT, 'tools.mjs'))).TOOLS.find((t) => t.id === ID).strings.en };
const page = await pageCode(ID, ['MB', 'MiB', 'QUIET', 'WHY', 'limitWords', 'why', 'sheetsWord', 'placesText', 'chartLine', 'leftLines', 'summary', 'doneLine', 'doneRows', 'outName', 'extOf'], { LIMITS: E.LIMITS, fileStem: (await import(path.join(ROOT, 'src/safe-out.js'))).fileStem });
const filled = (t, what) => ok(!/\{\w+\}|undefined|NaN|\[object|null/.test(t), `${what}: an empty fill: ${t}`);

// ---------- every sample in both modes, judged by check.py ----------
const made = Object.keys(EXP).filter((f) => !f.startsWith('heavy/'));
const scans = {};
{
  const out = path.join(tmp, 'out'); fs.mkdirSync(out);
  const results = {};
  let copies = 0;
  for (const f of made) {
    const e = EXP[f];
    const s = await E.dateSystem(bytes(D(f)), { mode: 'scan' });
    scans[f] = s;
    if (e.refuse) { ok(s.error && s.error.code === e.refuse, `${f}: refused as ${e.refuse}: ${JSON.stringify(s.error || s.counts)}`); continue; }
    ok(!s.error, `${f}: read: ${JSON.stringify(s.error)}`);
    eq([s.system, s.ignored, s.manual, s.macros], [e.system, e.ignored, e.manual, e.macros], `${f}: system, ignored, manual calculation, macros`);
    for (const [k, v] of Object.entries(e.counts)) eq(s.counts[k], v, `${f}: ${k}`);
    for (const mode of ['shift', 'flag']) {
      const x = await E.dateSystem(bytes(D(f)), { mode });
      const refuse = e.ignored ? 'ignored' : mode === 'shift' && e.system === 1900 ? 'not-1904' : null;
      if (refuse) { ok(x.error && x.error.code === refuse, `${f} ${mode}: refused as ${refuse}`); continue; }
      ok(!x.error, `${f} ${mode}: ${JSON.stringify(x.error)}`);
      for (const [k, v] of Object.entries(e.counts)) eq(x.counts[k], v, `${f} ${mode}: ${k} the same as when read`);
      eq(x.counts.chartsFlagged, e.chartsFlagged, `${f} ${mode}: charts whose flag changed`);
      eq(x.to, mode === 'shift' ? 1900 : e.system === 1900 ? 1904 : 1900, `${f} ${mode}: the system of the copy`);
      fs.writeFileSync(path.join(out, `${f}.${mode}${path.extname(f)}`), Buffer.from(await x.blob.arrayBuffer()));
      results[`${f}|${mode}`] = { counts: x.counts, system: x.system, to: x.to };
      copies++;
    }
  }
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results));
  const j = spawnSync('python3', ['-I', path.join(RES, 'check.py'), DEV, out, '--expected', path.join(DEV, 'expected.json')], { encoding: 'utf8', timeout: 600000 });
  eq(j.status, 0, 'check.py on every copy:\n' + j.stdout + j.stderr);
  const m = /check\.py: (\d+) copies, (\d+) moved dates/.exec(j.stdout);
  eq(Number(m[1]), copies, 'check.py judged every copy');
  ok(copies >= 19 && Number(m[2]) >= 180, `${copies} copies, ${m[2]} moved dates`);
  lines.push(`${made.length} made-up workbooks (${made.filter((f) => EXP[f].refuse).length} refused): ${copies} copies in two modes judged by check.py (text outside the values, each value, the date each moved cell shows in both systems, untouched parts by their stored bytes, the counts): 0 problems; ${m[2]} moved dates read the same before and after`);
}

// ---------- the file given is not changed; a copy that changes nothing but the setting ----------
{
  const b = bytes(D('d01-kinds.xlsx')), before = Buffer.from(b);
  const x = await E.dateSystem(b, { mode: 'shift' });
  ok(Buffer.from(b).equals(before), 'the bytes given are not changed');
  eq(x.changed.sort(), ['xl/workbook.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml'], 'd01: the parts written again');
  const f = await E.dateSystem(b, { mode: 'flag' });
  eq(f.changed, ['xl/workbook.xml'], 'd01 setting only: the workbook part alone written again');
  // a Blob in: the same copy
  const xb = await E.dateSystem(new Blob([b]), { mode: 'shift' });
  ok(Buffer.from(await xb.blob.arrayBuffer()).equals(Buffer.from(await x.blob.arrayBuffer())), 'a Blob gives the same copy as bytes');
}

// ---------- the examples of the standard and of Microsoft's page ----------
{
  const s = scans['d11-examples.xlsx'];
  eq(s.examples.map((e) => [e.value, e.now, e.copy]), [['39267', '7/5/2011', '7/5/2011'], ['2225', '2/3/1910', '2/3/1910'], ['0', '1/1/1904', '1/1/1904']], 'd11: 2011-07-05 (39267 in 1904, Microsoft), 1910-02-03 (2225, the standard), 1904-01-01 (0): shown the same in the copy');
  eq(s.examples.map((e) => e.flip), ['7/4/2007', '2/2/1906', '1/0/1900'], 'd11: with only the setting changed, 4 years and 1 day earlier (0 is January 0, 1900)');
  const d1 = scans['d01-kinds.xlsx'];
  ok(d1.examples.length === 5 && d1.examples.filter((e) => e.sheet === 'Dates').length === 3, 'd01: at most 3 examples from one sheet');
  eq(scans['d10-three.xlsx'].examples.length, E.EXAMPLES, 'd10: at most 8 examples');
  ok(d1.examples.every((e) => e.now === e.copy), 'd01: every example shows the same in the copy');
}

// ---------- the page's sentences: before Convert, after it, and for each refusal ----------
{
  const rules = pageRules(T, page);
  for (const f of made) {
    const s = scans[f], e = EXP[f];
    const broken = rules(f, e, s);
    eq(broken, [], `${f}: the page's sentences`);
    if (e.refuse) { filled(page.why(f, s.error), f); continue; }
    filled([page.summary(s, f), ...page.leftLines(s), page.chartLine(s, null) || ''].join('\n'), `${f} sentences`);
  }
  // after Convert: the line, the table, the copy's name
  const x = await E.dateSystem(bytes(D('d05-charts.xlsx')), { mode: 'shift' });
  const out = page.outName('d05-charts.xlsx', x.mode, x.to);
  eq(out, 'd05-charts-1900-dates.xlsx', 'the copy\'s name, shift');
  eq(page.outName('d06-macros.xlsm', 'flag', 1900), 'd06-macros-1900-date-setting.xlsm', 'the copy\'s name keeps .xlsm');
  eq(page.outName('d07-1900.xlsx', 'flag', 1904), 'd07-1900-1904-date-setting.xlsx', 'the copy\'s name, setting to 1904');
  const dl = page.doneLine(x, out);
  filled(dl, 'done line'); ok(dl.startsWith('d05-charts-1900-dates.xlsx: date cells moved by 1,462 days: 1, on 1 sheet.'), dl);
  const rows = page.doneRows(x).map((r) => r.join(' = '));
  ok(rows.includes('Charts whose own date setting changed = 2 of 3') && rows.includes('Workbook date system = 1904 to 1900') && rows.includes('Parts of the file = 4 written again, ' + (x.copied).toLocaleString('en-US') + ' copied unchanged'), 'the table after Convert: ' + rows.join(' | '));
  const f7 = await E.dateSystem(bytes(D('d07-1900.xlsx')), { mode: 'flag' });
  ok(page.doneLine(f7, 'c.xlsx').includes('read 4 years and 1 day later'), 'setting to 1904: the dates read later');
  const f1 = await E.dateSystem(bytes(D('d01-kinds.xlsx')), { mode: 'flag' });
  ok(page.doneLine(f1, 'c.xlsx').includes('read 4 years and 1 day earlier'), 'setting to 1900: the dates read earlier');
  ok(page.chartLine(x, x).includes('Charts: 3.') && page.chartLine(x, x).includes('charts with one: 1'), 'the charts line after a shift');
  ok(page.placesText(scans['d01-kinds.xlsx']) === 'Dates!A14', 'the formula with a date-sized number named by its place');
  lines.push('the page\'s sentences for each made-up workbook: the system, the date cells and every count not 0 said with its number; each refusal its own sentence with the file\'s name');
}

// ---------- each limit: one input over it, refused with the limit in the page's sentence, quickly ----------
{
  const { over } = await import(path.join(ROOT, 'tests/hostile-seeds', `${ID}.mjs`));
  // the ways the page writes a limit: the number, or in MB, MiB or KiB when whole (the shared harness's own list is in
  // tests/hostile.mjs, which runs this seed's cases too; not imported here, so this test stays this tool's alone)
  const n = (x) => x.toLocaleString('en-US');
  const limitForms = (v) => [n(v), ...[[1e6, 'MB'], [1048576, 'MiB'], [1024, 'KiB']].filter(([u]) => v % u === 0).map(([u, w]) => `${n(v / u)} ${w}`)];
  eq(Object.keys(over.cases).map((k) => k.slice(7)).sort(), Object.keys(E.LIMITS).sort(), 'a case for every limit');
  for (const [k, c] of Object.entries(over.cases)) {
    const input = c.make();
    const t0 = process.cpuUsage();
    const x = await E.dateSystem(input, { mode: 'scan' });
    const u = process.cpuUsage(t0), ms = (u.user + u.system) / 1000;
    ok(x.error && x.error.code === c.code, `${k}: refused as ${c.code}: ${JSON.stringify(x.error || x.counts)}`);
    const t = page.why('a.xlsx', x.error);
    const value = E.LIMITS[k.slice(7)];
    ok((c.shows && t.includes(c.shows)) || limitForms(value).some((f) => t.includes(f)), `${k}: the sentence holds the limit: ${t}`);
    ok(t.includes(c.what), `${k}: the sentence names what is over: ${t}`);
    ok(ms < 20000, `${k}: refused in ${ms.toFixed(0)} ms of processor time`);
  }
  lines.push(`each of the ${Object.keys(E.LIMITS).length} limits: one input over it, refused with the limit in the page's sentence`);
}

// ---------- heavy inputs: the big sheet read to its end, the bomb refused before it is read ----------
{
  const big = await E.dateSystem(new Blob([bytes(D('heavy/h-big.xlsx'))]), { mode: 'scan' });
  eq(big.counts.dates, EXP['heavy/h-big.xlsx'].dates, 'h-big: every date cell counted');
  const bomb = await E.dateSystem(bytes(D('heavy/h-bomb.xlsx')), { mode: 'scan' });
  eq(bomb.error, { code: 'too-big', detail: EXP['heavy/h-bomb.xlsx'].detail }, 'h-bomb: refused from the size it states');
  ok(page.why('h-bomb.xlsx', bomb.error).includes('2,048 MiB'), 'h-bomb: the sentence says 2,048 MiB');
}

// ---------- the pieces ----------
{
  eq(E.shifted('39267.604166666664'), { text: '40729.604166666664', float: false }, 'the fraction kept as written');
  eq(E.shifted('0'), { text: '1462', float: false }, '0 -> 1462');
  eq(E.shifted('.5'), { text: '1462.5', float: false }, '.5 -> 1462.5');
  eq(E.shifted(' 39267 '), { text: '40729', float: false }, 'spaces around');
  eq(E.shifted('3.9267E4'), { text: '40729', float: true }, 'an exponent read as a double');
  eq(E.shifted('+1'), { text: '1463', float: true }, 'a sign read as a double');
  eq(E.shifted('abc'), null, 'not a number');
  eq(E.shifted('.'), null, 'a point alone is not a number');
  // a fraction that a double cannot hold exactly: kept as written, digit for digit
  const long = '2958.12345678901234567890123';
  eq(E.shifted(long).text, '4420.12345678901234567890123', 'a fraction longer than a double holds, kept');
  eq(E.dateNumbers('A1>43831'), 1, 'a date-sized number');
  eq(E.dateNumbers('DATE(2011,7,5)'), 0, 'the year of DATE is not counted');
  eq(E.dateNumbers('date ( 2011 , 7, 5)+40000'), 1, 'DATE with spaces, and a number after it');
  eq(E.dateNumbers('SUM(A1462:A1500)'), 0, 'cell references');
  eq(E.dateNumbers('SUM(1462:1500)'), 0, 'a range of rows');
  eq(E.dateNumbers("SUM(Sheet1!1500:1600)+'S 40000'!A1"), 0, 'rows after a sheet, a quoted sheet name');
  eq(E.dateNumbers('"40000"&A1'), 0, 'text in quotes');
  eq(E.dateNumbers('Table1[[#This Row],[40000]]'), 0, 'a structured reference');
  eq(E.dateNumbers('A1+1461+1462+2958465+2958466'), 2, 'the ends of the range');
  eq(E.dateNumbers('4E+4+1.5E3'), 2, 'numbers with an exponent');
  eq(E.dateNumbers('$A$40000+R1C40000'), 0, 'absolute references, R1C1');
  eq(['m/d/yyyy', 'h:mm', '[h]:mm', 'mm:ss', 'General', '0.00', '@', 'mmm', 'yyyy-mm-dd hh:mm', '[$-409]d-mmm-yy;@', null].map(E.formatKind), ['date', 'time', 'elapsed', 'time', 'general', 'number', 'number', 'date', 'date', 'date', 'unknown'], 'kinds of number formats');
  eq(E.setAttr('<calcPr calcId="1"/>', 'fullCalcOnLoad', '1'), '<calcPr calcId="1" fullCalcOnLoad="1"/>', 'an attribute added to an empty tag');
  eq(E.setAttr("<workbookPr date1904='true' x=\"1\">", 'date1904', '0'), '<workbookPr date1904="0" x="1">', 'an attribute set');
}

// ---------- the workbook part: what is inserted where ----------
{
  const x = await E.dateSystem(bytes(D('d07-1900.xlsx')), { mode: 'flag' });
  const raw = await partOf(x.blob, 'xl/workbook.xml');
  ok(/<fileVersion appName="xl"\/><workbookPr date1904="1"\/><bookViews>/.test(raw), 'workbookPr inserted after fileVersion: ' + raw);
  ok(/<\/sheets><calcPr fullCalcOnLoad="1"\/><\/workbook>/.test(raw), 'calcPr inserted after the sheets: ' + raw);
  const chart = await partOf(x.blob, 'xl/charts/chart1.xml');
  ok(/<c:chartSpace [^>]*><c:date1904 val="1"\/><c:lang/.test(chart), 'a chart\'s date1904 inserted first: ' + chart.slice(0, 300));
}

// ---------- planted bugs (mutation.csv, written by mutate.mjs): each caught ----------
{
  const [head, ...rows] = parseCsv(fs.readFileSync(path.join(RES, 'mutation.csv'), 'utf8'));
  const caught = rows.filter((r) => r[head.indexOf('caught')] === 'yes').length, all = rows.filter((r) => r[head.indexOf('file')]).length;
  eq(caught, all, 'mutation.csv: every planted bug caught');
  ok(all >= 20, `mutation.csv: ${all} planted bugs`);
  ok(rows.some((r) => /^src\/tools\//.test(r[0])), 'mutation.csv: the page\'s code broken too');
  lines.push(`mutation.csv: ${caught} of ${all} planted bugs caught (engine and page)`);
}

// ---------- the measured numbers on the page (measure.csv) ----------
{
  const [head, ...recs] = fs.readFileSync(path.join(RES, 'measure.csv'), 'utf8').trim().split('\n').map((l) => l.split(','));
  const c = (r, k) => r[head.indexOf(k)];
  const md = fs.readFileSync(path.join(ROOT, 'content/en', `${ID}.md`), 'utf8');
  for (const r of recs) {
    const cells = Number(c(r, 'cells')).toLocaleString('en-US');
    const want = `${cells} date cells (a ${c(r, 'file_mb')} MB file) took ${Number(c(r, 'cpu_s')).toFixed(2)} s`;
    ok(md.includes(want), `the page: ${want}`);
  }
  const most = Math.max(...recs.map((r) => Number(c(r, 'peak_rss_mib'))));
  ok(md.includes(`${most.toLocaleString('en-US')} MiB`), `the page: the largest peak memory, ${most} MiB`);
  ok(md.includes(`Node ${c(recs[0], 'node').slice(1)}`) && md.includes(c(recs[0], 'date').replace(/^2026-12-(\d+)$/, 'December $1, 2026')), 'the page: the Node version and the date of the measure');
}

// ---------- the time against the input (twice the size) ----------
{
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const P = 'http://schemas.openxmlformats.org/package/2006/relationships', X = '<?xml version="1.0" encoding="UTF-8"?>';
  const bookOf = (rows, { xfs = '<xf numFmtId="0"/><xf numFmtId="14"/>', tail = '', names = '' } = {}) => zip([
    { name: '[Content_Types].xml', data: `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>` },
    { name: '_rels/.rels', data: `${X}<Relationships xmlns="${P}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `${X}<workbook xmlns="${NS}" xmlns:r="${R}"><workbookPr date1904="1"/><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets>${names}</workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `${X}<Relationships xmlns="${P}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: `${X}<styleSheet xmlns="${NS}"><cellXfs>${xfs}</cellXfs></styleSheet>` },
    { name: 'xl/worksheets/sheet1.xml', data: `${X}<worksheet xmlns="${NS}"><sheetData>${rows}</sheetData>${tail}</worksheet>` },
  ]);
  const dates = (k) => { const o = []; for (let i = 1; i <= k; i++) o.push(`<row r="${i}"><c r="A${i}" s="1"><v>${30000 + i}.604166666664</v></c><c r="B${i}"><f>A${i}&gt;43831</f><v>1</v></c></row>`); return o.join(''); };
  await linear(ok, { name: 'date cells moved (with a formula each)', make: (k) => { const b = bookOf(dates(k)); return async () => { const x = await E.dateSystem(b, { mode: 'shift' }); if (x.error || x.counts.dates !== k || x.counts.formulaNumbers !== k) throw new Error(JSON.stringify(x.error || x.counts)); }; }, sizes: [20000, 40000], ratio: 3.2, cap: 120000 });
  // N styles, each with its own format code, one cell each
  const styled = (k) => { const fm = [], xf = [], rows = []; for (let i = 0; i < k; i++) { fm.push(`<numFmt numFmtId="${164 + i}" formatCode="yyyy-mm-dd &quot;${i}&quot;"/>`); xf.push(`<xf numFmtId="${164 + i}"/>`); rows.push(`<row r="${i + 1}"><c r="A${i + 1}" s="${i}"><v>${i}</v></c></row>`); } return bookOf(rows.join(''), { xfs: xf.join('') + `</cellXfs><numFmts>${fm.join('')}</numFmts><cellXfs>` }); };
  await linear(ok, { name: 'styles, each with its own date format', make: (k) => { const b = styled(k); return async () => { const x = await E.dateSystem(b, { mode: 'scan' }); if (x.error || x.counts.dates !== k) throw new Error(JSON.stringify(x.error || x.counts)); }; }, sizes: [5000, 10000], ratio: 3.2, cap: 120000 });
  const rules = (k) => { const o = []; for (let i = 0; i < k; i++) o.push(`<dataValidation type="date" operator="between" sqref="C${i + 1}"><formula1>${39000 + i}</formula1><formula2>DATE(2020,1,${i % 28 + 1})</formula2></dataValidation>`); return bookOf(dates(1), { tail: `<dataValidations count="${k}">${o.join('')}</dataValidations>` }); };
  await linear(ok, { name: 'date validation rules', make: (k) => { const b = rules(k); return async () => { const x = await E.dateSystem(b, { mode: 'shift' }); if (x.error || x.counts.validationMoved !== k || x.counts.validationFormulas !== k) throw new Error(JSON.stringify(x.error || x.counts)); }; }, sizes: [10000, 20000], ratio: 3.2, cap: 120000 });
  // one formula of many numbers and parentheses (the DATE( look-back is one token, not a search)
  const longF = (k) => bookOf(`<row r="1"><c r="A1"><f>${'DATE(('.repeat(1)}${Array.from({ length: k }, (_, i) => 40000 + i).join('+(')}${')'.repeat(k)}</f><v>1</v></c></row>`);
  await linear(ok, { name: 'one formula of many numbers', make: (k) => { const b = longF(k); return async () => { const x = await E.dateSystem(b, { mode: 'scan' }); if (x.error || x.counts.formulaNumbers !== 1) throw new Error(JSON.stringify(x.error || x.counts)); }; }, sizes: [50000, 100000], ratio: 3.2, cap: 120000 });
  // one long name of many numbers
  const longName = (k) => bookOf(dates(1), { names: `<definedNames><definedName name="N">${Array.from({ length: k }, (_, i) => 40000 + i).join('+')}</definedName></definedNames>` });
  await linear(ok, { name: 'one defined name of many numbers', make: (k) => { const b = longName(k); return async () => { const x = await E.dateSystem(b, { mode: 'scan' }); if (x.error || x.counts.names !== 1) throw new Error(JSON.stringify(x.error || x.counts)); }; }, sizes: [50000, 100000], ratio: 3.2, cap: 120000 });
  // 25 formulas with a date-sized number: the first 20 named, the rest counted
  {
    const fs25 = []; for (let i = 1; i <= 25; i++) fs25.push(`<row r="${i}"><c r="A${i}" s="1"><v>39267</v></c><c r="B${i}"><f>A${i}&gt;40000</f><v>0</v></c></row>`);
    const x = await E.dateSystem(bookOf(fs25.join('')), { mode: 'scan' });
    eq([x.counts.formulaNumbers, x.places.length, x.places[19].cell], [25, E.PLACES, 'B20'], '25 formulas: 20 named');
    ok(page.placesText(x).endsWith('S!B20 and 5 more'), 'the rest counted: ' + page.placesText(x));
  }
  lines.push('time in step with date cells, styles, validation rules and the length of one formula or name (twice the size: under 3.2 times the processor time)');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`tests/xlsx-date-system.mjs: ${n} checks`);

// ---------- helpers ----------
function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; continue; }
    if (ch === '"') q = true; else if (ch === ',') { row.push(f); f = ''; } else if (ch === '\n') { row.push(f); rows.push(row); row = []; f = ''; } else if (ch !== '\r') f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
// a part of a copy, read with Python's zipfile (another reader than the page's)
async function partOf(blob, name) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tg-d19-p-')), 'c.xlsx');
  fs.writeFileSync(f, Buffer.from(await blob.arrayBuffer()));
  return execFileSync('python3', ['-I', '-c', 'import sys,zipfile;sys.stdout.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]).decode("utf-8"))', f, name], { encoding: 'utf8' });
}
