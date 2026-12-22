// The About page's own-code table (scripts/own-engines.mjs, checked by tests/own-engines.mjs), without a build or a
// browser (2026-12-22). Usage: node tests/own-engines.test.mjs --records <the per-tool records> (checks.sh names them).
// The rows and counts the build makes from own-engines.json and git are put into a page made from
// the section of content/en/_about.md, and the check must pass on it and fail on each changed copy:
//   the table taken out, a row added (count +1), a source path that is not there, a tool that is not an engine.
// Each row's tool must be recorded as kind 'engine' (checked here, with the records). The build's own refusals are tried
// too (a missing source, a tool that is not on the site, a row twice, a path out of src/).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { TOOLS } from '../tools.mjs';
import * as OWN from '../scripts/own-engines.mjs';
import { check, countByPython, readOwn, SITE } from './own-engines.mjs';

const git = (args) => execFileSync('git', args, { cwd: SITE, encoding: 'utf8' });
const own = readOwn();
// the per-tool records, which say which tools are engines: named by checks.sh with --records, as for
// registration.test.mjs (not by the build or by e2e: scripts/own-engines.mjs)
const argv = process.argv.slice(2), recordsFile = argv.includes('--records') ? argv[argv.indexOf('--records') + 1] : null;
if (!recordsFile) { console.error('usage: node tests/own-engines.test.mjs --records <per-tool records json>'); process.exit(2); }
const meta = JSON.parse(fs.readFileSync(path.resolve(recordsFile), 'utf8'));
const rows = OWN.ownEngines({ root: SITE, git, tools: TOOLS });
const counts = countByPython(own.rows);
const linked = (id) => !!counts[id]?.article; // without a build: the article names {{RESEARCH:<id>}}
const ids = new Set(TOOLS.map((x) => x.id));
const pageExists = (id) => ids.has(id);

