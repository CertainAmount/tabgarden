#!/usr/bin/env node
// What a deploy changes on the pages people and search engines see, against the last deploy: bets/webtools/IMPROVE.md
// 「색인이 흔들릴 때의 규칙」 (5) and (7) (2026-12-22; audit improve/2026-12-22-guideline-vs-device-audit.md rows 2 and 3:
// a site-wide change three times in one week, and a change with no visible letter that moved 30 pages' lastmod).
// For each page of dist (tests/site-pages.cjs: the build's own list, so a page kept out of sitemap.xml is still compared and
// is not "gone"): a hash of its seen text (scripts/page-text.mjs: title, meta description, the visible
// body without the page's own "Last updated" date), its own date and its lastmod; the same of the last deploy
// is kept in bets/webtools/improve/data/deploy-pages/last.json (written by deploy.sh once wrangler has uploaded).
//   own content: the hash of scripts/page-text.mjs mainText (main without aside lists; menus, the tool index and the footer
//               are outside main). The whole seen text is counted beside it in the log and the state (not judged on).
//   (a) dates   a page whose own content is the same but whose lastmod or own date moved, or whose own content changed and lastmod
//               did not move forward: stop, with the pages (rule 7: lastmod moves when, and only when, what the page shows moves)
//               The site map page (/en/sitemap/) alone is held to another rule: its lastmod is exactly the newest date it lists
//               (scripts/page-dates.mjs says why); it may stay when only its text changes and go back when a page is gone
//   (b) site    10 or more pages that were in the last deploy with changed own content (new pages not counted) make a
//               site-wide change (rule 5). It stops when a site-wide deploy was made in the 7 days before (the dates
//               are kept in the same file), or when an index reading fell more than 5 points (counted in whole tenths:
//               exactly 5.0 is not a fall) from the one before, or more than 5 points from the highest reading of the
//               7 days before while still going down more than 2 points (a slow slide) (tests/guard-common.mjs
//               readings, share of tool pages indexed) and the readings since have not been stable twice (two
//               readings after the fall, the last two within 2 points), or when the newest reading is more than 7
//               days old or dated after today. A state file that cannot be read or has no pages: exit 2. Way out: a "sitewide" entry of bets/webtools/guard-exceptions.json.
//   (c) titles  a page of the last deploy whose <title>, meta description or h1 changes (rule 8, 2026-12-22: 22 live
//               tools had their titles changed 31 times and descriptions 58 times since 11-27): stop when that page's
//               title, description or h1 already changed in the 60 days before, or when 3 or more pages of the last
//               deploy change them in one deploy. A new page's first title is not a change. Each page keeps the day
//               its head last changed (headSince; null: not changed since it went out). Way out: a "titles" entry
//               of the exceptions file (a fix of a wrong fact goes the same way).
// No network but `seed`, which reads the live site once with plain curl (one page after another; 403 or 429 stops).
//   node tests/page-changes.mjs check --dist <dir> --state <last.json> [--next <file>] [--commit <sha>] [--today D]
//                                     --records <file> --gsc <reading files…> --exceptions <file> --changes <file> (deploy.sh gives them)
//                                     exit 0 = go, 1 = stop, 2 = cannot tell
//   node tests/page-changes.mjs seed --live https://tabgarden.com --state <file> [--commit <sha>] [--head-since <json>]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { seen } from '../scripts/page-text.mjs';
import { hash, ownHash, sameOwn, stateProblem, isSiteMap, newestListed } from '../scripts/page-dates.mjs';
import SP from './site-pages.cjs';
import { readings, readJson, readText, GuardInput, argPaths, addDays, daysBetween, utcToday, pct, exceptions, STALE_DAYS } from './guard-common.mjs';

