#!/usr/bin/env node
// Two checks of the words of the tool pages, without a browser (2026-12-08):
//
// (a) Limits against research/<id>/limits.csv. A limits table is a limits.csv whose header is
//       where,limit,value,unit,tried,page,basis
//     value: the number the code holds (bytes, ms, entries ...); unit: its unit in words.
//     page:  the words the page uses for it, such as "1,000 MB" or "20,000 files" (their number times the unit's size must
//            be the value: MB 10^6, GB 10^9, KB 10^3, MiB/Mi 2^20, GiB 2^30, KiB 2^10, minutes 60,000 ms, seconds 1,000 ms,
//            any other word 1), or "left out: <why>" for a limit the page does not give.
//     tried: "yes" (a test reached the value), "over: <the words on the page for the larger value tried and refused>",
//            "lower" (tried with the limit set lower in a test), or "no" (not tried).
//     Each limit the page gives must be on content/en/<id>.md in those words. A limit not tried at its value (over, lower,
//     no) must not sit in a sentence that says measured, tried, tested or reached without a negation; a "no" limit must
//     sit in a sentence that says it was not tried; a "lower" one too, or the Limits section says so of all its limits
//     ("No test reached one of these limits ..."); an "over" one's larger value must be on the page.
//     A limits.csv of another shape fails, except the measurement records listed in MEASURE_LOGS (that list may only shrink).
//     Why: Merge EPUB (improve/2026-12-07-review-merge-epub-1.md, blocker 3: "not tried" read as size only) and Edit EPUB
//     Metadata (improve/2026-12-08-review-edit-epub-metadata.md, 1st blocker 2: limits left out of the not-tried list),
//     two tools in a row.
//
// (b) Strong words. Every sentence of a tool page (content/en/<id>.md) and of the English screen text in tools.mjs (the
//     tool's entry, and UI.en as "_ui") that holds one of STRONG's words must be listed in tests/strong-claims.json under
//     that id, with its basis: a test file under tests/ and a name in it, or a research file and its line
//     (research/<id>/<file>:<line>), each found on disk; words may follow. A sentence listed under "_shared" (with a basis)
//     passes anywhere. The sentences there on 2026-12-08 were frozen with basis OLD ("old sentence, basis not checked"):
//     their number may only shrink, and only the ids frozen then may hold them. A listed sentence that is no longer there
//     fails (take it out). So a new or reworded strong sentence needs its basis written next to it.
//     Why: the e2e lists of banned words (never, always ...) were met by other words: "nothing in the page's code expands
//     an entity" (improve/2026-12-08-review-edit-epub-metadata.md, 2nd blocker 1), after "never expanded".
//
//   node tests/page-claims.test.mjs              both checks, then the mutation cases; exit 0 when all hold
//   node tests/page-claims.test.mjs --list <id>  the sentences of <id> not yet listed, as JSON entries with an empty basis
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = path.join(SITE, 'tests', 'strong-claims.json');
export const OLD = 'old sentence, basis not checked';
// the frozen sentences (2026-12-08) and the ids that hold them: may only shrink
const OLD_MAX = 1551; // (1551: 2026-12-24, Split PDF written again, 17 old sentences gone, with the pages above; 1568: 2026-12-24, Repair WAV's line on its runs on the published site has its basis; 1569: 2026-12-24, Repair WAV's page written again, its last old sentences each with a basis; 1585: 2026-12-24, Repair WAV's old sentences and those of the pages above counted together; 1601: 2026-12-23, those two and Fix CSV for Excel's page together; 1641: 2026-12-23, Email File Viewer's and Split Long PDF Page's rewrites together: 1661: 2026-12-23, a file with nothing to cut by height is no error any more, its old sentence gone; 1662: 2026-12-23, Split Long PDF Page written again, 38 old sentences gone; 1680: 2026-12-23, Email File Viewer's label for its text-only view is a new one; 1681: 2026-12-23, those rewrites and Email File Viewer's together; 1732: 2026-12-23, Email File Viewer's note on pictures from the web says what the pictures cannot tell, with its basis; 1733: 2026-12-23, Email File Viewer's page written again, 17 of its old sentences reworded, each with its basis, or taken out; 1750: 2026-12-23, Email File Viewer's note on deep nesting takes its limit from the engine; 1700: 2026-12-23, XLS to XLSX written again too, 27 old sentences gone; 1727: 2026-12-23, Webarchive Viewer's page and its measured line written again, 24 old sentences gone; 1751: 2026-12-23, both of today's rewrites together: 1773: 2026-12-23, the check record of Find External Links in Excel moved from its page to research/find-external-links-in-excel/SOURCES.md; 1767: 2026-12-23, Merge EPUB's line on its six checks written again, with its basis; 1768: 2026-12-23, three more of Merge EPUB's, on its limits, written again or taken out; 1771: 2026-12-23, 18 of Merge EPUB's old sentences reworded, each with its basis, or taken out; 1789: 2026-12-23, Find External Links in Excel's old sentences on its places and samples reworded, each with its basis; 1794: 2026-12-23, nine of Remove PDF Metadata's old sentences reworded or taken out; 1803: 2026-12-23, Word Tracked Changes to Excel's eight old sentences reworded or taken out; 1811: 2026-12-22, Photo Date from Filename's old sentences on the Samsung answer and the sources of the name forms reworded; 1813: 2026-12-22, Photo Date from Filename's four old sentences reworded or taken out; 1817: 2026-12-22, Resize Image's seven old sentences reworded or taken out; 1824: 2026-12-17, Protect PDF's keep-both-passwords line reworded with its basis; 1825: 2026-12-17, Unlock PDF's seven sentences on AES-256 restrictions reworded or taken out, with their basis; 1832: 2026-12-15, XLSX to CSV's four test-count sentences given their basis with the Merged cells choice; 1836: 2026-12-15, Find External Links in Excel's web and mail hyperlinks sentence given its basis; 1837: 2026-12-14, Word Tracked Changes to Excel's saved-cells sentence reworded for the Page column, with its basis; 1838: 2026-12-10, Fix MP3 Tag Encoding's over 64 KiB sentence given its basis)
const OLD_IDS_MAX = 52;

