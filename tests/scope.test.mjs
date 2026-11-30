// Unit tests of tests/scope.mjs: changed files -> E2E_SCOPE. Reads this checkout's tools.mjs and tests/e2e.cjs (the
// line rules are checked against their real layout). Run: node tests/scope.test.mjs (exit 0 = all cases hold)
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SITE, scopeOf, sectionsOf, functionsOf, toolBlocksOf, hunksOf, lastDeployCommit, escalate, nextState, fromGit } from './scope.mjs';

const { TOOLS } = await import(path.join(SITE, 'tools.mjs'));
const read = (p) => { try { return fs.readFileSync(path.join(SITE, p), 'utf8'); } catch { return null; } };
const files = execFileSync('git', ['ls-files'], { cwd: SITE, encoding: 'utf8' }).split('\n').filter(Boolean);
const site = 'bets/webtools/site';
const ctx = (over = {}) => ({ site, ids: TOOLS.map((t) => t.id), uses: Object.fromEntries(TOOLS.map((t) => [t.id, t.uses || []])), headText: read, baseText: read, headFiles: files, ...over });
const E2E = read('tests/e2e.cjs'), TM = read('tools.mjs');
const lineOf = (text, re, from = 0) => { const i = text.split('\n').findIndex((l, k) => k >= from && re.test(l)); assert.ok(i >= 0, 'no line ' + re); return i + 1; };
const hunk = (l, n = 1) => ({ oldStart: l, oldCount: n, newStart: l, newCount: n });
const S = (p) => `${site}/${p}`;
const zipFn = functionsOf(E2E).find((f) => f.name === 'zipNameChecks');
const toolFn = functionsOf(E2E).find((f) => f.name === 'tool');
const siteFn = functionsOf(E2E).find((f) => f.name === 'siteChecks');
const r2Fn = functionsOf(E2E).find((f) => f.name === 'optionsOfflineChecks'), srcFn = functionsOf(E2E).find((f) => f.name === 'sourceChecks');
const pngLine = sectionsOf(E2E).find((s) => s.name === 'png').line;
const zipBlock = toolBlocksOf(TM).find((b) => b.id === 'fix-zip-file-names'), cropBlock = toolBlocksOf(TM).find((b) => b.id === 'crop-image');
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
  ['test data read by a tool section and its Node test', ['bets/webtools/improve/data/round16-lossless-crop/dev/a.jpg'], 'full'],
  ['engine used by one tool', [S('src/wav-repair.js')], 'tools:repair-wav'],
  // the tools that import src/zip-names.js (Fix ZIP File Names, and Fix CSV for Excel for its ZIP writer since 2026-11-30)
  ['engine: the tools that import it (a name only in a comment does not count)', [S('src/zip-names.js')], 'tools:' + TOOLS.filter((t) => (t.uses || []).includes('src/zip-names.js') || /zip-names\.js/.test(read(`src/tools/${t.id}.js`) || '')).map((t) => t.id).join(',')],
  ['engine used by several tools (uses)', [S('src/pdf-pages.js')], 'tools:' + pdfPagesUsers.join(',')],
  ['engine reached only by name (worker)', [S('src/crop-worker.js')], 'tools:crop-image'],
  ['wasm reached through a shared script', [S('src/png/png-fewer.wasm')], 'tools:compress-image'],
  ['Rust file not dated in uses', [S('src/png/rust/deflate.rs')], 'full'],
  ['icon', [S('src/icons/og.png')], 'full'],
  ['tools.mjs: a line inside one tool entry', [[S('tools.mjs'), [hunk(zipBlock.start + 2)]]], 'tools:fix-zip-file-names'],
  ['tools.mjs: lines removed inside one entry', [[S('tools.mjs'), [{ oldStart: cropBlock.start + 2, oldCount: 1, newStart: cropBlock.start + 1, newCount: 0 }]]], 'tools:crop-image'],
  ['tools.mjs: the entry\'s own brace line', [[S('tools.mjs'), [hunk(zipBlock.start)]]], 'full'],
  ['tools.mjs: a hunk across two entries', [[S('tools.mjs'), [hunk(cropBlock.end - 1, 3)]]], 'full'],
  ['tools.mjs: UI strings', [[S('tools.mjs'), [hunk(lineOf(TM, /^export const UI = /) + 3)]]], 'full'],
  ['tools.mjs without line information', [S('tools.mjs')], 'full'],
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
  ['test data used by another helper', [S('tests/location-cases/a.jpg')], 'full'],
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
  if (has('c85eb77')) {
    const b = await fromGit('c85eb77~1', 'c85eb77'); assert.equal(scopeOf(b.changes, b.ctx).scope, 'full', 'wide layout (style.css)'); n++;
  }
}
console.log(`scope rules: ${n} cases ok`);
