// Unit tests of tests/scope.mjs: changed files -> E2E_SCOPE. Reads this checkout's tools.mjs and tests/e2e.cjs (the
// line rules are checked against their real layout). Run: node tests/scope.test.mjs (exit 0 = all cases hold)
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end (the part-run record cases)
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SITE, scopeOf, sectionsOf, functionsOf, toolBlocksOf, hunksOf, lastDeployCommit, escalate, nextState, fromGit, parseScope, picks, researchRuleOf, toolsPartsOf, NEW_TOOL_SECTIONS, COMING_SECTIONS, insertedRuns, runsNameNew, newCssSelectors, selectorNames, affectedLine, fullRunAge, versionsChanged, passedFullLog, weightsOf, weightsScope, toolTestLinesOf, cssChangedRules, selectorDataTools } from './scope.mjs';
import { parsePartScope, partPicks, partPlan, partOkLine, gateScope, PART_PREP, bracketsOf, readersOf, fnAt } from './scope.mjs';
import { createRequire } from 'node:module';
import os from 'node:os';

const { TOOLS } = await import(path.join(SITE, 'tools.mjs'));
// each file read once (2026-12-20: the rules read the same files for every case; 40% of this run's processor time was
// readFileSync of the same few hundred files). Nothing here writes into the site folder.
const readCache = new Map();
const read = (p) => { if (!readCache.has(p)) { let t = null; try { t = fs.readFileSync(path.join(SITE, p), 'utf8'); } catch { t = null; } readCache.set(p, t); } return readCache.get(p); };
// New files count before they are committed too: with committed files only, a test added without its line in
// READDIR_UNKNOWN passed here and failed for everyone after the commit (2026-12-23). A worktree's node_modules is a link.
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: SITE, encoding: 'utf8' }).split('\n').filter((f) => f && f !== 'node_modules');
const site = 'bets/webtools/site';
const size = (p) => { try { return fs.statSync(path.join(SITE, p)).size; } catch { return null; } };
const ctx = (over = {}) => ({ site, ids: TOOLS.map((t) => t.id), uses: Object.fromEntries(TOOLS.map((t) => [t.id, t.uses || []])), headText: read, baseText: read, headFiles: files, headSize: size, ...over });
const E2E = read('tests/e2e.cjs'), TM = read('tools.mjs');
const lineOf = (text, re, from = 0) => { const i = text.split('\n').findIndex((l, k) => k >= from && re.test(l)); assert.ok(i >= 0, 'no line ' + re); return i + 1; };
const hunk = (l, n = 1) => ({ oldStart: l, oldCount: n, newStart: l, newCount: n });
const S = (p) => `${site}/${p}`;
const T = (...ids) => 'tools:' + TOOLS.map((t) => t.id).filter((id) => ids.includes(id)).join(',');
// TIFF to PDF stands for "a new tool" below (the base without its entry and lines): its FILE_TYPES line (.tif, .tiff as
// image/tiff) then reaches the old tools whose script or entry takes image/tiff (Rename Photos by Date Taken, 2026-12-04),
// found here as scope.mjs finds them (its script, its entry, the shared scripts it uses: src/mail-view.js, 2026-12-23), so the cases follow the tools of this checkout
const entryOf = (id) => toolBlocksOf(TM).filter((b) => b.id === id).map((b) => TM.split('\n').slice(b.start - 1, b.end).join('\n')).join('');
const TIFF_TAKERS = TOOLS.filter((t) => t.id !== 'tiff-to-pdf' && /(^|[^A-Za-z0-9.+\/_-])image\/tiff($|[^A-Za-z0-9.+\/_-])/.test([`src/tools/${t.id}.js`, ...(t.uses || []).filter((f) => /^src\/.*\.(m?js|cjs)$/.test(f))].map((f) => read(f) || '').join('\n') + entryOf(t.id))).map((t) => t.id);
const TIFF_NEW = T('tiff-to-pdf', ...TIFF_TAKERS) + ';sections:errors-and-lists';
const zipFn = functionsOf(E2E).find((f) => f.name === 'zipNameChecks');
const toolFn = functionsOf(E2E).find((f) => f.name === 'tool');
const siteFn = functionsOf(E2E).find((f) => f.name === 'siteChecks');
const r2Fn = functionsOf(E2E).find((f) => f.name === 'optionsOfflineChecks'), srcFn = functionsOf(E2E).find((f) => f.name === 'sourceChecks');
const pngLine = sectionsOf(E2E).find((s) => s.name === 'png').line;
const pdfPagesUsers = TOOLS.filter((t) => (t.uses || []).includes('src/pdf-pages.js')).map((t) => t.id);

