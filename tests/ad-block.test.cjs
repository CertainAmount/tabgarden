// tests/ad-block.cjs on made-up cases, then in Chromium. Exit code 0 when every case holds.
//  1. isAdUrl / isAdHost / the path rules (case and percent-encoding), the resolver rules, the context options.
//  2. isBlockedConsole: only Chromium's message about a request the layers stopped.
//  3. A page served by tests/serve.cjs from a temporary folder (never dist/) asks for a sample host of every host
//     pattern, the path rules, an unlisted host, the live site's host, and tries six ways out to listed hosts: a
//     service worker's fetch, a WebSocket, a 302 from the page's own address, navigator.sendBeacon, a fetch inside an
//     iframe and a fetch inside a dedicated Worker. Chromium resolves every other host name to a local counting server
//     (it reads the Host header, or the server name of a TLS hello), so no request of this test leaves the machine.
//       A  no layer: every one of those hosts reaches the counting server (each check below can fail)
//       B  the start argument only (service workers allowed, no route): no listed host reaches it; the unlisted host,
//          the live site's host and www.google.com still do (the wildcard and name.* forms work in Chromium)
//       C  all three layers: no listed host and no path rule reaches it; every listed http(s) request of the page
//          fails with ERR_BLOCKED_BY_CLIENT and gets no response; the page's own console error is still an error and
//          the only one (a sandboxed iframe included: the service worker block must not throw there).
// Not covered (no layer stops it): a redirect from an unlisted address to a path rule (www.google.com/pagead/…,
// /cdn-cgi/rum on another host); context.route does not see the second leg of a redirect.
// Usage: node tests/ad-block.test.cjs   (one browser at a time, three in turn; test tool paths: tests/paths.cjs)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const assert = require('assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const paths = require('./paths.cjs');
const { chromium } = require(paths.pwCore);
const { serve } = require('./serve.cjs');
const ab = require('./ad-block.cjs');
const { blockAds, isAdUrl, isAdHost, list } = ab;

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