// IMPROVE.md 「색인이 흔들릴 때의 규칙」 (5): "쪽 10개 이상의 보이는 HTML이 함께 바뀌는 배포", "주 1회까지",
// "색인된 도구 비율이 앞선 읽기보다 5%p 넘게 떨어진 뒤에는 두 번의 읽기가 안정될 때까지"
export const SITEWIDE_PAGES = 10, SITEWIDE_DAYS = 7, DROP = 0.05, STABLE = 0.02;
// IMPROVE.md 「색인이 흔들릴 때의 규칙」 (8): a live page's title, description or h1 at most once in 60 days, and fewer
// than 3 live pages' heads in one deploy
export const HEAD_DAYS = 60, HEAD_PAGES = 3;
const RULE5 = 'rule (5) of 「색인이 흔들릴 때의 규칙」', RULE7 = 'rule (7) of 「색인이 흔들릴 때의 규칙」', RULE8 = 'rule (8) of 「색인이 흔들릴 때의 규칙」';

export { hash, stateProblem }; // one hash and one reading of the state for the build's dates and this check (scripts/page-dates.mjs)
// text: what the rules judge; main: the page's own content (scripts/page-text.mjs mainText), counted beside it in the log
// so whoever reads the log can see how many changes were menus and lists of other pages (not judged on: 2026-12-22 report)
// a page with no <main> has no own content to tell apart: it is counted by its whole seen text and named in the log
export const pageOf = (html, lastmod) => { const s = seen(html); return { text: hash(s.text), main: ownHash(s), ...(s.hasMain ? {} : { noMain: true }), lastmod, time: s.ownTime, ...(s.listedTimes.length ? { listed: newestListed(s) } : {}), head: { title: s.title, description: s.description, h1: s.h1 } }; };
const headKey = (h) => (h ? JSON.stringify([h.title, h.description, h.h1]) : null);
// [[path, lastmod], …] of every page; a list that does not fit sitemap.xml: cannot tell
const listOf = (what, manifest, xml) => { try { const s = SP.pagesOf(JSON.parse(manifest), xml); return s.all.map((p) => [p, s.lastmod[p]]); } catch (e) { throw new GuardInput(`${what}: ${e.message}`); } };

// the index fall of rule (5): -> { last, stale, fallen: { from, to } | null, stable }
// in tenths of a percentage point, whole numbers: "more than 5 points" is more than 50, exactly 5.0 is not a fall
const tenths = (r) => Math.round(r * 1000);
// a fall: more than 5 points below the reading before, or (a slow slide) more than 5 points below the highest reading of
// the 7 days before while still going down by more than the 2 points of "stable" from the reading before
export function indexState(reads, today) {
  const last = reads.length ? reads[reads.length - 1] : null;
  let fall = -1, from = null;
  for (let i = 1; i < reads.length; i++) {
    const cur = reads[i], prev = reads[i - 1];
    if (cur.ratio == null || prev.ratio == null) continue;
    const drop = tenths(prev.ratio) - tenths(cur.ratio);
    const win = reads.slice(0, i).filter((r) => r.ratio != null && daysBetween(r.date, cur.date) <= SITEWIDE_DAYS - 1);
    const peak = win.reduce((a, r) => (!a || tenths(r.ratio) > tenths(a.ratio) ? r : a), null);
    if (drop > tenths(DROP)) { fall = i; from = prev; }
    else if (peak && tenths(peak.ratio) - tenths(cur.ratio) > tenths(DROP) && drop > tenths(STABLE)) { fall = i; from = peak; }
  }
  const after = fall >= 0 ? reads.slice(fall + 1) : [];
  const stable = fall < 0 || (after.length >= 2 && Math.abs(tenths(after[after.length - 1].ratio) - tenths(after[after.length - 2].ratio)) <= tenths(STABLE));
  const future = !!last && daysBetween(today, last.date) > 0;
  return { last, future, stale: !last || future || daysBetween(last.date, today) > STALE_DAYS, fallen: fall >= 0 ? { from, to: reads[fall], after } : null, stable };
}