// the section as the page shows it: its paragraphs with the counts filled in, the table where {{OWN_ENGINES}} stands
const about = fs.readFileSync(path.join(SITE, 'content', 'en', '_about.md'), 'utf8');
const sec = about.match(/## What we wrote ourselves\n([\s\S]*?)\n## /);
assert.ok(sec, 'content/en/_about.md has the section');
const paras = OWN.fillCounts(sec[1], rows, linked).split(/\n\n+/).map((p) => p.trim()).filter(Boolean)
  .map((p) => (p === '{{OWN_ENGINES}}' ? OWN.tableHtml(rows) : `<p>${p}</p>`)).join('');
const page = `<article><h2 id="x">What we wrote ourselves</h2>${paras}<h2 id="y">Next</h2></article>`;
assert.ok(!/\{\{OWN_ENGINES/.test(page), 'every placeholder filled');
let n = 0;
const holds = (p, o = own, why = 'the page as built') => { assert.deepEqual(check({ html: p, own: o, meta, counts, pageExists, linked }), [], why); n++; };
const fails = (p, o, why, re, c = counts) => { const bad = check({ html: p, own: o, meta, counts: c, pageExists, linked }); assert.ok(bad.length && (!re || bad.some((b) => re.test(b))), `${why}: should fail, got ${JSON.stringify(bad)}`); n++; };

holds(page);
assert.equal(rows.length, own.rows.length);
for (const r of rows) assert.deepEqual({ files: r.files, rows: r.rows }, { files: counts[r.id].files, rows: counts[r.id].rows }, r.id + ': the build counts as git + Python csv');
n++;

// mutations of the page
fails(page.replace(/<div class="table-wrap"[\s\S]*?<\/table><\/div>/, ''), own, 'table taken out', /tables/);
const last = page.match(/<tr><th scope="row">(?:(?!<tr>)[\s\S])*?<\/tr>(?=<\/tbody>)/)[0];
fails(page.replace(last, last + last), own, 'a row added (rows +1)', /table rows/);
fails(page.replace(/(<td class="n">)([\d,]+)(<\/td><\/tr><\/tbody>)/, (m, a, b, c) => a + (Number(b.replace(/,/g, '')) + 1).toLocaleString('en-US') + c), own, 'last row count +1', /counted here/);
fails(page.replace(/For [\d,]+ of the tools/, 'For 99 of the tools'), own, 'tool count in the text', /of the tools/);
fails(page.replace('href="/en/' + rows[0].id + '/"', 'href="/en/not-a-tool/"'), own, 'a link to a page that is not there');

// mutations of own-engines.json
const bb = JSON.parse(JSON.stringify(own)); bb.rows.find((r) => Array.isArray(r.basis)).basis.push('RFC 99999');
fails(page, bb, 'a basis named in none of its sources', /basis "RFC 99999"/, countByPython(bb.rows));
fails(page.replace(/For [\d,]+ of them it follows/, 'For 18 of them it follows'), own, 'the count of tools with a published description', /it follows/);
fails(page.replace(/RFC 9559/, 'RFC 9999'), own, 'an example that is no row\'s basis', /example RFC 9999/);
fails(page.replace(own.rows.find((r) => r.basis === 'none').note, ''), own, 'a note of a tool with no published description left out', /note is not in the text/);
fails(page.replace(/The pages of [\d,]+ of these/, 'The pages of 18 of these'), own, 'the count of pages linking their raw data', /link their raw data/);
const copy = () => JSON.parse(JSON.stringify(own));
const noSrc = copy(); noSrc.rows[0].sources = ['src/not-there.js'];
fails(page, noSrc, 'a source path that is not there', /is not there/);
const notEngine = TOOLS.find((x) => meta[x.id] && meta[x.id].kind !== 'engine');
assert.ok(notEngine, 'a tool that is not an engine, for the case below');
const ne = copy(); ne.rows[0].id = notEngine.id;
fails(page, ne, 'a tool that is not an engine', /not kind 'engine'/);

// the build stops on the same things
const refuses = (o, re, why) => { assert.throws(() => OWN.ownEngines({ root: SITE, git, tools: TOOLS, own: o }), re, why); n++; };
refuses(noSrc, /is not there/, 'build: missing source');
// every row of own-engines.json is an engine tool by the records, and each engine tool without a row is said
const engines = Object.keys(meta).filter((k) => meta[k].kind === 'engine'), missing = engines.filter((k) => !own.rows.some((r) => r.id === k));
assert.deepEqual(own.rows.filter((r) => meta[r.id]?.kind !== 'engine').map((r) => r.id), [], 'own-engines.json rows are engine tools'); n++;
const gone = copy(); gone.rows[0].id = 'not-a-tool'; refuses(gone, /not a tool/, 'build: not a tool');
const twice = copy(); twice.rows.push(twice.rows[0]); refuses(twice, /listed twice/, 'build: listed twice');
const nb = copy(); delete nb.rows[0].basis; refuses(nb, /basis must be/, 'build: no basis');
const nn = copy(); nn.rows.find((r) => r.basis === 'none').note = ''; refuses(nn, /needs a note/, 'build: basis none without a note');
const up = copy(); up.rows[0].sources = ['src/../tools.mjs']; refuses(up, /is not there/, 'build: a path out of src/');

// a copy without git: the build says so (its date problems stop a release) and counts the files on disk, the same here
{ const said = [], noGitRows = OWN.ownEngines({ root: SITE, git: () => { throw new Error('not a git repository'); }, tools: TOOLS, noGit: (w) => said.push(w) });
  assert.equal(said.length, rows.length, 'no git: said once per tool');
  assert.deepEqual(noGitRows.map((r) => [r.id, r.files, r.rows]), rows.map((r) => [r.id, r.files, r.rows]), 'no git: the files on disk, the same counts here');
  assert.throws(() => OWN.ownEngines({ root: SITE, git: () => { throw new Error('not a git repository'); }, tools: TOOLS }), /not a git repository/, 'no git and no noGit: throws'); n += 3; }
// csvRecords: the build's count agrees with Python's csv module on quoted line breaks and blank lines
assert.equal(OWN.csvRecords('a,b\n1,"x\ny"\n\n2,3\r\n'), 3); n++;
console.log(`own-engines: ${n} cases (page as built holds; table out, row +1, count +1, text count, bad link, missing source, not an engine, basis not in its sources, spec count, example, note, linked count fail; build refuses 6, no git 3; ${own.rows.length} of ${engines.length} engine tools have a row${missing.length ? ', without one: ' + missing.join(', ') : ''})`);
