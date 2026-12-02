// Browser checks for XLS to XLSX, on the test workbooks of research/xls-to-xlsx (made into a temporary folder by
// make_hostile.mjs, with the xlwt files of improve/data/2026-12-02-xls-xlsx/dev). Each saved copy is read back in
// Node with the engine's .xlsx reader and compared cell by cell with what the engine's .xls reader gives for the
// original, and its ZIP is read by Python's zipfile (every CRC). Called from e2e.cjs (xlsXlsxChecks,
// xlsXlsxNodeChecks), or alone on a built site: node tests/xls-xlsx-e2e.cjs [dist folder]
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/xls-to-xlsx');

function samples() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xx-e2e-'));
  execFileSync(process.execPath, [path.join(RES, 'make_hostile.mjs'), dir], { stdio: 'ignore' });
  return dir;
}

function xlsXlsxNodeChecks({ results }) {
  for (const [what, file] of [['site', path.join(__dirname, 'xls-xlsx.mjs')], ['engine', path.join(ROOT, '../engines/sheet-read/tests/run.mjs')]]) {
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
  const X = ['x01-values.xls', 'x02-dates.xls', 'x03-1904.xls', 'x04-formulas.xls', 'x05-layout.xls', 'x06-sheets.xls', 'h09-left-out.xls'];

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
    const said = await notes(pg);
    for (const must of ['h09-left-out.xls: 2 formulas were saved as their values', 'it refers to another workbook (1)', 'it uses a macro or an Excel 4.0 macro function (1)', 'not in the copy: 1 chart sheet', 'not in the copy: 1 picture, 1 comment', '1 conditional formatting rule', '1 data validation rule', '1 hyperlink stored in a form this page does not read was left out', '1 hyperlink was left out: its address is not a web, mail, file or relative address (such as javascript:)', 'sheet names changed to ones an .xlsx allows: “Data/2024” → “Data_2024”', 'every sheet was hidden; “Data_2024” is shown', 'Save As there', 'counts dates from 1904', 'Keep the .xls file until you have opened the copy']) assert.ok(said.includes(must), `notes: missing "${must}" in ${said}`);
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
  { // refused files: a sentence each, the good file still converted; all refused: an error naming each
    const [ctx, pg] = await open();
    const H = ['h01-password.xls', 'h02-excel95.xls', 'h03-web-page.xls', 'h04-xml-2003.xls', 'h05-tabs.xls', 'h06-empty.xls', 'h07-really-xlsx.xls', 'h08-cut.xls'];
    await pg.setInputFiles('#file', [...H, 'x03-1904.xls'].map((f) => path.join(DEV, f)));
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), 'refused and one good: ' + st);
    assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), ['x03-1904.xlsx'], 'only the good one');
    const said = await notes(pg);
    const WANT = { 'h01-password.xls': 'is protected with a password to open', 'h02-excel95.xls': 'is an Excel 5.0/95 workbook, which this page does not read', 'h03-web-page.xls': 'has an .xls name but is a web page (an HTML table), not an Excel workbook. This is why Excel says that the file format and extension do not match', 'h04-xml-2003.xls': 'has an .xls name but is an Excel 2003 XML spreadsheet', 'h05-tabs.xls': 'has an .xls name but is plain text with tab-separated columns', 'h06-empty.xls': 'is empty', 'h07-really-xlsx.xls': 'is already an Excel workbook of the newer kind (.xlsx)', 'h08-cut.xls': 'could not be read; it may be damaged or cut off' };
    for (const [f, w] of Object.entries(WANT)) assert.ok(said.includes(`${f} ${w}`), `${f}: "${w}" not in ${said}`);
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', path.join(DEV, 'h03-web-page.xls'));
    const [cls2, st2] = await start(pg);
    assert.ok(/\berr\b/.test(cls2) && st2.includes('h03-web-page.xls has an .xls name but is a web page'), 'all refused: ' + st2);
    assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, 'no copy');
    await ctx.close();
    out.push(`${H.length} refused files said by name and kind, the good one converted; a web page alone ends in an error naming it`);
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
      await pg.click('#run');
      for (let k = 0; k < 1200 && !((await pg.$eval('#status', (e) => e.textContent)).includes(phase)); k++) await pg.waitForTimeout(50);
      assert.ok((await pg.$eval('#status', (e) => e.textContent)).includes(phase), `Stop while ${phase}: the line never said ${phase}`);
      await pg.click('#xx-stop');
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
    await pg.click('#run');
    for (let k = 0; k < 1200 && !((await pg.$eval('#status', (e) => e.textContent)).includes('reading')); k++) await pg.waitForTimeout(50);
    await pg.setInputFiles('#file', path.join(DEV, 'x03-1904.xls'));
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
        await pg.setInputFiles('#file', path.join(DEV, 'h03-web-page.xls'));
        await start(pg);
        await check('refused');
        await ctx.close();
      }
    }
    out.push(`axe and layout: ${runs} states at 1280/360/320 px, light and dark, 0 violations, no sideways page scroll, the wide preview says it scrolls`);
  }
  { // the page: the limit line and the facts it must say
    const html = await (await fetch(URL_)).text();
    const own = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    for (const must of ['Charts, pictures, comments and macros are not carried over', 'format and extension', 'Not tested']) assert.ok(own.includes(must), `xls-to-xlsx page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|perfect|guarantee[ds]?|lossless|exactly the same)\b/i;
    assert.ok(!banned.test(own), 'xls-to-xlsx page: claim not backed by the tests: ' + (own.match(banned) || [])[0]);
    out.push('page: limit line, required facts present, no banned words');
  }
  fs.rmSync(DEV, { recursive: true, force: true });
  results.push('xls-to-xlsx: ' + out.join('; '));
}
module.exports = { xlsXlsxChecks, xlsXlsxNodeChecks, samples };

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
