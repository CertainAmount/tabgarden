#!/usr/bin/env node
// The pages kept out of search results, read from a built site (2026-12-23). A tool with `search: false` in tools.mjs has a
// page that people reach and use as before and that search engines are asked to leave out: a robots meta tag, and no
// line in sitemap.xml. Three lists have to be the same pages, or a page is hidden (or shown) without anyone having said so:
//   flag      `search` is false or not there, on a tool of tools.mjs; each flagged tool has a page
//   noindex   the pages with a robots (or a crawler's own) meta tag are exactly the flagged ones; the tag is <meta name="robots"
//             content="noindex">, once, in <head> (no nofollow: the links on these pages count)
//   sitemap   the pages of the site that are not in sitemap.xml are exactly the flagged ones, manifest.json names them
//             (outOfSearch), and no built page is missing from the list of pages (tests/site-pages.cjs)
//   kept      a flagged page keeps its canonical address, title, description, structured data, dates and the account
//             line of the ad network, as every other tool page
//   reach     a flagged page is linked from the header menu of every page, a card on the home page and the site map for
//             people, never with rel=nofollow
//   one place robots.txt does not shut a flagged page (a crawler that may not open it cannot read the tag), and _headers
//             sends no X-Robots-Tag for it on the site's own address (one place to take out when it comes back)
// That the flagged tools are the ones decided on: tests/registration.test.mjs, rule search.
// Each rule is also run on copies of the built site broken on purpose, which must each fail on that rule alone.
// Usage: node tests/search-out.test.mjs --dist <dir>   (tests/e2e.cjs, section site)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import SP from './site-pages.cjs';

