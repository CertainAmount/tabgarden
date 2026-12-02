// The shared test helpers on made-up cases: tests/timing.mjs (a square cost is caught, a linear one passes, too short
// is not compared, the ceiling holds), tests/stats-notes.mjs (a count never said fails, said or quiet passes, codes),
// tests/hostile.mjs and tests/tool-tests.mjs (a tool line without the fields fails with a sentence that says what to
// write). Exit code 0 when every case holds.
import assert from 'node:assert/strict';
import { linear, cpu } from './timing.mjs';
import { check, countsOf, codesOf, reads, names } from './stats-notes.mjs';
import { checkDeclaration, input } from './hostile.mjs';
import { toolTestsOf, indepProblem, definitionOf, ref, exemptionProblems, toolTests } from './tool-tests.mjs';

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

// ---------- timing: work that grows with n, and with n squared ----------
{
  let sink = 0;
  const spin = (k) => { let a = 0; for (let i = 0; i < k; i++) a = (a + (i & 7)) | 0; sink ^= a; };
  // calibrate: units per ms on this machine now
  // (the smallest of 3 runs: a busy machine makes a single run slow and the work below too small to compare)
  let u = 1e5, t = 0; for (;;) { t = Infinity; for (let k = 0; k < 3; k++) { const t0 = cpu(); spin(u); t = Math.min(t, cpu() - t0); } if (t > 10) break; u *= 2; }
  const perMs = u / t;
  const fails = async (o) => { const got = []; await linear((c, m) => { if (!c) got.push(m); }, o); return got; };
  eq((await fails({ name: 'linear', make: (n) => () => spin(perMs * 80 * n / 100000) })).length, 0, 'linear work (80 ms at 100,000) passes');
  ok((await fails({ name: 'square', make: (n) => () => spin(perMs * 80 * (n / 100000) ** 2) })).some((m) => /ratio/.test(m)), 'square work (80 ms at 100,000, 720 at 300,000) fails on the ratio');
  const r = await linear(() => { throw new Error('no check expected'); }, { name: 'tiny', make: () => () => spin(10) });
  eq(r.compared, false, 'both under 20 ms: not compared, nothing checked');
  ok((await fails({ name: 'ceiling', make: (n) => () => spin(perMs * 30 * n / 100000), cap: 5 })).some((m) => /ceiling/.test(m)), 'over the ceiling fails');
  ok((await fails({ name: 'async', make: (n) => async () => { await null; spin(perMs * 80 * (n / 100000) ** 2); } })).length > 0, 'async work is awaited and timed');
  void sink;
}

// ---------- the agreement of three: over the limit is measured again, and fails only when over all three times ----------
// (no clock: a made-up timer answers each pair measurement in turn; make() is never timed)
{
  const timer = (answers) => { let k = 0; const f = async () => answers[Math.min(k++, answers.length - 1)]; f.calls = () => k; return f; };
  const run = async (answers) => { const t = timer(answers), got = []; const r = await linear((c, m) => { if (!c) got.push(m); }, { name: 'made-up', make: () => () => {}, measure: t }); return { r, got, calls: t.calls() }; };
  const slow = [100, 900, 100, 900], fine = [100, 300, 100, 300];
  { const { r, got, calls } = await run([slow, slow, fine]);
    eq([got.length, calls, r.tries], [0, 3, 3], 'slow on the first two pair measurements, linear on the third: passes after 3 measurements'); }
  { const { r, got, calls } = await run([slow, slow, slow]);
    eq([got.filter((m) => /over the limit 3 of 3 times/.test(m)).length, calls, r.tries], [1, 3, 3], 'square on every pair measurement: fails, after 3 measurements'); }
  { const { got, calls } = await run([fine]);
    eq([got.length, calls], [0, 1], 'linear on the first pair measurement: passes after 1'); }
  { const { got, calls } = await run([[10, 900, 10, 900]]);
    eq([got.length, calls], [0, 1], 'the smaller size under 20 ms: not compared, measured once'); }
}

