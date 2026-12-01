// Unit tests of tests/scope.mjs: changed files -> E2E_SCOPE. Reads this checkout's tools.mjs and tests/e2e.cjs (the
// line rules are checked against their real layout). Run: node tests/scope.test.mjs (exit 0 = all cases hold)
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SITE, scopeOf, sectionsOf, functionsOf, toolBlocksOf, hunksOf, lastDeployCommit, escalate, nextState, fromGit, parseScope, picks, researchRuleOf, toolsPartsOf, NEW_TOOL_SECTIONS, COMING_SECTIONS } from './scope.mjs';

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
  ['src/style.css', [S('src/style.css')], 'full'],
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
  ['improve/data folder read at the top of e2e.cjs', ['bets/webtools/improve/data/2026-11-30-zip-names/dev/z01.zip'], 'full'],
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
  assert.equal(sc('bets/webtools/fixtures/public-samples/ics/a.ics'), T('ics-to-csv'), 'ICS public samples: tests/icalendar.mjs (ics-node)'); n++;
  assert.equal(sc('bets/webtools/fixtures/public-samples/vcard/a.vcf'), T('vcf-to-excel'), 'vCard public samples: tests/vcard.mjs (vcf-node)'); n++;
  assert.equal(sc('bets/webtools/fixtures/public-samples/motion-photo/a.jpg'), 'pages', 'a public sample folder no test reads'); n++;
  // HEIC samples: the heic section, and tests/heic-chrome.cjs, which no test runs (Google Chrome, by hand)
  assert.equal(sc('bets/webtools/fixtures/public-samples/heic/a.heic'), T(...sectionsOf(E2E).find((x) => x.name === 'heic').tools), 'HEIC public samples'); n++;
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
    // a new tool (the base without TIFF to PDF's entry): its sections + the lists over every tool (32nd deploy)
    ['a new tool', edit((l) => { const r = l.findIndex((x) => x.startsWith("  'tiff-to-pdf': {")); if (r >= 0) l.splice(r, 1); l.splice(tiff.start - 1, tiff.end - tiff.start + 1); }), 'tools:tiff-to-pdf;sections:errors-and-lists'],
    ['a removed tool', TM, 'full', edit((l) => { l.splice(tiff.start - 1, tiff.end - tiff.start + 1); })],
    ['two tools swapped', edit((l) => { const a = l.slice(zip.start - 1, zip.end), b = l.slice(crop.start - 1, crop.end); l.splice(zip.start - 1, a.length, ...b); l.splice(crop.start - 1, b.length, ...a); }), 'full'],
    // GROUPS coming names only (37th deploy: a name with &): the sections that read them all run in every scope
    ['coming names only', edit((l) => { l[gl] = l[gl].replace(/coming: \[[^\]]*\]/, "coming: ['A & B']"); }), 'pages'],
    ['a group\'s near list', edit((l) => { l[gl] = l[gl].replace(/near: \[[^\]]*\]/, 'near: []'); }), 'full'],
    ['UI strings', edit((l) => { l[ui + 3] += ' '; }), 'full'],
    ['a whole-line comment outside the entries', edit((l) => { l.splice(1, 0, '// a note'); }), 'pages'],
    ['a line of MEASURED', edit((l) => { const k = l.findIndex((x) => /^\s+when: /.test(x)); l[k] += ' '; }), 'full'],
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
{ // a scoped run becomes full: none recorded, 24 h, 5 scoped runs
  const now = Date.parse('2026-12-01T12:00:00Z');
  assert.equal(escalate('tools:crop-image', null, now).scope, 'full');
  assert.equal(escalate('pages', { fullAt: '2026-11-30T11:00:00Z', fullCommit: 'a'.repeat(40), scopedSince: 0 }, now).scope, 'full');
  assert.equal(escalate('pages', { fullAt: '2026-12-01T08:00:00Z', fullCommit: 'a'.repeat(40), scopedSince: 5 }, now).scope, 'full');
  assert.equal(escalate('pages', { fullAt: '2026-12-01T08:00:00Z', fullCommit: 'a'.repeat(40), scopedSince: 4 }, now).scope, 'pages');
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
  if (has('c85eb77')) {
    const b = await fromGit('c85eb77~1', 'c85eb77'); assert.equal(scopeOf(b.changes, b.ctx).scope, 'full', 'wide layout (style.css)'); n++;
  }
}
console.log(`scope rules: ${n} cases ok`);
