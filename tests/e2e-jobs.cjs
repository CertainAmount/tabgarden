// e2e sections in several processes at once (E2E_JOBS, default 4). tests/e2e.cjs calls main() when it is the parent and
// child() inside each job. E2E_JOBS=1 is one job under this parent, so the no-progress watch below covers it too
// (2026-12-19; before, E2E_JOBS=1 ran every section in one process, as before 2026-12-02, with no watch).
//
// The parent: picks the sections of E2E_SCOPE with the same rule as e2e.cjs (tests/scope.mjs picks), makes the test
// files of fixtures() once (the jobs only read them), then starts E2E_JOBS copies of tests/e2e.cjs (E2E_CHILD=1), each
// with its own server port, Chromium and temporary folders. A job asks for the next unit of sections when it is free;
// units go out longest first (WEIGHTS, seconds of the full run of 2026-12-01, deploys/20261201T181613Z/e2e.log).
// Sections that read what an earlier section left behind travel together, in order (TOGETHER). A failed job stops
// the hand-out; the parent prints every section's results in table order, the failed section's sentence as the job
// said it, and the same last lines as one process (E2E OK / E2E FAIL: …, E2E SCOPE … total N min).
//
// The no-progress watch (2026-12-19, deploy 120: job 2 sat 12 and a half hours in a synchronous call before its first
// section while the other 3 jobs ran all 157 sections, and the parent waited for it with nothing to say). Every message
// of a job (hello, next, a section, the end) counts as progress. The run fails, naming the job, the unit it was in and
// the command lines of its processes, when
//   - a job has sent nothing for STALL_S seconds (E2E_STALL_SECS), or
//   - a job has reported no section and holds no unit, every other job has ended and no unit is left, for IDLE_S
//     seconds (E2E_IDLE_SECS): the others ran every unit while it never got to its first.
// STALL_S: the longest section measured is site-builds, 1,315 s in the full run of 2026-12-14 (full-20261214T022024Z,
// a loaded machine; 760 to 840 s in the deploys of 2026-12-17 to 12-18) and heavy-files 751 s (2026-12-18); 2,700 s is
// about twice the longest. IDLE_S: a job's start before its first section took about 20 s (deploys of 2026-12-18:
// section organize ended at 155 s after 134 s); 120 s is six times that. Times are read with process.uptime(), as the
// section lines of this file: these limits watch the harness for a hang, they are not a check of the site, so they are
// not clock reads of tests/time-calls.json (whose rule keeps time limits out of the checks).
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');
const SLOTS = require('./machine-slots.cjs'); // a machine slot per job, shared by every checkout on this machine