// ---------- 1. the rules ----------
for (const e of list.hosts) ok(typeof e.pattern === 'string' && e.what && e.source && (e.check === true || /^https:\/\//.test(e.source)), `ad-hosts.json ${e.pattern}: pattern, what, and an https source (or check: true)`);
for (const e of list.paths) ok(/^\/[a-z0-9/-]+$/.test(e.pattern) && e.what && e.source && (e.check === true || /^https:\/\//.test(e.source)), `ad-hosts.json path ${e.pattern}`);
// sample hosts that each pattern must match: the bare and a sub host for *.x, two endings for name.*
const samples = [...new Set(list.hosts.flatMap((e) => e.pattern.startsWith('*.') ? [e.pattern.slice(2), 'a1.' + e.pattern.slice(2)] : e.pattern.endsWith('.*') ? [e.pattern.slice(0, -1) + 'com', e.pattern.slice(0, -1) + 'co.kr'] : [e.pattern]))];
for (const h of samples) for (const s of ['https', 'http', 'ws', 'wss']) ok(isAdUrl(`${s}://${h}/x.js?y=1`) && isAdHost(`${s}://${h}/`), `blocked: ${s}://${h}`);
for (const u of ['https://tabgarden.com/cdn-cgi/rum', 'https://tabgarden.com/CDN-CGI/rum', 'https://tabgarden.com/cdn-cgi/%72um', 'https://tabgarden.com/cdn-cgi/%2572um',
  'https://tabgarden.com/cdn-cgi/RUM?a=1', 'http://127.0.0.1:9/cdn-cgi/rum/x', 'https://www.google.com/pagead/1-conversion', 'https://www.google.com/PageAd/x', 'https://www.google.com/%70agead/x', 'https://www.google.com/adsense/search'])
  ok(isAdUrl(u), 'path rule: ' + u);
for (const u of ['https://tabgarden.com/en/merge-pdf/', 'https://tabgarden.com/cdn-cgi/rumx', 'https://www.google.com/', 'https://www.google.com/search?q=pagead', 'https://example.org/pagead/x',
  'https://notdoubleclick.net/a', 'https://googlesyndication.com.example.org/a', 'https://doubleclick.net.example.org/', 'https://adservice.google/', 'https://fonts.googleapis.com/x',
  'https://tabgarden.pages.dev/', 'ws://tabgarden.com/', 'data:text/javascript,1', 'blob:https://tabgarden.com/1', 'not a url'])
  ok(!isAdUrl(u), 'not blocked: ' + u);
{
  const rules = ab.resolverRules().split(', ');
  for (const e of list.hosts) ok(rules.includes(`MAP ${e.pattern} ~NOTFOUND`), 'resolver rule for ' + e.pattern);
  ok(rules.every((r) => /^MAP [a-z0-9.*-]+ ~NOTFOUND$/.test(r)), 'resolver rules are MAP <host> ~NOTFOUND only');
  ok(!rules.some((r) => /tabgarden|www\.google\.com /.test(r)), 'the live host and www.google.com are not in the resolver rules');
  const a = ab.launchArgs('MAP * 1.2.3.4'); eq(a.length, 1, 'one start argument'); ok(a[0].startsWith('--host-resolver-rules=MAP ') && a[0].endsWith(', MAP * 1.2.3.4'), 'extra rules come after the listed hosts');
}

(async () => {
  // ---------- 2. which console messages count as a stopped request's ----------
  const fakeCtx = { addInitScript: async (f) => { fakeCtx.init = f; }, route: async (match, handler) => { fakeCtx.match = match; fakeCtx.handler = handler; } };
  const ads = await blockAds(fakeCtx);
  const AD = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-0';
  ok(fakeCtx.match(new URL(AD)) && fakeCtx.match(new URL('https://tabgarden.com/cdn-cgi/rum')) && !fakeCtx.match(new URL('https://tabgarden.com/')), 'the route matches listed URLs only');
  let aborted = null; await fakeCtx.handler({ request: () => ({ url: () => AD }), abort: (c) => { aborted = c; } });
  eq([aborted, ads.blocked], ['blockedbyclient', [AD]], 'a matched request is aborted as blocked by client and recorded');
  const msg = (type, text, url) => ({ type: () => type, text: () => text, location: () => ({ url }) });
  const B = 'Failed to load resource: net::ERR_BLOCKED_BY_CLIENT', NR = 'Failed to load resource: net::ERR_NAME_NOT_RESOLVED';
  ok(ads.isBlockedConsole(msg('error', B + '.Inspector', AD)), 'the aborted request\'s own message is set apart');
  ok(!ads.isBlockedConsole(msg('error', B, 'https://tabgarden.com/assets/x.js')), 'the same text about a URL of the site is an error');
  ok(!ads.isBlockedConsole(msg('error', B, 'https://tpc.googlesyndication.com/never-requested.js')), 'about a listed URL the route did not abort: an error');
  ok(ads.isBlockedConsole(msg('error', NR, 'https://a1.doubleclick.net/x')), 'a listed host that did not resolve: set apart');
  ok(!ads.isBlockedConsole(msg('error', NR, 'https://tabgarden.com/x')), 'the site\'s host that did not resolve: an error');
  ok(!ads.isBlockedConsole(msg('error', NR, 'https://www.google.com/pagead/x')), 'a path rule\'s host that did not resolve: an error (the resolver does not block it)');
  ok(ads.isBlockedConsole(msg('error', "WebSocket connection to 'ws://a1.googlesyndication.com/' failed: Error in connection establishment: net::ERR_NAME_NOT_RESOLVED", 'http://127.0.0.1:1/')), 'a WebSocket to a listed host: set apart');
  ok(!ads.isBlockedConsole(msg('error', "WebSocket connection to 'wss://tabgarden.com/' failed: Error in connection establishment: net::ERR_NAME_NOT_RESOLVED", 'http://127.0.0.1:1/')), 'a WebSocket to the site: an error');
  ok(!ads.isBlockedConsole(msg('error', 'Failed to load resource: net::ERR_FAILED', AD)), 'another failure of a blocked URL: an error');
  ok(!ads.isBlockedConsole(msg('error', 'Uncaught TypeError: x is not a function', AD)), 'a script error located in an ad URL: an error');
  ok(!ads.isBlockedConsole(msg('warning', B, AD)), 'only messages of type error are set apart');

  // ---------- 3. in Chromium ----------
  // the counting server: every TCP connection Chromium opens to any other host name lands here; the host is read from
  // the Host header of plain HTTP (WebSocket included) or from the server name of a TLS client hello (HSTS upgrades)
  const seen = [];
  const sni = (b) => { // RFC 8446 4.1.2 / RFC 6066 3: record(5) handshake(4) version(2) random(32) session id, ciphers, compression, extensions
    try {
      if (b[0] !== 0x16 || b[5] !== 0x01) return null;
      let i = 9 + 2 + 32; i += 1 + b[i]; i += 2 + b.readUInt16BE(i); i += 1 + b[i];
      const end = i + 2 + b.readUInt16BE(i); i += 2;
      while (i + 4 <= end) { const type = b.readUInt16BE(i), len = b.readUInt16BE(i + 2); if (type === 0) return b.slice(i + 9, i + 9 + b.readUInt16BE(i + 7)).toString('latin1'); i += 4 + len; }
    } catch {}
    return null;
  };
  const sink = net.createServer((sock) => {
    sock.once('data', (d) => {
      const head = d.toString('latin1');
      if (/^[A-Z]+ [^\r\n]* HTTP\/1\.[01]\r\n/.test(head)) {
        seen.push((((/\r\nhost: *([^\r\n:]+)/i.exec(head) || [])[1]) || '?').toLowerCase());
        return sock.end('HTTP/1.1 200 OK\r\ncontent-type: text/javascript\r\naccess-control-allow-origin: *\r\ncontent-length: 2\r\nconnection: close\r\n\r\n;\n');
      }
      seen.push((sni(d) || '(unreadable)').toLowerCase()); sock.destroy();
    });
    sock.on('error', () => {});
  });
  await new Promise((r) => sink.listen(0, '127.0.0.1', r));
  const SINK_RULE = `MAP * 127.0.0.1:${sink.address().port}, EXCLUDE 127.0.0.1`;
  // the page and its helpers, in a temporary folder served by tests/serve.cjs (not dist/)
  const WAYS = { sw: 'sw.a1.doubleclick.net', ws: 'ws.a1.googlesyndication.com', redirect: 'redir.a1.doubleclick.net', beacon: 'beacon.a1.google-analytics.com', iframe: 'iframe.a1.doubleclick.net', worker: 'worker.a1.doubleclick.net' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-block-'));
  const w = (f, t) => fs.writeFileSync(path.join(dir, f), t);
  w('own.js', 'window.own = 1;\n');
  w('_redirects', `/go http://${WAYS.redirect}/r 302\n`);
  w('sw.js', `self.addEventListener('install', (e) => e.waitUntil(fetch('http://${WAYS.sw}/s', { mode: 'no-cors' }).catch(() => {})));\n`);
  w('worker.js', `fetch('http://${WAYS.worker}/w', { mode: 'no-cors' }).catch(() => {}).then(() => postMessage('done'));\n`);
  w('frame.html', `<!doctype html><title>f</title><script>fetch('http://${WAYS.iframe}/f', { mode: 'no-cors' }).catch(() => {}).then(() => parent.postMessage('iframe', '*'));</script>\n`);
  const tags = samples.map((h) => `<script src="http://${h}/s.js"></script>`).join('\n');
  w('index.html', `<!doctype html><html><head><title>t</title>
<script src="/own.js"></script>
<script src="http://unlisted.example.test/ok.js"></script>
<script src="http://tabgarden.com/live-host.js"></script>
${tags}
<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"0"}'></script>
</head><body><img src="http://googleads.g.doubleclick.net/pagead/viewthroughconversion/1/" alt="">
<iframe src="http://googleads.g.doubleclick.net/pagead/ads?client=ca-pub-0" title="t"></iframe>
<iframe src="/frame.html" title="f"></iframe>
<iframe sandbox="allow-scripts" srcdoc="<p>sandboxed</p>" title="s"></iframe>
<script>
console.error('own page error');
window.done = {};
const nc = { mode: 'no-cors' };
for (const p of ['/cdn-cgi/rum', '/CDN-CGI/rum', '/cdn-cgi/%72um']) fetch(p, { method: 'POST', body: '{}' }).catch(() => {});
fetch('http://cloudflareinsights.com/cdn-cgi/rum', { ...nc, method: 'POST', body: '{}' }).catch(() => {});
Promise.all([fetch('http://www.google.com/pagead/1-conversion', nc), fetch('http://www.google.com/search?q=1', nc)].map((p) => p.catch(() => {}))).then(() => { done.paths = 1; });
addEventListener('message', (e) => { if (e.data === 'iframe') done.iframe = 1; });
Promise.race([navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).then(() => 1, () => 'rejected'), new Promise((r) => setTimeout(() => r('never settled'), 3000))]).then((v) => { done.sw = v; });
try { const s = new WebSocket('ws://${WAYS.ws}/'); s.onerror = s.onopen = s.onclose = () => { done.ws = 1; }; } catch (e) { done.ws = 'threw'; }
fetch('/go', nc).catch(() => {}).then(() => { done.redirect = 1; });
done.beacon = navigator.sendBeacon('http://${WAYS.beacon}/b', 'x') ? 1 : 'refused';
const wk = new Worker('/worker.js'); wk.onmessage = () => { done.worker = 1; };
</script></body></html>`);
  const server = await serve(dir, 0, { keepAlive: false });
  const base = `http://127.0.0.1:${server.address().port}`;
  const said = [];
  async function load({ resolver, layers }) {
    seen.length = 0;
    const b = await chromium.launch({ executablePath: paths.chromeBin, args: ['--no-sandbox', ...(resolver ? ab.launchArgs(SINK_RULE) : [`--host-resolver-rules=${SINK_RULE}`])] });
    try {
      const ctx = await b.newContext();
      const ads = layers ? await blockAds(ctx) : null;
      const p = await ctx.newPage();
      const ev = { requested: [], failed: [], answered: [], errors: [], apart: [] };
      ev.legs = [];
      p.on('request', (r) => (r.redirectedFrom() ? ev.legs : ev.requested).push(r.url()));
      p.on('requestfailed', (r) => ev.failed.push([r.url(), (r.failure() || {}).errorText]));
      p.on('response', (r) => ev.answered.push(r.url()));
      p.on('console', (m) => { if (m.type() === 'error') (ads && ads.isBlockedConsole(m) ? ev.apart : ev.errors).push(m.text()); });
      p.on('pageerror', (e) => ev.errors.push('pageerror: ' + e.message));
      await p.goto(base + '/', { waitUntil: 'load' });
      await p.waitForFunction(() => ['paths', 'iframe', 'sw', 'ws', 'redirect', 'beacon', 'worker'].every((k) => window.done[k]), null, { timeout: 20000 })
        .catch(async (e) => { throw new Error(`the page did not finish its ways out: done = ${JSON.stringify(await p.evaluate(() => window.done))}, errors ${JSON.stringify(ev.errors)}: ${e.message}`); });
      ev.done = await p.evaluate(() => window.done);
      await p.waitForLoadState('networkidle');
      // what is still on its way (a beacon, a service worker's fetch) reaches the counting server or not: give it a second
      await p.waitForTimeout(1000);
      ev.own = await p.evaluate(() => window.own);
      ev.blocked = ads ? [...ads.blocked] : [];
      ev.seen = [...seen];
      await ctx.close();
      return ev;
    } finally { await b.close(); }
  }
  const listedSeen = (s) => s.filter((h) => isAdHost('http://' + h + '/'));
  try {
    // A: no layer. Every way out and every sample host reaches the counting server, so a 0 below means stopped
    const A = await load({ resolver: false, layers: false });
    for (const [way, h] of Object.entries(WAYS)) ok(A.seen.includes(h), `A (no layer): ${way} reaches the counting server (${h})`);
    for (const h of samples) ok(A.seen.includes(h), `A (no layer): ${h} reaches the counting server`);
    ok(A.seen.includes('www.google.com') && A.seen.includes('unlisted.example.test') && A.seen.includes('tabgarden.com'), 'A: www.google.com, the unlisted host and the live host reach it');
    eq(A.done.sw, 1, 'A: the service worker was installed');
    ok(A.requested.some((u) => /^http:\/\/127\.0\.0\.1:\d+\/cdn-cgi\/rum$/.test(u)), 'A: the page reports to its own /cdn-cgi/rum');
    said.push(`A no layer: ${A.seen.length} connections, ${listedSeen(A.seen).length} to listed hosts`);

    // B: the start argument only. Service workers allowed, no route: name resolution alone stops every listed host
    const Bv = await load({ resolver: true, layers: false });
    eq(listedSeen(Bv.seen), [], 'B (start argument only): no listed host reaches the counting server');
    eq(Bv.done.sw, 1, 'B: the service worker was installed (its fetch was stopped by name resolution)');
    for (const h of ['www.google.com', 'unlisted.example.test', 'tabgarden.com']) ok(Bv.seen.includes(h), `B: ${h} still resolves`);
    said.push(`B start argument only: ${Bv.seen.length} connections, 0 to listed hosts`);

    // C: all three layers
    const C = await load({ resolver: true, layers: true });
    eq(listedSeen(C.seen), [], 'C (all layers): no listed host reaches the counting server');
    eq(C.seen.filter((h) => h === 'www.google.com').length, 1, 'C: www.google.com is reached once (the search, not /pagead)');
    eq(C.done.sw, 'never settled', 'C: service workers are not registered (register() never settles)');
    const adReq = C.requested.filter((u) => isAdUrl(u) && /^https?:/.test(u));
    for (const h of samples) ok(adReq.some((u) => new URL(u).hostname === h), `C: the page asked for ${h} (the route was reached)`);
    for (const re of [/^http:\/\/127\.0\.0\.1:\d+\/cdn-cgi\/rum$/, /\/CDN-CGI\/rum$/, /\/cdn-cgi\/%72um$/, /^http:\/\/www\.google\.com\/pagead\//]) ok(adReq.some((u) => re.test(u)), 'C: the page asked for ' + re);
    for (const u of adReq) ok(C.failed.some(([f, t]) => f === u && /^net::ERR_BLOCKED_BY_CLIENT\b/.test(t)), 'C: failed as blocked by client: ' + u);
    // which layer stops which way: the route sees sendBeacon, a fetch in an iframe and one in a dedicated Worker; it does
    // not see a WebSocket or the 302's second leg (name resolution stops those; in B also the service worker's fetch)
    for (const way of ['beacon', 'iframe', 'worker']) ok(C.blocked.some((u) => new URL(u).hostname === WAYS[way]), `C: the route aborted the ${way} request`);
    for (const way of ['ws', 'redirect']) ok(!C.blocked.some((u) => new URL(u).hostname === WAYS[way]), `C: the route did not see the ${way} request (name resolution stopped it)`);
    // the second leg of the 302: not seen by the route, stopped by name resolution
    eq(C.legs.filter((u) => isAdUrl(u)), [`http://${WAYS.redirect}/r`], 'C: the redirect\'s second leg to a listed host was asked for');
    ok(C.failed.some(([f, t]) => f === `http://${WAYS.redirect}/r` && t === 'net::ERR_NAME_NOT_RESOLVED'), 'C: and failed as a name that does not resolve');
    eq(C.answered.filter((u) => isAdUrl(u)), [], 'C: no listed request got a response');
    eq([...new Set(adReq)].sort(), [...new Set(C.blocked)].sort(), 'C: blockAds recorded exactly the listed requests the page made');
    ok(C.answered.includes(base + '/own.js') && C.own === 1, 'C: the page\'s own script still loads and runs');
    ok(C.answered.some((u) => u.startsWith('http://unlisted.example.test/')) && C.answered.some((u) => u.startsWith('http://tabgarden.com/')), 'C: the unlisted and the live host still load');
    eq(C.errors, ['own page error'], 'C: the page\'s own console error is still an error, and nothing else is');
    ok(C.apart.length > 0, `C: stopped requests' console messages set apart: ${C.apart.length}`);
    said.push(`C all layers: ${C.blocked.length} requests aborted by the route, 0 connections to listed hosts or path rules, ${C.apart.length} console messages set apart`);
  } finally {
    server.close(); sink.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(said.join('; '));
  console.log(`ad-block.test: ${n} checks (${list.hosts.length} host patterns, ${list.paths.length} path rules; ${samples.length} sample hosts and 6 ways out in Chromium)`);
})().catch((e) => { console.error(e); process.exit(1); });