const cases = [
  // [what, changes, expected scope]
  ['src/common.js', [S('src/common.js')], 'full'],
  ['build.mjs', [S('build.mjs')], 'full'],
  ['src/nav.js', [S('src/nav.js')], 'full'],
  ['tests/serve.cjs (test harness)', [S('tests/serve.cjs')], 'full'],
  ['package.json and lock', [S('package.json'), S('package-lock.json')], 'full'],
  ['vendor/', [S('vendor/pdfjs/pdf.min.mjs')], 'full'],
  ['wrangler.jsonc (unknown site file)', [S('wrangler.jsonc')], 'full'],
  ['a file the rules do not know', [S('something-new.txt')], 'full'],
  ['deploy.sh', ['bets/webtools/deploy.sh'], 'full'],
  // rewritten by every deploy; no file of the site names it (build and e2e get its path from the deploy script), and what it
  // changes, the page dates, is checked in every scope (section site, '@pages') and by the page check of every deploy
  ['the record of the last deploy\'s pages', ['bets/webtools/improve/data/deploy-pages/last.json'], 'pages'],
  ['one tool script', [S('src/tools/compress-pdf.js')], 'tools:compress-pdf'],
  ['two tool scripts (tools.mjs order)', [S('src/tools/fix-zip-file-names.js'), S('src/tools/compress-pdf.js')], 'tools:compress-pdf,fix-zip-file-names'],
  ['a tool script not in tools.mjs', [S('src/tools/not-a-tool.js')], 'full'],
  ['tool page text', [S('content/en/merge-pdf.md')], 'tools:merge-pdf'],
  ['a guide', [S('content/en/guides/jpg-png-webp.md')], 'pages'],
  ['about page', [S('content/en/_about.md')], 'pages'],
  ['a tool research folder', [S('research/repair-wav/results.csv')], 'tools:repair-wav'],
  ['a guide research folder not used by the tests', [S('research/jpg-png-webp/x.csv')], 'pages'],
  ['a guide research folder read by an @pages section (research-guides)', [S('research/organize-pdf-pages/x.csv')], 'pages'],
  ['outside the site only', ['notes/log.md', 'notes/team.md', 'bets/webtools/IMPROVE.md'], 'pages'],
  ['improve notes', ['bets/webtools/improve/2026-11-30-round1-pick.md'], 'pages'],
  // the dev folder named on Fix ZIP File Names's own TOOL_TESTS line (dev:), its section and tests/zip-names.mjs: that
  // tool (2026-12-07; before, a line outside the sections made it full). A read at the top of e2e.cjs outside TOOL_TESTS
  // stays full: the cases of 2026-12-07 below
  ['improve/data folder named on a tool\'s TOOL_TESTS line', ['bets/webtools/improve/data/2026-11-30-zip-names/dev/z01.zip'], 'tools:fix-zip-file-names'],
  ['improve/data folder nobody reads', ['bets/webtools/improve/data/2026-11-30-e2e-scope/TIMING.md'], 'pages'],
  ['a sample folder no test reads', ['bets/webtools/fixtures/samples-nobody-reads/a.heic'], 'pages'],
  // read by the crop section and by tests/crop.mjs, which only the crop section runs (2026-12-01: a helper's reads are
  // followed to where the helper runs, no longer full)
  ['test data read by a tool section and its Node test', ['bets/webtools/improve/data/round16-lossless-crop/dev/a.jpg'], 'tools:crop-image'],
  ['engine used by one tool', [S('src/wav-repair.js')], 'tools:repair-wav'],
  // the tools that import src/zip-names.js (Fix ZIP File Names, and Fix CSV for Excel for its ZIP writer since 2026-11-30)
  ['engine: the tools that import it (a name only in a comment does not count)', [S('src/zip-names.js')], 'tools:' + TOOLS.filter((t) => (t.uses || []).includes('src/zip-names.js') || /zip-names\.js/.test(read(`src/tools/${t.id}.js`) || '')).map((t) => t.id).join(',')],
  ['engine used by several tools (uses)', [S('src/pdf-pages.js')], 'tools:' + pdfPagesUsers.join(',')],
  ['engine reached only by name (worker)', [S('src/crop-worker.js')], 'tools:crop-image'],
  ['wasm reached through a shared script', [S('src/png/png-fewer.wasm')], 'tools:compress-image'],
  ['Rust file not dated in uses', [S('src/png/rust/deflate.rs')], 'full'],
  ['icon', [S('src/icons/og.png')], 'full'],
  ['e2e.cjs: inside one tool section', [[S('tests/e2e.cjs'), [hunk(zipFn.start + 3, 2)]]], 'tools:fix-zip-file-names'],
  ['e2e.cjs: a section\'s SECTIONS line', [[S('tests/e2e.cjs'), [hunk(pngLine)]]], 'tools:compress-image'],
  ['e2e.cjs: inside an @pages section', [[S('tests/e2e.cjs'), [hunk(siteFn.start + 2)]]], 'pages'],
  ['e2e.cjs: inside an @all section (options-offline)', [[S('tests/e2e.cjs'), [hunk(r2Fn.start + 2)]]], 'full'],
  ['e2e.cjs: inside the static source checks (@pages)', [[S('tests/e2e.cjs'), [hunk(srcFn.start + 2)]]], 'pages'],
  ['e2e.cjs: inside the shared tool() helper', [[S('tests/e2e.cjs'), [hunk(toolFn.start + 2)]]], 'full'],
  ['e2e.cjs: a section function header', [[S('tests/e2e.cjs'), [hunk(zipFn.start)]]], 'full'],
  ['e2e.cjs: top of the file', [[S('tests/e2e.cjs'), [hunk(9)]]], 'full'],
  ['test helper used by one section only', [S('tests/png-e2e.cjs')], 'tools:compress-image'],
  ['Node engine test run by one tool section', [S('tests/zip-names.mjs')], 'tools:fix-zip-file-names'],
  ['Node engine test that also makes test files in fixtures()', [S('tests/pdf-pages-leftout.mjs')], 'full'],
  ['Node engine test that also makes test files (page size)', [S('tests/page-size.mjs')], 'full'],
  ['Node engine test of one tool (watermark)', [S('tests/watermark.mjs')], 'tools:watermark-pdf'],
  // tests/location-cases: read by the location section and by tests/location-meta.mjs (location-node)
  ['test data used by another helper', [S('tests/location-cases/a.jpg')], T('remove-location', 'compress-image', 'resize-image')],
  ['nothing changed', [], 'pages'],
  ['every tool script: full', TOOLS.map((t) => S(`src/tools/${t.id}.js`)), 'full'],
  ['a guide and one tool', [S('content/en/guides/jpg-png-webp.md'), S('src/tools/crop-image.js')], 'tools:crop-image'],
  ['one tool and the common script', [S('src/tools/crop-image.js'), S('src/common.js')], 'full'],
];
let n = 0;
for (const [what, list, want] of cases) {
  const changes = list.map((x) => Array.isArray(x) ? { path: x[0], hunks: x[1] } : { path: x });
  const got = scopeOf(changes, ctx());
  assert.equal(got.scope, want, `${what}: got ${got.scope} (${JSON.stringify(got.why)})`);
  n++;
}
// ---------- 2026-12-03: hostile seeds, one file per tool ----------
{ // before, every seed sat in tests/hostile-seeds.mjs, named by the TOOL_TESTS lines outside any section: a seed added for
  // a new tool made the deploy run full. Now tests/hostile-seeds/<id>.mjs -> that tool (and the tools whose seed files
  // import it); common.mjs -> the tools whose seed files import it
  const sc = (list, over) => scopeOf(list.map((p) => ({ path: p })), ctx(over)).scope;
  const seedFiles = files.filter((g) => /^tests\/hostile-seeds\/[a-z0-9-]+\.mjs$/.test(g));
  assert.ok(seedFiles.includes('tests/hostile-seeds/crop-image.mjs') && seedFiles.includes('tests/hostile-seeds/common.mjs'), 'the seed files are in this checkout'); n++;
  assert.equal(sc([S('tests/hostile-seeds/crop-image.mjs')]), 'tools:crop-image', "a tool's own seed file: that tool"); n++;
  assert.equal(sc([S('tests/hostile-seeds/xls-to-xlsx.mjs')]), 'tools:xls-to-xlsx', 'another one'); n++;
  const importers = seedFiles.filter((g) => /from '\.\/common\.mjs'/.test(read(g) || '')).map((g) => path.basename(g, '.mjs'));
  assert.equal(sc([S('tests/hostile-seeds/common.mjs')]), T(...importers), 'common.mjs: the tools whose seed files import it'); n++;
  assert.ok(importers.length >= 10 && importers.length < TOOLS.length, 'common.mjs: several tools, not all'); n++;
  // a new tool brings its seed file and its TOOL_TESTS line: its own file -> the new tool only
  const added = 'tests/hostile-seeds/new-tool.mjs', withNew = { ids: [...TOOLS.map((t) => t.id), 'new-tool'], headFiles: [...files, added], added: [added], headText: (p) => (p === added ? "import { cat } from './common.mjs';\nexport const x = (b) => cat(b);\n" : read(p)) };
  assert.equal(sc([S(added)], withNew), 'tools:new-tool', "a new tool's seed file: the new tool only"); n++;
  // an old tool that had none gets one
  const car = 'tests/hostile-seeds/atproto-car-to-csv.mjs';
  assert.equal(sc([S(car)], { headFiles: [...files, car], headText: (p) => (p === car ? "export const car = (b) => b;\n" : read(p)) }), 'tools:atproto-car-to-csv', 'a seed file added for an old tool: that tool'); n++;
  // a seed file of one tool imported by another's: both
  const imp = { headText: (p) => (p === 'tests/hostile-seeds/sign-pdf.mjs' ? read(p) + "export { ics } from './merge-split-ics.mjs';\n" : read(p)) };
  assert.equal(sc([S('tests/hostile-seeds/merge-split-ics.mjs')], imp), T('merge-split-ics', 'sign-pdf'), 'imported by another seed file: that tool too'); n++;
  // no tool's and imported by none: full
  const stray = 'tests/hostile-seeds/stray.mjs';
  assert.equal(sc([S(stray)], { headFiles: [...files, stray], headText: (p) => (p === stray ? 'export const a = 1;\n' : read(p)) }), 'full', 'a seed file of no tool, imported by none: full'); n++;
  // 2026-12-10: a test outside the folder that imports it adds its own scope (tests/crop.mjs runs in the crop section); was full
  assert.equal(sc([S('tests/hostile-seeds/crop-image.mjs')], { headText: (p) => (p === 'tests/crop.mjs' ? read(p) + "\nimport './hostile-seeds/crop-image.mjs';\n" : read(p)) }), 'tools:crop-image', 'a seed file a test outside the folder imports: that test\'s scope'); n++;
}
// ---------- 2026-12-01: what the build leaves out, tools.mjs by parts, sections by name ----------
{ // research/<tool>/: what build.mjs publishes (RESEARCH_EXT, top level, RESEARCH_MAX) -> the tool; samples -> only by the tests
  const rule = researchRuleOf(read('build.mjs'));
  assert.ok(rule && rule.ext.test('x.csv') && !rule.ext.test('x.png') && rule.max === 200 * 1024, 'build.mjs RESEARCH_EXT / RESEARCH_MAX read'); n++;
  assert.equal(researchRuleOf('const RESEARCH_EXT = /x/;'), null, 'build.mjs in another form: no rule (all counts as published)'); n++;
  const named = (id) => files.some((g) => /^tests\/.*\.(m?js|cjs)$/.test(g) && !/^tests\/scope/.test(g) && (read(g) || '').includes(`research/${id}`));
  const idNamed = TOOLS.map((t) => t.id).find(named), idNot = TOOLS.map((t) => t.id).find((id) => !named(id));
  const sc = (list, over) => scopeOf(list.map((p) => ({ path: p })), ctx(over)).scope;
  assert.equal(sc([S('research/repair-wav/results.csv')]), 'tools:repair-wav', 'published csv'); n++;
  assert.equal(sc([S(`research/${idNamed}/inputs/a.jpg`)]), 'tools:' + idNamed, 'a sample in a subfolder of a folder the tests name'); n++;
  assert.equal(sc([S(`research/${idNamed}/photo.png`)]), 'tools:' + idNamed, 'a picture at the top (not RESEARCH_EXT), folder named by tests'); n++;
  if (idNot) { assert.equal(sc([S(`research/${idNot}/inputs/a.jpg`)]), 'pages', `a sample no test reads (${idNot})`); n++; }
  assert.equal(sc([S(`research/${idNot || idNamed}/big.csv`)], { headSize: () => 300 * 1024 }), idNot ? 'pages' : 'tools:' + idNamed, 'a csv over RESEARCH_MAX is not published'); n++;
  assert.equal(sc([S('research/repair-wav/results.csv')], { headText: (p) => (p === 'build.mjs' ? '' : read(p)) }), 'tools:repair-wav', 'no readable rule: published'); n++;
}
{ // test data outside the site: by its deepest folder, through the helpers that read it
  const sc = (p) => scopeOf([{ path: p }], ctx()).scope;
  assert.equal(sc('bets/webtools/fixtures/public-samples/ics/a.ics'), T('ics-to-csv', 'merge-split-ics'), 'ICS public samples: tests/icalendar.mjs (ics-node) and tests/ics-merge.mjs (section merge-split-ics)'); n++;
  assert.equal(sc('bets/webtools/fixtures/public-samples/vcard/a.vcf'), T('vcf-to-excel'), 'vCard public samples: tests/vcard.mjs (vcf-node)'); n++;
  assert.equal(sc('bets/webtools/fixtures/public-samples/motion-photo/a.jpg'), T('add-photo-date-from-filename', 'rename-photos-by-date-taken'), 'motion photo public samples: tests/name-dates.mjs (photo-date-node) and tests/rename-photos.mjs (rename-photos-node)'); n++;
  assert.equal(sc('bets/webtools/fixtures/public-samples/nobody-reads-these/a.jpg'), 'pages', 'a public sample folder no test reads'); n++;
  // HEIC samples: the heic section, tests/rename-photos.mjs (rename-photos-node), and tests/heic-chrome.cjs, which no test runs (Google Chrome, by hand)
  assert.equal(sc('bets/webtools/fixtures/public-samples/heic/a.heic'), T(...sectionsOf(E2E).find((x) => x.name === 'heic').tools, 'rename-photos-by-date-taken'), 'HEIC public samples'); n++;
  // 2026-12-10: tests/tool-tests.mjs names the whole public-samples folder (a declared set must be there) and
  // tests/hostile-seeds/limits.mjs imports it; a file of that folder is run by the seeds inside tests/hostile.mjs (every
  // scope), so it no longer stands for every tool whose hostile declaration names the folder
  assert.equal(sc('bets/webtools/fixtures/public-samples/epub/a.epub'), T('merge-epub', 'edit-epub-metadata'), 'EPUB public samples: their tests only'); n++;
  assert.equal(sc('bets/webtools/fixtures/public-samples/hwp/a.hwp'), T('hwp-viewer'), 'HWP public samples'); n++;
  assert.equal(sc('bets/webtools/fixtures/public-samples/pdf-forms/a.pdf'), T('pdf-form-data-to-excel'), 'PDF form public samples'); n++;
  assert.equal(sc('bets/webtools/fixtures/public-samples/xml/a.xml'), T('xml-to-excel'), 'XML public samples'); n++;
  { // a data folder a helper of the seeds names: run inside tests/hostile.mjs -> pages; a test outside the folder that
    // imports a seed reaching that helper adds that test's scope; the helper named by build.mjs -> full
    const lim = 'tests/hostile-seeds/limits.mjs', withRead = (extra = {}) => ({ headText: (p) => (p === lim ? read(p) + "\nconst ZQ = '../../improve/data/zq-seed-data';\n" : extra[p] !== undefined ? extra[p] : read(p)) });
    const scx = (over) => scopeOf([{ path: 'bets/webtools/improve/data/zq-seed-data/a.bin' }], ctx(over)).scope;
    // (2026-12-10: tests/zpl-viewer.mjs and tests/mail-view.mjs import the helper itself, to run the page's own sentence
    // code with pageCode, so a folder it reads is in their scope too; before that no test outside the folder did: 'pages';
    // 2026-12-13: tests/export-excel-comments.mjs too, and tests/xlsx-break.mjs; 2026-12-17: tests/bibtex.mjs,
    // tests/pdf-comments.mjs, for the sentences of the notes, and tests/json-to-excel.mjs; 2026-12-19: tests/xlsx-date-system.mjs;
    // 2026-12-20: tests/xlsx-hyperstrip.mjs; 2026-12-21: tests/xlsx-markdown.mjs; 2026-12-22: tests/xlsx-compare.mjs, tests/mkv-page.mjs;
    // 2026-12-23: tests/webarchive.mjs, and tests/counts-said.test.mjs, which the section of XML + XSLT Viewer runs)
    const outsideUsers = ['email-file-viewer', 'xml-xslt-viewer', 'zpl-viewer', 'pdf-comments-to-excel', 'export-excel-comments', 'break-links-in-excel', 'bibtex-to-csv', 'json-to-excel', 'convert-excel-1904-date-system-to-1900', 'remove-hyperlinks-from-excel', 'excel-to-markdown', 'compare-excel-files', 'mkv-default-track', 'webarchive-viewer'];
    assert.equal(scx(withRead()), T(...outsideUsers), 'a folder a seed helper reads: the seeds run in every scope, and the tests outside the folder that import the helper'); n++;
    assert.equal(scx(withRead({ 'tests/crop.mjs': read('tests/crop.mjs') + "\nimport './hostile-seeds/crop-image.mjs';\n" })), T('crop-image', ...outsideUsers), 'and a test outside the folder imports a seed that imports the helper: that test\'s scope'); n++;
    assert.equal(scx(withRead({ 'build.mjs': read('build.mjs') + "\nimport './tests/hostile-seeds/crop-image.mjs';\n" })), 'full', 'a seed reaching the helper named by build.mjs: full'); n++;
    assert.equal(scx({}), 'pages', 'the folder read by no test: nothing'); n++;
  }
  assert.equal(sc('bets/webtools/improve/2026-12-01-anything.md'), 'pages', 'a note'); n++;
  assert.equal(sc('notes/log.md'), 'pages', 'outside bets/'); n++;
}
{ // tools.mjs part by part: base text edited, head = this checkout
  const lines = TM.split('\n'), blocks = toolBlocksOf(TM);
  const zip = blocks.find((b) => b.id === 'fix-zip-file-names'), crop = blocks.find((b) => b.id === 'crop-image');
  const tiff = blocks.find((b) => b.id === 'tiff-to-pdf');
  const edit = (fn) => { const l = [...lines]; fn(l); return l.join('\n'); };
  const sc = (base, head = TM) => scopeOf([{ path: S('tools.mjs') }], ctx({ baseText: (p) => (p === 'tools.mjs' ? base : read(p)), headText: (p) => (p === 'tools.mjs' ? head : read(p)) })).scope;
  const gl = lines.findIndex((l) => /^\s+\{ id: '[a-z]+', near: .*coming: \[/.test(l));
  const ui = lines.findIndex((l) => /^export const UI = /.test(l));
  const cases2 = [
    ['nothing changed', TM, 'pages'],
    ['a line inside one tool entry', edit((l) => { l[zip.start] += ' // x'; }), 'tools:fix-zip-file-names'],
    ['a line removed inside one entry', edit((l) => { l.splice(crop.start + 1, 0, "    extra: 'x',"); }), 'tools:crop-image'],
    ['two entries', edit((l) => { l[zip.start] += ' '; l[crop.start] += ' '; }), T('crop-image', 'fix-zip-file-names')],
    // a new tool (the base without TIFF to PDF's entry): its sections + the lists over every tool (32nd deploy) + the old
    // tools that take a type of its FILE_TYPES line (TIFF_TAKERS)
    ['a new tool', edit((l) => { for (let r = l.length - 1; r >= 0; r--) if (l[r].startsWith("  'tiff-to-pdf': {")) l.splice(r, 1); l.splice(tiff.start - 1, tiff.end - tiff.start + 1); }), TIFF_NEW],
    ['a removed tool', TM, 'full', edit((l) => { l.splice(tiff.start - 1, tiff.end - tiff.start + 1); })],
    ['two tools swapped', edit((l) => { const a = l.slice(zip.start - 1, zip.end), b = l.slice(crop.start - 1, crop.end); l.splice(zip.start - 1, a.length, ...b); l.splice(crop.start - 1, b.length, ...a); }), 'full'],
    // GROUPS coming names only (37th deploy: a name with &): the sections that read them all run in every scope
    ['coming names only', edit((l) => { l[gl] = l[gl].replace(/coming: \[[^\]]*\]/, "coming: ['A & B']"); }), 'pages'],
    ['a group\'s near list', edit((l) => { l[gl] = l[gl].replace(/near: \[[^\]]*\]/, 'near: []'); }), 'full'],
    ['UI strings', edit((l) => { l[ui + 3] = l[ui + 3].replace("run: 'Start'", "run: 'Begin'"); }), 'full'],
    ['UI strings: a word put in', edit((l) => { l[ui + 3] = l[ui + 3].replace("run: 'Start'", "run: 'Start now'"); }), 'full'],
    ['a whole-line comment outside the entries', edit((l) => { l.splice(1, 0, '// a note'); }), 'pages'],
    ['a line of MEASURED', edit((l) => { const k = l.findIndex((x) => /^\s+when: /.test(x)); l[k] = l[k].replace(/'$|',$/, (m) => ' (x)' + m); }), 'full'],
    ['only spaces changed (not read: inside a string they would show)', edit((l) => { const k = l.findIndex((x) => /^\s+when: /.test(x)); l[k] += ' '; }), 'full'],
    // RESULTS (what a tool gives back, outside the entries so no page date moves): one tool's line -> that tool
    ['a tool\'s RESULTS line', edit((l) => { const k = l.findIndex((x) => x.startsWith("  'crop-image': {")); l[k] = l[k].replace("preview: 'image'", "preview: 'none'"); }), 'tools:crop-image'],
    ['a RESULTS line for no tool', edit((l) => { const k = l.findIndex((x) => x.startsWith("  'crop-image': {")); l.splice(k, 0, "  'no-such-tool': { kind: 'pdf', preview: 'none', deliver: 'single' },"); }), 'full'],
    ['the RESULTS comment', edit((l) => { const k = l.findIndex((x) => /^export const RESULTS = \{$/.test(x)); l.splice(k, 0, '// one more note'); }), 'pages'],
  ];
  for (const [what, base, want, head] of cases2) { assert.equal(sc(base, head), want, 'tools.mjs: ' + what); n++; }
  assert.equal(toolsPartsOf(TM).entries.size, TOOLS.length, 'every entry read'); n++;
  assert.equal(toolsPartsOf(TM).results.size, TOOLS.length, 'every RESULTS line read'); n++;
}
{ // the named sections exist; E2E_SCOPE forms; which sections a scope picks
  const secs = sectionsOf(E2E);
  for (const x of [...NEW_TOOL_SECTIONS, ...COMING_SECTIONS]) assert.ok(secs.some((s) => s.name === x), 'no section ' + x); n++;
  for (const x of COMING_SECTIONS) assert.ok(secs.find((s) => s.name === x).tools.includes('@pages'), x + ' runs in every scope'); n++;
  assert.deepEqual(parseScope('tools:a,b;sections:errors-and-lists'), { full: false, tools: ['a', 'b'], sections: ['errors-and-lists'] }); n++;
  assert.deepEqual(parseScope('pages;sections:x'), { full: false, tools: [], sections: ['x'] }); n++;
  assert.equal(parseScope('full;sections:x'), null); assert.equal(parseScope('tools:'), null); n += 2;
  const el = secs.find((s) => s.name === 'errors-and-lists'), opts = secs.find((s) => s.name === 'options-offline');
  assert.ok(picks(el, parseScope('tools:tiff-to-pdf;sections:errors-and-lists')) && !picks(el, parseScope('tools:tiff-to-pdf'))); n++;
  assert.ok(picks(opts, parseScope('tools:tiff-to-pdf')) && !picks(opts, parseScope('pages'))); n++;
  // the calculator's and the notices' Node tests are their own sections (were inside dates-node until 2026-12-01)
  assert.equal(scopeOf([{ path: S('tests/car-residual.mjs') }], ctx()).scope, 'tools:car-depreciation'); n++;
  assert.equal(scopeOf([{ path: S('tests/notices.test.mjs') }], ctx()).scope, 'pages'); n++;
}
{ // an engine shared by two tools through `uses` -> both
  const c = ctx(); c.uses = { ...c.uses, 'merge-pdf': ['src/wav-repair.js'] };
  assert.equal(scopeOf([{ path: S('src/wav-repair.js') }], c).scope, 'tools:merge-pdf,repair-wav', 'shared engine'); n++;
}
{ // hunk reading from git's -U0 output
  const h = hunksOf('diff --git a/x/tools.mjs b/x/tools.mjs\n--- a/x/tools.mjs\n+++ b/x/tools.mjs\n@@ -10 +10,2 @@ x\n@@ -20,3 +21,0 @@\n');
  assert.deepEqual(h['x/tools.mjs'], [{ oldStart: 10, oldCount: 1, newStart: 10, newCount: 2 }, { oldStart: 20, oldCount: 3, newStart: 21, newCount: 0 }]); n++;
}
{ // DEPLOY.txt's last line: only a finished deploy gives a base
  const ok = 'url x\nlast deploy: 2026-11-30T09:37Z, commit 57fca24d3c32d9b60c87af7ded5949c0ad549e69, e2e exit 0 (log x), deployment y\n';
  assert.equal(lastDeployCommit(ok).commit, '57fca24d3c32d9b60c87af7ded5949c0ad549e69');
  assert.equal(lastDeployCommit('last deploy: 2026-11-30T09:37Z, commit 57fca24d3c32d9b60c87af7ded5949c0ad549e69, DEPLOYED to y, then STOPPED at stage f\n').commit, null);
  assert.equal(lastDeployCommit('last deploy: deploy started 2026, outcome unknown (x): commit 57fca24d3c32d9b60c87af7ded5949c0ad549e69; e2e exit 0\n').commit, null);
  assert.equal(lastDeployCommit('url x\n').commit, null); n += 4;
  // 2026-12-19: a deploy that stopped at stage f or g after its commit was live (deploy.sh cleanup's line, e2e exit 0) is
  // a base; a stop at stage e (live site not yet the same), another e2e exit, outcome unknown or a dry run is not
  const C = '15087f532c0867eced0d12e8ebd109d7451645a4', L = 'logs bets/webtools/improve/data/deploys/20261218T130912Z';
  const stopped = (rest) => `url x\nlast deploy: 2026-12-18T14:08Z, commit ${C}, DEPLOYED to https://d3891831.tabgarden.pages.dev, then STOPPED ${rest}\n`;
  const baseCases = [
    ['stage f live-console, as written on 2026-12-18', stopped(`at stage f live-console (exit 1); e2e exit 0; ${L}`), C],
    ['stage f, stopped by a signal', stopped(`by SIGTERM at stage f live-console (exit 143); e2e exit 0; ${L}`), C],
    ['stage g publish-engine', stopped(`at stage g publish-engine (exit 1); e2e exit 0; ${L}`), C],
    ['stage e propagation (live site not seen to be the commit)', stopped(`at stage e propagation (exit 1); e2e exit 0; ${L}`), null],
    ['stage f, e2e exit not 0', stopped(`at stage f live-console (exit 1); e2e exit 1; ${L}`), null],
    ['stage f, e2e exit unknown', stopped(`at stage f live-console (exit 1); e2e exit -; ${L}`), null],
    ['stage d, outcome unknown', `last deploy: deploy started 2026-12-18T14:00:00Z at stage d, outcome unknown (SIGTERM): check the live site and the Pages dashboard; commit ${C}; e2e exit 0; ${L}\n`, null],
    ['a dry run line', stopped(`at stage f live-console (exit 1); e2e exit 0; ${L} (dry run)`), null],
    ['a deployment address of another site', stopped(`at stage f live-console (exit 1); e2e exit 0; ${L}`).replace('tabgarden.pages.dev', 'example.pages.dev'), null],
  ];
  for (const [what, txt, want] of baseCases) { assert.equal(lastDeployCommit(txt).commit, want, 'last deploy line: ' + what); n++; }
  assert.ok(/stopped at stage f after its commit was live/.test(lastDeployCommit(baseCases[0][1]).why), 'the reason names the stop'); n++;
}
{ // research/<guide>/ (2026-12-19, deploy 119: the guide's SOURCES.md and a CSV were full, because the folder's own scripts
  // name it in their "Run:" lines and no test names those scripts)
  const G = 'phone-photos-sideways-exif-orientation';
  assert.ok(files.includes(`content/en/guides/${G}.md`) && !TOOLS.some((t) => t.id === G), `${G} is a guide, not a tool`); n++;
  assert.ok(files.some((f) => f.startsWith(`research/${G}/`) && /\.(py|cjs|mjs)$/.test(f) && (read(f) || '').includes(`research/${G}`)), 'a script of the folder names the folder (the case of deploy 119)'); n++;
  const one = (p, over) => scopeOf([{ path: S(p) }], ctx(over));
  const r1 = one(`research/${G}/SOURCES.md`);
  assert.equal(r1.scope, 'pages', 'a published file of a guide folder: ' + JSON.stringify(r1.why)); assert.equal(r1.why[0][1], 'pages'); n++;
  assert.equal(one(`research/${G}/crosscheck-results.csv`).scope, 'pages', 'a published CSV of a guide folder'); n++;
  assert.equal(one(`research/${G}/crosscheck.py`).scope, 'pages', 'a published script of a guide folder'); n++;
  const r2 = one(`research/${G}/inputs/a.jpg`);
  assert.equal(r2.why[0][1], 'none', 'a file the build leaves out, read by no test: nothing ' + JSON.stringify(r2.why)); n++;
  assert.equal(one(`research/${G}/big.csv`, { headSize: () => 300 * 1024 }).why[0][1], 'none', 'a CSV over RESEARCH_MAX is left out: nothing'); n++;
  // a test that names the folder: its scope (tests/crop.mjs runs in the crop section)
  const withCrop = { headText: (p) => (p === 'tests/crop.mjs' ? read(p) + `\nconst Q = 'research/${G}/inputs';\n` : read(p)) };
  assert.equal(one(`research/${G}/inputs/a.jpg`, withCrop).scope, 'tools:crop-image', 'a left-out file a test reads: that test\'s scope'); n++;
  assert.equal(one(`research/${G}/SOURCES.md`, withCrop).scope, 'tools:crop-image', 'a published file a test also reads: that test\'s scope (pages run in every scope)'); n++;
  // build.mjs naming the folder: full; a script of another folder naming it, run by no test: full (unknown)
  assert.equal(one(`research/${G}/inputs/a.jpg`, { headText: (p) => (p === 'build.mjs' ? read(p) + `\nconst Q = 'research/${G}/inputs';\n` : read(p)) }).scope, 'full', 'named by build.mjs: full'); n++;
  const other = 'research/site-measurements/zq-reads.py';
  assert.equal(one(`research/${G}/inputs/a.jpg`, { headFiles: [...files, other], headText: (p) => (p === other ? `X = 'research/${G}/inputs'\n` : read(p)) }).scope, 'full', 'named by a script of another folder that no test runs: full'); n++;
  // a guide whose page is gone (no content/en/guides/<id>.md): the guide rule no longer applies; since 2026-12-19 the rule
  // for names read only outside the e2e does (its own scripts, which nothing in the e2e runs, are not readers there either):
  // pages. Its counterpart stays full: another folder's script naming it (above), build.mjs, src/, the deploy route (below)
  const noGuide = files.filter((f) => f !== `content/en/guides/${G}.md`);
  assert.equal(one(`research/${G}/SOURCES.md`, { headFiles: noGuide }).scope, 'pages', 'no guide page: own scripts read by nothing in the e2e: pages'); n++;
  assert.equal(one(`research/${G}/SOURCES.md`, { headFiles: [...noGuide, 'research/site-measurements/zq-reads.py'], headText: (p) => (p === 'research/site-measurements/zq-reads.py' ? `X = 'research/${G}/inputs'\n` : read(p)) }).scope, 'full', 'no guide page, named by a script of another folder: full'); n++;
}
{ // the full run goes apart (2026-12-02): a scoped run stays scoped, and says when the full run is missing or old
  const now = Date.parse('2026-12-01T12:00:00Z');
  const e0 = escalate('tools:crop-image', null, now); assert.ok(e0.scope === 'tools:crop-image' && /no full run recorded/.test(e0.why));
  const e1 = escalate('pages', { fullAt: '2026-11-30T11:00:00Z', fullCommit: 'a'.repeat(40), scopedSince: 0 }, now); assert.ok(e1.scope === 'pages' && /25 h ago/.test(e1.why), e1.why);
  const e2 = escalate('pages', { fullAt: '2026-12-01T08:00:00Z', fullCommit: 'a'.repeat(40), scopedSince: 5 }, now); assert.ok(e2.scope === 'pages' && /5 scoped runs/.test(e2.why), e2.why);
  assert.deepEqual(escalate('pages', { fullAt: '2026-12-01T08:00:00Z', fullCommit: 'a'.repeat(40), scopedSince: 4 }, now), { scope: 'pages', why: '' });
  assert.deepEqual(fullRunAge(null, now), { said: 'full-run: never', stale: true });
  assert.deepEqual(fullRunAge({ fullAt: '2026-11-29T10:00:00Z' }, now), { said: 'full-run: 50h old', stale: true });
  assert.deepEqual(fullRunAge({ fullAt: '2026-12-01T10:00:00Z' }, now), { said: 'full-run: 2h old', stale: false });
  const v = { node: 'v24.0.0', playwrightCore: '1.46.1', chromium: '1129' };
  assert.equal(versionsChanged({ versions: v }, v), ''); assert.ok(/chromium 1129 -> 1130/.test(versionsChanged({ versions: v }, { ...v, chromium: '1130' })));
  assert.ok(/not recorded/.test(versionsChanged({}, v)));
  assert.ok(passedFullLog('x\nE2E OK\nE2E SCOPE full · ran 66: a · skipped 0: - · total 9 min\n') && !passedFullLog('E2E FAIL: x\nE2E SCOPE full · ran 3\n') && !passedFullLog('E2E OK\nE2E SCOPE tools:a · ran 3\n'));
  n += 7;
  let s = nextState(null, 'full', 'b'.repeat(40), new Date(now)); assert.equal(s.scopedSince, 0);
  s = nextState(s, 'pages', 'c'.repeat(40)); s = nextState(s, 'tools:crop-image', 'd'.repeat(40)); assert.equal(s.scopedSince, 2); assert.equal(s.fullCommit, 'b'.repeat(40));
  n += 6;
}
{ // from git: a real pair of commits on master (the wide layout changed style.css: full) and this script's own diff rules
  // on a commit that only touched notes outside the site
  const has = (c) => { try { execFileSync('git', ['cat-file', '-e', c + '^{commit}'], { cwd: SITE }); return true; } catch { return false; } };
  if (has('0b4b5d8') && has('6e37255')) {
    const a = await fromGit('6e37255', '0b4b5d8'); assert.equal(scopeOf(a.changes, a.ctx).scope, 'pages', 'notes outside the site only'); n++;
  }
  // past deploys (bets/webtools/improve/2026-12-01-scope-replay.md): the section that failed is picked by the new rules,
  // and the fixtures-only 31st deploy is no longer full
  const failed = [['3e833e6', '51d1764', 'options-offline'], ['64719ca', '03bd41f', 'errors-and-lists'], ['f39c19c', 'd40fe94', 'research-guides']];
  for (const [b, h, sec] of failed) {
    if (!has(b) || !has(h)) continue;
    const r = await fromGit(b, h), got = scopeOf(r.changes, r.ctx).scope;
    const s = sectionsOf(r.ctx.headText('tests/e2e.cjs')).find((x) => x.name === sec);
    assert.ok(s && picks(s, parseScope(got)), `deploy ${h}: scope ${got} does not run ${sec}, the section that failed`); n++;
  }
  if (has('f2deb82') && has('64719ca')) { const r = await fromGit('f2deb82', '64719ca'); assert.notEqual(scopeOf(r.changes, r.ctx).scope, 'full', '31st deploy (fixtures, notes, guide text)'); n++; }
  // Sign PDF's first class names (sp-…) on Split PDF's .sp-page (Split PDF CLS 0.0266 at 768 px, fixed in 77002db): the
  // style.css change of that merge runs Split PDF
  if (has('8371073b') && has('adc10b31')) {
    const r = await fromGit('8371073b', 'adc10b31'), got = scopeOf([{ path: S('src/style.css') }], r.ctx).scope;
    assert.ok(got === 'full' || parseScope(got).tools.includes('split-pdf'), 'sp- rules of Sign PDF: ' + got); n++;
  }
  if (has('c85eb77')) {
    const b = await fromGit('c85eb77~1', 'c85eb77'); assert.equal(scopeOf(b.changes, b.ctx).scope, 'full', 'wide layout (style.css)'); n++;
  }
}
{ // 2026-12-02: a new tool's additions to shared files run the new tool only (read from the changed text)
  const lines = TM.split('\n'), tiff = toolBlocksOf(TM).find((b) => b.id === 'tiff-to-pdf');
  // base = this tools.mjs without TIFF to PDF (its entry and RESULTS line): TIFF to PDF is "the new tool"
  const baseTM = (() => { const l = [...lines]; for (let r = l.length - 1; r >= 0; r--) if (l[r].startsWith("  'tiff-to-pdf': {")) l.splice(r, 1); l.splice(tiff.start - 1, tiff.end - tiff.start + 1); return l.join('\n'); })();
  const CSS = read('src/style.css'), BUILD = read('build.mjs'), COMMON = read('src/common.js');
  const nctx = (over = {}, added = []) => { const h = over.head || {}, b = over.base || {}; return ctx({ headText: (p) => (p in h ? h[p] : read(p)), baseText: (p) => (p === 'tools.mjs' ? baseTM : p in b ? b[p] : read(p)), added }); };
  const sc = (paths, over, added) => scopeOf(paths.map((p) => (Array.isArray(p) ? { path: p[0], hunks: p[1] } : { path: p })), nctx(over, added));
  const NEW = TIFF_NEW;
  // the word diff
  assert.deepEqual(insertedRuns("const T = ['a', 'b'];", "const T = ['a', 'b', 'new-x'];").map((r) => r.map((x) => x.text).join('')), [", 'new-x'"]); n++;
  assert.equal(insertedRuns('if (a || b) x();', 'if (a) x();'), null, 'something taken out'); n++;
  assert.ok(runsNameNew([", 'new-x': ['a.pdf']"], { ids: ['new-x'], files: [] }) && !runsNameNew(['|| b'], { ids: ['new-x'], files: [] })); n++;
  assert.ok(!runsNameNew(["if (id === 'new-x') a();\nb();"], { ids: ['new-x'], files: [] }), 'every line of a run must name the new tool'); n++;
  { const nw = { ids: ['new-x'], files: [] };
    assert.ok(runsNameNew(insertedRuns('a();\n', 'a(); // for new-x and more words\n'), nw), 'a comment after the code'); n++;
    assert.ok(!runsNameNew(insertedRuns("const u = 'a';\n", "const u = 'a // b' + c;\n"), nw), '// inside a string is not a comment'); n++;
    assert.ok(runsNameNew(insertedRuns('a();\n', 'a();\n/* about\n * new tools */\n'), nw), 'a /* */ block'); n++;
    assert.equal(insertedRuns("x = '/assets/*';\ny();\n", "x = '/assets/*';\ny(); z();\n").length, 1, 'a /* in a string hides nothing'); n++; }
  // style.css: new rules with a prefix no existing script writes -> the new tool; a name an existing tool writes -> that
  // tool too (Sign PDF's sp- against Split PDF's .sp-page); a rule without a class or id, or a changed rule -> full
  const css = (add) => ({ head: { 'src/style.css': CSS + add } });
  assert.equal(sc([S('tools.mjs'), S('src/style.css')], css('\n.zq-sheet { margin: 0; }\n@media (min-width: 720px) { .zq-bar .btn { top: 0; } }\n')).scope, NEW, 'new prefix'); n++;
  const spOwners = TOOLS.filter((t) => /(^|[^A-Za-z0-9_-])sp-/.test(read(`src/tools/${t.id}.js`) || '')).map((t) => t.id);
  assert.ok(spOwners.includes('split-pdf'), 'split-pdf writes sp- names');
  assert.equal(sc([S('tools.mjs'), S('src/style.css')], css('\n.sp-page { outline: 0; }\n.sp-page.zz { outline: 0; }\n')).scope, T('tiff-to-pdf', ...spOwners, ...TIFF_TAKERS), 'a name Split PDF writes (errors-and-lists comes with split-pdf)'); n++;
  assert.equal(sc([S('tools.mjs'), S('src/style.css')], css('\n.zq-x, table td { margin: 0; }\n')).scope, 'full', 'a selector without a class or id'); n++;
  assert.equal(sc([S('tools.mjs'), S('src/style.css')], css('\n.zq-x:not(.zq-y) { margin: 0; }\n.x:not(.zq-y) { margin: 0; }\n')).scope, 'full', 'a name inside :not() does not narrow it'); n++;
  assert.equal(sc([S('src/style.css')], { head: { 'src/style.css': CSS.replace(/(\.brand \{[^}]*)\}/, '$1 color: red; }') } }).scope, 'full', 'an existing rule changed'); n++;
  assert.equal(sc([S('src/style.css')], { head: { 'src/style.css': CSS + '\n@keyframes zq { from { opacity: 0; } }\n' } }).scope, 'full', 'a new @keyframes'); n++;
  assert.equal(scopeOf([{ path: S('src/style.css') }], ctx()).scope, 'pages', 'style.css the same on both sides, no new tool'); n++;
  assert.deepEqual(selectorNames('html:has(.zq-a:not([hidden])) .b:not(.c):is(.d, .e)'), ['zq-a', 'b']); n++;
  assert.deepEqual(newCssSelectors('.a{x:1}\n.b{y:1}', '.b{y:1}\n.a{x:1}'), null, 'rules moved (the cascade order) -> not only new rules'); n++;
  // build.mjs, src/common.js: inserted text that names the new tool or an added file -> the new tool; anything else full
  const bl = BUILD.split('\n'), cl = COMMON.split('\n');
  const ins = (l, k, x) => { const c = [...l]; c.splice(k, 0, x); return c.join('\n'); };
  const ai = bl.findIndex((l) => l.startsWith('const ASSET_FILES = ['));
  assert.equal(sc([S('tools.mjs'), S('build.mjs')], { head: { 'build.mjs': ins(bl, ai + 1, "  ['src/zq-new.js', '/assets/zq-new.js'], // the new tool's script (tiff-to-pdf)") } }, ['src/zq-new.js']).scope, NEW, 'build.mjs: one more item of a list, naming an added file'); n++;
  assert.equal(sc([S('tools.mjs'), S('build.mjs')], { head: { 'build.mjs': ins(bl, 5, "const TIFF_EXTRA = ['src/zq-new.js']; // tiff-to-pdf") } }, ['src/zq-new.js']).scope, 'full', 'build.mjs: a new statement (not an item of a list)'); n++;
  assert.equal(sc([S('tools.mjs'), S('build.mjs')], { head: { 'build.mjs': ins(bl, 5, 'const X = 1;') } }).scope, 'full', 'build.mjs: a line naming nothing new'); n++;
  assert.equal(sc([S('tools.mjs'), S('src/common.js')], { head: { 'src/common.js': ins(cl, 3, "// the tiff-to-pdf note") } }).scope, NEW, 'common.js: a comment naming the new tool'); n++;
  assert.equal(scopeOf([{ path: S('src/common.js') }], ctx()).scope, 'full', 'common.js without a new tool: full'); n++;
  // e2e.cjs: the new id put into TOOL_IDS (a line outside the sections) -> the new tool
  const el = E2E.split('\n'), ti = el.findIndex((l) => l.startsWith('const TOOL_IDS = '));
  const e2eBase = [...el]; e2eBase[ti] = e2eBase[ti].replace(", 'tiff-to-pdf'", '');
  assert.notEqual(e2eBase[ti], el[ti]);
  const ec = (base) => scopeOf([{ path: S('tools.mjs') }, { path: S('tests/e2e.cjs'), hunks: [hunk(ti + 1)] }], nctx({ base: { 'tests/e2e.cjs': base.join('\n') } })).scope;
  assert.equal(ec(e2eBase), NEW, 'TOOL_IDS gains the new tool'); n++;
  const e2eOther = [...el]; e2eOther[ti] = e2eOther[ti].replace(", 'crop-image'", '');
  assert.equal(ec(e2eOther), 'full', 'TOOL_IDS gains an old tool (no new id in what was inserted)'); n++;
  // tools.mjs outside the entries: an inserted text naming the new tool -> the new tool
  const ui = lines.findIndex((l) => /^export const UI = /.test(l));
  const tmHead = (() => { const l = [...lines]; l.splice(ui + 2, 0, "    zqTiffNote: 'for tiff-to-pdf',"); return l.join('\n'); })();
  assert.equal(sc([S('tools.mjs')], { head: { 'tools.mjs': tmHead } }).scope, NEW, 'a UI line naming the new tool'); n++;
  const tmHead2 = (() => { const l = [...lines]; l.splice(ui + 2, 0, "    zqNote: 'x',"); return l.join('\n'); })();
  assert.equal(sc([S('tools.mjs')], { head: { 'tools.mjs': tmHead2 } }).scope, 'full', 'a UI line naming nothing new'); n++;
  // review 2026-12-02: insertions that name the new tool but change what old tools do -> full (7 cases)
  const uiL = lines.findIndex((l) => /^export const UI = /.test(l)) + 3;
  const run = cl.findIndex((l) => /^\s+setStatus\(/.test(l)) >= 0 ? cl.findIndex((l) => /^\s+setStatus\(/.test(l)) : cl.findIndex((l) => /function run\b|async function run\(/.test(l)) + 1;
  const pj = read('package.json'), pl = read('package-lock.json');
  const pjHead = (() => { const o = JSON.parse(pj); o.dependencies = { ...(o.dependencies || {}), 'zq-lib': '1.0.0' }; return JSON.stringify(o, null, 2) + '\n'; })();
  const seven = [
    ['tools.mjs: the new id put into a shared label', { head: { 'tools.mjs': (() => { const l = [...lines]; l[uiL] = l[uiL].replace("run: 'Start'", "run: 'Start tiff-to-pdf'"); return l.join('\n'); })() } }, [S('tools.mjs')]],
    ['common.js: setStatus(\'\') with the id in an end-of-line comment', { head: { 'src/common.js': ins(cl, run, "  setStatus(''); // tiff-to-pdf") } }, [S('tools.mjs'), S('src/common.js')]],
    ['common.js: a condition that only looks like the id', { head: { 'src/common.js': ins(cl, run, "  if (!'tiff-to-pdf' && !ready) return;") } }, [S('tools.mjs'), S('src/common.js')]],
    ['common.js: a return for every page but the id', { head: { 'src/common.js': ins(cl, run, "  if (document.title !== 'tiff-to-pdf') return;") } }, [S('tools.mjs'), S('src/common.js')]],
    ['build.mjs: an item whose only id is in a comment', { head: { 'build.mjs': ins(bl, ai + 1, "  ['src/common.js', '/assets/common2.js'], // tiff-to-pdf") } }, [S('tools.mjs'), S('build.mjs')]],
    ['package.json: a postinstall script beside a new package', { head: { 'package.json': (() => { const o = JSON.parse(pjHead); o.scripts = { ...(o.scripts || {}), postinstall: 'node x.js' }; return JSON.stringify(o, null, 2) + '\n'; })() }, base: {} }, [S('tools.mjs'), S('package.json')]],
    ['package-lock.json: text after an existing version', { head: { 'package.json': pjHead, 'package-lock.json': (() => { const o = JSON.parse(pl); const k = Object.keys(o.packages).find((x) => x.startsWith('node_modules/')); o.packages[k].version += '-zq'; o.packages['node_modules/zq-lib'] = { version: '1.0.0' }; return JSON.stringify(o, null, 2) + '\n'; })() } }, [S('tools.mjs'), S('package-lock.json')]],
  ];
  for (const [what, over, paths] of seven) { assert.equal(sc(paths, over).scope, 'full', what); n++; }
  // review 2 (2026-12-02): a guard line with a second statement; a key written again; harness constants and + in items
  { const di = cl.findIndex((l) => /^\s*\w+\(/.test(l) && /;\s*$/.test(l));
    assert.equal(sc([S('tools.mjs'), S('src/common.js')], { head: { 'src/common.js': ins(cl, di, "  if (id === 'tiff-to-pdf') extra(); document.body.remove();") } }).scope, 'full', 'guard + a shared statement on one line'); n++;
    assert.equal(sc([S('tools.mjs'), S('src/common.js')], { head: { 'src/common.js': ins(cl, di, "  if (id === 'tiff-to-pdf') extra();") } }).scope, NEW, 'a guard line alone'); n++;
    const ui0 = lines.findIndex((l) => /^export const UI = /.test(l)) + 2;
    assert.equal(sc([S('tools.mjs')], { head: { 'tools.mjs': (() => { const l = [...lines]; l.splice(ui0, 0, "    choose: 'Pick tiff-to-pdf files',"); return l.join('\n'); })() } }).scope, 'full', 'a UI key written again'); n++;
    const ec2 = (line) => { const l = [...el]; l.splice(ti + 1, 0, line); return scopeOf([{ path: S('tools.mjs') }, { path: S('tests/e2e.cjs'), hunks: [{ oldStart: ti + 1, oldCount: 0, newStart: ti + 2, newCount: 1 }] }], nctx({ head: { 'tests/e2e.cjs': l.join('\n') } })).scope; };
    assert.equal(ec2("const ZQ_DEV = 'tiff-to-pdf/' + 'dev/';"), NEW, 'e2e.cjs: a new constant with a literal value'); n++;
    assert.equal(ec2("const ZQ_DEV = require('./tiff-e2e.cjs').samples(); // tiff-to-pdf"), 'full', 'e2e.cjs: a new constant from a call'); n++;
    assert.ok(!runsNameNew(["  'tiff-to-pdf': [ZQ_DEV + 'a.tif'],"], { ids: ['tiff-to-pdf'], files: [] }, { code: true }) && runsNameNew(["  'tiff-to-pdf': ['dev/' + 'a.tif'],"], { ids: ['tiff-to-pdf'], files: [] }, { code: true }), '+ only between strings'); n++;
    assert.ok(!passedFullLog('E2E FAIL: x\nE2E OK\nE2E SCOPE full · ran 66: a · skipped 0: - · total 9 min\n'), 'a log with an E2E FAIL line'); n++; }
  // 2026-12-02: a new tool's file types are a line of tools.mjs FILE_TYPES (every tool page names files by all lines); its
  // per-tool test data a line of e2e.cjs TOOL_TESTS. Both are data the new tool adds; the ways such a line could change
  // old tools are full (an extension named again, a second entry on the line, an old tool's line, an id only in a comment)
  { const { FILE_TYPES } = await import(path.join(SITE, 'tools.mjs'));
    assert.equal(toolsPartsOf(TM).types.size, Object.keys(FILE_TYPES).length, 'every FILE_TYPES line read'); n++;
    const fl = lines.findIndex((l) => l === 'export const FILE_TYPES = {');
    // head: this tools.mjs with TIFF to PDF's FILE_TYPES line put as given; base: without TIFF to PDF (baseTM)
    const withTypes = (line) => { const l = TM.split('\n'); const k = l.findIndex((x) => x.startsWith("  'tiff-to-pdf': { tif:")); assert.ok(k > fl); l[k] = line; return l.join('\n'); };
    const tsc = (head, base = baseTM) => scopeOf([{ path: S('tools.mjs') }], ctx({ headText: (p) => (p === 'tools.mjs' ? head : read(p)), baseText: (p) => (p === 'tools.mjs' ? base : read(p)) })).scope;
    assert.ok(fl > 0); n++;
    assert.equal(tsc(withTypes("  'tiff-to-pdf': { tif: 'image/tiff', tiff: 'image/tiff' },")), NEW, 'FILE_TYPES: the new tool\'s line'); n++;
    // a type an old tool accepts (Fix CSV for Excel and Split CSV for Excel take application/vnd.ms-excel): those run too
    const xlsTools = TOOLS.filter((t) => t.id !== 'tiff-to-pdf' && /(^|[^A-Za-z0-9.+\/_-])application\/vnd\.ms-excel($|[^A-Za-z0-9.+\/_-])/.test((read(`src/tools/${t.id}.js`) || '') + toolBlocksOf(TM).filter((b) => b.id === t.id).map((b) => lines.slice(b.start - 1, b.end).join('\n')).join(''))).map((t) => t.id);
    assert.ok(xlsTools.includes('fix-csv-for-excel') && xlsTools.includes('split-csv-for-excel'), 'tools that accept application/vnd.ms-excel: ' + xlsTools); n++;
    assert.equal(tsc(withTypes("  'tiff-to-pdf': { tif: 'image/tiff', zq: 'application/vnd.ms-excel' },")), T('tiff-to-pdf', ...xlsTools, ...TIFF_TAKERS) + ';sections:errors-and-lists', 'FILE_TYPES: a type old tools accept'); n++;
    assert.equal(tsc(withTypes("  'tiff-to-pdf': { tif: 'image/tiff', zq: 'text/plain' },")), 'full', 'FILE_TYPES: a type src/common.js writes'); n++;
    assert.equal(tsc(withTypes("  'tiff-to-pdf': { tif: 'image/tiff', pdf: 'application/x-zq' },")), 'full', 'FILE_TYPES: an extension src/common.js names'); n++;
    // a type not written as one plain string is not read as the type the pages get (review 2026-12-02): full
    for (const [what, line] of [
      ['put together', "  'tiff-to-pdf': { tif: 'image/tiff', zq: 'application/' + 'zip' },"],
      ['a template string', "  'tiff-to-pdf': { tif: 'image/tiff', zq: `application/zip` },"],
      ['a plain pair, then a value put together', "  'tiff-to-pdf': { tif: 'image/tiff', zq: 'image/x-zq' + '' },"],
      ['a backslash escape', "  'tiff-to-pdf': { tif: 'image/tiff', zq: 'application\\/zip' },"],
      ['a type the ZIP tools take (application/zip, in src/common.js)', "  'tiff-to-pdf': { tif: 'image/tiff', zq: 'application/zip' },"],
      ['a quoted key src/common.js names', "  'tiff-to-pdf': { tif: 'image/tiff', 'pdf': 'application/x-zq' },"],
    ]) { assert.equal(tsc(withTypes(line)), 'full', 'FILE_TYPES: ' + what); n++; }
    assert.equal(tsc(withTypes("  'tiff-to-pdf': { tif: 'image/tiff', 'zq3': 'image/x-zq' },")), NEW, 'FILE_TYPES: a quoted new key'); n++;
    assert.equal(tsc(withTypes("  'tiff-to-pdf': { tif: 'image/tiff', mp3: 'audio/x-zq' },")), 'full', 'FILE_TYPES: an extension another line names'); n++;
    assert.equal(tsc(withTypes("  'tiff-to-pdf': { tif: 'image/tiff' }, 'hwp-viewer': { hwp: 'application/x-zq' },")), 'full', 'FILE_TYPES: a second entry on the new line'); n++;
    assert.equal(tsc(withTypes("  'hwp-viewer': { zq: 'application/x-zq' }, // tiff-to-pdf")), 'full', 'FILE_TYPES: the new id only in a comment'); n++;
    { const l = TM.split('\n'), k = l.findIndex((x) => x.startsWith("  'fix-mp3-tag-encoding': { mp3:")); const h = [...l]; h[k] = h[k].replace(" },", ", zq: 'audio/x-zq' },");
      assert.equal(tsc(h.join('\n'), TM), 'full', 'FILE_TYPES: an old tool\'s line changed'); n++;
      const g = [...l]; g.splice(k, 1); assert.equal(tsc(g.join('\n'), TM), 'full', 'FILE_TYPES: an old tool\'s line taken out'); n++;
      assert.equal(tsc(TM, g.join('\n')), 'full', 'FILE_TYPES: a line for an old tool'); n++; }
    // e2e.cjs TOOL_TESTS: the new tool's line -> the new tool; a second entry, a statement after it, an id in a comment -> full
    const tl = el.findIndex((l) => l.startsWith("  'tiff-to-pdf': { "));
    assert.ok(tl > 0 && el.slice(0, tl).some((l) => l === 'const TOOL_TESTS = {'), 'the TOOL_TESTS line of TIFF to PDF'); n++;
    // base: without that line, and without TIFF to PDF in MADE_DEV (a new tool's id is nowhere in the base)
    const tbase = el.map((l) => (l.startsWith('const MADE_DEV = ') ? l.replace(", 'tiff-to-pdf': TIFF_DIR", '') : l)); tbase.splice(tl, 1);
    assert.ok(!tbase.some((l) => l.includes("'tiff-to-pdf':"))); n++;
    const tt = (line) => { const h = [...el]; h[tl] = line; return scopeOf([{ path: S('tools.mjs') }, { path: S('tests/e2e.cjs'), hunks: [{ oldStart: tl, oldCount: 0, newStart: tl + 1, newCount: 1 }] }], nctx({ head: { 'tests/e2e.cjs': h.join('\n') }, base: { 'tests/e2e.cjs': tbase.join('\n') } })).scope; };
    assert.equal(tt(el[tl]), NEW, 'TOOL_TESTS: the new tool\'s line'); n++;
    assert.equal(tt("  'tiff-to-pdf': { mobile: ['a.jpg'], offline: ['a.jpg'], early: ['a.jpg'] }, 'crop-image': { mobile: ['b.png'] },"), 'full', 'TOOL_TESTS: an old tool\'s entry written again on the line'); n++;
    assert.equal(tt("  'tiff-to-pdf': { mobile: ['a.jpg'], offline: ['a.jpg'], early: ['a.jpg'] }, x: TOOL_TESTS['crop-image'].mobile.pop(),"), 'full', 'TOOL_TESTS: code after the entry'); n++;
    assert.equal(tt("  'crop-image': { mobile: ['b.png'] }, // tiff-to-pdf"), 'full', 'TOOL_TESTS: the new id only in a comment'); n++;
    assert.equal(tt("  'tiff-to-pdf': { mobile: ['a.jpg'], setup: [['fill', '#x', '1']], flags: ['one-result'], online: '.x', offline: ['a.jpg'], early: ['a.jpg'] },"), NEW, 'TOOL_TESTS: steps and flags are data'); n++;
    assert.ok(!runsNameNew(["  'tiff-to-pdf': { a: 1 }, 'crop-image': { a: 2 },"], { ids: ['tiff-to-pdf'], files: [] }, { code: true, base: "  'crop-image': { a: 1 }," }), 'a second key on the line'); n++;
    // the fields of the shared checks (notes, hostile, indep: tests/stats-notes.mjs, tests/hostile.mjs) are data of the
    // new tool's line; a value from a call, a name or put together with + is not (2026-12-02)
    const fields = "notes: { from: ['src/tiff-pdf.js#notes.push()'], said: ['src/tools/tiff-to-pdf.js#*'], quiet: [] }, hostile: { read: 'src/tiff-read.js#openTiff', arg: 'blob', rest: [{ n: 1 }], open: 'hex:49492a00' }, indep: 'library:Pillow@unrecorded'";
    assert.ok(el[tl].includes(', notes: ') && el[tl].includes(', hostile: ') && el[tl].includes(', indep: '), 'the TOOL_TESTS line of TIFF to PDF has the three fields'); n++;
    assert.equal(tt(`  'tiff-to-pdf': { mobile: ['a.jpg'], offline: ['a.jpg'], early: ['a.jpg'], ${fields} },`), NEW, 'TOOL_TESTS: notes, hostile and indep are data'); n++;
    assert.equal(tt("  'tiff-to-pdf': { mobile: ['a.jpg'], offline: ['a.jpg'], early: ['a.jpg'], notes: 'none: no counts kept here' },"), NEW, 'TOOL_TESTS: a none reason'); n++;
    for (const [what, f] of [
      ['a call', "hostile: hostileOf('tiff-to-pdf')"],
      ['a call inside the object', "hostile: { read: 'src/tiff-read.js#openTiff', open: String.fromCharCode(73) }"],
      ['put together', "indep: 'library:' + 'Pillow@1'"],
      ['put together inside a list', "notes: { from: ['src/tiff-pdf.js#' + 'notes'], said: ['src/tools/tiff-to-pdf.js#*'] }"],
      ['a name', "indep: INDEP"],
      ['a spread', "notes: { ...TOOL_TESTS['crop-image'].notes }"],
    ]) { assert.equal(tt(`  'tiff-to-pdf': { mobile: ['a.jpg'], offline: ['a.jpg'], early: ['a.jpg'], ${f} },`), 'full', 'TOOL_TESTS fields: ' + what); n++; }
  }
  // and the same files when only a new package came in: the new tool
  { const plHead = (() => { const o = JSON.parse(pl); o.packages['node_modules/zq-lib'] = { version: '1.0.0', resolved: 'https://registry.npmjs.org/zq-lib/-/zq-lib-1.0.0.tgz' }; o.packages[''].dependencies = { ...(o.packages[''].dependencies || {}), 'zq-lib': '1.0.0' }; return JSON.stringify(o, null, 2) + '\n'; })();
    assert.equal(sc([S('tools.mjs'), S('package.json'), S('package-lock.json')], { head: { 'package.json': pjHead, 'package-lock.json': plHead } }).scope, NEW, 'a new package only'); n++; }
  // review 2026-12-02: engines and unknown folders of bets/webtools/ were "nothing"
  const one = (p) => scopeOf([{ path: p }], ctx()).scope;
  const usersOf = (dir) => T(...TOOLS.filter((t) => (t.uses || []).some((u) => u.startsWith(dir))).map((t) => t.id));
  assert.equal(one('bets/webtools/engines/pdf-append/src/index.js'), usersOf('src/pdf-append/'), 'engine pdf-append'); n++;
  assert.equal(one('bets/webtools/engines/mail/src/safe-html.js'), usersOf('src/mail/'), 'engine mail'); n++;
  assert.equal(one('bets/webtools/engines/bookmarks/samples/a.html'), usersOf('src/bookmarks/'), 'engine bookmarks samples'); n++;
  assert.equal(one('bets/webtools/engines/zq-none/src/a.js'), 'full', 'an engine no tool copies'); n++;
  assert.equal(one('bets/webtools/zq/x.js'), 'full', 'an unknown folder of bets/webtools/'); n++;
  assert.equal(one('bets/webtools/BET.md'), 'pages', 'a note of bets/webtools/'); n++;
  // the line for the deploy record
  assert.equal(affectedLine('tools:b', ['a', 'b', 'c'], [['bets/webtools/site/src/tools/b.js', 'tools:b'], ['x.md', 'none']]), '영향받음: [b] / 건너뜀: [a, c] / 이유: src/tools/b.js -> tools:b'); n++;
  assert.ok(affectedLine('full', ['a'], []).startsWith('영향받음: [a] / 건너뜀: []')); n++;
}
// 2026-12-03: the two files every new tool touches outside its own (tool-meta.json, e2e-jobs.cjs WEIGHTS)
{ const META_P = 'bets/webtools/tool-meta.json', META = fs.readFileSync(path.join(SITE, '..', 'tool-meta.json'), 'utf8');
  const meta = JSON.parse(META), ids = TOOLS.map((t) => t.id), mid = ids.find((id) => id in meta);
  assert.ok(mid && Object.keys(meta).length >= 2, 'tool-meta.json has tool entries'); n++;
  const J = (o) => JSON.stringify(o, null, 1) + '\n';
  const without = (o, k) => Object.fromEntries(Object.entries(o).filter(([x]) => x !== k));
  // e2e.cjs at head with a line naming the file put inside the Fix ZIP File Names section, or at the top (outside a section)
  const el = E2E.split('\n'), withLine = (at, line) => { const l = [...el]; l.splice(at, 0, line); return l.join('\n'); };
  const inZip = withLine(zipFn.start, "    const zqMeta = '../tool-meta.json';"), atTop = withLine(9, "const zqMeta = '../tool-meta.json';");
  assert.equal(functionsOf(inZip).find((f) => f.name === 'zipNameChecks').end, zipFn.end + 1, 'the line sits inside zipNameChecks'); n++;
  const ms = (base, head, e2e, over = {}) => scopeOf([{ path: META_P }], ctx({ baseRepoText: (p) => (p === META_P ? base : null), headRepoText: (p) => (p === META_P ? head : null), headText: (p) => (p === 'tests/e2e.cjs' && e2e ? e2e : read(p)), ...over })).scope;
  const changedOld = (() => { const o = structuredClone(meta); o[mid].live_since = '2099-01-01'; o[mid].note = 'x'; return J(o); })();
  const metaCases = [
    // [what, base, head, e2e.cjs at head (null: this checkout's), expected]
    ['a new entry only (a tool id) -> that tool', J(without(meta, mid)), META, null, T(mid)],
    ['a new entry in one-line form among the others', J(without(meta, mid)), META.replace(/\n}\n?$/, `,\n "${'zq-x'}": {"track": "rare", "live_since": null, "review_files": []}\n}\n`), null, T(mid)],
    ['a new entry for an id no tool has -> nothing (no test reads the file)', META, J({ ...meta, 'zq-not-a-tool': { track: 'rare' } }), null, 'pages'],
    ['an old entry\'s value changed (live_since filled), no test reads it -> nothing', META, changedOld, null, 'pages'],
    ['an old entry\'s value changed, read inside one tool section -> that section', META, changedOld, inZip, 'tools:fix-zip-file-names'],
    ['an old entry\'s value changed, read at the top of e2e.cjs -> full', META, changedOld, atTop, 'full'],
    ['a new entry, read at the top of e2e.cjs -> full', J(without(meta, mid)), META, atTop, 'full'],
    ['a new entry and an old value changed -> the new tool', J(without(meta, mid)), (() => { const o = structuredClone(meta); o[Object.keys(o).find((k) => k !== mid)].note = 'y'; return J(o); })(), null, T(mid)],
    ['an entry taken out, no test reads it -> nothing', META, J(without(meta, mid)), null, 'pages'],
    ['an entry taken out, read inside one tool section -> that section', META, J(without(meta, mid)), inZip, 'tools:fix-zip-file-names'],
    ['entries in another order only -> nothing', META, J(Object.fromEntries(Object.entries(meta).reverse())), null, 'pages'],
    ['only the spacing changed -> nothing', META, JSON.stringify(meta), null, 'pages'],
    ['broken JSON at head -> full', META, META.replace(/}\s*$/, ''), null, 'full'],
    ['broken JSON at base -> full', META.slice(0, -3), META, null, 'full'],
    ['not an object of entries -> full', META, JSON.stringify(Object.values(meta)), null, 'full'],
    ['the file gone at head -> full', META, null, null, 'full'],
    ['the file new at head -> full', null, META, null, 'full'],
  ];
  for (const [what, base, head, e2e, want] of metaCases) { assert.equal(ms(base, head, e2e), want, 'tool-meta.json: ' + what); n++; }
  assert.equal(scopeOf([{ path: META_P }], ctx()).scope, 'full', 'tool-meta.json: a context that cannot read it -> full'); n++;
  assert.equal(scopeOf([{ path: META_P }], ctx({ baseRepoText: () => META, headRepoText: () => META, headText: (p) => (p === 'tests/e2e.cjs' ? '' : read(p)) })).scope, 'pages', 'tool-meta.json: the same values'); n++;
  assert.equal(ms(J(without(meta, mid)), META, 'not an e2e.cjs'), 'full', 'tool-meta.json: e2e.cjs not readable -> full'); n++;

  // e2e-jobs.cjs WEIGHTS: base without the keys of a section, e2e.cjs at base without that section's SECTIONS line
  const JOBS = read('tests/e2e-jobs.cjs'), JP = S('tests/e2e-jobs.cjs');
  const { WEIGHTS } = (await import(path.join(SITE, 'tests/e2e-jobs.cjs'))).default;
  const w = weightsOf(JOBS);
  assert.ok(w && w.entries.length === Object.keys(WEIGHTS).length && w.entries.every(([k, v]) => WEIGHTS[k] === v), 'every WEIGHTS key read'); n++;
  const wl = JOBS.split('\n').findIndex((l) => l.startsWith('const WEIGHTS = '));
  const setW = (fn, text = JOBS) => { const l = text.split('\n'); l[wl] = fn(l[wl]); return l.join('\n'); };
  const dropKey = (k) => (line) => { const q = /^[a-z][a-z0-9]*$/.test(k) ? k : `'${k}'`; const r = line.replace(new RegExp(`, ${q}: \\d+(?=[,} ])`), ''); assert.notEqual(r, line, 'key ' + k); return r; };
  const noSection = (...names) => el.filter((l) => !names.some((x) => l.includes(`{ name: '${x}', tools:`))).join('\n');
  assert.equal(sectionsOf(noSection('png')).length, sectionsOf(E2E).length - 1); n++;
  const js = (base, head, e2eBase, more = []) => scopeOf([{ path: JP }, ...more], ctx({ baseText: (p) => (p === 'tests/e2e-jobs.cjs' ? base : p === 'tests/e2e.cjs' ? e2eBase : read(p)) })).scope;
  const tiffSecs = sectionsOf(E2E).filter((s) => s.name === 'tiff' || s.name === 'tiff-node');
  const jobsCases = [
    // [what, base e2e-jobs.cjs, head e2e-jobs.cjs, base e2e.cjs, expected]
    ['a new key for a section new in e2e.cjs -> that section', setW(dropKey('png')), JOBS, noSection('png'), 'tools:compress-image'],
    ['two new keys for two new sections (a tool and its Node test)', setW((x) => dropKey('tiff-node')(dropKey('tiff')(x))), JOBS, noSection('tiff', 'tiff-node'), T(...tiffSecs.flatMap((s) => s.tools))],
    ['a new key for a new @pages section -> pages', setW(dropKey('a11y')), JOBS, noSection('a11y'), 'pages'],
    ['a new key for a new @all section -> full', setW(dropKey('options-offline')), JOBS, noSection('options-offline'), 'full'],
    ['a new key whose section is not new (base e2e.cjs has it) -> full', setW(dropKey('png')), JOBS, E2E, 'full'],
    ['a new key that is no section -> full', JOBS, setW((l) => l.replace(' };', ", 'zq-none': 5 };")), E2E, 'full'],
    ['an old weight changed -> full', JOBS, setW((l) => l.replace('site: 200,', 'site: 201,')), E2E, 'full'],
    ['a new key and an old weight changed -> full', setW(dropKey('png')), setW((l) => l.replace('site: 200,', 'site: 201,')), noSection('png'), 'full'],
    ['a key taken out -> full', JOBS, setW(dropKey('png')), E2E, 'full'],
    ['two keys swapped (order only) -> full', JOBS, setW((l) => l.replace("site: 200, 'site-builds': 100,", "'site-builds': 100, site: 200,")), E2E, 'full'],
    ['a comment put after WEIGHTS -> full', JOBS, setW((l) => l + ' // weights'), E2E, 'full'],
    ['a comment line put elsewhere -> full', JOBS, JOBS.replace('\nconst NEW_SECTION_WEIGHT', '\n// a note\nconst NEW_SECTION_WEIGHT'), E2E, 'full'],
    ['a new key and another line changed -> full', setW(dropKey('png')), JOBS.replace('const NEW_SECTION_WEIGHT = 60;', 'const NEW_SECTION_WEIGHT = 61;'), noSection('png'), 'full'],
    ['a new key and a code line put in -> full', setW(dropKey('png')), JOBS.replace('\nconst NEW_SECTION_WEIGHT', "\nWEIGHTS.site = 1;\nconst NEW_SECTION_WEIGHT"), noSection('png'), 'full'],
    ['a new key with a value that is not a whole number -> full', setW(dropKey('png')), setW((l) => l.replace("png: 35", 'png: 35.5')), noSection('png'), 'full'],
    ['a new key with other spacing -> full', setW(dropKey('png')), setW((l) => l.replace('png: 35', 'png:35')), noSection('png'), 'full'],
    ['an old key written twice -> full', setW(dropKey('png')), setW((l) => l.replace(' };', ', site: 1 };')), noSection('png'), 'full'],
    ['the new key written twice (the second value wins) -> full', setW(dropKey('png')), setW((l) => l.replace(' };', ', png: 1 };')), noSection('png'), 'full'],
    ['a second WEIGHTS line -> full', setW(dropKey('png')), JOBS.replace('\nconst NEW_SECTION_WEIGHT', '\nlet WEIGHTS2 = 1;\nconst NEW_SECTION_WEIGHT').replace('let WEIGHTS2', 'var WEIGHTS'), noSection('png'), 'full'],
    ['base e2e.cjs without a section table -> full', setW(dropKey('png')), JOBS, '', 'full'],
  ];
  for (const [what, base, head, e2eBase, want] of jobsCases) {
    const got = scopeOf([{ path: JP }], ctx({ baseText: (p) => (p === 'tests/e2e-jobs.cjs' ? base : p === 'tests/e2e.cjs' ? e2eBase : read(p)), headText: (p) => (p === 'tests/e2e-jobs.cjs' ? head : read(p)) })).scope;
    assert.equal(got, want, 'e2e-jobs.cjs: ' + what); n++;
  }
  assert.equal(js(JOBS, JOBS, E2E), 'pages', 'e2e-jobs.cjs the same text on both sides: nothing'); n++;
  assert.equal(weightsScope(JOBS, JOBS, sectionsOf(E2E), sectionsOf(E2E)).r, 'none'); n++;
  assert.equal(weightsOf(JOBS.replace('const WEIGHTS = {', 'const WEIGHTS = { ...X,')), null, 'a spread is not a pair'); n++;
  // a new tool as it comes: tools.mjs entry + WEIGHTS keys of its sections + its tool-meta entry -> no more than tools.mjs alone
  { const lines = TM.split('\n'), tiff = toolBlocksOf(TM).find((b) => b.id === 'tiff-to-pdf');
    const baseTM = (() => { const l = [...lines]; for (let r = l.length - 1; r >= 0; r--) if (l[r].startsWith("  'tiff-to-pdf': {")) l.splice(r, 1); l.splice(tiff.start - 1, tiff.end - tiff.start + 1); return l.join('\n'); })();
    const c = (paths) => scopeOf(paths.map((p) => ({ path: p })), ctx({ baseText: (p) => (p === 'tools.mjs' ? baseTM : p === 'tests/e2e-jobs.cjs' ? setW(dropKey('tiff-node')) : p === 'tests/e2e.cjs' ? noSection('tiff-node') : read(p)),
      baseRepoText: (p) => (p === META_P ? J(without(meta, 'tiff-to-pdf')) : null), headRepoText: (p) => (p === META_P ? META : null) })).scope;
    assert.equal(c([S('tools.mjs'), JP, META_P]), c([S('tools.mjs')]), 'tools.mjs + WEIGHTS + tool-meta: as tools.mjs alone'); n++;
    assert.equal(c([S('tools.mjs'), JP, META_P]), TIFF_NEW); n++; }
  // from git: PDF Comments to Excel as it was made (its two lines in these files), when this clone has those commits
  { const has = (x) => { try { execFileSync('git', ['cat-file', '-e', x + '^{commit}'], { cwd: SITE }); return true; } catch { return false; } };
    if (has('a78189189309d4af2bc8fbcea64429a2fb7908ab') && has('41a2cf75')) {
      const r = await fromGit('a78189189309d4af2bc8fbcea64429a2fb7908ab', '41a2cf75'), got = scopeOf(r.changes, r.ctx);
      const of = (p) => (got.why.find(([x]) => x === p) || [])[1];
      assert.equal(of(META_P), 'tools:pdf-comments-to-excel', 'git: its tool-meta.json line'); n++;
      assert.equal(of(JP), 'tools:pdf-comments-to-excel', 'git: its WEIGHTS keys'); n++;
      assert.notEqual(got.scope, 'full', 'git: the whole change ' + JSON.stringify(got.why.filter(([, x]) => x === 'full'))); n++;
    } }
}
// ---------- 2026-12-07: the four deploys of 2026-12-07 ran full (a TOOL_TESTS line, a [data-tool=…] rule) ----------
{ const sc = (list, over) => scopeOf(list.map((p) => (Array.isArray(p) ? { path: p[0], hunks: p[1] } : { path: p })), ctx(over)).scope;
  const ids = TOOLS.map((t) => t.id), el = E2E.split('\n');
  // TOOL_TESTS: one whole entry per line -> that line's tool
  const tt = toolTestLinesOf(E2E);
  assert.deepEqual([...tt.values()].sort(), ids.filter((id) => el.some((l) => l.startsWith(`  '${id}': {`))).sort(), 'every TOOL_TESTS line read'); n++;
  assert.equal(toolTestLinesOf("const TOOL_TESTS = {\n  'a': { x: ['b'] }, 'c': { y: 1 },\n};").size, 0, 'two entries on a line: not a tool line'); n++;
  assert.equal(toolTestLinesOf("const TOOL_TESTS = {\n  'a': { x: f(1) }, y,\n};").size, 0, 'more after the entry: not a tool line'); n++;
  assert.equal(toolTestLinesOf("const TOOL_TESTS = {\n  'a': { x: '}, ' + `q` },\n};").size, 0, 'a template string: not a tool line'); n++;
  assert.deepEqual([...toolTestLinesOf("const TOOL_TESTS = {\n  'a': { x: '}, {' }, // c\n};").entries()], [[2, 'a']], 'a brace inside a string, a comment after'); n++;
  assert.equal(sc(['bets/webtools/fixtures/public-samples/xlsx-external-links/a.xlsx']), T('find-external-links-in-excel', 'unmerge-cells-and-fill', 'break-links-in-excel', 'extract-hyperlinks-from-excel', 'list-data-validation-rules-in-excel', 'list-conditional-formatting-rules-in-excel', 'remove-hyperlinks-from-excel', 'excel-to-markdown'), 'public samples named on the tool\'s TOOL_TESTS line (indep) and read by its tests (Unmerge Cells and Fill reads two of them; Break Links in Excel all of them, research/break-links-in-excel/run-all.mjs; Extract Hyperlinks from Excel all of them, tests/xlsx-hyperlinks.mjs; List Data Validation Rules in Excel all of them, tests/xlsx-validation.mjs; List Conditional Formatting Rules in Excel all of them, tests/xlsx-cfrules.mjs; Remove Hyperlinks from Excel all of them, tests/xlsx-hyperstrip.mjs; Excel to Markdown Table each file named, tests/xlsx-markdown.mjs)'); n++;
  assert.equal(sc(['bets/webtools/fixtures/public-samples/xlsx-conditional-formatting/a.xlsx']), T('list-conditional-formatting-rules-in-excel', 'excel-to-markdown'), 'the public sample of conditional formatting rules: read by List Conditional Formatting Rules in Excel (tests/xlsx-cfrules.mjs, tests/xlsx-cfrules-e2e.cjs) and Excel to Markdown Table (tests/xlsx-markdown.mjs, 2026-12-21)'); n++;
  assert.equal(sc([S('tests/zpl-viewer.mjs')]), T('zpl-viewer'), 'tests/zpl-viewer.mjs (hostile-seeds/zpl-viewer.mjs on its TOOL_TESTS line)'); n++;
  // not narrowed: a read at the top outside TOOL_TESTS, a line with two entries, a line of an id that is no tool
  const zi = el.findIndex((l) => l.startsWith("  'fix-zip-file-names': {"));
  const e2eWith = (f) => ({ headText: (p) => (p === 'tests/e2e.cjs' ? f([...el]).join('\n') : read(p)) });
  assert.equal(sc(['bets/webtools/improve/data/zq-top/a.bin'], e2eWith((l) => { l.splice(9, 0, "const ZQ = path.join(ROOT, '../improve/data/zq-top');"); return l; })), 'full', 'a data folder read at the top of e2e.cjs (not on a TOOL_TESTS line): full'); n++;
  assert.equal(sc(['bets/webtools/improve/data/2026-11-30-zip-names/dev/z01.zip'], e2eWith((l) => { l[zi] += " 'crop-image': { dev: 'x' },"; return l; })), 'full', 'a TOOL_TESTS line with a second entry: full'); n++;
  assert.equal(sc(['bets/webtools/improve/data/2026-11-30-zip-names/dev/z01.zip'], { ids: ids.filter((x) => x !== 'fix-zip-file-names') }), 'full', 'a TOOL_TESTS line of an id that is no tool: full'); n++;
  // style.css: [data-tool=<id>] -> that tool, also for a changed rule. The rules used are read from this style.css (two
  // whole top-level [data-tool=<id>] lines of two tools, and the rule of .zv-view, a prefix only ZPL Viewer writes), not
  // written here as its text: a branch that measures such a value again no longer breaks these cases (2026-12-10)
  const CSS = read('src/style.css'), cssCtx = (base, head, over = {}) => ({ baseText: (p) => (p === 'src/style.css' ? base : read(p)), headText: (p) => (p === 'src/style.css' ? head : over[p] !== undefined ? over[p] : read(p)) });
  const css = (head, base = CSS, over) => sc([S('src/style.css')], cssCtx(base, head, over));
  const dtRules = CSS.split('\n').map((l) => /^\[data-tool=([a-z0-9-]+)\] \{ [^{}]* \}$/.exec(l)).filter((m) => m && ids.includes(m[1]));
  const A = dtRules[0], B = dtRules.find((m) => A && m[1] !== A[1]), ZV = CSS.split('\n').find((l) => /^\.zv-view \{ [^{}]* \}$/.test(l));
  assert.ok(A && B && ZV && [A[0], B[0], ZV].every((r) => CSS.split(r).length === 2), 'the rules used below are in style.css, each once'); n++;
  const a = A[0], b = B[0], aId = A[1], bump = (r) => r.replace(/ \}$/, ' outline-offset: 1px; }');
  assert.equal(css(CSS + '\n[data-tool=zpl-viewer] .zq-a { margin: 0; }\n@media (max-width: 400px) { [data-tool="zpl-viewer"] { --o: 1px; } }\n'), T('zpl-viewer'), 'new [data-tool=…] rules'); n++;
  assert.equal(css(CSS.replace(a, bump(a))), T(aId), 'a [data-tool=…] value changed'); n++;
  assert.equal(css(CSS.replace(a + '\n', '')), T(aId), 'a [data-tool=…] rule taken out'); n++;
  assert.equal(css(CSS.replace(ZV, bump(ZV))), T('zpl-viewer'), 'a rule of a prefix only one tool writes, changed'); n++;
  assert.equal(css(CSS.replace(a, bump(a)).replace(/(\.brand \{[^}]*)\}/, '$1 color: red; }')), 'full', 'a [data-tool=…] change and a shared rule changed: full'); n++;
  assert.equal(css(CSS + `\n[data-tool=${aId}], .options { margin: 0; }\n`), 'full', 'a shared selector in the same rule: full'); n++;
  assert.equal(css(CSS + `\n:not([data-tool=${aId}]) { margin: 0; }\n`), 'full', '[data-tool] inside :not(): full'); n++;
  assert.equal(css(CSS + `\n[data-tool^=${aId.split('-')[0]}] { margin: 0; }\n`), 'full', '[data-tool^=…] (not =): full'); n++;
  assert.equal(css(CSS + `\n[data-tool=${aId}] { margin: 0; }\n`, CSS, { 'src/common.js': read('src/common.js') + `\nel.dataset.tool = '${aId}';\n` }), 'full', 'a script also writes data-tool: full'); n++;
  assert.equal(css(CSS + '\n.zq-lib { margin: 2px; }\n', CSS + '\n.zq-lib { margin: 1px; }\n'), 'full', 'a changed rule whose name no file of the site writes (a library may): full'); n++;
  assert.equal(css(CSS + '\n.zq-lib { margin: 2px; }\n'), 'pages', 'a new rule whose name nothing writes: as before (no page carries it)'); n++;
  assert.equal(css(CSS + '\n@keyframes zq { from { opacity: 0; } }\n', CSS + '\n@keyframes zq { from { opacity: 1; } }\n'), 'full', 'a changed @keyframes: full'); n++;
  { // the rule that moved changes its order against every rule it passed: only on the elements it matches
    const got = parseScope(css(CSS.replace(a, '\u0000').replace(b, a).replace('\u0000', b)));
    assert.ok(got && !got.full && got.tools.length === 1 && [aId, B[1]].includes(got.tools[0]), 'two [data-tool=…] rules swapped: the one that moved'); n++;
    assert.equal(css(CSS.replace(a, '\u0000').replace(/(\.brand \{[^}]*\})/, a + '\n$1').replace('\u0000', '')), T(aId), 'a [data-tool=…] rule moved before a shared rule'); n++; }
  assert.deepEqual(cssChangedRules('.a{x:1}\n.b{y:1}\n.c{z:1}', '.a{x:1}\n.b{y:2}\n.c{z:1}\n.d{w:1}'), { gone: [{ chain: [], prelude: '.b', body: 'y:1', at: false }], fresh: [{ chain: [], prelude: '.b', body: 'y:2', at: false }, { chain: [], prelude: '.d', body: 'w:1', at: false }] }); n++;
  assert.deepEqual(selectorDataTools('[data-tool=a] .x, [data-tool="b"]'), ['a', 'b']); n++;
  assert.deepEqual(selectorDataTools(':is([data-tool=a]) [data-tool~=b]'), [], ':is() and ~= do not count'); n++;
  // the merges of 2026-12-07 (when this clone has them): no longer full, and each runs its tool
  const has = (x) => { try { execFileSync('git', ['cat-file', '-e', x + '^{commit}'], { cwd: SITE }); return true; } catch { return false; } };
  for (const [c, id] of [['a427e4bc', 'find-external-links-in-excel'], ['ab97c968', 'zpl-viewer'], ['f6244dd2', 'zpl-viewer']]) {
    if (!has(c)) continue;
    const r = await fromGit(c + '^', c), got = scopeOf(r.changes, r.ctx).scope;
    assert.ok(got !== 'full' && parseScope(got).tools.includes(id), `merge ${c}: ${got}`); n++;
  }
  if (has('d6648d05')) { const r = await fromGit('d6648d05^', 'd6648d05'); assert.equal(scopeOf(r.changes, r.ctx).scope, 'full', 'merge d6648d05 (build.mjs and scripts of IndexNow): still full'); n++; }
}
// ---------- 2026-12-10: bets/webtools/ outside the site, by who reads it (deploys 80-86 all ran full on records) ----------
{ const REPO = path.join(SITE, '..', '..', '..'), W = 'bets/webtools/';
  const repoRead = (p) => { try { return fs.readFileSync(path.join(REPO, p), 'utf8'); } catch { return null; } };
  // over.repo: { 'deploy.sh': text } replaces a deploy script; over.site: { 'build.mjs': text } replaces a site file
  const oc = (over = {}) => ctx({ headRepoText: (p) => (over.repo && p.startsWith(W) && p.slice(W.length) in over.repo ? over.repo[p.slice(W.length)] : repoRead(p)),
    headText: (p) => (over.site && p in over.site ? over.site[p] : read(p)), headFiles: [...files, ...Object.keys(over.site || {}).filter((f) => !files.includes(f))] });
  const sc = (list, over) => scopeOf(list.map((p) => ({ path: p })), oc(over)).scope;
  // the kinds of path that made deploy 86 full (its own file names are read from git below): read by none of the build,
  // src/, the e2e or the deploy scripts
  const deploy86 = ['checks.sh', 'demand/batches-2026-12-10-r15.tsv', 'demand/batches-2026-12-11-r16.tsv', 'discovery/2026-12-10-round15.md', 'discovery/2026-12-10-round16.md',
    'discovery/record.json', 'improve/data/indexnow/2026-12-09T08-57-09-319Z.json', 'improve/data/indexnow/state.json', 'improvements.py', 'process.py', 'process/record.json'];
  for (const r of deploy86) { assert.equal(sc([W + r]), 'pages', `deploy 86 path ${r}: read by nothing that is built, tested or deployed`); n++; }
  assert.equal(sc(deploy86.map((r) => W + r)), 'pages', 'the eleven together'); n++;
  for (const r of ['discovery.py', 'scorecard.py', 'gsc.py', 'traffic.py', 'research-growth/2026-12-08-reading-and-demand.md', 'demand/cache/0536d06b416c6bb9.json', 'scorecard.test.py', 'discovery.test.py']) { assert.equal(sc([W + r]), 'pages', `${r}: nothing`); n++; }
  // 2026-12-12: prechecks of candidates live under discovery/precheck/ (they were bets/webtools/research/, an unknown kind -> deploy 99 full)
  for (const r of ['discovery/precheck/pdf-signature-check/precheck.md', 'discovery/precheck/pdf-signature-check/precheck-data/autocomplete.py']) { assert.equal(sc([W + r]), 'pages', ); n++; }
  assert.equal(sc([W + 'research/pdf-signature-check/precheck.md']), 'full', 'the old place stays an unknown kind: full'); n++;
  // the deploy route itself
  for (const r of ['deploy.sh', 'publish-engine.sh', 'e2e-full.sh', 'after-deploy.sh']) { assert.equal(sc([W + r]), 'full', `${r}: a deploy script, full`); n++; }
  assert.equal(sc([W + 'indexnow.mjs']), 'full', 'indexnow.mjs: after-deploy.sh runs it'); n++;
  // unknown stays full
  assert.equal(sc([W + 'zq-new-folder/a.json']), 'full', 'a new folder nobody named: full'); n++;
  assert.equal(sc([W + 'zq-notes.txt']), 'full', 'a top-level file of another kind: full'); n++;
  assert.equal(sc([W + 'internal-words.txt']), 'full', 'internal-words.txt (build.mjs, deploy.sh): full'); n++;
  assert.equal(scopeOf([{ path: W + 'discovery/record.json' }], ctx()).scope, 'full', 'a context that cannot read the deploy scripts: full'); n++;
  assert.equal(sc([W + 'discovery/record.json'], { repo: { 'deploy.sh': null } }), 'full', 'deploy.sh not readable: full'); n++;
  assert.equal(sc([W + 'discovery/record.json'], { repo: { 'after-deploy.sh': null } }), 'pages', 'after-deploy.sh not in this commit (older deploys): it reads nothing'); n++;
  // fooling it: the same names read by an e2e section, a helper, the build, src/, a deploy script, a test the deploy runs
  const el = E2E.split('\n'), zip = functionsOf(E2E).find((f) => f.name === 'zipNameChecks');
  const e2eAt = (line, text) => { const l = [...el]; l.splice(line, 0, text); return { site: { 'tests/e2e.cjs': l.join('\n') } }; };
  assert.equal(sc([W + 'discovery/record.json'], e2eAt(zip.start + 1, "    const zqRec = '../discovery/record.json';")), 'tools:fix-zip-file-names', 'read inside a tool section: that section'); n++;
  assert.equal(sc([W + 'discovery/record.json'], e2eAt(zip.start + 1, "    const zqRec = path.join(ROOT, '..', 'discovery', 'record.json');")), 'tools:fix-zip-file-names', 'path.join pieces inside a tool section: that section'); n++;
  assert.equal(sc([W + 'demand/history.tsv'], e2eAt(9, "const ZQ_DEMAND = path.join(ROOT, '../demand/history.tsv');")), 'full', 'read at the top of e2e.cjs: full'); n++;
  assert.equal(sc([W + 'checks.sh'], e2eAt(zip.start + 1, "    execFileSync('sh', ['../checks.sh']);")), 'tools:fix-zip-file-names', 'a top-level script run by a tool section: that section'); n++;
  assert.equal(sc([W + 'process/record.json'], { site: { 'build.mjs': read('build.mjs') + "\nconst zqProc = path.join(ROOT, '..', 'process', 'record.json');\n" } }), 'full', 'read by build.mjs: full'); n++;
  assert.equal(sc([W + 'improvements.py'], { site: { 'src/zq-new.js': "export const zq = '../../improvements.py';\n" } }), 'full', 'named by a script of src/: full'); n++;
  assert.equal(sc([W + 'discovery/record.json'], { site: { 'tools.mjs': TM + "\nexport const ZQ = '../discovery/record.json';\n" } }), 'full', 'named by tools.mjs (the build imports it): full'); n++;
  assert.equal(sc([W + 'demand/a.tsv'], { site: { 'scripts/zq.mjs': "const zq = new URL('../../demand/a.tsv', import.meta.url);\n" } }), 'full', 'read by a script of site/scripts/: full'); n++;
  { const pk = JSON.parse(read('package.json')); pk.scripts = { ...pk.scripts, zq: 'python3 ../process.py check' };
    assert.equal(sc([W + 'process.py'], { site: { 'package.json': JSON.stringify(pk, null, 2) } }), 'full', 'run by a package.json script: full'); n++; }
  assert.equal(sc([W + 'process.py']), 'pages', 'package.json as it is: process.py named by none of its scripts'); n++;
  assert.equal(sc([W + 'demand/a.tsv'], { site: { 'wrangler.jsonc': (read('wrangler.jsonc') || '{}') + "\n// x\n{ \"zq\": \"../demand/a.tsv\" }\n" } }), 'full', 'named by wrangler.jsonc: full'); n++;
  assert.equal(sc([W + 'discovery/record.json'], { repo: { 'deploy.sh': repoRead(W + 'deploy.sh') + '\ncat "$HERE/discovery/record.json"\n' } }), 'full', 'named by deploy.sh: full'); n++;
  assert.equal(sc([W + 'process.py'], { repo: { 'after-deploy.sh': repoRead(W + 'after-deploy.sh') + '\npython3 bets/webtools/process.py check\n' } }), 'full', 'run by after-deploy.sh: full'); n++;
  assert.equal(sc([W + 'demand/a.tsv'], { repo: { 'e2e-full.sh': repoRead(W + 'e2e-full.sh') + '\ncd "$HERE" && wc -l demand/a.tsv\n' } }), 'full', 'named by e2e-full.sh after a cd: full'); n++;
  assert.equal(sc([W + 'demand/a.tsv'], { site: { 'tests/live-same.mjs': read('tests/live-same.mjs') + "\nconst zq = '../demand/a.tsv';\n" } }), 'full', 'read by a test deploy.sh runs (live-same.mjs): full'); n++;
  assert.equal(sc([W + 'demand/a.tsv'], { site: { 'tests/zq-helper.mjs': "export const zq = '../demand/a.tsv';\n", 'tests/live-same.mjs': read('tests/live-same.mjs') + "\nimport './zq-helper.mjs';\n" } }), 'full', 'through a helper that a test of deploy.sh imports: full'); n++;
  assert.equal(sc([W + 'discovery/x.md'], { site: { 'tests/zip-names.mjs': read('tests/zip-names.mjs') + "\nconst zq = path.join(HERE, '..', '..', 'discovery');\n" } }), 'tools:fix-zip-file-names', 'read by a helper only a tool section runs: that section'); n++;
  // words are not paths: the process object, a word list, "on demand" in a sentence
  assert.equal(sc([W + 'discovery/record.json'], { repo: { 'deploy.sh': repoRead(W + 'deploy.sh') + "\nWORDS='(fix|discovery|review)'\n" } }), 'pages', 'a word list in a deploy script is not a path'); n++;
  assert.equal(sc([W + 'process/record.json'], e2eAt(9, 'if (typeof process !== "undefined" && process.env.ZQ) console.log(process.argv);')), 'pages', 'the process object is not the process/ folder'); n++;
  assert.equal(sc([W + 'process.py'], e2eAt(9, "const ZQ_P = path.join(ROOT, '../process.py');")), 'full', 'a top-level file named by its whole name at the top of e2e.cjs: full'); n++;
  assert.equal(sc([W + 'process/record.json'], e2eAt(9, "const ZQ_P = path.join(ROOT, '../process.py');")), 'pages', 'process.py is not the process/ folder'); n++;
  // improve/data/indexnow/: build.mjs's ./indexnow.json is another name; the folder itself still counts
  assert.equal(sc([W + 'improve/data/indexnow/state.json'], { site: { 'build.mjs': read('build.mjs') + "\nconst zqIn = path.join(ROOT, '..', 'improve', 'data', 'indexnow');\n" } }), 'full', 'improve/data/indexnow read by build.mjs: full'); n++;
  assert.equal(sc([W + 'improve/data/indexnow/state.json'], e2eAt(zip.start + 1, "    const zqIn = '../improve/data/indexnow/state.json';")), 'tools:fix-zip-file-names', 'improve/data/indexnow read in a tool section: that section'); n++;
  // the deploy-86 pair from git (when this clone has it): none of those paths is a reason any more, and reading files
  // new at head prints no "fatal:" (a child process, its stderr kept)
  const has = (x) => { try { execFileSync('git', ['cat-file', '-e', x + '^{commit}'], { cwd: SITE }); return true; } catch { return false; } };
  if (has('6d37645') && has('57d64dae')) {
    const r = await fromGit('6d37645', '57d64dae'), got = scopeOf(r.changes, r.ctx);
    // the files of bets/webtools/ outside the site that the rule of 2026-12-02 sent to full: eleven, each now nothing
    const old = r.changes.map((c) => c.path).filter((p) => p.startsWith(W) && !p.startsWith(W + 'site/')).map((p) => p.slice(W.length))
      .filter((x) => !(/^[^/]+\.md$/.test(x) || x === 'DEPLOY.txt' || /^improve\/(?!data\/)/.test(x) || ['gsc.py', 'gsc_submit.py', 'traffic.py', 'tool-meta.json', 'deploy.sh', 'publish-engine.sh'].includes(x) || /^(engines|engine-public|fixtures)\//.test(x))
        && !(/^improve\/data\/(.+)$/.test(x) && !/^improve\/data\/indexnow\//.test(x)));
    assert.equal(old.length, 11, `deploy 86 pair: the eleven paths (${old.join(' ')})`); n++;
    for (const p of old) { const w = got.why.find(([x]) => x === W + p); assert.ok(w && w[1] === 'none', `deploy 86 pair: ${p} -> ${w && w[1]}`); n++; }
    // tests/hostile-seeds/limits.mjs is new at 57d64dae: its base text is read and is null
    const { spawnSync } = await import('node:child_process');
    const c = spawnSync(process.execPath, ['--input-type=module', '-e', `import { fromGit, scopeOf } from ${JSON.stringify(path.join(SITE, 'tests', 'scope.mjs'))}; const r = await fromGit('6d37645', '57d64dae'); scopeOf(r.changes, r.ctx);`], { cwd: SITE, encoding: 'utf8' });
    assert.ok(c.status === 0 && !/fatal:/.test(c.stderr), `no "fatal:" from files new at head: ${c.stderr.slice(0, 300)}`); n++;
  }
}
// ---------- 2026-12-10: a seed file named by another test -> its tool + that test's scope (deploys 85-86: full) ----------
{ const sc = (list, over) => scopeOf(list.map((p) => ({ path: p })), ctx(over)).scope;
  const withText = (more) => ({ headText: (p) => (p in more ? more[p] : read(p)), headFiles: [...files, ...Object.keys(more).filter((f) => !files.includes(f))] });
  const VCF = S('tests/hostile-seeds/vcf-to-excel.mjs'), XLS = S('tests/hostile-seeds/xls-to-xlsx.mjs');
  assert.ok(/hostile-seeds\/vcf-to-excel\.mjs/.test(read('tests/vcard.mjs')), 'tests/vcard.mjs names the seed (in a comment)'); n++;
  assert.equal(sc([VCF]), T('vcf-to-excel'), 'named only in a comment of tests/vcard.mjs: its tool'); n++;
  assert.equal(sc([VCF], withText({ 'tests/crop.mjs': read('tests/crop.mjs') + "\nconst zq = await import('./hostile-seeds/vcf-to-excel.mjs');\n" })), T('vcf-to-excel', 'crop-image'), "imported by another tool's test: both"); n++;
  assert.equal(sc([XLS], withText({ 'tests/crop.mjs': read('tests/crop.mjs') + "\nimport './hostile-seeds/xls-to-xlsx.mjs';\n", 'tests/zip-names.mjs': read('tests/zip-names.mjs') + "\nimport './hostile-seeds/xls-to-xlsx.mjs';\n" })), T('xls-to-xlsx', 'crop-image', 'fix-zip-file-names'), 'two tools\' tests read one seed: both tools and its own'); n++;
  const el = E2E.split('\n'), zip = functionsOf(E2E).find((f) => f.name === 'zipNameChecks');
  const e2eAt = (line, text) => { const l = [...el]; l.splice(line, 0, text); return withText({ 'tests/e2e.cjs': l.join('\n') }); };
  assert.equal(sc([VCF], e2eAt(zip.start + 1, "    const zqSeed = await import('./hostile-seeds/vcf-to-excel.mjs');")), T('vcf-to-excel', 'fix-zip-file-names'), 'read by one e2e section: that section'); n++;
  assert.equal(sc([VCF], e2eAt(9, "const ZQ_SEED = require('./hostile-seeds/vcf-to-excel.mjs');")), 'full', 'read at the top of e2e.cjs: full'); n++;
  assert.equal(sc([VCF], withText({ 'src/zq-seed.js': "export * from '../tests/hostile-seeds/vcf-to-excel.mjs';\n" })), 'full', 'imported by src/: full'); n++;
  assert.equal(sc([VCF], withText({ 'build.mjs': read('build.mjs') + "\nawait import('./tests/hostile-seeds/vcf-to-excel.mjs');\n" })), 'full', 'imported by build.mjs: full'); n++;
  assert.equal(sc([VCF], withText({ 'tools.mjs': TM + "\n// x\nexport const ZQ = 'tests/hostile-seeds/vcf-to-excel.mjs';\n" })), 'full', 'named by another site file (tools.mjs): full'); n++;
  assert.equal(sc([VCF], withText({ 'tests/zq-orphan.mjs': "import './hostile-seeds/vcf-to-excel.mjs';\n" })), 'full', 'imported by a test file no test runs: full'); n++;
  assert.equal(sc([VCF], { headText: (p) => (p === 'tests/e2e.cjs' ? 'no section table' : p === 'tests/crop.mjs' ? read(p) + "\nimport './hostile-seeds/vcf-to-excel.mjs';\n" : read(p)) }), 'full', 'named by a test, e2e.cjs not readable: full'); n++;
  // harness.test.mjs imports Fix MP3 Tag Encoding's seed; it runs in section tool-harness ('@pages', every scope)
  assert.ok(/hostile-seeds\/fix-mp3-tag-encoding\.mjs/.test(read('tests/harness.test.mjs')), 'tests/harness.test.mjs imports a seed'); n++;
  assert.equal(sc([S('tests/hostile-seeds/fix-mp3-tag-encoding.mjs')]), T('fix-mp3-tag-encoding'), 'a seed harness.test.mjs imports: its tool (the harness runs in every scope)'); n++;
  // the bundle being made: many seeds + limits.mjs + harness.test.mjs + hostile.mjs. Proof: section tool-harness ('@pages')
  // runs tests/hostile.mjs (every tool's seeds, no --only) and tests/harness.test.mjs in every scope, so those two add
  // nothing beyond pages; each seed -> its tool; limits.mjs -> the tools whose seeds import it. Not full while the seeds'
  // tools are not every tool
  const th = sectionsOf(E2E).find((s) => s.name === 'tool-harness'), thFn = functionsOf(E2E).find((f) => f.name === th.fn);
  const thBody = el.slice(thFn.start - 1, thFn.end).join('\n');
  assert.ok(th.tools.includes('@pages') && /'harness\.test\.mjs', 'hostile\.mjs'/.test(thBody) && !/--only/.test(thBody), 'tool-harness: @pages, runs hostile.mjs over every tool and harness.test.mjs'); n++;
  assert.equal(sc([S('tests/hostile.mjs')]), 'pages', 'tests/hostile.mjs alone: pages'); n++;
  assert.equal(sc([S('tests/harness.test.mjs')]), 'pages', 'tests/harness.test.mjs alone: pages'); n++;
  const seedFiles = files.filter((g) => /^tests\/hostile-seeds\/[a-z0-9-]+\.mjs$/.test(g)), ids = TOOLS.map((t) => t.id);
  const seedTools = seedFiles.map((g) => path.basename(g, '.mjs')).filter((id) => ids.includes(id));
  const limitUsers = seedFiles.filter((g) => /from '\.\/limits\.mjs'/.test(read(g) || '')).map((g) => path.basename(g, '.mjs'));
  assert.ok(limitUsers.length >= 2 && limitUsers.every((id) => ids.includes(id)), 'limits.mjs: imported by tool seed files'); n++;
  assert.equal(sc([S('tests/hostile-seeds/limits.mjs')]), T(...limitUsers), 'limits.mjs alone: the tools whose seeds import it'); n++;
  const shared = [S('tests/hostile-seeds/limits.mjs'), S('tests/harness.test.mjs'), S('tests/hostile.mjs')];
  assert.equal(sc([VCF, S('tests/hostile-seeds/xml-to-excel.mjs'), S('tests/hostile-seeds/zpl-viewer.mjs'), ...shared]), T('vcf-to-excel', 'xml-to-excel', 'zpl-viewer', ...limitUsers), 'three seeds + limits.mjs + harness.test.mjs + hostile.mjs'); n++;
  assert.ok(seedTools.length < ids.length, 'the seeds cover fewer tools than all'); n++;
  assert.equal(sc([...seedFiles.map(S), ...shared]), T(...seedTools), 'every seed file + limits.mjs + harness.test.mjs + hostile.mjs: the tools with seeds, not full'); n++;
  // a line starting with * that is not in a /* */ block is code (a product split over two lines)
  assert.equal(sc([VCF], withText({ 'tests/crop.mjs': read('tests/crop.mjs') + "\nconst zq = 2\n * (await import('./hostile-seeds/vcf-to-excel.mjs')).x;\n" })), T('vcf-to-excel', 'crop-image'), 'an import on a line starting with *, outside a block comment: counted'); n++;
  assert.equal(sc([VCF], withText({ 'tests/crop.mjs': read('tests/crop.mjs') + "\n/*\n * import('./hostile-seeds/vcf-to-excel.mjs')\n */\n" })), T('vcf-to-excel'), 'the same inside a /* */ block: a comment'); n++;
  assert.equal(sc([VCF], withText({ 'tests/crop.mjs': read('tests/crop.mjs') + "\n/* one line */\n * (await import('./hostile-seeds/vcf-to-excel.mjs')).x;\n" })), T('vcf-to-excel', 'crop-image'), 'after a one-line /* */: code again'); n++;
  // deploy 86's pair (when this clone has it): vcf-to-excel.mjs no longer full
  const has = (x) => { try { execFileSync('git', ['cat-file', '-e', x + '^{commit}'], { cwd: SITE }); return true; } catch { return false; } };
  if (has('6d37645') && has('57d64dae')) { const r = await fromGit('6d37645', '57d64dae'), got = scopeOf(r.changes, r.ctx); assert.notEqual(got.scope, 'full', `deploy 86 pair: ${got.scope} ${JSON.stringify(got.why.filter(([, x]) => x === 'full'))}`); n++; }
}
{ // 2026-12-13: a part run on a branch (E2E_SCOPE=only:…), never a gate
  const secs = sectionsOf(E2E), ids = TOOLS.map((t) => t.id);
  // accepted forms
  assert.deepEqual(parsePartScope('only:source,scope-rules,site'), { part: true, sections: ['source', 'scope-rules', 'site'], tools: [] }); n++;
  assert.deepEqual(parsePartScope('only:unmerge-cells-and-fill;tools:unmerge-cells-and-fill'), { part: true, sections: ['unmerge-cells-and-fill'], tools: ['unmerge-cells-and-fill'] }); n++;
  // refused forms (and the gate forms are not part runs)
  for (const x of ['only:', 'only', 'only:a;sections:b', 'only:A', 'only:a;tools:', 'only:a,', 'tools:a;only:b', 'full;only:x', 'only:a;tools:b;tools:c', ' only:a', 'full', 'pages', 'tools:a', 'tools:a;sections:b']) { assert.equal(parsePartScope(x), null, 'not a part run: ' + x); n++; }
  // the gate reader does not read a part run: record, decide and the deploy pattern see no scope there
  for (const x of ['only:source', 'only:site;tools:crop-image']) { assert.equal(parseScope(x), null, 'parseScope reads ' + x); n++; }
  assert.throws(() => gateScope('only:source'), /not a gate scope/); assert.throws(() => gateScope('only:site;tools:crop-image'), /not a gate scope/); assert.throws(() => gateScope('nonsense'), /not a gate scope/); n += 3;
  for (const x of ['full', 'pages', 'tools:crop-image', 'tools:crop-image;sections:site']) { assert.equal(gateScope(x), x); n++; }
  // the deploy script's own pattern (deploy.sh stage c) does not match a part run either
  const dre = /\[\[ "\$E2E_RUN" =~ (\^\(full.*?\$) \]\]/.exec(fs.readFileSync(path.join(SITE, '..', 'deploy.sh'), 'utf8'));
  assert.ok(dre, 'deploy.sh: the E2E_RUN pattern line'); n++;
  const deployRe = new RegExp(dre[1].replace(/\\;/g, ';'));
  assert.ok(deployRe.test('tools:crop-image;sections:site') && deployRe.test('full') && !deployRe.test('only:source') && !deployRe.test('only:site;tools:crop-image'), 'deploy.sh pattern: ' + dre[1]); n++;
  // picks: names in table order, unknown names, ;tools: ids, and the state one section reads from another
  const pp = partPicks(secs, parsePartScope('only:site,source,scope-rules'), ids);
  assert.deepEqual(pp, { picked: ['source', 'site', 'scope-rules'], prep: [], unknown: [], badTools: [] }); n++;
  const pc = partPicks(secs, parsePartScope('only:page-checklist'), ids);
  assert.deepEqual([pc.picked, pc.prep], [['site-builds', 'page-checklist'], ['site-builds']], 'page-checklist brings site-builds first'); n++;
  const bad = partPlan('only:sorce,site', secs, ids);
  assert.ok(bad.error && /not sections: sorce;/.test(bad.error) && bad.error.includes('\nsections: source ') && bad.error.includes(' scope-rules'), 'unknown section refused with the known list: ' + bad.error); n++;
  assert.ok(/not tools of tools\.mjs: no-such-tool;/.test(partPlan('only:site;tools:no-such-tool', secs, ids).error || ''), 'unknown tool refused'); n++;
  assert.ok(/use only:/.test(partPlan('only:Site', secs, ids).error || ''), 'malformed refused'); n++;
  const ok = partPlan('only:unmerge-cells-and-fill;tools:unmerge-cells-and-fill', secs, ids);
  assert.ok(!ok.error && ok.picked.join() === 'unmerge-cells-and-fill', JSON.stringify(ok)); n++;
  // PART_PREP and the parallel runner's TOGETHER say the same (each group's earlier members are prep of the later)
  const { TOGETHER } = createRequire(import.meta.url)('./e2e-jobs.cjs');
  const fromTogether = {}; for (const g of TOGETHER) g.forEach((x, k) => { if (k) fromTogether[x] = g.slice(0, k); });
  assert.deepEqual(PART_PREP, fromTogether, 'scope.mjs PART_PREP = e2e-jobs.cjs TOGETHER'); n++;
  for (const [a, bs] of Object.entries(PART_PREP)) for (const b of bs) { assert.ok(secs.findIndex((s) => s.name === b) < secs.findIndex((s) => s.name === a), `${b} before ${a} in SECTIONS`); n++; }
  // the last line of a part run is not "E2E OK", and a part log is not a passed full run
  const line = partOkLine({ ...parsePartScope('only:page-checklist'), ...pc });
  assert.ok(line !== 'E2E OK' && /^E2E PART OK \(only: page-checklist \+ site-builds before them\) — not a gate$/.test(line), line); n++;
  assert.ok(!passedFullLog(`x\n${line}\nE2E SCOPE only:page-checklist · ran 2: site-builds page-checklist · skipped 1: x · total 3.0 min\n`), 'a part log is not a full run'); n++;
  // record refuses a part run and leaves the state file as it was (exit not 0, file bytes the same)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-scope-part-')), st = path.join(dir, 'state.json');
  const before = JSON.stringify({ fullAt: '2026-12-13T00:00:00.000Z', fullCommit: 'a'.repeat(40), scopedSince: 1 }) + '\n';
  fs.writeFileSync(st, before);
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: SITE, encoding: 'utf8' }).trim();
  for (const x of ['only:source,scope-rules', 'only:site;tools:crop-image']) {
    let code = 0, err = '';
    try { execFileSync(process.execPath, [path.join(SITE, 'tests/scope.mjs'), 'record', '--state', st, '--scope', x, '--commit', head], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { code = e.status; err = String(e.stderr); }
    assert.ok(code !== 0 && /is a part run \(only:\), not a gate; nothing recorded/.test(err), `record --scope ${x}: exit ${code} ${err}`); n++;
    assert.equal(fs.readFileSync(st, 'utf8'), before, `record --scope ${x} changed the state file`); n++;
    assert.ok(!fs.existsSync(st + '.part'), 'no half-written state'); n++;
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
// ---------- 2026-12-19: names only test files outside the e2e read (deploy 122 full: research/mkv-head/, tests/mkv-head.mjs) ----------
{ const REPO = path.join(SITE, '..', '..', '..'), W = 'bets/webtools/';
  const { TESTS_DIR_READERS } = await import('./scope.mjs');
  const repoRead = (p) => { try { return fs.readFileSync(path.join(REPO, p), 'utf8'); } catch { return null; } };
  const oc = (over = {}) => ctx({ headRepoText: (p) => (over.repo && p.startsWith(W) && p.slice(W.length) in over.repo ? over.repo[p.slice(W.length)] : repoRead(p)),
    headText: (p) => (over.site && p in over.site ? over.site[p] : read(p)), headFiles: [...files, ...Object.keys(over.site || {}).filter((f) => !files.includes(f))] });
  const one = (p, over) => scopeOf([{ path: S(p) }], oc(over));
  // deploy-stats.py: after-deploy.sh (a deploy script) names it, yet it only rewrites DEPLOYS.md (a record) -> nothing;
  // its test file, read by checks.sh only -> nothing; after-deploy.sh itself stays full
  assert.ok(/deploy-stats\.py/.test(repoRead(W + 'after-deploy.sh') || ''), 'after-deploy.sh runs deploy-stats.py'); n++;
  assert.equal(scopeOf([{ path: W + 'deploy-stats.py' }], oc()).scope, 'pages', 'deploy-stats.py: a record script'); n++;
  assert.equal(scopeOf([{ path: W + 'deploy-stats.test.py' }], oc()).scope, 'pages', 'deploy-stats.test.py: read by checks.sh only'); n++;
  assert.equal(scopeOf([{ path: W + 'after-deploy.sh' }], oc()).scope, 'full', 'after-deploy.sh: a deploy script'); n++;
  const F = 'mkv-head';
  assert.ok(!TOOLS.some((t) => t.id === F) && !files.includes(`content/en/guides/${F}.md`) && files.includes(`research/${F}/SOURCES.md`) && files.includes(`tests/${F}.mjs`), `${F}: a research folder of no tool and no guide, with a Node test`); n++;
  assert.ok(!new RegExp(`${F}\\.mjs|research/${F}`).test(E2E), `tests/e2e.cjs does not name tests/${F}.mjs or research/${F}`); n++;
  // narrowed: a file of the folder -> pages or nothing (the smallest scope either way); the Node test -> nothing
  const r1 = one(`research/${F}/SOURCES.md`); assert.equal(r1.scope, 'pages', JSON.stringify(r1.why)); assert.ok(['pages', 'none'].includes(r1.why[0][1]), JSON.stringify(r1.why)); n++;
  const r2 = one(`research/${F}/engine/${F}.js`); assert.equal(r2.why[0][1], 'none', JSON.stringify(r2.why)); n++;
  const r3 = one(`tests/${F}.mjs`); assert.equal(r3.why[0][1], 'none', JSON.stringify(r3.why)); n++;
  // a Node test that only checks.sh runs (not a gate of deploy.sh) -> nothing
  assert.ok(!/measured-dates\.test/.test(E2E) && /measured-dates\.test\.mjs/.test(repoRead(W + 'checks.sh') || ''), 'measured-dates.test.mjs: run by checks.sh, not by the e2e'); n++;
  assert.equal(one('tests/measured-dates.test.mjs').why[0][1], 'none', 'a test only checks.sh runs: nothing'); n++;
  // still full (if any of these went wrong, a change the deploy route or the e2e reads would run a smaller scope):
  // the deploy route runs the test (directly, or the test reaches the folder)
  const viaDeploy = { repo: { 'deploy.sh': (repoRead(W + 'deploy.sh') || '') + `\nnode tests/${F}.mjs\n` } };
  assert.equal(one(`tests/${F}.mjs`, viaDeploy).scope, 'full', 'a test deploy.sh runs: full'); n++;
  assert.equal(one(`research/${F}/engine/${F}.js`, viaDeploy).scope, 'full', 'a folder a test deploy.sh runs reads: full'); n++;
  assert.equal(one('tests/live-console.cjs').scope, 'full', 'tests/live-console.cjs (deploy.sh stage f): full'); n++;
  // build.mjs or src/ names the folder; e2e.cjs names the test outside a section; a research script of another folder names it
  assert.equal(one(`research/${F}/engine/${F}.js`, { site: { 'build.mjs': read('build.mjs') + `\nconst ZQ = 'research/${F}/engine';\n` } }).scope, 'full', 'named by build.mjs: full'); n++;
  assert.equal(one(`research/${F}/engine/${F}.js`, { site: { 'src/zq-reads.js': `import('../research/${F}/engine/${F}.js');\n` } }).scope, 'full', 'named by src/: full'); n++;
  assert.equal(one(`tests/${F}.mjs`, { site: { 'tests/e2e.cjs': E2E + `\nconst ZQ = '${F}.mjs';\n` } }).scope, 'full', 'named by e2e.cjs outside a section: full'); n++;
  assert.equal(one(`research/${F}/engine/${F}.js`, { site: { 'tests/e2e.cjs': E2E + `\nconst ZQ = '${F}.mjs';\n` } }).scope, 'full', 'the folder, read by a test e2e.cjs names outside a section: full'); n++;
  assert.equal(one(`research/${F}/engine/${F}.js`, { site: { 'research/site-measurements/zq-reads.py': `X = 'research/${F}/engine'\n` } }).scope, 'full', 'named by a research script of another folder: full (unknown)'); n++;
  // a test a section runs keeps that section's scope (the rule looks again only at a full result)
  assert.equal(one('tests/word-changes.mjs').scope, T('word-tracked-changes-to-excel'), 'a test the e2e runs: its section\'s tools, as before'); n++;
  // the readers of the tests folder (readdir, a walk) run only in '@pages' sections or in none, and the list holds each one found
  for (const f of TESTS_DIR_READERS) { assert.ok(files.includes('tests/' + f), `TESTS_DIR_READERS: tests/${f} is there`); assert.equal(one('tests/' + f).scope, 'pages', `tests/${f} reads the tests folder: it must run in '@pages' sections or in none`); n++; }
  const found = files.filter((f) => /^tests\/[^/]+\.(m?js|cjs)$/.test(f) && !/^tests\/scope/.test(f) && /readdirSync\((?:here|__dirname|HERE)\b|readdirSync\(path\.join\(\w+, 'tests'\)\)/.test(read(f) || '')).map((f) => f.slice(6));
  assert.deepEqual(found.filter((f) => !TESTS_DIR_READERS.includes(f)), [], 'tests that read the tests folder, missing from TESTS_DIR_READERS (tests/scope.mjs)'); n++;
  // ---- 2026-12-20 (review of this rule): reads a name search cannot see keep full ----
  const { GLUED_READS, READDIR_UNKNOWN, gluedReads, isGlued, readdirsOf, dirOf } = await import('./scope.mjs');
  const PNG = read('tests/png-e2e.cjs'), PNG_T = T('compress-image');
  assert.ok(/png-e2e\.cjs/.test(E2E) && one('tests/png-e2e.cjs').scope !== 'full', 'tests/png-e2e.cjs: run by an e2e section'); n++;
  const notNarrow = (p, site, label) => { const r = one(p, { site }); assert.ok(!['pages', 'none'].includes(r.scope) && !['pages', 'none'].includes(r.why[0][1]), `${label}: ${JSON.stringify(r)}`); n++; };
  // (a) the same name without its extension in a require/import, or in another case (this Mac's disk does not tell them apart)
  notNarrow('tests/zq-y.js', { 'tests/zq-y.js': '1', 'tests/png-e2e.cjs': PNG + "\nrequire('./zq-y');\n" }, 'require without .js');
  notNarrow('tests/zq-d.json', { 'tests/zq-d.json': '{}', 'tests/png-e2e.cjs': PNG + "\nrequire('./zq-d');\n" }, 'require without .json');
  notNarrow('tests/zq-m.mjs', { 'tests/zq-m.mjs': '1', 'tests/png-e2e.cjs': PNG + "\nawait import('./zq-m');\n" }, 'import() without .mjs');
  notNarrow('tests/zq-x.cjs', { 'tests/zq-x.cjs': '1', 'tests/png-e2e.cjs': PNG + "\nrequire('./ZQ-X.cjs');\n" }, 'another case');
  notNarrow(`research/${F}/engine/${F}.js`, { 'tests/png-e2e.cjs': PNG + `\nrequire('../RESEARCH/${F.toUpperCase()}/engine/${F}.js');\n` }, 'a research folder in another case');
  // and only those: a longer name that starts the same is another file (tests/zq-a-b.cjs is not tests/zq-a.cjs)
  assert.equal(one('tests/zq-a.cjs', { site: { 'tests/zq-a.cjs': '1', 'tests/png-e2e.cjs': PNG + "\nrequire('./zq-a-b');\n" } }).why[0][1], 'none', 'zq-a-b is not zq-a'); n++;
  // (b) a read by a name put together: in a test a section runs, or in e2e.cjs -> full while it is not in GLUED_READS
  notNarrow('tests/zq-x.cjs', { 'tests/zq-x.cjs': '1', 'tests/png-e2e.cjs': PNG + "\nconst k = 'x'; require('./zq-' + k + '.cjs');\n" }, 'glued by +');
  notNarrow('tests/zq-x.cjs', { 'tests/zq-x.cjs': '1', 'tests/png-e2e.cjs': PNG + "\nconst k = 'x'; require(`./zq-${k}.cjs`);\n" }, 'glued by a template');
  notNarrow('tests/zq-x.cjs', { 'tests/zq-x.cjs': '1', 'tests/png-e2e.cjs': PNG + "\nrequire(require('path').join(__dirname, ['zq', 'x'].join('-') + '.cjs'));\n" }, 'glued by join');
  notNarrow('tests/zq-x.cjs', { 'tests/zq-x.cjs': '1', 'tests/png-e2e.cjs': PNG + "\nconst nm = './zq-' + 'x.cjs';\nrequire(nm);\n" }, 'glued into a variable');
  notNarrow('tests/zq-x.cjs', { 'tests/zq-x.cjs': '1', 'tests/e2e.cjs': E2E + "\nrequire('./zq-' + 'x.cjs');\n" }, 'glued in e2e.cjs');
  notNarrow(`research/${F}/engine/${F}.js`, { 'tests/png-e2e.cjs': PNG + "\nconst k = 'mkv'; require(`../research/${k}-head/engine/x.js`);\n" }, 'a research folder, glued');
  // a listed file whose glued reads may reach the name -> full (head-text.mjs reads content/en/<id>.md)
  assert.ok(GLUED_READS['head-text.mjs'].may.test('content/en/zq.md') && !GLUED_READS['head-text.mjs'].may.test('tests/zq.cjs'), 'GLUED_READS may'); n++;
  // what counts as glued: a string piece joined with no '/' between; whole names joined by '/' are seen by the name search
  for (const x of ["'./zq-' + k", "k + '.cjs'", '`./${n}.cjs`', '`zq-${n}`', "['zq', 'x'].join('-')", "['zq', 'x'].join('')", "base + \"pdf-pages.js\""]) { assert.ok(isGlued(x), 'glued: ' + x); n++; }
  for (const x of ["DIR + '/' + f", "path.join(ROOT, 'tests', 'zq.cjs')", '`${ROOT}/tests/zq.cjs`', "parts.join('/')", "__dirname + '/zq.json'", "'./zq.cjs'"]) { assert.ok(!isGlued(x), 'not glued: ' + x); n++; }
  // the list holds exactly the glued reads there are now (it only shrinks: a new one fails here until it is listed with
  // what it may read and why, and outsideE2E keeps full meanwhile)
  const scripts = files.filter((f) => /^tests\/.*\.(m?js|cjs)$/.test(f) && !/^tests\/scope(\.test)?\.mjs$/.test(f));
  const glued = Object.fromEntries(scripts.map((f) => [f.slice(6), gluedReads(read(f)).length]).filter(([, k]) => k));
  assert.deepEqual(Object.keys(glued).filter((f) => !(f in GLUED_READS)), [], 'reads by a name put together in tests/, not in GLUED_READS (tests/scope.mjs): ' + JSON.stringify(Object.keys(glued).filter((f) => !(f in GLUED_READS)).map((f) => [f, gluedReads(read('tests/' + f))]))); n++;
  for (const [f, e] of Object.entries(GLUED_READS)) { assert.equal(glued[f] || 0, e.n, `GLUED_READS['${f}'].n: the file holds ${glued[f] || 0} glued reads`); assert.ok(e.why && (e.may === null || e.may instanceof RegExp), f); n++; }
  // P3: a folder read follows the names of the file (DIR, TESTS, path.join(ROOT, 'tests')) to the folder it names
  const H0 = "const path = require('path'), fs = require('fs');\nconst ROOT = path.join(__dirname, '..'), TESTS = path.join(ROOT, 'tests');\nconst HERE = path.dirname(fileURLToPath(import.meta.url));\nconst DIR = __dirname;\n";
  for (const a of ['DIR', 'TESTS', "path.join(ROOT, 'tests'), { withFileTypes: true }", '__dirname', 'HERE', "path.resolve(ROOT, 'tests')", "process.env.ZQ || DIR"]) {
    assert.deepEqual(readdirsOf(H0 + `fs.readdirSync(${a});\n`, 'tests/zq.cjs').map((r) => r.dir), ['tests'], 'readdirSync(' + a + ')'); n++;
  }
  assert.equal(dirOf("path.join(ROOT, '../fixtures/x')", H0, 'tests/zq.cjs'), '../fixtures/x'); assert.equal(dirOf('os.tmpdir()', H0, 'tests/zq.cjs'), 'TMP'); assert.equal(dirOf('dir', H0, 'tests/zq.cjs'), null); n++;
  notNarrow('tests/zq-c.cjs', { 'tests/zq-c.cjs': '1', 'tests/png-e2e.cjs': PNG + "\nrequire('fs').readdirSync(__dirname).forEach((f) => f);\n" }, 'a section test reads the tests folder');
  notNarrow('tests/zq-c.cjs', { 'tests/zq-c.cjs': '1', 'tests/png-e2e.cjs': PNG + "\nconst DIR = __dirname; require('fs').readdirSync(DIR);\n" }, 'reads it through a name');
  notNarrow('tests/zq-c.cjs', { 'tests/zq-c.cjs': '1', 'tests/png-e2e.cjs': PNG + "\nconst TESTS = require('path').join(__dirname, '..', 'tests'); require('fs').readdirSync(TESTS, { withFileTypes: true });\n" }, 'reads it by path.join');
  notNarrow('tests/zq-c.cjs', { 'tests/zq-c.cjs': '1', 'tests/png-e2e.cjs': PNG + "\nconst q = (d) => require('fs').readdirSync(d);\n" }, 'a folder read it cannot follow');
  // every folder read in tests/: the tests folder only by TESTS_DIR_READERS; one it cannot follow only by READDIR_UNKNOWN (exactly)
  const dirs = scripts.flatMap((f) => readdirsOf(read(f), f).map((r) => [f.slice(6), r]));
  assert.deepEqual([...new Set(dirs.filter(([f, r]) => r.dir === 'tests' && !TESTS_DIR_READERS.includes(f)).map(([f]) => f))], [], 'tests that read the tests folder (followed names), missing from TESTS_DIR_READERS'); n++;
  const unk = [...new Set(dirs.filter(([f, r]) => r.dir === null && !TESTS_DIR_READERS.includes(f)).map(([f]) => f))].sort();
  assert.deepEqual(unk, Object.keys(READDIR_UNKNOWN).sort(), 'folder reads in tests/ it cannot follow == READDIR_UNKNOWN (list a new one with what it reads; take away one that is gone)'); n++;
  assert.ok(dirs.filter(([f, r]) => r.dir === 'tests').length >= 3, 'the followed names find the readers there are (harness.test, run-maker.test, tool-tests)'); n++;
  // the real narrowing stays
  assert.equal(one(`tests/${F}.mjs`).why[0][1], 'none', `tests/${F}.mjs stays narrowed`); n++;
}
{ // decide writes one JSON line per decision beside the state file (decide-log.jsonl, read by bets/webtools/deploy-stats.py)
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-decide-log-')), st = path.join(d, 'e2e-state.json'), dt = path.join(d, 'DEPLOY.txt');
  fs.writeFileSync(dt, 'url https://example.invalid\n');
  const run = (...extra) => execFileSync(process.execPath, [path.join(SITE, 'tests/scope.mjs'), 'decide', '--deploy-txt', dt, '--head', 'HEAD', '--state', st, ...extra], { encoding: 'utf8' });
  assert.ok(/^full\tE2E_SCOPE=full asked$/m.test(run('--force', 'full'))); assert.ok(/^full\tno "last deploy:" line in DEPLOY\.txt$/m.test(run()));
  const got = fs.readFileSync(path.join(d, 'decide-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(got.map((e) => [e.head, e.base, e.scope, e.why, e.fulls]), [['HEAD', null, 'full', 'E2E_SCOPE=full asked', []], ['HEAD', null, 'full', 'no "last deploy:" line in DEPLOY.txt', []]]);
  assert.ok(got.every((e) => !Number.isNaN(Date.parse(e.at))), 'each line has its time'); n++;
  fs.rmSync(d, { recursive: true, force: true });
}

// ---------- 2026-12-20: where a function of e2e.cjs ends; a tool's TOOL_TESTS line and a data constant by their readers ----------
// (deploys of 2026-12-10 to 12-19: e2e.cjs was a full file in 10 of 31, by a TOOL_TESTS line of an existing tool in 6 of 60
// commits and by TOC_WIDE in 2; and the run loop, catch and finally after the section table counted as page-checklist)
{ const el = E2E.split('\n'), fns = functionsOf(E2E), secs = sectionsOf(E2E), ids = TOOLS.map((t) => t.id);
  const fn = (name) => fns.find((f) => f.name === name);
  const table = el.findIndex((l) => l.includes('// SECTIONS-BEGIN')) + 1, tableEnd = el.findIndex((l) => l.includes('// SECTIONS-END')) + 1;
  const e2eCtx = (head, base = E2E) => ctx({ headText: (p) => (p === 'tests/e2e.cjs' ? head : read(p)), baseText: (p) => (p === 'tests/e2e.cjs' ? base : read(p)) });
  const sc1 = (h, head = E2E, base = E2E) => scopeOf([{ path: S('tests/e2e.cjs'), hunks: [h] }], e2eCtx(head, base)).scope;
  const swap = (text, ln, line) => { const l = text.split('\n'); l[ln - 1] = line; return l.join('\n'); };
  // the brackets of every script of the site pair up (the reader is the one the rules trust), and of no broken copy
  assert.ok(bracketsOf(E2E).ok, 'tests/e2e.cjs: brackets matched'); n++;
  for (const f of files.filter((x) => /^(tests|src)\/.*\.(m?js|cjs)$/.test(x) || x === 'build.mjs')) { assert.ok(bracketsOf(read(f) || '').ok, `${f}: brackets matched`); }
  n++;
  for (const bad of ['f({)', 'a = "x', 'x = `a${b`', 'if (a) { /* x', 'a = /[/', 'f(]']) { assert.equal(bracketsOf(bad).ok, false, `not matched: ${bad}`); n++; }
  for (const good of ['a = b / c / d; e(/[)]/g)', 'x = `a${ {a: 1}.a }b`', "s = '{' + \"}\" // }", 'return /}/.test(x)', 'y = 0.9 / 1024 / (2)']) { assert.ok(bracketsOf(good).ok, `matched: ${good}`); n++; }
  // one-line functions hold no line below; a wrapped run ends at its own }, not at the next function; no range passes the table
  assert.ok(fns.every((f) => !f.unknown), 'every function of e2e.cjs: its end is sure ' + fns.filter((f) => f.unknown).map((f) => f.name)); n++;
  assert.equal(fn('runsTool').end, fn('runsTool').start, 'runsTool is one line'); n++;
  assert.ok(fn('errorAndListChecks').end < fn('koPagesChecks').start && fn('koPagesChecks').end < fn('pageChecklistChecks').start && fn('pageChecklistChecks').end < fn('scopeRuleChecks').start, 'the wrapped runs end where their bodies close'); n++;
  assert.ok(fns.every((f) => f.start > table || f.end < table), 'no function runs over the section table'); n++;
  assert.ok(fns.every((f) => f.end === f.start || el[f.end - 1].trim().startsWith('}')), 'every multi-line function ends on a line starting with }'); n++;
  // lines after the table (the run loop, catch, finally) are in no section: a change there is full (before: pages)
  const fin = el.findIndex((l, k) => k > tableEnd && /^\s*\} finally \{/.test(l)) + 1;
  assert.ok(fin > tableEnd, 'the finally of the run'); n++;
  assert.equal(sc1(hunk(fin + 1)), 'full', 'a line of the finally after the section table: full'); n++;
  assert.equal(sc1(hunk(tableEnd + 2)), 'full', 'a line of the run loop after the table: full'); n++;
  // a line of the koPagesChecks body is that section's, not errors-and-lists' (before: the first function that held it)
  const ko = secs.find((x) => x.fn === 'koPagesChecks'), el1 = secs.find((x) => x.fn === 'errorAndListChecks');
  assert.equal(fnAt({ fns, lines: el }, fn('koPagesChecks').start + 2).name, 'koPagesChecks', 'innermost function'); n++;
  assert.notEqual(sc1(hunk(fn('koPagesChecks').start + 2)), sc1(hunk(fn('errorAndListChecks').start + 2)), `${ko.name} and ${el1.name} apart`); n++;
  // a line inside errorAndListChecks is that section (FORMAT_LABEL: before, runsTool's range held it and it was full)
  { const at = el.findIndex((l, k) => k > fn('errorAndListChecks').start && k < fn('errorAndListChecks').end && /const FORMAT_LABEL = /.test(l)) + 1;
    if (at) { assert.equal(sc1(hunk(at)), 'tools:' + ids.filter((id) => el1.tools.includes(id)).join(','), 'FORMAT_LABEL inside errors-and-lists: that section'); n++; } }
  // a broken copy (a regular expression the reader cannot follow) gives no sure end: the same change is full
  { const ln = fn('zipNameChecks').start + 3, broken = E2E.replace('const TOOL_TESTS = {', 'const TOOL_TESTS = { /* \n');
    assert.equal(functionsOf(broken).some((f) => f.unknown), true, 'broken copy: ends not sure'); n++;
    assert.equal(sc1(hunk(ln + 1), broken, broken), 'full', 'broken copy: a section line is full'); n++; }

  // a TOOL_TESTS line of an existing tool, edited: that tool, plus the tool sections that read the table by name
  const tt = toolTestLinesOf(E2E), [ttLine, ttId] = [...tt.entries()].find(([, id]) => id === 'json-to-excel');
  const ttEdit = (line) => swap(E2E, ttLine, line), orig = el[ttLine - 1];
  const ttEnd = el.findIndex((l, k) => k > ttLine && l === '};') + 1;            // after the table's closing line
  const moreEarly = orig.replace(/early: \[/, "early: ['dev:x.json', ");
  assert.notEqual(moreEarly, orig, 'the json-to-excel line has early files'); n++;
  const r1 = sc1(hunk(ttLine), ttEdit(moreEarly)), p1 = parseScope(r1);
  assert.ok(p1 && !p1.full && p1.tools.join() === ttId, `TOOL_TESTS line of ${ttId} edited: that tool (${r1})`); n++;
  // the named sections: tool sections only, none that the tool runs anyway, and each one that names TOOL_TESTS directly
  // (or toolFiles / toolSetup / hasFlag) in its function body is named or the tool's own
  const named = p1.sections.map((x) => secs.find((y) => y.name === x));
  assert.ok(named.every((x) => x && !x.tools.some((t) => t.startsWith('@')) && !x.tools.includes(ttId)), 'named: other tools\' sections only'); n++;
  const direct = secs.filter((x) => x.fn && !x.tools.some((t) => t.startsWith('@')) && !x.tools.includes(ttId) && fn(x.fn) && /(?<![\w$])(TOOL_TESTS|toolFiles|toolSetup|hasFlag)(?![\w$])/.test(el.slice(fn(x.fn).start, fn(x.fn).end).filter((l) => !/^\s*\/\//.test(l)).join('\n')));
  assert.deepEqual(direct.filter((x) => !p1.sections.includes(x.name)).map((x) => x.name), [], 'every tool section reading the table directly is named'); n++;
  // a section that declares DEV at the top of its own body reads its own DEV, not the table's (crop-image's)
  const crop = secs.find((x) => x.fn === 'cropChecks');
  if (crop && /^\s{4}const .*\bDEV = /m.test(el.slice(fn('cropChecks').start, fn('cropChecks').end).join('\n'))) { assert.ok(!p1.sections.includes(crop.name), 'cropChecks has its own DEV: not named'); n++; }
  // ... but a DEV declared deeper (inside a block of the body) does not hold for the whole body: still named
  { const c0 = fn('cropChecks'), body = el.slice(c0.start, c0.end), k = body.findIndex((l) => /^\s{4}const .*\bDEV = /.test(l));
    if (k >= 0) {
      const l2 = [...el]; l2.splice(c0.start + k, 1, '    if (dev0) {', '      ' + el[c0.start + k].trim(), '    }', "    const dev0 = DEV['crop-image'];");
      const deeper = l2.join('\n'), line2 = deeper.split('\n').findIndex((l) => l === el[ttLine - 1]) + 1;
      const r = parseScope(sc1(hunk(line2), swap(deeper, line2, moreEarly), deeper));
      assert.ok(r && r.sections.includes(crop.name), 'DEV declared in a block, read outside it: named'); n++; } }
  // full-needing look-alikes: the id changed, a call or + in the value, a name as a value, two lines one of which is no entry
  for (const [what, line] of [['another id', orig.replace(`'${ttId}':`, "'json-to-excel-2':")], ['a call', orig.replace(/early: \[/, 'early: [f(), ')],
    ['a + in a value', orig.replace(/early: \['/, "early: ['a' + '")], ['a name as a value', orig.replace(/early: \[/, 'early: [X, ')], ['a template', orig.replace(/early: \['([^']*)'/, 'early: [`$' + '{x}`')]]) {
    assert.equal(sc1(hunk(ttLine), ttEdit(line)), 'full', `TOOL_TESTS line, ${what}: full`); n++;
  }
  { const two = parseScope(scopeOf([{ path: S('tests/e2e.cjs'), hunks: [{ oldStart: ttLine, oldCount: 2, newStart: ttLine, newCount: 2 }] }], e2eCtx(swap(swap(E2E, ttLine, moreEarly), ttLine + 1, el[ttLine].replace(/\}, *$/, ", flags: ['x'] },")))).scope);
    if (tt.has(ttLine + 1)) { assert.ok(two && two.tools.length === 2 && two.tools.includes(ttId) && two.tools.includes(tt.get(ttLine + 1)), 'two entries in one hunk: both tools'); n++; } }
  assert.equal(sc1({ oldStart: ttLine, oldCount: 1, newStart: ttLine, newCount: 2 }, (() => { const l = [...el]; l[ttLine - 1] = moreEarly; l.splice(ttLine, 0, '  // a comment line'); return l.join('\n'); })()), 'full', 'an entry and one more line: full'); n++;
  // a tool section of another tool that starts reading the table (directly, or through a helper outside the sections): named
  { const z = fn('zipNameChecks'), zs = secs.find((x) => x.fn === 'zipNameChecks');
    const l = [...el]; l.splice(z.start, 0, "    const zqTT = TOOL_TESTS['fix-zip-file-names'];");
    const t2 = l.join('\n'), ln2 = ttLine < z.start ? ttLine : ttLine + 1;
    const r = parseScope(sc1(hunk(ln2), swap(t2, ln2, moreEarly), t2));
    assert.ok(r && r.sections.includes(zs.name), `${zs.name} reads TOOL_TESTS: named (${r && r.sections})`); n++;
    // through a helper: a new top-level helper reads it, the section calls the helper
    const l3 = [...el]; l3.splice(z.start, 0, '    const zq = zqHelper();'); l3.splice(ttEnd, 0, "const zqHelper = () => TOOL_TESTS['fix-zip-file-names'];");
    const t3 = l3.join('\n'), ln3 = t3.split('\n').findIndex((x) => x === orig) + 1;
    const r3 = parseScope(sc1(hunk(ln3), swap(t3, ln3, moreEarly), t3));
    assert.ok(r3 && r3.sections.includes(zs.name), 'through a helper declared outside the sections: named'); n++;
    // through a value written outside the sections (MAP[id] = TOOL_TESTS[id] in a loop at the top)
    const l4 = [...el]; l4.splice(z.start, 0, "    const zq = ZQ_MAP['fix-zip-file-names'];"); l4.splice(ttEnd, 0, 'const ZQ_MAP = {};', 'for (const [id, t] of Object.entries(TOOL_TESTS)) {', '  ZQ_MAP[id] = t.early;', '}');
    const t4 = l4.join('\n'), ln4 = t4.split('\n').findIndex((x) => x === orig) + 1;
    const r4 = parseScope(sc1(hunk(ln4), swap(t4, ln4, moreEarly), t4));
    assert.ok(r4 && r4.sections.includes(zs.name), 'through a map filled in a loop over the table: named'); n++; }
  // build.mjs or a src script that names TOOL_TESTS: full
  { const c = ctx({ headText: (p) => (p === 'tests/e2e.cjs' ? ttEdit(moreEarly) : p === 'build.mjs' ? read(p) + '\nconst x = "TOOL_TESTS";\n' : read(p)), baseText: read });
    assert.equal(scopeOf([{ path: S('tests/e2e.cjs'), hunks: [hunk(ttLine)] }], c).scope, 'full', 'build.mjs names TOOL_TESTS: full'); n++; }
  // a data constant at the top that only '@pages' sections read (TOC_WIDE): pages
  const tw = el.findIndex((l) => /^const TOC_WIDE = \[/.test(l)) + 1;
  if (tw) {
    const twEdit = el[tw - 1].replace("['", "['/en/x/', '");
    assert.equal(sc1(hunk(tw), swap(E2E, tw, twEdit)), 'pages', 'TOC_WIDE edited: its readers (pages)'); n++;
    readersOf(['TOC_WIDE'], { sections: secs, fns, lines: el, toolTests: tt, text: E2E }, ctx()).secs.forEach((x) => assert.ok(x.tools.includes('@pages'), `TOC_WIDE read by ${x.name}`)); n++;
    // look-alikes: written again later, a call in the value, read by an '@all' section, read by a tool section (named)
    const again = (() => { const l = [...el]; l[tw - 1] = twEdit.replace('const ', 'let '); l.splice(tw, 0, "TOC_WIDE = ['/en/y/'];"); return l.join('\n'); })();
    assert.equal(sc1(hunk(tw), again, (() => { const l = [...el]; l[tw - 1] = l[tw - 1].replace('const ', 'let '); l.splice(tw, 0, "TOC_WIDE = ['/en/y/'];"); return l.join('\n'); })()), 'full', 'a constant written again (let, assigned): full'); n++;
    assert.equal(sc1(hunk(tw), swap(E2E, tw, el[tw - 1].replace("['", "[f(), '"))), 'full', 'a call in the value: full'); n++;
    { const l = [...el]; l.splice(tw, 0, "TOC_WIDE[0] = '/en/y/';"); const t = l.join('\n');
      assert.equal(sc1(hunk(tw), swap(t, tw, twEdit), t), 'full', 'a constant whose item is assigned later: full'); n++; }
    const r2 = fn('optionsOfflineChecks'), withAll = (() => { const l = [...el]; l.splice(r2.start, 0, '    const zqW = TOC_WIDE.length;'); return l.join('\n'); })();
    assert.equal(sc1(hunk(tw), swap(withAll, tw, twEdit), withAll), 'full', "read by an '@all' section: full (its per-tool runs are the scope's tools)"); n++;
    const z = fn('zipNameChecks'), zs = secs.find((x) => x.fn === 'zipNameChecks'), withTool = (() => { const l = [...el]; l.splice(z.start, 0, '    const zqW = TOC_WIDE.length;'); return l.join('\n'); })();
    assert.equal(sc1(hunk(tw), swap(withTool, tw, twEdit), withTool), `pages;sections:${zs.name}`, 'read by a tool section: pages and that section'); n++;
  }
}
console.log(`scope rules: ${n} cases ok`);
