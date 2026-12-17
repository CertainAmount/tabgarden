// Browser checks of the status line at the end of a run (src/common.js run and setStatus, style.css .status > .ln;
// 2026-12-16): a run that ends with two notes or more shows "Done. Please note:", each note, "(+N more, listed below)" and the saving
// sentence on lines of their own (each one's box starts below the one before), at 360 px (a phone, touch) and 1440 px;
// the line's text (textContent) is the one sentence it was before, the parts with one space between them, every part
// text only, put in with one change (one record of a MutationObserver: a live region reads it once). A run that ends
// without notes, or with one (Compress Image, a.jpg within its target), keeps the plain text line (no element in it).
// Samples: WhatsApp Chat to Excel c06 (four notes) and c03 (three; again under a file name holding markup, which the
// saving sentence carries: text only, not run), made by research/whatsapp-chat-to-excel/make_samples.mjs; Merge PDF
// three.pdf + two.pdf (no note). The status
// line's height and the empty height left at the bottom of the tool box (held by src/common.js holdBelow) are written
// to the results (measured, not asserted). Called from e2e.cjs (section status-lines).
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { pathToFileURL } = require('url');
const AB = require('./ad-block.cjs'); // (every context: no ad or statistics request leaves it)
const { samples } = require('./wa-chat-samples.cjs');

