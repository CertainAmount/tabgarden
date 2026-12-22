#!/usr/bin/env node
// How many new tools may go out, tied to how much of the site is indexed: bets/webtools/IMPROVE.md "색인이 흔들릴 때의
// 규칙" (6) (2026-12-22; audit improve/2026-12-22-guideline-vs-device-audit.md row 1: a memo for 19 days, then 3 tools in
// a week with 66.7% indexed).
//   window   tools whose tool-meta.json live_since is in [today-6, today] (UTC dates; scorecard.py's "주별 새 도구")
//   limit    4 when the newest index reading (tests/guard-common.mjs readings: indexed tool pages / tools live on
//            that date) is 70% or more, else 2
//   pending  a tool of tools.mjs with no tool-meta entry, or an entry with live_since null: a tool this change adds
//   stops    when there is a pending tool and window + pending > limit; or when a pending tool would be judged by a
//            reading older than 7 days (a stale reading lets nothing through); or a guard-exceptions.json entry that
//            does not hold up; or (always) a reading dated after today
//   passes   with no pending tool, whatever the window holds (what is already out does not turn master red); it says
//            whether the next new tool would be stopped
//   way out  a "pace" entry in bets/webtools/guard-exceptions.json quoting the operator's words in the record of operator decisions
//            (tests/guard-common.mjs exceptionsFor)
// Each rule is also run on inputs broken on purpose, which must fail (or pass) as written.
// Usage: node tests/ship-pace.test.mjs --records ../tool-meta.json --gsc ../improve/data/gsc/*.json --exceptions ../guard-exceptions.json
//          --changes <record of operator decisions> [--today YYYY-MM-DD]   exit 0 = no new tool over the limit (checks.sh)
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
import { readings, readJson, argPaths, addDays, daysBetween, utcToday, pct, exceptions, exceptionsFor, STALE_DAYS } from './guard-common.mjs';

// IMPROVE.md "색인이 흔들릴 때의 규칙" (6): 70% or more -> 4 a week, under 70% -> 2 a week
export const RATIO_FULL = 0.70, LIMIT_HIGH = 4, LIMIT_LOW = 2, WINDOW_DAYS = 7;
const RULE = 'rule (6) of 「색인이 흔들릴 때의 규칙」';

export function pace({ ids, meta, reads, today, exc = { problems: [], active: [] } }) {
  const fails = [...exc.problems], notes = [];
  const from = addDays(today, -(WINDOW_DAYS - 1));
  const recent = Object.entries(meta).filter(([, m]) => m.live_since && m.live_since >= from && m.live_since <= today).map(([id]) => id);
  const pending = [...new Set([...ids.filter((id) => !meta[id] || meta[id].live_since == null),
    ...Object.entries(meta).filter(([, m]) => m.live_since == null).map(([id]) => id)])];
  const last = reads.length ? reads[reads.length - 1] : null;
  const age = last ? daysBetween(last.date, today) : null;
  const stale = !last || age > STALE_DAYS || age < 0; // a reading dated after today is as good as none
  const limit = last && last.ratio != null && last.ratio >= RATIO_FULL ? LIMIT_HIGH : LIMIT_LOW;
  const said = last ? `index reading ${last.date}: ${last.indexed}/${last.tools} tool pages indexed (${pct(last.ratio)}) -> limit ${limit} a week` : 'no index reading';
  if (last && age < 0) fails.push(`index reading ${last.date} is dated after today (${today}): fix the reading's date or the clock (${RULE})`);
  if (pending.length && !(last && age < 0)) {
    if (stale) fails.push(`new tool ${pending.join(', ')}: the newest index reading is ${last ? `${last.date}, ${age} days old` : 'missing'} (at most ${STALE_DAYS}); a stale reading lets no new tool through (${RULE}). Fix: read Search Console and commit the reading`);
    else if (recent.length + pending.length > limit) {
      if (exc.active.length) notes.push(`over the limit, let through by the exceptions file (until ${exc.active[0].until}, the record of operator decisions ${exc.active[0].section}: 「${exc.active[0].quote}」)`);
      else fails.push(`new tool ${pending.join(', ')}: ${recent.length} tools went live ${from}..${today} + ${pending.length} new = ${recent.length + pending.length}, limit ${limit} (${said}; ${RULE}). Fix: wait until the window holds fewer, or spend the time on unindexed pages; only the operator's words in the record of operator decisions, quoted in the exceptions file, let it through`);
    }
  }
  const room = limit - recent.length - pending.length; // after the pending ones
  notes.push(`${recent.length} tools live ${from}..${today}, ${pending.length} pending; ${said}${stale ? ' (stale)' : ''}; next new tool${pending.length ? ' after these' : ''}: ${room > 0 && !stale ? `${room} more may go out` : 'STOPPED'}`);
  return { fails, notes, recent, pending, limit, last, stale };
}

