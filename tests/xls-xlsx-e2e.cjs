// Browser checks for XLS to XLSX, on the test workbooks of research/xls-to-xlsx (made into a temporary folder by
// make_hostile.mjs, with the xlwt files of improve/data/2026-12-02-xls-xlsx/dev). Each saved copy is read back in
// Node with the engine's .xlsx reader and compared cell by cell with what the engine's .xls reader gives for the
// original, and its ZIP is read by Python's zipfile (every CRC). Called from e2e.cjs (xlsXlsxChecks,
// xlsXlsxNodeChecks), or alone on a built site: node tests/xls-xlsx-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/xls-to-xlsx');
// words the page does not use (checked on the built page here, and on its text before a build in tests/xls-xlsx.mjs)
const BANNED = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|perfect|guarantee[ds]?|lossless|exactly the same)\b/i;

function samples() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xx-e2e-'));
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true })); // (also when a check fails, and when e2e.cjs made it for its own runs)
  execFileSync(process.execPath, [path.join(RES, 'make_hostile.mjs'), dir], { stdio: 'ignore' });
  // web pages and Excel 2003 XML spreadsheets with an .xls name, and what each copy must hold (research/xls-to-xlsx/
  // make_fake.py); with a web page table of 1,000,000 cells and one over the limit of 3,000,000 cells
  execFileSync('python3', ['-I', path.join(RES, 'make_fake.py'), path.join(dir, 'fake'), '--big', '1000000'], { stdio: 'ignore' });
  return dir;
}

