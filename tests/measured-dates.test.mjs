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
const DATE = new RegExp(`\\b(${MONTHS.join('|')}) (\\d{1,2}), (\\d{4})\\b`, 'g');
const DAY = 86400000;

const datesIn = (s) => [...String(s || '').matchAll(DATE)].map((m) => ({ text: m[0], t: Date.UTC(+m[3], MONTHS.indexOf(m[1]), +m[2]) }));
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
    for (const d of datesIn(en[key])) if (d.t < f - DAY) p.push(`${t.id}: its line ${key} says it was tested on ${d.text}, before the tool's page first came in (${new Date(f).toISOString().slice(0, 10)})`);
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
];
let missed = 0;
for (const [name, run] of cases) { if (!run().length) { missed++; console.log('mutation not caught: ' + name); } }
if (!late.length || !liveKey) { missed++; console.log('mutation cases could not be made (no tool after November 28, or no line of that day)'); }
if (problems.length || missed) { console.log(`measured-dates: ${problems.length} problems, ${missed} mutations not caught`); process.exit(1); }
console.log(`measured-dates: ${TOOLS.filter((t) => !t.calc).length} tool lines hold no test date before the tool existed (${late.length} tools came after November 28, 2026); ${cases.length} mutations caught`);
