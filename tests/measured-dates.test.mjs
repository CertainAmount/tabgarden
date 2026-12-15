// The "Runs in this tab ..." line of each tool page (UI.en[tool.measured], or UI.en.toolMeasured when the tool names
// none) may only give a test date on which the tool already existed. A tool's first day is the day its page
// (content/en/<id>.md) was first committed; a date in its line more than one day before that (one day: a test date
// written in UTC next to a commit in another time zone) fails. The shared line, which every new tool gets until it
// names its own, holds no date at all.
// Why: until 2026-12-15 the shared line said "In our test with sample files on the live site (November 28, 2026, before
// ads)", and the 20 tools added after that day that named no line of their own showed it: a test that never ran on them.
//
//   node tests/measured-dates.test.mjs     exit 0 when every line holds; then the mutation cases must each fail
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { TOOLS, UI } = await import(path.join(SITE, 'tools.mjs'));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// three forms: "November 30, 2026"; "November 30" without a year (it takes the year of the last date before it in the same
// line, and is a problem when no date before it gives one); and ISO 8601 "2026-11-30" (2026-12-15: the year-less form
// was not seen, so "added November 30" passed unread)
const DATE = new RegExp(`\\b(?:(${MONTHS.join('|')}) (\\d{1,2})(?:, (\\d{4}))?|(\\d{4})-(\\d{2})-(\\d{2}))\\b`, 'g');
const DAY = 86400000;

// [{ text, t }] in the order of the line; t is NaN for a date without a year that no earlier date gives one
export function datesIn(s) {
  const out = [];
  let year = NaN;
  for (const m of String(s || '').matchAll(DATE)) {
    if (m[4]) { year = +m[4]; out.push({ text: m[0], t: Date.UTC(year, +m[5] - 1, +m[6]) }); continue; }
    if (m[3]) year = +m[3];
    out.push({ text: m[0], t: Number.isFinite(year) ? Date.UTC(year, MONTHS.indexOf(m[1]), +m[2]) : NaN, noYear: !m[3] });
  }
  return out;
}
// the day each tool's page was first committed (git, the earliest commit that added the file)
function firstDays(ids) {
  const out = {};
  for (const id of ids) {
    const rel = `content/en/${id}.md`;
    let d = '';
    try { d = execFileSync('git', ['log', '--diff-filter=A', '--format=%as', '--', rel], { cwd: SITE, encoding: 'utf8' }).trim().split('\n').filter(Boolean).at(-1) || ''; } catch { d = ''; }
    out[id] = d ? Date.parse(d + 'T00:00:00Z') : NaN;
  }
  return out;
}

export function check(tools, en, first) {
  const p = [];
  const shared = datesIn(en.toolMeasured);
  if (shared.length) p.push(`UI.en.toolMeasured, the line of every tool that names none, gives a date (${shared.map((x) => x.text).join(', ')}): a new tool would show a test of that day`);
  for (const t of tools) {
    if (t.calc) continue;
    const key = t.measured || 'toolMeasured';
    if (!(key in en)) { p.push(`${t.id}: its line ${key} is not in UI.en`); continue; }
    const f = first[t.id];
    if (!Number.isFinite(f)) { p.push(`${t.id}: the first commit of content/en/${t.id}.md was not found (git)`); continue; }
    for (const d of datesIn(en[key])) {
      if (!Number.isFinite(d.t)) p.push(`${t.id}: its line ${key} gives ${d.text} without a year, and no date before it in the line gives one`);
      else if (d.t < f - DAY) p.push(`${t.id}: its line ${key} says it was tested on ${d.text}, before the tool's page first came in (${new Date(f).toISOString().slice(0, 10)})`);
    }
  }
  return p;
}

const first = firstDays(TOOLS.map((t) => t.id));
const problems = check(TOOLS, UI.en, first);
for (const x of problems) console.log(x);

// mutation cases: each must be caught
const late = TOOLS.filter((t) => Number.isFinite(first[t.id]) && first[t.id] >= Date.UTC(2026, 10, 29) && !t.calc);
const liveKey = Object.keys(UI.en).find((k) => /^toolMeasured/.test(k) && datesIn(UI.en[k]).some((d) => d.text === 'November 28, 2026'));
const cases = [
  ['a new tool given the old live-site line of November 28', () => check(TOOLS.map((t) => (t.id === late.at(-1).id ? { ...t, measured: liveKey } : t)), UI.en, first)],
  ['the shared line given back its date', () => check(TOOLS, { ...UI.en, toolMeasured: UI.en[liveKey] }, first)],
  ['a tool whose page was never committed', () => check(TOOLS, UI.en, { ...first, [late[0].id]: NaN })],
  // the other forms of a date, each given to the newest tool's own line (2026-12-15)
  ...[['a date without a year, its year from a date before it', 'Tested on November 28, 2026; pictures added November 20.'],
    ['an ISO 8601 date', 'Measured on 2026-11-20 on a local copy.'],
    ['a date without a year and none before it', 'Measured November 30 on a local copy.'],
    ['an ISO date giving the year to a date without one', 'Copied 2026-11-01; checked again November 2.']].map(([name, line]) => [name, () => {
    const t = late.at(-1);
    return check(TOOLS.map((x) => (x.id === t.id ? { ...x, measured: 'mdTestLine' } : x)), { ...UI.en, mdTestLine: line }, first);
  }]),
];
// the forms are read as dates: a line whose only date has no year and no year before it, and the year carried over
const read = datesIn('A (November 28, 2026) B (added November 30) C 2026-12-01 D December 2');
if (read.map((d) => new Date(d.t).toISOString().slice(0, 10)).join(' ') !== '2026-11-28 2026-11-30 2026-12-01 2026-12-02') { console.log('measured-dates: the date forms were not read as 2026-11-28 2026-11-30 2026-12-01 2026-12-02: ' + JSON.stringify(read)); process.exit(1); }
let missed = 0;
for (const [name, run] of cases) { if (!run().length) { missed++; console.log('mutation not caught: ' + name); } }
if (!late.length || !liveKey) { missed++; console.log('mutation cases could not be made (no tool after November 28, or no line of that day)'); }
if (problems.length || missed) { console.log(`measured-dates: ${problems.length} problems, ${missed} mutations not caught`); process.exit(1); }
console.log(`measured-dates: ${TOOLS.filter((t) => !t.calc).length} tool lines hold no test date before the tool existed (${late.length} tools came after November 28, 2026); ${cases.length} mutations caught`);
