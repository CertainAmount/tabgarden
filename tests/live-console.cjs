// After a deploy: open every page of the live site and fail on any console error or page error. The pages come from the
// live manifest.json, not from sitemap.xml, which leaves out the pages kept out of search (tests/site-pages.cjs).
// The local test server cannot reproduce what the hosting platform adds (e.g. Early Hints Link headers).
// Each page is opened RUNS times, each time in a fresh browser context (empty cache): once an error
// ("An import map is added after module script load was triggered") showed up on 0 to 3 of 3 loads of the
// same page, so one load per page can miss it. A response from this site that carries a Link header also
// fails the check: Pages turns <link rel=modulepreload> into such headers (Early Hints), which is what made
// the browser fetch modules before the import map and caused that error; build.mjs asks Pages not to send them.
// Every page must also answer 200 at its own address.
// Ad, ad measurement and visit-statistics requests are stopped (tests/ad-block.cjs: listed hosts resolve to nothing,
// service workers blocked, listed URLs aborted; list in tests/ad-hosts.json), so these loads show no ads and count no
// visits. Chromium's console message about such a stopped request (ERR_BLOCKED_BY_CLIENT at a URL this context aborted,
// ERR_NAME_NOT_RESOLVED for a listed host) is not an error of the page and is counted apart; every other console
// error still fails the page.
// A load that fails also says which requests had not finished, whether the response headers of each
// had come, and the hosting network's place that answered (colo): 2026-12-16, loads timed out on two pages in
// ten from one place and none from another, and the list is what told the two apart. It changes no verdict.
// Pages are checked LIVE_CONSOLE_JOBS at a time (4 by default; 2026-12-19: 96 pages x 3 loads one after another took
// 19 of a deploy's 61 minutes), each page in its own fresh contexts of the one browser, its RUNS loads one after
// another as before. The checks, what a failure records and the last line are the same at any number; a page's lines
// are printed when that page is done, so pages may come out of order.
// Usage: node tests/live-console.cjs [base URL] (RUNS=3 by default; test tool paths: tests/paths.cjs)
const { chromium } = require(require('./paths.cjs').pwCore);
const adBlock = require('./ad-block.cjs');
const { pagesOf } = require('./site-pages.cjs');
const BASE = process.argv[2] || 'https://tabgarden.com';
const RUNS = Number(process.env.RUNS || 3);
const JOBS = process.env.LIVE_CONSOLE_JOBS === undefined ? 4 : Number(process.env.LIVE_CONSOLE_JOBS);
if (!Number.isInteger(JOBS) || JOBS < 1 || JOBS > 8) { console.log(`LIVE_CONSOLE_JOBS=${JSON.stringify(process.env.LIVE_CONSOLE_JOBS)}: use a whole number from 1 to 8, or leave it unset for 4`); process.exit(1); }
(async () => {
  const origin = new URL(BASE).origin;
  const sm = await (await fetch(BASE + '/sitemap.xml')).text();
  const first = /<loc>([^<]+)<\/loc>/.exec(sm); // the addresses as the sitemap writes them (its host)
  if (!first) { console.log('no pages in the sitemap'); process.exit(1); }
  let site; try { site = pagesOf(await (await fetch(BASE + '/assets/manifest.json')).json(), sm); } catch (e) { console.log('cannot tell which pages the site has: ' + e.message); process.exit(1); }
  const urls = site.all.map((p) => new URL(p, first[1]).href);
  const b = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...adBlock.launchArgs()] });
  const colo = async () => { try { return /^colo=(\w+)/m.exec(await (await fetch(origin + '/cdn-cgi/trace', { signal: AbortSignal.timeout(10000) })).text())[1]; } catch { return 'a place not read'; } };
  let bad = 0, loads = 0, adRequests = 0;
  const page = async (u) => {
    const msgs = [];
    for (let run = 1; run <= RUNS; run++) {
      const ctx = await b.newContext(); const ads = await adBlock.blockAds(ctx); const p = await ctx.newPage();
      p.on('console', (m) => { if (m.type() === 'error' && !ads.isBlockedConsole(m)) msgs.push(`load ${run}: ${m.text()}`); });
      p.on('pageerror', (e) => msgs.push(`load ${run}: pageerror: ${e.message}`));
      // header checks are collected and awaited before the context closes, so none is lost or left pending
      const checks = [], open = new Map();
      p.on('request', (r) => open.set(r, 'not received'));
      for (const done of ['requestfinished', 'requestfailed']) p.on(done, (r) => open.delete(r));
      p.on('response', (r) => {
        if (open.has(r.request())) open.set(r.request(), 'received');
        if (!r.url().startsWith(origin)) return;
        checks.push(r.headerValue('link').then((link) => { if (link) msgs.push(`load ${run}: Link header on ${r.url()}: ${link.slice(0, 200)}`); }, (e) => msgs.push(`load ${run}: headers of ${r.url()} not readable: ${e.message}`)));
      });
      try {
        const res = await p.goto(u, { waitUntil: 'networkidle' });
        // every page must answer 200 itself (a redirect or a 404 page with no console error is still a failure)
        if (!res || res.status() !== 200 || res.url() !== u) msgs.push(`load ${run}: status ${res ? res.status() : 'none'}${res && res.url() !== u ? ' at ' + res.url() : ''}`);
        await p.waitForTimeout(1000);
      } catch (e) {
        msgs.push(`load ${run}: ${String(e).slice(0, 200)}`);
        const left = [...open].map(([r, head]) => `${r.url().slice(0, 160)} (response headers ${head})`);
        msgs.push(`load ${run}: at ${await colo()}, requests not finished: ${left.length ? left.slice(0, 5).join('; ') + (left.length > 5 ? `; and ${left.length - 5} more` : '') : 'none'}`);
      }
      await Promise.all(checks);
      loads++; adRequests += ads.blocked.length;
      await ctx.close();
    }
    if (msgs.length) { bad++; console.log('ERRORS', u, msgs); }
  };
  // JOBS workers take the next page of the list until none is left
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(JOBS, urls.length) }, async () => { while (next < urls.length) await page(urls[next++]); }));
  await b.close();
  console.log(`${urls.length} pages x ${RUNS} loads (${loads}), ${bad} pages with console errors, page errors, Link headers or a status other than 200; ads blocked: ${adBlock.said()}, ${adRequests} requests stopped`);
  process.exit(bad ? 1 : 0);
})();
