// JSON to Excel: Node checks of the reader (src/json-read.js) and the sheets (src/json-table.js) on the made-up files of
// research/json-to-excel/make_samples.py, judged by research/json-to-excel/check.py (a second implementation of the
// rules in Python that shares no code with the page) and by what the generator wrote down by hand for some files.
//   node tests/json-to-excel.mjs     (exit 0: all passed; one line per group)
// PUBLIC_JSON=0 leaves out group G (the .json files of packages installed on this machine).
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as fflate from 'fflate';
import * as sheetRead from '../src/sheet-read/index.js';
import { Lexer, JsonError, LIMITS as READ, numberCell, readText } from '../src/json-read.js';
import { scan, plan, write, readBack, firstChoice, sheetNames, LIMITS, TableJobs, csvOf, EXCEL, openAnswer } from '../src/json-table.js';
import { linear } from './timing.mjs';
import { pageCode, workerJob } from './hostile-seeds/limits.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/json-to-excel');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-json-node-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const DEV = path.join(tmp, 'dev');
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const batch = (jobs) => {
  const f = path.join(tmp, `jobs-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(f, JSON.stringify(jobs));
  return JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--batch', f], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 900000 }));
};
const said = [];
const fileOf = (p, name = path.basename(p)) => new File([fs.readFileSync(p)], name);
const stemOf = (name) => name.replace(/\.(json|jsonl|ndjson|txt)$/i, '') || 'data';
const MODES = ['sheets', 'one', 'cell'];
const files = fs.readdirSync(DEV).filter((f) => /^(d\d|data\.json)/.test(f)).sort();
const broken = fs.readdirSync(DEV).filter((f) => /^n\d/.test(f)).sort();

// the page's whole way for one file and settings: scan, plan, the .xlsx (read back) and the CSV (one file, or a ZIP)
async function convert(file, settings = {}, { piece } = {}) {
  const stem = stemOf(file.name);
  const sc = await scan(file, { piece });
  const s = { mode: 'sheets', chosen: firstChoice(sc), keys: {}, ...settings };
  const v = await plan(file, sc, s, { stem, piece });
  return { sc, s, v, stem };
}
async function saveBoth(c, dir) {
  const { sc, s, v, stem } = c, file = c.file;
  const r = await write(file, sc, s, v, { fflate, format: 'xlsx', about: [['What', 'Value'], ['File', file.name]], stem });
  const xlsx = path.join(dir, `${stem}.xlsx`);
  fs.writeFileSync(xlsx, new Uint8Array(await r.blob.arrayBuffer()));
  const back = await readBack(r.blob, sheetRead, r.names.length);
  const same = !back.error && r.sheets.every((x, i) => back.sheets[i].hash === x.hash && back.sheets[i].cells === x.cells && back.sheets[i].last === x.last) && back.names.slice(0, r.names.length).every((n, i) => n === r.names[i]);
  const jobs = new TableJobs({ fflate, sheetRead });
  const csv = await write(file, sc, s, v, { format: 'csv', stem });
  let csvPath;
  if (csv.blobs.length === 1) { csvPath = path.join(dir, `${stem}.csv`); fs.writeFileSync(csvPath, new Uint8Array(await csv.blobs[0].arrayBuffer())); }
  else {
    // the ZIP as the worker makes it (one CSV per sheet and about.csv)
    jobs.file = file; jobs.sc = sc; jobs.settings = s; jobs.view = v;
    const z = await jobs.save({ out: 'csv', about: [['What', 'Value']] }, () => {});
    csvPath = path.join(dir, `${stem}.zip`); fs.writeFileSync(csvPath, new Uint8Array(await z.blob.arrayBuffer()));
  }
  return { xlsx, csvPath, same, written: r.written, csvWritten: csv.written, account: r.account };
}
// the settings for check.py: sheets by their path from the first sheet, keys by the sheet's path ('' the first)
const pyChosen = (sc, ids) => sc.tables.filter((x) => ids.includes(x.id)).map((x) => x.full);
const pyKeys = (sc, keys) => Object.fromEntries(Object.entries(keys).map(([id, w]) => [Number(id) === sc.root.id ? '' : sc.tables.find((x) => x.id === Number(id)).full, w]));
// the counts of the page that check.py counts too, from the scan, the plan and the written .xlsx and CSV
const pageCounts = (sc, v, w, wc) => ({ ...sc.counts, ...v.counts, long: w.long, controls: w.controls, formulas: wc ? wc.formulas : 0 });
function sameCounts(where, page, py, keys) {
  for (const k of keys || Object.keys(py)) assert.equal(page[k], py[k], `${where}: ${k} page ${page[k]}, check.py ${py[k]}`);
}

{ // A. check.py against what the generator wrote down by hand (sheets, columns, rows, counts, bad lines, broken places)
  const jobs = [];
  for (const [f, e] of Object.entries(EXP)) { jobs.push({ src: path.join(DEV, f), written: '-', mode: 'sheets', name: f }); if (e.one) jobs.push({ src: path.join(DEV, f), written: '-', mode: 'one', name: f }); }
  const got = batch(jobs);
  let n = 0;
  for (const [i, j] of jobs.entries()) {
    const f = path.basename(j.src), e = j.mode === 'one' ? EXP[f].one : EXP[f], r = got[i];
    if (e.broken) {
      if (e.broken === 'deep') assert.ok(r.error && r.error.deep, `${f}: check.py refuses it as too deep`);
      else assert.deepEqual([r.error.line, r.error.col], e.broken, `${f}: check.py stops at the place written down`);
      n++; continue;
    }
    assert.ok(!r.error, `${f}: check.py reads it`);
    if (e.sheets) { assert.deepEqual(r.sheets.map((s) => [s.name, s.names, s.rows]), e.sheets, `${f} ${j.mode}: check.py sheets`); n++; }
    if (e.counts) { for (const [k, x] of Object.entries(e.counts)) assert.equal(r.counts[k], x, `${f}: check.py ${k}`); n++; }
    if (e.bad) { assert.deepEqual(r.bad.map((b) => [b.line, b.col]), e.bad, `${f}: check.py bad lines`); n++; }
  }
  said.push(`A. check.py against the rules written down by hand: ${n} checks on ${Object.keys(EXP).length} files`);
}

const runs = []; // { f, mode, c, saved }
{ // B. the page against what the generator wrote down by hand (sheets, columns, rows, the first cells, counts, places)
  let n = 0;
  for (const [f, e] of Object.entries(EXP)) {
    const file = fileOf(path.join(DEV, f));
    if (e.broken) {
      let err = null;
      try { await convert(file); } catch (x) { err = x; }
      assert.ok(err instanceof JsonError, `${f}: refused with the reader's error (${err && err.stack})`);
      if (e.broken === 'deep') assert.equal(err.code, 'deep', `${f}: deep`);
      else assert.deepEqual([err.info.line, err.info.col], e.broken, `${f}: the place it stops (${err.code})`);
      n++; continue;
    }
    for (const mode of e.one ? ['sheets', 'one'] : ['sheets']) {
      const c = await convert(file, { mode }), w = mode === 'one' ? e.one : e;
      if (w.sheets) { assert.deepEqual(c.v.sheets.map((s) => [s.name, s.names, s.rows]), w.sheets, `${f} ${mode}: sheets`); n++; }
      if (mode === 'sheets' && e.cells) for (const [sheet, rows] of Object.entries(e.cells)) {
        const s = c.v.sheets.find((x) => x.name === sheet);
        for (const [no, want] of Object.entries(rows)) {
          const p = s.preview.find((x) => x.no === Number(no)), got = want.map((_, k) => { const x = p.cells.find((y) => y[0] === k); return x ? x[2] : null; });
          assert.deepEqual(got, want, `${f}: ${sheet} row ${no}`); n++;
        }
      }
      if (mode === 'sheets' && e.counts) { for (const [k, x] of Object.entries(e.counts)) assert.equal({ ...c.sc.counts, ...c.v.counts }[k], x, `${f}: ${k}`); n++; }
      if (mode === 'sheets' && e.bad) { assert.deepEqual(c.sc.bad.map((b) => [b.line, b.col]), e.bad, `${f}: bad lines`); n++; }
    }
  }
  said.push(`B. the page against the rules written down by hand: ${n} checks`);
}

