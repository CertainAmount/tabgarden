// A page's date when the last deploy is known (2026-12-23). Two rules meet here:
//   - git: a page is dated by the newest commit of what it is made from (build.mjs sourceDates, scripts/line-dates.mjs).
//     A tool's script and the shared scripts it uses are among those sources, because they decide what the page says
//     about a saved file; but most commits to a script change no word of the page.
//   - what a reader sees: a page whose own content is the same as in the last deploy keeps the date it had then.
// So: own content as recorded -> the recorded date, to the letter; other own content, or a page the record does not
// have -> the git date. The date then moves only with the page's text, whichever script was changed.
// One page is dated otherwise: the site map page, a list of the other pages with the day each last changed. Its date is
// the newest one it lists, whatever the record says: its text shows days only, so it can stay the same while a page it
// lists changes a second time on one day; and a page added with an older commit, or taken away, changes its text and not
// its newest date (or sets it back). When every page it lists kept its date, so does it.
// "Own content" is scripts/page-text.mjs mainText (title, meta description, <main> without its lists of other pages and
// without the page's own date), hashed. The build, the check of a deploy (tests/page-changes.mjs) and tests/e2e.cjs all
// use ownHash and sameOwn below, so the three cannot disagree about which page is the same.
// The record is the state file tests/page-changes.mjs writes after a deploy (page path -> hashes, lastmod). It is not
// part of the site folder: the caller names it in LAST_DEPLOY_PAGES (the deploy script gives the same file to the
// build, the check and the e2e). Not named (a preview build, a copy of the public code): git dates, and the build says
// so. Named but missing, cut or without a page's date: the build stops, a deploy must not guess.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { seen } from './page-text.mjs';

export const RECORD_ENV = 'LAST_DEPLOY_PAGES';
const W3C_DT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(Z|[+-]\d\d:\d\d)$/;

export const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 20);
// the hash of a page's own content; a page with no <main> has none to tell apart and is counted by its whole seen text.
// s: what page-text.mjs seen() gave
export const ownHash = (s) => hash(s.hasMain ? s.mainText : s.text);
// is a page's own content the same in two states ({ text, main })? One written before `main` was kept is compared by the
// whole seen text
export const sameOwn = (a, b) => (a.main != null && b.main != null ? a.main === b.main : a.text === b.text);

export const isSiteMap = (pagePath) => /^\/[a-z]{2}\/sitemap\/$/.test(pagePath);
// the newest date a page lists, not counting its own; null when it lists none. s: what seen() gave
export const newestListed = (s) => s.listedTimes.reduce((a, b) => (a === null || Date.parse(b) > Date.parse(a) ? b : a), null);

// why a state cannot be compared with, or null. One with no pages would let every page through as new
export function stateProblem(s) {
  if (!s || typeof s !== 'object' || !s.pages || typeof s.pages !== 'object' || Array.isArray(s.pages)) return 'has no "pages" (the last deploy\'s pages)';
  if (!Object.keys(s.pages).length) return '"pages" is empty';
  const bad = Object.entries(s.pages).find(([, v]) => !v || typeof v.text !== 'string');
  return bad ? `page ${bad[0]} has no seen-text hash` : null;
}
// the record a build or a test was given: null when none was named, an Error when the named one cannot be used
export function readRecord(file) {
  if (!file) return null;
  const stop = (why) => { throw new Error(`${RECORD_ENV}=${file}: ${why}; pages cannot be dated by the last deploy`); };
  let s = null, why = null;
  try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { why = e.code ? `cannot be read (${e.code})` : `not valid JSON (${e.message})`; }
  if (why ||= stateProblem(s)) stop(why);
  const bad = Object.entries(s.pages).find(([, v]) => !W3C_DT.test(v.lastmod));
  if (bad) stop(`page ${bad[0]} has no date (${JSON.stringify(bad[1].lastmod)})`);
  return s;
}
// the date the record holds for this page when its own content is the recorded one, else null (the site map page: always)
export function keptDate(record, pagePath, html) {
  const was = record && Object.hasOwn(record.pages, pagePath) ? record.pages[pagePath] : null;
  if (!was || isSiteMap(pagePath)) return null;
  const s = seen(html);
  return sameOwn(was, { text: hash(s.text), main: ownHash(s) }) ? was.lastmod : null;
}
// one page, drawn with its date: render(date) -> html (a page shows its own date and names it in its structured data,
// so it is drawn again when the recorded date is the one to show). -> { html, date, how: 'kept' | 'changed' | 'new' |
// 'git' (no record) | 'listed' (the site map page) }
export function datePage(record, pagePath, gitDate, render) {
  const html = render(gitDate);
  if (isSiteMap(pagePath)) return { html, date: newestListed(seen(html)), how: 'listed' };
  const kept = keptDate(record, pagePath, html);
  if (kept === null) return { html, date: gitDate, how: !record ? 'git' : Object.hasOwn(record.pages, pagePath) ? 'changed' : 'new' };
  return { html: kept === gitDate ? html : render(kept), date: kept, how: 'kept' };
}
