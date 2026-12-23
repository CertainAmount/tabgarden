#!/usr/bin/env bash
# Check that https://tabgarden.com runs the code in this repository and nothing else. Usage: ./verify-live.sh [base-url]
# Needs node 18 or newer and tar. It downloads from the site and, for the vendored libraries, from registry.npmjs.org.
#
# What is checked (every check must pass, otherwise the exit code is 1):
#  1. /assets/manifest.json on the site lists, for each published script and style sheet, its plain path, its
#     content-hashed path and its SHA-256. Every file of src/ (common.js, style.css, tools/*.js, and the compiled
#     .wasm modules in folders of src/) must be listed; a .js module in a folder of src/ is checked when listed,
#     and the bytes the site serves under BOTH names must have the SHA-256 of the file here. No other src/ entry.
#  2. The vendored libraries (pdf-lib, PDF.js with its worker, character maps and standard fonts, fflate): the
#     manifest names the npm package and version of each. That version must be the one in package-lock.json; its
#     tarball is downloaded from the address in package-lock.json and checked against the lock file's integrity
#     hash, and every file the site serves under both names must equal the file in that tarball.
#     Exception: files the manifest lists as "replaced" (Liberation Sans 2.1.5 in standard_fonts/, in place of the
#     1.07.4 files of pdfjs-dist) must equal the file of that name in this repository (fonts/).
#  3. Every page the manifest lists ("pages"; sitemap.xml has the same ones without those kept out of search results) and
#     the 404 page: each script is either the page's import map, a JSON data block
#     (structured data, interface strings) or a module whose address is a hashed path from the manifest; the import
#     map maps each name to exactly the hashed path in the manifest; every script, style sheet and preload the page
#     names is a hashed path from the manifest; no inline event handlers and no javascript: links.
#     The only other script allowed is Cloudflare Web Analytics from static.cloudflareinsights.com, which
#     Cloudflare adds at its edge (it is reported when seen; its code is not checked here).
# Not checked: what a browser extension or your network may change, and the code of Cloudflare Web Analytics.
set -u
cd "$(dirname "$0")"
exec node --input-type=module - "${1:-https://tabgarden.com}" <<'JS'
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import os from 'node:os';
import { execFileSync } from 'node:child_process';
const BASE = process.argv[2].replace(/\/$/, '');
const ORIGIN = new URL(BASE).origin;
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
let fails = 0, passes = 0;
const bad = (m) => { console.log('FAIL  ' + m); fails++; };
const good = (m) => { if (m) console.log('ok    ' + m); passes++; };
async function get(u, want = 200) {
  const r = await fetch(new URL(u, BASE + '/'));
  if (r.status !== want) throw new Error(`HTTP ${r.status} for ${u}`);
  return Buffer.from(await r.arrayBuffer());
}
async function pool(items, n, fn) { const q = [...items]; await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); })); }

let man;
try { man = JSON.parse(await get('/assets/manifest.json')); } catch (e) { console.log('FAIL  cannot read /assets/manifest.json: ' + e.message); process.exit(1); }
const files = man.files || {}, dirs = man.dirs || {};