{ // C. every made-up file, each way to lay out lists, as .xlsx and as CSV: every cell against check.py, the counts the same
  const jobs = [], meta = [];
  for (const f of files) for (const mode of MODES) {
    const file = fileOf(path.join(DEV, f));
    const c = await convert(file, { mode });
    c.file = file;
    const dir = fs.mkdtempSync(path.join(tmp, 'c-'));
    const saved = await saveBoth(c, dir);
    assert.ok(saved.same, `${f} ${mode}: the .xlsx read back is the same as written`);
    assert.ok(saved.account.same && c.v.account.same, `${f} ${mode}: the values' account closes`);
    const base = { src: path.join(DEV, f), mode, name: f };
    jobs.push({ ...base, written: saved.xlsx }, { ...base, written: saved.csvPath });
    meta.push({ f, mode, c, saved });
  }
  const got = batch(jobs);
  let cells = 0;
  meta.forEach((m, i) => {
    const x = got[2 * i], y = got[2 * i + 1], where = `${m.f} ${m.mode}`;
    assert.ok(!x.error, `${where}: check.py reads it`);
    assert.ok(x.ok, `${where} .xlsx: ${x.problems.slice(0, 5).join(' | ')}`);
    assert.ok(y.ok, `${where} CSV: ${y.problems.slice(0, 5).join(' | ')}`);
    assert.deepEqual(m.c.v.sheets.map((s) => [s.name, s.names, s.rows]), x.sheets.map((s) => [s.name, s.names, s.rows]), `${where}: sheets, columns and rows`);
    assert.deepEqual(m.c.sc.bad.map((b) => [b.line, b.col, b.index]), x.bad.map((b) => [b.line, b.col, b.index]), `${where}: bad lines`);
    const page = pageCounts(m.c.sc, m.c.v, m.saved.written, m.saved.csvWritten);
    sameCounts(where, page, { ...x.counts, formulas: y.counts.formulas });
    cells += m.saved.written.cells;
    runs.push(m);
  });
  said.push(`C. ${files.length} files x 3 ways x (.xlsx, CSV): ${jobs.length} files written, ${cells.toLocaleString('en-US')} cells, each the same as check.py's; the counts the same`);
}

{ // D. pieces: the same file read in pieces of 1 byte to the whole gives the same scan, plan and refusal
  const look = async (file, piece) => {
    try { const c = await convert(file, {}, { piece }); return JSON.stringify([c.sc.counts, c.sc.bad, c.sc.jsonl, c.v.sheets.map((s) => [s.name, s.names, s.rows, s.preview]), c.v.counts]); }
    catch (e) { if (!(e instanceof JsonError)) throw e; return JSON.stringify([e.code, e.info]); }
  };
  let n = 0;
  for (const f of [...files, ...broken]) {
    const p = path.join(DEV, f), size = fs.statSync(p).size, file = fileOf(p);
    const whole = await look(file, Math.max(1, size));
    for (const piece of [1, 2, 3, 5, 64, 4099]) {
      if (piece === 1 && size > 20000) continue;
      if (piece < 5 && size > 200000) continue;
      assert.equal(await look(file, piece), whole, `${f}: read in pieces of ${piece} bytes`); n++;
    }
  }
  said.push(`D. pieces of 1, 2, 3, 5, 64 and 4,099 bytes: ${n} reads the same as the whole file read at once`);
}

