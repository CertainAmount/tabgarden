#!/usr/bin/env node
// scripts/git-answers.mjs on a small made-up repository (no network, no build): each question asked once, a failing one
// asked again, and between builds only `git log` at the same commit and folder. The same cases run on copies of the
// script broken on purpose: each broken copy must fail at least one.
// Usage: node tests/git-answers.test.mjs [--deploy <deploy script>]   exit 0 = every case as written
//   with --deploy: a build that can be deployed is given no shared folder (read from build.mjs and the deploy script)
import './tmp-root.cjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as REAL from '../scripts/git-answers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), SITE = path.join(HERE, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-git-answers-'));
const env = { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const sh = (cwd, args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const fresh = () => fs.mkdtempSync(path.join(tmp, 'd-')); // a new folder in it
const unmade = () => path.join(fresh(), 'answers'); // a folder that is not there yet
// a repository with two folders and one commit in each
function repo() {
  const dir = fresh();
  fs.mkdirSync(path.join(dir, 'x'), { recursive: true }); fs.mkdirSync(path.join(dir, 'y'));
  sh(dir, ['init', '-q']);
  for (const f of ['x', 'y']) commit(dir, f, `first ${f}`, f === 'x' ? '2026-01-01T00:00:00Z' : '2026-02-01T00:00:00Z');
  return dir;
}
function commit(dir, f, text, date) {
  fs.writeFileSync(path.join(dir, f, 'page.md'), text + '\n'); sh(dir, ['add', '-A']);
  execFileSync('git', ['commit', '-q', '-m', text], { cwd: dir, env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
}
const LOG = ['log', '--format=%cI', '--', 'page.md'], STATUS = ['status', '--porcelain', '--', 'page.md'];
// ask through git, with the words that were sent kept
const watched = (cwd) => { const sent = []; const ask = (args) => { sent.push(args.join(' ')); return sh(cwd, args); }; return { ask, sent, logs: () => sent.filter((s) => s.startsWith('log')).length }; };

const CASES = {
  'the same words are sent once, other words apart': (M) => {
    const d = repo(), w = watched(path.join(d, 'x')), git = M.gitAnswers(path.join(d, 'x'), { ask: w.ask });
    const a = git(LOG), b = git([...LOG]);
    assert.equal(a, sh(path.join(d, 'x'), LOG)); assert.equal(b, a); assert.equal(w.logs(), 1);
    assert.equal(git(['log', '-1', '--format=%P %cI', '--', 'page.md']), sh(path.join(d, 'x'), ['log', '-1', '--format=%P %cI', '--', 'page.md'])); assert.equal(w.logs(), 2);
    assert.deepEqual([git.said.asked, git.said.sent], [3, 2]);
  },
  'a failing question throws each time': (M) => {
    let n = 0; const git = M.gitAnswers('.', { ask: () => { n++; throw new Error('no'); } });
    assert.throws(() => git(LOG)); assert.throws(() => git(LOG)); assert.equal(n, 2);
  },
  'without a shared folder nothing is written': (M) => {
    const d = repo(), git = M.gitAnswers(path.join(d, 'x'), { ask: watched(path.join(d, 'x')).ask }); git(LOG);
    assert.equal(git.leave(), '');
  },
  'the next build at the same commit reads git log, asks the rest': (M) => {
    const d = repo(), x = path.join(d, 'x'), dir = unmade(), one = M.gitAnswers(x, { ask: watched(x).ask, dir });
    const log = one(LOG); assert.equal(one(STATUS), ''); assert.ok(one.leave());
    fs.writeFileSync(path.join(x, 'page.md'), 'not committed\n');
    const w = watched(x), two = M.gitAnswers(x, { ask: w.ask, dir });
    assert.equal(two(LOG), log); assert.equal(w.logs(), 0); assert.equal(two.said.read, 1);
    assert.match(two(STATUS), /page\.md/); // the working tree is read again
  },
  'another commit, or another folder, asks git': (M) => {
    const d = repo(), x = path.join(d, 'x'), y = path.join(d, 'y'), dir = unmade(), one = M.gitAnswers(x, { ask: watched(x).ask, dir });
    one(LOG); assert.ok(one.leave());
    assert.equal(M.gitAnswers(y, { ask: watched(y).ask, dir })(LOG), sh(y, LOG));
    commit(d, 'x', 'second', '2026-03-01T00:00:00Z');
    assert.equal(M.gitAnswers(x, { ask: watched(x).ask, dir })(LOG), sh(x, LOG));
  },
  'a commit made while the build ran: nothing is left': (M) => {
    const d = repo(), x = path.join(d, 'x'), dir = unmade(), one = M.gitAnswers(x, { ask: watched(x).ask, dir });
    one(LOG); commit(d, 'x', 'second', '2026-03-01T00:00:00Z');
    assert.equal(one.leave(), ''); assert.ok(!fs.existsSync(dir));
  },
  'a file changed by hand or cut short is not used': (M) => {
    for (const harm of [(t) => t.replace('2026-01-01', '2025-01-01'), (t) => t.slice(0, -9), () => '', () => 'null']) {
      const d = repo(), x = path.join(d, 'x'), dir = unmade(), one = M.gitAnswers(x, { ask: watched(x).ask, dir });
      const log = one(LOG), f = one.leave(), t = fs.readFileSync(f, 'utf8'); assert.notEqual(harm(t), t); fs.writeFileSync(f, harm(t));
      const w = watched(x); assert.equal(M.gitAnswers(x, { ask: w.ask, dir })(LOG), log); assert.equal(w.logs(), 1);
    }
  },
  'no repository: nothing is shared, the question still throws': (M) => {
    const dir = unmade(), git = M.gitAnswers('.', { ask: () => { throw new Error('no'); }, dir });
    assert.throws(() => git(LOG)); assert.equal(git.leave(), ''); assert.ok(!fs.existsSync(dir));
  },
};
const failing = (M) => Object.entries(CASES).filter(([, f]) => { try { f(M); return false; } catch { return true; } }).map(([n]) => n);
for (const f of Object.values(CASES)) f(REAL);

// copies broken on purpose
const text = fs.readFileSync(path.join(SITE, 'scripts/git-answers.mjs'), 'utf8');
const BROKEN = {
  'keeps nothing': ['kept.set(key, out);', ''],
  'one answer for every git log': ['const key = JSON.stringify(args);', 'const key = JSON.stringify(args.slice(0, 1));'],
  'keeps a failure': ['const out = ask(args);', "let out; try { out = ask(args); } catch { out = ''; }"],
  'shares the working tree too': ["const shares = (args) => args[0] === 'log';", 'const shares = () => true;'],
  'the folder left out': ["['rev-parse', 'HEAD', '--show-prefix']", "['rev-parse', 'HEAD']"],
  'the commit left out': ["['rev-parse', 'HEAD', '--show-prefix']", "['rev-parse', '--show-prefix', '--git-dir']"],
  'a moved commit not looked at': ['if (!file || at() !== where) return \'\';', 'if (!file) return \'\';'],
  'the sum not looked at': [' && f.sum === sum(f.rows)', ''],
};
let caught = 0;
for (const [name, [from, to]] of Object.entries(BROKEN)) {
  assert.equal(text.split(from).length, 2, `${name}: the line to break is there once`);
  const f = path.join(fresh(), 'git-answers.mjs'); fs.writeFileSync(f, text.replace(from, to));
  assert.ok(failing(await import(pathToFileURL(f).href)).length > 0, `broken copy not caught: ${name}`); caught++;
}

// a build that can be deployed asks git itself
const given = (t) => /const git = gitAnswers\(ROOT, \{ dir: ALLOW_DIRTY \? process\.env\.GIT_ANSWERS_DIR \|\| '' : '' \}\);/.test(t)
  && /const ALLOW_DIRTY = process\.env\.SITEMAP_ALLOW_UNCOMMITTED === '1' && path\.resolve\(OUT\) !== path\.join\(ROOT, 'dist'\);/.test(t);
const build = fs.readFileSync(path.join(SITE, 'build.mjs'), 'utf8');
assert.ok(given(build), 'build.mjs: the shared folder only where ALLOW_DIRTY');
assert.ok(!given(build.replace("dir: ALLOW_DIRTY ? process.env.GIT_ANSWERS_DIR || '' : ''", "dir: process.env.GIT_ANSWERS_DIR || ''")));
const i = process.argv.indexOf('--deploy');
if (i > 0) assert.ok(fs.readFileSync(process.argv[i + 1], 'utf8').match(/^CLEAN_ENV=\(([\s\S]*?)\)/m)[1].includes('-u GIT_ANSWERS_DIR '), 'the deploy script takes GIT_ANSWERS_DIR out of the environment');
console.log(`git-answers: ${Object.keys(CASES).length} cases, ${caught} copies broken on purpose all caught${i > 0 ? ', the deploy script gives no shared folder' : ''}`);