// one unit = these sections, in this order, in one job
//   site-builds -> page-checklist: page-checklist item 13 reads what site-builds' ad-mode build found (adModeDeadEnds in e2e.cjs)
const TOGETHER = [['site-builds', 'page-checklist']];
const WEIGHTS = { site: 200, 'site-builds': 100, cls: 153, organize: 132, crop: 117, 'compress-pdf': 110, 'options-offline': 107, 'tiff-node': 93, 'isolation-assets': 82, 'page-numbers': 73, 'dates-node': 68, 'result-preview': 63, a11y: 62, hwp: 54, 'research-guides': 49, 'ics-node': 47, 'split-csv-node': 44, bookmarks: 43, 'pdf-password': 36, csv: 35, png: 35, 'errors-and-lists': 33, 'compress-image-target': 31, dates: 30, ics: 29, wav: 28, 'zip-names': 28, 'page-numbers-node': 27, 'location-node': 27, sign: 24, 'page-size-node': 24, 'watermark-node': 20, 'wav-node': 20, 'more-runs': 20, vcf: 19, 'pdf-meta': 18, 'split-csv': 17, 'bookmarks-node': 16, 'car-csv': 74, 'car-csv-node': 33, 'merge-list': 16, 'long-page': 13, 'early-pick': 13, location: 13, 'csv-node': 13, heic: 11, watermark: 11, 'crop-pdf': 8, 'pdf-password-node': 8, 'basic-runs': 8, 'vcf-node': 7, tiff: 5, 'zip-names-node': 4, 'scope-rules': 4, 'pdf-pages-node': 4, 'notices-node': 3, 'wide-layout': 2, 'long-page-node': 2, calc: 1, 'tool-harness': 100, 'webarchive-viewer': 60, 'webarchive-viewer-node': 70, 'merge-split-ics': 120, 'pdf-comments-to-excel': 90, 'pdf-comments-to-excel-node': 20, 'xls-xlsx': 60, 'xls-xlsx-node': 30, 'photo-date': 120, 'photo-date-node': 40, 'pdf-form-data-to-excel': 90, 'pdf-form-data-to-excel-node': 30, 'trello-json-to-excel': 80, 'trello-json-to-excel-node': 15, 'rename-photos': 90, 'rename-photos-node': 30, 'word-tracked-changes-to-excel': 80, 'word-tracked-changes-to-excel-node': 20, 'sms-backup-xml-to-excel': 90, 'sms-backup-xml-to-excel-node': 20, 'xlsx-to-csv': 80, 'xlsx-to-csv-node': 20, 'search-multiple-pdfs': 90, 'search-multiple-pdfs-node': 20, 'pdf-to-text': 90, 'pdf-to-text-node': 20, 'find-external-links-in-excel': 60, 'find-external-links-in-excel-node': 20, 'zpl-viewer': 60, 'zpl-viewer-node': 20, 'merge-epub': 90, 'merge-epub-node': 30, 'edit-epub-metadata': 90, 'edit-epub-metadata-node': 30, 'vcs-to-ics': 90, 'vcs-to-ics-node': 40, 'xml-to-excel': 90, 'xml-to-excel-node': 60, 'split-pdf-size': 60, 'split-pdf-size-node': 30, 'mkv-default-track': 90, 'mkv-default-track-node': 60, 'mp3-volume-without-re-encoding': 90, 'mp3-volume-without-re-encoding-node': 120, 'join-mp3-without-re-encoding': 90, 'join-mp3-without-re-encoding-node': 120, 'mkv-to-mp4': 90, 'mkv-to-mp4-node': 60, 'raw-pcm-to-wav': 60, 'raw-pcm-to-wav-node': 20, 'whatsapp-chat-to-excel': 60, 'whatsapp-chat-to-excel-node': 20, 'bibtex-to-csv': 60, 'bibtex-to-csv-node': 40, 'json-to-excel': 60, 'json-to-excel-node': 60, 'pdf-grid-node': 10, 'unmerge-cells-and-fill': 60, 'unmerge-cells-and-fill-node': 20, 'pdf-sig-notice': 90, 'pdf-sig-notice-node': 15, 'export-excel-comments': 60, 'export-excel-comments-node': 40, 'break-links-in-excel': 60, 'break-links-in-excel-node': 40, 'extract-hyperlinks-from-excel': 60, 'extract-hyperlinks-from-excel-node': 20, 'list-data-validation-rules-in-excel': 60, 'list-data-validation-rules-in-excel-node': 20, 'list-conditional-formatting-rules-in-excel': 60, 'convert-excel-1904-date-system-to-1900': 60, 'excel-to-markdown': 60, 'excel-to-markdown-node': 60, 'convert-image': 60, 'convert-image-node': 20, 'list-conditional-formatting-rules-in-excel-node': 20, 'convert-excel-1904-date-system-to-1900-node': 20, 'remove-hyperlinks-from-excel': 60, 'remove-hyperlinks-from-excel-node': 40, 'compare-excel-files': 60, 'compare-excel-files-node': 60 };
const NEW_SECTION_WEIGHT = 60; // a section not in WEIGHTS yet goes out early rather than last
// the no-progress watch (head comment): seconds, from the environment; a value that is not a positive number fails
function secsAsked(name, def) {
  const v = process.env[name];
  if (v === undefined) return def;
  if (!/^[0-9]+(\.[0-9]+)?$/.test(v) || !(+v > 0)) throw new Error(`${name}=${JSON.stringify(v)}: use a number of seconds over 0, or leave it unset for ${def}`);
  return +v;
}
const STALL_S_DEFAULT = 2700, IDLE_S_DEFAULT = 120;
// the command lines of a process and everything under it (ps, by parent PID), for the failure of a job that stopped moving
function processLines(root) {
  let out = '';
  try { out = require('child_process').execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 1 << 24 }); } catch (e) { return [`(ps gave no list: ${e.message.split('\n')[0]})`]; }
  const rows = out.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], cmd: m[3] }));
  const want = new Set([root]);
  for (let grew = true; grew;) { grew = false; for (const r of rows) if (!want.has(r.pid) && want.has(r.ppid)) { want.add(r.pid); grew = true; } }
  const keep = rows.filter((r) => want.has(r.pid)).map((r) => `pid ${r.pid} (parent ${r.ppid}): ${r.cmd.slice(0, 300)}`);
  return keep.length ? keep : ['(no process of it left)'];
}