{ // E. broken files: the character each stops at, the same as Python's json module (its pos), said as the line and
  // column the rules of SOURCES.md count (CR alone ends a line here, not in Python's lineno)
  const got = batch(broken.map((f) => ({ src: path.join(DEV, f), written: '-', name: f })));
  let n = 0;
  for (const [i, f] of broken.entries()) {
    const r = got[i];
    let err = null;
    try { await scan(fileOf(path.join(DEV, f))); } catch (e) { err = e; }
    assert.ok(err instanceof JsonError, `${f}: refused`);
    if (r.error.deep) assert.equal(err.code, 'deep', `${f}: deep`);
    else assert.deepEqual([err.info.line, err.info.col], [r.error.line, r.error.col], `${f}: the page stops at ${err.info.line}:${err.info.col} (${err.code}), Python at ${r.error.line}:${r.error.col}`);
    n++;
  }
  said.push(`E. ${n} broken files of ${new Set(broken.map((f) => f.replace(/^n\d+-|\.json$/g, ''))).size} kinds: each refused where Python's json module stops, at the line and column of the page's rule`);
}

// ---------- made-up JSON from a seed: values, keys and broken copies ----------
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const KEYS = ['id', '_id', 'a', 'b', 'name', 'items', 'tags', 'x.y', '__proto__', 'constructor', 'toString', 'Item', 'Parent row', 'row', 'value', '', 'é', '😀', 'k (2)', 'items (rows)'];
const NUMS = ['0', '-0', '1', '-1', '1.0', '1e2', '1E400', '-1e-400', '0.1', '12345678901234567', '123456789012345', '0.30000000000000004', '5e-324', '1.7976931348623157e308', '-0.0', '9007199254740993', '1e21', '2.5E-3', '100', '007'.slice(1)];
const STRS = ['', 'a', '007', '2026-01-02', '=SUM(A1)', '+1', ' sp ', 'line\nbreak', 'tab\there', 'quote"q', 'back\\slash', '\u0001', '\ud800', '😀', 'é', '_x0041_', 'x'.repeat(40), 'café', ' ', '-'];
function makeDoc(r) {
  const pick = (a) => a[Math.floor(r() * a.length)];
  const str = (s) => JSON.stringify(s).replace(/\\ud800/g, '\\ud800');
  const val = (d) => {
    const x = r();
    if (d > 4 || x < 0.45) { const y = r(); return y < 0.3 ? pick(NUMS) : y < 0.7 ? str(pick(STRS)) : y < 0.8 ? 'true' : y < 0.88 ? 'false' : 'null'; }
    if (x < 0.75) { const n = Math.floor(r() * 4); const keys = []; for (let i = 0; i < n; i++) keys.push(`${str(pick(KEYS))}:${val(d + 1)}`); return `{${keys.join(',')}}`; }
    const n = Math.floor(r() * 4), objs = r() < 0.6; const items = [];
    for (let i = 0; i < n; i++) items.push(objs && r() < 0.85 ? val(d + 1).startsWith('{') ? val(d + 1) : `{${str(pick(KEYS))}:${val(d + 2)}}` : val(d + 1));
    return `[${items.join(',')}]`;
  };
  const recs = []; const n = 1 + Math.floor(r() * 5);
  for (let i = 0; i < n; i++) recs.push(r() < 0.85 ? `{${Array.from({ length: 1 + Math.floor(r() * 5) }, () => `${str(pick(KEYS))}:${val(1)}`).join(',')}}` : val(1));
  const top = r();
  return top < 0.7 ? `[${recs.join(',')}]` : top < 0.85 ? recs[0] : recs.join('\n');
}