const TAG = '<meta name="robots" content="noindex">';
const META = /<meta\b[^>]*\bname\s*=\s*["']?([a-z-]*(?:robots|bot|crawler)[a-z-]*)["']?[^>]*>/gi;
const attr = (s, re) => (re.exec(s) || [])[1] ?? null;

export function problems({ tools, html, manifest, sitemap, robots, headers }) {
  const out = [], bad = (rule, what) => out.push([rule, what]);
  for (const t of tools) if (t.search !== undefined && t.search !== false) bad('flag', `${t.id}: search is ${JSON.stringify(t.search)}; write false, or take the line out`);
  const flagged = new Set();
  for (const t of tools.filter((x) => x.search === false)) {
    const own = Object.keys(html).filter((p) => new RegExp(`^/[a-z]{2}/${t.id}/$`).test(p));
    if (!own.length) bad('flag', `${t.id}: no built page`);
    for (const p of own) flagged.add(p);
  }
  for (const [p, h] of Object.entries(html)) {
    const tags = [...h.matchAll(META)].map((m) => m[0]);
    if (!flagged.has(p)) { if (tags.length) bad('noindex', `${p}: ${tags.join(' ')} on a page whose tool is not flagged`); continue; }
    if (tags.length !== 1 || tags[0] !== TAG || !h.slice(0, h.indexOf('</head>')).includes(TAG)) bad('noindex', `${p}: flagged, but its robots tag is ${tags.join(' ') || 'missing'}`);
  }
  let pages = null;
  try { pages = SP.pagesOf(manifest, sitemap); } catch (e) { bad('sitemap', e.message); }
  if (pages) {
    const missing = Object.keys(html).filter((p) => !pages.all.includes(p)), gone = pages.all.filter((p) => !(p in html));
    if (missing.length) bad('sitemap', `built, but not in the list of pages: ${missing.join(' ')}`);
    if (gone.length) bad('sitemap', `in the list of pages, but not built: ${gone.join(' ')}`);
    const a = pages.out.filter((p) => !flagged.has(p)), b = [...flagged].filter((p) => !pages.out.includes(p));
    if (a.length) bad('sitemap', `not in sitemap.xml, but its tool is not flagged: ${a.join(' ')}`);
    if (b.length) bad('sitemap', `flagged, but in sitemap.xml: ${b.join(' ')}`);
  }
  const home = html['/'] || '', origin = new URL(attr(home, /<link rel="canonical" href="([^"]+)"/) || 'https://none.invalid/').origin;
  const account = (h) => attr(h, /<meta name="google-adsense-account" content="([^"]+)"/);
  const people = (html['/en/sitemap/'] || '').match(/<main\b[\s\S]*<\/main>/)?.[0] || '';
  for (const p of flagged) {
    const h = html[p], lm = manifest.pages?.[p], ld = [...h.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).find((o) => o['@type'] === 'WebPage');
    const lost = [
      ['its canonical address', h.includes(`<link rel="canonical" href="${origin}${p}">`)], ['its Open Graph address', h.includes(`<meta property="og:url" content="${origin}${p}">`)],
      ['a title', /<title>[^<]+<\/title>/.test(h)], ['a description', /<meta name="description" content="[^"]+">/.test(h)],
      ['its structured data', !!ld && ld.url === origin + p && ld.dateModified === lm], ['its date', h.includes(`Last updated: <time datetime="${lm}">`) || h.includes(`마지막 수정: <time datetime="${lm}">`)],
      ['the account line of the ad network', account(h) === account(home)],
    ].filter(([, ok]) => !ok).map(([what]) => what);
    if (lost.length) bad('kept', `${p}: without ${lost.join(', ')}`);
    const links = (s) => [...s.matchAll(/<a\b[^>]*>/g)].map((m) => m[0]).filter((a) => a.includes(` href="${p}"`));
    const noMenu = Object.entries(html).filter(([, x]) => !links(x.match(/<nav class="tools-nav"[\s\S]*?<\/nav>/)?.[0] || '').length).map(([u]) => u);
    if (noMenu.length) bad('reach', `${p}: not in the header menu of ${noMenu.length} pages (${noMenu.slice(0, 3).join(' ')})`);
    if (p.startsWith('/en/') && !home.includes(`<li class="card"><a href="${p}">`)) bad('reach', `${p}: no card on the home page`);
    if (p.startsWith('/en/') && !links(people).length) bad('reach', `${p}: not on the site map for people`);
    const nf = Object.entries(html).filter(([, x]) => links(x).some((a) => /\brel="[^"]*nofollow/.test(a))).map(([u]) => u);
    if (nf.length) bad('reach', `${p}: linked with rel=nofollow on ${nf.slice(0, 3).join(' ')}`);
  }
  const matches = (pat, p) => new RegExp('^' + pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$')).test(p);
  for (const l of robots.split('\n')) { const v = /^\s*disallow\s*:\s*([^\s#]+)/i.exec(l)?.[1]; const hit = v ? [...flagged].filter((p) => matches(v, p)) : []; if (hit.length) bad('one place', `robots.txt "${l.trim()}" shuts ${hit.slice(0, 3).join(' ')}`); }
  let pat = null;
  for (const l of headers.split('\n')) {
    if (/^\S/.test(l)) { pat = l.trim(); continue; }
    if (pat?.startsWith('/') && /^\s+X-Robots-Tag:/i.test(l)) { const hit = [...flagged].filter((p) => new RegExp('^' + pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace('*', '.*') + '$').test(p)); if (hit.length) bad('one place', `_headers ${pat} "${l.trim()}" on ${hit.slice(0, 3).join(' ')}`); }
  }
  return out;
}

export function readSite(dist) {
  const read = (f) => fs.readFileSync(path.join(dist, f), 'utf8'), html = {};
  for (const f of fs.readdirSync(dist, { recursive: true }).map(String).sort()) if (path.basename(f) === 'index.html') html['/' + f.split(path.sep).join('/').slice(0, -'index.html'.length)] = read(f);
  return { html, manifest: JSON.parse(read('assets/manifest.json')), sitemap: read('sitemap.xml'), robots: read('robots.txt'), headers: read('_headers') };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const di = process.argv.indexOf('--dist');
  if (di < 0 || !process.argv[di + 1]) { console.error('search-out: --dist <dir> is needed'); process.exit(2); }
  const { TOOLS } = await import(new URL('../tools.mjs', import.meta.url).href);
  const real = { tools: TOOLS, ...readSite(path.resolve(process.argv[di + 1])) };
  const found = problems(real);
  assert.deepEqual(found.map(([r, w]) => `${r}: ${w}`), [], 'the pages kept out of search (tests/search-out.test.mjs):\n' + found.map((x) => x.join(': ')).join('\n'));

  // ---------- copies broken on purpose: each fails on its rule, and on no other ----------
  const ids = TOOLS.filter((t) => t.search === false).map((t) => t.id);
  let n = 1, said = 'no tool is flagged: no copy to break';
  if (ids.length) {
    const P = `/en/${ids[0]}/`, other = TOOLS.find((t) => t.search !== false), Q = `/en/${other.id}/`, G = Object.keys(real.html).find((p) => p.startsWith('/en/guides/') && p !== '/en/guides/');
    const page = (p, f) => ({ html: { ...real.html, [p]: f(real.html[p]) } }), swap = (from, to) => (h) => { assert.ok(h.includes(from), `to break: "${from.slice(0, 60)}" is there`); return h.split(from).join(to); };
    const urlOf = (p) => real.sitemap.match(new RegExp(`  <url>\\n    <loc>[^<]*${p}</loc>[\\s\\S]*?</url>\\n`))?.[0];
    const loc0 = real.sitemap.match(/<loc>([^<]+)</)[1], asUrl = (p) => `  <url>\n    <loc>${new URL(p, loc0).href}</loc>\n    <lastmod>${real.manifest.pages[p]}</lastmod>\n  </url>\n`;
    const without = (o, k) => Object.fromEntries(Object.entries(o).filter(([x]) => x !== k));
    const BROKEN = [
      ['a flagged page without the tag', page(P, swap(TAG + '\n', '')), 'noindex'],
      ['a flagged page with noindex, nofollow', page(P, swap(TAG, '<meta name="robots" content="noindex, nofollow">')), 'noindex'],
      ['a flagged page with the tag twice', page(P, swap(TAG, `${TAG}\n${TAG}`)), 'noindex'],
      ['the tag in the body', page(P, (h) => swap('<body>', `<body>${TAG}`)(swap(TAG + '\n', '')(h))), 'noindex'],
      ['another tool page with the tag', page(Q, swap('<link rel="canonical"', `${TAG}\n<link rel="canonical"`)), 'noindex'],
      ['a guide with the tag of one crawler', page(G, swap('</head>', '<meta name="googlebot" content="noindex">\n</head>')), 'noindex'],
      ['a flagged page still in sitemap.xml', { sitemap: real.sitemap.replace('</urlset>', asUrl(P) + '</urlset>') }, 'sitemap'],
      ['a flagged page in sitemap.xml and not named in manifest.json', (() => { const outOfSearch = real.manifest.outOfSearch.filter((p) => p !== P), pages = { ...without(real.manifest.pages, P), [P]: real.manifest.pages[P] }; return { manifest: { ...real.manifest, pages, outOfSearch }, sitemap: real.sitemap.replace('</urlset>', asUrl(P) + '</urlset>') }; })(), 'sitemap'],
      ['another tool page missing from sitemap.xml', { sitemap: real.sitemap.replace(urlOf(Q), '') }, 'sitemap'],
      ['another tool page missing from sitemap.xml and named in manifest.json', { sitemap: real.sitemap.replace(urlOf(Q), ''), manifest: { ...real.manifest, outOfSearch: [...real.manifest.outOfSearch, Q] } }, 'sitemap'],
      ['a built page in neither list', { html: { ...real.html, '/en/forgotten/': real.html[Q] } }, 'sitemap'],
      ['a tool flagged in tools.mjs after the build', { tools: TOOLS.map((t) => (t === other ? { ...t, search: false } : t)) }, 'noindex sitemap'],
      ['a flag taken out of tools.mjs after the build', { tools: TOOLS.map((t) => (t.id === ids[0] ? { ...t, search: undefined } : t)) }, 'noindex sitemap'],
      ['search: true', { tools: TOOLS.map((t) => (t === other ? { ...t, search: true } : t)) }, 'flag'],
      ['a flagged page without its canonical address', page(P, (h) => h.replace(/<link rel="canonical"[^>]*>\n/, '')), 'kept'],
      ['a flagged page with another date', page(P, swap(real.manifest.pages[P], '2026-01-01T00:00:00Z')), 'kept'],
      ['a flagged page without the ad account line', page(P, (h) => h.replace(/<meta name="google-adsense-account"[^>]*>/, '')), 'kept'],
      ['a flagged page without a card on the home page', page('/', swap(`<li class="card"><a href="${P}">`, '<li class="card"><a href="/en/none/">')), 'reach'],
      ['a flagged page missing from one page\'s header menu', page(Q, (h) => h.replace(/<nav class="tools-nav"[\s\S]*?<\/nav>/, (m) => swap(`href="${P}"`, 'href="/en/none/"')(m))), 'reach'],
      ['a flagged page not on the site map for people', page('/en/sitemap/', (h) => h.replace(/<main\b[\s\S]*<\/main>/, (m) => swap(`<a href="${P}">`, '<a href="/en/none/">')(m))), 'reach'],
      ['a link to a flagged page with rel=nofollow', page('/en/sitemap/', (h) => h.replace(/<main\b[\s\S]*<\/main>/, (m) => swap(`<a href="${P}">`, `<a href="${P}" rel="nofollow">`)(m))), 'reach'],
      ['robots.txt shuts a flagged page', { robots: real.robots + `Disallow: ${P}\n` }, 'one place'],
      ['robots.txt shuts every page of a folder', { robots: real.robots + 'Disallow: /en/*\n' }, 'one place'],
      ['an X-Robots-Tag header as well', { headers: real.headers + `\n${P}\n  X-Robots-Tag: noindex\n` }, 'one place'],
    ];
    for (const [what, over, rules] of BROKEN) {
      const got = [...new Set(problems({ ...real, ...over }).map(([r]) => r))].sort().join(' ');
      if (process.argv.includes('--list')) console.log(`broken: ${what} -> ${got || 'NOT NOTICED'}`);
      assert.equal(got, rules, `broken on purpose (${what}): wanted only "${rules}"`); n++;
    }
    said = `${BROKEN.length} copies broken on purpose each caught by its rule`;
  }
  const all = Object.keys(real.html).length;
  console.log(`search-out.test: ${all} built pages, ${ids.length} of them flagged = noindex = not in sitemap.xml (${all - ids.length} there), each in every header menu, on the home page and on the site map for people, not shut by robots.txt; ${said}, ${n} checks`);
}
