// Unit tests of tests/scope.mjs: changed files -> E2E_SCOPE. Reads this checkout's tools.mjs and tests/e2e.cjs (the
// line rules are checked against their real layout). Run: node tests/scope.test.mjs (exit 0 = all cases hold)
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SITE, scopeOf, sectionsOf, functionsOf, toolBlocksOf, hunksOf, lastDeployCommit, escalate, nextState, fromGit, parseScope, picks, researchRuleOf, toolsPartsOf, NEW_TOOL_SECTIONS, COMING_SECTIONS, insertedRuns, runsNameNew, newCssSelectors, selectorNames, affectedLine, fullRunAge, versionsChanged, passedFullLog, weightsOf, weightsScope, toolTestLinesOf, cssChangedRules, selectorDataTools } from './scope.mjs';

const { TOOLS } = await import(path.join(SITE, 'tools.mjs'));
const read = (p) => { try { return fs.readFileSync(path.join(SITE, p), 'utf8'); } catch { return null; } };
const files = execFileSync('git', ['ls-files'], { cwd: SITE, encoding: 'utf8' }).split('\n').filter(Boolean);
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
// found here as scope.mjs finds them, so the cases follow the tools of this checkout
const entryOf = (id) => toolBlocksOf(TM).filter((b) => b.id === id).map((b) => TM.split('\n').slice(b.start - 1, b.end).join('\n')).join('');
const TIFF_TAKERS = TOOLS.filter((t) => t.id !== 'tiff-to-pdf' && /(^|[^A-Za-z0-9.+\/_-])image\/tiff($|[^A-Za-z0-9.+\/_-])/.test((read(`src/tools/${t.id}.js`) || '') + entryOf(t.id))).map((t) => t.id);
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
  // no tool's and imported by none, or named by a test outside the folder: full
  const stray = 'tests/hostile-seeds/stray.mjs';
  assert.equal(sc([S(stray)], { headFiles: [...files, stray], headText: (p) => (p === stray ? 'export const a = 1;\n' : read(p)) }), 'full', 'a seed file of no tool, imported by none: full'); n++;
  assert.equal(sc([S('tests/hostile-seeds/crop-image.mjs')], { headText: (p) => (p === 'tests/crop.mjs' ? read(p) + "\nimport './hostile-seeds/crop-image.mjs';\n" : read(p)) }), 'full', 'a seed file a test outside the folder imports: full'); n++;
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
  assert.equal(sc(['bets/webtools/fixtures/public-samples/xlsx-external-links/a.xlsx']), T('find-external-links-in-excel'), 'public samples named on the tool\'s TOOL_TESTS line (indep) and read by its tests'); n++;
  assert.equal(sc([S('tests/zpl-viewer.mjs')]), T('zpl-viewer'), 'tests/zpl-viewer.mjs (hostile-seeds/zpl-viewer.mjs on its TOOL_TESTS line)'); n++;
  // not narrowed: a read at the top outside TOOL_TESTS, a line with two entries, a line of an id that is no tool
  const zi = el.findIndex((l) => l.startsWith("  'fix-zip-file-names': {"));
  const e2eWith = (f) => ({ headText: (p) => (p === 'tests/e2e.cjs' ? f([...el]).join('\n') : read(p)) });
  assert.equal(sc(['bets/webtools/improve/data/zq-top/a.bin'], e2eWith((l) => { l.splice(9, 0, "const ZQ = path.join(ROOT, '../improve/data/zq-top');"); return l; })), 'full', 'a data folder read at the top of e2e.cjs (not on a TOOL_TESTS line): full'); n++;
  assert.equal(sc(['bets/webtools/improve/data/2026-11-30-zip-names/dev/z01.zip'], e2eWith((l) => { l[zi] += " 'crop-image': { dev: 'x' },"; return l; })), 'full', 'a TOOL_TESTS line with a second entry: full'); n++;
  assert.equal(sc(['bets/webtools/improve/data/2026-11-30-zip-names/dev/z01.zip'], { ids: ids.filter((x) => x !== 'fix-zip-file-names') }), 'full', 'a TOOL_TESTS line of an id that is no tool: full'); n++;
  // style.css: [data-tool=<id>] -> that tool, also for a changed rule
  const CSS = read('src/style.css'), cssCtx = (base, head, over = {}) => ({ baseText: (p) => (p === 'src/style.css' ? base : read(p)), headText: (p) => (p === 'src/style.css' ? head : over[p] !== undefined ? over[p] : read(p)) });
  const css = (head, base = CSS, over) => sc([S('src/style.css')], cssCtx(base, head, over));
  assert.ok(CSS.includes('[data-tool=split-pdf] { --o: 94px; }') && CSS.includes('.zv-view { margin: 12px 0 0; min-width: 0; }'), 'the rules used below are in style.css'); n++;
  assert.equal(css(CSS + '\n[data-tool=zpl-viewer] .zq-a { margin: 0; }\n@media (max-width: 400px) { [data-tool="zpl-viewer"] { --o: 1px; } }\n'), T('zpl-viewer'), 'new [data-tool=…] rules'); n++;
  assert.equal(css(CSS.replace('[data-tool=split-pdf] { --o: 94px; }', '[data-tool=split-pdf] { --o: 95px; }')), T('split-pdf'), 'a [data-tool=…] value changed'); n++;
  assert.equal(css(CSS.replace('[data-tool=split-pdf] { --o: 94px; }\n', '')), T('split-pdf'), 'a [data-tool=…] rule taken out'); n++;
  assert.equal(css(CSS.replace('.zv-view { margin: 12px 0 0; min-width: 0; }', '.zv-view { margin: 10px 0 0; min-width: 0; }')), T('zpl-viewer'), 'a rule of a prefix only one tool writes, changed'); n++;
  assert.equal(css(CSS.replace('[data-tool=split-pdf] { --o: 94px; }', '[data-tool=split-pdf] { --o: 95px; }').replace(/(\.brand \{[^}]*)\}/, '$1 color: red; }')), 'full', 'a [data-tool=…] change and a shared rule changed: full'); n++;
  assert.equal(css(CSS + '\n[data-tool=split-pdf], .options { margin: 0; }\n'), 'full', 'a shared selector in the same rule: full'); n++;
  assert.equal(css(CSS + '\n:not([data-tool=split-pdf]) { margin: 0; }\n'), 'full', '[data-tool] inside :not(): full'); n++;
  assert.equal(css(CSS + '\n[data-tool^=split] { margin: 0; }\n'), 'full', '[data-tool^=…] (not =): full'); n++;
  assert.equal(css(CSS + '\n[data-tool=split-pdf] { margin: 0; }\n', CSS, { 'src/common.js': read('src/common.js') + "\nel.dataset.tool = 'split-pdf';\n" }), 'full', 'a script also writes data-tool: full'); n++;
  assert.equal(css(CSS + '\n.zq-lib { margin: 2px; }\n', CSS + '\n.zq-lib { margin: 1px; }\n'), 'full', 'a changed rule whose name no file of the site writes (a library may): full'); n++;
  assert.equal(css(CSS + '\n.zq-lib { margin: 2px; }\n'), 'pages', 'a new rule whose name nothing writes: as before (no page carries it)'); n++;
  assert.equal(css(CSS + '\n@keyframes zq { from { opacity: 0; } }\n', CSS + '\n@keyframes zq { from { opacity: 1; } }\n'), 'full', 'a changed @keyframes: full'); n++;
  { const a = '[data-tool=split-pdf] { --o: 94px; }', b = '[data-tool=compress-pdf] { --o: 240px; }';
    // the rule that moved changes its order against every rule it passed: only on the elements it matches
    const got = parseScope(css(CSS.replace(a, '\u0000').replace(b, a).replace('\u0000', b)));
    assert.ok(got && !got.full && got.tools.length === 1 && ['split-pdf', 'compress-pdf'].includes(got.tools[0]), 'two [data-tool=…] rules swapped: the one that moved'); n++;
    assert.equal(css(CSS.replace(a, '\u0000').replace(/(\.brand \{[^}]*\})/, a + '\n$1').replace('\u0000', '')), T('split-pdf'), 'a [data-tool=…] rule moved before a shared rule'); n++; }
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
console.log(`scope rules: ${n} cases ok`);