{ // F. made-up JSON from 3 seeds x 60 files: every way, a random choice of sheets and carried columns; and broken copies
  const jobs = [], meta = [];
  let docs = 0, brokenSame = 0;
  for (const seed of [11, 23, 47]) {
    const r = rng(seed);
    for (let i = 0; i < 60; i++) {
      const text = makeDoc(r), name = `f${seed}-${i}${r() < 0.15 ? '.jsonl' : '.json'}`;
      const p = path.join(tmp, name);
      fs.writeFileSync(p, text);
      const file = fileOf(p);
      let sc;
      try { sc = await scan(file); } catch (e) { if (e instanceof JsonError) { meta.push({ p, name, refused: e }); jobs.push({ src: p, written: '-', name }); continue; } throw e; }
      const mode = MODES[Math.floor(r() * 3)];
      const chosen = firstChoice(sc).filter(() => r() < 0.8);
      // a list ticked under one not ticked is not a sheet (the page turns its box off): leave such out as the page does
      const on = new Set([sc.root.id]), keep = [];
      for (const x of sc.tables) if (on.has(x.parent.id) && chosen.includes(x.id)) { on.add(x.id); keep.push(x.id); }
      const keys = {};
      for (const id of [sc.root.id, ...keep]) { const y = r(); if (y < 0.2) keys[id] = 'none'; else if (y < 0.4) keys[id] = [pick2(r, ['id', 'a', 'row', 'name']), 1]; }
      const c = await convert(file, { mode, chosen: keep, keys });
      c.file = file;
      const dir = fs.mkdtempSync(path.join(tmp, 'f-'));
      const saved = await saveBoth(c, dir);
      assert.ok(saved.same, `${name}: read back the same`);
      const base = { src: p, mode, name, chosen: pyChosen(sc, keep), keys: pyKeys(sc, keys) };
      jobs.push({ ...base, written: saved.xlsx }, { ...base, written: saved.csvPath });
      meta.push({ p, name, c, saved, mode, text });
      docs++;
    }
  }
  const got = batch(jobs);
  let k = 0;
  for (const m of meta) {
    if (m.refused) { const r = got[k++]; assert.ok(r.error, `${m.name}: refused by the page (${m.refused.code}), read by check.py`); if (!r.error.deep) assert.deepEqual([m.refused.info.line, m.refused.info.col], [r.error.line, r.error.col], `${m.name}: place`); continue; }
    const x = got[k++], y = got[k++];
    assert.ok(x.ok && y.ok, `${m.name} ${m.mode}: ${[...x.problems, ...y.problems].slice(0, 4).join(' | ')}\n${m.text.slice(0, 400)}`);
    sameCounts(`${m.name} ${m.mode}`, pageCounts(m.c.sc, m.c.v, m.saved.written, m.saved.csvWritten), { ...x.counts, formulas: y.counts.formulas });
  }
  // broken copies: one character taken out, put in or changed; refused at the same place as Python (or read by both)
  const r = rng(5), pjobs = [], pmeta = [];
  for (const m of meta.filter((x) => x.text).slice(0, 120)) {
    const t = m.text, at = Math.floor(r() * t.length), kind = r();
    const bad = kind < 0.4 ? t.slice(0, at) + t.slice(at + 1) : kind < 0.7 ? t.slice(0, at) + pick2(r, [',', '}', ']', '"', ':', "'", '/', 'x', '\t', '\r', '\n', '\\']) + t.slice(at) : t.slice(0, at) + pick2(r, ['{', '[', '0', '-', '.', 'e']) + t.slice(at + 1);
    const p = path.join(tmp, `b-${path.basename(m.p)}`); fs.writeFileSync(p, bad);
    let err = null, ok = null;
    try { ok = await convert(fileOf(p, path.basename(m.p))); } catch (e) { if (!(e instanceof JsonError)) throw e; err = e; }
    pjobs.push({ src: p, written: '-', name: path.basename(m.p) }); pmeta.push({ p, err, ok, bad });
  }
  const pgot = batch(pjobs);
  pmeta.forEach((m, i) => {
    const r2 = pgot[i];
    if (m.err) { assert.ok(r2.error, `broken copy refused by the page only (${m.err.code} ${m.err.info.line}:${m.err.info.col}): ${JSON.stringify(m.bad.slice(0, 200))}`); if (!r2.error.deep) assert.deepEqual([m.err.info.line, m.err.info.col], [r2.error.line, r2.error.col], `broken copy place: ${JSON.stringify(m.bad.slice(0, 200))}`); }
    else { assert.ok(!r2.error, `broken copy read by the page, refused by check.py at ${JSON.stringify(r2.error)}: ${JSON.stringify(m.bad.slice(0, 200))}`); assert.deepEqual(m.ok.sc.bad.map((b) => [b.line, b.col]), r2.bad.map((b) => [b.line, b.col]), `broken copy bad lines: ${JSON.stringify(m.bad.slice(0, 200))}`); }
    brokenSame++;
  });
  said.push(`F. ${docs} made-up files (3 seeds) laid out a random way, each cell as check.py's; ${brokenSame} broken copies refused at Python's place or read by both`);
}
function pick2(r, a) { return a[Math.floor(r() * a.length)]; }

{ // G. .json files of packages installed on this machine (public packages, read only, never kept or shown): read the same
  if (process.env.PUBLIC_JSON === '0') said.push('G. left out (PUBLIC_JSON=0)');
  else {
    const roots = [path.join(ROOT, 'node_modules'), '/opt/homebrew/lib/node_modules'].filter((d) => fs.existsSync(d));
    const found = [];
    const walk = (d, depth) => {
      if (found.length >= 400 || depth > 6) return;
      let list = [];
      try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of list) {
        const p = path.join(d, e.name);
        if (e.isDirectory() && !e.isSymbolicLink()) walk(p, depth + 1);
        else if (e.isFile() && /\.json$/i.test(e.name)) { const s = fs.statSync(p).size; if (s > 200 && s < 3000000) found.push({ p, s }); }
      }
    };
    for (const d of roots) walk(d, 0);
    // a spread of sizes: every 20th by size, then the largest
    found.sort((a, b) => a.s - b.s);
    const pickd = found.filter((_, i) => i % 20 === 0).concat(found.slice(-3));
    assert.ok(pickd.length >= 10, `at least 10 public .json files to read (found ${pickd.length})`);
    const jobs = [], meta = [];
    for (const { p } of pickd) {
      const file = fileOf(p);
      let c = null, err = null;
      try { c = await convert(file); } catch (e) { if (!(e instanceof JsonError)) throw e; err = e; }
      if (c) {
        c.file = file;
        const saved = await saveBoth(c, fs.mkdtempSync(path.join(tmp, 'g-')));
        assert.ok(saved.same, 'a public .json file: read back the same');
        jobs.push({ src: p, written: saved.xlsx, name: path.basename(p) }); meta.push({ c, saved });
      } else { jobs.push({ src: p, written: '-', name: path.basename(p) }); meta.push({ err }); }
    }
    const got = batch(jobs);
    let same = 0, refused = 0, values = 0;
    got.forEach((r, i) => {
      const m = meta[i];
      if (m.err) { assert.ok(r.error, 'a public .json file refused by the page only'); if (!r.error.deep) assert.deepEqual([m.err.info.line, m.err.info.col], [r.error.line, r.error.col], 'a public .json file: the place it stops'); refused++; return; }
      assert.ok(r.ok, 'a public .json file: ' + r.problems.slice(0, 3).join(' | '));
      sameCounts('a public .json file', pageCounts(m.c.sc, m.c.v, m.saved.written, null), r.counts, ['values', 'placed', 'nullsLeft', 'inside', 'arrays', 'missing', 'dupKeys', 'longNumbers', 'digits']);
      same++; values += r.counts.values;
    });
    said.push(`G. ${pickd.length} .json files of installed public packages (${found.length} found): ${same} the same cell for cell as check.py (${values.toLocaleString('en-US')} values), ${refused} refused at the same place`);
  }
}

