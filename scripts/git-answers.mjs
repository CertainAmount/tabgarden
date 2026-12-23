// The questions build.mjs asks git, each asked once (2026-12-24).
//
// Why: 441 of the 445 seconds of a build were git: 3,688 questions, 1,850 of them word for word an earlier one of the
// same build (many pages share a script, and each page asked for that script's dates again). Asked once each: 216 s, and
// the 1,917 files of the two builds were the same to the byte.
//
// Within one build an answer is kept for the same words. A build writes to dist/ or OUT_DIR only, so nothing it does
// changes an answer. A question that fails is not kept: it is asked again and throws again. The caller gets the text git
// printed, not a reading of it, so the rules about dates stay where they were (build.mjs sourceDates, line-dates.mjs).
//
// Between builds (dir given): only `git log`, whose answer depends on the commit, the folder and the words, and on
// nothing in the working tree. The tests build the site several times at one commit; the first build leaves its answers
// in the run's temporary folder and the next ones read them (242 s, then 19 s, the same files). build.mjs gives no dir to a build that can be deployed: its
// dates always come from git itself. Nothing is written when the commit moved while the build ran, and a file that does
// not read as this script wrote it is not used.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MADE = 'scripts/git-answers.mjs 1';
const run = (cwd) => (args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
const sum = (rows) => createHash('sha256').update(JSON.stringify(rows)).digest('hex');

export function gitAnswers(cwd, { ask = run(cwd), dir = '' } = {}) {
  const kept = new Map(), said = { asked: 0, sent: 0, read: 0 };
  // "<commit> <folder in the repository>", or '' when git cannot say: then nothing is shared
  const at = () => { try { return ask(['rev-parse', 'HEAD', '--show-prefix']).trimEnd().split('\n').join(' '); } catch { return ''; } };
  const where = dir ? at() : '';
  const file = where ? path.join(dir, createHash('sha256').update(where).digest('hex').slice(0, 32) + '.json') : '';
  const shares = (args) => args[0] === 'log';
  const read = () => {
    try {
      const f = JSON.parse(fs.readFileSync(file, 'utf8'));
      return f.made === MADE && f.where === where && Array.isArray(f.rows) && f.sum === sum(f.rows) ? f.rows : [];
    } catch { return []; }
  };
  if (file) for (const [k, v] of read()) { kept.set(k, v); said.read++; }
  const git = (args) => {
    said.asked++;
    const key = JSON.stringify(args);
    if (kept.has(key)) return kept.get(key);
    said.sent++;
    const out = ask(args);
    kept.set(key, out);
    return out;
  };
  // at the end of a build that went well: the file written, '' for none; written beside and renamed, so a reader never
  // meets half a file
  const leave = () => {
    if (!file || at() !== where) return '';
    const rows = [...kept].filter(([k]) => shares(JSON.parse(k)));
    fs.mkdirSync(dir, { recursive: true });
    const part = `${file}.${process.pid}`;
    fs.writeFileSync(part, JSON.stringify({ made: MADE, where, sum: sum(rows), rows }));
    fs.renameSync(part, file);
    return file;
  };
  return Object.assign(git, { said, leave });
}
