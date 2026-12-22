// The About page's table "What we wrote ourselves" (content/en/_about.md: {{OWN_ENGINES}} and the counts
// {{OWN_ENGINES_N}}, {{OWN_ENGINES_FILES}}, {{OWN_ENGINES_ROWS}}). One row per tool whose file reading and writing code
// was written for this site: own-engines.json gives the tool, a sentence on what that code does and the source files
// the sentence is about. The build stops when a row names a tool that is not on the site or a source file that is not
// there. That each row's tool is recorded as kind 'engine' in the per-tool records is checked by
// tests/own-engines.test.mjs (checks.sh), not here: the page does not change with those records, and a build that read
// them would make each new tool's record a change of every page (tests/scope.mjs: full e2e). The counts of each tool's test result files (research/<id>/*.csv, committed, by git) and of their rows
// (records after each file's header line, blank lines not counted) are worked out here on every build, not written by
// hand. tests/own-engines.mjs counts them again on its own (git and Python's csv module) and checks the built page.
import fs from 'node:fs';
import path from 'node:path';
import { esc } from './md-inline.mjs';

export const OWN_FILE = 'own-engines.json';
export const RESULT_SPEC = (id) => `research/${id}/*.csv`;
export const CAPTION_ID = 'own-engines-cap';

// non-blank records of a CSV text (RFC 4180: a quoted field may hold commas, quotes as "" and line breaks). The same
// function and meaning as csvRecords for the tool pages' measured line (made on another branch, 2026-12-21), so the
// two can become one.
export function csvRecords(text) {
  let n = 0, q = false, any = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') i++; else q = false; } continue; }
    if (c === '"') { q = true; any = true; } else if (c === '\n' || c === '\r') { if (any) n++; any = false; if (c === '\r' && text[i + 1] === '\n') i++; } else any = true;
  }
  return n + (any ? 1 : 0);
}

// rows -> [{ id, name, wrote, sources, files, rows }] or throws with the reason. root: the site folder; git(args): the
// build's git; tools: TOOLS of tools.mjs; own: the parsed own-engines.json (tests pass changed copies); noGit(why): when
// given, a copy without git history counts the files on disk and says so through it (the build adds it to its date
// problems, so a release stops: tests/e2e.cjs "release without git history must fail"); without it, no git throws
export function ownEngines({ root, git, tools, own, noGit }) {
  own ||= JSON.parse(fs.readFileSync(path.join(root, OWN_FILE), 'utf8'));
  const seen = new Set(), out = [];
  for (const r of own.rows || []) {
    const where = `${OWN_FILE}: ${r.id}`;
    if (seen.has(r.id)) throw new Error(`${where} is listed twice`);
    seen.add(r.id);
    const tool = tools.find((x) => x.id === r.id);
    if (!tool) throw new Error(`${where} is not a tool of tools.mjs`);
    if (typeof r.wrote !== 'string' || r.wrote.trim().length < 20) throw new Error(`${where} has no sentence (wrote)`);
    if (!Array.isArray(r.sources) || !r.sources.length) throw new Error(`${where} names no source file`);
    // basis: the published descriptions it follows (names; tests/own-engines.mjs finds each in the tool's sources), or
    // "none" with the sentence the page says instead
    const listed = Array.isArray(r.basis) && r.basis.length && r.basis.every((b) => typeof b === 'string' && b.trim());
    if (!listed && r.basis !== 'none') throw new Error(`${where}: basis must be a list of names or "none"`);
    if (r.basis === 'none' && (typeof r.note !== 'string' || !/^[A-Z][^]{20,}\.$/.test(r.note.trim()))) throw new Error(`${where}: basis "none" needs a note, a sentence for the page`);
    if (listed && r.note) throw new Error(`${where}: a note only with basis "none"`);
    for (const s of r.sources) if (!/^src\/[\w./-]+\.js$/.test(s) || s.includes('..') || !fs.statSync(path.join(root, s), { throwIfNoEntry: false })?.isFile()) throw new Error(`${where}: source file ${s} is not there`);
    let list;
    try { list = git(['ls-files', '--', RESULT_SPEC(r.id)]).split('\n').filter(Boolean); } catch (e) {
      if (!noGit) throw e;
      noGit(`${RESULT_SPEC(r.id)}: git not available (${String(e.message).split('\n')[0]})`);
      // the files git's pathspec would match: *.csv anywhere under research/<id>/ (* matches / in a pathspec)
      const walk = (d) => (fs.existsSync(path.join(root, d)) ? fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(`${d}/${x.name}`) : /\.csv$/.test(x.name) ? [`${d}/${x.name}`] : [])) : []);
      list = walk(`research/${r.id}`);
    }
    if (!list.length) throw new Error(`${where} has no committed result file ${RESULT_SPEC(r.id)}`);
    const rows = list.reduce((a, f) => a + Math.max(csvRecords(fs.readFileSync(path.join(root, f), 'utf8')) - 1, 0), 0);
    out.push({ id: r.id, name: tool.name.en, wrote: r.wrote.trim(), sources: r.sources, basis: r.basis, note: r.note?.trim() || null, files: list.length, rows });
  }
  if (!out.length) throw new Error(`${OWN_FILE} has no rows`);
  return out;
}

const n = (x) => x.toLocaleString('en-US');
export const totals = (rows) => ({ n: rows.length, files: rows.reduce((a, r) => a + r.files, 0), rows: rows.reduce((a, r) => a + r.rows, 0) });
// the counts in the text before it is read as Markdown
// linked(id): the build wrote a link to research/<id>/ files on that tool's own page ({{OWN_ENGINES_LINKED}})
export const fillCounts = (text, rows, linked = () => false) => {
  const t = totals(rows);
  return text.replace(/\{\{OWN_ENGINES_N\}\}/g, n(t.n)).replace(/\{\{OWN_ENGINES_FILES\}\}/g, n(t.files)).replace(/\{\{OWN_ENGINES_ROWS\}\}/g, n(t.rows))
    .replace(/\{\{OWN_ENGINES_SPEC\}\}/g, n(rows.filter((r) => r.basis !== 'none').length))
    .replace(/\{\{OWN_ENGINES_NOTES\}\}/g, rows.filter((r) => r.basis === 'none').map((r) => r.note).join(' '))
    .replace(/\{\{OWN_ENGINES_LINKED\}\}/g, n(rows.filter((r) => linked(r.id)).length));
};
// the table, put in after the Markdown is read (its own caption id, so the numbered tables of the other pages keep theirs)
export function tableHtml(rows, lang = 'en') {
  return `<div class="table-wrap" role="region" aria-labelledby="${CAPTION_ID}" tabindex="0"><table class="own-engines"><caption id="${CAPTION_ID}">Tools whose file code was written for this site, with the test result files in their raw data</caption>`
    + '<thead><tr><th scope="col">Tool</th><th scope="col">What our code does</th><th scope="col" class="n">Result files (CSV)</th><th scope="col" class="n">Rows</th></tr></thead><tbody>'
    + rows.map((r) => `<tr><th scope="row"><a href="/${lang}/${r.id}/">${esc(r.name)}</a></th><td>${esc(r.wrote)}</td><td class="n">${n(r.files)}</td><td class="n">${n(r.rows)}</td></tr>`).join('')
    + '</tbody></table></div>';
}
export const PLACE = '<p>{{OWN_ENGINES}}</p>';