// E2E_JOBS: unset -> 4; otherwise a whole number from 1 to MAX_JOBS, or the run does not start (an empty value too:
// it once started a run of 4 when something else was meant)
const MAX_JOBS = 8; // 6 jobs measured 5.6 GB at most on this 16 GB Mac (2026-12-02); other runs share the machine
function jobsAsked() {
  const v = process.env.E2E_JOBS;
  if (v === undefined) return 4;
  if (!/^[0-9]+$/.test(v) || +v < 1 || +v > MAX_JOBS) throw new Error(`E2E_JOBS=${JSON.stringify(v)}: use a whole number from 1 to ${MAX_JOBS}, or leave it unset for 4`);
  return +v;
}

// the units of the picked sections: TOGETHER groups (only their picked members) and single sections, longest first
function unitsOf(picked) {
  const left = new Set(picked), units = [];
  for (const g of TOGETHER) { const u = g.filter((n) => left.has(n)); if (u.length) { units.push(u); u.forEach((n) => left.delete(n)); } }
  for (const n of picked) if (left.has(n)) units.push([n]);
  const w = (u) => u.reduce((a, n) => a + (WEIGHTS[n] ?? NEW_SECTION_WEIGHT), 0);
  return units.sort((a, b) => w(b) - w(a));
}

