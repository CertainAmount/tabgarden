// After a deploy: open every page in the live sitemap and fail on any console error or page error.
// The local test server cannot reproduce what the hosting platform adds (e.g. Early Hints Link headers).
const { chromium } = require(process.env.PW_CORE || '/home/user/.cache/venture-tools/node_modules/playwright-core');
const BASE = process.argv[2] || 'https://tabgarden.com';
(async () => {
  const sm = await (await fetch(BASE + '/sitemap.xml')).text();
  const urls = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const b = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/home/user/.cache/ms-playwright/chromium-1134/chrome-linux/chrome', args: ['--no-sandbox'] });
  let bad = 0;
  for (const u of urls) {
    const p = await b.newPage(); const msgs = [];
    p.on('console', (m) => { if (m.type() === 'error') msgs.push(m.text()); });
    p.on('pageerror', (e) => msgs.push('pageerror: ' + e.message));
    await p.goto(u, { waitUntil: 'networkidle' }); await p.waitForTimeout(1000);
    if (msgs.length) { bad++; console.log('ERRORS', u, msgs); }
    await p.close();
  }
  await b.close();
  console.log(`${urls.length} pages, ${bad} with console errors`);
  process.exit(bad ? 1 : 0);
})();
