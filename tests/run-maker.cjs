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
// LIMITS: seconds per maker (its label): 10 times its slowest time measured, rounded up to 30 s, and never under 60 s.
// Measured 2026-12-19 on this Mac, each maker alone, one after another, once with arm64 Node 24.22 (the times beside
// each) and once with the x86 Node 24.2 under Rosetta: the slowest was raw-pcm, 4.3 s / 6.9 s (x86), so 90 s; every
// other maker took under 3.5 s either way (60 s). The e2e runs makers while other jobs work, slower than alone.
// A label not in the table gets DEFAULT_S and tests/run-maker.test.cjs fails until it is added.
'use strict';
const fs = require('fs'), path = require('path');
const { spawnSync } = require('child_process');

const DEFAULT_S = 300;
const LIMITS = {
  // label: seconds, // its time alone (arm64 Node 24.22, 2026-12-19)
  'add-photo-date-from-filename': 60, // 0.32 s
  bibtex: 60, // 0.05 s
  'bibtex heavy': 60, // 0.12 s
  epub: 60, // 0.07 s
  'epub heavy': 60, // 0.31 s
  'epub-edit': 60, // 0.08 s
  'epub-edit heavy': 60, // 0.31 s
  'export-excel-comments': 60, // 0.06 s
  'export-excel-comments big': 60, // 0.60 s
  'export-excel-comments items': 60, // 0.20 s
  'json-to-excel': 60, // 0.06 s
  'json-to-excel heavy': 60, // 1.00 s
  'merge-split-ics': 60, // 0.05 s
  mkv: 60, // 0.23 s
  'mkv heavy': 60, // 0.56 s
  'mkv-to-mp4': 60, // 0.26 s
  'mkv-to-mp4 heavy': 60, // 0.97 s
  'mp3-gain': 60, // 0.06 s
  'mp3-gain heavy': 60, // 0.06 s
  'mp3-join': 60, // 0.06 s
  'mp3-join heavy': 60, // 0.05 s
  'pdf-forms': 60, // 0.07 s
  'pdf-forms heavy': 60, // 0.55 s
  'pdf-search': 60, // 0.50 s
  'pdf-search heavy': 60, // 0.77 s
  'pdf-sig big': 60, // 0.09 s
  'pdf-sig many': 60, // 0.06 s
  'pdf-text': 60, // 0.32 s
  'pdf-text heavy': 60, // 0.53 s
  'raw-pcm': 90, // 4.06 s
  'raw-pcm heavy': 90, // 4.27 s
  'rename-photos': 60, // 0.26 s
  'sms-backup': 60, // 0.06 s
  'sms-backup heavy': 60, // 1.70 s
  trello: 60, // 0.05 s
  'trello heavy': 60, // 1.28 s
  unmerge: 60, // 0.05 s
  'unmerge big': 60, // 1.52 s
  'unmerge entries': 60, // 0.35 s
  'vcs-to-ics': 60, // 0.04 s
  'vcs-to-ics heavy': 60, // 0.31 s
  'wa-chat': 60, // 0.06 s
  'wa-chat heavy': 60, // 0.24 s
  'word-changes': 60, // 0.58 s
  'word-changes heavy': 60, // 0.71 s
  'xlsx-break': 60, // 0.06 s
  'xlsx-break heavy': 60, // 0.29 s
  'xlsx-cfrules': 60, // 0.07 s
  'xlsx-cfrules heavy': 60, // 0.70 s
  'xlsx-date-system': 60, // 0.06 s
  'xlsx-date-system heavy': 60, // 0.42 s
  'xlsx-csv': 60, // 0.41 s
  'xlsx-csv heavy': 60, // 2.51 s
  'xlsx-hyperlinks': 60, // 0.08 s
  'xlsx-hyperlinks heavy': 60, // 1.61 s
  'xlsx-links': 60, // 0.07 s
  'xlsx-links heavy': 60, // 1.31 s
  'xlsx-validation': 60, // 0.07 s
  'xlsx-validation heavy': 60, // 0.48 s
  'xml-to-excel': 60, // 0.04 s
  'xml-to-excel heavy': 60, // 0.14 s
  'zpl-viewer': 60, // 0.05 s
  'zpl-viewer heavy': 60, // 0.07 s
};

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
  const once = () => spawnSync(cmd, args, { stdio: opts.stdio || ['ignore', 'ignore', 'pipe'], input: opts.input, maxBuffer: opts.maxBuffer || 1 << 26, timeout: s * 1000, killSignal: 'SIGKILL' });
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

module.exports = { runMaker, LIMITS, DEFAULT_S };