async function main({ file, fixtures, chromium, chromeBin, ROOT, refuse = null }) {
  const jobs = jobsAsked();
  let STALL_S, IDLE_S;
  try { STALL_S = secsAsked('E2E_STALL_SECS', STALL_S_DEFAULT); IDLE_S = secsAsked('E2E_IDLE_SECS', IDLE_S_DEFAULT); } catch (e) { console.error('E2E FAIL:', e.message); process.exitCode = 1; return; }
  const { sectionsOf, parseScope, picks, partPlan, partOkLine } = await import(path.join(__dirname, 'scope.mjs'));
  const scope = process.env.E2E_SCOPE || 'full';
  const all = sectionsOf(fs.readFileSync(file, 'utf8')).map((s) => s.name);
  const sc = parseScope(scope);
  // a part run (only:…, scope.mjs partPlan): refused before a slot, the test files or a job when a name is unknown
  const part = /^only:/.test(scope) ? partPlan(scope, sectionsOf(fs.readFileSync(file, 'utf8')), (await import(path.join(ROOT, 'tools.mjs'))).TOOLS.map((t) => t.id)) : null;
  if (part && part.error) { console.error('E2E FAIL:', part.error); process.exitCode = 1; return; }
  if (part && part.prep.length) console.log(`part run: ${part.prep.join(', ')} also run, before the sections that read what they leave (scope.mjs PART_PREP)`);
  const picked = part ? part.picked : sc ? sectionsOf(fs.readFileSync(file, 'utf8')).filter((s) => picks(s, sc)).map((s) => s.name) : [];
  const skipped = all.filter((n) => !picked.includes(n));
  const first = await SLOTS.takeOrExit({ kind: 'e2e-job' }, 'E2E FAIL: '); // the first job's, also for the test files below
  // a run e2e.cjs refuses before a browser opens (refuse(): uncommitted page sources, tests/dirty-sources.cjs)
  { const no = refuse && refuse(); if (no) { console.error('E2E FAIL:', no); process.exitCode = 1; return; } }
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-e2e-jobs-'));
  const done = new Map(), fails = [], children = [];
  // second tries of test-file makers inside the jobs (tests/run-maker.cjs): their lines, collected into this log
  const retriesFile = path.join(logDir, 'maker-retries.txt');
  const sayRetries = () => { let t = ''; try { t = fs.readFileSync(retriesFile, 'utf8'); } catch { return; } for (const l of t.split('\n').filter(Boolean)) console.log(`${l} (in a job)`); };
  // the no-progress watch (head comment): one entry per started job
  const live = [];
  let watch = null;
  let ends = [], stop = false, halted = false;
  // the first failure ends the run, as in one process: the other jobs are stopped where they are (their sections so far
  // are reported; the one they were in is not)
  const halt = () => { if (halted) return; halted = true; stop = true; killAll(); setTimeout(() => killAll('SIGKILL'), 5000).unref(); };
  // each job leads its own process group (spawn detached): a signal to the group reaches what it started too (a build,
  // git, a Node test inside a synchronous call), which a signal to the job alone did not (2 build.mjs left, review 2026-12-02)
  const killAll = (sig = 'SIGTERM') => { for (const c of children) { try { process.kill(-c.pid, sig); } catch {} } };
  process.on('exit', () => killAll('SIGKILL'));
  // a job inside a synchronous call (a build, git, a Node test) reads SIGTERM only when that call ends: SIGKILL after 5 s
  // (its Chromium ends with the job's pipe; a deploy's own cleanup also ends every process under it, deploy.sh)
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { killAll(); setTimeout(() => process.exit(128 + os.constants.signals[sig]), 5000).unref(); });
  try {
    // a scope e2e.cjs refuses: let one job say why (the same sentence as one process)
    const units = sc || part ? unitsOf(picked) : [picked.length ? picked : [all[0]]];
    const n = Math.max(1, Math.min(jobs, units.length));
    { // the test files every job reads, made once here (fixtures() in e2e.cjs)
      const browser = await chromium.launch({ executablePath: chromeBin, args: ['--no-sandbox'] });
      try { await fixtures(browser); } finally { await browser.close(); }
    }
    console.log(`setup (test files): ${process.uptime().toFixed(1)} s; ${n} jobs (E2E_JOBS=${jobs}), ${units.length} units of ${picked.length} sections, logs ${logDir} (taken away with the run's temporary root at the end, tests/tmp-root.cjs; TG_TEST_KEEP_TMP=1 keeps them)`);
    const queue = units.slice();
    watch = setInterval(() => {
      if (halted) return;
      const now = process.uptime();
      for (const j of live) {
        if (j.exited) continue;
        const others = live.filter((o) => o !== j), quiet = now - j.lastAt;
        let why = null;
        if (quiet > STALL_S) why = `job ${j.job}: nothing from it for ${quiet.toFixed(0)} s (limit E2E_STALL_SECS=${STALL_S})${j.current() ? ', in ' + j.current().join('+') : ''}`;
        else if (!j.sections && !j.current() && !queue.length && others.length && others.every((o) => o.exited)) {
          const since = now - Math.max(...others.map((o) => o.exitedAt));
          if (since > IDLE_S) why = `job ${j.job}: no section reported while the other jobs ran every unit (they ended ${since.toFixed(0)} s ago, limit E2E_IDLE_SECS=${IDLE_S})`;
        }
        if (!why) continue;
        console.log(`processes of job ${j.job} (no progress):`);
        for (const l of processLines(j.pid)) console.log('  ' + l);
        fails.push({ job: j.job, section: j.current() ? j.current().join('+') : null, message: `${why}; its processes are listed above under "processes of job ${j.job}"`, log: j.log });
        halt();
        return;
      }
    }, Math.min(5000, Math.max(200, Math.min(STALL_S, IDLE_S) * 250)));
    await Promise.all(Array.from({ length: n }, (_, k) => SLOTS.forJob(k, first, () => stop || !queue.length, (e) => { fails.push({ job: k + 1, section: null, message: e.message, log: '-' }); halt(); }).then((slot) => slot && new Promise((resolve) => {
      const job = k + 1, log = path.join(logDir, `job-${job}.log`), fd = fs.openSync(log, 'w');
      const c = spawn(process.execPath, [file], { cwd: process.cwd(), env: { ...process.env, E2E_CHILD: '1', E2E_JOB: String(job), E2E_MAKER_RETRIES: retriesFile }, stdio: ['ignore', fd, fd, 'ipc'], detached: true });
      fs.closeSync(fd);
      children.push(c);
      let end = null, current = null;
      const me = { job, pid: c.pid, log, lastAt: process.uptime(), sections: 0, exited: false, exitedAt: 0, current: () => current };
      live.push(me);
      c.on('message', (m) => {
        me.lastAt = process.uptime();
        if (m.t === 'section') me.sections++;
        if (m.t === 'hello') {
          // the job's own pick must be the parent's (one rule in two places would drift unseen)
          if ((sc || part) && m.picked.join(' ') !== picked.join(' ')) { fails.push({ job, section: null, message: `job ${job} picks other sections than the parent for E2E_SCOPE=${scope}: ${m.picked.join(' ')} / ${picked.join(' ')}`, log }); halt(); }
        } else if (m.t === 'next') {
          const u = !stop && queue.length ? queue.shift() : null; current = u; c.send({ t: 'unit', unit: u });
        } else if (m.t === 'section') {
          done.set(m.name, { ...m, job });
          console.log(m.cut ? `section ${m.name}: skipped by the scope (0 of its per-tool runs in E2E_SCOPE=${scope}; job ${job})` : `section ${m.name}: ${m.secs.toFixed(1)} s (job ${job}, at ${process.uptime().toFixed(0)} s)`);
        } else if (m.t === 'end') {
          end = m; ends.push({ ...m, job });
          if (!m.ok && halted) console.log(`job ${job} stopped after the failure (in ${m.section || '-'}: ${m.message.split('\n')[0].slice(0, 120)})`); // (stopped by halt(), not a finding)
          else if (!m.ok) { fails.push({ job, section: m.section, message: m.message, log }); halt(); }
        }
      });
      c.on('exit', (code, signal) => {
        me.exited = true; me.exitedAt = process.uptime();
        if (!end && halted) console.log(`job ${job} stopped after the failure${current ? ' (in ' + current.join('+') + ')' : ''}`);
        else if (!end) { fails.push({ job, section: current && current.join('+'), message: `job ${job} ended (exit ${code}${signal ? ', signal ' + signal : ''}) without a result`, log }); halt(); }
        else if (end.ok && code !== 0 && !halted) { fails.push({ job, section: null, message: `job ${job} said OK but exited ${code}`, log }); halt(); }
        slot.release(); resolve();
      });
    }))));
    // every section's results, in table order
    const results = picked.flatMap((n) => (done.get(n) ? done.get(n).results : []));
    console.log(results.join('\n'));
    if (fails.length) throw Object.assign(new Error(fails[0].message), { fails });
    const missing = picked.filter((n) => !done.has(n));
    if (missing.length) throw new Error(`sections not run: ${missing.join(' ')}`);
    // the copyPages watch over all jobs: each page-copying tool asked for has a checked run (e2e.cjs, one process)
    const runs = {}; let watched = 0;
    for (const e of ends) { watched += e.copyPagesWatched; for (const [k, v] of Object.entries(e.copyPagesRuns)) runs[k] = (runs[k] || 0) + v; }
    const want = sc && !sc.full ? sc.tools : null;
    if (part) { // a part run: some section must have run; the copyPages watch is over whole scopes
      if (!picked.some((n) => !done.get(n).cut)) throw new Error(`E2E_SCOPE=${scope}: every picked section was skipped by ;tools: (nothing ran)`);
      console.log(`copyPages at run time: ${watched} calls in checked runs (${Object.entries(runs).map(([k, v]) => `${k} ${v}`).join(', ')}); not checked per tool in a part run`);
    } else {
    for (const id of ['merge-pdf', 'split-pdf', 'organize-pdf']) if (!want || want.includes(id)) if (!(runs[id] > 0)) throw new Error(`copyPages watch: no checked run of ${id}`);
    console.log(`copyPages at run time: ${watched} calls in checked runs (${Object.entries(runs).map(([k, v]) => `${k} ${v}`).join(', ')}), each merge/split/organize run with at least one, all from src/pdf-pages.js`);
    }
    console.log('external requests: 0 · page errors: 0');
    const { TOOLS, RESULTS } = await import(path.join(ROOT, 'tools.mjs'));
    const noPreview = TOOLS.filter((x) => RESULTS[x.id].preview === 'none').map((x) => x.id);
    console.log(`no result preview (결과 미리보기 없음): ${noPreview.length}${noPreview.length ? ' — ' + noPreview.join(', ') : ''}`);
    const debts = ends.find((e) => e.pageDebts);
    if (debts) console.log(`page checklist debts (빚): ${debts.pageDebts.length}${debts.pageDebts.length ? ' — ' + debts.pageDebts.join(' | ') : ''}`);
    sayRetries();
    console.log(part ? partOkLine(part) : 'E2E OK');
    fs.rmSync(logDir, { recursive: true, force: true });
  } catch (e) {
    process.exitCode = 1;
    sayRetries();
    const fl = e.fails || [];
    for (const f of fl) { // the failed job's own output: its results up to the failure and its E2E FAIL line
      console.log(`---------- job ${f.job}${f.section ? ', section ' + f.section : ''}: ${f.log} ----------`);
      try { const t = fs.readFileSync(f.log, 'utf8').split('\n'); console.log(t.slice(-200).join('\n')); } catch {}
    }
    for (const f of fl.slice(1)) console.error(`also failed: job ${f.job}${f.section ? ', section ' + f.section : ''}: ${f.message}`);
    if (fl[0]) console.error(`failed section: ${fl[0].section || '(before or after the sections)'} (job ${fl[0].job}, log ${fl[0].log})`);
    console.error('E2E FAIL:', e.message);
  } finally {
    if (watch) clearInterval(watch);
    const ran = picked.filter((n) => done.has(n) && !done.get(n).cut), cut = picked.filter((n) => done.has(n) && done.get(n).cut);
    const skip = all.filter((n) => skipped.includes(n) || cut.includes(n));
    console.log(`E2E SCOPE ${scope} · ran ${ran.length}: ${ran.join(' ') || '-'} · skipped ${skip.length}: ${skip.join(' ') || '-'} · jobs ${jobs} · total ${(process.uptime() / 60).toFixed(1)} min${SLOTS.said()}`);
  }
}

