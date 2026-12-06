// XLSX to CSV in Node: the made-up workbooks of research/xlsx-to-csv/make_samples.py (written part by part with Python's
// zipfile; its expected.json comes from the values the generator put in, not from reading the files back) are read with
// src/xlsx-csv.js scanBook and written with writeSheet as the page's workers do, with each delimiter, with and without a
// byte order mark, with hidden rows and columns kept and left out; each CSV is judged by research/xlsx-to-csv/check.py
// (Python's csv module; nothing shared with the page), which is first given broken copies and must report each. The
// counts the page says are compared with the generator's; the file names, refusals, a time zone with daylight saving
// time, and the time of the CSV line writer on long inputs are checked.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/xlsx-to-csv');
const X = await import(pathToFileURL(path.join(ROOT, 'src/xlsx-csv.js')).href);
const { linear } = await import(pathToFileURL(path.join(ROOT, 'tests/timing.mjs')).href);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

// a child run: the stored CSV bytes of every sheet of two workbooks, as hex digests (for the time zone check)
if (process.argv[2] === '--digest') {
  const crypto = await import('node:crypto');
  const out = {};
  for (const f of ['w01-dates.xlsx', 'w02-dates-1904.xlsx']) {
    const file = new File([await fs.openAsBlob(path.join(process.argv[3], f))], f);
    const s = await X.scanBook(file);
    for (const sh of s.sheets) {
      const r = await X.writeSheet(file, sh.index, { scan: sh });
      out[`${f}/${sh.name}`] = crypto.createHash('sha256').update(Buffer.from(await r.blob.arrayBuffer())).digest('hex');
      const shown = await X.writeSheet(file, sh.index, { scan: sh, mode: 'shown' });
      out[`${f}/${sh.name}/shown`] = crypto.createHash('sha256').update(Buffer.from(await shown.blob.arrayBuffer())).digest('hex');
    }
  }
  console.log(JSON.stringify(out));
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xc-'));
const DEV = path.join(tmp, 'samples'), OUT = path.join(tmp, 'out');
fs.mkdirSync(OUT);
try {
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV], { stdio: 'ignore' });
  const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const names = Object.keys(EXP).sort();
  const fileOf = async (f) => new File([await fs.openAsBlob(path.join(DEV, f))], f);
  const judge = (args) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), DEV, ...args], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 600000, killSignal: 'SIGKILL' }));
  const scans = {};

  { // refusals: the reader's code for each file the generator made to be refused
    for (const f of names.filter((x) => EXP[x].refuse)) { const s = await X.scanBook(await fileOf(f)); eq(s.error, EXP[f].refuse, f); }
  }

  const books = names.filter((x) => !EXP[x].refuse);
  const record = [];
  let csvs = 0, fields = 0, sheets = 0;
  const CHOICES = [{ hidden: 'keep', delim: 'comma', bom: true }, { hidden: 'keep', delim: 'semicolon', bom: false }, { hidden: 'keep', delim: 'tab', bom: true }, { hidden: 'leave', delim: 'comma', bom: true }];
  for (const f of books) {
    const file = await fileOf(f), s = await X.scanBook(file);
    ok(!s.error, f + ': ' + JSON.stringify(s.error));
    scans[f] = s;
    eq(s.date1904, EXP[f].date1904, f + ' date system');
    eq(s.sheets.filter((x) => x.kind !== 'worksheet').map((x) => x.name), EXP[f].charts, f + ' sheets that are not worksheets');
    const work = s.sheets.filter((x) => x.kind === 'worksheet');
    eq(work.map((x) => [x.name, x.state]), EXP[f].sheets.map((x) => [x.name, x.state]), f + ' sheet names and states');
    const { names: csvName } = X.csvNames(work.map((x) => [f, x.name]));
    eq(csvName, EXP[f].sheets.map((x) => x.file), f + ' file names');
    for (const sh of work) {
      sheets++;
      const want = EXP[f].sheets.find((x) => x.name === sh.name);
      ok(!sh.error, `${f} ${sh.name}: ${JSON.stringify(sh.error)}`);
      for (const c of CHOICES) {
        const r = await X.writeSheet(file, sh.index, { hidden: c.hidden, delim: X.DELIMS[c.delim], bom: c.bom, scan: sh });
        const p = path.join(OUT, `${csvs++}.csv`);
        fs.writeFileSync(p, Buffer.from(await r.blob.arrayBuffer()));
        const j = judge([f, sh.name, p, '--hidden', c.hidden, '--delim', c.delim, '--bom', c.bom ? 'yes' : 'no']);
        ok(j.same, `${f} ${sh.name} ${JSON.stringify(c)}: ${JSON.stringify(j).slice(0, 1500)}`);
        fields += j.fields;
        record.push([f, sh.name, c.hidden, c.delim, c.bom ? 'yes' : 'no', j.rows, j.cols, j.fields, j.same ? 'yes' : 'no']);
        eq([r.rows, r.cols], [want[c.hidden].length, want[c.hidden].length ? want[c.hidden][0].length : 0], `${f} ${sh.name} ${c.hidden}: lines and fields said`);
        eq(X.sizeOf(sh, c.hidden).rows, r.rows, `${f} ${sh.name} ${c.hidden}: the size before saving = the CSV`);
        if (c.hidden === 'keep' && c.delim === 'comma') {
          const k = sh.counts, e = want.counts;
          const got = { rows: k.rows, cols: k.cols, hiddenRows: k.hiddenRows, hiddenCols: k.hiddenCols, merges: k.merges, noValue: k.noValue, cells: k.all.cells, formulas: k.all.formulas, errors: k.all.errors, formulaText: k.all.formulaText, notDate: k.all.notDate, subSecond: k.all.subSecond, mergedLeft: r.mergedLeft };
          eq(got, Object.fromEntries(Object.keys(got).map((x) => [x, e[x]])), `${f} ${sh.name}: counts`);
        }
      }
    }
  }
  // XC_RECORD=<file>: every CSV judged, one line each (research/xlsx-to-csv/results.csv)
  const q = (v) => (/[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  if (process.env.XC_RECORD) fs.writeFileSync(process.env.XC_RECORD, ['workbook,sheet,hidden,delimiter,bom,lines,fields_per_line,fields_checked,same', ...record.map((r) => r.map(q).join(','))].join('\n') + '\n');
  lines.push(`${books.length} made-up workbooks, ${sheets} worksheets, ${csvs} CSVs (each delimiter, with and without a BOM, hidden kept and left out): check.py read ${fields} fields, every one as expected; counts as the generator's; ${names.length - books.length} refused files with the expected reason`);

  { // the judge catches broken copies: each must be reported
    const f = 'w07-text.xlsx', sh = scans[f].sheets[0];
    const r = await X.writeSheet(await fileOf(f), sh.index, { scan: sh });
    const good = Buffer.from(await r.blob.arrayBuffer()), text = good.toString('utf8');
    const mutants = {
      'a field changed': Buffer.from(text.replace('say ""hi""', 'say ""hj""')),
      'no byte order mark': good.subarray(3),
      'LF line ends': Buffer.from(text.replace(/\r\n(?=(?:[^"]*"[^"]*")*[^"]*$)/g, '\n')),
      'a quote not doubled': Buffer.from(text.replace('""hi""', '"hi"')),
      'the last line left out': Buffer.from(text.slice(0, text.slice(0, -2).lastIndexOf('\r\n') + 2)),
      'a field moved to the next line': Buffer.from(text.replace('plain,,', 'plain,')),
      'a leading space trimmed': Buffer.from(text.replace('  spaces  ', 'spaces  ')),
    };
    const p0 = path.join(OUT, 'good.csv'); fs.writeFileSync(p0, good);
    ok(judge([f, sh.name, p0]).same, 'the unbroken copy passes');
    let caught = 0;
    for (const [what, b] of Object.entries(mutants)) {
      const p = path.join(OUT, 'm.csv'); fs.writeFileSync(p, b);
      ok(!Buffer.from(b).equals(good), what + ': the mutant differs');
      let j; try { j = judge([f, sh.name, p]); } catch { j = { same: false }; }
      ok(!j.same, `check.py missed: ${what}`); caught++;
    }
    lines.push(`check.py reported ${caught} of ${Object.keys(mutants).length} broken copies`);
  }

  { // shown mode: the engine's text; a short date of the regional settings is counted
    const f = 'w01-dates.xlsx', sh = scans[f].sheets[0];
    const r = await X.writeSheet(await fileOf(f), sh.index, { scan: sh, mode: 'shown' });
    const t = Buffer.from(await r.blob.arrayBuffer()).toString('utf8');
    ok(t.includes('\r\n7/4/2026,built-in 14,'), 'built-in 14 drawn as M/D/YYYY: ' + t.slice(0, 400));
    ok(sh.counts.shownAll.approx >= 2, 'built-in 14 and 22 counted as drawn by US English settings: ' + sh.counts.shownAll.approx);
    ok(sh.counts.all.differ > 0, 'cells that differ between the two modes are counted');
    const g = 'w03-numbers.xlsx', s3 = scans[g].sheets[0];
    const r3 = await X.writeSheet(await fileOf(g), s3.index, { scan: s3, mode: 'shown' });
    const t3 = Buffer.from(await r3.blob.arrayBuffer()).toString('utf8');
    ok(t3.includes('\r\n1.01,') === false && t3.includes(',1.01,') && t3.includes('12.3%') && t3.includes('($1,234.50)'), 'the page’s examples: 1.005 under 0.00 as 1.01, percent and currency as their formats show them: ' + t3.slice(0, 500));
    lines.push(`"As formatted (US English)": built-in short dates written as M/D/YYYY and counted (${sh.counts.shownAll.approx} cells), percent and currency formats drawn`);
  }

  { // the same bytes in two time zones, one with daylight saving time (no date is moved to the device's clock)
    const run = (tz) => { const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--digest', DEV], { encoding: 'utf8', env: { ...process.env, TZ: tz, TIMING_MUTANT: '' } }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); }; // (the child times nothing: no mutant there)
    const a = run('Asia/Seoul'), b = run('America/New_York');
    eq(a, b, 'the CSVs in Asia/Seoul and America/New_York');
    lines.push(`the same CSV bytes in Asia/Seoul and America/New_York (${Object.keys(a).length} CSVs of the two date workbooks)`);
  }

  { // the limit of cells in one sheet (8,000,000 in the reader): lowered to 5 here, the same path. The sheet over it
    // ends with the reason and its number, and the other sheets of the file are read
    const s = await X.scanBook(await fileOf('w04-formulas.xlsx'), { limits: { cells: 5 } });
    const [a, b] = s.sheets;
    ok(a.error && a.error.error === 'too-big' && /more than 5 cells/.test(a.error.detail) && !b.error && b.counts.rows === 1, 'a sheet over the cell limit: ' + JSON.stringify([a.error, b.error]));
    const t = await X.scanBook(await fileOf('w07-text.xlsx'), { limits: { stringChars: 1000 } });
    ok(t.error === 'too-big' && /more than 1000 characters/.test(t.detail), 'shared texts over their limit: the file is refused with the number: ' + JSON.stringify(t));
    lines.push('limits: a sheet over the cell limit gets its reason and number and the next sheet is read; shared texts over theirs: the file is refused with the number');
  }

  { // rows listed out of order are gathered, at most `gather` cells: the backwards sheet comes out in row order (judged
    // above), and over a lowered limit the writing stops with that limit
    const f = 'w09-odd.xlsx', sh = scans[f].sheets.find((x) => x.name === 'Backwards');
    ok(sh.counts.outOfOrder === 49, 'the backwards sheet: rows out of order counted ' + sh.counts.outOfOrder);
    let err = null;
    try { await X.writeSheet(await fileOf(f), sh.index, { scan: sh, gather: 10 }); } catch (e) { err = e; }
    ok(err instanceof X.WriteError && err.code === 'out-of-order' && err.info.limit === 10, 'over the gathering limit: ' + (err && err.message));
    // the characters of text gathered have their own limit (a few cells of 30,000 characters each took 634 MiB backwards)
    eq(sh.counts.chars, Array.from({ length: 50 }, (_, i) => `line ${i + 1}`.length).reduce((a, b) => a + b, 0), 'characters of text counted while reading');
    err = null;
    try { await X.writeSheet(await fileOf(f), sh.index, { scan: sh, gatherChars: 100 }); } catch (e) { err = e; }
    ok(err instanceof X.WriteError && err.code === 'out-of-order' && err.info.what === 'gatheredChars' && err.info.limit === 100, 'over the gathered characters: ' + (err && err.message));
    lines.push('rows listed backwards: written in row order; over a lowered gathering limit (10 cells, or 100 characters of text) the writing stops with that limit');
  }

  { // merged ranges: the index against a plain scan of every range, on random ranges that overlap; then its time
    let seed = 7; const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed % n; };
    let cells = 0, diff = 0;
    for (let t = 0; t < 40; t++) {
      const ms = Array.from({ length: 1 + rnd(30) }, () => { const r = rnd(30), c = rnd(12); return { s: { r, c }, e: { r: r + rnd(6), c: c + rnd(5) } }; });
      const idx = X.mergeIndex(ms);
      for (let r = 0; r < 40; r += 1 + rnd(3)) {
        idx.row(r);
        for (let c = 0; c < 20; c++) {
          const plain = ms.some((m) => r >= m.s.r && r <= m.e.r && c >= m.s.c && c <= m.e.c && !(m.s.r === r && m.s.c === c));
          cells++; if (plain !== idx.inside(c)) diff++;
        }
      }
    }
    eq(diff, 0, `merged ranges: the index and a plain scan differ on ${diff} of ${cells} cells`);
    // a range with its corners swapped (a damaged .xls) is read as the same range, so it cannot hide or keep other values
    const plainRange = [{ s: { r: 1, c: 0 }, e: { r: 4, c: 1 } }, { s: { r: 8, c: 3 }, e: { r: 9, c: 4 } }];
    const swapped = [{ s: { r: 4, c: 1 }, e: { r: 1, c: 0 } }, { s: { r: 8, c: 3 }, e: { r: 9, c: 4 } }];
    const look = (ms) => { const idx = X.mergeIndex(ms), got = []; for (let r = 0; r < 12; r++) { idx.row(r); for (let c = 0; c < 6; c++) got.push(idx.inside(c) ? 1 : 0); } return got.join(''); };
    eq(look(swapped), look(plainRange), 'a range with swapped corners = the same range put right');
    // n rows, n ranges: overlapping (A{i}:B{n}, the review's shape) and side by side (one per row); time in step with n
    const shape = (overlap) => (n) => { const ms = Array.from({ length: n }, (_, i) => ({ s: { r: i, c: 0 }, e: { r: overlap ? n - 1 : i, c: 1 } })); return () => { const idx = X.mergeIndex(ms); let k = 0; for (let r = 0; r < n; r++) { idx.row(r); if (idx.inside(0)) k++; if (idx.inside(1)) k++; } return k; }; };
    await linear(ok, { name: 'mergeIndex: overlapping ranges', make: shape(true), ratio: 4.2 }); // (stricter than 5: a square cost measured 4.96 at 5)
    await linear(ok, { name: 'mergeIndex: ranges one per row', make: shape(false), ratio: 4.2 });
    lines.push(`merged ranges: the index = a plain scan on ${cells} cells of random overlapping ranges; time linear in rows × ranges for overlapping and side-by-side ranges`);
  }

  { // the output limit: over it, writing stops with the limit before more is kept
    const f = 'w10-size.xlsx', sh = scans[f].sheets[0];
    let err = null;
    try { await X.writeSheet(await fileOf(f), sh.index, { scan: sh, limit: 100000 }); } catch (e) { err = e; }
    ok(err instanceof X.WriteError && err.code === 'too-big' && err.info.limit === 100000 && err.info.got > 100000, 'over the output limit: ' + (err && err.message));
    lines.push('a CSV over the output limit stops with the limit (WriteError too-big)');
  }

  { // fields: the shortest decimal without an exponent; dates at the ends of each system; quoting
    eq([1e21, 1.5e-7, -0, 0.1 + 0.2, 123456789012345680000, 5e-324].map(X.decimal), ['1000000000000000000000', '0.00000015', '0', '0.30000000000000004', '123456789012345680000', '0.' + '0'.repeat(323) + '5'], 'decimal');
    eq(X.dateField(61, 'yyyy-mm-dd', false).text, '1900-03-01', 'day 61');
    eq(X.dateField(60, 'yyyy-mm-dd', false), { text: '60', notDate: true }, 'day 60, the 1900 system’s February 29');
    eq(X.dateField(0, 'yyyy-mm-dd', true).text, '1904-01-01', 'day 0 of 1904');
    eq(X.dateField(2958465.99999, 'yyyy-mm-dd hh:mm:ss', false).text, '9999-12-31 23:59:59', 'the last second');
    eq(X.csvLine(['a', 'b,c', 'd"e', 'f\ng', ''], ','), 'a,"b,c","d""e","f\ng",\r\n', 'quotes');
    eq(X.csvLine(['a;b', 'a,b', 'a\tb'], ';'), '"a;b";a,b;a\tb\r\n', 'semicolon');
    eq(X.csvLine(['a;b', 'a,b', 'a\tb'], '\t'), 'a;b\ta,b\t"a\tb"\r\n', 'tab');
  }

  { // time in step with the input (no square cost) for the line writer and the field rules on long inputs
    await linear(ok, { name: 'csvLine: a field of quotes', make: (k) => { const f = ['"'.repeat(k), ',\n'.repeat(k / 2)]; return () => X.csvLine(f, ','); } });
    await linear(ok, { name: 'csvLine: many fields', make: (k) => { const f = Array.from({ length: k / 10 }, (_, i) => `v${i},"`); return () => X.csvLine(f, ','); } });
    lines.push('the CSV line writer in time linear in its input (tests/timing.mjs)');
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(lines.join('\n'));
console.log(`${n} checks passed`);