async function statusLineChecks({ browser, base, results, external, errors, FIX, ROOT }) {
  const { UI } = await import(pathToFileURL(path.join(ROOT, 'tools.mjs')).href);
  const { COPY_SAYS } = await import(pathToFileURL(path.join(ROOT, 'src/wa-chat-sheet.js')).href);
  const fmt = (s, v) => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m));
  const DEV = samples(false);
  // c03 again under a name holding markup: the saving sentence, one of the parts, carries it (it must stay text)
  const odd = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tg-status-lines-')), '<img src=x onerror="window.__x=1">&amp; c03.txt');
  fs.copyFileSync(path.join(DEV, 'c03-ask-dmy.txt'), odd);
  const until = WAIT.untilFor('status-lines: ', 120000, { rounds: true }); // tests/wait.cjs (polls: the page's CSP has no 'unsafe-eval')
  const open = async (id, w) => {
    const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: w, height: w < 1000 ? 800 : 900 }, ...(w < 1000 ? { isMobile: true, hasTouch: true } : {}) });
    await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`status-lines ${id}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`status-lines ${id}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(`${base}/en/${id}/`, { waitUntil: 'networkidle' });
    return [ctx, pg];
  };
  // the changes to the status line's children from Start on (src/common.js sets the working line, then the last one)
  const watch = (pg) => pg.evaluate(() => { const s = document.getElementById('status'); window.__stRec = []; new MutationObserver((rs) => { for (const r of rs) if (r.type === 'childList') window.__stRec.push([...r.addedNodes].map((n) => (n.nodeType === 1 ? n.tagName + '.' + n.className : '#text'))); }).observe(s, { childList: true }); });
  const start = async (pg) => { await watch(pg); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); };
  const look = (pg) => pg.evaluate(() => {
    const s = document.getElementById('status'), box = document.querySelector('main > .tool'), b = box.getBoundingClientRect();
    const bottom = Math.max(...[...box.children].filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect().bottom));
    return { cls: s.className, text: s.textContent, h: Math.round(s.getBoundingClientRect().height), kids: s.childElementCount,
      nodes: [...s.childNodes].map((n) => (n.nodeType === 3 ? { t: n.data } : { tag: n.tagName, cls: n.className, inner: n.childElementCount, text: n.textContent, top: n.getBoundingClientRect().top, bottom: n.getBoundingClientRect().bottom })),
      file: (document.querySelector('#output a.dl') || { getAttribute: () => null }).getAttribute('download'), rec: window.__stRec,
      wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      empty: Math.round(b.bottom - bottom - parseFloat(getComputedStyle(box).paddingBottom)) };
  });
  const said = [];
  for (const w of [360, 1440]) {
    // c06: four notes (its line before the first message and the three every copy says); c03: those three alone
    for (const [f, n] of [['c06-bom-crlf.txt', 4], ['c03-ask-dmy.txt', 3], [odd, 3]]) {
      const [ctx, pg] = await open('whatsapp-chat-to-excel', w);
      await pg.setInputFiles('#file', f === odd ? odd : path.join(DEV, f));
      await until(pg, () => !!document.querySelector('#wh-error') || !!document.querySelector('#wh-table'), 'the preview');
      const q = await pg.$('#wh-order-dmy'); if (q && await q.isVisible()) await pg.check('#wh-order-dmy');
      await start(pg);
      const r = await look(pg), at = `${w} px ${f === odd ? 'c03 under a markup name' : f}`;
      assert.equal(await pg.evaluate(() => window.__x === 1), false, `${at}: a file name ran as markup`);
      assert.equal(r.cls, 'status ok notes', `${at}: ${r.cls}`);
      const spans = r.nodes.filter((x) => x.tag), gaps = r.nodes.filter((x) => !x.tag);
      // the parts: the lead, three notes, "(+1 more…)" when there are four, the saving sentence
      assert.equal(spans.length, 1 + 3 + (n > 3 ? 1 : 0) + 1, `${at}: one part each: ` + JSON.stringify(r.nodes).slice(0, 1500));
      assert.ok(spans.every((x) => x.tag === 'SPAN' && x.cls === 'ln' && x.inner === 0), `${at}: every part a span.ln of text only`);
      assert.deepEqual(r.nodes.map((x) => (x.tag ? 'span' : x.t)), spans.flatMap((x, i) => (i ? [' ', 'span'] : ['span'])), `${at}: one space between the parts, nothing else`);
      const notes = spans.slice(1, 4).map((x) => x.text);
      assert.ok(new Set(notes).size === 3 && notes.every((x) => COPY_SAYS.includes(x) || /^Lines with text before the first message/.test(x)), `${at}: three of the file's notes: ` + notes.join(' | '));
      // the text as it was: one sentence, built here from the page's strings
      const old = [UI.en.doneNotes, ...notes, ...(n > 3 ? [fmt(UI.en.moreNotes, { n: n - 3 })] : []), fmt(UI.en.autoSaved, { file: r.file })].join(' ');
      assert.equal(r.text, old, `${at}: the status line's text is the sentence it was`);
      // each part on a line of its own
      for (let i = 1; i < spans.length; i++) assert.ok(spans[i].top >= spans[i - 1].bottom - 0.5, `${at}: part ${i + 1} starts below part ${i}: ${spans[i].top} < ${spans[i - 1].bottom}`);
      // put in at once: the last change adds every part and space in one record
      const last = r.rec[r.rec.length - 1] || [];
      assert.equal(last.filter((x) => x === 'SPAN.ln').length, spans.length, `${at}: the parts put in with one change: ` + JSON.stringify(r.rec).slice(0, 600));
      assert.equal(r.rec.filter((x) => x.includes('SPAN.ln')).length, 1, `${at}: one change with parts`);
      assert.ok(r.wide <= 0, `${at}: sideways scroll ${r.wide}`);
      if (f === odd) assert.ok(r.file.includes('onerror') && r.text.includes(r.file), `${at}: the name with markup said as text: ${r.file}`);
      said.push(`${at.replace(/-[a-z0-9-]+\.txt/, '')} (${n} notes): ${spans.length} lines, status ${r.h} px, box empty below ${r.empty} px`);
      await ctx.close();
    }
    { // one note (Compress Image, a target the file is already within): "Done. Please note:" and the one sentence, text only
      const [ctx, pg] = await open('compress-image', w);
      await pg.setInputFiles('#file', path.join(FIX, 'a.jpg'));
      await pg.fill('#target', '1000000000000');
      await start(pg);
      const r = await look(pg);
      assert.equal(r.cls, 'status ok notes', `${w} px compress-image one note: ${r.cls} ${r.text}`);
      assert.equal(r.kids, 0, `${w} px compress-image: the line with one note is text only`);
      assert.ok(r.text.startsWith(`${UI.en.doneNotes} a.jpg is already `) && r.text.endsWith(fmt(UI.en.autoSaved, { file: r.file })), `${w} px compress-image: one sentence: ${r.text}`);
      said.push(`${w} compress-image (1 note): text only, status ${r.h} px`);
      await ctx.close();
    }
    { // no note: the plain line as before (text, no element)
      const [ctx, pg] = await open('merge-pdf', w);
      await pg.setInputFiles('#file', [path.join(FIX, 'three.pdf'), path.join(FIX, 'two.pdf')]);
      await start(pg);
      const r = await look(pg);
      assert.equal(r.cls, 'status ok', `${w} px merge-pdf: ${r.cls} ${r.text}`);
      assert.equal(r.kids, 0, `${w} px merge-pdf: the line without notes is text only`);
      assert.equal(r.text, `${UI.en.done} ${fmt(UI.en.autoSaved, { file: r.file })}`, `${w} px merge-pdf: the short line`);
      said.push(`${w} merge-pdf (no note): text only, status ${r.h} px, box empty below ${r.empty} px`);
      await ctx.close();
    }
  }
  results.push('status lines: ' + said.join('; '));
}
module.exports = { statusLineChecks };
