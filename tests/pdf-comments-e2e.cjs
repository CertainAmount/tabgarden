// Browser checks for PDF Comments to Excel, on the test PDFs of research/pdf-comments-to-excel/make_samples.py (made
// into a temporary folder). Each saved copy is judged by research/pdf-comments-to-excel/check.py (zipfile, ElementTree,
// csv; nothing shared with the page). Called from e2e.cjs (sections pdf-comments and pdf-comments-node), or alone on a
// built site: node tests/pdf-comments-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/pdf-comments-to-excel');
const ID = 'pdf-comments-to-excel';
const REFUSE = { empty: /is empty \(0 bytes\)/, 'not-pdf': /does not start like a PDF/, encrypted: /is encrypted \(it has a password/ };
const KNOWN = /s02-lines\.pdf No\. 2 Highlighted text: expected 'e-mail', copy 'email'/; // the one known miss (tests/pdf-comments.mjs)

function samples(big, heavy, notes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pc-e2e-'));
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir, ...(big ? ['--big', String(big)] : []), ...(heavy ? ['--heavy'] : []), ...(notes ? ['--notes'] : [])], { stdio: 'ignore' });
  return dir;
}

function pdfCommentsNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'pdf-comments.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/pdf-comments.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

async function pdfCommentsChecks({ browser, base, results, external, errors, axeJs }) {
  const { elapsed } = await import('./timing.mjs');
  const DEV = samples(20000, true, true), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pc-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const check = (srcs, copy, view = 'flat') => {
    const c = JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--copy', copy, '--view', view, DEV, ...srcs], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 28, killSignal: 'SIGKILL' }));
    c.real = c.differences.filter((d) => !KNOWN.test(d));
    return c;
  };
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const listText = (pg) => pg.$eval('#pc-list', (e) => e.textContent);
  const ready = (pg) => until(pg, () => !!document.querySelector('#options .cx-err') || !!document.querySelector('#pc-list .cx-table') || !!document.querySelector('#pc-list .cx-err'), 'the preview');
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saved = async (pg, f) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const preview = (pg) => pg.evaluate(() => { const t = document.querySelector('#pc-list .cx-table table'); return { head: [...t.querySelectorAll('thead th')].map((e) => e.textContent), rows: t.querySelectorAll('tbody tr').length, caption: t.querySelector('caption').textContent }; });
  const changed = (pg) => pg.waitForTimeout(30);
  const D = (f) => path.join(DEV, f);

  { // every test file with the defaults (.xlsx, page order); preview = the copy's columns; refusals in words; 0 requests
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    let copies = 0, refused = 0, none = 0, rows = 0;
    for (const [f, x] of Object.entries(EXP).filter(([f]) => !f.startsWith('big-'))) { // (not the heavy/ files)
      await pg.goto(URL_, { waitUntil: 'networkidle' }); reqs.length = 0;
      await pg.setInputFiles('#file', D(f)); await ready(pg);
      if (x.refuse) {
        assert.ok(REFUSE[x.refuse].test(await pg.$eval('#options .cx-err', (e) => e.textContent)), f + ': refused when chosen: ' + await pg.$eval('#options', (e) => e.textContent));
        const [cls, st] = await start(pg);
        assert.ok(/\berr\b/.test(cls) && REFUSE[x.refuse].test(st) && st.includes(f), `${f}: ${st}`);
        if (x.refuse === 'encrypted') assert.ok(await pg.$('#output a[href$="/unlock-pdf/"]'), f + ': the Unlock PDF link');
        assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, f + ': no copy'); refused++; continue;
      }
      if (!x.rows.length) {
        assert.ok((await listText(pg)).includes('This PDF has no comments.'), f + ': no comments said');
        const [cls, st] = await start(pg);
        assert.ok(/\berr\b/.test(cls) && st.includes('No comments in ' + f), `${f}: ${st}`); none++; continue;
      }
      const pv = await preview(pg);
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), `${f}: ${st}`);
      const name = f.replace(/\.pdf$/, '-comments.xlsx');
      assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [name], f + ': one copy');
      const c = check([f], await saved(pg, name));
      assert.ok(!c.real.length && c.rows_copy === c.rows_expected && c.hyperlinks === 0 && c.formulas === 0 && c.cell_kinds.other === 0 && c.summary_sheet, `${f}: ${JSON.stringify(c).slice(0, 1500)}`);
      assert.deepEqual(pv.head, c.header, f + ': preview headings = the copy\'s');
      assert.equal(pv.rows, Math.min(50, c.rows_copy), f + ': preview rows');
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/vendor\/pdfjs\/cmaps\//.test(u)), [], f + ': requests while working: ' + reqs.join(' '));
      rows += c.rows_copy; copies++;
    }
    await ctx.close();
    out.push(`${copies} PDFs as .xlsx with the defaults: ${rows} rows, the same as check.py but the one known miss, 0 hyperlinks, 0 formulas, preview headings = copy; ${none} without comments said in words; ${refused} refused in words (encrypted with the Unlock PDF link); 0 requests`);
  }
  { // other choices: CSV with and without BOM, replies under their comment; several files
    const [ctx, pg] = await open(); let k = 0;
    const cases = [
      [['s01-kinds.pdf'], { out: 'csv', view: 'thread' }, '.csv'],
      [['s07-odd.pdf'], { out: 'csv', bom: false }, '.csv'],
      [['s01-kinds.pdf', 's03-columns.pdf', 's07-odd.pdf'], { view: 'thread' }, '.xlsx'],
    ];
    for (const [fs_, o, suffix] of cases) {
      await choose(pg, fs_.map(D));
      if (o.out) await pg.selectOption('#pc-out', o.out);
      if (o.view) await pg.selectOption('#pc-view', o.view);
      if (o.bom === false) await pg.uncheck('#pc-bom');
      await changed(pg);
      const pv = await preview(pg);
      const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), fs_ + ' ' + st);
      const name = fs_.length > 1 ? 'pdf-comments' + suffix : fs_[0].replace(/\.pdf$/, '-comments' + suffix);
      assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [name], 'name ' + name);
      const c = check(fs_, await saved(pg, 'k' + k++ + suffix), o.view || 'flat');
      assert.ok(!c.real.length && c.rows_copy === c.rows_expected, `${fs_} ${JSON.stringify(o)}: ${JSON.stringify(c).slice(0, 1500)}`);
      assert.deepEqual(pv.head, c.header, `${fs_} ${JSON.stringify(o)}: preview follows the choices`);
      if (suffix === '.csv') assert.equal(c.bom, o.bom !== false, 'BOM as chosen');
      if (fs_.length > 1) assert.equal(c.header[0], 'File', 'File column first');
    }
    await ctx.close(); out.push(`${k} copies with other choices (CSV with/without BOM, replies under their comment, three files in one table with File first): same as check.py, preview follows the choices`);
  }
  { // notes (.md and .txt) and Copy highlights: the page's own copies judged by notes_check.py against the page's .xlsx
    const [ctx, pg] = await open({ permissions: ['clipboard-read', 'clipboard-write'] });
    const N = (f) => path.join(DEV, 'notes', f);
    const notesShown = (pg_) => until(pg_, () => !!document.querySelector('#pc-notes') || !!document.querySelector('#pc-list .cx-err'), 'the notes');
    const notesCheck = (names, files) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'notes_check.py'), '--xlsx', files.xlsx, '--md', files.md, '--txt', files.txt, ...names], { encoding: 'utf8', maxBuffer: 1 << 28 }));
    let k = 0;
    const NEXP = JSON.parse(fs.readFileSync(N('expected.json'), 'utf8'));
    for (const [names, stem] of [[['s12-notes.pdf'], 's12-notes'], [['s12-notes.pdf', 's13-shapes-only.pdf'], 'pdf'], [['s01-kinds.pdf', 's03-columns.pdf', 's07-odd.pdf'], 'pdf'], [['s14-layouts.pdf'], 's14-layouts']]) {
      await choose(pg, names.map((f) => (EXP[f] ? D(f) : N(f))));
      const files = {};
      for (const [out, ext] of [['md', 'md'], ['txt', 'txt'], ['xlsx', 'xlsx']]) {
        await pg.selectOption('#pc-out', out);
        if (out !== 'xlsx') {
          await notesShown(pg);
          assert.deepEqual(await pg.evaluate(() => ['pc-view-label', 'pc-bom-label'].map((id) => document.getElementById(id).hidden)), [true, true], names + ' ' + out + ': Replies and the byte order mark hidden');
          assert.equal(await pg.$$eval('#pc-list .cx-table', (l) => l.length), 0, names + ': no table under the notes');
          assert.equal(await pg.$eval('#pc-notes', (e) => e.closest('[data-result-preview]').dataset.resultPreview), 'text', 'the notes are marked as the result preview');
          // the sentences above the notes (the notes themselves carry each mark's own Note: lines, judged by notes_check.py)
          const said = await pg.$eval('#pc-list', (e) => [...e.children].filter((k) => !k.classList.contains('pc-notes')).map((k) => k.textContent).join(' '));
          assert.ok(said.length > 0 && !/Status column|not as rows|Highlighted text left empty|\(Reply to/.test(said), names + ' ' + out + ': no sentence of the table\'s columns and rows: ' + said.slice(0, 600));
        } else {
          await until(pg, () => !!document.querySelector('#pc-list .cx-table'), 'the table again');
          assert.deepEqual(await pg.evaluate(() => ['pc-view-label', 'pc-bom-label'].map((id) => document.getElementById(id).hidden)), [false, false], 'Replies and the byte order mark back with the table');
        }
        const shown = out === 'xlsx' ? '' : await pg.$eval('#pc-notes', (e) => e.textContent);
        const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), names + ' ' + out + ': ' + st);
        const name = out === 'xlsx' ? (names.length === 1 ? stem + '-comments.xlsx' : 'pdf-comments.xlsx') : `${stem}-highlights.${ext}`;
        assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [name], 'name ' + name);
        files[ext] = await saved(pg, `n${k++}-${name}`);
        if (out !== 'xlsx') {
          const text = fs.readFileSync(files[ext], 'utf8');
          if (text.length > 20000) assert.ok(shown.endsWith('…') && text.startsWith(shown.slice(0, -1)) && shown.length <= 20001, names + ' ' + out + ': the preview is the start of the saved notes');
          else assert.equal(shown, text, names + ' ' + out + ': the preview is the saved notes');
          // the title, then at once the first page's passages; what is left out at the end (2026-12-17)
          assert.ok(text.startsWith(out === 'md' ? '# ' + names[0] + '\n\n## Page ' : names[0] + '\n\nPage '), names + ' ' + out + ': the title, then the first page: ' + JSON.stringify(text.slice(0, 120)));
          // Copy highlights: the same text on the clipboard, said with its count
          await pg.click('#pc-copy');
          await until(pg, () => !!document.getElementById('pc-copied').textContent, 'the copy sentence');
          const copiedSaid = await pg.$eval('#pc-copied', (e) => e.textContent);
          assert.ok(new RegExp('^Copied [\\d,]+ entr(y|ies) as ' + (out === 'md' ? 'Markdown' : 'plain text')).test(copiedSaid), 'copy said: ' + copiedSaid);
          assert.equal(await pg.evaluate(() => navigator.clipboard.readText()), text, names + ' ' + out + ': the clipboard holds the saved notes');
        }
      }
      const c = notesCheck(names, files);
      assert.ok(c.same, `${names} notes made by the page: ${JSON.stringify(c).slice(0, 2000)}`);
      for (const f of names) if (NEXP[f] && Object.keys(NEXP[f].notes_order).length) assert.deepEqual(c.order[f], Object.fromEntries(Object.entries(NEXP[f].notes_order).map(([p_, l]) => [p_, l.map((x) => x.slice(0, 60))])), f + ': the reading order of the notes made by the page');
      if (names[0] === 's12-notes.pdf' && names.length === 1) {
        await pg.selectOption('#pc-out', 'md'); await notesShown(pg);
        const first = await pg.$eval('#pc-first', (e) => e.textContent);
        for (const must of ['Marks on text with no text under them and no comment, not in the notes (a scan, a picture, or a blank part of the page): 2.', 'Notes, replies, shapes, stamps and drawings without typed text, not in the notes: 3.', 'kept as printed (as in con-tinue)'])
          assert.ok(first.includes(must), 's12 notes: said first: missing ' + must + ' in ' + first);
        assert.ok(!first.includes('a hyphen was taken out'), 's12 notes: the table\'s hyphen sentence is not said for the notes');
        const rest = await listText(pg);
        assert.ok(rest.includes('Pages with more than one column, whose marks are listed down the left column first: 1.') && rest.includes('Marks over the same text in the same place as another mark, each listed: 1.'), 's12 notes: columns and repeated marks said');
        assert.ok(rest.includes('s12-notes.pdf: 15 marked passages and 3 other comments go into the notes, page by page.'), 's12 notes: summary ' + rest.slice(0, 300));
        assert.deepEqual(c.order['s12-notes.pdf']['2'], ['A title line that runs across both of the columns on this pa', 'Left 2 holds the words of the first column', 'Left 8 holds the words of the first column', 'Right 1 holds the words of the other one'], 's12 page 2: the title, then the left column, then the right');
        assert.equal(await pg.$$eval('#options script, #options b, #options div div div', (l) => l.length), 0, 'no element made from the notes');
      }
    }
    // the notes' sentences: the count and the pages whose order to check in view, the rest folded (closed) under them
    { await choose(pg, N('s14-layouts.pdf')); await pg.selectOption('#pc-out', 'md'); await notesShown(pg);
      const v = await pg.evaluate(() => ({ kids: [...document.getElementById('pc-list').children].map((e) => e.id || e.className), check: [...document.querySelectorAll('#pc-list > .pc-check')].map((e) => e.textContent), open: document.getElementById('pc-more').open, more: document.querySelector('#pc-more summary').textContent }));
      assert.deepEqual(v.kids.slice(0, 3), ['pc-summary', 'hint pc-check', 'pc-more'], 'notes: the summary, the order to check, the rest folded: ' + v.kids);
      assert.deepEqual(v.check, ['Pages read from top to bottom that may have columns (check their order): 10.'], 'notes: the pages whose order to check, in view');
      assert.ok(!v.open && /^More about these notes \(\d+\)$/.test(v.more), 'notes: the other sentences folded: ' + v.more); }
    // two files of one name (the second from another folder): (file 1) and (file 2) in the notes on the screen, in what
    // is said and in the saved notes
    { const twin = path.join(tmp, 'twin'); fs.mkdirSync(twin, { recursive: true }); fs.copyFileSync(N('s12-notes.pdf'), path.join(twin, 's12-notes.pdf'));
      await choose(pg, [N('s12-notes.pdf'), path.join(twin, 's12-notes.pdf')]);
      await pg.selectOption('#pc-out', 'txt'); await notesShown(pg);
      const shown = await pg.$eval('#pc-notes', (e) => e.textContent), said = await listText(pg);
      assert.ok(shown.startsWith('s12-notes.pdf (file 1)\n') && shown.includes('\ns12-notes.pdf (file 2)\n'), 'two files of one name on the screen: ' + shown.slice(0, 200));
      assert.ok(said.includes('s12-notes.pdf (file 1): ') && said.includes('s12-notes.pdf (file 2): '), 'two files of one name in what is said: ' + said.slice(0, 600));
      const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), 'two files of one name, Start: ' + st);
      const text = fs.readFileSync(await saved(pg, `n${k++}-twins.txt`), 'utf8');
      assert.equal(text, shown, 'two files of one name: the saved notes are those shown'); }
    // drawings only: nothing to put in notes, said on the screen, by Start and by Copy highlights
    await choose(pg, N('s13-shapes-only.pdf'));
    await pg.selectOption('#pc-out', 'md'); await notesShown(pg);
    const none = 'Nothing to put in notes: s13-shapes-only.pdf has no highlighted text and no typed comments.';
    assert.ok((await listText(pg)).includes(none), 's13: said on the screen');
    assert.ok(!(await pg.$('#pc-summary')) && (await pg.$eval('#pc-list', (e) => e.firstElementChild.textContent)) === none, 's13: said first, in place of a count of nothing');
    await pg.click('#pc-copy'); await until(pg, () => !!document.getElementById('pc-copied').textContent, 'the copy sentence');
    assert.equal(await pg.$eval('#pc-copied', (e) => e.textContent), none, 's13: said by Copy highlights');
    { const [cls, st] = await start(pg); assert.ok(/\berr\b/.test(cls) && st.includes(none) && !(await pg.$('#output a.dl')), 's13 Start: ' + st); }
    // other files chosen while the notes are shown: no notes, sentence or link of the files before stays
    await choose(pg, D('s01-kinds.pdf'));
    assert.deepEqual(await pg.evaluate(() => [!!document.getElementById('pc-notes'), document.getElementById('pc-copied').textContent, document.getElementById('pc-out').value]), [false, '', 'xlsx'], 'other files: the table with the defaults');
    await ctx.close();
    out.push(`notes: ${k} copies made by the page (.md, .txt and .xlsx of 4 sets of files): notes_check.py same; preview = saved notes; Copy highlights puts the saved text on the clipboard; s12 said first, columns order, drawings only said three ways; other files reset`);
  }
  { // what is said: what the copy leaves out first, then the rest; markup as text; hostile name; other types skipped; axe
    const [ctx, pg] = await open();
    await choose(pg, D('s01-kinds.pdf'));
    assert.equal(await pg.$('#pc-first'), null, 's01: nothing left out, no first notes');
    assert.equal(await pg.$eval('#pc-summary', (e) => e.textContent), 's01-kinds.pdf: 14 comments and replies (1 reply), 4 marks on text, 1 with a status, by 2 authors.', 'summary');
    let t = await listText(pg);
    for (const must of ['Status changes (such as Accepted or Rejected), shown in the Status column of the comment they belong to, not as rows: 2.', 'Popup windows, which show a comment\'s text and are not comments of their own: 1.', 'Links on the pages, not listed: 1.', 'Form fields, not listed: 1.'])
      assert.ok(t.includes(must), 's01 notes: missing ' + must + ' in ' + t);
    assert.deepEqual((await preview(pg)).head, ['No.', 'Page', 'Type', 'Author', 'Modified (as stored)', 'Modified (UTC)', 'Created (as stored)', 'Comment', 'Highlighted text', 'Reply to (No.)', 'Level', 'Status', 'Color', 'Fill color', 'Attached file', 'Position (pt from top left)', 'Notes'], 'column order');
    let [cls, st] = await start(pg);
    { const said = st + ' ' + await pg.$eval('#output', (e) => e.textContent); assert.ok(said.includes('Highlighted text is the text of the page under each highlight'), 'what Highlighted text means is said after saving: ' + said); }
    await choose(pg, D('s06-scan.pdf'));
    assert.equal(await pg.$eval('#pc-list', (e) => e.firstElementChild.id), 'pc-first', 's06: what is left out comes first');
    t = await pg.$eval('#pc-first', (e) => e.textContent);
    for (const must of ['Marks on pages with no text to read (a scan or a picture without a text layer), Highlighted text left empty: 1.', 'Marks with no text of the page under them, Highlighted text left empty: 1.', 'Marks partly over no text, so their highlighted text may be incomplete: 1.'])
      assert.ok(t.includes(must), 's06 first notes: missing ' + must + ' in ' + t);
    [cls, st] = await start(pg);
    { const c = check(['s06-scan.pdf'], await saved(pg, 's06.xlsx')); assert.ok(c.same, 's06 copy: Notes say why the cells are empty ' + JSON.stringify(c).slice(0, 800)); }
    await choose(pg, D('s02-lines.pdf'));
    assert.ok((await pg.$eval('#pc-first', (e) => e.textContent)).includes('a hyphen was taken out to join the word: 3. Check words such as e-mail.'), 's02: hyphen note first');
    await choose(pg, D('s07-odd.pdf'));
    t = await listText(pg);
    for (const must of ['Annotations grouped with another one (their note is that one\'s, so Comment is empty): 1.', 'Annotations the file marks as hidden, listed and noted: 1.', 'Replies to an annotation that is not in the file (Reply to empty): 1.', 'Replies that pointed at each other in a loop; the first of each loop is listed as a comment of its own: 1.', 'Comments with only formatted text (RC), taken as plain text: 1.', 'Comments with no author name in the file: 1.', 'Dates without a time zone, kept as written (not turned into your time): 2.', 'Dates that could not be read, kept as written: 1.', 'Cells longer than the 32,767 characters an Excel cell holds, cut short in the .xlsx: 1 (row 15).'])
      assert.ok(t.includes(must), 's07 notes: missing ' + must + ' in ' + t);
    const cells = await pg.$$eval('#pc-list td', (l) => l.map((e) => e.textContent));
    assert.ok(cells.includes('<script>alert(1)</script> & "q"') && cells.includes('=SUM(A1:A3)') && cells.includes('한글의견'), 'markup and formulas as text; Hangul under a mark');
    assert.equal(await pg.$$eval('#options script, #options b, #options img', (l) => l.length), 0, 'no element made from a value');
    await pg.selectOption('#pc-out', 'csv'); await changed(pg);
    [cls, st] = await start(pg);
    const said = st + ' ' + await pg.$eval('#output', (e) => e.textContent);
    assert.ok(/\bok\b/.test(cls) && /1 cells start with =, \+, - or @/.test(said), 'formula note after CSV: ' + said);
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.pdf', mimeType: 'application/pdf', buffer: fs.readFileSync(D('s01-kinds.pdf')) }]);
    await ready(pg);
    assert.equal(await pg.$$eval('#options img, #output img, #filelist img', (l) => l.length), 0, 'no element from the file name');
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not a PDF by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    // a refused file, then a good one in the same tab
    await pg.setInputFiles('#file', D('r02-not-pdf.pdf')); await ready(pg);
    await pg.setInputFiles('#file', D('s03-columns.pdf')); await ready(pg);
    assert.ok(await pg.$('#pc-list .cx-table'), 'after a refused file the next one opens in the same tab');
    await choose(pg, D('s01-kinds.pdf')); await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with the preview and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('notes: what the copy leaves out first (no text layer, no text under, partly, hyphen), status changes, popups, links, fields, group, hidden, missing parent, loop, rich text, no author, dates, long cell; formula note; markup, formulas and Hangul as text; hostile name; other types skipped; a refused file then a good one in one tab; axe 0 light/dark');
  }
  { // 20,000 marks: preview of 50 rows, the copy holds all
    const [ctx, pg] = await open();
    const src = D('big-20000.pdf');
    const tp = Math.round((await elapsed(() => choose(pg, src))).ms);
    const pv = await preview(pg);
    assert.equal(pv.rows, 50, 'big: 50 rows in the preview'); assert.ok(pv.caption.includes('Rows 1 to 50 of 20,000'), pv.caption);
    const { value: [cls, st], ms: tsMs } = await elapsed(() => start(pg)); const ts = Math.round(tsMs);
    assert.ok(/\bok\b/.test(cls), st);
    const c = check(['big-20000.pdf'], await saved(pg, 'big.xlsx'));
    assert.ok(c.same && c.rows_copy === 20000, 'big: ' + JSON.stringify(c).slice(0, 500));
    await ctx.close(); out.push(`20,000 marks on 100 pages (${(fs.statSync(src).size / 1048576).toFixed(1)} MiB): read and previewed in ${tp} ms, .xlsx in ${ts} ms, all rows the same as check.py`);
  }
  { // heavy files (make_samples.py --heavy): the page keeps drawing, says how far it is, can be stopped, refuses what it
    // cannot read in words and goes on with the other files
    const H = (f) => path.join(DEV, 'heavy', f);
    const [ctx, pg] = await open();
    const said = (sel) => pg.$eval(sel, (e) => e.textContent);
    // A, C: a looping page tree and comment text over the limit are left out; the good file chosen with them is read
    for (const [bad, why] of [['h-tree-loop.pdf', /Left out: h-tree-loop\.pdf could not be read as a PDF/], ['h-text-9mb.pdf', /Left out: h-text-9mb\.pdf holds more comment text than this page reads from one file \(more than 8 MiB of comments, authors and formatted text\)/], ['h-text-9mb-indirect.pdf', /Left out: h-text-9mb-indirect\.pdf holds more comment text/]]) {
      await choose(pg, [H(bad), D('s01-kinds.pdf')]);
      assert.ok(await pg.$('#pc-list .cx-table'), bad + ' + a good file: the good one is read');
      assert.ok(why.test(await listText(pg)), bad + ': said: ' + (await listText(pg)).slice(0, 400));
    }
    // B: the longest gap between two frames while reading (requestAnimationFrame), with a generous limit
    const gaps = {};
    for (const f of ['h-quads-100k.pdf', 'h-letters-1900k.pdf']) {
      await pg.goto(URL_, { waitUntil: 'networkidle' });
      await pg.evaluate(() => { window.__gap = 0; let last = performance.now(); const tick = (t) => { window.__gap = Math.max(window.__gap, t - last); last = t; if (!window.__stopGap) requestAnimationFrame(tick); }; window.__stopGap = false; requestAnimationFrame(tick); });
      await pg.setInputFiles('#file', H(f)); await ready(pg);
      gaps[f] = Math.round(await pg.evaluate(() => { window.__stopGap = true; return window.__gap; }));
      assert.ok(gaps[f] < 1000, `${f}: the page did not draw for ${gaps[f]} ms while reading`);
    }
    // E: one text instruction past 2,000,000 letters: said first, as cut (not as a scan)
    await choose(pg, H('h-letters-2500k.pdf'));
    { const t = await said('#pc-first'); assert.ok(/Pages with more than 2,000,000 letters, cut there when looking for highlighted text: 1\./.test(t) && /Marks on pages of more than 2,000,000 letters, where only the first 2,000,000 were searched for their text: 1\./.test(t) && !/scan/.test(t), 'cut page said: ' + t); }
    // (2) progress: while 300 pages are read, the line names the page and keeps changing (the page made 10 times slower,
    // as on a slow phone, so the reading lasts long enough to watch)
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    const slow = await ctx.newCDPSession(pg);
    await slow.send('Emulation.setCPUThrottlingRate', { rate: 10 });
    // each new text of the line, with the page's own time it appeared (taken in the page, so the test's polling does not
    // set the gaps)
    await pg.evaluate(() => { window.__lines = []; let last = ''; new MutationObserver(() => { const t = document.getElementById('pc-progress')?.textContent || ''; if (t && t !== last) { last = t; window.__lines.push([t, performance.now()]); } }).observe(document.getElementById('options'), { subtree: true, childList: true, characterData: true }); });
    await pg.setInputFiles('#file', H('h-300-pages.pdf'));
    await until(pg, () => !!document.querySelector('#pc-list .cx-table'), 'the 300 pages read');
    const lines300 = await pg.evaluate(() => window.__lines);
    const seen = lines300.map((x) => x[0]), at = lines300.map((x) => x[1]);
    await slow.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const still = Math.round(at.slice(1).reduce((m, t, k) => Math.max(m, t - at[k]), 0));
    const paged = seen.filter((x) => /^h-300-pages\.pdf \(file 1 of 1\): page \d+ of 300/.test(x));
    assert.ok(paged.length >= 5 && seen.every((x) => /^h-300-pages\.pdf \(file 1 of 1\): (opening|page \d+ of 300)/.test(x)), 'progress lines: ' + seen.slice(0, 6).join(' | '));
    assert.ok(still < 3000, `progress line unchanged for ${still} ms at most`);
    // (3) Stop while reading (slowed down as above): the reading ends, says so, and the next file opens
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    let slow2 = await ctx.newCDPSession(pg); await slow2.send('Emulation.setCPUThrottlingRate', { rate: 10 });
    // Stop pressed inside the page once the line passed page 1 (tests/wait.cjs: a wait from here, then a press, could
    // come after the end of the reading)
    const stopRead = await WAIT.pressWhen(pg, '#pc-stop', WAIT.phaseText, ['#pc-progress', 'page [2-9]'], { what: 'Stop with the reading under way' });
    await pg.setInputFiles('#file', H('h-300-pages.pdf'));
    await stopRead.done();
    await until(pg, () => /Reading stopped/.test(document.querySelector('#options .cx-err')?.textContent || ''), 'the stop sentence', 30000);
    await slow2.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    assert.equal(await pg.evaluate(() => [document.documentElement.dataset.heavyActive, document.documentElement.dataset.heavyStopped].join('/')), '0/1', 'one reading, ended by Stop (src/heavy.js begun())');
    await choose(pg, D('s01-kinds.pdf')); assert.ok(await pg.$('#pc-list .cx-table'), 'after Stop the next file opens');
    // (3) choosing other files ends the reading before (it ends as stopped, not by reading all 300 pages)
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    slow2 = await ctx.newCDPSession(pg); await slow2.send('Emulation.setCPUThrottlingRate', { rate: 10 });
    await pg.setInputFiles('#file', H('h-300-pages.pdf'));
    await until(pg, () => /page [2-9]/.test(document.getElementById('pc-progress')?.textContent || ''), 'reading under way');
    await pg.setInputFiles('#file', D('s03-columns.pdf'));
    await slow2.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await ready(pg);
    await until(pg, () => document.documentElement.dataset.heavyActive === '0', 'no reading left', 60000);
    assert.ok(+await pg.evaluate(() => document.documentElement.dataset.heavyStopped) >= 1, 'the first reading ended as stopped');
    // (3) Stop while saving (the page made 20 times slower, so saving 20,000 rows lasts long enough to press Stop)
    await choose(pg, D('big-20000.pdf'));
    const cdp = await ctx.newCDPSession(pg);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 });
    const stopSave = await WAIT.pressWhen(pg, '#pc-save-stop', WAIT.phaseText, ['#pc-save-progress', 'row [1-9]'], { what: 'Stop while saving (the counted row past 0)' }); // (tests/wait.cjs)
    await pg.click('#run');
    const saveLine = await stopSave.done();
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const st = await said('#status');
    assert.ok(/Saving stopped; nothing was saved\./.test(st) && !(await pg.$('#output a.dl')), 'Stop while saving: ' + st);
    assert.ok(/^Saving: row [\d,]+ of 20,000$/.test(saveLine), 'saving line: ' + saveLine);
    // the same for the notes (20,000 entries)
    await pg.selectOption('#pc-out', 'md'); await until(pg, () => !!document.querySelector('#pc-notes'), 'the notes');
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 });
    const stopNotes = await WAIT.pressWhen(pg, '#pc-save-stop', WAIT.phaseText, ['#pc-save-progress', 'entry [1-9]'], { what: 'Stop while saving notes (the counted entry past 0)' });
    await pg.click('#run');
    const notesLine = await stopNotes.done();
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    assert.ok(/Saving stopped; nothing was saved\./.test(await said('#status')) && !(await pg.$('#output a.dl')), 'Stop while saving notes: ' + await said('#status'));
    assert.ok(/^Saving: entry [\d,]+ of 20,000$/.test(notesLine), 'notes saving line: ' + notesLine);
    await ctx.close();
    out.push(`heavy files (also Stop while saving the notes of 20,000 marks): a looping page tree and comment text over 8 MiB left out in words while the good file is read; longest gap between frames while reading ${Object.entries(gaps).map(([f, g]) => f + ' ' + g + ' ms').join(', ')} (limit 1000); a page cut past 2,000,000 letters said as cut; the progress line changed ${seen.length} times over 300 pages at a tenth of the speed (unchanged ${still} ms at most); Stop ends reading, choosing other files ends the reading before, Stop ends saving without a file`);
  }
  { // keyboard only: picker, the choices, Start, then the download
    const [ctx, pg] = await open();
    const queue = []; pg.on('filechooser', (c) => queue.push(c));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter'); for (let k = 0; !queue.length && k < 200; k++) await pg.waitForTimeout(50);
    await queue.shift().setFiles([D('s01-kinds.pdf')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
    assert.ok(tabs < 40 && ['pc-out', 'pc-view', 'pc-bom'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, the three choices, Start, download');
  }
  { // 360, 320 and 1280 px: no sideways page scroll with the preview and after the run
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, D('s07-odd.pdf'));
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the preview`);
      if (w < 1000) assert.ok(await pg.$eval('#pc-scroll', (e) => !e.hidden && /scroll it sideways to see all 14 columns/.test(e.textContent)), `${w} px: the sideways-scroll line is shown`);
      assert.equal(await pg.$eval('#pc-scroll', (e) => !e.hidden), await pg.$eval('#pc-list .cx-table', (e) => e.scrollWidth > e.clientWidth + 1), `${w} px: the line is shown exactly when the table is wider than its box`);
      // a closed select is not cut: each option's text (measured in the select's font) plus its padding and the arrow
      // (20 px) fits inside the select
      const cut = await pg.$$eval('#options select', (l) => { const c = document.createElement('canvas').getContext('2d'); const out = []; for (const s of l) { const cs = getComputedStyle(s); c.font = cs.font; for (const o of s.options) { const need = c.measureText(o.text).width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 20; if (need > s.clientWidth) out.push(`${s.id}: ${o.text} (${Math.round(need)} > ${s.clientWidth})`); } } return out; });
      assert.deepEqual(cut, [], `${w} px: selects shown whole: ${cut.join("; ")}`);
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await pg.selectOption('#pc-out', 'md'); await until(pg, () => !!document.querySelector('#pc-notes'), 'the notes');
      assert.equal(await m(), 0, `${w} px with the notes`);
      assert.ok(await pg.$eval('#pc-notes', (e) => e.scrollWidth <= e.clientWidth + 1), `${w} px: the notes wrap inside their box`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways page scroll with the preview and the result; the table scrolls in its box and says so when wider (always at 360 and 320)');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Highlighted text is read from the text of the page: a scanned page without a text layer gives an empty cell, said in a note. Encrypted PDFs are not opened.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Free, no sign-up', 'QuadPoints', '120 of 120', 'it read 12 of them', '8 of those', 'for those 29 marks', '27 of 29', 'pdfannots', 'Ghostscript', 'Not tested', 'e-mail', 'scan', '8 MiB', '656 MB', '552 MB', '2,000,000 letters', 'Stop'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|perfect|clean)\b/i;
    assert.ok(!banned.test(own), `${ID} page: claim not backed by the tests: ` + (own.match(banned) || [])[0]);
    out.push('page: limit line, required facts (QuadPoints, the measured agreement, what was not tested, e-mail, scans), no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { pdfCommentsChecks, pdfCommentsNodeChecks, samples };

if (require.main === module) { // alone: node tests/pdf-comments-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await pdfCommentsChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('PDF COMMENTS E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('PDF COMMENTS E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