// ---------- inputs broken on purpose ----------
const T = '2026-12-22';
const metaOf = (dates) => Object.fromEntries(dates.map((d, i) => [`t${i}`, { live_since: d }]));
const reads = (ratio, date = T) => [{ date, indexed: Math.round(ratio * 100), tools: 100, ratio: Math.round(ratio * 100) / 100 }];
const CH = '## 2026-12-20 예시\n- 운영자 말(그대로): 「이번 주는 도구 하나 더 내도 된다」\n- 코디네이터: 「운영자 아님 인용」\n- 운영자에게 물음: 「운영자에게 묻는 인용」';
const exc = (entries, today = T) => exceptionsFor('pace', today, { exceptions: entries }, CH);
const three = [addDays(T, -1), addDays(T, -2), addDays(T, -3)];
const CASES = [
  // [what, input, should fail]
  ['70% indexed: 3 live + 1 new = 4, limit 4', { ids: ['t0', 't1', 't2', 'n'], meta: metaOf(three), reads: reads(0.70) }, false],
  ['69% indexed: 3 live + 1 new = 4, limit 2', { ids: ['t0', 't1', 't2', 'n'], meta: metaOf(three), reads: reads(0.69) }, true],
  ['70% indexed: 4 live + 1 new = 5', { ids: [], meta: { ...metaOf([...three, T]), n: { live_since: null } }, reads: reads(0.9) }, true],
  ['a tool live 6 days ago counts', { ids: ['n'], meta: metaOf([addDays(T, -6), addDays(T, -6)]), reads: reads(0.5) }, true],
  ['a tool live 7 days ago does not count', { ids: ['n'], meta: metaOf([addDays(T, -7), addDays(T, -7), addDays(T, -6)]), reads: reads(0.5) }, false],
  ['a new id in tools.mjs without a records entry is pending', { ids: ['t0', 't1', 'brand-new'], meta: metaOf([T, T]), reads: reads(0.9) }, false],
  ['... and over the limit it stops', { ids: ['t0', 't1', 't2', 't3', 'brand-new'], meta: metaOf([T, T, T, T]), reads: reads(0.9) }, true],
  ['a reading 8 days old with a new tool', { ids: ['n'], meta: {}, reads: reads(0.9, addDays(T, -8)) }, true],
  ['a reading dated after today, no new tool', { ids: [], meta: metaOf(three), reads: reads(0.9, addDays(T, 1)) }, true],
  ['a reading 7 days old with a new tool', { ids: ['n'], meta: {}, reads: reads(0.9, addDays(T, -7)) }, false],
  ['no reading at all with a new tool', { ids: ['n'], meta: {}, reads: [] }, true],
  ['no new tool, 11 live this week, stale reading: passes', { ids: [], meta: metaOf(Array(11).fill(T)), reads: reads(0.5, '2026-11-01') }, false],
  ['over the limit, the operator quoted', { ids: ['n'], meta: metaOf(three), reads: reads(0.5), exc: exc([{ guard: 'pace', until: '2026-12-30', quote: '이번 주는 도구 하나 더 내도 된다' }]) }, false],
  ['over the limit, a quote not in changes.md', { ids: ['n'], meta: metaOf(three), reads: reads(0.5), exc: exc([{ guard: 'pace', until: '2026-12-30', quote: '이번 주는 도구 열 개 더 내도 된다' }]) }, true],
  ['a quote on a line that is not the operator\'s', { ids: ['n'], meta: metaOf(three), reads: reads(0.5), exc: exc([{ guard: 'pace', until: '2026-12-30', quote: '운영자 아님 인용' }]) }, true],
  ['a quote on a line 「- 운영자에게 …」 (not the operator\'s words)', { ids: ['n'], meta: metaOf(three), reads: reads(0.5), exc: exc([{ guard: 'pace', until: '2026-12-30', quote: '운영자에게 묻는 인용' }]) }, true],
  ['a piece of the operator\'s quote', { ids: ['n'], meta: metaOf(three), reads: reads(0.5), exc: exc([{ guard: 'pace', until: '2026-12-30', quote: '도구 하나 더 내도 된다' }]) }, true],
  ['an exception that ran out', { ids: ['n'], meta: metaOf(three), reads: reads(0.5), exc: exc([{ guard: 'pace', until: '2026-12-21', quote: '이번 주는 도구 하나 더 내도 된다' }]) }, true],
  ['an exception longer than 14 days after its section', { ids: ['n'], meta: metaOf(three), reads: reads(0.5), exc: exc([{ guard: 'pace', until: '2027-01-10', quote: '이번 주는 도구 하나 더 내도 된다' }]) }, true],
  ['an exception for the other guard', { ids: ['n'], meta: metaOf(three), reads: reads(0.5), exc: exc([{ guard: 'sitewide', until: '2026-12-30', quote: '이번 주는 도구 하나 더 내도 된다' }]) }, true],
  ['a broken exception entry fails even with nothing pending', { ids: [], meta: metaOf(three), reads: reads(0.9), exc: exc([{ guard: 'pace', until: 'soon', quote: 'x' }]) }, true],
];
let n = 0;
for (const [what, input, bad] of CASES) {
  const r = pace({ today: T, ...input });
  assert.equal(r.fails.length > 0, bad, `broken on purpose (${what}): wanted ${bad ? 'a stop' : 'a pass'}, got ${JSON.stringify(r.fails).slice(0, 300) || 'no stop'}`);
  n++;
}

// ---------- the site as it is ----------
const ai = process.argv.indexOf('--today');
const today = ai > 0 ? process.argv[ai + 1] : utcToday();
const M = await import(pathToFileURL(path.join(SITE, 'tools.mjs')).href);
const P = argPaths(['records', 'gsc', 'exceptions', 'changes']);
const meta = readJson(P.records);
const r = pace({ ids: M.TOOLS.map((t) => t.id), meta, reads: readings(P.gsc, meta), today, exc: exceptions('pace', today, P.exceptions, P.changes) });
for (const x of r.notes) console.log(x);
assert.deepEqual(r.fails, [], 'ship pace:\n' + r.fails.join('\n')); n++;
console.log(`ship-pace.test: ${CASES.length} broken inputs judged as written; ${n} checks`);
