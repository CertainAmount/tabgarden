// Browser checks for PDF Form Data to Excel, on the made-up forms of research/pdf-form-data-to-excel/make_samples.py
// (made into a temporary folder). Each saved copy is judged by research/pdf-form-data-to-excel/check.py (zipfile,
// ElementTree, csv; nothing shared with the page). Called from e2e.cjs (sections pdf-form-data-to-excel and
// pdf-form-data-to-excel-node), or alone on a built site: node tests/pdf-forms-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/pdf-form-data-to-excel');
const ID = 'pdf-form-data-to-excel';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)

const { samples } = require('./pdf-forms-samples.cjs');

function pdfFormsNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'pdf-forms.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/pdf-forms.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

async function pdfFormsChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(true), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pf-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f), H = (f) => path.join(DEV, 'heavy', f);
  const check = (srcs, copy, view) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--copy', copy, '--view', view, DEV, ...srcs], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 28, killSignal: 'SIGKILL' }));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval'; rounds of 50 ms, not a clock)
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs (was 2400 rounds of 50 ms)
  const listText = (pg) => pg.$eval('#pf-list', (e) => e.textContent);
  const ready = (pg) => until(pg, () => !!document.querySelector('#options .cx-err') || !!document.querySelector('#pf-list .cx-table'), 'the preview');
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saved = async (pg, f) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const preview = (pg) => pg.evaluate(() => { const t = document.querySelector('#pf-list .cx-table table'); return { head: [...t.querySelectorAll('thead th')].map((e) => e.textContent), rows: t.querySelectorAll('tbody tr').length, caption: t.querySelector('caption').textContent, cells: [...t.querySelectorAll('tbody td')].map((e) => e.textContent) }; });
  const names = Object.keys(EXP);

  { // every made-up file at once, defaults (one row per form, .xlsx): preview = the copy's first columns; 0 requests while working
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    reqs.length = 0;
    await pg.setInputFiles('#file', names.map(D)); await ready(pg);
    const pv = await preview(pg);
    const t = await listText(pg);
    for (const f of names.filter((x) => EXP[x].refuse)) assert.ok(t.includes(`Not read (its row says why): ${f}`), f + ': said as not read: ' + t.slice(0, 600));
    assert.ok(await pg.$('#pf-list a[href$="/unlock-pdf/"]'), 'the Unlock PDF link for the files with a password or no copying');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), ['pdf-form-data.xlsx'], 'one copy, its name');
    const c = check(names, await saved(pg, 'all.xlsx'), 'form');
    assert.ok(c.same && c.rows_copy === names.length && c.hyperlinks === 0 && c.formulas === 0 && c.cell_kinds.other === 0 && c.summary_sheet, JSON.stringify(c).slice(0, 2000));
    assert.deepEqual(pv.head, c.header.slice(0, pv.head.length), 'preview headings = the copy\'s');
    assert.equal(pv.rows, names.length, 'a preview row for every file chosen');
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.join(' '));
    const said = st + ' ' + await pg.$eval('#output', (e) => e.textContent);
    for (const must of ['no script of the form was run', 'whether it is valid was not checked']) assert.ok(said.includes(must), 'after saving: ' + must + ' in ' + said.slice(0, 800));
    await ctx.close();
    out.push(`${names.length} made-up files at once (${names.filter((x) => EXP[x].refuse).length} not read, each said, the Unlock PDF link shown): one .xlsx of ${c.rows_copy} rows and ${c.header.length} columns, the same as check.py, 0 links, 0 formulas, every cell text; preview headings = copy; no request but the page's own files`);
  }
  { // other choices: one row per field, CSV with and without BOM; one file's name
    const [ctx, pg] = await open(); let k = 0;
    const cases = [
      [['f01-form.pdf'], { view: 'field', out: 'csv' }, 'f01-form-form-data.csv'],
      [['f08-odd-values.pdf', 'f04-other-form.pdf'], { out: 'csv', bom: false }, 'pdf-form-data.csv'],
      [['f02-form.pdf', 'f05-flattened.pdf', 'f07-xfa-only.pdf'], { view: 'field' }, 'pdf-form-data.xlsx'],
    ];
    for (const [fs_, o, name] of cases) {
      await choose(pg, fs_.map(D));
      if (o.view) await pg.selectOption('#pf-view', o.view);
      if (o.out) await pg.selectOption('#pf-out', o.out);
      if (o.bom === false) await pg.uncheck('#pf-bom');
      await pg.waitForTimeout(50);
      const pv = await preview(pg);
      const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), fs_ + ' ' + st);
      assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [name], 'name ' + name);
      const c = check(fs_, await saved(pg, `k${k++}${path.extname(name)}`), o.view || 'form');
      assert.ok(c.same, `${fs_} ${JSON.stringify(o)}: ${JSON.stringify(c).slice(0, 1500)}`);
      assert.deepEqual(pv.head, c.header.slice(0, pv.head.length), `${fs_} ${JSON.stringify(o)}: preview follows the choices`);
      if (name.endsWith('.csv')) assert.equal(c.bom, o.bom !== false, 'BOM as chosen');
    }
    await ctx.close(); out.push(`${k} copies with other choices (one row per field, CSV with and without BOM, a flattened and an XFA-only form in one table): the same as check.py, preview follows the choices`);
  }
  { // what is said; values as text; hostile name; other types; a refused file, then a good one; a broken file with good ones; axe
    const [ctx, pg] = await open();
    await choose(pg, D('f08-odd-values.pdf'));
    const first = await pg.$eval('#pf-first', (e) => e.textContent);
    for (const must of ['shown on the page the other way from the value stored for them; the stored value is in the table: 1.', 'Check boxes with no stored value, read from how the box is shown: 1.', 'Lists with no stored value, read from the positions marked as chosen: 1.', 'Fields that share a name with another field holding a different value; the first one\'s value is used: 1.', 'Values whose text in the file is not whole', 'Form boxes on the pages that the form itself does not list, not read: 1', 'Cells longer than the 32,767 characters an Excel cell holds, cut short in the .xlsx: 1 (row 2).'])
      assert.ok(first.includes(must), 'f08 first notes: missing ' + must + ' in ' + first);
    const all = await listText(pg);
    for (const must of ['Text fields with only formatted text in the file, taken as plain text: 1.', 'Fields the form shows through a format script (dates, amounts), here as stored, which may look different from the screen: 2.', 'Drop-downs and lists that store a value the list shows as other text (Shown as, in one row per field): 1.', 'Fields without a name in the file, called (no name 1) and so on: 1.', 'Buttons left out, as they hold no value: 1.'])
      assert.ok(all.includes(must), 'f08 notes: missing ' + must + ' in ' + all);
    assert.ok(all.indexOf('Not read') < 0, 'nothing refused');
    const pv = await preview(pg);
    assert.ok(pv.cells.includes('<script>alert(1)</script> & "q"') && pv.cells.includes('=SUM(A1:A3)') && pv.cells.includes('00123') && pv.cells.includes('12345678901234567890'), 'markup, formulas, zeros and long numbers as text');
    assert.equal(await pg.$$eval('#options script, #options b, #options img', (l) => l.length), 0, 'no element made from a value');
    await pg.selectOption('#pf-out', 'csv'); await pg.waitForTimeout(50);
    const [, st] = await start(pg);
    const said = st + ' ' + await pg.$eval('#output', (e) => e.textContent);
    assert.ok(/[0-9]+ cells start with =, \+, - or @/.test(said), 'formula note after CSV: ' + said.slice(0, 600));
    await choose(pg, [D('f06-xfa-and-fields.pdf'), D('f05-flattened.pdf'), D('f07-xfa-only.pdf'), D('f11-damaged-xref.pdf'), D('f12-rc4-copy-allowed.pdf'), D('f03-form.pdf'), D('f04-other-form.pdf')]);
    const t2 = await listText(pg);
    // (2026-12-09: f07, an XFA form without AcroForm fields, is read from its XFA data: one value, so it is also one of
    // the files that lack some of the table's fields, 6 where there were 5)
    for (const must of ['f06-xfa-and-fields.pdf: also an XFA form.', 'No form fields to read in f05-flattened.pdf: the form may have been flattened', 'f07-xfa-only.pdf: an XFA form without AcroForm fields. Its values come from the form\'s XFA data as stored', 'f11-damaged-xref.pdf: cut off or damaged. Its parts were found by searching the file, so the values read may not be from its last save', 'f12-rc4-copy-allowed.pdf: encrypted, but it opens without a password and allows copying', 'Files that lack some of the table\'s fields, their cells left empty and the number in Notes: 6.'])
      assert.ok(t2.includes(must), 'notes: missing ' + must + ' in ' + t2.slice(0, 2000));
    assert.ok((await preview(pg)).head.includes('form1.first'), 'the XFA value of f07 has its column');
    // XFA forms: read from the data, compared with the AcroForm fields, or said why not
    await choose(pg, [D('x01-xfa-static.pdf'), D('x03-xfa-mixed.pdf'), D('x06-xfa-no-data.pdf'), D('x07-xfa-damaged.pdf'), D('x10-xfa-dot-names.pdf'), D('x12-xfa-over-fields.pdf')]);
    const t3 = await listText(pg), pv3 = await preview(pg);
    for (const must of ['2 files: an XFA form without AcroForm fields. Its values come from the form\'s XFA data as stored', 'Text in the XFA data beside other elements, which is not the value of one field, not read: 1 (in x01-xfa-static.pdf).', `Fields whose stored value in the file's XFA data is different (a display format, such as one for dates, can make the two look the same on the form); the table has the AcroForm value, while a program that shows the XFA form may show the other one: ${EXP['x03-xfa-mixed.pdf'].fields.filter((f) => f[5].includes('xfa-differs')).length}.`, `AcroForm fields not compared with the XFA data, as it holds no value or two values under the same name, or the field is a check box, radio button, drop-down or list whose value there needs the form's template to be told (the template is not read): ${EXP['x03-xfa-mixed.pdf'].counts.xfaUnmatched} (in x03-xfa-mixed.pdf).`, 'x06-xfa-no-data.pdf: an XFA form without AcroForm fields, and its XFA data holds no filled-in value.', 'x07-xfa-damaged.pdf: its XFA data could not be read, as its XML is damaged', 'Values in the XFA data whose name came out the same as another\'s, as an element name holds a period: 1 (in x10-xfa-dot-names.pdf).', 'x12-xfa-over-fields.pdf: its XFA data was not read, as it is over a limit this page sets: more than 16 MiB of text, 80,000 elements, elements nested more than 256 deep, 20,000 values'])
      assert.ok(t3.includes(must), 'XFA notes: missing ' + must + ' in ' + t3.slice(0, 2500));
    // (x01 and x10 are the two XFA-only files of this choice: the note says 2 files)
    assert.ok(['form1.item[2].code', 'form1.rich', 'form1.applicant.first'].every((h) => pv3.head.includes(h)) && pv3.cells.includes('B&2') && pv3.cells.includes('Mina') && pv3.head.includes('r.a.b (2)') && pv3.cells.includes('K'), 'XFA values in the preview, a name that came out twice kept, the AcroForm field of a file whose XFA data is over a limit');
    await pg.selectOption('#pf-out', 'csv'); await pg.waitForTimeout(50);
    const [cls3, st3] = await start(pg);
    { assert.ok(/\bok\b/.test(cls3), st3); const c = check(['x01-xfa-static.pdf', 'x03-xfa-mixed.pdf', 'x06-xfa-no-data.pdf', 'x07-xfa-damaged.pdf', 'x10-xfa-dot-names.pdf', 'x12-xfa-over-fields.pdf'], await saved(pg, 'xfa.csv'), 'form'); assert.ok(c.same, 'XFA forms saved: ' + JSON.stringify(c).slice(0, 1500)); }
    // a hostile name, other types, a refused file then a good one, a broken file chosen with good ones
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.pdf', mimeType: 'application/pdf', buffer: fs.readFileSync(D('f01-form.pdf')) }]);
    await ready(pg);
    assert.equal(await pg.$$eval('#options img, #output img, #filelist img', (l) => l.length), 0, 'no element from the file name');
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not a PDF by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    await choose(pg, D('r03-damaged.pdf'));
    assert.ok(/r03-damaged\.pdf could not be read as a PDF/.test(await pg.$eval('#options .cx-err', (e) => e.textContent)), 'a damaged file alone: said');
    await pg.setInputFiles('#file', D('f02-form.pdf')); await ready(pg); // (the picker adds it to the damaged one)
    assert.ok(await pg.$('#pf-list .cx-table') && (await listText(pg)).includes('Not read (its row says why): r03-damaged.pdf could not be read as a PDF'), 'after a refused file the next one opens in the same tab');
    for (const bad of ['r03-damaged.pdf', 'e01-password.pdf', 'r01-empty.pdf']) {
      await choose(pg, [D(bad), D('f01-form.pdf'), H('h-text-9mb.pdf'), D('f02-form.pdf')]);
      const pv2 = await preview(pg);
      assert.equal(pv2.rows, 4, `${bad} with good files: a row for each`);
      const txt = await listText(pg);
      assert.ok(txt.includes(`Not read (its row says why): ${bad}`) && /h-text-9mb\.pdf holds more field text than this page reads from one file \(more than 8 MiB\)/.test(txt), `${bad}: said, and the file over the limit: ${txt.slice(0, 700)}`);
      assert.ok(pv2.cells.includes('Mina') && pv2.cells.includes('Jon'), `${bad}: the good files are read`);
    }
    await choose(pg, D('f01-form.pdf')); await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with the preview and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('notes: what the copy changes or leaves out first (box shown otherwise, shown state, list positions, same name, broken text, boxes not in the form, long cell), the rest after; XFA, flattened, XFA-only read from its data, damaged cross-reference, encrypted read, files lacking fields; XFA forms read, compared, without data, damaged, saved and judged; markup, formulas, zeros and long numbers as text; formula count after CSV; hostile name; other types skipped; a damaged, password or empty file and one over 8 MiB chosen with good ones: a row each, said, the good ones read; axe 0 light/dark');
  }
  { // 300 forms, and saving 15,000 rows stopped part way
    const [ctx, pg] = await open();
    const forms = fs.readdirSync(path.join(DEV, 'heavy')).filter((f) => /^h-form-/.test(f)).sort().map(H);
    await choose(pg, forms);
    const pv = await preview(pg);
    assert.equal(pv.rows, 50, '300 forms: 50 rows shown'); assert.ok(pv.caption.includes('Rows 1 to 50 of 300'), pv.caption);
    const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    const p = await saved(pg, 'h300.xlsx');
    const rows = JSON.parse(execFileSync('python3', ['-I', '-c', 'import sys,zipfile,re\nz=zipfile.ZipFile(sys.argv[1])\nprint(len(re.findall(rb"<row ", z.read("xl/worksheets/sheet1.xml"))))', p], { encoding: 'utf8' }));
    assert.equal(rows, 301, '300 forms: 300 rows and the header in the .xlsx');
    await choose(pg, H('h-fields-15000.pdf'));
    await pg.selectOption('#pf-view', 'field'); await pg.waitForTimeout(100);
    const cdp = await ctx.newCDPSession(pg);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 });
    // Stop pressed inside the page once the saving counts a row (tests/wait.cjs: a wait from here, then a press, could
    // come after the end of the saving)
    const stopSave = await WAIT.pressWhen(pg, '#pf-save-stop', WAIT.phaseText, ['#pf-save-progress', 'row [1-9][\\d,]* of 15,000'], { what: 'Stop while saving' });
    await pg.click('#run');
    const saveLine = await stopSave.done();
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const st2 = await pg.$eval('#status', (e) => e.textContent);
    assert.ok(/Saving stopped; nothing was saved\./.test(st2) && !(await pg.$('#output a.dl')), 'Stop while saving: ' + st2);
    assert.ok(/^Saving: row [\d,]+ of 15,000$/.test(saveLine), 'saving line: ' + saveLine);
    await ctx.close();
    out.push('300 forms: 50 rows previewed, all 300 saved; saving 15,000 rows (one row per field, the tab slowed 20 times) counted the rows and Stop ended it without a file');
  }
  { // keyboard only: picker, the choices, Start, then the download
    const [ctx, pg] = await open();
    const queue = []; pg.on('filechooser', (c) => queue.push(c));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter'); for (let k = 0; !queue.length && k < 200; k++) await pg.waitForTimeout(50);
    await queue.shift().setFiles([D('f01-form.pdf'), D('f02-form.pdf')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
    assert.ok(tabs < 40 && ['pf-view', 'pf-out', 'pf-bom'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, the three choices, Start, download');
  }
  { // 360, 320 and 1280 px: no sideways page scroll with the preview and after the run
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, [D('f01-form.pdf'), D('f02-form.pdf'), D('f04-other-form.pdf')]);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the preview`);
      assert.ok(await pg.$eval('#pf-scroll', (e) => !e.hidden && /scroll it sideways to see all 19 columns shown/.test(e.textContent)), `${w} px: the sideways-scroll line is shown`);
      assert.equal(await pg.$eval('#pf-scroll', (e) => !e.hidden), await pg.$eval('#pf-list .cx-table', (e) => e.scrollWidth > e.clientWidth + 1), `${w} px: the line is shown exactly when the table is wider than its box`);
      const cut = await pg.$$eval('#options select', (l) => { const c = document.createElement('canvas').getContext('2d'); const out = []; for (const s of l) { const cs = getComputedStyle(s); c.font = cs.font; for (const o of s.options) { const need = c.measureText(o.text).width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 20; if (need > s.clientWidth) out.push(`${s.id}: ${o.text} (${Math.round(need)} > ${s.clientWidth})`); } } return out; });
      assert.deepEqual(cut, [], `${w} px: selects shown whole: ${cut.join('; ')}`);
      { const box = await pg.$eval('#pf-bom', (e) => { const r = e.getBoundingClientRect(); return [r.width, r.height]; }); assert.ok(box[0] >= 24 && box[1] >= 24, `${w} px: the byte-order-mark box is ${box.join(' x ')} px (at least 24)`); }
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways page scroll with the preview and the result; the table scrolls in its box and says so when wider; selects shown whole');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Reads the fillable fields (AcroForm) as stored in each file, and the filled-in data of an XFA form without AcroForm fields. A flattened form or a scan has no fields to read; its row says so.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Free, no sign-up', 'XFA', 'flattened', 'Not tested', 'W-9', '500 of 500', '460 of 460', '763 of 763', 'IRS Forms W-9 and W-4', '256 deep', 'reportlab', 'pypdf', '8 MiB', 'Stop', 'as stored', 'One row per form', 'One row per field'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|perfect|clean)\b/i;
    assert.ok(!banned.test(own), `${ID} page: claim not backed by the tests: ` + (own.match(banned) || [])[0]);
    out.push('page: limit line, required facts (XFA, flattened, the measured agreement, what was not tested), no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { pdfFormsChecks, pdfFormsNodeChecks, samples };

if (require.main === module) { // alone: node tests/pdf-forms-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await pdfFormsChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('PDF FORMS E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('PDF FORMS E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