{ // H. the account closes on what was written: a copy of the writer that leaves out one cell is refused, never given
  const copy = path.join(tmp, 'src-mutant');
  fs.cpSync(path.join(ROOT, 'src'), copy, { recursive: true });
  const f = path.join(copy, 'json-table.js'), t = fs.readFileSync(f, 'utf8');
  const from = "      if (c[0] >= s.width) throw new JsonError('changed');";
  assert.ok(t.includes(from), 'the line the mutant changes is in src/json-table.js');
  fs.writeFileSync(f, t.replace(from, from + "\n      if (c[3] === 'm' && !globalThis.__dropped) { globalThis.__dropped = 1; continue; }"));
  const m = await import(pathToFileURL(f).href + '?mutant');
  const file = fileOf(path.join(DEV, 'd02-orders.json'));
  const sc = await m.scan(file), s = { mode: 'sheets', chosen: m.firstChoice(sc), keys: {} }, v = await m.plan(file, sc, s);
  let err = null;
  try { await m.write(file, sc, s, v, { fflate, format: 'xlsx' }); } catch (e) { err = e; }
  assert.ok(err && err.code === 'account', 'a written file one cell short is refused with the account: ' + (err && err.code));
  assert.equal(err.info.values, 15); assert.equal(err.info.placed, 12);
  said.push('H. a writer one cell short: refused by the account (15 values, 12 placed + 0 null + 2 inside)');
}

{ // I. keys such as __proto__ and constructor: kept as columns, nothing changed outside
  const c = await convert(fileOf(path.join(DEV, 'd14-keys.json')));
  assert.equal({}.polluted, undefined, 'Object.prototype untouched');
  assert.equal(({}).x, undefined, 'Object.prototype untouched');
  const names = c.v.sheets.flatMap((s) => s.names);
  for (const k of ['__proto__ (rows)', 'constructor', 'toString', 'hasOwnProperty', 'valueOf (rows)', 'constructor.prototype.polluted', 'a (2) (2)', 'a (3).b']) assert.ok(names.includes(k), `column ${k}: ${names.join(', ')}`);
  assert.ok(c.v.sheets.some((s) => s.name === '__proto__' && s.names.includes('x') && s.names.includes('p')), 'a sheet named __proto__ with the object of the first record and the list of the second');
  said.push('I. keys __proto__, constructor, toString, hasOwnProperty, valueOf: columns and sheets of their own, Object.prototype untouched');
}

{ // J. time in step with the input (processor time; tests/timing.mjs)
  const time = (name, make, sizes = [20000, 60000]) => linear(assert.ok, { name, make, sizes });
  const WIDE = [4000, 12000]; // (under the 16,384 columns of a sheet)
  const run = (text, settings = {}) => async () => { const file = new File([text], 'a.json'); const sc = await scan(file); const v = await plan(file, sc, { mode: 'sheets', chosen: firstChoice(sc), keys: {}, ...settings }); return v; };
  // (each repeat is a column of its own: past 16,384 the plan stops at the columns of a sheet, so the scan is timed)
  await time('one key written n times in one object (the scan)', (n) => async () => scan(new File([`[{${Array.from({ length: n }, (_, i) => `"a":${i}`).join(',')}}]`], 'a.json')));
  await time('one key written n times in one object', (n) => run(`[{${Array.from({ length: n }, (_, i) => `"a":${i}`).join(',')}}]`), WIDE);
  await time('n keys, a column each', (n) => run(`[{${Array.from({ length: n }, (_, i) => `"k${i}":${i}`).join(',')}}]`), WIDE);
  await time('n records, each a new column after the first', (n) => run(`[${Array.from({ length: n }, (_, i) => `{"k${i}":1}`).join(',')}]`), WIDE);
  await time('n keys whose names clash with "a (2)"', (n) => run(`[{${Array.from({ length: n / 2 }, (_, i) => `"a":1,"a (${i + 2})":2`).join(',')}}]`), WIDE);
  await time('n lists of objects named alike (sheet names cut to 31 and made different)', (n) => async () => sheetNames(Array.from({ length: n }, () => 'x'.repeat(40))));
  await time('a string of n escapes', (n) => run(`["${'\\u0041'.repeat(n)}"]`));
  // (2026-12-17: the parts of a text were joined into the text so far every 4,096 parts, which copied it again each time;
  // at 60,000 escapes that is 14 copies and did not show, so the scan of a long text is timed at 300,000 and 900,000)
  await time('a key and a text of n escapes each (the scan)', (n) => async () => scan(new File([`[{"${'\\u0000'.repeat(n)}":"${'\\u0041'.repeat(n)}"}]`], 'a.json')), [300000, 900000]);
  await time('n numbers', (n) => run(`[${Array.from({ length: n }, (_, i) => `${i}.5e-3`).join(',')}]`));
  await time('nested n/50 deep, n/50 times', (n) => run(`[${Array.from({ length: n / 50 }, () => '['.repeat(40) + ']'.repeat(40)).join(',')}]`));
  await time('JSON Lines of n bad lines', (n) => async () => { const file = new File([Array.from({ length: n / 10 }, () => '{"a":1,}').join('\n')], 'a.jsonl'); return scan(file); });
  await time('one sheet: n records of 3 lists side by side', (n) => run(`[${Array.from({ length: n / 20 }, () => '{"a":[{"x":1},{"x":2}],"b":[{"y":1}],"c":[{"z":1},{"z":2}]}').join(',')}]`, { mode: 'one' }));
  await time('own sheets: a carried id over n records', (n) => run(`[${Array.from({ length: n / 20 }, (_, i) => `{"id":${i},"k":[{"x":1},{"x":2}]}`).join(',')}]`));
  // (2026-12-17: the read-back before saving visited each empty column before a row's last cell: with a new key on each
  // row that is rows x columns; 0.32 / 0.94 / 3.49 s of processor time at 3,000 / 6,000 / 12,000 keys)
  await time('n records, each a new column, written as .xlsx and read back', (n) => async () => {
    const file = new File([`[${Array.from({ length: n }, (_, i) => `{"k${i}":1}`).join(',')}]`], 'a.json'), sc = await scan(file), s = { mode: 'sheets', chosen: firstChoice(sc), keys: {} };
    const r = await write(file, sc, s, await plan(file, sc, s), { fflate, format: 'xlsx', about: [['What', 'Value']] });
    const back = await readBack(r.blob, sheetRead, r.names.length);
    assert.equal(back.sheets[0].cells, r.sheets[0].cells, 'read back: each cell');
  }, WIDE);
  said.push('J. time in step with the input: 14 shapes (repeated keys (scan and plan), columns, clashing names, sheet names, escapes, a long text of escapes, numbers, nesting, bad lines, one sheet, carried ids, a new column on each row read back)');
}

