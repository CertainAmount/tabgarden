// After a deploy: open every page in the live sitemap and fail on any console error or page error.
// The local test server cannot reproduce what the hosting platform adds (e.g. Early Hints Link headers).
// Each page is opened RUNS times, each time in a fresh browser context (empty cache): in round 4 an error
// ("An import map is added after module script load was triggered") showed up on 0 to 3 of 3 loads of the
// same page, so one load per page can miss it. A response from this site that carries a Link header also
// fails the check: Pages turns <link rel=modulepreload> into such headers (Early Hints), which is what made
// the browser fetch modules before the import map and caused that error; build.mjs asks Pages not to send them.
// Every sitemap page must also answer 200 at its own address.
// Usage: node tests/live-console.cjs [base URL] (RUNS=3 by default)
const { chromium } = require(process.env.PW_CORE || '/home/user/.cache/venture-tools/node_modules/playwright-core');
const BASE = process.argv[2] || 'https://tabgarden.com';
const RUNS = Number(process.env.RUNS || 3);
(async () => {
  const origin = new URL(BASE).origin;
  const sm = await (await fetch(BASE + '/sitemap.xml')).text();
  const urls = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  if (!urls.length) { console.log('no pages in the sitemap'); process.exit(1); }
  const b = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/home/user/.cache/ms-playwright/chromium-1134/chrome-linux/chrome', args: ['--no-sandbox'] });
  let bad = 0, loads = 0;
  for (const u of urls) {
    const msgs = [];
    for (let run = 1; run <= RUNS; run++) {
      const ctx = await b.newContext(); const p = await ctx.newPage();
      p.on('console', (m) => { if (m.type() === 'error') msgs.push(`load ${run}: ${m.text()}`); });
      p.on('pageerror', (e) => msgs.push(`load ${run}: pageerror: ${e.message}`));
      // header checks are collected and awaited before the context closes, so none is lost or left pending
      const checks = [];
      p.on('response', (r) => {
        if (!r.url().startsWith(origin)) return;
        checks.push(r.headerValue('link').then((link) => { if (link) msgs.push(`load ${run}: Link header on ${r.url()}: ${link.slice(0, 200)}`); }, (e) => msgs.push(`load ${run}: headers of ${r.url()} not readable: ${e.message}`)));
      });
      try {
        const res = await p.goto(u, { waitUntil: 'networkidle' });
        // every sitemap page must answer 200 itself (a redirect or a 404 page with no console error is still a failure)
        if (!res || res.status() !== 200 || res.url() !== u) msgs.push(`load ${run}: status ${res ? res.status() : 'none'}${res && res.url() !== u ? ' at ' + res.url() : ''}`);
        await p.waitForTimeout(1000);
      } catch (e) { msgs.push(`load ${run}: ${String(e).slice(0, 200)}`); }
      await Promise.all(checks);
      loads++;
      await ctx.close();
    }
    if (msgs.length) { bad++; console.log('ERRORS', u, msgs); }
  }
  await b.close();
  console.log(`${urls.length} pages x ${RUNS} loads (${loads}), ${bad} pages with console errors, page errors, Link headers or a status other than 200`);
  process.exit(bad ? 1 : 0);
})();
