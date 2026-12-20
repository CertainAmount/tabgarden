// Browser checks of the line before Start about digital signatures (src/pdf-sig-notice.js) on the PDF tools that save a
// new file (its SAVES list; each in the run's tools only). For each: a signed test file (s11, two signatures) gives the
// line with the count, the sentence from tools.mjs and the link to PDF Signature Check; an unsigned PDF made here gives
// none once its look is done; at 360 px the line is inside the tool box, under the file list and over the status line,
// overlaps neither Start nor the list, cuts no words, its link is at least 48 px tall and 24 px wide, no sideways scroll,
// and nothing under the tool box moves in view when it appears. On Merge PDF also: two signed files named in one line, and the
// line follows when one is taken out, at once even while another file's look is held; the link opens PDF Signature Check; axe light and dark at 360 px with the line.
// Another page (Sign PDF, which adds its items after the original bytes) has no line.
// Called from e2e.cjs (section pdf-sig-notice), or alone on a built site: node tests/pdf-sig-notice-e2e.cjs [dist] [tool,...]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs');
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
const SAMPLES = path.join(ROOT, 'research/pdf-signature-check/samples');
const AB = require('./ad-block.cjs');

async function sigNoticeChecks({ browser, base, results, external, errors, axeJs, runsTool = () => true }) {
  const { UI } = await import(path.join(ROOT, 'tools.mjs'));
  const src = fs.readFileSync(path.join(ROOT, 'src/pdf-sig-notice.js'), 'utf8');
  const SAVES = JSON.parse(src.match(/export const SAVES = Object\.freeze\((\[[^\]]*\])\)/)[1].replace(/'/g, '"'));
  const CHECK = src.match(/export const CHECK_PAGE = '([^']+)'/)[1];
  const fmt = (s, v) => s.replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m));
  const T = UI.en;
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sig-notice-'));
  const s01 = path.join(SAMPLES, 's01-rsa-sha256.pdf'), s11 = path.join(SAMPLES, 's11-two-signatures.pdf');
  // an unsigned PDF of one page with a form field that is not a signature
  const plain = path.join(TMP, 'plain.pdf');
  {
    const { PDFDocument } = require('pdf-lib');
    const d = await PDFDocument.create(); const pg = d.addPage([300, 400]); pg.drawText('No signature here', { x: 20, y: 300, size: 14 });
    d.getForm().createTextField('name').addToPage(pg, { x: 20, y: 200 });
    fs.writeFileSync(plain, await d.save());
  }
  const out = [];
  const open = async (id, viewport = { width: 360, height: 800 }) => {
    const ctx = await browser.newContext({ viewport, isMobile: viewport.width < 500, hasTouch: viewport.width < 500 }); await AB.blockAds(ctx);
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`pdf-sig-notice ${id}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`pdf-sig-notice ${id}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    return [ctx, pg];
  };
  const looked = (pg, n) => WAIT.until(pg, (k) => document.getElementById('sig-notice') && document.getElementById('sig-notice').dataset.looked === String(k), `the look at ${n} file(s)`, 30000, n);
  const line = (pg) => pg.evaluate(() => { const b = document.getElementById('sig-notice'); if (!b || b.hidden) return null; const a = b.querySelector('a'); return { text: b.querySelector('p').textContent, href: a.getAttribute('href'), link: a.textContent }; });
  const after = T.sgnAfter;
  const tools = SAVES.filter((id) => runsTool(id));
  for (const id of tools) {
    // a signed file: the line, its words and link; where it is at 360 px; nothing under the tool box moves in view
    const [ctx, pg] = await open(id);
    // layout shifts from the moment the line is shown (the file list's own row comes before it, the same with no line):
    // when the line's hidden goes, the shifts already made are taken (takeRecords, no clock) and their count marked. The
    // file's reads wait 700 ms after the choice (a timer, as e2e.cjs AFTER_FILE does): the row is drawn first and the
    // line in a frame of its own, not in the row's frame by chance (one run of 4: protect-pdf 0.0549 for 0.0005).
    // A shift in which the line itself moved is not counted against it: the line does not move itself by coming or
    // growing, so something above it did (2026-12-20, deploy 124: with four test workers, Organize PDF's page grid came
    // after the line and pushed the line and the status line down, 0.1402 counted for the line's own 0.0068; made again
    // here by holding the grid's reads, below). Every other shift after the line is counted, whenever it comes (a line
    // that grows a frame later still counts), and what is under the tool box is checked over all of them.
    await pg.addInitScript(watchShifts);
    await pg.goto(`${base}/en/${id}/`, { waitUntil: 'networkidle' });
    assert.equal(await pg.$eval('#sig-notice', (b) => b.hidden), true, `${id}: no line before a file`);
    await pg.setInputFiles('#file', s11);
    await looked(pg, 1);
    const l = await line(pg);
    assert.deepEqual(l, { text: `${fmt(T.sgnMany, { file: 's11-two-signatures.pdf', n: 2 })} ${after}`, href: CHECK, link: T.sgnLink }, `${id}: the line for s11`);
    const g = await WAIT.settled(pg, () => {
      const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; };
      const box = document.getElementById('sig-notice'), p = box.querySelector('p');
      return { box: r('#sig-notice'), link: r('#sig-notice a'), run: r('#run'), list: r('#filelist'), status: r('#status'), vw: document.documentElement.clientWidth,
        wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, cut: p.scrollWidth - p.clientWidth, inTool: !!box.closest('main > .tool'),
        order: [box.compareDocumentPosition(document.getElementById('filelist')) & Node.DOCUMENT_POSITION_PRECEDING, box.nextElementSibling && box.nextElementSibling.id],
        under: (() => { const u = box.closest('main > .tool').nextElementSibling; if (!u) return null; const shown = u.getBoundingClientRect().top; box.hidden = true; const hid = u.getBoundingClientRect().top; box.hidden = false; return { shown, hid, vh: innerHeight }; })() };
    });
    const meet = (a, b) => a && b && Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5;
    assert.equal(g.inTool, true, `${id}: the line is inside the tool box`);
    assert.deepEqual(g.order, [Node_PRECEDING, 'status'], `${id}: the line is under the file list and right over the status line`);
    assert.equal(meet(g.box, g.run) || meet(g.box, g.list) || meet(g.box, g.status), false, `${id} at 360 px: the line overlaps Start, the file list or the status line ${JSON.stringify(g)}`);
    assert.ok(g.box.l >= 0 && g.box.r <= g.vw + 0.5, `${id} at 360 px: the line runs out of the screen (${g.box.l}..${g.box.r} of ${g.vw})`);
    assert.ok(g.wide <= 0 && g.cut <= 0, `${id} at 360 px: sideways scroll ${g.wide}, words cut ${g.cut}`);
    assert.ok(g.link.h >= 48 && g.link.w >= 24 && g.link.r <= g.box.r + 0.5, `${id} at 360 px: the link is ${g.link.w} x ${g.link.h} px (want 48 px tall, 24 wide, inside the line)`);
    // what is under the tool box: out of view already without the line (the hold of src/common.js holdBelow), or where it
    // is with the line hidden
    assert.ok(g.under && (g.under.hid >= g.under.vh || Math.abs(g.under.shown - g.under.hid) < 0.5), `${id} at 360 px: what is under the tool box is in view and moved by the line ${JSON.stringify(g.under)}`);
    await WAIT.settled(pg, () => document.getElementById('status').textContent); // (the status line after the choice)
    const [ls, held] = await pg.evaluate(() => [window.__shown < 0 ? null : window.__ls.slice(window.__shown), window.__held]);
    assert.ok(held > 0, `${id}: no read was held after the choice, the shift test proves nothing`);
    assert.ok(ls, `${id}: the moment the line was shown was not seen`);
    assert.deepEqual([...new Set(ls.flatMap(([, u]) => u))], [], `${id} at 360 px: what is under the tool box moved when the line came ${JSON.stringify(ls)}`);
    const shift = ls.filter(([, , moved]) => !moved).reduce((s, [v]) => s + v, 0);
    assert.ok(shift <= 0.05, `${id} at 360 px: layout shift ${shift.toFixed(4)} from the line (want <= 0.05, the least of e2e.cjs AFTER_FILE)`);
    await ctx.close();
    // an unsigned PDF: no line once its look is done
    const [c2, p2] = await open(id);
    await p2.goto(`${base}/en/${id}/`, { waitUntil: 'networkidle' });
    await p2.setInputFiles('#file', plain);
    await looked(p2, 1);
    assert.equal(await line(p2), null, `${id}: no line for an unsigned PDF`);
    await c2.close();
    out.push(`${id}: s11 line + link (${Math.round(g.link.w)} x ${Math.round(g.link.h)} px), layout shift inside the box ${shift.toFixed(4)}, what is under it out of view or in place; none for the unsigned PDF`);
  }
  if (tools.includes('organize-pdf')) { // the page grid after the line (see the signed-file run): its shift is not the line's
    const [ctx, pg] = await open('organize-pdf');
    await pg.addInitScript(watchShifts);
    // the reads of the page's own script (the grid) wait until the frame the line was shown in has ended (its second
    // animation frame after its hidden goes)
    await pg.addInitScript(() => {
      const ab = Blob.prototype.arrayBuffer; window.__gridHeld = 0;
      Blob.prototype.arrayBuffer = function () {
        const st = new Error().stack || '';
        if (!/\/tools\/organize-pdf\./.test(st) || /pdf-sig/.test(st)) return ab.call(this);
        window.__gridHeld++;
        return new Promise((go) => { if (window.__lineFrame) go(); else window.__onLineFrame.push(go); }).then(() => ab.call(this));
      };
    });
    await pg.goto(`${base}/en/organize-pdf/`, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', s11);
    await looked(pg, 1);
    await WAIT.until(pg, () => document.querySelectorAll('#pages > li').length > 0, 'the page grid after the line', 30000);
    await WAIT.settled(pg, () => [document.getElementById('status').textContent, document.getElementById('pages-info').textContent]);
    const r = await pg.evaluate(() => ({ all: window.__shown < 0 ? null : window.__ls.slice(window.__shown), gridHeld: window.__gridHeld }));
    assert.ok(r.gridHeld > 0 && r.all, `organize-pdf, grid after the line: the grid's reads held ${r.gridHeld}, the line seen ${!!r.all}`);
    assert.ok(r.all.some(([, , moved]) => moved), `organize-pdf, grid after the line: no shift moved the line itself, the run proves nothing ${JSON.stringify(r.all)}`);
    assert.deepEqual([...new Set(r.all.flatMap(([, u]) => u))], [], `organize-pdf, grid after the line: what is under the tool box moved ${JSON.stringify(r.all)}`);
    const own = r.all.filter(([, , moved]) => !moved).reduce((s, [v]) => s + v, 0), later = r.all.filter(([, , moved]) => moved).reduce((s, [v]) => s + v, 0);
    // the line itself pushes the status line under it, in view before the grid comes: counted (a rule that left out
    // every shift would count 0 here and pass anything)
    assert.ok(own > 0, `organize-pdf, grid after the line: the line's own push of the status line not counted ${JSON.stringify(r.all)}`);
    assert.ok(own <= 0.05, `organize-pdf at 360 px, grid after the line: layout shift ${own.toFixed(4)} from the line (want <= 0.05)`);
    await ctx.close();
    out.push(`organize-pdf with its page grid drawn after the line: ${own.toFixed(4)} counted for the line, ${later.toFixed(4)} where the grid moved the line itself, not counted`);
  }
  if (tools.includes('merge-pdf')) { // two signed files and one unsigned: one line naming both; taking one out; the link; axe
    const [ctx, pg] = await open('merge-pdf');
    await pg.goto(`${base}/en/merge-pdf/`, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [s01, plain, s11]);
    await looked(pg, 3);
    assert.equal((await line(pg)).text, `${fmt(T.sgnOne, { file: 's01-rsa-sha256.pdf' })} ${fmt(T.sgnMany, { file: 's11-two-signatures.pdf', n: 2 })} ${after}`, 'merge-pdf: s01 and s11 in one line, not the unsigned file');
    await pg.click('#filelist li:nth-child(3) [data-action="remove"]');
    await looked(pg, 2);
    assert.equal((await line(pg)).text, `${fmt(T.sgnOne, { file: 's01-rsa-sha256.pdf' })} ${after}`, 'merge-pdf: s11 taken out, the line names s01 only');
    await pg.click('#filelist li:nth-child(1) [data-action="remove"]');
    await looked(pg, 1);
    assert.equal(await line(pg), null, 'merge-pdf: only the unsigned file left, no line');
    await pg.setInputFiles('#file', s01);
    await looked(pg, 2);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} 360 px with the line: ${v.join(' | ')}`);
    }
    await Promise.all([pg.waitForURL(`${base}${CHECK}`), pg.click('#sig-notice a')]);
    assert.equal(await pg.$eval('h1', (h) => h.textContent), 'PDF Signature Check', 'the link opens PDF Signature Check');
    await ctx.close();
    out.push('merge-pdf: two signed files of three in one line, the line follows two removals, axe light/dark 0 at 360 px, the link opens PDF Signature Check');
    // a file taken out while another is still being looked at: the line follows at once, from the looks already done.
    // The reads of the file added are held (window.__hold, the same hold as above on Blob.prototype.arrayBuffer), so its
    // look cannot end; a line already shown is not hidden on the way (the times the box was hidden are counted)
    const [c3, p3] = await open('merge-pdf');
    await p3.addInitScript(() => {
      window.__hold = false; window.__held = 0; const waiting = [];
      window.__release = () => { window.__hold = false; for (const f of waiting.splice(0)) f(); };
      const ab = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function () { if (!window.__hold) return ab.call(this); window.__held++; return new Promise((ok, no) => waiting.push(() => ab.call(this).then(ok, no))); };
      window.__hid = 0;
      new MutationObserver((ms) => { for (const m of ms) if (m.target.id === 'sig-notice' && m.target.hidden) window.__hid++; }).observe(document, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
    });
    await p3.goto(`${base}/en/merge-pdf/`, { waitUntil: 'networkidle' });
    await p3.setInputFiles('#file', [s01, s11]);
    await looked(p3, 2);
    const both = `${fmt(T.sgnOne, { file: 's01-rsa-sha256.pdf' })} ${fmt(T.sgnMany, { file: 's11-two-signatures.pdf', n: 2 })} ${after}`;
    assert.equal((await line(p3)).text, both, 'merge-pdf: s01 and s11 in one line before the held look');
    await p3.evaluate(() => { window.__hold = true; window.__hid = 0; });
    await p3.setInputFiles('#file', plain);
    await p3.waitForSelector('#filelist li:nth-child(3)');
    await p3.click('#filelist li:nth-child(2) [data-action="remove"]'); // s11 out, the unsigned file's look still held
    const one = `${fmt(T.sgnOne, { file: 's01-rsa-sha256.pdf' })} ${after}`;
    const held1 = await WAIT.settled(p3, () => { const b = document.getElementById('sig-notice'); return [b.hidden ? null : b.querySelector('p').textContent, b.dataset.looked, document.querySelectorAll('#filelist li').length]; });
    assert.deepStrictEqual(held1, [one, '', 2], 'merge-pdf: s11 taken out while the unsigned file is being looked at, the line names s01 only at once');
    await p3.click('#filelist li:nth-child(1) [data-action="remove"]'); // s01 out too: nothing signed left that was looked at
    const held2 = await WAIT.settled(p3, () => { const b = document.getElementById('sig-notice'); return [b.hidden ? null : b.querySelector('p').textContent, b.dataset.looked, document.querySelectorAll('#filelist li').length]; });
    assert.deepStrictEqual(held2, [null, '', 1], 'merge-pdf: s01 taken out too while the unsigned file is being looked at, no line names a file taken out');
    const [hid, held] = await p3.evaluate(() => [window.__hid, window.__held]);
    assert.ok(held > 0, 'merge-pdf: no read of the unsigned file was held, the test proves nothing');
    assert.equal(hid, 1, `merge-pdf: the box was hidden ${hid} times, want once (when no signed file was left), not on the way`);
    await p3.evaluate(() => window.__release());
    await looked(p3, 1);
    assert.equal(await line(p3), null, 'merge-pdf: the unsigned file\'s look done, no line');
    await c3.close();
    out.push('merge-pdf: with the look of a third file held, taking out s11 then s01 changes the line at once (s01 only, then none), the box hidden once');
  }
  if (runsTool('sign-pdf')) { // a tool that keeps the original bytes: no line
    const [ctx, pg] = await open('sign-pdf');
    await pg.goto(`${base}/en/sign-pdf/`, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', s11);
    await pg.waitForSelector('#filelist li');
    assert.equal(await pg.$('#sig-notice'), null, 'sign-pdf: no line');
    await ctx.close();
    out.push('sign-pdf: no line');
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  results.push('signature line before Start: ' + out.join('; '));
}
// the shifts after a file is chosen (see the signed-file run above), run in the page before its scripts
function watchShifts() {
  let open = true; const waiting = []; window.__held = 0;
  addEventListener('change', (e) => { if (e.target.id === 'file') { open = false; setTimeout(() => { open = true; for (const f of waiting.splice(0)) f(); }, 700); } }, true);
  const ab = Blob.prototype.arrayBuffer;
  Blob.prototype.arrayBuffer = function () { if (open) return ab.call(this); window.__held++; return new Promise((ok, no) => waiting.push(() => ab.call(this).then(ok, no))); };
  window.__ls = []; window.__shown = -1; window.__lineFrame = false; window.__onLineFrame = [];
  // each shift: its value, the tags of what moved outside the tool box (in main), whether the line itself moved
  const keep = (es) => { for (const e of es) window.__ls.push([e.value, (e.sources || []).map((x) => { const n = x.node && (x.node.nodeType === 1 ? x.node : x.node.parentElement); return n && n.isConnected && !n.closest('main > .tool') && n.closest('main') ? n.tagName.toLowerCase() : ''; }).filter(Boolean), (e.sources || []).some((x) => x.node && x.node.nodeType === 1 && x.node.id === 'sig-notice')]); };
  const po = new PerformanceObserver((l) => keep(l.getEntries())); po.observe({ type: 'layout-shift', buffered: true });
  new MutationObserver((ms) => { for (const m of ms) if (m.target.id === 'sig-notice' && !m.target.hidden && window.__shown < 0) {
    keep(po.takeRecords()); window.__shown = window.__ls.length;
    requestAnimationFrame(() => requestAnimationFrame(() => { window.__lineFrame = true; for (const f of window.__onLineFrame.splice(0)) f(); }));
  } }).observe(document, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
}
const Node_PRECEDING = 2; // Node.DOCUMENT_POSITION_PRECEDING: the file list comes before the line
// the Node test of the look (tests/pdf-sig-notice.mjs)
function sigNoticeNodeChecks({ results }) {
  const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'pdf-sig-notice.mjs')], { encoding: 'utf8', maxBuffer: 1 << 24, timeout: 600000 });
  assert.equal(r.status, 0, 'tests/pdf-sig-notice.mjs:\n' + r.stdout + r.stderr);
  results.push('signature line, the look (Node): ' + r.stdout.trim().split('\n').join('; '));
}
module.exports = { sigNoticeChecks, sigNoticeNodeChecks };

if (require.main === module) { // alone: node tests/pdf-sig-notice-e2e.cjs [dist] [tool,tool]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist'), only = process.argv[3] ? process.argv[3].split(',') : null;
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await sigNoticeChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs, runsTool: (id) => !only || only.includes(id) });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('PDF SIGNATURE LINE E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('PDF SIGNATURE LINE E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