export function compare(prev, next, { today, reads, exc = { problems: [], active: [] }, excTitles = { problems: [], active: [] }, commit = null }) {
  const fails = [...new Set([...exc.problems, ...excTitles.problems])], notes = [];
  const before = prev.pages, now = next;
  const both = Object.keys(now).filter((p) => before[p]);
  const added = Object.keys(now).filter((p) => !before[p]), removed = Object.keys(before).filter((p) => !now[p]);
  // judged on the page's own content (main without its lists, aside, menus and tool index: what build.mjs dates a page
  // by; decision of 2026-12-22: a menu or list line a new tool adds is not a change of the page); a state
  // written before `main` was kept falls back on the whole seen text
  // (sameOwn: the build keeps a page's recorded date by the same comparison)
  const same = (p) => sameOwn(before[p], now[p]);
  const changed = both.filter((p) => !same(p));
  const seenChanged = both.filter((p) => before[p].text !== now[p].text); // the whole seen text: counted, not judged
  const dateOnly = both.filter((p) => !isSiteMap(p) && same(p) && (before[p].lastmod !== now[p].lastmod || before[p].time !== now[p].time));
  // not newer: the same date, or an earlier one
  const textOnly = changed.filter((p) => !isSiteMap(p) && (before[p].lastmod === now[p].lastmod || Date.parse(now[p].lastmod) <= Date.parse(before[p].lastmod)));
  const mapOff = Object.keys(now).filter((p) => isSiteMap(p) && now[p].lastmod !== now[p].listed);
  if (dateOnly.length) fails.push(`${dateOnly.length} pages whose own content is the same as in the last deploy but whose date moved (${RULE7}): ${dateOnly.map((p) => `${p} ${before[p].lastmod} -> ${now[p].lastmod}`).join(', ')}. Fix: a change no reader sees must not move lastmod: the build has to be given the record this check reads (LAST_DEPLOY_PAGES, scripts/page-dates.mjs)`);
  if (textOnly.length) fails.push(`${textOnly.length} pages whose own content changed but whose lastmod did not move forward (${RULE7}): ${textOnly.map((p) => `${p} ${before[p].lastmod} -> ${now[p].lastmod}`).join(', ')}. Fix: the page's date has to follow what it shows`);
  if (mapOff.length) fails.push(`the site map page is not dated by the newest date it lists (${RULE7}): ${mapOff.map((p) => `${p} lastmod ${now[p].lastmod}, newest listed ${now[p].listed || 'none'}`).join(', ')}. Fix: scripts/page-dates.mjs datePage`);
  const sitewide = changed.length >= SITEWIDE_PAGES;
  const mainSaid = `whole seen text (menus and lists included, counted, not judged on): ${seenChanged.length} pages changed`;
  const noMain = Object.keys(now).filter((p) => now[p].noMain || (before[p] && before[p].noMain));
  if (noMain.length) notes.push(`${noMain.length} pages without <main>, counted by their whole seen text: ${noMain.join(' ')}`);
  const ix = indexState(reads, today);
  const ixSaid = ix.last ? `newest index reading ${ix.last.date}: ${ix.last.indexed}/${ix.last.tools} (${pct(ix.last.ratio)})` + (ix.fallen ? `; fell ${ix.fallen.from.date} ${pct(ix.fallen.from.ratio)} -> ${ix.fallen.to.date} ${pct(ix.fallen.to.ratio)}, readings since: ${ix.fallen.after.map((r) => `${r.date} ${pct(r.ratio)}`).join(', ') || 'none'}, ${ix.stable ? 'stable' : 'not yet stable twice'}` : '; no fall over 5 points') : 'no index reading';
  const recent = (prev.sitewide || []).filter((s) => daysBetween(s.date, today) < SITEWIDE_DAYS);
  const why = [];
  if (sitewide) {
    if (recent.length) why.push(`a site-wide deploy already on ${recent.map((s) => `${s.date} (${s.changed} pages${s.basis ? ', ' + s.basis : ''})`).join(', ')}, at most one in ${SITEWIDE_DAYS} days`);
    if (ix.stale) why.push(ix.future ? `the newest index reading ${ix.last.date} is after today (${today}): a wrong date lets nothing through` : `the newest index reading is ${ix.last ? ix.last.date : 'missing'}, more than ${STALE_DAYS} days old: a stale reading lets nothing through`);
    else if (!ix.stable) why.push(`the share of tool pages indexed fell more than 5 points and has not been stable twice since (${ixSaid})`);
    if (why.length) {
      if (exc.active.length) notes.push(`site-wide change let through by the exceptions file (until ${exc.active[0].until}, the record of operator decisions ${exc.active[0].section}: 「${exc.active[0].quote}」): ${why.join('; ')}`);
      else fails.push(`site-wide change: ${changed.length} pages of the last deploy changed their own content (${SITEWIDE_PAGES} or more is site-wide; ${RULE5}): ${why.join('; ')}. Pages: ${changed.slice(0, 40).join(' ')}${changed.length > 40 ? ' …' : ''}. Fix: hold this change and bundle it with the next allowed one, or deploy only the pages it needs; only the operator's words in the record of operator decisions, quoted in the exceptions file, let it through`);
    }
  }
  notes.push(`${both.length} pages in both deploys: ${changed.length} with other own content${sitewide ? ' (site-wide)' : ''}, ${dateOnly.length} date only, ${textOnly.length} text without a date; ${added.length} new pages${added.length ? ' (' + added.join(' ') + ')' : ''}, ${removed.length} gone; ${mainSaid}; ${ixSaid}; site-wide deploys in the last ${SITEWIDE_DAYS} days: ${recent.length}; a site-wide change now: ${ix.stale || !ix.stable || recent.length ? 'STOPPED' : 'allowed'}`);
  // (c) titles: pages of the last deploy only; a page without a recorded head (an old state) is not judged
  const heads = both.filter((p) => before[p].head && headKey(before[p].head) !== headKey(now[p].head));
  const again = heads.filter((p) => before[p].headSince && daysBetween(before[p].headSince, today) < HEAD_DAYS);
  const say = (p) => { const a = before[p].head, b = now[p].head; return `${p} ${['title', 'description', 'h1'].filter((k) => a[k] !== b[k]).map((k) => `${k} "${a[k].slice(0, 70)}" -> "${b[k].slice(0, 70)}"`).join(', ')}`; };
  const tw = [];
  if (again.length) tw.push(`${again.length} live pages whose title, description or h1 changes again within ${HEAD_DAYS} days of the last change (${RULE8}): ${again.map((p) => `${say(p)} (last changed ${before[p].headSince})`).join('; ')}`);
  if (heads.length >= HEAD_PAGES) tw.push(`${heads.length} live pages change their title, description or h1 in one deploy, fewer than ${HEAD_PAGES} allowed (${RULE8}): ${heads.map(say).join('; ')}`);
  if (tw.length) {
    if (excTitles.active.length) notes.push(`title changes let through by the exceptions file (until ${excTitles.active[0].until}, the record of operator decisions ${excTitles.active[0].section}: 「${excTitles.active[0].quote}」): ${tw.join('; ')}`);
    else fails.push(...tw.map((t) => `${t}. Fix: leave a live page's title, description and h1 as they are; only the operator's words in the record of operator decisions, quoted in the exceptions file (guard titles), let it through (a wrong fact too)`));
  }
  notes.push(`titles: ${heads.length} live pages change title, description or h1${heads.length ? ' (' + heads.join(' ') + ')' : ''}, ${again.length} of them within ${HEAD_DAYS} days of the last change`);
  for (const p of Object.keys(now)) now[p] = { ...now[p], headSince: !before[p] ? null : heads.includes(p) ? today : (before[p].headSince ?? null) };
  const keep = (prev.sitewide || []).filter((s) => daysBetween(s.date, today) <= 60);
  const nextState = { commit, at: new Date().toISOString(), pages: now, seen_changed: seenChanged.length, sitewide: sitewide ? [...keep, { date: today, commit, changed: changed.length }] : keep };
  return { fails, notes, changed, seenChanged, added, removed, dateOnly, textOnly, sitewide, heads, again, nextState };
}

