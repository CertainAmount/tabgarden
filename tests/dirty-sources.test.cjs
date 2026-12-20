// Unit tests of tests/dirty-sources.cjs: a wide e2e run on uncommitted page sources is refused before a browser opens,
// a part run (only:…) and a clean checkout are not. In a made-up git folder of its own; no browser.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');
const { refuseDirty } = require('./dirty-sources.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-dirty-sources-'));
const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), t); };
let n = 0;
try {
  { // not a git folder: refused with a sentence (the sitemap dates need git), a part run still goes on
    const r = refuseDirty('full', tmp);
    assert.ok(r && /could not ask git/.test(r), 'no git: ' + r);
    assert.equal(refuseDirty('only:site', tmp), null, 'no git, part run');
    n++;
  }
  git('init', '-q');
  put('content/en/a.md', 'a'); put('src/tools/a.js', 'a'); put('tools.mjs', 'a'); put('tests/t.cjs', 'a');
  git('add', '-A'); git('commit', '-q', '-m', 'one');
  { // clean: every scope goes on
    for (const s of [undefined, 'full', 'pages', 'tools:a', 'tools:a;sections:x', 'only:site']) assert.equal(refuseDirty(s, tmp), null, 'clean ' + s);
    n++;
  }
  { // a changed script: wide runs refused, naming the file and what to do; a part run goes on
    put('src/tools/a.js', 'b');
    for (const s of [undefined, 'full', 'pages', 'tools:a', 'tools:a;sections:x']) {
      const r = refuseDirty(s, tmp);
      assert.ok(r && r.includes('src/tools/a.js') && r.includes('Commit them first and build again') && r.startsWith(`E2E_SCOPE=${s || 'full'}: uncommitted page sources (1)`), `${s}: ` + r);
    }
    assert.equal(refuseDirty('only:site', tmp), null, 'part run on a changed script');
    assert.equal(refuseDirty('only:whatsapp-chat-to-excel,cls', tmp), null, 'part run of tools on a changed script');
    git('checkout', '-q', '--', 'src/tools/a.js');
    n++;
  }
  { // a new, uncommitted page and a changed tools.mjs: both named; staged but not committed counts too
    put('content/en/new.md', 'n'); put('tools.mjs', 'b'); git('add', 'tools.mjs');
    const r = refuseDirty('tools:a', tmp);
    assert.ok(r && r.includes('content/en/new.md') && r.includes('tools.mjs') && /\(2\)/.test(r), 'new page and tools.mjs: ' + r);
    git('reset', '-q'); git('checkout', '-q', '--', 'tools.mjs'); fs.rmSync(path.join(tmp, 'content/en/new.md'));
    n++;
  }
  { // files that are not page sources (tests, notes): not refused
    put('tests/t.cjs', 'b'); put('notes.txt', 'x');
    assert.equal(refuseDirty('full', tmp), null, 'only tests changed');
    git('checkout', '-q', '--', 'tests/t.cjs'); fs.rmSync(path.join(tmp, 'notes.txt'));
    n++;
  }
  { // the Finder's .DS_Store is no page source; a file in a new folder is named itself, its Korean name readable
    put('src/.DS_Store', 'x'); put('content/.DS_Store', 'x');
    assert.equal(refuseDirty('full', tmp), null, '.DS_Store only');
    put('src/newdir/한글.js', 'x');
    const r = refuseDirty('full', tmp);
    assert.ok(r && /\(1\)/.test(r) && r.includes('src/newdir/한글.js') && !r.includes('DS_Store'), 'new folder, Korean name: ' + r);
    fs.rmSync(path.join(tmp, 'src/newdir'), { recursive: true }); fs.rmSync(path.join(tmp, 'src/.DS_Store')); fs.rmSync(path.join(tmp, 'content/.DS_Store'));
    n++;
  }
  { // many files: the first ten named and how many more
    for (let i = 0; i < 13; i++) put(`src/x${String(i).padStart(2, '0')}.js`, 'x');
    const r = refuseDirty('full', tmp);
    assert.ok(r && /\(13\)/.test(r) && r.includes('and 3 more') && !r.includes('src/x12.js'), 'many: ' + r);
    n++;
  }
  { // where e2e.cjs asks: in the parent of the jobs, before its browser opens (every run is jobs under one parent since
    // 2026-12-19, E2E_JOBS=1 too; the one-process branch that asked again was removed 2026-12-20)
    const e2e = fs.readFileSync(path.join(__dirname, 'e2e.cjs'), 'utf8'), jobs = fs.readFileSync(path.join(__dirname, 'e2e-jobs.cjs'), 'utf8');
    assert.ok(e2e.includes("refuse: () => require('./dirty-sources.cjs').refuseDirty(process.env.E2E_SCOPE, ROOT) })"), 'e2e.cjs passes refuse to the jobs parent');
    const jobsAt = e2e.indexOf('return void JOBS.main('), launchAt = e2e.indexOf('const browser = await chromium.launch(');
    assert.ok(jobsAt > 0 && jobsAt < launchAt && /^if \(JOBS\) \{$/m.test(e2e.slice(0, jobsAt)) && /^const JOBS = process\.env\.E2E_CHILD === '1' \? null : require\('\.\/e2e-jobs\.cjs'\);$/m.test(e2e),
      'e2e.cjs: a run without E2E_CHILD=1 goes to the jobs parent before any browser opens');
    const main = jobs.slice(jobs.indexOf('async function main('));
    const ask = main.indexOf("const no = refuse && refuse(); if (no) { console.error('E2E FAIL:', no); process.exitCode = 1; return; }");
    assert.ok(ask > 0 && ask < main.indexOf('chromium.launch(') && ask > main.indexOf('SLOTS.takeOrExit('), 'e2e-jobs.cjs main: asked after its slot, before chromium.launch');
    n++;
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(`dirty-sources: ${n} groups ok`);