// inside a job (E2E_CHILD=1): the parent hands out units; e2e.cjs reports each section and the end
function child() {
  const waiting = []; let ending = false;
  process.on('message', (m) => { if (m.t === 'unit') waiting.shift()(m.unit); });
  // the parent gone (killed, even with SIGKILL): this job and everything in its process group end too. A job inside a
  // synchronous call (a build, a Node test) cannot hear the channel close, so a small watcher outside the group does it:
  // once a second it checks the parent and this job; parent gone -> the job's group is killed; job gone -> it stops
  process.on('disconnect', () => { if (!ending) { try { process.kill(-process.pid, 'SIGKILL'); } catch {} process.exit(137); } });
  const watcher = spawn('/bin/sh', ['-c', 'while kill -0 "$1" 2>/dev/null && kill -0 "$2" 2>/dev/null; do sleep 1; done; kill -0 "$1" 2>/dev/null || kill -KILL -- "-$2" 2>/dev/null', 'e2e-job-watch', String(process.ppid), String(process.pid)], { stdio: 'ignore', detached: true });
  watcher.unref();
  process.on('exit', () => { try { watcher.kill('SIGKILL'); } catch {} });
  return {
    hello: (picked) => process.send({ t: 'hello', picked }),
    next: () => new Promise((res) => { waiting.push(res); process.send({ t: 'next' }); }),
    section: (name, secs, results, cut) => process.send({ t: 'section', name, secs, results, cut: !!cut }),
    end: (m) => new Promise((res) => process.send({ t: 'end', ...m }, () => { ending = true; process.disconnect(); res(); })),
  };
}

module.exports = { main, child, jobsAsked, unitsOf, TOGETHER, WEIGHTS, secsAsked, processLines, STALL_S_DEFAULT, IDLE_S_DEFAULT };
