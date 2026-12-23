// Every page of a built site, for the tests that go through pages (2026-12-23). sitemap.xml is not that list: a tool with
// `search: false` in tools.mjs is kept out of search results, so its page is noindex and not in sitemap.xml, and a test
// that takes its pages from there stops testing it without a word. The one list is the build's own, in
// /assets/manifest.json (build.mjs):
//   pages        { "<path>": "<lastmod>", … }   every page, in the order of the site; what the site map page lists
//   outOfSearch  [ "<path>", … ]               those of them kept out of search
// sitemapPages(xml)          -> [[path, lastmod], …] as sitemap.xml has them
// pagesOf(manifest, xml)     -> { all, listed, out: [path, …], lastmod: { path: date } }; throws when the list is missing or
//                               when sitemap.xml is not exactly `pages` without `outOfSearch` (same order, same dates), so
//                               no caller can go on with a shorter list than the site has
// builtPages(dist)           -> pagesOf of a dist folder
// Which pages carry noindex, and that they are the ones tools.mjs names: tests/search-out.test.mjs.
const fs = require('fs'), path = require('path');

const sitemapPages = (xml) => [...String(xml).matchAll(/<url>\s*<loc>([^<]+)<\/loc>\s*<lastmod>([^<]+)<\/lastmod>/g)].map((m) => [new URL(m[1].replace(/&amp;/g, '&')).pathname, m[2]]);

function pagesOf(manifest, xml) {
  const pages = manifest && manifest.pages, out = manifest && manifest.outOfSearch;
  if (!pages || typeof pages !== 'object' || Array.isArray(pages) || !Object.keys(pages).length || !Array.isArray(out)) throw new Error('assets/manifest.json has no list of the pages ("pages" and "outOfSearch"): built before 2026-12-23? build again');
  const all = Object.keys(pages), listed = sitemapPages(xml);
  const stray = out.filter((p) => !Object.hasOwn(pages, p));
  if (stray.length) throw new Error(`assets/manifest.json: outOfSearch names ${stray.join(' ')}, not in pages`);
  const want = all.filter((p) => !out.includes(p)).map((p) => `${p} ${pages[p]}`), have = listed.map((x) => x.join(' '));
  if (want.join('\n') !== have.join('\n')) {
    const gone = want.filter((x) => !have.includes(x)), extra = have.filter((x) => !want.includes(x));
    throw new Error(`sitemap.xml is not the pages of assets/manifest.json without outOfSearch: ${gone.length ? 'missing ' + gone.slice(0, 5).join(', ') : ''}${gone.length && extra.length ? '; ' : ''}${extra.length ? 'not expected ' + extra.slice(0, 5).join(', ') : ''}${gone.length || extra.length ? '' : 'another order'}`);
  }
  return { all, listed: listed.map((x) => x[0]), out: [...out], lastmod: { ...pages } };
}
const builtPages = (dist) => pagesOf(JSON.parse(fs.readFileSync(path.join(dist, 'assets', 'manifest.json'), 'utf8')), fs.readFileSync(path.join(dist, 'sitemap.xml'), 'utf8'));

module.exports = { sitemapPages, pagesOf, builtPages };
