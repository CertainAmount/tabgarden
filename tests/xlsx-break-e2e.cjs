// Browser checks for Break Links in Excel, on the made-up workbooks of research/break-links-in-excel/make_samples.py
// (made into a temporary folder) and one workbook saved by Excel in bets/webtools/fixtures/public-samples/xlsx-break-links.
// The copy the page gives and the report it saves are read back here and judged by research/break-links-in-excel/check.py
// (Python, nothing shared with the page) against the original and the answers written down with the samples. Called
// from e2e.cjs (sections break-links-in-excel and break-links-in-excel-node), or alone on a built site:
// node tests/xlsx-break-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/break-links-in-excel');
const PUB = path.join(ROOT, '..', 'fixtures/public-samples/xlsx-break-links');
const ID = 'break-links-in-excel';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./xlsx-break-samples.cjs');

function breakLinksNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'xlsx-break.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/xlsx-break.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

// the place types of the report back to the reader's kinds (src/xlsx-links-sheet.js KIND)
const KIND = { 'Cell formula': 'cell', 'Defined name': 'name', 'Data validation': 'validation', 'Conditional format': 'format', Sparkline: 'sparkline', Chart: 'chart', 'Shape or text box': 'shape',
  'Form control': 'control', 'Linked object': 'object', 'Table column': 'table', PivotTable: 'pivot', 'Data connection': 'connection', 'Query table': 'query', Hyperlink: 'hyperlink', 'Other formula': 'other',
  'Linked picture': 'picture', 'Data consolidation': 'consolidate', 'Elsewhere in the file': 'part' };
function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\r' && text[i + 1] === '\n') { row.push(f); rows.push(row); row = []; f = ''; i++; } else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
// the page's report as check.py's report.json entry: { variant, out, changed, removed, left }
function reportOf(text, variant, out) {
  const [head, ...rows] = parseCsv(text.replace(/^﻿/, ''));
  const col = (n) => head.indexOf(n), rep = { variant, out, changed: [], removed: [], left: {} };
  for (const r of rows) {
    const a = r[col('Action')];
    if (a === 'Part written again') rep.changed.push(r[col('Place')]);
    else if (a === 'Part taken out') rep.removed.push(r[col('Place')]);
    else if (a === 'Left' && KIND[r[col('Place type')]]) { const k = KIND[r[col('Place type')]]; rep.left[k] = (rep.left[k] || 0) + 1; }
  }
  return rep;
}