{ // K. the worker's jobs as the page gives them (src/json-worker.js): open, plan, save (.xlsx read back, CSV in a ZIP)
  const file = fileOf(path.join(DEV, 'd02-orders.json'));
  const prog = [];
  const o = await workerJob('src/json-worker.js', { type: 'open', file }, prog);
  assert.ok(o.scan && o.scan.counts.values === 15 && o.scan.tables.length === 2, 'open: ' + JSON.stringify(o).slice(0, 300));
  const p = await workerJob('src/json-worker.js', { type: 'plan', settings: { mode: 'sheets', chosen: o.scan.first, keys: {} } }, prog);
  assert.ok(p.view && p.view.sheets.length === 3 && p.view.account.same, 'plan');
  const s = await workerJob('src/json-worker.js', { type: 'save', out: 'xlsx', about: [['What', 'Value']] }, prog);
  assert.ok(s.same && s.blob && s.name === 'd02-orders.xlsx', 'save .xlsx: ' + JSON.stringify({ same: s.same, name: s.name, err: s.error }));
  const z = await workerJob('src/json-worker.js', { type: 'save', out: 'csv', about: [['What', 'Value']] }, prog);
  assert.ok(z.blob && z.name === 'd02-orders.zip', 'save CSV: a ZIP of 3 CSV files');
  const names = Object.keys(fflate.unzipSync(new Uint8Array(await z.blob.arrayBuffer())));
  assert.deepEqual(names, ['d02-orders.csv', 'items.csv', 'items.options.csv', 'about.csv']);
  assert.ok(prog.some((x) => x.phase === 'scan') && prog.some((x) => x.phase === 'write') && prog.some((x) => x.phase === 'check'), 'progress: scan, write, check');
  const bad = await workerJob('src/json-worker.js', { type: 'open', file: new File(['[1,]'], 'b.json') });
  assert.deepEqual([bad.error.code, bad.error.line, bad.error.col], ['value', 1, 4], 'a broken file: its code and place');
  said.push('K. the worker: open, plan, save as .xlsx (read back) and as a ZIP of CSV files; a broken file answered with its place');
}

{ // L. the page's sentences (its own functions, run by pageCode): each code has one, the counts are said with their numbers
  const page = await pageCode('json-to-excel', ['QUIET', 'WHY', 'REFUSE', 'where', 'refusal', 'plural', 'summary', 'accountSaid', 'notesOf', 'writtenNotes', 'aboutRows', 'listItem', 'sizeSaid', 'tableCap', 'doneSaid', 'backSaid'], { LIMITS, EXCEL });
  for (const [code, key] of Object.entries({ ...page.WHY, ...page.REFUSE })) assert.ok(typeof page.T[key] === 'string' && page.T[key].length > 10, `string ${key} for ${code}`);
  const t = page.refusal('a.json', { code: 'comma', line: 3, col: 7 });
  assert.ok(t.includes('a.json') && t.includes('line 3') && t.includes('column 7'), t);
  assert.ok(page.refusal('a.json', { code: 'deep', line: 1, col: 1001, limit: 1000 }).includes('1,000'));
  // every count of a file with each kind said: d16 (halves), d13 (numbers), d24 (lines), d14 (keys), d02 (lists)
  for (const f of ['d02-orders.json', 'd13-numbers.json', 'd14-keys.json', 'd16-odd-text.json', 'd24-crlf.jsonl', 'd11-shapes.json', 'd15-sheet-names.json', 'd17-bad-bytes.json', 'd40-long-names.json']) {
    const c = await convert(fileOf(path.join(DEV, f)));
    const s = { ...c.sc, encoding: c.sc.encoding.name, bom: c.sc.encoding.bom };
    const n = page.notesOf(s, c.v, 'xlsx'), all = [...n.first, ...n.changed, ...n.info].join(' ');
    const k = { ...c.sc.counts, ...c.v.counts };
    for (const key of ['badLines', 'unreadable', 'halves', 'outOfRange', 'renamed', 'sheetNames', 'longNames', 'negZero', 'notArray', 'longNumbers', 'digits', 'dates', 'dupKeys', 'arrays', 'scalarItems', 'emptyArrays', 'emptyObjects', 'missing', 'nulls', 'made', 'repeated', 'blankLines'])
      if (k[key]) assert.ok(all.includes(k[key].toLocaleString('en-US')), `${f}: ${key} ${k[key]} said in ${all}`);
    assert.ok(page.accountSaid(c.v.account).includes(c.v.account.values.toLocaleString('en-US')), 'the account said with the number of values');
    assert.ok(page.aboutRows(f, s, c.v, 'xlsx').length > 8, 'the rows of About this workbook');
  }
  // a count and its noun agree at 0, 1 and 2 (2026-12-17: the page said "2 inside 1 lists"): every sentence that puts a
  // number before a counted noun, with each count 0, 1 and 2
  const NOUN = '(value|list|object|row|column|cell|null|sheet|line)';
  const wrong = [new RegExp(`(^|[^\\d.,])1 ${NOUN}s\\b`), new RegExp(`(^|[^\\d.,])(0|2) ${NOUN}\\b(?!s)`)];
  let agreed = 0;
  for (const n of [0, 1, 2]) {
    const texts = [page.accountSaid({ values: 3, placed: n, nulls: n, inside: n, arrays: n }), page.listItem({ path: 'items', items: n }), page.sizeSaid(n, n),
      page.tableCap({ name: 'orders', rows: n, preview: new Array(n).fill({ cells: [] }), names: new Array(n).fill('a') }, n),
      page.doneSaid('xlsx', 'a.xlsx', n, n), page.doneSaid('csv', 'a.csv', 1, n), page.backSaid(n, n), page.summary('a.json', { counts: { values: n, records: n }, top: 'array', encoding: 'UTF-8' }),
      page.summary('a.jsonl', { counts: { values: n, records: n }, jsonl: true, encoding: 'UTF-8' })];
    for (const t of texts) { for (const re of wrong) assert.ok(!re.test(t), `count and noun agree at ${n}: ${t}`); agreed++; }
  }
  said.push(`L. the page's own sentences: one for each code, each count said with its number; ${agreed} sentences with counts of 0, 1 and 2, each noun agreeing with its count`);
}