function xlsXlsxNodeChecks({ results }) {
  for (const [what, file] of [['site', path.join(__dirname, 'xls-xlsx.mjs')], ['engine', path.join(ROOT, '../engines/sheet-read/tests/run.mjs')], ['web pages and XML spreadsheets', path.join(__dirname, 'fake-xls.mjs')]]) {
    const r = spawnSync(process.execPath, [file], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
    assert.equal(r.status, 0, `${file}:\n` + r.stdout + r.stderr);
    results.push(`xls-to-xlsx node (${what}): ` + r.stdout.trim().split('\n').slice(-3).join('; '));
  }
}

const unzipOk = (buf) => JSON.parse(execFileSync('python3', ['-I', '-c', 'import sys,zipfile,io,json\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\nprint(json.dumps({"bad":z.testzip(),"names":z.namelist()}))'], { input: buf, maxBuffer: 1 << 24 }).toString());

// the copy read back cell by cell against the original: [cells, equal]
async function sameCells(xlsPath, copy) {
  const { readBook } = await import(path.join(ROOT, 'src/sheet-read/xls-book.js'));
  const { open, readSheet } = await import(path.join(ROOT, 'src/sheet-read/index.js'));
  const book = await readBook(new Uint8Array(fs.readFileSync(xlsPath)));
  const back = await open(new Uint8Array(copy));
  let n = 0, same = 0;
  for (const [k, s] of book.sheets.entries()) {
    const r = await readSheet(back, k, { display: false });
    const got = new Map();
    for (const row of r.rows) row.cells.forEach((c, j) => { if (c) got.set(`${row.row - 1},${j}`, c); });
    for (const [ri, row] of s.rows) row.cells.forEach((c, j) => {
      if (!c || c.t === 'z') return;
      n++;
      const g = got.get(`${ri},${j}`);
      if ((g && (g.t === 'd' ? 'n' : g.t) === c.t && Object.is(g.v, c.v)) || (c.t === 's' && c.v === '' && !g)) same++;
    });
  }
  return [n, same];
}

async function xlsXlsxChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples();
  const URL_ = `${base}/en/xls-to-xlsx/`;
  const out = [];
  const open = async (opts = {}) => {
    const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`xls-to-xlsx: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`xls-to-xlsx: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push('xls-to-xlsx: a dialog opened: ' + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg];
  };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 180000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const notes = (pg) => pg.evaluate(() => [document.getElementById('status').textContent, ...[...document.querySelectorAll('#output ul.notes li')].map((l) => l.textContent)].join('\n'));
  const X = ['x01-values.xls', 'x02-dates.xls', 'x03-1904.xls', 'x04-formulas.xls', 'x05-layout.xls', 'x06-sheets.xls', 'h09-left-out.xls', 'h16-newer-functions.xls', 'h17-parts.xls', 'h19-dates.xls', 'report.xls'];

  { // every workbook at once: one copy each and their ZIP, every copy equal to the original cell by cell, 0 requests
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#file', X.map((f) => path.join(DEV, f)));
    reqs.length = 0;
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), 'several workbooks: ' + st);
    assert.deepEqual(reqs.filter((u) => !/^(blob|data):/.test(u)), [], 'requests while converting: ' + reqs.join(', '));
    const links = await pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href, !!a.dataset.all]));
    assert.deepEqual(links.map((l) => l[0]), ['x01-values-xlsx.zip', ...X.map((f) => f.replace(/\.xls$/, '.xlsx'))], 'a copy per file and their ZIP first');
    let cells = 0, same = 0;
    for (const [name, href] of links.slice(1)) {
      const buf = await blobOf(pg, href);
      assert.equal(unzipOk(buf).bad, null, name + ': every CRC');
      const [n, s] = await sameCells(path.join(DEV, name.replace(/\.xlsx$/, '.xls')), buf);
      cells += n; same += s;
    }
    assert.equal(same, cells, 'cells of the copies');
    const zip = unzipOk(await blobOf(pg, links[0][1]));
    assert.deepEqual(zip.names.sort(), X.map((f) => f.replace(/\.xls$/, '.xlsx')).sort(), 'the ZIP holds every copy');
    const lines = await pg.$$eval('#output .sl-result', (l) => l.map((x) => x.textContent));
    assert.ok(lines.some((l) => /^x04-formulas\.xlsx: 4 sheets, [\d,]+ cells with a value; all 49 formulas kept as formulas\./.test(l)), 'the result line of x04: ' + lines.join(' | '));
    assert.ok(lines.some((l) => /^h09-left-out\.xlsx: 2 sheets, .*; 1 of 3 formulas kept as formulas/.test(l) && /Conversion notes/.test(l)), 'the result line of h09: ' + lines.join(' | '));
    assert.ok(lines.some((l) => l.startsWith('h16-newer-functions.xlsx: 1 sheet, 20 cells with a value; 7 of 19 formulas kept as formulas')) && lines.some((l) => l.startsWith('report.xlsx: 2 sheets, 21 cells with a value; 2 of 3 formulas kept as formulas')), 'the result lines of h16 and report: ' + lines.join(' | '));
    const said = await notes(pg);
    for (const must of ['h09-left-out.xls: 2 formulas were saved as their values', 'it refers to another workbook (1)', 'it uses a macro or an Excel 4.0 macro function (1)', 'not in the copy: 1 chart sheet (“Chart1”)', 'not in the copy: 1 picture, 1 comment', '1 conditional formatting rule', '1 data validation rule', '1 hyperlink stored in a form this page does not read was left out', '1 hyperlink was left out: its address is not a web, mail, file or relative address (such as javascript:)', 'sheet names changed to ones an .xlsx allows: “Data/2024” → “Data_2024”', 'every sheet was hidden; “Data_2024” is shown', 'Save As there', 'counts dates from 1904', 'Keep the .xls file until you have opened the copy',
      'h16-newer-functions.xls: 12 formulas were saved as their values', 'it uses a macro or an Excel 4.0 macro function (1); it asks another program for live data (DDE or OLE) (1)', 'h17-parts.xls: not in the copy: 1 chart sheet (“Sales chart”), 1 macro sheet (“Commands”)', '1 table (its cells are kept, as plain cells), 1 sheet background picture', '3 records of kinds this page does not know were left out (types 0x08C8, 0x0EEE)', 'h19-dates.xls: 11 cells have a date format whose form depends on the language of Excel',
      'report.xls: 1 formula was saved as its value, not as a formula: it refers to another workbook (1). Sheet: “Sales”.', 'report.xls: not in the copy: 1 chart, 1 comment.', 'report.xls: hidden sheets stay hidden in the copy: “Lists”.']) assert.ok(said.includes(must), `notes: missing "${must}" in ${said}`);
    assert.ok(!said.includes('files converted'), 'every file converted, so no line about files that were not: ' + said.slice(0, 300));
    assert.ok(said.indexOf('formulas were saved as their values') < said.indexOf('counts dates from 1904') && said.indexOf('counts dates from 1904') < said.indexOf('Keep the .xls'), 'left out first, then the rest, the reminder last');
    // the preview: read back from the copy; a select of copies and sheets
    assert.ok(await pg.$('#output .xx-table'), 'a preview table');
    const head = await pg.$eval('#output .xx-preview p.hint', (e) => e.textContent);
    assert.ok(/^Preview of x01-values\.xlsx, read back from the copy: sheet “Values”, rows 1 to 20, columns A to C\./.test(head), 'preview line: ' + head);
    await pg.selectOption('#xx-sheet', { label: 'Formulas' });
    for (let k = 0; k < 200 && !(await pg.$eval('#output .xx-preview p.hint', (e) => e.textContent)).includes('Formulas'); k++) await pg.waitForTimeout(50);
    const f = await pg.$$eval('#output .xx-table td.xx-f', (l) => l.map((x) => x.textContent));
    assert.ok(f.length >= 19 && f[0].startsWith('ƒ '), 'formula cells marked in the preview: ' + f.slice(0, 3));
    await ctx.close();
    out.push(`${X.length} workbooks at once: ${same}/${cells} cells of the copies equal to the originals, CRCs checked, ZIP of all, 0 requests while converting, notes left-out first, preview read back with formulas marked`);
  }
  { // refused files: a sentence each, the good file still converted; all refused: an error naming each. The web page
    // (h03) and the Excel 2003 XML file (h04) with an .xls name are converted: a copy each, a result line that names
    // what the file was (and why Excel warns), and their cells read back from the copy
    const [ctx, pg] = await open();
    const H = ['h01-password.xls', 'h02-excel95.xls', 'h03-web-page.xls', 'h04-xml-2003.xls', 'h05-tabs.xls', 'h06-empty.xls', 'h07-really-xlsx.xls', 'h08-cut.xls'];
    await pg.setInputFiles('#file', [...H, 'x03-1904.xls'].map((f) => path.join(DEV, f)));
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), 'refused and one good: ' + st);
    const links = await pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
    assert.deepEqual(links.map((l) => l[0]), ['h01-password-xlsx.zip', 'h03-web-page.xlsx', 'h04-xml-2003.xlsx', 'x03-1904.xlsx'], 'the web page, the XML spreadsheet and the good one, and their ZIP');
    const lines = await pg.$$eval('#output .sl-result', (l) => l.map((x) => x.textContent));
    assert.ok(lines.includes('h03-web-page.xlsx: made from a web page (an HTML table) with an .xls name, which is why Excel says that the file format and extension do not match; 1 sheet, 4 cells with a value. Its last sheet, “Conversion notes”, lists what was left out or changed.'), 'the result line of h03: ' + lines.join(' | '));
    assert.ok(lines.includes('h04-xml-2003.xlsx: made from an Excel 2003 XML spreadsheet with an .xls name; 1 sheet, 1 cell with a value. Its last sheet, “Conversion notes”, lists what was left out or changed.'), 'the result line of h04: ' + lines.join(' | '));
    const { open: openBook, readSheet } = await import(path.join(ROOT, 'src/sheet-read/index.js'));
    for (const [name, want] of [['h03-web-page.xlsx', [['s', 'Order'], ['s', 'Amount'], ['s', '00123'], ['n', 1200]]], ['h04-xml-2003.xlsx', [['n', 1]]]]) {
      const buf = await blobOf(pg, links.find((l) => l[0] === name)[1]);
      assert.equal(unzipOk(buf).bad, null, name + ': every CRC');
      const back = await openBook(new Uint8Array(buf));
      const r = await readSheet(back, 0, { display: false });
      assert.deepEqual(r.rows.flatMap((x) => x.cells.filter(Boolean).map((c) => [c.t, c.v])), want, name + ': the cells read back from the copy');
      assert.ok(!r.rows.some((x) => x.cells.some((c) => c && c.f)), name + ': no formula');
    }
    const said = await notes(pg);
    assert.ok(said.includes('3 of 9 files converted. Not converted: h01-password.xls, h02-excel95.xls, h05-tabs.xls and 3 more.'), 'how many were converted: ' + said.slice(0, 400));
    const WANT = { 'h01-password.xls': 'is protected with a password to open', 'h02-excel95.xls': 'is an Excel 5.0/95 workbook, which this page does not read', 'h05-tabs.xls': 'has an .xls name but is plain text with tab-separated columns', 'h06-empty.xls': 'is empty', 'h07-really-xlsx.xls': 'is already an Excel workbook of the newer kind (.xlsx)', 'h08-cut.xls': 'could not be read; it may be damaged or cut off' };
    for (const [f, w] of Object.entries(WANT)) assert.ok(said.includes(`${f} ${w}`), `${f}: "${w}" not in ${said}`);
    for (const w of ['h03-web-page.xls: 1 cell that looks like a number or a date was kept as text, as written: with a leading zero (1).', 'h03-web-page.xls: only the cell values are in the copy']) assert.ok(said.includes(w), `"${w}" not in ${said}`);
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', path.join(DEV, 'h05-tabs.xls'));
    const [cls2, st2] = await start(pg);
    assert.ok(/\berr\b/.test(cls2) && st2.includes('h05-tabs.xls has an .xls name but is plain text with tab-separated columns'), 'all refused: ' + st2);
    assert.ok(!st2.includes('files converted'), 'all refused: the reasons, no count: ' + st2);
    assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, 'no copy');
    await ctx.close();
    out.push(`${H.length - 2} refused files said by name and kind, the web page and the XML spreadsheet converted (result line naming the kind, cells read back), the good one converted; a tab-separated file alone ends in an error naming it`);
  }
  { // two of five files converted: the first note says so and names the other three, then why each was not, before what the
    // two copies left out; the run ends as other tools' runs with some files left out do ("ok notes")
    const [ctx, pg] = await open();
    await pg.setInputFiles('#file', ['report.xls', 'fake/f22-html-1252-pound-degree.xls', 'fake/o02-other-xml.xls', 'h01-password.xls', 'h02-excel95.xls'].map((f) => path.join(DEV, f)));
    const [cls, st] = await start(pg);
    const lines = await pg.$$eval('#status > .ln', (l) => l.map((x) => x.textContent)), list = await pg.$$eval('#output ul.notes li', (l) => l.map((x) => x.textContent));
    assert.deepEqual([cls.split(' ').sort(), lines.slice(0, 2)], [['notes', 'ok', 'status'], ['Done. Please note:', '2 of 5 files converted. Not converted: o02-other-xml.xls, h01-password.xls, h02-excel95.xls.']], 'the first note of a run with files that were not converted: ' + st);
    assert.deepEqual([...lines.slice(2, 4), list[0]].map((t) => t.split(' ').slice(0, 3).join(' ')), ['o02-other-xml.xls has an', 'h01-password.xls is protected', 'h02-excel95.xls is an'], 'then why each was not, before the notes of the copies');
    assert.ok(/^\(\+\d+ more/.test(lines[4]) && list[1].startsWith('report.xls: 1 formula was saved as its value') && list.at(-1).startsWith('Keep the .xls'), 'then what the copies left out, the reminder last: ' + list.join(' | '));
    assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), ['report-xlsx.zip', 'report.xlsx', 'f22-html-1252-pound-degree.xlsx'], 'the two copies and their ZIP');
    await ctx.close();
    out.push('2 of 5 files converted: said in the first note with the names of the other three, then why, before the notes of the copies');
  }
  { // every made-up web page and XML spreadsheet at once: a copy of each one that converts, judged by
    // research/xls-to-xlsx/check_fake.py (Python, not our code) against expected.json cell by cell; the others named;
    // 0 requests and 0 dialogs although f06 holds scripts, pictures, frames, a base, a refresh and a style sheet;
    // no sentence with an unfilled or empty value
    const FAKE = path.join(DEV, 'fake'), EXP = JSON.parse(fs.readFileSync(path.join(FAKE, 'expected.json'), 'utf8'));
    const names = Object.keys(EXP).sort();
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#file', names.map((f) => path.join(FAKE, f)));
    reqs.length = 0;
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), 'made-up files: ' + st);
    assert.deepEqual(reqs.filter((u) => !/^(blob|data):/.test(u)), [], 'requests while converting: ' + reqs.join(', '));
    assert.equal(await pg.evaluate(() => document.querySelectorAll('[src*="203.0.113"], [href*="203.0.113"], [data*="example.invalid"], iframe, object, embed, base').length), 0, 'nothing of f06 is in the page');
    const links = await pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
    const conv = names.filter((n) => EXP[n].convert);
    assert.deepEqual(links.slice(1).map((l) => l[0]), conv.map((n) => n.replace(/\.\w+$/, '.xlsx')), 'a copy of each file that converts');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xx-fake-')), pairs = [];
    for (const [name, href] of links.slice(1)) { const f = path.join(tmp, name); fs.writeFileSync(f, await blobOf(pg, href)); pairs.push(`${conv.find((n) => n.replace(/\.\w+$/, '.xlsx') === name)}=${f}`); }
    const j = spawnSync('python3', ['-I', path.join(RES, 'check_fake.py'), path.join(FAKE, 'expected.json'), ...pairs, '--notes'], { encoding: 'utf8', maxBuffer: 1 << 24 });
    fs.rmSync(tmp, { recursive: true, force: true });
    const rep = JSON.parse(j.stdout || '{}');
    assert.ok(j.status === 0 && rep.same, 'the judge: ' + (j.stdout || j.stderr).slice(0, 2000));
    const said = await notes(pg);
    for (const [n, e] of Object.entries(EXP)) if (!e.convert) {
      const w = { entities: 'defines entities of its own', 'xml-broken': 'stops being well-formed XML part way', 'no-tables': 'is a web page without a table', 'not-a-spreadsheet': { tabs: 'is plain text with tab-separated columns', mhtml: 'is a web page saved as one file (MHTML)', xml: `is an XML file of another kind (its first element is <${e.root}>)` }[e.detail] }[e.error];
      assert.ok(said.includes(`${n} `) && said.split('\n').some((l) => l.includes(n) && l.includes(w)), `${n}: "${w}" not said in ${said}`);
    }
    for (const w of ['f01-html-kinds.xls: 23 cells that look like numbers or dates were kept as text, as written: with a leading zero (2); more than 15 digits, past what Excel keeps exactly (1); with a comma (2); in exponent form such as 1E5 (2); starting with =, +, - or @ (5); shaped like a date or a time (4); other number forms such as 12%, $5 or .5 (7).',
      'f03-html-cp949-nometa.xls: the file does not say which character encoding its text uses; it was read as Korean (EUC-KR, CP949). If letters look wrong in the copy, that guess was wrong: put the right encoding in the file as its first line, such as <meta charset="windows-1252">, and convert it again.', // (Korean words: since the later guess of 2026-12-23 no other encoding is close; before, Big5 was named beside it)
      'f06-html-hostile.xls: held 3 scripts, 3 pictures, 2 frames or embedded objects, 1 style sheet or link to one; none of them was run or loaded.',
      'f04-html-bom-tables.xls: 2 pieces of text outside its tables were left out: “Export”, “between”.', 'f04-html-bom-tables.xls: the caption of 1 table is not in a cell of the copy: Table 2 “Second”.', 'f11-html-around.xls: 3 form fields',
      'f12-html-1252-german.xls: the file does not say which character encoding its text uses; it was read as Western (Windows-1252). If letters look wrong in the copy, that guess was wrong: put the right encoding in the file as its first line, such as <meta charset="windows-1250">, and convert it again.', 'f16-html-sjis.xls: the file does not say which character encoding its text uses; it was read as Japanese (Shift_JIS). If letters look wrong in the copy, that guess was wrong: put the right encoding in the file as its first line, such as <meta charset="windows-1252">, and convert it again.', 'f22-html-1252-pound-degree.xls: the file does not say which character encoding its text uses, and its letters fit more than one: it was read as Western (Windows-1252), but it may be Central European (Windows-1250). If letters look wrong in the copy, put <meta charset="windows-1250"> in the file as its first line and convert it again.',
      'x07-xml-bare.xml: sheets marked hidden are shown in the copy: “Lists”.', 'x07-xml-bare.xml: 2 parts of the file that this page does not read were left out, named in the file as QueryTable (1), Watches (1).',
      'f04-html-bom-tables.xls: 1 table inside a table cell was written into that cell as text, a line per row.', 'f07-html-spans.xls: 1 merged range overlapped one before it and was left out; its text is kept.',
      'f08-html-cut.xls: the file ends inside a table', 'x01-xml-types.xls: 1 cell had a formula; the copy holds the value the file saved with it, not the formula.', 'x01-xml-types.xls: 6 date cells are shown in the form 2025-01-31 13:30:00',
      'x02-xml-sheets.xls: sheet names changed to ones an .xlsx allows: “Sales/2024” → “Sales_2024”']) assert.ok(said.includes(w), `"${w}" not in ${said}`);
    const all = said + '\n' + (await pg.$$eval('#output .sl-result', (l) => l.map((x) => x.textContent).join('\n')));
    const unfilled = all.match(/\{\w*\}|undefined|NaN|\bnull\b|“”|\(\)|: \.|; \.|, \./g);
    assert.equal(unfilled, null, 'a sentence with an unfilled or empty value: ' + (unfilled || []).join(' '));
    // the notes are also in the copy: its last sheet and its description
    const copy = unzipOk(await blobOf(pg, links.find((l) => l[0] === 'f06-html-hostile.xlsx')[1]));
    assert.ok(copy.names.includes('xl/worksheets/sheet2.xml'), 'f06: a last sheet with the notes');
    const core = execFileSync('python3', ['-I', '-c', 'import sys,zipfile,io\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\nsys.stdout.write(z.read("docProps/core.xml").decode())'], { input: await blobOf(pg, links.find((l) => l[0] === 'f06-html-hostile.xlsx')[1]) }).toString();
    assert.ok(core.includes('f06-html-hostile.xls: 2 links in cells were left out; their text is kept.') && core.includes('f06-html-hostile.xls: only the cell values are in the copy'), 'f06: what was changed or left out is in the description of the copy too');
    { // the encoding a file was read in is in the notes sheet and in the description of its copy
      const c = await blobOf(pg, links.find((l) => l[0] === 'f22-html-1252-pound-degree.xlsx')[1]);
      const parts = execFileSync('python3', ['-I', '-c', 'import sys,zipfile,io,html\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\nfor n in ("xl/sharedStrings.xml","docProps/core.xml"): sys.stdout.write(html.unescape(z.read(n).decode())+"\\n@@\\n")'], { input: c }).toString().split('@@');
      for (const [k, where] of [[0, 'the last sheet'], [1, 'the description']]) assert.ok(parts[k].includes('it was read as Western (Windows-1252), but it may be Central European (Windows-1250). If letters look wrong in the copy, put <meta charset="windows-1250"> in the file as its first line'), 'f22: the encoding is in ' + where + ' of the copy');
    }
    await ctx.close();
    { // a .xml file that is an Excel 2003 spreadsheet is taken by its name; another kind of XML alone ends in an error that names its first element and links to the page that makes a table of it
      const [c2, p2] = await open();
      await p2.setInputFiles('#file', path.join(FAKE, 'x07-xml-bare.xml'));
      const [k2, s2] = await start(p2);
      const line = await p2.$eval('#output .sl-result', (e) => e.textContent);
      assert.ok(/\bok\b/.test(k2) && line.startsWith('x07-xml-bare.xlsx: made from an Excel 2003 XML spreadsheet; 2 sheets, 2 cells with a value.'), 'a .xml file: ' + s2 + ' ' + line);
      await p2.goto(URL_, { waitUntil: 'networkidle' });
      await p2.setInputFiles('#file', path.join(FAKE, 'o03-catalog.xml'));
      const [k3, s3] = await start(p2);
      assert.ok(/\berr\b/.test(k3) && s3.includes('o03-catalog.xml is an XML file of another kind (its first element is <catalog>)') && s3.includes('makes a table from such a file.'), 'another XML: ' + s3);
      assert.deepEqual(await p2.$$eval('main a[href="/en/xml-to-excel/"]', (l) => l.filter((a) => a.closest('.tool')).map((a) => a.textContent)), ['Make a table from this XML file: XML to Excel'], 'its link');
      await p2.goto(URL_, { waitUntil: 'networkidle' });
      await p2.setInputFiles('#file', path.join(FAKE, 'o02-other-xml.xls'));
      const [k4, s4] = await start(p2);
      assert.ok(/\berr\b/.test(k4) && s4.includes('makes a table from such a file once its name ends in .xml.'), 'another XML with an .xls name, which XML to Excel does not take: ' + s4);
      // where the sentences send a file, that page takes it by its name: the tab-separated text under its .xls name, the XML once renamed, and not before
      const RSS = fs.readFileSync(path.join(FAKE, 'o02-other-xml.xls')), TABS = Buffer.from('Name\tAmount\r\nA\t1\r\n');
      const take = async (page, buffer, name) => { await p2.goto(`${base}/en/${page}/`, { waitUntil: 'networkidle' }); await p2.setInputFiles('#file', { name, mimeType: name.endsWith('.xls') ? 'application/vnd.ms-excel' : '', buffer }); await p2.waitForTimeout(300); return p2.$eval('main', (m) => m.innerText); };
      const skipped = /^Skipped/m;
      assert.deepEqual([skipped.test(await take('xml-to-excel', RSS, 'report.xls')), skipped.test(await take('xml-to-excel', RSS, 'report.xml')), skipped.test(await take('fix-csv-for-excel', TABS, 'report.xls'))], [true, false, false], 'the pages the sentences name take the file as they say');
      await c2.close();
    }
    out.push(`${names.length} made-up files at once: ${conv.length} converted and judged by check_fake.py (${rep.cellsSame}/${rep.cells} cells, ${rep.mergesSame}/${rep.merges} merged ranges, ${rep.sheetsSame}/${rep.sheets} sheet names, ${rep.formulas} formulas, ${rep.links} links), ${names.length - conv.length} named; 0 requests and 0 dialogs with scripts, pictures and frames in a file; no unfilled sentence`);
  }
  { // a heavy file (3,000,000 cells, the page's limit): the page keeps drawing frames (the longest gap between two
    // animation frames while it converts), the progress line counts on (file, sheet, cells read and written), Stop ends
    // the job at once and the next file converts, and choosing other files while a job runs stops it
    const [ctx, pg] = await open();
    const BIG = path.join(DEV, 'h11-limit.xls');
    const watch = () => pg.evaluate(() => {
      window.xxSeen = []; window.xxGap = 0; window.xxFrames = 0;
      let last;
      const frame = (t) => { if (last !== undefined) window.xxGap = Math.max(window.xxGap, t - last); last = t; window.xxFrames++; if (!window.xxDone) requestAnimationFrame(frame); };
      requestAnimationFrame(frame);
      new MutationObserver(() => { const p = document.getElementById('xx-progress'); if (p && window.xxSeen[window.xxSeen.length - 1] !== p.textContent) window.xxSeen.push(p.textContent); }).observe(document.getElementById('options'), { subtree: true, childList: true, characterData: true });
    });
    await pg.setInputFiles('#file', BIG);
    await watch();
    const [cls, st] = await start(pg);
    const [gap, frames, seen] = await pg.evaluate(() => { window.xxDone = true; return [window.xxGap, window.xxFrames, window.xxSeen]; });
    assert.ok(/\bok\b/.test(cls), '3,000,000 cells: ' + st);
    const line = await pg.$eval('#output .sl-result', (e) => e.textContent);
    assert.ok(line.startsWith('h11-limit.xlsx: 1 sheet, 3,000,000 cells with a value'), 'the result line: ' + line);
    assert.ok(gap < 1000 && frames > 20, `3,000,000 cells: the longest gap between frames ${Math.round(gap)} ms (${frames} frames)`);
    const distinct = [...new Set(seen)];
    assert.ok(distinct.length >= 3 && distinct.some((x) => /^File 1 of 1, h11-limit\.xls: reading sheet 1 of 1, [\d,]+ cells so far/.test(x)) && distinct.some((x) => /writing sheet 1 of 1, cell [\d,]+ of 3,000,000/.test(x)), 'progress lines: ' + distinct.slice(0, 6).join(' | '));
    // Stop while reading, then while writing: no copy, and the next file converts
    for (const phase of ['reading', 'writing']) {
      await pg.goto(URL_, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', BIG);
      // a watcher inside the page presses Stop on the first change or frame whose status line names the phase (a poll from
      // here could miss a short phase, or press after it: tests/wait.cjs)
      const stop = await WAIT.pressWhen(pg, '#xx-stop', WAIT.phaseText, ['#status', phase], { ms: 60000 });
      await pg.click('#run');
      const saidAt = await stop.done().catch(() => '');
      assert.ok(saidAt.includes(phase), `Stop while ${phase}: the line never said ${phase}`);
      await pg.waitForSelector('#status.err');
      const said = await pg.$eval('#status', (e) => e.textContent);
      assert.ok(said.includes('Stopped. Nothing was saved'), `Stop while ${phase}: ` + said);
      assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, `Stop while ${phase}: no copy`);
      assert.equal(await pg.$('#xx-busy'), null, `Stop while ${phase}: the progress line and Stop are gone`);
      await pg.click('#filelist [data-action="remove"]'); // the list keeps the stopped file until it is taken out
      await pg.setInputFiles('#file', path.join(DEV, 'x03-1904.xls'));
      const [c2, s2] = await start(pg);
      assert.ok(/\bok\b/.test(c2) && (await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download')))).join() === 'x03-1904.xlsx', `after Stop while ${phase}, the next file: ` + s2);
    }
    // choosing other files while a job runs stops it: the run ends saying so, the progress line stops changing
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', BIG);
    // the other file is chosen inside the page at the first change or frame of the reading (as a choice in the picker:
    // its files set, input and change sent), so the job is surely running then (tests/wait.cjs)
    const other = await WAIT.actWhen(pg, { files: '#file', list: [WAIT.fileOf(path.join(DEV, 'x03-1904.xls'))] }, WAIT.phaseText, ['#status', 'reading'], { ms: 60000 });
    await pg.click('#run');
    assert.ok((await other.done().catch(() => '')).includes('reading'), 'a new choice while reading: the line never said reading');
    await pg.waitForSelector('#status.err');
    assert.ok((await pg.$eval('#status', (e) => e.textContent)).includes('Stopped.'), 'a new choice stops the job');
    assert.equal(await pg.$('#xx-busy'), null, 'a new choice: the progress line is gone');
    await pg.click('#filelist [data-action="remove"]'); // the big file, first in the list
    assert.deepEqual(await pg.$$eval('#filelist .fname', (l) => l.map((x) => x.textContent.split(' · ')[0])), ['x03-1904.xls'], 'the list after taking the big file out');
    const [c3] = await start(pg);
    assert.ok(/\bok\b/.test(c3), 'the new choice converts');
    await ctx.close();
    out.push(`3,000,000 cells: longest gap between frames ${Math.round(gap)} ms over ${frames} frames, ${distinct.length} different progress lines; Stop while reading and while writing leaves no copy and the next file converts; a new choice stops the job`);
  }
  { // a web page of 1,000,000 cells with an .xls name (12 MB): the page keeps drawing frames while it is read in pieces
    // and written, the progress line counts bytes read and cells written, Stop while reading and while writing leaves no
    // copy and the next file converts; one over the limit of 3,000,000 cells is refused with the limit and the next
    // file converts
    const [ctx, pg] = await open();
    const BIG = path.join(DEV, 'fake', 'f90-big.xls'), OVER = path.join(DEV, 'fake', 'f91-over.xls'), NEXT = path.join(DEV, 'fake', 'f05-html-utf16.xls');
    await pg.setInputFiles('#file', BIG);
    await pg.evaluate(() => {
      window.xxSeen = []; window.xxGap = 0; window.xxFrames = 0;
      let last;
      const frame = (t) => { if (last !== undefined) window.xxGap = Math.max(window.xxGap, t - last); last = t; window.xxFrames++; if (!window.xxDone) requestAnimationFrame(frame); };
      requestAnimationFrame(frame);
      new MutationObserver(() => { const p = document.getElementById('xx-progress'); if (p && window.xxSeen[window.xxSeen.length - 1] !== p.textContent) window.xxSeen.push(p.textContent); }).observe(document.getElementById('options'), { subtree: true, childList: true, characterData: true });
    });
    const [cls, st] = await start(pg);
    const [gap, frames, seen] = await pg.evaluate(() => { window.xxDone = true; return [window.xxGap, window.xxFrames, window.xxSeen]; });
    assert.ok(/\bok\b/.test(cls), '1,000,000 cells: ' + st);
    const line = await pg.$eval('#output .sl-result', (e) => e.textContent);
    assert.ok(line.startsWith('f90-big.xlsx: made from a web page (an HTML table) with an .xls name') && line.includes('; 1 sheet, 1,000,000 cells with a value.'), 'the result line: ' + line);
    assert.ok(gap < 1000 && frames > 20, `1,000,000 cells: the longest gap between frames ${Math.round(gap)} ms (${frames} frames)`);
    const nums = (x) => Number(x.replace(/,/g, ''));
    const readAt = [...new Set(seen)].map((x) => /reading byte ([\d,]+) of ([\d,]+), ([\d,]+) cells so far/.exec(x)).filter(Boolean).map((m) => [nums(m[1]), nums(m[2]), nums(m[3])]);
    const size = fs.statSync(BIG).size;
    assert.ok(readAt.length >= 3 && readAt.every((x, k) => x[1] === size && x[0] <= size && (!k || (x[0] >= readAt[k - 1][0] && x[2] >= readAt[k - 1][2]))), 'reading: bytes and cells counted up to the size: ' + readAt.slice(0, 4).map((x) => x.join('/')).join(' '));
    assert.ok([...new Set(seen)].some((x) => /writing sheet 1 of 1, cell [\d,]+ of 1,000,000/.test(x)), 'writing counted: ' + [...new Set(seen)].slice(-3).join(' | '));
    for (const phase of ['reading', 'writing']) {
      await pg.goto(URL_, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', BIG);
      // the reading phase of this file lasts under a second: a watcher inside the page presses Stop on the first frame whose
      // status line names the phase (a poll from here can miss the phase when the machine is busy)
      const stop = await WAIT.pressWhen(pg, '#xx-stop', WAIT.phaseText, ['#status', phase], { ms: 120000 }); // (tests/wait.cjs)
      await pg.click('#run');
      const saidAt = await stop.done().catch(() => '');
      assert.ok(saidAt.includes(phase), `web page, Stop while ${phase}: the line never said ${phase}`);
      await pg.waitForSelector('#status.err');
      assert.ok((await pg.$eval('#status', (e) => e.textContent)).includes('Stopped. Nothing was saved'), `web page, Stop while ${phase}`);
      assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, `web page, Stop while ${phase}: no copy`);
      assert.equal(await pg.$('#xx-busy'), null, `web page, Stop while ${phase}: the progress line and Stop are gone`);
      await pg.click('#filelist [data-action="remove"]');
      await pg.setInputFiles('#file', NEXT);
      const [c2, s2] = await start(pg);
      assert.ok(/\bok\b/.test(c2) && (await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download')))).join() === 'f05-html-utf16.xlsx', `web page, after Stop while ${phase}, the next file: ` + s2);
    }
    // over the limit of cells: said with the limit, nothing saved from it, and the next file of the same run converts
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [OVER, NEXT]);
    const [c3, s3] = await start(pg);
    const said = await notes(pg);
    assert.ok(/\bok\b/.test(c3) && said.includes('f91-over.xls is a web page (an HTML table) with an .xls name; it has more than 3,000,000 cells, more than this page converts at once.'), 'over the limit: ' + s3 + ' ' + said);
    assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), ['f05-html-utf16.xlsx'], 'over the limit: the next file converts');
    await ctx.close();
    out.push(`web page of 1,000,000 cells: longest gap between frames ${Math.round(gap)} ms over ${frames} frames, ${readAt.length} counts of bytes read; Stop while reading and while writing leaves no copy and the next file converts; 3,000,100 cells refused with the limit, the next file converts`);
  }
  { // a preview of long text: 240 cells of 32,767 characters in the cells the preview shows; the page keeps drawing
    // frames (each cell's text is cut to 200 characters there, not in the copy)
    const [ctx, pg] = await open();
    await pg.setInputFiles('#file', path.join(DEV, 'h13-long-text.xls'));
    await pg.evaluate(() => { window.xxGap = 0; window.xxFrames = 0; let last; const frame = (t) => { if (last !== undefined) window.xxGap = Math.max(window.xxGap, t - last); last = t; window.xxFrames++; if (!window.xxDone) requestAnimationFrame(frame); }; requestAnimationFrame(frame); });
    const [cls, st] = await start(pg);
    await pg.waitForSelector('#output .xx-table');
    for (let k = 0; k < 20; k++) await pg.waitForTimeout(50); // a few frames after the table is up
    const [gap, frames] = await pg.evaluate(() => { window.xxDone = true; return [window.xxGap, window.xxFrames]; });
    assert.ok(/\bok\b/.test(cls), 'long text: ' + st);
    const cells = await pg.$$eval('#output .xx-table tbody td', (l) => l.map((x) => x.textContent.length));
    assert.ok(cells.length === 240 && cells.every((n) => n === 201), 'long text: 240 cells of 200 characters and …: ' + [...new Set(cells)]);
    assert.ok((await pg.$eval('#output .xx-preview p.hint', (e) => e.textContent)).includes('Text longer than 200 characters is cut here'), 'long text: the preview says it is cut');
    assert.ok(gap < 1000 && frames > 5, `long text: the longest gap between frames ${Math.round(gap)} ms (${frames} frames)`);
    await ctx.close();
    out.push(`240 cells of 32,767 characters: longest gap between frames ${Math.round(gap)} ms, each cell cut to 200 characters in the preview`);
  }
  { // axe (WCAG 2.2 AA and best practice) before choosing and with results, at 1280, 360 and 320 px, light and dark;
    // nothing to press under 24 px; no sideways scroll of the page; the wide preview says it scrolls sideways
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    let runs = 0;
    for (const [w, h] of [[1280, 800], [360, 740], [320, 640]]) {
      for (const scheme of ['light', 'dark']) {
        const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true, colorScheme: scheme } : { viewport: { width: w, height: h }, colorScheme: scheme });
        const check = async (state) => {
          await pg.evaluate(axeSrc);
          const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
          assert.deepEqual(v, [], `axe ${scheme} ${w} px ${state}: ${v.join(' | ')}`);
          const small = await pg.evaluate(() => [...document.querySelectorAll('section.tool select, section.tool button, section.tool summary, section.tool a, section.tool input:not([type=checkbox]):not([type=file])')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.width < 24 || r.height < 24); }).map((e) => e.id || e.className || e.tagName));
          assert.deepEqual(small, [], `${w} px ${state}: smaller than 24 px: ${small.join(", ")}`);
          assert.equal(await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth), 0, `${w} px ${state}: sideways scroll`);
          runs++;
        };
        await check('before a file');
        await pg.setInputFiles('#file', [path.join(DEV, 'x05-layout.xls'), path.join(DEV, 'h09-left-out.xls'), path.join(DEV, 'x06-sheets.xls')]);
        await start(pg);
        await check('with results');
        const [sw, cw, hidden] = await pg.$eval('#output .xx-scroll', (e) => [e.scrollWidth, e.clientWidth, document.querySelector('#output .xx-wide').hidden]);
        assert.equal(hidden, sw <= cw + 1, `${w} px: the sideways hint shows exactly when the table is wider (${sw} > ${cw})`);
        if (w < 1000) assert.ok(sw > cw && !hidden, `${w} px: a 6-column preview is wider than a phone and says so`);
        // every option of the sheet picker fits it as drawn (a cut option is a sheet the reader cannot tell apart)
        const tooWide = await pg.$eval('#xx-sheet', (sel) => { const ctx = document.createElement('canvas').getContext('2d'); const cs = getComputedStyle(sel); ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; const room = sel.clientWidth - 40; return [...sel.options].map((o) => [o.text, Math.ceil(ctx.measureText(o.text).width), room]).filter(([, wd, r]) => wd > r); });
        assert.deepEqual(tooWide, [], `${w} px: sheet picker options cut: ${JSON.stringify(tooWide)}`);
        await pg.setInputFiles('#file', path.join(DEV, 'h05-tabs.xls'));
        await start(pg);
        await check('refused');
        // (a web page and an XML spreadsheet with an .xls name, converted: their result lines and notes)
        await pg.setInputFiles('#file', [path.join(DEV, 'fake', 'f01-html-kinds.xls'), path.join(DEV, 'fake', 'x01-xml-types.xls')]);
        await start(pg);
        await check('web page and XML spreadsheet converted');
        await ctx.close();
      }
    }
    out.push(`axe and layout: ${runs} states at 1280/360/320 px, light and dark, 0 violations, no sideways page scroll, the wide preview says it scrolls`);
  }
  { // the page: the limit line and the facts it must say
    const html = await (await fetch(URL_)).text();
    const own = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    for (const must of ['Charts, pictures, comments and macros are not carried over', 'format and extension', 'Not tested']) assert.ok(own.includes(must), `xls-to-xlsx page: missing "${must}"`);
    assert.ok(!BANNED.test(own), 'xls-to-xlsx page: claim not backed by the tests: ' + (own.match(BANNED) || [])[0]);
    out.push('page: limit line, required facts present, no banned words');
  }
  fs.rmSync(DEV, { recursive: true, force: true });
  results.push('xls-to-xlsx: ' + out.join('; '));
}
module.exports = { xlsXlsxChecks, xlsXlsxNodeChecks, samples, BANNED };

if (require.main === module) { // alone: node tests/xls-xlsx-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await xlsXlsxChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('XLS-TO-XLSX E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('XLS-TO-XLSX E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
