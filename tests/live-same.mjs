// After a deploy: wait until the live site serves exactly the dist that was deployed, not only its manifest.json and
// sitemap.xml (deploy.sh stage e). Cloudflare can hand out a hashed asset or a font later than the manifest; twice on
// 2026-11-30 (15th and 26th deploys) verify-live.sh in stage g then failed although the deploy had gone out, and passed
// a few minutes later by hand.
// Usage: node tests/live-same.mjs <base-url> <dist folder> [--interval 20] [--max 600] [--max-requests 3000]
// Checked, against the bytes in dist (no request to any other host, no npm registry):
//  - every file of dist/assets/manifest.json under its plain and its content-hashed path (the scripts, style sheets,
//    WebAssembly and vendored files verify-live.sh checks), SHA-256 equal to the dist file
//  - every file inside each manifest folder (PDF.js character maps, standard fonts) under the plain and the hashed folder
//  - every page of dist/sitemap.xml and the 404 page: names every hashed path the dist page names (the live page also
//    carries Cloudflare's analytics tag, so its bytes are not compared)
// A pass asks only for what has not matched yet; between passes it waits --interval seconds; after --max seconds it
// stops with exit 1 and lists what still differs; it also stops once --max-requests requests were sent (a site that
// stays different everywhere is not asked 509 x 30 times). Exit 0: everything matched (one line: checks, passes, seconds).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? Number(args[i + 1]) : d; };
const [BASE_RAW, DIST] = args;
if (!BASE_RAW || !DIST) { console.error('usage: node tests/live-same.mjs <base-url> <dist folder> [--interval s] [--max s]'); process.exit(2); }
const BASE = BASE_RAW.replace(/\/$/, ''), INTERVAL = opt('--interval', 20), MAX = opt('--max', 600), MAX_REQ = opt('--max-requests', 3000);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const readDist = (p) => fs.readFileSync(path.join(DIST, decodeURIComponent(p)));

const man = JSON.parse(readDist('/assets/manifest.json'));
const checks = []; // { what, url, test(buf) -> '' when it matches, else why }
const same = (want) => (buf) => (sha(buf) === want ? '' : 'other bytes');
for (const [plain, a] of Object.entries(man.files || {})) {
  const want = sha(readDist(plain));
  for (const u of new Set([plain, a.url])) checks.push({ url: u, test: same(want) });
}
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)).map((f) => e.name + '/' + f) : [e.name]));
for (const [plain, d] of Object.entries(man.dirs || {})) {
  for (const f of walk(path.join(DIST, plain))) {
    const want = sha(readDist(plain + f));
    for (const pre of new Set([plain, d.url])) checks.push({ url: pre + f.split('/').map(encodeURIComponent).join('/'), test: same(want) });
  }
}
const HASHED = /\/(?:assets|vendor)\/[^"'\s<>()]*\.[0-9a-f]{10}(?:\.h\.[a-z]+|\/)/g;
const pages = [...fs.readFileSync(path.join(DIST, 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
// the 404 page: the host answers /404.html with a redirect (308 to /404), so ask for a path that does not exist and
// expect status 404 with the page that dist/404.html is
const NO_PAGE = '/live-same-no-such-page';
for (const p of [...pages, NO_PAGE]) {
  const file = p === NO_PAGE ? '/404.html' : p.endsWith('/') ? p + 'index.html' : p;
  const refs = [...new Set(readDist(file).toString('utf8').match(HASHED) || [])];
  checks.push({ url: p, status: p === NO_PAGE ? 404 : 200, test: (buf) => { const t = buf.toString('utf8'), miss = refs.filter((r) => !t.includes(r)); return miss.length ? `does not name ${miss.slice(0, 2).join(', ')}${miss.length > 2 ? ` (+${miss.length - 2})` : ''}` : ''; } });
}

const t0 = Date.now();
let pending = checks, pass = 0, requests = 0;
const last = new Map();
async function one(c) {
  requests++;
  try {
    const r = await fetch(BASE + c.url, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
    const buf = Buffer.from(await r.arrayBuffer());
    const why = r.status !== (c.status || 200) ? `HTTP ${r.status}` : c.test(buf);
    if (why) last.set(c.url, why);
    return !why;
  } catch (e) { last.set(c.url, e.name === 'TimeoutError' ? 'no answer in 15 s' : String(e.cause?.code || e.message)); return false; }
}
for (;;) {
  pass++;
  const q = [...pending], still = [];
  await Promise.all(Array.from({ length: 8 }, async () => { while (q.length) { const c = q.shift(); if (!(await one(c))) still.push(c); } }));
  pending = still;
  const s = Math.round((Date.now() - t0) / 1000);
  if (!pending.length) { console.log(`live = dist: ${checks.length} checks (${pages.length + 1} pages, ${checks.length - pages.length - 1} files), ${pass} passes, ${requests} requests, ${s} s`); process.exit(0); }
  console.log(`pass ${pass} at ${s} s: ${pending.length} of ${checks.length} still differ, e.g. ${pending.slice(0, 3).map((c) => `${c.url} (${last.get(c.url)})`).join('; ')}`);
  if (s + INTERVAL > MAX || requests + pending.length > MAX_REQ) break;
  await new Promise((ok) => setTimeout(ok, INTERVAL * 1000));
}
for (const c of pending.slice(0, 20)) console.log(`differs: ${c.url} (${last.get(c.url)})`);
console.log(`live != dist after ${Math.round((Date.now() - t0) / 1000)} s and ${requests} requests: ${pending.length} of ${checks.length} checks still differ`);
process.exit(1);