{ // M. numbers: the rules of SOURCES.md, "Numbers"
  const cases = [['123456789012345', 'n'], ['1234567890123456', 's'], ['-123456789012345', 'n'], ['-1234567890123456', 's'], ['-0', 'n', 0], ['1.0', 'n', 1], ['1e2', 'n', 100],
    ['1E400', 's'], ['1e-400', 's'], ['5e-324', 's'], ['2.2250738585072014e-308', 'n'], ['9.99999999999999e307', 'n'], ['1e308', 's'], ['0.1234567890123456789', 'n'], ['-0.0', 'n', 0], ['0e0', 'n', 0]];
  for (const [t, kind, v] of cases) { const x = numberCell(t); assert.equal(x.t, kind, t); if (v !== undefined) assert.ok(Object.is(x.v, v), `${t} -> ${x.v}`); }
  assert.ok(numberCell('0.1234567890123456789').digits && numberCell('-0').negZero && !numberCell('0').negZero);
  said.push(`M. numbers: ${cases.length} forms as the rules say`);
}

{ // N. the limits: each refused with its code, at the limit read
  const over = async (text, name = 'a.json', settings) => { try { const file = new File([text], name); const sc = await scan(file); await plan(file, sc, { mode: 'sheets', chosen: firstChoice(sc), keys: {}, ...settings }); return null; } catch (e) { if (!(e instanceof JsonError)) throw e; return e.code; } };
  assert.equal(await over('['.repeat(READ.depth + 1) + ']'.repeat(READ.depth + 1)), 'deep');
  assert.equal(await over('['.repeat(READ.depth) + ']'.repeat(READ.depth)), null, 'at the depth limit');
  assert.equal(await over(`[{${Array.from({ length: LIMITS.paths + 1 }, (_, i) => `"k${i}":1`).join(',')}}]`), 'paths');
  assert.equal(await over(`[{${Array.from({ length: LIMITS.paths }, (_, i) => `"k${i}":1`).join(',')}}]`), 'columns', 'at the paths limit: then over the columns of a sheet');
  assert.equal(await over(`[{${Array.from({ length: LIMITS.columns }, (_, i) => `"k${i}":1`).join(',')}}]`), null, 'at the columns limit');
  assert.equal(await over(`{${Array.from({ length: LIMITS.sheets }, (_, i) => `"s${i}":[{"a":1}]`).join(',')}}`, 'a.json', { chosen: undefined }), null, 'first choice stays under the sheets');
  // the limits too large for a test file here, given lower: each refused with its code one past it, read at it
  const lower = async (text, key, n, settings = {}) => {
    const limits = { ...LIMITS, [key]: n }, file = new File([text], 'a.json');
    try { const sc = await scan(file, { limits }); await plan(file, sc, { mode: 'sheets', chosen: firstChoice(sc, limits), keys: {}, ...settings }, { limits }); return null; } catch (e) { if (!(e instanceof JsonError)) throw e; return e.code; }
  };
  const rows = (n) => '[' + Array.from({ length: n }, (_, i) => `{"a":${i}}`).join(',') + ']';
  assert.equal(await lower(rows(11), 'cells', 10), 'cells'); assert.equal(await lower(rows(10), 'cells', 10), null, 'at the cells limit');
  assert.equal(await lower('[{"a":"12345"},{"a":"67890"},{"a":"x"}]', 'chars', 10), 'chars'); assert.equal(await lower('[{"a":"12345"},{"a":"67890"}]', 'chars', 10), null, 'at the chars limit');
  assert.equal(await lower('[{"abcde":1,"fghij":1,"k":1}]', 'names', 10), 'names'); assert.equal(await lower('[{"abcde":1,"fghij":1}]', 'names', 10), null, 'at the names limit');
  assert.equal(await lower('[{"a":[1,2,3,4,5]}]', 'cellText', 10), 'cell-text'); assert.equal(await lower('[{"a":[1,2,3,4]}]', 'cellText', 9), null, 'at the cell text limit ([1,2,3,4] is 9 characters)');
  { // sheets: the first choice stops one under the limit (with the first sheet) and counts the lists left; choosing more is refused
    const limits = { ...LIMITS, sheets: 3 }, file = new File([`{${Array.from({ length: 4 }, (_, i) => `"s${i}":[{"a":1}]`).join(',')}}`], 'a.json');
    const sc = await scan(file, { limits }), f = openAnswer(sc, limits);
    assert.deepEqual([f.first.length, f.left], [2, 2], 'first choice: 2 lists and the first sheet; 2 left');
    let code = null; try { await plan(file, sc, { mode: 'sheets', chosen: sc.tables.map((x) => x.id), keys: {} }, { limits }); } catch (e) { code = e.code; }
    assert.equal(code, 'sheets', 'more sheets than the limit chosen: refused');
  }
  { // lines: the bad lines listed stop at the limit, the count goes on
    const limits = { ...LIMITS, lines: 3 }, file = new File([Array.from({ length: 5 }, () => '{"a":1,}').join('\n') + '\n{"a":2}\n'], 'a.jsonl');
    const sc = await scan(file, { limits });
    assert.deepEqual([sc.bad.length, sc.counts.badLines, sc.counts.records], [3, 5, 1], 'bad lines: 3 listed, 5 counted');
  }
  said.push('N. limits: depth, paths and columns refused with their codes, the values at the limit read; cells, characters, names, a cell\'s JSON text, sheets and the lines listed with lower limits, one past refused and at the limit read');
}