async function breakLinksChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(false);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-bl-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const choose = async (pg, file) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', file); await until(pg, () => !!document.querySelector('#bl-ready, #bl-error, #bl-none'), 'the list'); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const text = (pg, sel) => pg.$eval(sel, (e) => e.textContent);
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  // one file broken on the page under the choices given; the copy and the report judged by check.py
  const judged = [];
  async function breakOne(file, variant, set = {}) {
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await choose(pg, file); // (choose opens the page again: the requests counted are those after the list is shown)
    reqs.length = 0;
    for (const [id, on] of Object.entries(set)) await pg.setChecked(id, on);
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), `${path.basename(file)}: ${st}`);
    const l = await links(pg);
    assert.equal(l.length, 1, 'one download (the copy) before the report is asked for');
    const copyName = l[0][0];
    const leftLine = await text(pg, '#bl-left-line'), unseen = await pg.$$eval('#bl-unseen', (l) => l.map((x) => x.textContent).join('|'));
    const body = await text(pg, '#output'), places = await pg.$$eval('#bl-places > summary', (l) => l.map((x) => x.textContent).join('|'));
    filled(await text(pg, '#output'), path.basename(file) + ' output');
    // the report, saved when asked
    await pg.click('#bl-report');
    await until(pg, () => document.querySelectorAll('#output a.dl').length === 2, 'the report link');
    const l2 = await links(pg);
    const csv = (await blobOf(pg, l2[1][1])).toString('utf8');
    assert.ok(/-break-links-report\.csv$/.test(l2[1][0]), 'the report’s name: ' + l2[1][0]);
    const dir = path.join(tmp, `${variant}-${judged.length}`); fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, copyName), await blobOf(pg, l[0][1]));
    // (hyperlinks to files are no rows of the report: how many stay is a sentence under the tables)
    const rep = reportOf(csv, variant, copyName), hy = /Hyperlinks to files: ([\d,]+)\. They are not workbook links and stay as they are\./.exec(body);
    if (hy) rep.left.hyperlink = Number(hy[1].replace(/,/g, ''));
    judged.push({ dir, file, variant, rep });
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.filter((u) => /^https?:/.test(u)).join(' '));
    await ctx.close();
    return { copyName, leftLine, unseen, body, places, csv, st };
  }

  try {
  { // the list when a file is chosen: kinds, what the copy will get, the choices and the warning
    const [ctx, pg] = await open();
    await choose(pg, D('b05-reported.xlsx'));
    const t = await text(pg, '#options');
    filled(t, 'the list');
    for (const must of ['Places that point at another file: 7.', 'What the copy will get, by kind of place', 'Turned into the result saved with it, when the file has one', 'Left as it is (listed)',
      'Defined names that point at another workbook, when nothing in this workbook uses them', 'the copy no longer updates from that workbook', 'Your file is not changed.'])
      assert.ok(t.includes(must), 'the list: missing ' + must + ' in ' + t.slice(0, 3000));
    assert.deepEqual(await pg.$$eval('#bl-names, #bl-validation, #bl-formats', (l) => l.map((x) => x.checked)), [true, false, false], 'names on, rules off');
    assert.equal(await pg.$eval('#bl-places', (e) => e.open), false, 'the places folded');
    await ctx.close();
    out.push('the list on choosing: places by kind with what the copy gets, names on and rules off, the warning before Break links');
  }
  { // the number of cell formulas said before Break links is the number in the table after it: the example workbook of Find
    // External Links in Excel (two cells with a link of their own, a third through the name Growth) with the box for names
    // on and off, shared formulas (one place, several cells), and names
    const { exampleWorkbook } = await import(require('url').pathToFileURL(path.join(ROOT, 'src/xlsx-links-sheet.js')).href);
    const ex = path.join(tmp, 'example-budget.xlsx'); fs.writeFileSync(ex, exampleWorkbook(await import('fflate')));
    const said = [];
    for (const [file, names, want] of [[ex, true, [2, 3, 1]], [ex, false, [2, 3, 1]], [D('b02-shared.xlsx'), true], [D('b03-names.xlsx'), true], [D('b03-names.xlsx'), false]]) {
      const [ctx, pg] = await open(), what = `${path.basename(file)}, names ${names ? 'on' : 'off'}`;
      await choose(pg, file);
      const n = (t, re) => { const m = re.exec(t); return m ? Number(m[1].replace(/,/g, '')) : 0; };
      const rows = (sel) => pg.$$eval(sel + ' tbody tr', (l) => Object.fromEntries(l.map((r) => [...r.children].slice(0, 2).map((c) => c.textContent))));
      const line = await text(pg, '#bl-plan'), before = [n(line, /will become their saved values: ([\d,]+)\./), n(line, /a defined name that points at another workbook: ([\d,]+)\./)];
      const places = Number((await rows('.bl-kinds'))['Cell formula'] || 0);
      await pg.setChecked('#bl-names', names);
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), `${what}: ${st}`);
      const done = await rows('.bl-done');
      assert.deepEqual([Number(done['Cell formulas turned into their saved values']), Number(done['of them, formulas that use a defined name that points at another workbook'] || 0)], before, `${what}: the number said before Break links, and the number changed`);
      assert.ok(before[0] > 0, `${what}: some cells`);
      if (want) assert.deepEqual([places, ...before], want, `${what}: places in the table, cells said, of them through a name`);
      said.push(`${what}: ${before[0]} (${before[1]} through a name)`);
      await ctx.close();
    }
    out.push('cell formulas said before and changed after, the same: ' + said.join('; '));
  }
  { // Stop while the cells are counted, after the list was read (the worker's messages of the second reading are held back
    // here, so the moment does not depend on the machine): the list stays, the number is said not to be there, and
    // Break links works
    const [ctx, pg] = await open();
    await pg.addInitScript(() => { const W = window.Worker; window.hold = true; window.Worker = class extends W { set onmessage(fn) { super.onmessage = (e) => { const d = e.data || {}; if (window.hold && (d.done || (d.progress && ['check', 'plan'].includes(d.progress.what)))) { window.held = true; return; } fn(e); }; } }; });
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    const stop = await WAIT.pressWhen(pg, '#bl-stop', () => window.held === true && !!document.querySelector('#bl-stop'), null, { what: 'Stop while the cells are counted' });
    await pg.setInputFiles('#file', D('b01-cells.xlsx'));
    await stop.done();
    await until(pg, () => !!document.querySelector('#bl-ready, #bl-error, #bl-none'), 'the list after Stop');
    const t = await text(pg, '#options');
    assert.ok(/^Places that point at another file: [1-9]/.test(await text(pg, '#bl-ready')) && (await pg.$$('.bl-kinds tbody tr')).length > 0, 'stopped while counting: the list is there: ' + t.slice(0, 600));
    assert.equal(await text(pg, '#bl-plan-none'), 'The cell formulas that will become values were not counted: the second reading of the file was stopped or did not finish. The table above is from the first. After Break links the page says their number.');
    assert.equal(await pg.$('#bl-plan, #bl-error'), null, 'stopped while counting: no number and no error');
    await pg.evaluate(() => { window.hold = false; });
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls) && (await text(pg, '.bl-done')).includes('Cell formulas turned into their saved values'), 'Break links after it: ' + st);
    await ctx.close();
    out.push('Stop while the cells are counted: the list stays, no number, Break links works');
  }
  { // a workbook whose links all go under the default choices: no link left, the name says so (0 left when the engine runs it in Node)
    const r = await breakOne(D('b07-all.xlsx'), 'default');
    assert.ok(/-no-links\.xlsx$/.test(r.copyName), r.copyName);
    assert.ok(r.leftLine.startsWith('Links left in the copy: 0.'), r.leftLine);
    out.push('b07: Links left in the copy: 0, ' + r.copyName);
  }
  { // no link left, and what the page does not look into in that file is said under it; a signature that no longer matches is told
    const r = await breakOne(D('b28-not-looked-into.xlsx'), 'default');
    assert.ok(r.leftLine.startsWith('Links left in the copy: 0.'), r.leftLine);
    assert.equal(r.places, 'The 1 place found', 'one place, in words');
    assert.equal(r.unseen, 'Counted or named here, not looked into, so a link may still be there: 1 formula with INDIRECT that takes its reference from a text; 1 data connection of a Power Query query; 1 data connection that names no file (a server, for example).');
    const g = await breakOne(D('b27-signed.xlsx'), 'default');
    assert.equal(g.unseen, '');
    assert.ok(g.body.includes('The file has a digital signature. It was made over the parts of the original, so it does not match the copy; its own parts are copied as they are.') && !r.body.includes('digital signature'), 'the signature is told, for a signed file only: ' + g.body.slice(0, 1500));
    out.push('b28: 0 left with 3 kinds of place not looked into; b27: the signature does not match the copy');
  }
  { // cell links, one formula saved without a result: that one is left with its reason (expected.json: cell 1, hyperlink 1, which is counted apart)
    const r = await breakOne(D('b01-cells.xlsx'), 'default');
    assert.ok(/-some-links-left\.xlsx$/.test(r.copyName), r.copyName);
    assert.ok(r.leftLine.startsWith('Links left in the copy: 1.'), r.leftLine);
    assert.ok(r.csv.includes('no saved result for this formula'), 'b01: the reason in the report');
    out.push('b01: Links left in the copy: 1 (a formula without a saved result), ' + r.copyName);
  }
  { // what stays: the reasons and the Excel routes on the page, the name says some are left
    const [ctx, pg] = await open();
    await choose(pg, D('b05-reported.xlsx'));
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const l = await links(pg);
    assert.ok(/-some-links-left\.xlsx$/.test(l[0][0]), l[0][0]);
    assert.ok((await text(pg, '#bl-left-line')).startsWith('Links left in the copy: 6.'), await text(pg, '#bl-left-line'));
    const rows = await pg.$$eval('.bl-left tbody tr', (r) => r.map((x) => [...x.querySelectorAll('td')].map((e) => e.textContent)));
    assert.equal(rows.length, 6, 'six places left in the table');
    assert.ok(rows.every((r) => r[4] && r[5]), 'each with a reason and an Excel route');
    // the order: the line that answers, then the copy, then what was done, then what is left
    const order = await pg.$$eval('#output > *', (l) => l.map((e) => e.id || e.className));
    assert.ok(order.indexOf('bl-left-line') < order.findIndex((x) => /dl-row/.test(x)) && order.findIndex((x) => /bl-done/.test(x)) < order.findIndex((x) => /(^|\s)bl-left(\s|$)/.test(x)), 'order: ' + order.join(' '));
    await ctx.close();
    out.push('b05: 6 links left, each with its reason and Excel route; ' + l[0][0]);
  }
  await breakOne(D('b03-names.xlsx'), 'default');
  await breakOne(D('b04-rules.xlsx'), 'rules-on', { '#bl-validation': true, '#bl-formats': true });
  await breakOne(D('b02-shared.xlsx'), 'default');
  await breakOne(D('b03-names.xlsx'), 'names-off', { '#bl-names': false });
  { // a workbook saved by Excel
    const f = fs.readdirSync(PUB).filter((x) => /\.xlsx$/.test(x)).sort()[0];
    const r = await breakOne(path.join(PUB, f), 'default');
    out.push(`a workbook saved by Excel (${f}): ${r.leftLine.split('.')[0]}`);
  }
  { // the copies and reports of the page, judged by check.py
    for (const g of judged) {
      const orig = path.dirname(g.file), rp = path.join(g.dir, 'report.json');
      fs.writeFileSync(rp, JSON.stringify({ [path.basename(g.file)]: g.rep }));
      const args = ['-I', path.join(RES, 'check.py'), orig, g.dir, '--report', rp];
      if (orig === DEV) args.push('--expected', path.join(DEV, 'expected.json'));
      const j = spawnSync('python3', args, { encoding: 'utf8', timeout: 600000 });
      assert.equal(j.status, 0, `check.py on the page’s copy of ${path.basename(g.file)} (${g.variant}):\n` + j.stdout + j.stderr);
    }
    out.push(`${judged.length} copies saved by the page and their reports: check.py (structure, values, untouched parts, answers, places left) 0 problems`);
  }
  { // refusals in words; the next file still opens
    const [ctx, pg] = await open();
    const bad = path.join(tmp, 'old.xls'); fs.writeFileSync(bad, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array(504).fill(0)]));
    await choose(pg, bad);
    assert.ok(/old\.xls is (not|an|damaged)/.test(await text(pg, '#options')), await text(pg, '#options'));
    const empty = path.join(tmp, 'empty.xlsx'); fs.writeFileSync(empty, '');
    await choose(pg, empty);
    assert.ok((await text(pg, '#bl-error')).includes('empty.xlsx is empty (0 bytes).'), 'empty');
    await choose(pg, D('b09-none.xlsx'));
    assert.ok((await text(pg, '#bl-none')).includes('No link to another workbook was found in b09-none.xlsx'), 'no links');
    const [cls, st] = await start(pg);
    assert.ok(/\berr\b/.test(cls) && st.includes('nothing to break'), st);
    await ctx.close();
    out.push('refusals in words (compound file, empty), a workbook without links says so and Break links gives no copy');
  }
  { // 360, 320 and 1440 px: nothing wider than the screen but the tables, which scroll; no sideways page scroll; each
    // box of a choice 48 px high at least (BL_SHOTS=<folder>: screenshots after choosing and after Break links)
    const shots = process.env.BL_SHOTS || null;
    // (2026-12-15, operator: "버튼 크기가 좀 너무 크고 좀 올드": with a mouse on a wide screen, the query of style.css read
    // back from the page, a choice is 40 px high; 48 with touch, also at 1440 px)
    const MQ = '(hover: hover) and (pointer: fine) and (min-width: 768px) and (not (any-pointer: coarse))';
    for (const [w, h, touch] of [[360, 740, true], [320, 640, true], [1440, 900, false], [1440, 900, true]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h }, hasTouch: touch });
      await choose(pg, D('b05-reported.xlsx'));
      const at0 = `${w} px${touch && w >= 1000 ? ' touch' : ''}`;
      const q = await pg.evaluate((MQ) => ({ fine: matchMedia(MQ).matches, sheetMq: [...new Set([...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r instanceof CSSMediaRule && /pointer: fine/.test(r.conditionText)).map((r) => r.conditionText))] }), MQ);
      assert.deepEqual(q.sheetMq, [MQ], `${at0}: style.css has its mouse-and-wide-screen rules under the query tried here`);
      assert.equal(q.fine, w >= 1000 && !touch, `${at0}: the mouse-and-wide-screen query ${w >= 1000 && !touch ? 'matches' : 'does not match'} (so both limits are tried)`);
      const lim = q.fine ? 40 : 48;
      assert.deepEqual(await pg.$$eval('#options summary', (l) => l.map((x) => x.getBoundingClientRect().height).filter((h) => h < 48)), [], `${at0}: a line that folds under 48 px high`);
      const small = await pg.$$eval('#options label:has(input[type=checkbox])', (l, lim) => l.filter((x) => x.checkVisibility()).map((x) => [x.textContent.slice(0, 30), Math.round(x.getBoundingClientRect().height)]).filter((x) => x[1] < lim), lim);
      assert.deepEqual(small, [], `${at0}: choices under ${lim} px high`);
      if (touch && w >= 1000) { await ctx.close(); continue; } // (the 1440 touch context: sizes only)
      const fits = () => pg.$$eval('.bl-kinds, .bl-done', (l) => l.map((b) => [b.className, b.scrollWidth - b.clientWidth]).filter((x) => x[1] > 1));
      // no word broken inside it: each cell of the short tables breaks lines between words only, and no word sticks out
      const cutWords = () => pg.$$eval('.bl-kinds th, .bl-kinds td, .bl-done th, .bl-done td', (l) => l.map((c) => { const st = getComputedStyle(c); return [c.textContent.slice(0, 20), st.overflowWrap, st.wordBreak, c.scrollWidth - c.clientWidth]; }).filter((x) => x[1] !== 'normal' || x[2] !== 'normal' || x[3] > 1));
      assert.deepEqual(await fits(), [], `${w} px: the table by kind wider than its box`);
      assert.deepEqual(await cutWords(), [], `${w} px: a word broken inside a cell of the table by kind`);
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${ID}-${w}-list.png`) }); }
      await start(pg);
      const wide = await pg.evaluate(() => [...document.querySelectorAll('#options *, #output *')].filter((e) => !e.closest('.cx-table') && e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.tagName + '.' + e.className).slice(0, 5));
      assert.deepEqual(wide, [], `${w} px: wider than the screen`);
      assert.deepEqual(await fits(), [], `${w} px: the short tables after Break links wider than their box`);
      assert.deepEqual(await cutWords(), [], `${w} px: a word broken inside a cell of the short tables after Break links`);
      // on a phone each row is a block of labelled lines: no table of places or files scrolls sideways; on a wide screen a table
      const cards = await pg.$$eval('#output .xl-cards', (l) => l.filter((b) => b.checkVisibility()).map((b) => { const td = b.querySelector('td'); return [b.scrollWidth - b.clientWidth > 1, getComputedStyle(td).display, getComputedStyle(td, '::before').content]; }));
      assert.ok(cards.length > 0 && cards.every((x) => (w < 1000 ? !x[0] && x[1] === 'block' && x[2].includes(': ') : x[1] === 'table-cell')), `${w} px: the tables as labelled lines on a phone only: ` + JSON.stringify(cards));
      assert.equal(await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth), 0, `${w} px: sideways page scroll`);
      if (shots) await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${ID}-${w}-done.png`) });
      await ctx.close();
    }
    out.push('360, 320 and 1440 px: nothing wider than the screen outside the scrolling tables, no sideways page scroll, choices 48 px high (40 px with a mouse at 1440 px, 48 at 1440 px with touch)');
  }
  results.push(`${ID}: ` + out.join('; '));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { breakLinksChecks, breakLinksNodeChecks };

if (require.main === module) { // alone: node tests/xlsx-break-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await breakLinksChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
    } finally { await browser.close(); server.close(); }
  })().catch((e) => { console.error(e); process.exit(1); });
}
