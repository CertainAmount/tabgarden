// Browser checks of the "Next:" line under Split PDF's results (src/common.js run option next, tools.mjs `next`;
// test R5 2026-12-10). The expected names, pages and label come from tools.mjs, not from this file: after a run that made
// files the line is there, last in the results, its links in the Tab order after the downloads, each to a page that
// answers 200 with that tool's name as its heading; none before a run, after an error, after a run that made no file (a
// size limit the file is within), and a new run takes the old one away (never two); 360 and 1440 px without sideways
// scroll, every link at least 24 x 24 px, axe light and dark at 360 px with the line. Another tool (Merge PDF) has no line,
// and only pages whose entry has `next` carry it in their strings. The distance from the first result link to the line
// and from the line to "Related tools" is written to the results (measured, not asserted).
// Console errors and requests to other hosts go to e2e.cjs's lists.
const fs = require('fs'), path = require('path'), assert = require('assert');

async function splitNextChecks({ browser, base, results, external, errors, axeJs, FIX, ROOT }) {
  const { TOOLS, UI } = await import(path.join(ROOT, 'tools.mjs'));
  const split = TOOLS.find((x) => x.id === 'split-pdf');
  assert.ok(Array.isArray(split.next) && split.next.length === 3, 'tools.mjs split-pdf next: three tools');
  const want = split.next.map((id) => ({ href: `/en/${id}/`, text: TOOLS.find((x) => x.id === id).name.en }));
  const said = [];
  const open = async (id, viewport = { width: 1280, height: 800 }) => {
    const ctx = await browser.newContext({ acceptDownloads: true, viewport }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`split-pdf-next ${id}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`split-pdf-next ${id}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(`${base}/en/${id}/`, { waitUntil: 'networkidle' });
    return [ctx, pg];
  };
  const finish = async (pg) => { await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 }); return pg.$eval('#status', (e) => e.className); };
  const start = async (pg) => { await pg.evaluate(() => { document.getElementById('status').className = 'status'; }); await pg.click('#run'); return finish(pg); };
  const line = (pg) => pg.$$eval('#output .nx-line', (ls) => ls.map((l) => ({ text: l.textContent, label: l.firstElementChild.textContent, links: [...l.querySelectorAll('a')].map((a) => ({ href: a.getAttribute('href'), text: a.textContent })), last: l === l.parentElement.lastElementChild, visible: l.checkVisibility() })));

  // every page's strings: `next` only where its entry has it (the other tools' pages are as before)
  for (const t of TOOLS.filter((x) => x.kind !== 'calc')) {
    const html = await (await fetch(`${base}/en/${t.id}/`)).text();
    const s = JSON.parse(html.match(/<script id="ui-strings" type="application\/json">([\s\S]*?)<\/script>/)[1]);
    assert.equal('next' in s, !!t.next, `${t.id}: next in its page strings`);
  }
  // the three pages: 200, their heading the name shown in the line
  for (const w of want) {
    const r = await fetch(base + w.href);
    assert.equal(r.status, 200, w.href);
    assert.equal(((await r.text()).match(/<h1>([^<]*)<\/h1>/) || [])[1], w.text, `${w.href}: its heading`);
  }

  { // none before a run, after errors, after a run that made no file; there after files were made; a new run takes it away
    const [ctx, pg] = await open('split-pdf');
    assert.deepEqual(await line(pg), [], 'no line before a file');
    await pg.setInputFiles('#file', path.join(FIX, 'three.pdf'));
    assert.deepEqual(await line(pg), [], 'no line before Start');
    await pg.fill('#ranges', 'abc');
    assert.ok(/\berr\b/.test(await start(pg)), 'abc: an error');
    assert.deepEqual(await line(pg), [], 'no line after an error');
    await pg.fill('#ranges', '');
    assert.ok(/\bok\b/.test(await start(pg)), 'every page');
    const [l] = await line(pg);
    assert.ok(l && (await line(pg)).length === 1, 'one line after a run that made files');
    assert.deepEqual([l.label, l.links, l.last, l.visible], [UI.en.nextLabel, want, true, true], 'the line: label, links from tools.mjs, last in the results, shown');
    // Tab order: the last download link, then the three links
    await pg.$$eval('#output a.dl', (as) => as[as.length - 1].focus());
    const order = [];
    for (let i = 0; i < 3; i++) { await pg.keyboard.press('Tab'); order.push(await pg.evaluate(() => document.activeElement.closest('.nx-line') ? document.activeElement.getAttribute('href') : document.activeElement.outerHTML.slice(0, 60))); }
    assert.deepEqual(order, want.map((w) => w.href), 'Tab after the last download goes through the three links');
    // a new run that fails: the line is gone with the results
    await pg.fill('#ranges', '9');
    assert.ok(/\berr\b/.test(await start(pg)), 'page 9 of 3: an error');
    assert.deepEqual(await line(pg), [], 'no line after the run again ended in an error');
    await pg.fill('#ranges', '1');
    assert.ok(/\bok\b/.test(await start(pg)), 'page 1');
    assert.equal((await line(pg)).length, 1, 'one line after one more run (not two)');
    await pg.fill('#ranges', '2'); await start(pg);
    assert.equal((await line(pg)).length, 1, 'one line after a second run in a row');
    // a run that ends in its own words without a file (the file is within the size typed): no line
    await pg.check('#sp-way-size'); await pg.click('.sz-presets button[data-mb="10"]');
    assert.ok(/\bok\b/.test(await start(pg)), 'within 10 MB');
    assert.equal(await pg.$$eval('#output a.dl', (a) => a.length), 0, 'no file made');
    assert.deepEqual(await line(pg), [], 'no line after a run that made no file');
    await pg.check('#sp-way-pages');
    // an encrypted file: an error, no line
    await pg.setInputFiles('#file', path.join(FIX, 'enc.pdf'));
    assert.ok(/\berr\b/.test(await start(pg)), 'enc.pdf: an error');
    assert.deepEqual(await line(pg), [], 'no line after the encrypted file');
    await ctx.close();
    said.push(`line "${UI.en.nextLabel} ${want.map((w) => w.text).join(', ')}" after files only (not before, not after 2 errors, the encrypted file or a run within the size), one per run, Tab after the downloads; the 3 pages 200`);
  }
  { // 360 and 1440 px: no sideways scroll, links at least 24 x 24, axe light and dark at 360 with the line; distances
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    const far = [];
    for (const w of [360, 1440]) {
      const [ctx, pg] = await open('split-pdf', { width: w, height: 800 });
      await pg.setInputFiles('#file', path.join(FIX, 'three.pdf'));
      assert.ok(/\bok\b/.test(await start(pg)), `${w} px: every page`);
      await pg.waitForSelector('#output .nx-line');
      const m = await pg.evaluate(() => {
        const y = (e) => Math.round(e.getBoundingClientRect().top + scrollY), nx = document.querySelector('#output .nx-line'), rel = document.getElementById('related-tools');
        return { wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...nx.querySelectorAll('a')].map((a) => a.getBoundingClientRect()).filter((r) => r.width < 24 || r.height < 24).length,
          result: y(document.querySelector('#output a.dl')), line: y(nx), related: rel ? y(rel) : null };
      });
      assert.equal(m.wide <= 0, true, `${w} px with the line: sideways scroll ${m.wide}`);
      assert.equal(m.small, 0, `${w} px: a link of the line under 24 x 24 px`);
      far.push(`${w} px: first result link at ${m.result}, line at ${m.line} (+${m.line - m.result}), Related tools at ${m.related}`);
      if (w === 360) for (const scheme of ['light', 'dark']) {
        await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${scheme} 360 px with the line: ${v.join(' | ')}`);
      }
      await ctx.close();
    }
    said.push('360 and 1440 px: no sideways scroll, links >= 24 px, axe 0 light/dark at 360; ' + far.join('; '));
  }
  { // another tool: no line after a run that made a file
    const [ctx, pg] = await open('merge-pdf');
    await pg.setInputFiles('#file', [path.join(FIX, 'three.pdf'), path.join(FIX, 'two.pdf')]);
    assert.ok(/\bok\b/.test(await start(pg)), 'merge-pdf ran');
    assert.ok((await pg.$$eval('#output a.dl', (a) => a.length)) >= 1, 'merge-pdf made a file');
    assert.deepEqual(await line(pg), [], 'merge-pdf: no line');
    await ctx.close();
    said.push('merge-pdf: no line; only pages whose entry has next carry it');
  }
  results.push('split-pdf next line: ' + said.join('; '));
}
module.exports = { splitNextChecks };
