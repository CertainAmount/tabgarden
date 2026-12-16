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
        // the refusal before writing (from lines and fields) never takes a CSV that fits in exactly its own bytes
        const tight = await X.writeSheet(file, sh.index, { hidden: c.hidden, delim: X.DELIMS[c.delim], bom: c.bom, scan: sh, limit: r.bytes });
        eq(tight.bytes, r.bytes, `${f} ${sh.name} ${JSON.stringify(c)}: written with exactly its own ${r.bytes} bytes left`);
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

  { // merged ranges filled (2026-12-15, "Merged cells"): each way of filling, hidden rows and columns kept and left out,
    // judged by check.py --fill against the fields make_samples.py works out from the rule (not from this code); the
    // counts the page says; the size said before saving; the same bytes as Unmerge Cells and Fill's CSV (it rewrites the
    // workbook's XML with its own code, src/unmerge-cells.js, and this writer reads that copy with no ranges left)
    const U = await import(pathToFileURL(path.join(ROOT, 'src/unmerge-cells.js')).href);
    const fillRecord = [];
    let judged = 0, sameAsUnmerge = 0, sheetsFilled = 0;
    for (const f of ['w11-fill.xlsx', 'w12-fill-one-way.xlsx', 'w05-merges.xlsx']) {
      const file = await fileOf(f), sc = scans[f];
      for (const sh of sc.sheets.filter((x) => x.kind === 'worksheet' && x.merges.length)) {
        sheetsFilled++;
        const want = EXP[f].sheets.find((x) => x.name === sh.name);
        for (const fill of ['all', 'down', 'right']) {
          eq(sh.counts.fill[fill].cells, X.fillBoxes(sh.merges, fill, sh.counts.rows, sh.counts.cols).cells, `${f} ${sh.name} ${fill}: cells to fill`);
          // the workbook unmerged and filled by the other tool, read back by this writer without filling
          const um = await U.unmergeBook(file, { mode: fill, sheets: [sh.index] });
          ok(!um.error, `${f} ${fill}: unmerge ${JSON.stringify(um.error)}`);
          const umFile = new File(um.parts, f), umScan = await X.scanBook(umFile);
          const umSheet = umScan.sheets.find((x) => x.name === sh.name);
          for (const hidden of ['keep', 'leave']) {
            const r = await X.writeSheet(file, sh.index, { scan: sh, fill, hidden });
            const bytes = Buffer.from(await r.blob.arrayBuffer());
            const p = path.join(OUT, `fill-${csvs++}.csv`);
            fs.writeFileSync(p, bytes);
            const j = judge([f, sh.name, p, '--hidden', hidden, '--fill', fill]);
            ok(j.same, `${f} ${sh.name} fill ${fill} ${hidden}: ${JSON.stringify(j).slice(0, 1500)}`);
            judged += j.fields;
            const e = want.fill[fill];
            eq([r.rows, r.cols], [e[hidden].length, e[hidden].length ? e[hidden][0].length : 0], `${f} ${sh.name} ${fill} ${hidden}: lines and fields`);
            eq(X.sizeOf(sh, hidden, fill).rows, r.rows, `${f} ${sh.name} ${fill} ${hidden}: the size before saving = the CSV`);
            eq({ filled: r.filled, kept: r.kept, filledFormulaText: r.filledFormulaText }, e.counts[hidden], `${f} ${sh.name} ${fill} ${hidden}: counts`);
            eq(r.mergedLeft, 0, 'nothing left out when filling');
            const other = Buffer.from(await (await X.writeSheet(umFile, umSheet.index, { scan: umSheet, hidden })).blob.arrayBuffer());
            ok(other.equals(bytes), `${f} ${sh.name} ${fill} ${hidden}: the same CSV as Unmerge Cells and Fill's (${other.length} and ${bytes.length} bytes)`);
            sameAsUnmerge++;
            fillRecord.push([f, sh.name, fill, hidden, j.rows, j.cols, j.fields, j.same ? 'yes' : 'no', r.filled, r.kept, other.equals(bytes) ? 'yes' : 'no']);
          }
        }
      }
    }
    // two sheets with the same ranges and other values: each sheet's own values
    const n2 = scans['w11-fill.xlsx'].sheets;
    const north = Buffer.from(await (await X.writeSheet(await fileOf('w11-fill.xlsx'), n2[0].index, { scan: n2[0], fill: 'all' })).blob.arrayBuffer()).toString('utf8');
    const south = Buffer.from(await (await X.writeSheet(await fileOf('w11-fill.xlsx'), n2[1].index, { scan: n2[1], fill: 'all' })).blob.arrayBuffer()).toString('utf8');
    ok(!north.includes('s east') && !south.includes('n east') && /n east,20,/.test(north) && /s east,20,/.test(south), 'two sheets with the same ranges keep their own values');
    if (process.env.XC_FILL_RECORD) fs.writeFileSync(process.env.XC_FILL_RECORD, ['workbook,sheet,fill,hidden,lines,fields_per_line,fields_checked,same,filled,kept,same_as_unmerge_cells_and_fill', ...fillRecord.map((x) => x.join(','))].join('\n') + '\n');
    lines.push(`merged ranges filled: ${sheetsFilled} sheets × 3 ways × hidden kept and left out, ${judged} fields as check.py works them out from the rule, the counts and sizes said, and the same bytes as Unmerge Cells and Fill's CSV in ${sameAsUnmerge} of ${sameAsUnmerge}`);

    // the limit of cells filled in one sheet: refused before a line is written, with the limit and the number
    const FD = path.join(DEV, 'fill');
    const want = { 'f-over.xlsx': 4000003, 'f-whole-sheet.xlsx': 17179869183, 'f-same-ranges.xlsx': 4002999 };
    for (const [f, got] of Object.entries(want)) {
      const file = new File([await fs.openAsBlob(path.join(FD, f))], f), sc = await X.scanBook(file), sh = sc.sheets[0];
      eq(sh.counts.fill.all.cells, got, `${f}: cells to fill counted while reading`);
      let err = null, said = 0;
      try { await X.writeSheet(file, sh.index, { scan: sh, fill: 'all' }, { onProgress: () => { said++; } }); } catch (e) { err = e; }
      ok(err instanceof X.WriteError && err.code === 'fill-over' && err.info.limit === X.FILL_CELLS && err.info.got === got && said === 0, `${f}: over the limit of cells filled: ${err && err.message} (${said} progress reports)`);
      // the same workbook without filling is written as before (one line)
      const plain = await X.writeSheet(file, sh.index, { scan: sh });
      eq([plain.rows, plain.cols], [1, 1], `${f}: without filling, one line`);
    }
    { // at the limit: 3,999,999 cells filled from one value, over 1,000,000 rows the file does not have; counted as written
      const f = 'f-limit.xlsx', file = new File([await fs.openAsBlob(path.join(FD, f))], f), sh = (await X.scanBook(file)).sheets[0];
      const reports = [];
      const r = await X.writeSheet(file, sh.index, { scan: sh, fill: 'all' }, { onProgress: (p) => reports.push(p) });
      const t = Buffer.from(await r.blob.arrayBuffer()).toString('utf8').replace(/^﻿/, '');
      eq([r.rows, r.cols, r.filled], [1000000, 4, 3999999], `${f}: lines, fields, cells filled`);
      ok(t === 'top value,top value,top value,top value\r\n'.repeat(1000000), `${f}: every line the top-left value four times`);
      const rows = reports.map((p) => p.row);
      ok(reports.length >= 1000 && reports.every((p) => p.last === 1000000) && rows.every((x, i) => !i || x >= rows[i - 1]) && rows.at(-1) === 1000000, `${f}: the count goes up to 1,000,000 in ${reports.length} reports (the file has one row)`);
      lines.push(`the limit of ${X.FILL_CELLS} cells filled in one sheet: 3,999,999 written from one value (1,000,000 lines, counted in ${reports.length} reports); 4,000,003, the whole sheet and 1,001 copies of one range refused before a line, with the limit`);
      // a CSV that filling makes too large for the bytes left: refused before a line, from its lines and fields
      // (1,000,000 lines of 4 fields need at least 3 delimiters and a line end each, and the byte order mark: 5,000,003)
      // (2026-12-16 review: A1:XFD1 over 100,000 rows wrote for about 49 s of processor time before the same refusal)
      const early = [];
      let err = null;
      try { await X.writeSheet(file, sh.index, { scan: sh, fill: 'all', limit: 5000002 }, { onProgress: (p) => early.push(p) }); } catch (e) { err = e; }
      eq([err && err.code, err && err.info && err.info.got, early.length], ['too-big', 5000003, 0], `${f}: over the bytes left, refused before a line is written`);
      const fits = await X.writeSheet(file, sh.index, { scan: sh, fill: 'down', limit: 11000003 });
      eq([fits.rows, fits.bytes], [1000000, 11000003], `${f}: filled down, 1,000,000 lines of "top value" fit in exactly the 11,000,003 bytes left`);
    }
    { // the index against a plain scan of every range, on random ranges that overlap (some with an empty top-left cell)
      // (the high bits of the generator: its low bits repeat every few calls, and with them no top-left cell got a value)
      let seed = 23; const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) % n; };
      let cells = 0, diff = 0, given = 0;
      for (let t = 0; t < 60; t++) {
        const fill = ['all', 'down', 'right'][t % 3];
        const ms = Array.from({ length: 1 + rnd(25) }, () => { const r = rnd(25), c = rnd(10); return { s: { r: r + rnd(5), c: c + rnd(4) }, e: { r, c } }; }); // (corners given swapped)
        const rows = [];
        for (let r = 0; r < 35; r++) { const row = []; for (let c = 0; c < 16; c++) if (rnd(4) === 0) row[c] = { t: 's', v: `v${r}.${c}` }; rows.push(row); }
        for (const row of rows) for (let c = 0; c < 16; c++) if (!row[c]) row[c] = null;
        const { boxes } = X.fillBoxes(ms, fill, 1e9, 1e9);
        const idx = X.fillIndex(boxes, 16);
        // plain: the ranges in order of top row then left column; the first whose way of filling reaches the cell (not
        // its own top-left) gives it the value of its top-left cell, or nothing when that is empty
        const order = ms.map((m) => ({ r1: Math.min(m.s.r, m.e.r), c1: Math.min(m.s.c, m.e.c), r2: Math.max(m.s.r, m.e.r), c2: Math.max(m.s.c, m.e.c) })).sort((a, b) => a.r1 - b.r1 || a.c1 - b.c1);
        const reach = (m, r, c) => (r !== m.r1 || c !== m.c1) && (fill === 'all' ? r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2 : fill === 'down' ? c === m.c1 && r > m.r1 && r <= m.r2 : r === m.r1 && c > m.c1 && c <= m.c2);
        for (let r = 0; r < 35; r++) {
          idx.row(r, rows[r]);
          for (let c = 0; c < 16; c++) {
            const m = order.find((x) => reach(x, r, c));
            const plain = m && rows[m.r1] && rows[m.r1][m.c1] ? rows[m.r1][m.c1] : null;
            cells++; if (plain) given++; if (plain !== idx.at(c)) diff++;
          }
        }
      }
      eq(diff, 0, `filling: the index and a plain scan differ on ${diff} of ${cells} cells`);
      ok(given > 300, `filling: the random ranges fill enough cells to compare (${given} of ${cells})`); // (535 when written)
      // time: n ranges one after another (A{i}:B{i+1}), filled down (ranges stacked over each other cost the cells they
      // fill, which FILL_CELLS bounds)
      const shape = () => (n) => { const ms = Array.from({ length: n }, (_, i) => ({ s: { r: i, c: 0 }, e: { r: i + 1, c: 1 } })); const cellsOf = () => [{ t: 's', v: 'x' }, null]; return () => { const { boxes } = X.fillBoxes(ms, 'down', 1e9, 1e9); const idx = X.fillIndex(boxes, 2); let k = 0; for (let r = 0; r < n; r++) { idx.row(r, cellsOf(r)); if (idx.at(0)) k++; } return k; }; };
      await linear(ok, { name: 'fillIndex: ranges one per row', make: shape(), ratio: 4.2 });
      lines.push(`filling: the index = a plain scan on ${cells} cells of random overlapping ranges (${given} of them filled); time linear in ranges one per row`);
    }
  }

  { // the output limit: over it, writing stops with the limit before more is kept
    const f = 'w10-size.xlsx', sh = scans[f].sheets[0];
    let err = null;
    try { await X.writeSheet(await fileOf(f), sh.index, { scan: sh, limit: 100000 }); } catch (e) { err = e; }
    ok(err instanceof X.WriteError && err.code === 'too-big' && err.info.limit === 100000 && err.info.got > 100000, 'over the output limit: ' + (err && err.message));
    lines.push('a CSV over the output limit stops with the limit (WriteError too-big)');
    // without filling too, a CSV known from its lines and fields to need more than the bytes left is refused before a
    // line is written: 20,000 lines of 4 fields need at least 3 delimiters and a line end each, and the byte order mark
    // (100,003). One byte more and the writing starts (and stops at the limit as it goes); the CSV's own size fits.
    // (research/xlsx-to-csv/early-refusal.csv: a sheet whose last column is XFD over 40,960 rows, about 30 s before)
    const file = await fileOf(f), early = [];
    err = null;
    try { await X.writeSheet(file, sh.index, { scan: sh, limit: 100002 }, { onProgress: (p) => early.push(p) }); } catch (e) { err = e; }
    eq([err && err.code, err && err.info && err.info.got, early.length], ['too-big', 100003, 0], `${f}: over the bytes left from its lines and fields, refused before a line is written`);
    const later = [];
    err = null;
    try { await X.writeSheet(file, sh.index, { scan: sh, limit: 100003 }, { onProgress: (p) => later.push(p) }); } catch (e) { err = e; }
    ok(err && err.code === 'too-big' && err.info.got > 100003 && later.length > 0, `${f}: at least its lines and fields left, the writing starts: ${err && err.message} (${later.length} progress reports)`);
    const whole = await X.writeSheet(file, sh.index, { scan: sh });
    const fits = await X.writeSheet(file, sh.index, { scan: sh, limit: whole.bytes });
    eq([fits.bytes, fits.rows], [whole.bytes, 20000], `${f}: written in exactly its own ${whole.bytes} bytes`);
    lines.push('without filling, a CSV whose lines and fields need more than the bytes left is refused before a line is written; its own size fits');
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

  { // (2026-12-09) the last row of a stated range and a tag's attributes read by index, not by a pattern searched forward:
    // the same results as the patterns they replace (written out here) on chosen and made-up texts, and time in step with
    // a long run of digits or a long name with no = (the patterns took the square of it: 1.2 s and 0.3 s at 20,000)
    const XM = await import(pathToFileURL(path.join(ROOT, 'src/sheet-read/xml.js')).href);
    const oldLastRow = (dims) => { const m = /([0-9]+)\s*$/.exec(String(dims || '')); return m ? Number(m[1]) : 0; };
    const OLD_ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    const oldAttrs = (body, limits) => {
      const a = {};
      if (!body) return a;
      OLD_ATTR.lastIndex = 0;
      let m, k = 0, last = 0;
      while ((m = OLD_ATTR.exec(body))) {
        if (body.slice(last, m.index).trim()) throw Object.assign(new Error('XML: bad attribute'), { code: 'damaged' });
        last = OLD_ATTR.lastIndex;
        if (++k > limits.attrs) throw Object.assign(new Error('XML: too many attributes'), { code: 'too-big' });
        let v = m[2] !== undefined ? m[2] : m[3];
        if (v.indexOf('<') >= 0) throw Object.assign(new Error('XML: < in an attribute'), { code: 'damaged' });
        v = XM.decodeEntities(v.replace(/[\t\n\r]/g, ' '));
        a[m[1]] = v;
      }
      const rest = body.slice(last).trim();
      if (rest && rest !== '/') throw Object.assign(new Error('XML: bad attribute'), { code: 'damaged' });
      return a;
    };
    const outcome = (f) => { try { return { v: f() }; } catch (e) { return { error: `${e.code}: ${e.why ?? e.message}` }; } };
    let seed = 11; const rnd = (k) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };
    const made = (pieces, count) => Array.from({ length: count }, () => { let t = ''; for (let k = rnd(12); k >= 0; k--) t += pieces[rnd(pieces.length)]; return t; });
    const dims = [null, undefined, '', 'A1', 'A1:H120', 'A1:H120 ', ' 120\t\n', '120\u00a0', '120\u3000\ufeff', '12 34', 'A1:H\u0661\u0662', '00120', '9'.repeat(400), 'x', ' ',
      ...made(['1', '0', '9', ' ', '\t', '\n', '\u00a0', '\u2028', '\u3000', '\ufeff', 'A', ':', 'x', '\u0661'], 20000)];
    let same = 0;
    for (const d of dims) { if (Object.is(X.lastRowOf(d), oldLastRow(d))) same++; else eq(X.lastRowOf(d), oldLastRow(d), 'lastRowOf ' + JSON.stringify(d)); }
    eq(same, dims.length, `lastRowOf the same as ([0-9]+)\\s*$ on ${dims.length} texts`);
    const bodies = ['', ' ', '/', ' /', 'a="1"', ' a="1" b=\'2\' /', 'a = "1"', 'a="1"b="2"', 'a="1"\u00a0b="2"', 'a="1"\u3000/', 'a', 'a=', 'a="1', '=a', '/ a="1"', 'a="<"', 'a="&amp;&lt;"', 'a="&x"', 'a="&#65;"', 'a="t\tn\nr\r"', 'x:y="1" x:y="2"', 'a="1" x',
      ...made(['a', 'b:c', '=', '"', "'", ' ', '\t', '\n', '\u00a0', '\u3000', '\ufeff', '/', '>', '<', '&amp;', '&x', 'v', '"1"', "'2'", 'a="1"'], 20000)];
    same = 0;
    for (const b of bodies) for (const lim of [XM.XML_LIMITS, { ...XM.XML_LIMITS, attrs: 1 }]) {
      const a = outcome(() => XM.parseAttrs(b, lim)), o = outcome(() => oldAttrs(b, lim));
      if (JSON.stringify(a) === JSON.stringify(o)) same++; else eq(a, o, 'parseAttrs ' + JSON.stringify(b));
    }
    eq(same, bodies.length * 2, `parseAttrs the same as the pattern searched forward on ${bodies.length} attribute texts, with two limits`);
    // references decoded with the pieces joined every 8,192 (replace with a function kept them all: 530 MiB for
    // 3,000,000 references): the same text or the same refusal as replace with the same pattern
    const OLD_ENTITY = /&(#[xX][0-9A-Fa-f]{1,8}|#[0-9]{1,10}|[A-Za-z][A-Za-z0-9]*);?/g, NAMED = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
    const oldDecode = (t) => (t.indexOf('&') < 0 ? t : t.replace(OLD_ENTITY, (m0, e) => {
      if (m0[m0.length - 1] !== ';') throw Object.assign(new Error('XML: & without ;'), { code: 'damaged' });
      if (e[0] === '#') { const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return !(c > 0 && c <= 0x10ffff) || (c >= 0xd800 && c <= 0xdfff) ? String.fromCharCode(0xfffd) : String.fromCodePoint(c); }
      if (NAMED[e] === undefined) throw Object.assign(new Error(`XML: unknown entity &${e};`), { code: 'damaged' });
      return NAMED[e];
    }));
    const refs = [...made(['&', 'amp', ';', '&lt;', '&gt;', '&quot;', '&apos;', '&#65;', '&#x41;', '&#X1F600;', '&#0;', '&#xD800;', '&#x110000;', '&#123456789012;', '&#x123456789;', '&foo;', '&a1', 'a', ' ', '#', '&#', '&#x;'], 20000), ...[4095, 4096, 4097, 8192, 20000].map((k) => 'x&amp;'.repeat(k) + 'y')];
    same = 0;
    for (const t of refs) { const a = outcome(() => XM.decodeEntities(t)), o = outcome(() => oldDecode(t)); if (JSON.stringify(a) === JSON.stringify(o)) same++; else eq(a, o, 'decodeEntities ' + JSON.stringify(t)); }
    eq(same, refs.length, `decodeEntities the same as replace with the pattern on ${refs.length} texts`);
    // the other XML readers' references (src/docx/xml.js: Word comments and tracked changes; src/epub-xml.js: EPUB;
    // src/hwp-read.js: HWPX) joined the same way (tests/hostile.mjs seed-unclosed: 290 to 440 MiB before): the same
    // text as their replace, written out here
    const DX = await import(pathToFileURL(path.join(ROOT, 'src/docx/xml.js')).href), EP = await import(pathToFileURL(path.join(ROOT, 'src/epub-xml.js')).href), HW = await import(pathToFileURL(path.join(ROOT, 'src/hwp-read.js')).href);
    const BAD = String.fromCharCode(0xfffd), xmlChar = (c) => c === 9 || c === 10 || c === 13 || (c >= 32 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || (c >= 0x10000 && c <= 0x10ffff);
    const olds = {
      'src/docx/xml.js': (t) => (t.indexOf('&') < 0 ? t : t.replace(/&(#x[0-9a-fA-F]{1,8}|#[0-9]{1,10}|[A-Za-z][A-Za-z0-9]{0,15});/g, (m0, e) => (e[0] === '#' ? (() => { const c = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isInteger(c) && xmlChar(c) ? String.fromCodePoint(c) : BAD; })() : NAMED[e] ?? m0))),
      'src/epub-xml.js': (t) => (t.indexOf('&') < 0 ? t : t.replace(/&(#x[0-9a-fA-F]{1,8}|#[0-9]{1,10}|[A-Za-z_][\w.-]{0,31});/g, (m0, e) => { if (e[0] === '#') { const c = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return xmlChar(c) ? String.fromCodePoint(c) : BAD; } return NAMED[e] ?? m0; })),
      'src/hwp-read.js': (t) => (t.indexOf('&') < 0 ? t : t.replace(/&(#x[0-9a-f]{1,8}|#\d{1,10}|[a-z]+);/gi, (m0, e) => (e[0] === '#' ? (() => { const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1); return Number.isInteger(c) && c >= 0 && c <= 0x10ffff ? String.fromCodePoint(c) : BAD; })() : NAMED[e] ?? m0))),
    };
    const news = { 'src/docx/xml.js': DX.unescape, 'src/epub-xml.js': EP.unescape, 'src/hwp-read.js': HW.unescape };
    const refs2 = [...refs, ...made(['&#X41;', '&#9;', '&a.b;', '&_x;', '&AMP;', '&#x1F600;', '\u00e9'], 2000)];
    for (const [f, old] of Object.entries(olds)) {
      same = 0;
      for (const t of refs2) { const a = outcome(() => news[f](t)), o = outcome(() => old(t)); if (JSON.stringify(a) === JSON.stringify(o)) same++; else eq(a, o, `${f} unescape ${JSON.stringify(t)}`); }
      eq(same, refs2.length, `${f} unescape the same as its replace on ${refs2.length} texts`);
    }
    // (repeated in one timed call, so that the smaller size takes more than the 20 ms tests/timing.mjs compares)
    await linear(ok, { name: 'lastRowOf: digits, a letter, spaces', sizes: [1000000, 3000000], make: (k) => { const d = '1'.repeat(k) + 'x' + ' '.repeat(k); return () => { for (let i = 0; i < 100; i++) X.lastRowOf(d); }; } });
    await linear(ok, { name: 'parseAttrs: a name with no =', sizes: [1000000, 3000000], make: (k) => { const b = ' ' + 'a'.repeat(k); return () => { for (let i = 0; i < 40; i++) { try { XM.parseAttrs(b, XM.XML_LIMITS); } catch { /* bad attribute */ } } }; } });
    lines.push(`the last row of a range and a tag's attributes the same as the patterns they replace (${dims.length} ranges, ${bodies.length} attribute texts), references decoded the same (${refs.length} texts), in time linear in a long run (tests/timing.mjs)`);
  }
  { // a sheet name is a value, not a path: its slashes stay as _ (the workbook's file name still loses a folder before it);
    // two sheets that differ only there are told apart
    const { names } = X.csvNames([['dir/Book.xlsx', 'A/B'], ['Book.xlsx', 'A\\B'], ['Book.xlsx', 'a/b/c'], ['Book.xlsx', 'Q1/'], ['Book.xlsx', 'A_B']]);
    eq(names, ['Book-A_B.csv', 'Book-A_B (2).csv', 'Book-a_b_c.csv', 'Book-Q1_.csv', 'Book-A_B (3).csv'], 'sheet names with slashes');
    lines.push('sheet names with / and \\ kept as _ in the CSV names, the same names told apart');
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(lines.join('\n'));
console.log(`${n} checks passed`);
