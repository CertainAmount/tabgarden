// Keeps automated browser runs from sending ad, ad measurement and visit-statistics requests (list and sources:
// tests/ad-hosts.json). AdSense program policies forbid inflating ad impressions by automated means, testing on live
// ads included; tests/live-console.cjs opens every live page 3 times per deploy. Three layers, all needed:
//   launchArgs()        Chromium start argument --host-resolver-rules: every listed host name resolves to nothing
//                       (~NOTFOUND), so no connection to it is opened from any page, frame, worker, service worker,
//                       WebSocket or redirect. This layer cannot see paths.
//   blockAds(context)   also keeps pages from registering a service worker (context.route does not see a service
//                       worker's requests): register() never settles, in every frame. Not Playwright's
//                       newContext({ serviceWorkers: 'block' }): in playwright-core 1.46 that throws "Cannot set properties
//                       of undefined (setting 'register')" as a page error in every frame that failed to load (a blocked
//                       ad iframe), which would fail tests/live-console.cjs for nothing.
//                       context.route aborts listed http(s) URLs, the path rules (/cdn-cgi/rum on any host,
//                       /pagead and /adsense on www.google.com) included, before they leave the browser
//                       (net::ERR_BLOCKED_BY_CLIENT). Not seen by context.route: WebSocket, service workers, the
//                       second leg of a redirect; for listed hosts the first layer stops those, for a path rule
//                       (a redirect to www.google.com/pagead/…) nothing does.
//   const ab = require('./ad-block.cjs');
//   const b = await chromium.launch({ args: [...ab.launchArgs()] });
//   const ctx = await b.newContext({ … }); const ads = await ab.blockAds(ctx);   // before the context's first page
//   ads.blocked            URLs aborted by the route so far
//   ads.isBlockedConsole(msg)  true only for Chromium's message about a request these layers stopped: ERR_BLOCKED_BY_CLIENT
//                          at a URL this context's route aborted, or ERR_NAME_NOT_RESOLVED for a listed host
// Every script that opens this site's live address in a browser must use both calls (tests/harness.test.mjs fails
// otherwise; tests/ad-block.test.cjs shows, against a local counting server, which ways out are closed).
const fs = require('fs'), path = require('path');
const LIST = JSON.parse(fs.readFileSync(path.join(__dirname, 'ad-hosts.json'), 'utf8'));

function hostRule(pattern) {
  if (pattern.startsWith('*.')) { const base = pattern.slice(2); return (h) => h === base || h.endsWith('.' + base); }
  if (pattern.endsWith('.*')) { const head = pattern.slice(0, -1); return (h) => h.startsWith(head) && h.length > head.length; }
  return (h) => h === pattern;
}
const hostRules = LIST.hosts.map((e) => hostRule(e.pattern.toLowerCase()));
const pathRules = LIST.paths.map((e) => ({ host: e.host ? e.host.toLowerCase() : null, p: e.pattern.toLowerCase() }));

// the path as a server would read it: percent-decoded (twice-encoded too), lower case
function normPath(p) {
  let s = p;
  for (let i = 0; i < 3; i++) { let d; try { d = decodeURIComponent(s); } catch { break; } if (d === s) break; s = d; }
  return s.toLowerCase();
}
const toUrl = (url) => { try { return typeof url === 'string' ? new URL(url) : url; } catch { return null; } };
const hostOf = (u) => u.hostname.toLowerCase().replace(/\.$/, '');
const WEB = new Set(['http:', 'https:', 'ws:', 'wss:']);

// true for a URL on a listed host (http, https, ws, wss)
function isAdHost(url) {
  const u = toUrl(url); if (!u || !WEB.has(u.protocol)) return false;
  return hostRules.some((r) => r(hostOf(u)));
}
// true for a URL that must not be requested: a listed host, or a path rule
function isAdUrl(url) {
  const u = toUrl(url); if (!u || !WEB.has(u.protocol)) return false;
  if (isAdHost(u)) return true;
  const h = hostOf(u), p = normPath(u.pathname);
  return pathRules.some((r) => (!r.host || r.host === h) && (p === r.p || p.startsWith(r.p + '/')));
}

// Chromium's --host-resolver-rules: one MAP <pattern> ~NOTFOUND per host pattern (*.x also as x itself); rules after
// these (extra, e.g. a test's MAP * 127.0.0.1:port) apply to every other host
function resolverRules() {
  return LIST.hosts.flatMap((e) => e.pattern.startsWith('*.') ? [e.pattern.slice(2), e.pattern] : [e.pattern]).map((p) => `MAP ${p} ~NOTFOUND`).join(', ');
}
const launchArgs = (extra) => [`--host-resolver-rules=${[resolverRules(), extra].filter(Boolean).join(', ')}`];

async function blockAds(context) {
  const blocked = [];
  // (reading navigator.serviceWorker throws in a sandboxed frame without allow-same-origin: such a frame has none to block)
  await context.addInitScript(() => { try { if (self.navigator && navigator.serviceWorker) navigator.serviceWorker.register = () => new Promise(() => {}); } catch {} });
  await context.route((u) => isAdUrl(u), (route) => { blocked.push(route.request().url()); return route.abort('blockedbyclient'); });
  const isBlockedConsole = (msg) => {
    if (msg.type() !== 'error') return false;
    const text = msg.text(), at = (msg.location() || {}).url || '';
    if (/net::ERR_BLOCKED_BY_CLIENT/.test(text)) return isAdUrl(at) && blocked.includes(at);
    if (/net::ERR_NAME_NOT_RESOLVED/.test(text)) { const ws = /^WebSocket connection to '([^']+)' failed/.exec(text); return isAdHost(at) || !!(ws && isAdHost(ws[1])); }
    return false;
  };
  return { blocked, isBlockedConsole };
}

// "N hosts and M paths" for a run's last line
const said = () => `${LIST.hosts.length} hosts and ${LIST.paths.length} path${LIST.paths.length === 1 ? '' : 's'}`;

module.exports = { blockAds, launchArgs, resolverRules, isAdUrl, isAdHost, normPath, said, list: LIST };
