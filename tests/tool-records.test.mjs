#!/usr/bin/env node
// A new tool goes out with "our own thing" measured or compared and with its review notes named (2026-12-22, audit
// improve/2026-12-22-guideline-vs-device-audit.md rows 6 and 4: 18 live pages with unique.grade 주장만 or 없음, 50 with
// no review_files, both only on a checklist; NEW-TOOL-CHECKLIST.md 3-6 and the judging step).
//   unique   every tool-meta.json entry with live_since null (not live yet) has unique.grade 대조함 or 잰 것
//            (the grades of NEW-TOOL-CHECKLIST.md 3-6; 주장만, 없음, 쪽 글만 or no grade fail)
//   review   ... and a non-empty review_files, each file under bets/webtools/improve/ (scorecard.py parse_review reads
//            them there; "improve/x.md" or "x.md")
//   debt     tools already live that fall short are listed in tests/tool-records-debt.json; each list may only shrink
//            (UNIQUE_MAX, REVIEW_MAX); a listed tool that now holds, that is not live, or that is gone fails (take it out)
// Usage: node tests/tool-records.test.mjs --records ../tool-meta.json --reviews ../improve   exit 0 = every record holds or
//        is in debt (checks.sh)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
import { argPaths, readJson } from './guard-common.mjs';

const UNIQUE_MAX = 18, REVIEW_MAX = 47; // lowered with the debt list each time a tool leaves it (resize-image left both, add-photo-date-from-filename left review, 2026-12-22; mkv-default-track left review, 2026-12-23); was 19 and 50 on 2026-12-22: 75 tools; grades 대조함 52, 주장만 14, 없음 4, 잰 것 4, 쪽 글만 1; review_files empty 50
export const GOOD_GRADES = ['대조함', '잰 것'];
const RULE = 'new-tool checklist 3-6, 「색인이 흔들릴 때의 규칙」 audit rows 4 and 6';

