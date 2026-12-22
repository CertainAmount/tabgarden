// Runs a test-file maker (a research/<id>/make_samples.py or .mjs, a tests/*-make.mjs) for tests/*-samples.cjs, with a
// time limit and one more try when the limit is reached. This prepares test files; it is not a check.
//
// Why (2026-12-19, deploy 120): a job of the e2e sat 12 and a half hours in a synchronous call of a maker (raw-pcm), the
// other jobs done; nothing had a time limit. A limit alone would have failed the whole run for a stall of the machine,
// so a maker that gives no answer in time is stopped (SIGKILL) and run once more, after the files it may have half
// written are taken away (`clean`). Each such second try prints one line (and adds it to the file E2E_MAKER_RETRIES
// when set: tests/e2e-jobs.cjs collects the jobs' lines into the e2e log), so it is never hidden.
// A maker that ends with an exit code other than 0, or by a signal it was not sent here, fails at once: no second try.
//
//   const { runMaker } = require('./run-maker.cjs');
//   runMaker('raw-pcm heavy', process.execPath, [maker, dir, '--heavy'], { clean: [dir] });
//   -> the maker's stdout (a Buffer, or null with stdio 'ignore'); throws on failure
// options: stdio (default ['ignore', 'ignore', 'pipe']: the maker's error text goes into a failure, and its own lines
// about a second try (a line with "once more", research/raw-pcm-to-wav/make_samples.mjs) into this run's output), input,
// maxBuffer, clean (folders emptied and files removed before the second try), ms (limit; only the tests of this file
// set it, the makers' limits are LIMITS below).
//
// LIMITS: per maker (its label), [limit in seconds, its slowest time measured in seconds]. The rule, held by
// tests/run-maker.test.cjs (limitFor): limit = 10 times the slowest time, rounded up to a multiple of 30 s, and never
// under 60 s. Measured 2026-12-19 on this Mac, each maker alone, one after another, once with arm64 Node 24.22 and once
// with the x86 Node 24.2 under Rosetta: every maker but raw-pcm took under 3.5 s either way (the arm64 times are kept
// here; any time under 6 s gives the floor, 60 s). raw-pcm, measured again the same evening as CPU time (user + sys,
// /usr/bin/time, the maker and its python3): x86 6.31 s plain, 6.63 s heavy (arm64 3.96 s, 4.18 s), so 90 s. The e2e
// runs makers while other jobs work, slower than alone. A label not in the table gets DEFAULT_S and
// tests/run-maker.test.cjs fails until it is added.
//
// Process group (2026-12-19, review of the limits): a maker runs under tests/maker-leash.cjs, which leads a process
// group of its own (spawnSync detached). A time limit reached, or any end of the maker, then takes the whole group
// away (SIGKILL to -pid): what the maker started (python3, a shell's sleep) does not outlive it. Before, the limit
// killed the maker alone and its children lived on. The leash also ends the group when the process that called
// runMaker is gone (an e2e job killed by its parent): the group is no longer the job's, so the job's kill would miss it.
'use strict';
const fs = require('fs'), path = require('path');
const { spawnSync } = require('child_process');
const LEASH = path.join(__dirname, 'maker-leash.cjs');