// ---------- square costs written the way they show up in readers: each must fail linear() ----------
// a search from a position that moves on each round (its argument changes, its result is used), over text without a
// match, so each search runs to the end: about n/step searches of n characters (2026-12-02 judge's form)
const indep = [];
{
  let sink = 0;
  const text = (n) => 'ab'.repeat(n / 2);
  const FORMS = {
    'indexOf from a moving start': (s, step) => { for (let i = 0; i < s.length; i += step) sink += s.indexOf('\u0001', i); },
    'indexOf of a changing needle': (s, step) => { for (let i = 0; i < s.length; i += step) sink += s.indexOf(String.fromCharCode(1 + (i % 7)), i >> 1); },
    'lastIndexOf to a moving end': (s, step) => { for (let i = 0; i < s.length; i += step) sink += s.lastIndexOf('\u0001', s.length - 1 - (i >> 1)); },
    'slice then includes': (s, step) => { for (let i = 0; i < s.length; i += step) if (s.slice(i >> 1).includes('\u0001')) sink++; else sink += i & 1; },
    'regular expression from lastIndex': (s, step) => { const re = /\u0001/g; for (let i = 0; i < s.length; i += step) { re.lastIndex = i >> 1; sink += re.exec(s) ? 1 : i & 1; } },
  };
  for (const [name, form] of Object.entries(FORMS)) {
    // a step that makes the smaller size take at least 80 ms of processor time in one run on this machine now (its smallest of 3 then stays
    // over the 20 ms below which nothing is compared, also with every core busy; a real defect takes far more)
    let step = 4096; for (;;) { const t0 = cpu(); form(text(100000), step); if (cpu() - t0 > 80 || step <= 2) break; step >>= 1; }
    const got = []; const r = await linear((c, m) => { if (!c) got.push(m); }, { name, make: (n) => { const s = text(n); return () => form(s, step); } });
    indep.push(`${name} ${r.a.toFixed(0)}/${r.b.toFixed(0)} ms ratio ${r.ratio.toFixed(1)}${r.tries > 1 ? ` (${r.tries} tries)` : ''}`);
    ok(got.some((m) => /ratio/.test(m)), `square form caught: ${name} (${indep.at(-1)})`);
  }
  void sink;
}

