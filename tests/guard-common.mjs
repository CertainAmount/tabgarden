// Shared parts of the guards that turn bets/webtools/IMPROVE.md "색인이 흔들릴 때의 규칙" (5)(6)(7) into checks that stop
// (tests/ship-pace.test.mjs, tests/page-changes.mjs; 2026-12-22 audit improve/2026-12-22-guideline-vs-device-audit.md):
//   - index readings: per Search Console reading (improve/data/gsc/<date>.json with an `inspection`), the share of tool
//     pages that are indexed, the meaning of bets/webtools/scorecard.py (is_indexed, BASE_URL); the tools counted are the
//     ones live on that date (tool-meta.json live_since <= the reading's date), so an old reading is not judged by tools
//     that came later. With every tool live this is scorecard.py's site.index_ratio for the same reading.
//   - operator exceptions: bets/webtools/guard-exceptions.json, each entry names one guard and quotes, word for word, an
//     operator's words that stand in the record of operator decisions (--changes; a list line that starts with the word 운영자, not 운영자에게; the whole text inside one of its 「…」, not a piece of it), and an end
//     date at most 14 days after the date of the changes.md section that holds the quote. An entry that does not hold
//     up is refused, and a refused entry fails the guard (a typo must not look like permission).
// No network, no Search Console call: only files already read.
// The files outside the site (the per-tool records, the readings folder, the exceptions file, the record of operator decisions) are
// given by the caller (checks.sh, deploy.sh) as arguments, never named here: tests/scope.mjs follows a name a test file
// holds to the e2e sections that run it, and a name held only by tests outside the e2e would make every change to those
// files a full e2e (2026-12-22, found by tests/scope.test.mjs).
import fs from 'node:fs';
import path from 'node:path';

// --records <file> --gsc <reading files…> --exceptions <file> --changes <file>, from process.argv; a missing one stops
// (exit 2). --gsc takes every argument up to the next --name (the shell lists the folder: no folder read here, which
// tests/scope.mjs could not follow)
export function argPaths(names, argv = process.argv.slice(2)) {
  const out = {};
  for (const k of names) {
    const i = argv.indexOf('--' + k);
    if (k === 'gsc' && i >= 0) { const j = argv.findIndex((a, x) => x > i && a.startsWith('--')); out.gsc = argv.slice(i + 1, j < 0 ? undefined : j).map((f) => path.resolve(f)); continue; }
    if (i < 0 || !argv[i + 1]) { console.error(`${path.basename(process.argv[1] || 'guard')}: --${k} <path> is needed (the caller gives the files outside the site)`); process.exit(2); }
    out[k] = path.resolve(argv[i + 1]);
  }
  return out;
}
// scorecard.py BASE_URL and is_indexed
export const BASE_URL = (id) => 'https://tabgarden.com/en/' + id + '/';
export const isIndexed = (s) => !!s && (s.startsWith('Submitted and indexed') || s.startsWith('Indexed'));
// a reading older than this many days is not used to let anything through (IMPROVE.md rule (6): "가장 새 색인 읽기")
export const STALE_DAYS = 7;

const DAY = 86400e3;
export const utcToday = () => new Date().toISOString().slice(0, 10);
export const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);
// a file that cannot be read or is not JSON stops with one sentence naming it (GuardInput), not a stack
export class GuardInput extends Error {}
export const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { throw new GuardInput(`${f}: cannot be read (${e.code || e.message})`); } };
export const readJson = (f) => { const t = readText(f); try { return JSON.parse(t); } catch (e) { throw new GuardInput(`${f}: not valid JSON (${e.message})`); } };
// a guard that cannot read its input still stops, with exit 2 and the one sentence instead of a stack
process.on('uncaughtException', (e) => {
  if (e instanceof GuardInput) { console.error('cannot tell: ' + e.message); process.exit(2); }
  console.error(e); process.exit(1);
});

// [{date, indexed, tools, ratio}] oldest first, one per reading that has an inspection
export function readingsFrom(files, meta) {
  const out = [];
  for (const [date, j] of files) {
    const ins = j && j.inspection;
    if (!ins || !Object.keys(ins).length) continue;
    const live = Object.entries(meta).filter(([, m]) => m.live_since && m.live_since <= date).map(([id]) => id);
    const indexed = live.filter((id) => isIndexed((ins[BASE_URL(id)] || {}).coverageState)).length;
    out.push({ date, indexed, tools: live.length, ratio: live.length ? indexed / live.length : null });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}
// files: the reading files (<date>.json; other names are left out)
export function readings(files, meta) {
  const got = files.filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(path.basename(f))).sort();
  return readingsFrom(got.map((f) => [path.basename(f).slice(0, 10), readJson(f)]), meta);
}
export const pct = (r) => (r == null ? '?' : (Math.round(r * 1000) / 10).toFixed(1) + '%');

// ---------- operator exceptions ----------
export const GUARDS = ['pace', 'sitewide', 'titles'];
// -> { problems: [text], active: [entry] } for one guard on one day
export function exceptionsFor(guard, today, data, changesText) {
  const problems = [], active = [];
  const lines = changesText.split('\n');
  const list = (data && data.exceptions) || [];
  if (!Array.isArray(list)) return { problems: ['the exceptions file: "exceptions" is not a list'], active };
  list.forEach((e, i) => {
    const where = `exceptions file entry ${i + 1}`;
    if (!e || !GUARDS.includes(e.guard)) { problems.push(`${where}: guard ${JSON.stringify(e && e.guard)} (one of ${GUARDS.join(', ')})`); return; }
    if (!/^\d{4}-\d\d-\d\d$/.test(e.until || '')) { problems.push(`${where}: until ${JSON.stringify(e.until)} (a date)`); return; }
    const q = typeof e.quote === 'string' ? e.quote.trim() : '';
    if (q.length < 8) { problems.push(`${where}: quote too short (the operator's words, 8 characters or more, word for word)`); return; }
    let at = -1;
    for (let k = 0; k < lines.length && at < 0; k++) {
      // a list line that starts with the word 운영자 (「- 운영자 말(그대로): …」, 「- 운영자(날짜): …」), not 「- 운영자에게 …」
      if (!/^\s*[-*]\s*(\*\*)?운영자(?=[\s(:*]|말)/.test(lines[k])) continue;
      // the whole quote, not a piece of it
      for (const m of lines[k].matchAll(/「([^」]*)」/g)) if (m[1].trim() === q) { at = k; break; }
    }
    if (at < 0) { problems.push(`${where}: the quote is not inside 「…」 on a list line starting with 운영자 in the record of operator decisions: ${q.slice(0, 60)}`); return; }
    let head = null;
    for (let k = at; k >= 0 && !head; k--) { const m = /^## (\d{4}-\d\d-\d\d)\b/.exec(lines[k]); if (m) head = m[1]; }
    if (!head) { problems.push(`${where}: no "## <date>" section above the quote in the record of operator decisions`); return; }
    if (daysBetween(head, e.until) > 14) { problems.push(`${where}: until ${e.until} is more than 14 days after the quote's section (${head})`); return; }
    if (e.guard === guard && today <= e.until) active.push({ ...e, section: head });
  });
  return { problems, active };
}
export function exceptions(guard, today, file, changes) {
  const data = fs.existsSync(file) ? readJson(file) : { exceptions: [] };
  return exceptionsFor(guard, today, data, readText(changes));
}