// The words, from what the reviews before publishing found (the review files are under bets/webtools/improve/; the
// record of repeated findings, kind overclaim-wording):
//   never, always          that record's first entries (2026-11-28); Merge EPUB "never expanded" (2026-12-07 review,
//                          after deploy); Edit EPUB Metadata 1st, blocker 5
//   nothing                Edit EPUB Metadata 2nd, blocker 1 ("nothing in the page's code expands an entity")
//   every, all             the word list that record names (always|never|every|all|byte for byte); "every place" (Find
//                          External Links in Excel, 12-07); "every MMS" (SMS Backup XML to Excel, 12-05)
//   only                   Edit EPUB Metadata 1st, blocker 1 ("only the package document is written anew": the NCX and
//                          the cover page are too)
//   byte for byte, identical, exactly   the Remove PDF Metadata review (in that record); the same kind of sameness claim
//   none, any, anything, entire, whole, no ... at all, cannot, impossible   the same kinds of absolute words (none/any
//                          beside nothing/every; whole/entire beside all; cannot/impossible beside never)
//   zero                   SMS Backup XML to Excel spec review, 12-05 ("no upload" written as "zero requests")
// Not here: "each" (627 times on the pages on 2026-12-08; the 12-05 page cut that made "each" a general claim was a
// dropped qualifier, which no word list sees).
export const STRONG = /\b(never|always|nothing|none|all|every|everything|everyone|everywhere|any|anything|anyone|anywhere|entire|entirely|whole|only|cannot|can[’']t|impossible|exactly|identical|identically|byte[- ]for[- ]byte|at all|no one|zero)\b/i;

// ---------- text into sentences ----------
const plain = (s) => s.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, '')
  .replace(/\s+/g, ' ').trim();
export const sentencesOf = (block) => plain(block).split(/(?<=[.!?]["”’)]?)\s+(?=["“(]?[A-Z0-9{])/).map((s) => s.trim()).filter(Boolean);
// a markdown page: headings, lines, list items and table cells are blocks; code fences and table rules are skipped
export function pageSentences(md) {
  const out = []; let fence = false;
  for (let line of md.split('\n')) {
    if (/^\s*```/.test(line)) { fence = !fence; continue; }
    if (fence || !line.trim() || /^\s*\|?\s*:?-{3,}/.test(line)) continue;
    line = line.replace(/^\s*#+\s*/, '').replace(/^\s*(?:[-*+]|\d+\.)\s+/, '');
    const cells = /^\s*\|/.test(line) ? line.split('|').map((c) => c.trim()).filter(Boolean) : [line];
    for (const c of cells) out.push(...sentencesOf(c));
  }
  return out;
}
// a label (a button, a heading, a choice: under 7 words, no end mark, such as "None" or "All tools by type") says nothing
// to check; a sentence ends in . ! ? : or a closing quote or bracket after one
export const isLabel = (s) => !/[.!?:]["”’)]?$/.test(s) && s.split(/\s+/).length < 7;
export const strongOf = (sentences) => [...new Set(sentences.filter((s) => STRONG.test(s.replace(/\{\w+\}/g, '')) && !isLabel(s)))];
// the English strings of a tools.mjs object: every string under a key "en", at any depth
export function englishStrings(o, inEn = false, out = []) {
  if (typeof o === 'string') { if (inEn) out.push(o); return out; }
  if (Array.isArray(o)) { for (const x of o) englishStrings(x, inEn, out); return out; }
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (k === 'ko') continue; englishStrings(v, inEn || k === 'en', out); }
  return out;
}
export const uiSentences = (strings) => strings.flatMap((s) => sentencesOf(s));

// ---------- (a) limits ----------
export function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; } else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}
export const LIMITS_HEAD = ['where', 'limit', 'value', 'unit', 'tried', 'page', 'basis'];
const UNIT = { MB: 1e6, GB: 1e9, KB: 1e3, MiB: 2 ** 20, Mi: 2 ** 20, GiB: 2 ** 30, KiB: 2 ** 10, minutes: 60000, minute: 60000, seconds: 1000, second: 1000 };
export function wordsValue(words) {
  const m = /^([\d,]+(?:\.\d+)?)(?:\s+(\S+))?/.exec(words);
  if (!m) return null;
  return Number(m[1].replace(/,/g, '')) * (UNIT[m[2]] || 1);
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordsRe = (w) => new RegExp(`(?<![\\w,.])${esc(w)}(?![\\w]|[.,]\\d)`);
const NEG = /\b(not|no|never|without|none)\b/i, SAYS_MEASURED = /\b(measured|tried|tested|reached)\b/i;
const ALL_NOT = /\b(no test reached|none of these limits was (tried|reached|measured)|these limits were not (tried|reached|measured))\b/i;
export function limitsSection(md) {
  const m = /^##\s+Limits\s*$/m.exec(md);
  if (!m) return '';
  const rest = md.slice(m.index + m[0].length), e = /^##\s/m.exec(rest);
  return e ? rest.slice(0, e.index) : rest;
}
// problems of one tool's limits table against its page (strings; empty when it holds)
export function limitsProblems(id, csvText, md) {
  const rows = parseCsv(csvText), p = [];
  if (!rows.length || rows[0].join(',') !== LIMITS_HEAD.join(',')) return [`research/${id}/limits.csv: the header is not ${LIMITS_HEAD.join(',')}`];
  const sents = pageSentences(md), limSents = pageSentences(limitsSection(md)), allNot = limSents.some((s) => ALL_NOT.test(s));
  rows.slice(1).forEach((r, i) => {
    const at = `research/${id}/limits.csv row ${i + 2} (${r[0]}: ${r[1]})`;
    if (r.length !== LIMITS_HEAD.length) { p.push(`${at}: ${r.length} fields, not ${LIMITS_HEAD.length}`); return; }
    const [, , value, , tried, page, basis] = r;
    if (!basis.trim()) p.push(`${at}: no basis`);
    if (!/^(yes|lower|no|over: .+)$/.test(tried)) { p.push(`${at}: tried is "${tried}", not yes, lower, no or "over: <words>"`); return; }
    if (/^left out:/.test(page)) { if (!page.replace(/^left out:/, '').trim()) p.push(`${at}: left out of the page with no reason`); return; }
    if (!page.trim()) { p.push(`${at}: page is empty (the words on the page, or "left out: <why>")`); return; }
    if (/^\d[\d,.]*$/.test(value) && wordsValue(page) !== Number(value)) p.push(`${at}: "${page}" is ${wordsValue(page)}, the value is ${value}`);
    const re = wordsRe(page), with_ = sents.filter((s) => re.test(s));
    if (!with_.length) { p.push(`${at}: "${page}" is not on content/en/${id}.md`); return; }
    if (tried === 'yes') return;
    for (const s of with_) if (SAYS_MEASURED.test(s) && !NEG.test(s)) p.push(`${at}: not tried at its value, but the page says so: "${s}"`);
    const said = with_.some((s) => NEG.test(s) && SAYS_MEASURED.test(s));
    if (tried === 'no' && !said) p.push(`${at}: not tried, and no sentence with "${page}" says so`);
    if (tried === 'lower' && !said && !allNot) p.push(`${at}: tried only with a lower limit, and neither a sentence with "${page}" nor the Limits section says it was not tried at its value`);
    if (tried.startsWith('over: ') && !sents.some((s) => wordsRe(tried.slice(6)).test(s))) p.push(`${at}: the value tried, "${tried.slice(6)}", is not on the page`);
  });
  return p;
}
// measurement records named limits.csv (rows of measured cases, not a table of limits); each one's numbers are matched
// to its page by the test named. May only shrink.
export const MEASURE_LOGS = {
  'pdf-to-text': 'tests/pdf-text-e2e.cjs',
  'search-multiple-pdfs': 'tests/pdf-search-e2e.cjs',
  'zpl-viewer': 'tests/zpl-viewer-e2e.cjs',
  'find-external-links-in-excel': 'tests/xlsx-links.mjs',
};

// ---------- (b) strong words ----------
export function basisProblem(basis, exists, read) {
  if (!basis || !basis.trim()) return 'no basis';
  if (basis === OLD) return null;
  const t = /^(tests\/[\w.-]+)\s+(\S[^:;,]*)/.exec(basis);
  if (t) {
    if (!exists(t[1])) return `${t[1]} is not there`;
    const name = t[2].trim().split(/\s+/).slice(0, 3).join(' ');
    return read(t[1]).includes(name) ? null : `"${name}" is not in ${t[1]}`;
  }
  const r = /^(research\/[a-z0-9-]+\/[\w.-]+):(\d+)\b/.exec(basis);
  if (r) {
    if (!exists(r[1])) return `${r[1]} is not there`;
    return read(r[1]).split('\n').length >= +r[2] ? null : `${r[1]} has no line ${r[2]}`;
  }
  return 'the basis is neither "tests/<file> <name in it>" nor "research/<id>/<file>:<line>"';
}
// current: { id: [sentences] }; baseline: the JSON; returns problems
export function claimProblems(current, baseline, exists, read) {
  const p = [], shared = new Map((baseline._shared || []).map((e) => [e.s, e]));
  const frozen = new Set((baseline._frozen && baseline._frozen.ids) || []);
  let old = 0;
  for (const e of shared.values()) { if (e.basis === OLD) p.push(`_shared: "${e.s}" has no basis (shared sentences need one)`); else { const b = basisProblem(e.basis, exists, read); if (b) p.push(`_shared: "${e.s}": ${b}`); } }
  if (frozen.size > OLD_IDS_MAX) p.push(`_frozen lists ${frozen.size} ids, more than ${OLD_IDS_MAX}: it may only shrink`);
  for (const id of new Set([...Object.keys(current), ...Object.keys(baseline).filter((k) => !k.startsWith('_') || k === '_ui')])) {
    const listed = new Map((baseline[id] || []).map((e) => [e.s, e])), here = new Set(current[id] || []);
    for (const s of here) {
      if (listed.has(s) || shared.has(s)) continue;
      p.push(`${id}: a strong sentence with no basis listed in tests/strong-claims.json: "${s}"`);
    }
    for (const [s, e] of listed) {
      if (!here.has(s)) { p.push(`${id}: tests/strong-claims.json lists a sentence that is no longer there (take it out): "${s}"`); continue; }
      if (e.basis === OLD) { old++; if (!frozen.has(id)) p.push(`${id}: "${s}" is marked "${OLD}", but ${id} was not frozen: write its basis`); continue; }
      const b = basisProblem(e.basis, exists, read);
      if (b) p.push(`${id}: "${s}": ${b}`);
    }
  }
  if (old > OLD_MAX) p.push(`tests/strong-claims.json: ${old} sentences marked "${OLD}", more than ${OLD_MAX}: that number may only shrink`);
  return { problems: p, old };
}

// ---------- the site's files ----------
const exists = (f) => fs.existsSync(path.join(SITE, f));
const read = (f) => fs.readFileSync(path.join(SITE, f), 'utf8');
export async function currentClaims() {
  const { TOOLS, UI } = await import(path.join(SITE, 'tools.mjs'));
  const out = {};
  for (const t of TOOLS) {
    const md = exists(`content/en/${t.id}.md`) ? read(`content/en/${t.id}.md`) : '';
    const s = strongOf([...pageSentences(md), ...uiSentences(englishStrings(t))]);
    if (s.length) out[t.id] = s;
  }
  out._ui = strongOf(uiSentences(englishStrings({ en: UI.en })));
  return { out, ids: TOOLS.map((t) => t.id) };
}

async function main() {
  const { out, ids } = await currentClaims();
  if (process.argv[2] === '--list') {
    const id = process.argv[3], base = JSON.parse(read('tests/strong-claims.json'));
    const listed = new Set([...(base[id] || []), ...(base._shared || [])].map((e) => e.s));
    console.log(JSON.stringify((out[id] || []).filter((s) => !listed.has(s)).map((s) => ({ s, basis: '' })), null, 1));
    return 0;
  }
  const problems = [];
  // (a)
  let tables = 0;
  for (const id of ids) {
    const f = `research/${id}/limits.csv`;
    if (!exists(f)) { if (MEASURE_LOGS[id]) problems.push(`MEASURE_LOGS names ${id}, which has no limits.csv: take it out`); continue; }
    const text = read(f);
    if (text.split('\n')[0] !== LIMITS_HEAD.join(',') && MEASURE_LOGS[id]) continue;
    tables++;
    problems.push(...limitsProblems(id, text, exists(`content/en/${id}.md`) ? read(`content/en/${id}.md`) : ''));
  }
  if (Object.keys(MEASURE_LOGS).length > 4) problems.push('MEASURE_LOGS has more than 4 entries: it may only shrink (write a limits table)');
  // (b)
  const baseline = JSON.parse(read('tests/strong-claims.json'));
  const { problems: cp, old } = claimProblems(out, baseline, exists, read);
  problems.push(...cp);
  // mutation cases: the findings that led here must fail, a listed sentence must pass
  const mut = mutations(out, baseline);
  problems.push(...mut.problems);
  if (problems.length) { console.log(problems.join('\n')); console.log(`page-claims: ${problems.length} problems`); return 1; }
  const all = Object.values(out).reduce((a, s) => a + s.length, 0);
  console.log(`page-claims: ${tables} limits tables matched to their pages (${Object.keys(MEASURE_LOGS).length} measurement records apart); ${all} strong sentences on ${Object.keys(out).length - 1} tools and the shared screen text, ${all - old} with a basis or shared, ${old} old ones not checked; ${mut.caught} of ${mut.cases} mutations caught, ${mut.passed} correct changes passed`);
  return 0;
}

// changes made in memory to real pages: each `bad` must give a problem, each `good` none
function mutations(out, baseline) {
  const problems = []; let cases = 0, caught = 0, passed = 0;
  const md = (id) => read(`content/en/${id}.md`), csv = (id) => read(`research/${id}/limits.csv`);
  const sub = (s, a, b) => { if (!s.includes(a)) throw new Error(`mutation: "${a}" is not in the page (the case needs updating)`); return s.replace(a, b); };
  const claims = (id, text, base = baseline) => claimProblems({ ...out, [id]: strongOf([...pageSentences(text), ...uiSentences(englishStrings(TOOL_OF[id]))]) }, base, exists, read).problems;
  const lim = (id, text, c = csv(id)) => limitsProblems(id, c, text);
  const E = 'edit-epub-metadata', M = 'merge-epub';
  // a new sentence and the baseline with it listed under Edit EPUB Metadata with the given basis
  const NEW = 'An entity the book declares is never expanded.', listed = (basis) => ({ ...baseline, [E]: [...baseline[E], { s: NEW, basis }] });
  const withNew = () => md(E) + '\n' + NEW + '\n';
  const bad = [
    ['Edit EPUB: "nothing in the page\'s code expands an entity" (2nd review, blocker 1)', () => claims(E, sub(md(E), 'are shown as written (such as `&name;`) and are not expanded;', 'are shown as written (such as `&name;`); nothing in the page\'s code expands an entity;'))],
    ['Edit EPUB: "never expanded" (1st review, blocker 5)', () => claims(E, sub(md(E), 'and are not expanded;', 'and are never expanded;'))],
    ['Merge EPUB: "every file is copied byte for byte"', () => claims(M, md(M) + '\nEvery file is copied byte for byte.\n')],
    ['Edit EPUB: the not-tried 16 MiB line taken out', () => lim(E, sub(md(E), ' The 16 MiB limit on a part read whole was not tried.', ''))],
    ['Merge EPUB: the 60,000 files taken out of the not-tried sentence', () => lim(M, sub(md(M), ', and writes up to 60,000 files and 2,000 MB', ', and writes up to 2,000 MB'))],
    ['Merge EPUB: the 16 MiB of a part read whole taken out', () => lim(M, sub(md(M), ', and up to 16 MiB of that for its package document or for a contents file', ''))],
    ['Edit EPUB: "No test reached ..." made "Each test reached ..."', () => lim(E, sub(md(E), 'No test reached one of these limits at the value given.', 'Each test reached these limits at the value given.'))],
    ['Edit EPUB: the XML limits said as tried', () => lim(E, sub(md(E), 'and the other two were not tried', 'and the other two were tried at their values'))],
    ['Merge EPUB: "our tests have not reached these sizes" made "have reached"', () => lim(M, sub(md(M), 'our tests have not reached these sizes, and', 'our tests have reached these sizes, and'))],
    ['Merge EPUB: "which we have not tried either" taken out', () => lim(M, sub(md(M), ', which we have not tried either', ''))],
    ['Merge EPUB: the 1,000 MB limit measured, in a sentence of its own', () => lim(M, sub(md(M), 'One book can be up to 1,000 MB', 'We measured a book of 1,000 MB. One book can be up to 1,000 MB'))],
    ['Edit EPUB: 16 MiB written as 16 MB', () => lim(E, md(E).replaceAll('16 MiB', '16 MB'))],
    ['Edit EPUB: a new strong sentence listed with an empty basis', () => claims(E, withNew(), listed(''))],
    ['Edit EPUB: a new strong sentence listed with a test file that is not there', () => claims(E, withNew(), listed('tests/no-such-file.mjs entities'))],
    ['Edit EPUB: a new strong sentence listed with a name its test file does not hold', () => claims(E, withNew(), listed('tests/epub-edit.mjs no such name'))],
    ['Edit EPUB: a new strong sentence listed with a line its research file does not have', () => claims(E, withNew(), listed('research/edit-epub-metadata/limits.csv:999'))],
    ['Edit EPUB: a new strong sentence listed as old (only the frozen ones may be)', () => claims(E, withNew(), listed(OLD))],
    ['Edit EPUB: a listed sentence no longer on the page', () => claims(E, md(E), listed('tests/epub-edit.mjs never expanded'))],
    ['Edit EPUB: a row of limits.csv with no reason to be left out', () => lim(E, md(E), sub(csv(E), '"left out: said on the screen when a book is stopped for it, not in the page text"', 'left out:'))],
    ['Edit EPUB: a row of limits.csv with an empty basis', () => lim(E, md(E), csv(E).replace(/^(the book,bytes of the file,1000000000,[^\n]*?,"1,000 MB"),"[^"\n]*"$/m, '$1,'))],
    ['Edit EPUB: the 1,000 MB row marked not tried, and no sentence says so', () => lim(E, md(E).replace('No test reached one of these limits at the value given. ', ''), sub(csv(E), 'bytes (1000 MB),lower,', 'bytes (1000 MB),no,'))],
  ];
  const good = [
    ['Edit EPUB: "Nothing is uploaded." added (a shared sentence with a basis)', () => claims(E, md(E) + '\nNothing is uploaded.\n')],
    ['Edit EPUB: a new strong sentence listed with its test', () => claims(E, withNew(), listed('tests/epub-edit.mjs never expanded: e08-entities.epub'))],
    ['Edit EPUB: a new strong sentence listed with its research line', () => claims(E, withNew(), listed('research/edit-epub-metadata/limits.csv:13'))],
    ['Edit EPUB: the page as it is', () => [...claims(E, md(E)), ...lim(E, md(E))]],
    ['Merge EPUB: the page as it is', () => [...claims(M, md(M)), ...lim(M, md(M))]],
  ];
  for (const [name, f] of bad) {
    cases++; const got = f();
    if (got.length) caught++; else problems.push(`mutation not caught: ${name}`);
    if (process.env.PAGE_CLAIMS_SHOW) console.log(`${name}\n  -> ${got.slice(0, 2).join('\n  -> ')}`);
  }
  for (const [name, f] of good) { const got = f(); if (!got.length) passed++; else problems.push(`a correct change failed: ${name}: ${got.slice(0, 3).join(' | ')}`); }
  return { problems, cases, caught, passed };
}
let TOOL_OF = {};

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { TOOLS } = await import(path.join(SITE, 'tools.mjs'));
  TOOL_OF = Object.fromEntries(TOOLS.map((t) => [t.id, t]));
  process.exitCode = await main();
}