// a review file is named as one plain file of the review folder: "x.md" or "improve/x.md" — not empty, not ".", not a
// folder ("improve/"), not absolute, no ".." (a name that leaves the folder)
export const badName = (f) => typeof f !== 'string' || !f.trim() || path.isAbsolute(f) || f.split(/[\\/]/).some((p) => p === '..' || p === '.')
  || !f.replace(/^[a-z]+\//, '') || /[\\/]$/.test(f) || f.replace(/^[a-z]+\//, '').includes('/');
const reviewOk = (m, exists) => Array.isArray(m.review_files) && m.review_files.length > 0 && m.review_files.every((f) => !badName(f) && exists(f));
const filled = (v) => typeof v === 'string' && v.trim().length > 0;
// a new tool also says what its own thing is and on what it rests (the grade alone is not a record)
const uniqueOk = (m, isNew = false) => GOOD_GRADES.includes((m.unique || {}).grade) && (!isNew || (filled(m.unique.what) && filled(m.unique.basis)));
export function check(meta, debt, exists, max = { unique: UNIQUE_MAX, review: REVIEW_MAX }) {
  const fails = [];
  for (const [id, m] of Object.entries(meta)) {
    const live = m.live_since != null;
    if (m.review_files !== undefined && !Array.isArray(m.review_files)) fails.push(`${id}: review_files is ${JSON.stringify(m.review_files)}, not a list of file names (${RULE}). Fix: write it as a list, ["<file>.md"]`);
    if (GOOD_GRADES.includes((m.unique || {}).grade) && !live && !uniqueOk(m, true)) fails.push(`${id}: unique.grade ${m.unique.grade} but unique.${filled(m.unique.what) ? 'basis' : 'what'} is empty (${RULE}). Fix: write what our own thing is and the measurement or comparison it rests on`);
    else if (!uniqueOk(m) && !(live && debt.unique.includes(id))) fails.push(`${id}: unique.grade ${JSON.stringify((m.unique || {}).grade ?? null)}, wanted ${GOOD_GRADES.join(' or ')} (${RULE}). Fix: compare with the top pages or measure, then write unique {grade, what, basis, date}`);
    else if (!reviewOk(m, exists) && !(live && debt.review.includes(id) && !(m.review_files || []).length)) {
      const list = Array.isArray(m.review_files) ? m.review_files : [];
      const wrong = list.filter((f) => badName(f)), missing = list.filter((f) => !badName(f) && !exists(f));
      fails.push(`${id}: review_files ${wrong.length ? `name things that are not one file of the review folder: ${wrong.map((f) => JSON.stringify(f)).join(', ')}` : missing.length ? `name files that are not in the review folder: ${missing.join(', ')}` : 'empty'} (${RULE}). Fix: name the judging notes of this tool`);
    }
  }
  for (const k of ['unique', 'review']) {
    const list = debt[k];
    if (!Array.isArray(list)) { fails.push(`tool-records-debt.json: ${k} is not a list`); continue; }
    if (new Set(list).size !== list.length) fails.push(`tool-records-debt.json ${k}: a tool written twice`);
    if (list.length > max[k]) fails.push(`tool-records-debt.json ${k}: ${list.length} tools, at most ${max[k]} (the debt may only shrink)`);
    for (const id of list) {
      const m = meta[id];
      if (!m) { fails.push(`tool-records-debt.json ${k}: ${id} is not in the records file (take it out)`); continue; }
      if (m.live_since == null) fails.push(`tool-records-debt.json ${k}: ${id} is not live; a new tool cannot go into debt`);
      else if (k === 'unique' ? uniqueOk(m) : reviewOk(m, exists)) fails.push(`tool-records-debt.json ${k}: ${id} now holds (take it out of debt)`);
    }
  }
  return fails;
}

const P = argPaths(['records', 'reviews']);
// a review file as scorecard.py parse_review finds it: "improve/x.md" or "x.md", both inside the review folder
const exists = (f) => { try { return fs.statSync(path.join(P.reviews, f.replace(/^[a-z]+\//, ''))).isFile(); } catch { return false; } };
const meta = readJson(P.records);
const debt = readJson(path.join(SITE, 'tests', 'tool-records-debt.json'));
const fails = check(meta, debt, exists);
assert.deepEqual(fails, [], `tool records (${P.records}):\n` + fails.join('\n'));

// ---------- broken on purpose ----------
const clone = (x) => JSON.parse(JSON.stringify(x));
const good = Object.keys(meta).find((id) => uniqueOk(meta[id]) && reviewOk(meta[id], exists));
assert.ok(good, 'a tool that holds both, to copy');
const add = (over) => { const m = clone(meta); m['new-tool'] = { ...clone(meta[good]), live_since: null, ...over }; return m; };
const cases = [
  ['a new tool with grade 주장만', add({ unique: { ...meta[good].unique, grade: '주장만' } }), debt, true],
  ['a new tool with grade 없음', add({ unique: { grade: '없음', what: '', basis: '', date: '2026-12-22' } }), debt, true],
  ['a new tool with no unique', add({ unique: undefined }), debt, true],
  ['a new tool with empty review_files', add({ review_files: [] }), debt, true],
  ['a new tool with no review_files', add({ review_files: undefined }), debt, true],
  ['a new tool naming a review file that is not there', add({ review_files: ['no-such-review.md'] }), debt, true],
  ['a new tool put in debt', add({ unique: { grade: '주장만' }, review_files: [] }), { unique: [...debt.unique.slice(1), 'new-tool'], review: [...debt.review.slice(1), 'new-tool'] }, true],
  ['the unique debt grown by one live tool', (() => { const m = clone(meta); m[good].unique.grade = '주장만'; return m; })(), { ...debt, unique: [...debt.unique, good] }, true],
  ['the review debt grown by one live tool', (() => { const m = clone(meta); m[good].review_files = []; return m; })(), { ...debt, review: [...debt.review, good] }, true],
  ['a live tool lowered to 주장만, not in debt', (() => { const m = clone(meta); m[good].unique.grade = '주장만'; return m; })(), debt, true],
  ['a debt tool that now holds', (() => { const m = clone(meta); m[debt.unique[0]].unique = { grade: '대조함' }; return m; })(), debt, true],
  ['a debt tool that is gone', (() => { const m = clone(meta); delete m[debt.review[0]]; return m; })(), debt, true],
  ['a new tool naming "." as its review', add({ review_files: ['.'] }), debt, true],
  ['a new tool naming the review folder itself', add({ review_files: [path.basename(P.reviews) + '/'] }), debt, true],
  ['a new tool naming an empty file name', add({ review_files: [''] }), debt, true],
  ['a new tool naming a file outside the review folder', add({ review_files: ['../' + path.basename(P.records)] }), debt, true],
  ['a new tool naming an absolute path', add({ review_files: [path.resolve(P.reviews, meta[good].review_files[0].replace(/^[a-z]+\//, ''))] }), debt, true],
  ['a new tool with review_files as one string', add({ review_files: meta[good].review_files[0] }), debt, true],
  ['a new tool with grade 대조함 but empty what and basis', add({ unique: { ...meta[good].unique, what: '', basis: '' } }), debt, true],
  ['a new tool with grade 잰 것 but empty basis', add({ unique: { ...meta[good].unique, grade: '잰 것', basis: ' ' } }), debt, true],
  ['a new tool that holds both', add({}), debt, false],
];
let caught = 0;
for (const [what, m, d, bad] of cases) {
  const got = check(m, d, exists).length > 0;
  if (got === bad) caught++; else console.error(`not as written: ${what} (wanted ${bad ? 'a stop' : 'a pass'})`);
}
assert.equal(caught, cases.length, `broken inputs judged as written: ${caught} of ${cases.length}`);
const live = Object.values(meta).filter((m) => m.live_since != null).length;
console.log(`tool-records.test: ${Object.keys(meta).length} tools (${live} live); unique debt ${debt.unique.length} (at most ${UNIQUE_MAX}), review debt ${debt.review.length} (at most ${REVIEW_MAX}); ${caught} of ${cases.length} broken inputs judged as written`);