{ // O. the .xlsx parts: Excel's limits said before writing; the readback of a file with a cut cell is the same
  const c = await convert(fileOf(path.join(DEV, 'd21-long-text.json')));
  c.file = fileOf(path.join(DEV, 'd21-long-text.json'));
  const saved = await saveBoth(c, fs.mkdtempSync(path.join(tmp, 'o-')));
  assert.equal(saved.written.long, 2, 'two cells cut at 32,767 characters');
  assert.ok(saved.same, 'read back the same with the cut cells');
  const one = { ...c.v, sheets: c.v.sheets.map((s) => ({ ...s, rows: EXCEL.rows })) };
  let err = null; try { await write(c.file, c.sc, c.s, one, { fflate }); } catch (e) { err = e; }
  assert.equal(err && err.code, 'rows', 'a sheet over Excel\'s rows is refused before writing');
  const blobs = await csvOf(fileOf(path.join(DEV, 'd02-orders.json')));
  assert.equal(blobs.length, 3, 'csvOf: one CSV per sheet');
  said.push('O. Excel\'s limits: cells cut and counted, a sheet over 1,048,576 rows refused before it is written');
}

{ // Q. items that are not objects in a list of objects: the sentence of each way names the column they are in
  // (2026-12-17: with one sheet they go in the list's own column, not in value, as the sentence said)
  const page = await pageCode('json-to-excel', ['QUIET', 'WHY', 'REFUSE', 'where', 'refusal', 'plural', 'notesOf'], { LIMITS, EXCEL });
  const text = '[{"id":1,"items":[{"a":1},5,"x"]},{"id":2,"items":[{"a":2}]}]';
  let n = 0;
  for (const mode of ['sheets', 'one', 'cell']) {
    const file = new File([text], 'q.json'), sc = await scan(file), v = await plan(file, sc, { mode, chosen: firstChoice(sc), keys: {} });
    const s = { ...sc, encoding: sc.encoding.name, bom: sc.encoding.bom };
    const line = [...Object.values(page.notesOf(s, v, 'xlsx'))].flat().find((t) => t.startsWith('Items that are not objects'));
    const names = v.sheets.flatMap((x) => x.names);
    if (mode === 'cell') { assert.equal(v.counts.scalarItems, 0, 'lists in a cell: no item gets a row'); assert.equal(line, undefined); continue; }
    assert.equal(v.counts.scalarItems, 2, mode);
    const col = mode === 'one' ? 'items' : 'value';
    assert.ok(names.includes(col) && (mode === 'sheets' || !names.includes('value')), `${mode}: the items in ${col}: ${names}`);
    const cells = v.sheets.flatMap((x) => x.preview.flatMap((p) => p.cells.filter((c) => x.names[c[0]] === col).map((c) => c[2])));
    assert.deepEqual(cells, [5, 'x'], `${mode}: 5 and x in ${col}`);
    assert.ok(mode === 'one' ? /named by that list \(such as items\)/.test(line) && !/named value:/.test(line) : /in a column named value:/.test(line), `${mode}: ${line}`);
    n++;
  }
  // at the top with one sheet: value
  const top = new File(['[{"a":1},7]'], 't.json'), tsc = await scan(top), tv = await plan(top, tsc, { mode: 'one', chosen: firstChoice(tsc), keys: {} });
  assert.ok(tv.sheets[0].names.includes('value'), 'one sheet, the list at the top: value');
  said.push(`Q. items that are not objects: the sentence of each of the ${n} ways that gives them rows names the column they are in (value; one sheet: the list's own column, value at the top)`);
}

{ // P. memory: a text of 3,000,000 escapes (18 MB) scanned in a process of its own, its peak resident
  // memory against the input's size (2026-12-17: the parts of a long text were joined into the text so far every 4,096
  // parts; the time stayed in step, but the scan of this input grew the process by 107 MiB more than now)
  const N = 3000000, kid = `
    const { scan } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'src/json-table.js')).href)});
    const text = '[{"a":"' + '\\\\u0000'.repeat(${N}) + '"}]';
    const file = new File([text], 'a.json');
    const before = process.resourceUsage().maxRSS * 1024;
    const sc = await scan(file);
    console.log(JSON.stringify({ grew: process.resourceUsage().maxRSS * 1024 - before, bytes: file.size, values: sc.counts.values }));`;
  const r = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', kid], { encoding: 'utf8' }).trim().split('\n').pop());
  assert.equal(r.values, 1, 'one value read');
  assert.ok(r.grew < 6 * r.bytes, `the scan grew the process by ${(r.grew / 1048576).toFixed(0)} MiB for ${(r.bytes / 1048576).toFixed(0)} MiB of input (at most 6 times the input; 68 MiB measured with the fix, 159 MiB before it)`);
  said.push(`P. memory: a text of 3,000,000 escapes (${(r.bytes / 1e6).toFixed(0)} MB) scanned with ${(r.grew / 1048576).toFixed(0)} MiB more memory, under 6 times the input`);
}

for (const s of said) console.log(s);