// 1. src/ files, served under the hashed and the plain name
const mine = [...fs.readdirSync('src').filter((f) => /\.(js|css)$/.test(f)).sort().map((f) => 'src/' + f), ...fs.readdirSync('src/tools').filter((f) => f.endsWith('.js')).sort().map((f) => 'src/tools/' + f),
  // compiled modules kept next to their source in a folder of src/ (src/png/*.wasm): served bytes must equal the file here too
  ...fs.readdirSync('src', { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'tools').flatMap((d) => fs.readdirSync('src/' + d.name).filter((f) => f.endsWith('.wasm')).sort().map((f) => 'src/' + d.name + '/' + f)),
  // modules the site serves from a folder of src/ (src/pdf-append/*.js, src/bookmarks/*.js): the ones the manifest lists
  // (a folder may also hold sources that are not served, such as the code a .wasm module was compiled from)
  ...fs.readdirSync('src', { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'tools').flatMap((d) => fs.readdirSync('src/' + d.name).filter((f) => f.endsWith('.js')).sort().map((f) => 'src/' + d.name + '/' + f)).filter((f) => Object.values(files).some((a) => a.source === f))];
for (const f of mine) {
  const e = Object.entries(files).find(([, a]) => a.source === f);
  if (!e) { bad(`${f} is not in the site's manifest`); continue; }
  const [plain, a] = e, local = sha(fs.readFileSync(f));
  if (a.sha256 !== local) { bad(`${f}: manifest sha256 differs from this file`); continue; }
  for (const u of [a.url, plain]) {
    try { const s = sha(await get(u)); s === local ? good(`${u} = ${f}`) : bad(`${u} differs from ${f}`); } catch (err) { bad(err.message); }
  }
}
for (const a of Object.values(files)) if (/^src\//.test(a.source) && !mine.includes(a.source)) bad(`manifest lists ${a.source}, which is not in this repository`);

// 2. vendored files: npm tarball pinned by package-lock.json
const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-live-'));
const unpacked = {};
async function pkg(name, ver) {
  const key = name + '@' + ver;
  if (key in unpacked) return unpacked[key];
  unpacked[key] = null;
  const l = lock.packages?.['node_modules/' + name];
  if (!l || l.version !== ver) { bad(`${key}: package-lock.json has ${l ? l.version : 'no entry'}`); return null; }
  if (!/^https:\/\/registry\.npmjs\.org\//.test(l.resolved || '')) { bad(`${key}: unexpected tarball address ${l.resolved}`); return null; }
  const tgz = Buffer.from(await (await fetch(l.resolved)).arrayBuffer());
  const [alg, want] = l.integrity.split('-');
  if (crypto.createHash(alg).update(tgz).digest('base64') !== want) { bad(`${key}: tarball does not match the integrity hash in package-lock.json`); return null; }
  const dir = path.join(tmp, key.replace(/[^\w.@-]/g, '_')); fs.mkdirSync(dir);
  fs.writeFileSync(dir + '.tgz', tgz); execFileSync('tar', ['-xzf', dir + '.tgz', '-C', dir]);
  good(`${key}: tarball matches package-lock.json integrity`);
  return (unpacked[key] = path.join(dir, 'package'));
}
const parseSource = (s) => s.match(/^npm (@?[^@\s]+)@(\S+) (\S+)$/);
for (const [plain, a] of Object.entries(files)) {
  if (/^src\//.test(a.source)) continue;
  const m = parseSource(a.source || ''); if (!m) { bad(`${plain}: unknown source "${a.source}"`); continue; }
  const root = await pkg(m[1], m[2]); if (!root) continue;
  const p = path.join(root, m[3]); if (!fs.existsSync(p)) { bad(`${plain}: ${m[3]} is not in ${m[1]}@${m[2]}`); continue; }
  const want = sha(fs.readFileSync(p));
  if (a.sha256 !== want) { bad(`${plain}: manifest sha256 differs from ${m[1]}@${m[2]} ${m[3]}`); continue; }
  for (const u of [a.url, plain]) { try { sha(await get(u)) === want ? good(`${u} = ${m[1]}@${m[2]} ${m[3]}`) : bad(`${u} differs from ${m[1]}@${m[2]} ${m[3]}`); } catch (err) { bad(err.message); } }
}
for (const [plain, a] of Object.entries(dirs)) {
  const m = parseSource(a.source || ''); if (!m) { bad(`${plain}: unknown source "${a.source}"`); continue; }
  const root = await pkg(m[1], m[2]); if (!root) continue;
  const d = path.join(root, m[3]);
  const names = fs.readdirSync(d, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(d, f)).isFile()).sort();
  const hashes = Object.fromEntries(names.map((f) => [f.split(path.sep).join('/'), sha(fs.readFileSync(path.join(d, f)))]));
  // files the site serves from this repository instead of the npm copy (manifest "replaced"; third-party.json
  // "replaces"): each must replace a file of the package and equal the file here
  for (const [f, r] of Object.entries(a.replaced || {})) {
    if (!(f in hashes)) { bad(`${plain}${f}: replaces nothing in ${m[1]}@${m[2]} ${m[3]}`); continue; }
    if (!fs.existsSync(r.from) || sha(fs.readFileSync(r.from)) !== r.sha256) { bad(`${plain}${f}: ${r.from} here does not have the manifest's sha256`); continue; }
    hashes[f] = r.sha256; good(`${plain}${f}: served from ${r.from} in this repository instead of ${m[1]}@${m[2]}`);
  }
  if (sha(Object.entries(hashes).map(([f, h]) => `${f}\0${h}\n`).join('')) !== a.sha256) { bad(`${plain}: manifest folder hash differs from ${m[1]}@${m[2]} ${m[3]}`); continue; }
  let n = 0;
  await pool(Object.entries(hashes).flatMap(([f, h]) => [[a.url + f, h], [plain + f, h]]), 8, async ([u, h]) => {
    try { if (sha(await get(u)) === h) n++; else bad(`${u} differs from ${m[1]}@${m[2]}`); } catch (err) { bad(err.message); }
  });
  good(`${plain} and ${a.url}: ${n} of ${names.length * 2} files = ${m[1]}@${m[2]} ${m[3]}`);
}
fs.rmSync(tmp, { recursive: true, force: true });

// 3. pages: what they load
const hashed = new Set([...Object.values(files), ...Object.values(dirs)].map((a) => a.url));
const mapWant = Object.fromEntries([...Object.entries(files), ...Object.entries(dirs)].map(([p, a]) => [p, a.url]));
const sameOriginPath = (v) => { try { const u = new URL(v, BASE + '/'); return u.origin === ORIGIN ? u.pathname : null; } catch { return null; } };
const attrs = (t) => Object.fromEntries([...t.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)].slice(1).map((m) => [m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? '']));
const sitemap = (await get('/sitemap.xml')).toString();
const listed = [...new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname))];
const pages = Object.keys(man.pages || {}), outOfSearch = man.outOfSearch || [];
if (!pages.length) bad('the manifest lists no pages');
for (const p of listed) if (!pages.includes(p)) { bad(`${p} is in sitemap.xml but not in the manifest's pages`); pages.push(p); }
for (const p of pages) if (!listed.includes(p) && !outOfSearch.includes(p)) bad(`${p} is not in sitemap.xml, and the manifest does not say it is kept out of search`);
pages.push('/verify-live-no-such-page');
let edge = 0;
for (const p of pages) {
  let html;
  try { html = (await get(p, p === '/verify-live-no-such-page' ? 404 : 200)).toString(); } catch (err) { bad(err.message); continue; }
  const before = fails; let maps = 0, modules = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const a = attrs('<script' + m[1]), type = (a.type || '').toLowerCase();
    if ('src' in a) {
      if (/^https:\/\/static\.cloudflareinsights\.com\//.test(a.src)) { edge++; continue; }
      const sp = sameOriginPath(a.src);
      if (type === 'module' && sp && hashed.has(sp) && !m[2].trim()) modules.push(sp); else bad(`${p}: script not from the manifest: ${a.src}`);
    } else if (type === 'importmap') {
      maps++;
      let im; try { im = JSON.parse(m[2]); } catch { bad(`${p}: import map is not JSON`); continue; }
      const keys = Object.keys(im); const imports = im.imports || {};
      if (keys.some((k) => k !== 'imports')) bad(`${p}: import map has ${keys.join(', ')}`);
      for (const [k, v] of Object.entries(imports)) if (mapWant[k] !== v) bad(`${p}: import map sends ${k} to ${v}, manifest says ${mapWant[k] || 'nothing'}`);
    } else if (type === 'application/ld+json' || type === 'application/json') {
      try { JSON.parse(m[2]); } catch { bad(`${p}: ${type} block is not JSON`); }
    } else bad(`${p}: inline script (type "${a.type || ''}")`);
  }
  if (maps > 1) bad(`${p}: ${maps} import maps`);
  for (const m of html.matchAll(/<([a-z][\w-]*)\b[^>]*>/gi)) {
    const t = m[0], a = attrs(t);
    if (/^script$/i.test(m[1])) continue;
    if (Object.keys(a).some((k) => /^on/.test(k))) bad(`${p}: inline event handler in ${t.slice(0, 80)}`);
    for (const k of ['src', 'href', 'action', 'data', 'formaction']) if (k in a && /^\s*javascript:/i.test(a[k])) bad(`${p}: javascript: link in ${t.slice(0, 80)}`);
    const rel = (a.rel || '').toLowerCase();
    for (const k of ['src', 'href']) {
      if (!(k in a) || /^a$/i.test(m[1])) continue; // plain links (e.g. to /research/ scripts shown as text) load no code
      const sp = sameOriginPath(a[k]);
      const code = /\.(m?js|css)$/i.test(sp || a[k]) || /\b(modulepreload|preload|prefetch|stylesheet)\b/.test(rel) || /^(iframe|embed|object|frame)$/i.test(m[1]);
      if (code && !(sp && hashed.has(sp))) bad(`${p}: ${m[1]} ${k}="${a[k]}" is not a hashed file from the manifest`);
    }
  }
  const id = (p.match(/^\/en\/([^/]+)\/$/) || [])[1];
  const own = id && files[`/assets/tools/${id}.js`];
  if (own && !modules.includes(own.url)) bad(`${p}: does not load ${own.url}`);
  if (fails === before) good();
}
console.log(`pages: ${pages.length} checked${edge ? `, Cloudflare Web Analytics script seen on ${edge}` : ''}`);
console.log(`${passes} checks passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
JS