// the last deploy's state; one with no pages cannot be compared with (an empty or cut file would let every page through
// as new): cannot tell
export function stateOf(file) {
  const s = readJson(file), why = stateProblem(s);
  if (why) throw new GuardInput(`${file}: ${why}, so this deploy cannot be compared with it; seed it again from the live site`);
  return s;
}
export function readBuilt(dist) {
  const map = listOf(dist, readText(path.join(dist, 'assets', 'manifest.json')), readText(path.join(dist, 'sitemap.xml')));
  return Object.fromEntries(map.map(([p, lastmod]) => {
    const f = path.join(dist, p, 'index.html');
    return [p, pageOf(readText(f), lastmod)];
  }));
}

const STATE_ABOUT = 'Seen-text hashes, own dates and lastmod of every page as of the last deploy, and the dates of site-wide deploys (10 or more changed pages); read and written by the deploy script, stage c2 (rules 5 and 7 of the index section of the improvement plan). Not edited by hand.';
const write = (f, st) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ _: STATE_ABOUT, ...st }, null, 1) + '\n'); };

// plain curl (its own User-Agent), the body on stdout and the status on the last line
function curl(url) {
  const out = execFileSync('curl', ['-sS', '--max-time', '30', '-w', '\n%{http_code}', url], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const k = out.lastIndexOf('\n'), code = out.slice(k + 1).trim();
  if (code === '403' || code === '429') { console.error(`page-changes seed: ${url} answered ${code}: stopped (not worked around)`); process.exit(2); }
  if (code !== '200') { console.error(`page-changes seed: ${url} answered ${code}`); process.exit(2); }
  return out.slice(0, k);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (k, d = null) => { const i = rest.indexOf('--' + k); return i >= 0 ? rest[i + 1] : d; };
  const state = opt('state');
  if (!state) { console.error('page-changes: --state <file> is needed'); process.exit(2); }
  if (cmd === 'seed') {
    const live = opt('live'); if (!live) { console.error('page-changes seed: --live <site> is needed'); process.exit(2); }
    {
      const map = listOf(live, curl(`${live}/assets/manifest.json`), curl(`${live}/sitemap.xml`));
      const pages = {};
      // headSince from --head-since <json: page -> date or null> (worked out once from the history of the sources); a page
      // it does not name gets today, the careful side (rule 8)
      const since = opt('head-since') ? readJson(opt('head-since')) : {};
      for (const [p, lastmod] of map) pages[p] = { ...pageOf(curl(live + p), lastmod), headSince: p in since ? since[p] : utcToday() };
      // the site-wide deploys of the last 14 days, as far as the live pages' lastmod tells: a UTC day on which 10 or more
      // pages have their lastmod (a page shows only its last change, so older days count low)
      const today = utcToday(), byDay = {};
      for (const [, lm] of map) { const d = new Date(lm).toISOString().slice(0, 10); byDay[d] = (byDay[d] || 0) + 1; }
      const sitewide = Object.entries(byDay).filter(([d, n]) => n >= SITEWIDE_PAGES && daysBetween(d, today) <= 14).sort().map(([date, changed]) => ({ date, commit: null, changed, basis: 'seed: live lastmod on that UTC day' }));
      write(state, { commit: opt('commit'), at: new Date().toISOString(), source: `live seed ${live}`, pages, sitewide });
      console.log(`page-changes seed: ${map.length} live pages read from ${live}; site-wide days ${sitewide.map((s) => `${s.date} (${s.changed})`).join(', ') || 'none'}; wrote ${state}`);
    }
  } else if (cmd === 'check') {
    const dist = opt('dist'); if (!dist) { console.error('page-changes check: --dist <dir> is needed'); process.exit(2); }
    if (!fs.existsSync(state)) { console.error(`page-changes check: no ${state} (seed it once from the live site: node tests/page-changes.mjs seed --live https://tabgarden.com --state ${state})`); process.exit(2); }
    const today = opt('today') || utcToday();
    const P = argPaths(['records', 'gsc', 'exceptions', 'changes'], rest);
    const meta = readJson(P.records);
    const r = compare(stateOf(state), readBuilt(dist), { today, reads: readings(P.gsc, meta), exc: exceptions('sitewide', today, P.exceptions, P.changes), excTitles: exceptions('titles', today, P.exceptions, P.changes), commit: opt('commit') });
    for (const x of r.notes) console.log(x);
    if (opt('next')) write(opt('next'), r.nextState);
    if (r.fails.length) { console.error('page-changes: STOP\n' + r.fails.join('\n')); process.exit(1); }
    console.log('page-changes: go');
  } else { console.error('page-changes: check or seed'); process.exit(2); }
}