// ---------- stats-notes: counts and where they are said ----------
{
  const files = {
    'src/r.js': "export function read(b) {\n  const notes = { cut: 0, deep: 0, lines: 0, 'odd-key': 0 }, other = 1;\n  notes.late = 1;\n  notes.cut++;\n  flags.push('lost');\n  if (x) flags.push(y ? 'a' : 'b');\n  flags.push('x-' + y);\n  ctx.notice({ code: 'n1', part: 1 });\n  return notes;\n}\n",
    'src/tools/t.js': "const KEYS = { lost: 'k1', a: 'k2' };\nfunction notesFor(r) {\n  const out = [];\n  if (r.notes.cut) out.push('cut');\n  const { deep } = r.notes;\n  if (r.notes['odd-key']) out.push('odd');\n  if (r.flags.includes('b')) out.push('b');\n  return out;\n}\n",
  };
  const read = (f) => { if (!(f in files)) throw new Error('none'); return files[f]; };
  const opts = { read, known: {}, knownMax: 0 };
  eq(countsOf(files['src/r.js'], 'notes').sort(), ['cut', 'deep', 'late', 'lines', 'odd-key'], 'counts: the literal\'s keys and keys written later');
  eq(codesOf(files['src/r.js'], 'flags.push'), { codes: ['lost', 'a', 'b'], dynamic: 1 }, 'codes: quoted, both sides of a choice; one made at run time');
  eq(codesOf(files['src/r.js'], 'notice').codes, ['n1'], 'codes: the code: value of an object argument');
  ok(reads('x.cut', 'cut') && reads("x['cut']", 'cut') && reads('const { a, cut } = x', 'cut') && !reads('cutting', 'cut') && !reads('lines(x)', 'lines'), 'reads: .key, [\'key\'], destructuring; not a longer name or a call');
  ok(names("{ lost: 'k1' }", 'lost') && names("x === 'b'", 'b') && !names('lostx', 'lost'), 'names: a key or a quoted string');
  const decl = (notes) => ({ t: { notes } });
  const base = { from: ['src/r.js#notes', 'src/r.js#flags.push()'], said: ['src/tools/t.js#notesFor', 'src/tools/t.js#KEYS'] };
  const r1 = check(decl(base), opts);
  eq(r1.problems.map((p) => /counts (\S+) and/.exec(p)?.[1]).sort(), ['notes.late', 'notes.lines'], 'the counts no sentence reads fail, each by name');
  eq(check(decl({ ...base, quiet: { 'notes.late': 'a late count, not a problem', 'notes.lines': 'the lines read, not a problem' } }), opts).problems, [], 'quiet counts pass');
  ok(check(decl({ ...base, quiet: { 'notes.nope': 'a count that is not there' } }), opts).problems.some((p) => /quiet notes.nope is not one of the counts/.test(p)), 'a quiet name that is not a count fails');
  ok(check(decl({ ...base, said: ['src/tools/t.js#*'], quiet: { 'notes.late': 'a late count, not a problem', 'notes.lines': 'the lines read, not a problem' } }), opts).problems.length === 0, "'#*': read anywhere in the file");
  ok(check(decl({ from: ['src/r.js#missing'], said: base.said }), opts).problems.some((p) => /no "const missing = \{ … \}"/.test(p)), 'a from that is not there fails');
  ok(check(decl({ from: base.from, said: ['src/tools/t.js#nope'] }), opts).problems.some((p) => /no function nope/.test(p)), 'a said function that is not there fails');
  { const f2 = { ...files, 'src/p.js': 'export function go() {\n  let moved = 0, smaller = 0;\n  const inner = () => { return { set: 1 }; };\n  return { pages: 1, moved, smaller };\n}\n' };
    const r2 = check({ t: { notes: { from: ['src/p.js#go:return'], said: ['src/tools/t.js#notesFor'], quiet: { 'go.pages': 'pages read, not a problem', 'go.set': 'an inner helper, not a count' } } } }, { ...opts, read: (f) => f2[f] });
    eq(r2.problems.map((p) => /counts (\S+) and/.exec(p)?.[1]).sort(), ['go.moved', 'go.smaller'], 'a returned object: its counts no sentence reads fail'); }
  const none = check({ t: {} }, opts).problems;
  ok(none.length === 1 && /no notes field/.test(none[0]) && /none: <why/.test(none[0]), 'a tool without notes fails, saying what to write');
  ok(check(decl({ ...base, quiet: ['notes.late'] }), opts).problems.some((p) => /notes.quiet is \{/.test(p)), 'quiet without a reason fails');
  ok(check(decl('none: x'), opts).problems.length === 1 && check(decl('none: its reader keeps no count'), opts).problems.length === 0, "'none:' needs a reason of a few words");
}

// ---------- the fields of TOOL_TESTS: hostile, indep, and reading the table ----------
{
  ok(/no hostile field/.test(checkDeclaration('t', undefined)) && /hostile: 'none: <why/.test(checkDeclaration('t', undefined)), 'no hostile field: a sentence that says what to write');
  eq(checkDeclaration('t', 'none: the browser reads it'), null, 'hostile none with a reason');
  ok(/unknown fields/.test(checkDeclaration('t', { read: 'src/a.js#f', arg: 'bytes', open: '<', size: 1 })), 'hostile: unknown field');
  ok(/open/.test(checkDeclaration('t', { read: 'src/a.js#f', arg: 'bytes' })), 'hostile: open is required');
  ok(/arg/.test(checkDeclaration('t', { read: 'src/a.js#f', arg: 'stream', open: '<' })), 'hostile: arg kinds');
  ok(/is not/.test(checkDeclaration('t', { read: '../x.js#f', arg: 'bytes', open: '<' })), 'hostile: a path out of the site');
  const h = { open: 'hex:ff00', deep: '[', lie: 'AB' };
  eq([input(h, 'empty', 5).length, [...input(h, 'one', 5)], [...input(h, 'open', 5)], new TextDecoder().decode(input(h, 'deep', 3)), new TextDecoder().decode(input(h, 'lie', 4)), input({ open: 'a' }, 'lie', 4)], [0, [255], [255, 0, 255, 0, 255], '[[[', 'ABaa', null], 'hostile inputs from the marks');
  ok(/no indep field/.test(indepProblem('t', undefined)), 'no indep field: a sentence');
  for (const v of ['library:@ipld/car@6.2.1', 'library:Pillow@unrecorded', 'public:fixtures/public-samples/ics', 'none: no check on record']) eq(indepProblem('t', v), null, 'indep ' + v);
  for (const v of ['library:pillow', 'none:', 'none: x', 'somewhere']) ok(indepProblem('t', v), 'indep refused: ' + v);
  eq(toolTestsOf("x\nconst TOOL_TESTS = {\n  'a': { mobile: ['x.pdf'], notes: 'none: no counts here', n: 2 }, // c\n};\n"), { a: { mobile: ['x.pdf'], notes: 'none: no counts here', n: 2 } }, 'TOOL_TESTS read as a literal');
  for (const bad of ["  'a': { x: f() },", "  'a': { x: 'a' + b },", "  'a': { x: y },"]) assert.throws(() => toolTestsOf(`const TOOL_TESTS = {\n${bad}\n};\n`), /not only literals/, 'not a literal: ' + bad), n++;
  eq(definitionOf('function a(x) {\n  return "}" + `${{ b: 1 }.b}` + /\\}/.source;\n}\nfunction b() {}\n', 'a').split('\n').length, 3, 'a function body past braces in strings, templates and regular expressions');
  eq(definitionOf("const K = { a: 'x;' };\nconst L = 1;", 'K'), "const K = { a: 'x;' }", 'a constant up to its end');
  eq(ref('src/a.js#b.push()', 'x', { calls: true }), { file: 'src/a.js', name: 'b.push', call: true, returns: false, whole: false }, 'a reference to calls');
  eq(ref('src/a.js#f:return', 'x', { calls: true }).returns, true, 'a reference to the objects a function returns');
}

// ---------- none: reasons, libraries and sample sets against the records (2026-12-02 judge) ----------
{
  const real = toolTests(), ex = { none: { notes: {}, hostile: {}, indep: {} }, byteReadsWithoutHostile: {} };
  const one = (fields) => exemptionProblems({ 'merge-pdf': { ...real['merge-pdf'], notes: 'none: x reason here', hostile: 'none: y reason here', indep: 'none: z reason here', ...fields } }, { exemptions: { none: { notes: { 'merge-pdf': 'x reason here' }, hostile: { 'merge-pdf': 'y reason here' }, indep: { 'merge-pdf': 'z reason here' } }, byteReadsWithoutHostile: {} } });
  eq(await one({}), [], 'none: reasons that are in the list pass');
  ok((await one({ notes: 'none: aaaaaaaa' })).some((p) => /notes 'none: aaaaaaaa' is not in tests\/tool-exemptions.json/.test(p)), 'a none: reason not in the list fails');
  ok((await one({ indep: 'library:madeup@9.9.9' })).some((p) => /madeup is in no research/.test(p)), 'a library no record names fails');
  ok((await one({ indep: 'library:python-docx@9.9.9' })).some((p) => /version 9.9.9 is in no record/.test(p)), 'a version no record names fails');
  ok((await one({ indep: 'public:/does/not/exist' })).some((p) => /no sample set/.test(p)), 'a sample set that is not there fails');
  ok((await one({ indep: 'public:motion-photo' })).some((p) => /no test under tests\/ reads/.test(p)), 'a sample set no test reads fails');
  const crop = await exemptionProblems({ 'crop-image': { ...real['crop-image'], hostile: 'none: the browser decodes it' } }, { exemptions: { none: { hostile: { 'crop-image': 'the browser decodes it' } }, byteReadsWithoutHostile: {} } });
  ok(crop.some((p) => /hostile none, but src\/crop-engine.js/.test(p)), 'hostile none on a tool whose scripts read bytes fails');
  eq(await exemptionProblems(real), [], 'TOOL_TESTS as it is: every none: listed, libraries and sets found');
  void ex;
}

// ---------- the hostile harness on a reader from before a fix: it must fail ----------
// Fix MP3 Tag Encoding's engine before 94ccac0a made an object per NUL of a text frame (250 MiB for 3 MB, 2026-12-02
// judge): with that engine in place of src/id3, tests/hostile.mjs must report the memory of seed-nul. Skipped (said)
// where the repository's history is not there.
{
  const { execFileSync, spawnSync } = await import('node:child_process');
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path'), { fileURLToPath } = await import('node:url');
  const site = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  let files = null;
  try { files = execFileSync('git', ['ls-tree', '--full-name', '--name-only', '94ccac0a^', '../engines/id3/src/'], { cwd: site, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean); } catch { files = null; }
  if (!files || !files.length) console.log('note: commit 94ccac0a not in this checkout: the old MP3 engine check is skipped');
  else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-hostile-old-'));
    try {
      fs.cpSync(path.join(site, 'src'), path.join(tmp, 'src'), { recursive: true });
      fs.rmSync(path.join(tmp, 'src/id3'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'src/id3'));
      for (const f of files) fs.writeFileSync(path.join(tmp, 'src/id3', path.basename(f)), execFileSync('git', ['show', `94ccac0a^:${f}`], { cwd: path.join(site, '../../..'), maxBuffer: 1 << 26 }));
      const r = spawnSync(process.execPath, [path.join(site, 'tests/hostile.mjs'), '--only', 'fix-mp3-tag-encoding'], { encoding: 'utf8', env: { ...process.env, HOSTILE_ROOT: tmp }, timeout: 600000 });
      ok(r.status === 1 && /FAIL fix-mp3-tag-encoding seed-nul: memory grew/.test(r.stdout), 'the MP3 engine from before its NUL fix fails the hostile memory check: ' + r.stdout.split('\n').filter((l) => l.startsWith('FAIL')).join(' | '));
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
}

// ---------- time is read only through tests/timing.mjs ----------
// A limit in ms on one run fails on a loaded or slow machine (six false failures on 2026-12-02). Every call of
// performance.now(), Date.now() or hrtime in tests/*.mjs and tests/*.cjs outside tests/timing.mjs must be one of
// tests/time-calls.json (the calls of 2026-12-02, by file and line text); a new one fails. That list may only shrink.
{
  const fs = await import('node:fs'), path = await import('node:path'), { fileURLToPath } = await import('node:url');
  const here = path.dirname(fileURLToPath(import.meta.url));
  const allowed = JSON.parse(fs.readFileSync(path.join(here, 'time-calls.json'), 'utf8')).calls;
  const clock = /performance\.now\(|Date\.now\(|hrtime/;
  const extra = [], gone = [];
  const files = fs.readdirSync(here).filter((x) => /\.(mjs|cjs)$/.test(x) && !['timing.mjs', 'harness.test.mjs', 'machine-slots.cjs'].includes(x));
  for (const f of files) {
    const left = [...(allowed[f] || [])];
    for (const l of fs.readFileSync(path.join(here, f), 'utf8').split('\n').map((x) => x.trim())) {
      if (l.startsWith('//') || !clock.test(l)) continue;
      const k = left.indexOf(l); if (k >= 0) left.splice(k, 1); else extra.push(`${f}: ${l.slice(0, 120)}`);
    }
    gone.push(...left.map((l) => `${f}: ${l.slice(0, 80)}`));
  }
  for (const f of Object.keys(allowed)) if (!files.includes(f)) gone.push(`${f} (file gone)`);
  // the list may only shrink: its size as on 2026-12-03 is the most it may hold (130), plus 2 of PDF Comments to Excel
  // measured inside the page (the longest gap between frames, the time each progress line appeared) and 2 of Merge & Split ICS (waiting for the page)
  const TIME_CALLS_MAX = 134, listed = Object.values(allowed).reduce((a, l) => a + l.length, 0);
  ok(listed <= TIME_CALLS_MAX, `tests/time-calls.json lists ${listed} calls, more than ${TIME_CALLS_MAX}: the list may only shrink`);
  {
    const ex = JSON.parse(fs.readFileSync(path.join(here, 'tool-exemptions.json'), 'utf8'));
    const MAX = { 'none.notes': 16, 'none.hostile': 16, 'none.indep': 27, byteReadsWithoutHostile: 2, hostileNotReached: 1 };
    const has = { 'none.notes': Object.keys(ex.none.notes).length, 'none.hostile': Object.keys(ex.none.hostile).length, 'none.indep': Object.keys(ex.none.indep).length, byteReadsWithoutHostile: Object.keys(ex.byteReadsWithoutHostile || {}).length, hostileNotReached: Object.keys(ex.hostileNotReached || {}).length };
    for (const k of Object.keys(MAX)) ok(has[k] <= MAX[k], `tests/tool-exemptions.json ${k}: ${has[k]} entries, more than ${MAX[k]}: a new exemption is added only after a judge reads it, and this number with it`);
  }
  eq(extra, [], 'a clock read in a test outside tests/timing.mjs: time the work with linear() (assert) or elapsed() (report)');
  eq(gone, [], 'tests/time-calls.json lists a call that is no longer there: take it out');
  // made-up: a new limit in each of the forms a name rule let through (2026-12-02) is a new clock read
  for (const l of ['const took = Date.now() - t0; ok(took < 500);', 'ok(performance.now() - t1 < 500)', 'const t = process.hrtime.bigint();']) ok(clock.test(l), 'seen: ' + l);
}

console.log(`square forms caught: ${indep.join('; ')}`);
console.log(`harness.test: ${n} checks (timing ratios and ceilings, counts said, hostile and indep declarations, TOOL_TESTS read as data)`);