const DEFAULT_S = 300;
const LIMITS = {
  // label: [limit s, slowest measured s] (head comment)
  'add-photo-date-from-filename': [60, 0.32],
  bibtex: [60, 0.05],
  'bibtex heavy': [60, 0.12],
  epub: [60, 0.07],
  'epub heavy': [60, 0.31],
  'epub-edit': [60, 0.08],
  'epub-edit heavy': [60, 0.31],
  'export-excel-comments': [60, 0.06],
  'export-excel-comments big': [60, 0.60],
  'export-excel-comments items': [60, 0.20],
  'image-convert': [60, 1.80],
  'image-convert heavy': [60, 3.41],
  'json-to-excel': [60, 0.06],
  'json-to-excel heavy': [60, 1.00],
  'merge-split-ics': [60, 0.05],
  mkv: [60, 0.23],
  'mkv heavy': [60, 0.56],
  'mkv-to-mp4': [60, 0.26],
  'mkv-to-mp4 heavy': [60, 0.97],
  'mp3-gain': [60, 0.06],
  'mp3-gain heavy': [60, 0.06],
  'mp3-join': [60, 0.06],
  'mp3-join heavy': [60, 0.05],
  'pdf-forms': [60, 0.07],
  'pdf-forms heavy': [60, 0.55],
  'pdf-search': [60, 0.50],
  'pdf-search heavy': [60, 0.77],
  'pdf-sig big': [60, 0.09],
  'pdf-sig many': [60, 0.06],
  'pdf-text': [60, 0.32],
  'pdf-text heavy': [60, 0.53],
  'raw-pcm': [90, 6.31], // x86 CPU time
  'raw-pcm heavy': [90, 6.63], // x86 CPU time
  'rename-photos': [60, 0.26],
  'sms-backup': [60, 0.06],
  'sms-backup heavy': [60, 1.70],
  trello: [60, 0.05],
  'trello heavy': [60, 1.28],
  unmerge: [60, 0.05],
  'unmerge big': [60, 1.52],
  'unmerge entries': [60, 0.35],
  'vcs-to-ics': [60, 0.04],
  'vcs-to-ics heavy': [60, 0.31],
  'wa-chat': [60, 0.06],
  'wa-chat heavy': [60, 0.24],
  'word-changes': [60, 0.58],
  'word-changes heavy': [60, 0.71],
  'xlsx-break': [60, 0.06],
  'xlsx-break heavy': [60, 0.29],
  'xlsx-cfrules': [60, 0.07],
  'xlsx-cfrules heavy': [60, 0.70],
  'xlsx-date-system': [60, 0.06],
  'xlsx-date-system heavy': [60, 0.42],
  'xlsx-hyperstrip': [60, 0.05], // (2026-12-20, real time of one run alone)
  'xlsx-hyperstrip heavy': [60, 0.53],
  'xlsx-compare': [60, 0.07], // (2026-12-22, CPU time of one run, arm64 Node 24.22)
  'xlsx-compare heavy': [60, 2.90],
  'xlsx-csv': [60, 0.41],
  'xlsx-csv heavy': [60, 2.51],
  'xlsx-hyperlinks': [60, 0.08],
  'xlsx-hyperlinks heavy': [60, 1.61],
  'xlsx-links': [60, 0.07],
  'xlsx-links heavy': [60, 1.31],
  'xlsx-markdown': [60, 0.10],
  'xlsx-markdown heavy': [60, 2.18],
  'xlsx-validation': [60, 0.07],
  'xlsx-validation heavy': [60, 0.48],
  'xml-to-excel': [60, 0.04],
  'xml-to-excel heavy': [60, 0.14],
  'zpl-viewer': [60, 0.05],
  'zpl-viewer heavy': [60, 0.07],
};
const MEASURED = Object.fromEntries(Object.entries(LIMITS).map(([k, v]) => [k, v[1]]));
for (const k of Object.keys(LIMITS)) LIMITS[k] = LIMITS[k][0];
// the rule of the head comment: 10 times the slowest time, up to a multiple of 30 s, at least 60 s
const limitFor = (slowest) => Math.max(60, Math.ceil((slowest * 10) / 30) * 30);

// a folder: its entries go (the folder stays: makers write into a folder they were given); a file: it goes
function clear(p) {
  let st; try { st = fs.lstatSync(p); } catch { return; }
  if (st.isDirectory()) for (const e of fs.readdirSync(p)) fs.rmSync(path.join(p, e), { recursive: true, force: true });
  else fs.rmSync(p, { force: true });
}

function say(line) {
  console.log(line);
  const f = process.env.E2E_MAKER_RETRIES;
  if (f) try { fs.appendFileSync(f, line + '\n'); } catch { /* the line is in this process's output anyway */ }
}

function runMaker(label, cmd, args, opts = {}) {
  const s = opts.ms ? opts.ms / 1000 : (LIMITS[label] ?? DEFAULT_S);
  const what = `${label} (${path.basename(String(args.find((a) => /\.(py|mjs|cjs)$/.test(a)) || cmd))})`;
  // the leash leads the maker's process group (head comment); whatever is left of the group goes once spawnSync returns
  const once = () => {
    const r = spawnSync(process.execPath, [LEASH, cmd, ...args], { stdio: opts.stdio || ['ignore', 'ignore', 'pipe'], input: opts.input, maxBuffer: opts.maxBuffer || 1 << 26, timeout: s * 1000, killSignal: 'SIGKILL', detached: true });
    if (r.pid) try { process.kill(-r.pid, 'SIGKILL'); } catch { /* no process of the group left */ }
    return r;
  };
  const failed = (r) => {
    const err = r.stderr && r.stderr.length ? `: ${String(r.stderr).trim().slice(-2000)}` : '';
    return new Error(`test-file maker ${what} ${r.signal ? 'ended by ' + r.signal : 'exit ' + r.status}${err}`);
  };
  let r = once();
  if (r.error && r.error.code === 'ETIMEDOUT') {
    say(`samples: ${what} gave no answer within ${s} s (tests/run-maker.cjs LIMITS); stopped it and ran it once more`);
    for (const p of opts.clean || []) clear(p);
    r = once();
    if (r.error && r.error.code === 'ETIMEDOUT') throw new Error(`test-file maker ${what} gave no answer within ${s} s, twice (tests/run-maker.cjs LIMITS)`);
    if (!r.error && r.status === 0) say(`samples: ${what}: the second run ended well`);
  }
  if (r.error) throw r.error;
  if (r.status !== 0) throw failed(r);
  for (const l of String(r.stderr || '').split('\n')) if (/once more/.test(l)) say(`samples: ${what}: ${l.trim().slice(0, 300)}`);
  return r.stdout;
}

module.exports = { runMaker, LIMITS, MEASURED, limitFor, DEFAULT_S };
