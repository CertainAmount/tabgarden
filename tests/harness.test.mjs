// The shared test helpers on made-up cases: tests/timing.mjs (a square cost is caught, a linear one passes, too short
// is not compared, the ceiling holds), tests/stats-notes.mjs (a count never said fails, said or quiet passes, codes),
// tests/hostile.mjs and tests/tool-tests.mjs (a tool line without the fields fails with a sentence that says what to
// write; heavy: the four rules for heavy files, debts that may only shrink); and the published records of wrong engines
// (research/<id>/mutation*.csv: a run that ended in an error is no catch). Exit code 0 when every case holds.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import assert from 'node:assert/strict';
import { linear, cpu } from './timing.mjs';
import { check, countsOf, codesOf, reads, names } from './stats-notes.mjs';
import { checkDeclaration, input, casesOf, seedsOf } from './hostile.mjs';
import { toolTestsOf, indepProblem, definitionOf, ref, exemptionProblems, toolTests, heavyProblem, heavyDebts } from './tool-tests.mjs';

let n = 0;
let liveScan = '';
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
  // seeds (2026-12-03): one reference or a list, each in the tool's own file tests/hostile-seeds/<id>.mjs
  ok(/own file tests\/hostile-seeds\/t\.mjs/.test(checkDeclaration('t', { read: 'src/a.js#f', arg: 'bytes', open: '<', seed: 'tests/hostile-seeds/u.mjs#jpeg' })), "hostile.seed in another tool's file: refused");
  ok(/one reference or a list/.test(checkDeclaration('t', { read: 'src/a.js#f', arg: 'bytes', open: '<', seed: [] })), 'hostile.seed: an empty list refused');
  ok(/one reference or a list/.test(checkDeclaration('t', { read: 'src/a.js#f', arg: 'bytes', open: '<', seed: ['tests/hostile-seeds/t.mjs#a', 'tests/hostile-seeds/t.mjs#a'] })), 'hostile.seed: the same seed twice refused');
  eq(seedsOf({ seed: 'x' }), ['x'], 'one seed'); eq(seedsOf({ seed: ['x', 'y'] }), ['x', 'y'], 'a list of seeds'); eq(seedsOf('none: x'), [], 'no seed');
  eq(casesOf({ seed: ['x', 'y'] }).filter((c) => c.startsWith('seed')), ['seed-open', 'seed-line', 'seed-nul', 'seed-deep', 'seed-space', 'seed-unclosed', 'seed2-open', 'seed2-line', 'seed2-nul', 'seed2-deep', 'seed2-space', 'seed2-unclosed'], 'two seeds: the bodies inside each');
  eq(casesOf({ seed: 'x' }).length, casesOf({}).length, 'one seed or none: the same cases as before');
  const two = [(b) => Uint8Array.from([1, ...b]), (b) => Uint8Array.from([2, ...b])];
  eq([[...input({ open: 'a' }, 'seed-open', 2, two)], [...input({ open: 'a' }, 'seed2-open', 2, two)], input({ open: 'a' }, 'seed3-open', 2, two), [...input({ open: 'a' }, 'seed-open', 2, two[0])]], [[1, 97, 97], [2, 97, 97], null, [1, 97, 97]], 'seed-… takes the first seed, seed2-… the second; a third that is not there: no input');
  const h = { open: 'hex:ff00', deep: '[', lie: 'AB' };
  eq([input(h, 'empty', 5).length, [...input(h, 'one', 5)], [...input(h, 'open', 5)], new TextDecoder().decode(input(h, 'deep', 3)), new TextDecoder().decode(input(h, 'lie', 4)), input({ open: 'a' }, 'lie', 4)], [0, [255], [255, 0, 255, 0, 255], '[[[', 'ABaa', null], 'hostile inputs from the marks');
  // (2026-12-09) for every reader: a run of spaces between two letters, and < & that nothing closes
  eq([new TextDecoder().decode(input(h, 'space', 6)), new TextDecoder().decode(input(h, 'unclosed', 5)), input(h, 'space', 0).length, [...input({ open: 'a' }, 'seed-space', 3, (b) => Uint8Array.from([9, ...b]))]], ['a    a', '<&<&<', 0, [9, 97, 32, 97]], 'the white space run and the unclosed marks, raw and in a seed');
  ok(['space', 'unclosed'].every((c) => casesOf({}).includes(c) && casesOf({ seed: 'x' }).includes('seed-' + c)), 'every reader gets the white space run and the unclosed marks');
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
  { // a sample set no test reads: a folder made here, beside a site with no tests (every real set is read by a test now;
    // motion-photo, the set used here before, is read by tests/name-dates.mjs since 2026-12-03)
    const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-harness-set-'));
    fs.mkdirSync(path.join(d, 'site/tests'), { recursive: true }); fs.mkdirSync(path.join(d, 'fixtures/public-samples/unread-set'), { recursive: true });
    const p = await exemptionProblems({ 'merge-pdf': { ...real['merge-pdf'], notes: 'none: x reason here', hostile: 'none: y reason here', indep: 'public:unread-set' } }, { site: path.join(d, 'site'), tools: [], exemptions: { none: { notes: { 'merge-pdf': 'x reason here' }, hostile: { 'merge-pdf': 'y reason here' }, indep: {} }, byteReadsWithoutHostile: {} } });
    fs.rmSync(d, { recursive: true, force: true });
    ok(p.some((x) => /no test under tests\/ reads/.test(x)), 'a sample set no test reads fails');
  }
  const crop = await exemptionProblems({ 'crop-image': { ...real['crop-image'], hostile: 'none: the browser decodes it' } }, { exemptions: { none: { hostile: { 'crop-image': 'the browser decodes it' } }, byteReadsWithoutHostile: {} } });
  ok(crop.some((p) => /hostile none, but src\/crop-engine.js/.test(p)), 'hostile none on a tool whose scripts read bytes fails');
  eq(await exemptionProblems(real), [], 'TOOL_TESTS as it is: every none: listed, libraries and sets found');
  void ex;
}

// ---------- heavy: every tool says how it keeps the four rules for heavy files (operator 2026-12-03) ----------
{
  ok(/no heavy field/.test(heavyProblem('t', undefined)) && /heavy: \{ big: 'tests\/<file>\.cjs#<function>' \}/.test(heavyProblem('t', undefined)), 'no heavy field: a sentence that says what to write');
  eq([heavyProblem('t', 'debt: no Stop on this page yet'), heavyProblem('t', 'none: it reads no file at all')], [null, null], 'debt: and none: with a reason');
  for (const v of ['debt: x', 'none:', 'later', 'debt:no space', 7, null, ['x']]) ok(heavyProblem('t', v), 'heavy refused: ' + JSON.stringify(v));
  ok(/unknown fields x/.test(heavyProblem('t', { big: 'tests/merge-split-ics-heavy.cjs#heavyCase', x: 1 })), 'heavy: unknown field');
  ok(/not in a tests\/\*\.cjs file/.test(heavyProblem('t', { big: 'src/heavy.js#tally' })), 'heavy.big: a source file is not a test helper');
  ok(/has no exported function nothere/.test(heavyProblem('t', { big: 'tests/merge-split-ics-heavy.cjs#nothere' })), 'heavy.big: a function that is not there');
  ok(/has no exported function heavyCase/.test(heavyProblem('t', { big: 'tests/merge-split-ics-heavy.cjs#heavyCase' })) === false, 'heavy.big: an exported function passes the form check');
  ok(/no file/.test(heavyProblem('t', { big: 'tests/none-such.cjs#f' })), 'heavy.big: a file that is not there');
  const real = toolTests();
  eq(Object.entries(real).map(([id, t]) => heavyProblem(id, t.heavy)).filter(Boolean), [], 'TOOL_TESTS as it is: every tool says heavy');
  // the tools still on debt (2026-12-03: 37 of 39; Merge & Split ICS and PDF Comments to Excel measured): this number
  // may only shrink — a new tool comes with heavy.big, an old one leaves the list when it is moved to src/heavy.js
  const HEAVY_DEBT_MAX = 37, debts = heavyDebts(real);
  ok(debts.length <= HEAVY_DEBT_MAX, `TOOL_TESTS heavy: ${debts.length} tools on debt, more than ${HEAVY_DEBT_MAX}: the list may only shrink`);
  ok(Object.values(real).filter((t) => typeof t.heavy === 'object').length >= 2, 'at least the two tools moved to src/heavy.js are measured');
  const none = await exemptionProblems({ 'merge-pdf': { ...real['merge-pdf'], heavy: 'none: a reason no judge has read' } });
  ok(none.some((p) => /heavy 'none: a reason no judge has read' is not in tests\/tool-exemptions.json none.heavy/.test(p)), 'heavy none: only with a reason a judge read (tests/tool-exemptions.json)');
}

// ---------- the hostile harness on a reader from before a fix: it must fail ----------
// Fix MP3 Tag Encoding's engine before 94ccac0a made an object per NUL of a text frame (250 MiB for 3 MB, 2026-12-02
// judge): with that engine in place of src/id3, tests/hostile.mjs must report the memory of seed-nul. Skipped (said)
// where the repository's history is not there. Only seed-nul is run (--case): the engine is older than the URL frame
// fix too, and its seed2-nul took the 180 s of its time limit (checked below on its own, at a small size).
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
      const r = spawnSync(process.execPath, [path.join(site, 'tests/hostile.mjs'), '--only', 'fix-mp3-tag-encoding', '--case', 'seed-nul'], { encoding: 'utf8', env: { ...process.env, HOSTILE_ROOT: tmp }, timeout: 600000 });
      ok(r.status === 1 && /FAIL fix-mp3-tag-encoding seed-nul: memory grew/.test(r.stdout), 'the MP3 engine from before its NUL fix fails the hostile memory check: ' + r.stdout.split('\n').filter((l) => l.startsWith('FAIL')).join(' | '));
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
}

// The second MP3 seed (a URL frame, 2026-12-09) reaches the URL frame's end: with src/id3/tags.js from before its fix
// (52c3c08f, /\0+$/ on the frame's text) the seed's NUL body takes time in the square of its size; with today's, in step.
// Small sizes, each reader from its own copy of src/ (20,000 and 40,000 bytes: the old one a few hundred ms).
{
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path'), { fileURLToPath, pathToFileURL } = await import('node:url');
  const site = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  let old = null;
  try { old = execFileSync('git', ['show', '52c3c08f:bets/webtools/site/src/id3/tags.js'], { cwd: path.join(site, '../../..'), maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { old = null; }
  if (!old) console.log('note: commit 52c3c08f not in this checkout: the URL frame seed check on the old tags.js is skipped');
  else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-hostile-url-'));
    try {
      fs.cpSync(path.join(site, 'src'), path.join(tmp, 'src'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'src/id3/tags.js'), old);
      const h = toolTests()['fix-mp3-tag-encoding'].hostile, { url } = await import('./hostile-seeds/fix-mp3-tag-encoding.mjs');
      const [file, name] = h.read.split('#');
      const times = async (root) => {
        const open = (await import(pathToFileURL(path.join(root, file)).href))[name];
        const t = [];
        for (const x of [20000, 40000].map((k) => url(input(h, 'nul', k)))) {
          let best = Infinity;
          for (let i = 0; i < 3; i++) { const a = process.cpuUsage(); try { await open(new Blob([x])); } catch {} const b = process.cpuUsage(a); best = Math.min(best, (b.user + b.system) / 1000); }
          t.push(best);
        }
        return t;
      };
      const [a, b] = await times(tmp), [c, d] = await times(site);
      ok(b > 20 && b / a > 3, `the URL frame seed on the old tags.js: ${a.toFixed(1)} and ${b.toFixed(1)} ms at 20,000 and 40,000 bytes (square: about 4)`);
      ok(d < 20 || d / c < 3, `the URL frame seed on today's tags.js: ${c.toFixed(1)} and ${d.toFixed(1)} ms`);
      console.log(`URL frame seed: old tags.js ${a.toFixed(1)}/${b.toFixed(1)} ms, today's ${c.toFixed(1)}/${d.toFixed(1)} ms`);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
}

// ---------- over the limits (tests/hostile.mjs over): declarations, the count without one, readers that must fail ----------
// (2026-12-09: a fix moved where the XFA reader checked its name limits, and a file it had refused in 0.13 s took over
// 108 s of processor time; the shared check runs each input over a declared limit and wants an answer in a sentence
// within OVER_CPU_MS of processor time)
{
  const { spawnSync, execFileSync } = await import('node:child_process');
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path'), { fileURLToPath } = await import('node:url');
  const site = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const H = await import('./hostile.mjs');
  // declarations: every key of the limits named has a case or a reason; nothing else; at least one case runs
  const L = 'src/sms-read.js#LIMITS', keys = Object.keys((await import('../src/sms-read.js')).LIMITS).map((k) => 'LIMITS.' + k);
  const all = Object.fromEntries(keys.map((k) => [k, { make: () => new Uint8Array(1), what: 'words of ' + k }]));
  eq(await H.overProblems('t', { limits: [L], cases: all }), [], 'over: a case for every key of the limits named');
  ok((await H.overProblems('t', { limits: [L], cases: { ...all, [keys[0]]: undefined } })).some((p) => /make/.test(p)), 'over: a case that is neither a skip nor { make } fails');
  { const c = { ...all }; delete c[keys[1]]; ok((await H.overProblems('t', { limits: [L], cases: c })).some((p) => p.includes(`no case for ${keys[1]}`)), 'over: a key of the limits without a case fails'); }
  ok((await H.overProblems('t', { limits: [L], cases: { ...all, 'LIMITS.other': { make: () => 0 } } })).some((p) => /not a key/.test(p)), 'over: a case for no key of the limits fails');
  ok((await H.overProblems('t', { limits: [L], cases: { ...all, [keys[0]]: 'skip: x' } })).some((p) => /reason of a few words/.test(p)), 'over: a skip without a reason fails');
  ok((await H.overProblems('t', { limits: [L], cases: Object.fromEntries(keys.map((k) => [k, 'skip: not run for a reason'])) })).some((p) => /runs nothing/.test(p)), 'over: a declaration of skips only fails');
  eq(await H.overProblems('t', { limits: ['src/vcs-read.js#MAX_ITEMS'], cases: { MAX_ITEMS: { make: () => 0, what: 'events and to-dos' } } }), [], 'over: one exported number, by its own name');
  // (2026-12-10 review: 9 of 24 changes passed: a limit given another limit's sentence with this one's value, a count
  // doubled, a note given on every file) what on every case, unless an entry of OVER_EXCEPT gives the reason; a cut
  // declares count (2 or more) and under
  {
    const one = (c, ex = {}) => H.overProblems('t', { limits: ['src/vcs-read.js#MAX_ITEMS'], cases: { MAX_ITEMS: c } }, undefined, ex);
    const has = async (c, re, ex) => (await one(c, ex)).some((p) => re.test(p));
    const mk = () => 0, ok1 = { make: mk, what: 'events and to-dos' }, cut = { ...ok1, cut: true, count: 2, under: mk };
    eq([await has({ make: mk }, /what: .* is required/), (await one({ make: mk }, { 't MAX_ITEMS what': 'a reason of some words' })).length,
      await has(ok1, /keeps that rule now/, { 't MAX_ITEMS what': 'a reason of some words' }), await has(ok1, /not a rule/, { 't MAX_ITEMS size': 'a reason of some words' }),
      await has({ make: mk, what: 'events and to-dos' }, /give the reason/, { 't MAX_ITEMS what': 'x' }), (await one({ make: mk, shows: 'events and to-dos', why: 'a reason of some words' })).length,
      (await one({ make: mk, what: ['events and to-dos', 'the most this page'] })).length, await has({ make: mk, what: ['events and to-dos', 'x'] }, /what: '<the words/)],
    [true, 0, true, true, true, 0, 0, true], 'over: what is required (shows stands in), an exception needs its reason and goes when the rule is kept; what may be a list');
    eq([(await one(cut)).length, await has({ ...cut, count: undefined }, /count: <n> \(2 or more\) is required/), await has({ ...cut, under: undefined }, /under: \(\) => <bytes> is required/),
      await has({ ...cut, count: 1 }, /2 or more/), await has({ ...ok1, count: 2 }, /of a cut case/), await has({ ...cut, under: 5 }, /under: \(\) =>/),
      (await one({ ...cut, count: undefined }, { 't MAX_ITEMS count': 'a reason of some words' })).length, await has(ok1, /count and under are rules of a cut/, { 't MAX_ITEMS under': 'a reason of some words' })],
    [0, true, true, true, true, true, 0, true], 'over: a cut declares count (2 or more) and under, or an exception for either');
    // told apart: a case's what in another case's sentence fails, unless the two are one template (numbers, and the word
    // after a number, aside)
    const o = { cases: { a: { what: 'pages, more than' }, b: { what: 'numbered objects' }, c: { what: ['cells or rows', 'past row'] } } };
    eq([H.whatOverlaps(o, { a: 'more pages, more than 5.', b: 'more numbered objects (pages, more than) 9.' }), H.whatOverlaps(o, { a: 'has 5 pages, more than 4.', b: 'has 9 pages, more than 8.' }),
      H.whatOverlaps(o, { c: '1 cell or rows past row 9.', a: '2 cells or rows past row 9, pages, more than.' }), H.templateOf('1 cell, 2,048 MiB'), H.templateOf('3 cells, 64 MiB')],
    [[['a', 'b']], [], [['c', 'a']], '# cell, # MiB', '# cell, # MiB'], 'over: a what found in the sentence of another template fails; one template of several limits does not');
  }
  eq([(await H.overProblems('t', { limits: ['src/vcs-read.js#MAX_ITEMS'], cases: { MAX_ITEMS: { make: () => 0, what: 'events and to-dos' } } })).length,
    (await H.overProblems('t', { limits: ['src/vcs-read.js#MAX_ITEMS'], cases: { MAX_ITEMS: { make: () => 0, what: 'XML' } } })).some((p) => /what: '<the words/.test(p))], [0, true], 'over: what names the limit in words of a few letters, or fails');
  // the sentence: words, a number, no placeholder left
  eq([H.sentenceProblem('a.file has more than 20,000 fields.'), !!H.sentenceProblem('a.file is damaged, sorry.'), !!H.sentenceProblem('{file} has more than 5 fields.'), !!H.sentenceProblem(null), !!H.sentenceProblem('20000')], [null, true, true, true, true], 'over: what counts as a sentence that gives the limit');
  // the sentence holds this limit's value as the page writes it, not another limit's (2026-12-10 review: cards over their
  // limit said with the checklist items' sentence, a depth over its limit with the tag's, passed on any number)
  eq([H.saysLimit('more than 250,000 cards.', 250000), H.saysLimit('more than 1,000,000 checklist items.', 250000), H.saysLimit('a file over 64 MiB.', 64 << 20),
    H.saysLimit('nested more than 1,000 deep.', 1000), H.saysLimit('more than 11,000 deep.', 1000), H.saysLimit('more than 1,000.5 deep.', 1000), H.saysLimit('a tag longer than 16 MiB.', 1000),
    H.saysLimit('values cut at 32,767 characters of an Excel cell.', 327680, '32,767 characters of an Excel cell'), H.saysLimit('more than 8 MiB.', 327680, '32,767 characters of an Excel cell')],
  [true, false, true, true, false, false, false, true, false], 'over: the sentence says the value of its own limit');
  // (2026-12-10) a size in MiB with a thousands comma, as pages write it; another size is still not this one
  eq([H.saysLimit('a sheet over 2,048 MiB.', 2 ** 31), H.saysLimit('a sheet over 2,049 MiB.', 2 ** 31), H.saysLimit('over 1,024 KiB.', 1 << 20)], [true, false, true], 'over: a size in MiB or KiB with a thousands comma');
  // (2026-12-10) a whole number of GiB; a size and its limit in two kinds of unit are found, one kind is not
  eq([H.saysLimit('larger than the 8 GiB this tool reads', 8 * 2 ** 30), H.saysLimit('larger than the 8,192 MiB', 8 * 2 ** 30), H.saysLimit('the 9 GiB', 8 * 2 ** 30)], [true, true, false], 'over: a size in GiB');
  eq([H.unitsMixed('an email in it is 600.00 MB, larger than the 512 MiB this tool reads'), H.unitsMixed('it is 600.01 MiB, larger than the 512 MiB'), H.unitsMixed('larger than 1,000 MB, the most'), H.unitsMixed(null)], ['MB and MiB', null, null, null], 'over: a sentence that writes sizes in MB and MiB is found');
  // (2026-12-10 review, second) the same mix with a no-break space, a narrow no-break space, a thin space, no space, a
  // unit in small letters, and a gigabyte beside a gibibyte; one kind with those spaces is not a mix
  eq(['600.00 MB, larger than the 512 MiB', '600.00 MB beside 512 MiB', '600.00 MB beside 512 MiB', 'it is 600.00MB, more than the 512MiB', 'it is 600.00 mb, more than the 512 MiB', 'it is 9 gb, more than the 8 GiB', 'it is 9 GB, more than the 8 gib', 'it is 600.01 MiB, larger than the 512 MiB', 'it is 9GiB, more than 8GiB', 'a 64 KiB tail of 70 kB'].map(H.unitsMixed), ['MB and MiB', 'MB and MiB', 'MB and MiB', 'MB and MiB', 'mb and MiB', 'gb and GiB', 'GB and gib', null, null, 'kB and KiB'], 'over: units mixed with other spaces, none, or small letters are found');
  ok((await H.overProblems('t', { limits: [L], cases: { ...all, [keys[0]]: { make: () => 0, shows: 'some words of it' } } })).some((p) => /why/.test(p)), 'over: shows without why fails');
  ok((await H.overProblems('t', { limits: [L], cases: { ...all, [keys[0]]: { make: () => 0, code: 5 } } })).some((p) => /refusal code/.test(p)), 'over: a code that is no text fails');
  // the readers without a declaration: listed, and their number may only go down (it was 38 of 38 before 2026-12-09)
  const OVER_NONE_MAX = 0; // (2026-12-10: Excel to VCF and XLS to XLSX declared, the last two)
  const none = await H.overUndeclared(toolTests());
  ok(none.length <= OVER_NONE_MAX, `tests/hostile.mjs over: ${none.length} readers without inputs over their limits, more than ${OVER_NONE_MAX}: declare over in the new reader's seed file (tests/hostile-seeds/<id>.mjs)`);
  console.log(`over the limits: ${none.length} readers without a declaration (at most ${OVER_NONE_MAX}): ${none.join(', ')}`);
  const run = (root, args, kill) => spawnSync(process.execPath, [path.join(site, 'tests/hostile.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, HOSTILE_ROOT: root, HOSTILE_OVER_KILL_S: String(kill) }, timeout: 300000 });
  // a reader that leaves out what is over its limit without a word: SMS Backup's reader with its depth check taken out
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-over-quiet-'));
    try {
      fs.cpSync(path.join(site, 'src'), path.join(tmp, 'src'), { recursive: true });
      const f = path.join(tmp, 'src/sms-read.js'), s = fs.readFileSync(f, 'utf8'), line = "if (d >= LIMITS.depth) throw new SmsError('too-deep', { limit: LIMITS.depth });";
      ok(s.includes(line), 'src/sms-read.js: its depth check as written');
      fs.writeFileSync(f, s.replace(line, ''));
      const r = run(tmp, ['--only', 'sms-backup-xml-to-excel', '--case', 'over:LIMITS.depth'], 30);
      ok(r.status === 1 && /FAIL sms-backup-xml-to-excel over:LIMITS.depth: .*no sentence/.test(r.stdout), 'a reader without its depth check fails over LIMITS.depth: ' + r.stdout.split('\n').filter((l) => l.startsWith('FAIL')).join(' | '));
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  // a size limit held before the file is read (2026-12-10 review: Sign PDF's 512 MiB refusal had no test): a skip that
  // says so needs sizeFirst; the check fails when it reads the file, or says the limit at the limit itself
  {
    const o = (c, sf) => ({ limits: ['src/vcs-read.js#MAX_ITEMS'], cases: { MAX_ITEMS: c }, ...(sf ? { sizeFirst: sf } : {}) });
    const skip = 'skip: too large to make; the page refuses a file over it from its size before reading it';
    const sf = (check) => ({ MAX_ITEMS: { what: 'more events than', check } });
    eq([(await H.overProblems('t', o(skip))).some((p) => /sizeFirst\['MAX_ITEMS'\] runs that check/.test(p)), (await H.overProblems('t', o(skip, sf(async () => null)))).filter((p) => /sizeFirst/.test(p)).length,
      (await H.overProblems('t', o({ make: () => 0, what: 'events and to-dos' }, sf(async () => null)))).some((p) => /for a limit whose case is a skip/.test(p))],
    [true, 0, true], 'over: a skip held before reading needs sizeFirst, and sizeFirst is for a skip');
    // (the sentence kept as one a page's function gave back, as pageCode keeps it; without that it fails: below)
    const kept = (s) => { if (s) globalThis[H.PAGE_MADE].add(s); return s; };
    const said = (f, n) => kept(f.size > n ? `a.file has more events than ${n.toLocaleString('en-US')}.` : null);
    ok(/not one the page's code made/.test((await H.sizeFirstProblems('t', 'MAX_ITEMS', { what: 'more events than', check: async (f) => (f.size > 1000 ? 'a.file has more events than 1,000.' : null) }, 1000)).problems.join(' ')), 'sizeFirst: a sentence the check writes itself (not the page\'s code) fails');
    const run = (check) => H.sizeFirstProblems('t', 'MAX_ITEMS', { what: 'more events than', check }, 1000).then((r) => r.problems.map((p) => p.replace(/:.*/s, '')).length ? r.problems.join(' | ') : 'ok');
    eq([await run(async (f) => said(f, 1000)), /read before its size/.test(await run(async (f) => { await f.arrayBuffer(); return said(f, 1000); })),
      /refused as over it/.test(await run(async (f) => said(f, 999))), /does not hold the limit/.test(await run(async (f) => said(f, 1000).replace('1,000', '2,000'))),
      /does not hold what/.test(await run(async (f) => (f.size > 1000 ? 'a.file has more pages than 1,000.' : null))), /was read/.test(await run(async (f) => { try { await f.text(); } catch { /* a reader that drops the error */ } return said(f, 1000); }))],
    ['ok', true, true, true, true, true], 'sizeFirst: a check that reads the file, refuses at the limit, or says another value or thing fails');
  }
  // the sentence made by the page's code (2026-12-10, second review: seeds that wrote it with toolString or pageSays
  // passed with the page's mapping broken): what, the value and the count must be in texts the page's functions gave back
  {
    const c = { what: 'cards, more than this page' }, said = 'a.json has more than 250,000 cards, more than this page reads from one board.';
    const pm = (made, cc = c, s = said) => H.pageMadeProblem('t', 'LIMITS.cards', cc, s, new Set(made), 250000);
    eq([pm([]), pm([said]), pm(['a.json has more than', '250,000', 'cards, more than this page reads from one board.']), pm(['a.json has cards, more than this page reads from one board.'], c, 'a.json has cards, more than this page reads from one board. (250,000)'),
      pm([said], { ...c, count: 3 }), pm([said.replace('250,000', '250,000 (3 left out)')], { ...c, count: 3 }, said.replace('250,000', '250,000 (3 left out)'))].map((x) => (x ? x.replace(/[:(].*/s, '').trim() : 'ok')),
    ['the sentence is not one the page\'s code made', 'ok', 'the limit', 'the limit', 'the count', 'ok'],
    'pageMadeProblem: a sentence no function of the page gave back, or whose value or count is not in one of its texts, fails');
    ok(Object.keys(H.PAGE_EXCEPT).length <= H.PAGE_EXCEPT_MAX && H.PAGE_EXCEPT_MAX === 0, `tests/hostile.mjs PAGE_EXCEPT: ${Object.keys(H.PAGE_EXCEPT).length} entries, at most ${H.PAGE_EXCEPT_MAX} (0 since 2026-12-10: every over case's sentence comes from the page's code)`);
    // pageCode keeps what the named functions give back (texts, lists of them, errors, thrown errors), not fmt or T
    const { pageCode } = await import('./hostile-seeds/limits.mjs');
    globalThis[H.PAGE_MADE] = new Set();
    const P = await pageCode('trello-json-to-excel', ['MiB', 'ROWS', 'WHY', 'why']);
    const s1 = P.why('a.json', { code: 'too-many-cards', limit: 250000 }), s2 = P.fmt(P.T.trCardsLimit, { file: 'b.json', limit: '1' });
    eq([globalThis[H.PAGE_MADE].has(s1), globalThis[H.PAGE_MADE].has(s2)], [true, false], 'pageCode keeps the texts of the named functions, not of fmt');
  }
  // a reader whose cut comes one level early (> made >=): its note is given at the limit itself, which under sees
  // (2026-12-10 review: a note given on every file passed, with no input under the limit)
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-over-under-'));
    try {
      fs.cpSync(path.join(site, 'src'), path.join(tmp, 'src'), { recursive: true });
      const f = path.join(tmp, 'src/car-read.js'), s = fs.readFileSync(f, 'utf8'), line = 'if (depth > LIMITS.treeDepth) { notes.deep++; return; }';
      ok(s.includes(line), 'src/car-read.js: its tree depth check as written');
      fs.writeFileSync(f, s.replace(line, line.replace('>', '>=')));
      const r = run(tmp, ['--only', 'atproto-car-to-csv', '--case', 'over:LIMITS.treeDepth'], 30);
      ok(r.status === 1 && /FAIL atproto-car-to-csv over:LIMITS\.treeDepth: .*under the limit, the page still says/.test(r.stdout), 'a reader that cuts at its limit, not past it, fails under: ' + r.stdout.split('\n').filter((l) => l.startsWith('FAIL')).join(' | '));
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  // the XFA reader of 16eb274f^ (its name limits checked after the names were keys of a map): cut off by the parent for its
  // processor time (lowered to 8 s for this check), with the parent's sentence, not the child's own (5,000 ms) one, so the
  // watch is seen to work (2026-12-10 review: ulimit -t did not stop node on this Mac; a check that took either sentence
  // passed when the run ended at 180 s of wall time); skipped (said) where the history is not there
  let old = null;
  try { old = ['pdf-forms-xfa.js', 'pdf-forms-read.js'].map((f) => [f, execFileSync('git', ['show', `16eb274f^:bets/webtools/site/src/${f}`], { cwd: path.join(site, '../../..'), maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] })]); } catch { old = null; }
  if (!old) console.log('note: commit 16eb274f not in this checkout: the old XFA reader check is skipped');
  else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-over-old-'));
    try {
      fs.cpSync(path.join(site, 'src'), path.join(tmp, 'src'), { recursive: true });
      for (const [f, b] of old) fs.writeFileSync(path.join(tmp, 'src', f), b);
      const r = run(tmp, ['--only', 'pdf-form-data-to-excel', '--case', 'over:LIMITS.fullName'], 8);
      const fail = r.stdout.split('\n').filter((l) => l.startsWith('FAIL')).join(' | '), m = /cut off by the parent at ([\d.]+) s of processor time/.exec(fail);
      ok(r.status === 1 && /FAIL pdf-form-data-to-excel over:LIMITS\.fullName: /.test(fail) && m && +m[1] >= 8 && +m[1] < 20, 'the XFA reader from before the fix of 2026-12-09 is cut off by the parent at 8 s of processor time over LIMITS.fullName: ' + fail);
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
  // measured inside the page (the longest gap between frames, the time each progress line appeared) and 2 of Merge & Split ICS (waiting for the page);
  // 16 fewer once the waits of 16 browser tests went to tests/wait.cjs (which reads no clock)
  const TIME_CALLS_MAX = 118, listed = Object.values(allowed).reduce((a, l) => a + l.length, 0);
  ok(listed <= TIME_CALLS_MAX, `tests/time-calls.json lists ${listed} calls, more than ${TIME_CALLS_MAX}: the list may only shrink`);
  {
    const ex = JSON.parse(fs.readFileSync(path.join(here, 'tool-exemptions.json'), 'utf8'));
    const MAX = { 'none.notes': 16, 'none.hostile': 13, 'none.indep': 26, 'none.heavy': 0, byteReadsWithoutHostile: 2, hostileNotReached: 1 };
    const has = { 'none.notes': Object.keys(ex.none.notes).length, 'none.hostile': Object.keys(ex.none.hostile).length, 'none.indep': Object.keys(ex.none.indep).length, 'none.heavy': Object.keys(ex.none.heavy || {}).length, byteReadsWithoutHostile: Object.keys(ex.byteReadsWithoutHostile || {}).length, hostileNotReached: Object.keys(ex.hostileNotReached || {}).length };
    for (const k of Object.keys(MAX)) ok(has[k] <= MAX[k], `tests/tool-exemptions.json ${k}: ${has[k]} entries, more than ${MAX[k]}: a new exemption is added only after a judge reads it, and this number with it`);
  }
  eq(extra, [], 'a clock read in a test outside tests/timing.mjs: time the work with linear() (assert) or elapsed() (report)');
  eq(gone, [], 'tests/time-calls.json lists a call that is no longer there: take it out');
  // made-up: a new limit in each of the forms a name rule let through (2026-12-02) is a new clock read
  for (const l of ['const took = Date.now() - t0; ok(took < 500);', 'ok(performance.now() - t1 < 500)', 'const t = process.hrtime.bigint();']) ok(clock.test(l), 'seen: ' + l);
}

// ---------- a browser that opens the live site blocks ad and statistics requests (tests/ad-block.cjs) ----------
// AdSense program policies forbid inflating ad impressions by automated means, testing on live ads included. A script
// in tests/ or research/ that names the live address (https://tabgarden.com, *.tabgarden.pages.dev) and opens a browser
// (chromium.launch(, newContext(, launchPersistentContext() must require tests/ad-block.cjs, call blockAds( at
// least once per newContext(, and pass launchArgs( to chromium.launch( (listed hosts resolve to nothing: WebSocket,
// service worker and redirect requests that context.route does not see). Not counted: whole-line comments, and the
// address given to build.mjs as SITE_URL (written into the pages, not opened). The list of scripts let through starts
// with one, each with its reason; it may only shrink.
// Limits: the address is found as written. A script that gets it only from its arguments or a data file, or builds it
// from pieces ('https://tab' + 'garden.com', a template, a join), is not seen here.
{
  const fs = await import('node:fs'), path = await import('node:path'), { fileURLToPath } = await import('node:url');
  const site = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const UNBLOCKED = {
    // the published copy of the 2026-11-28 measuring script behind offline-font-data.csv (SOURCES.md: only paths and
    // the header changed); its fixtures/ folder is not published, so it does not run from here; a new run of that
    // measurement is a new script that uses tests/ad-block.cjs
    'research/site-measurements/offline-font-data.cjs': 'published record of a past run',
  };
  const UNBLOCKED_MAX = 1;
  const LIVE = /https?:\/\/(?:[a-z0-9-]+\.)?tabgarden\.(?:com|pages\.dev)\b|\b[a-z0-9-]+\.tabgarden\.pages\.dev\b/i;
  const BROWSER = /chromium\.launch\(|launchPersistentContext\(|newContext\(/;
  const problem = (text) => {
    const code = text.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n').replace(/SITE_URL:\s*'https:\/\/tabgarden\.com'/g, '');
    if (!LIVE.test(code) || !BROWSER.test(code)) return null;
    if (!/require\((['"])(?:\.\/|\.\.\/tests\/)ad-block\.cjs\1\)/.test(code)) return 'opens the live site in a browser without tests/ad-block.cjs';
    const calls = (code.match(/blockAds\(/g) || []).length, contexts = (code.match(/newContext\(/g) || []).length;
    if (!calls || calls < contexts) return `blockAds( ${calls} times for ${contexts} newContext( calls`;
    if (/chromium\.launch\(/.test(code) && !/launchArgs\(/.test(code)) return 'chromium.launch( without launchArgs( (the listed hosts would still resolve)';
    return null;
  };
  // made-up scripts
  const launch = "const { chromium } = require('playwright-core'); const b = await chromium.launch();";
  ok(problem(`${launch} const c = await b.newContext(); await (await c.newPage()).goto('https://tabgarden.com/en/');`), 'made-up: live address and a browser, no blocking -> fails');
  ok(problem(`${launch} const p = await b.newPage(); await p.goto('https://abc123.tabgarden.pages.dev/');`), 'made-up: a deployment address -> fails');
  ok(problem(`const ads = require('./ad-block.cjs'); ${launch} const c = await b.newContext(); await ads.blockAds(c); const d = await b.newContext(); await (await d.newPage()).goto('https://tabgarden.com/');`), 'made-up: a second context without blockAds -> fails');
  ok(problem(`const ads = require('./ad-block.cjs'); ${launch} const c = await b.newContext(); await ads.blockAds(c); await (await c.newPage()).goto('https://tabgarden.com/');`), 'made-up: every context blocked but no launchArgs -> fails');
  ok(!problem(`const ads = require('./ad-block.cjs'); const { chromium } = require('playwright-core'); const b = await chromium.launch({ args: ads.launchArgs() }); const c = await b.newContext(); await ads.blockAds(c); await (await c.newPage()).goto('https://tabgarden.com/');`), 'made-up: launchArgs and every context blocked -> passes');
  ok(!problem(`${launch} const p = await b.newPage(); await p.goto('https://tab' + 'garden.com/');`), 'made-up, a known limit: an address built from pieces is not seen');
  ok(!problem(`${launch} spawnSync('node', ['build.mjs'], { env: { SITE_URL: 'https://tabgarden.com' } });`), 'made-up: SITE_URL for build.mjs only -> passes');
  ok(!problem(`// opens https://tabgarden.com\nconst r = await fetch('https://tabgarden.com/sitemap.xml');`), 'made-up: plain HTTP without a browser -> passes');
  // this checkout
  const files = [], records = [];
  for (const f of fs.readdirSync(path.join(site, 'tests'))) if (/\.(c|m)?js$/.test(f)) files.push('tests/' + f);
  const walk = (d) => { for (const e of fs.readdirSync(path.join(site, d), { withFileTypes: true })) {
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(d + '/' + e.name); } else if (/\.(c|m)?js$/.test(e.name)) files.push(d + '/' + e.name); else if (/^mutation.*\.csv$/.test(e.name)) records.push(d + '/' + e.name);
  } };
  walk('research');
  const bad = [], allowedSeen = [];
  for (const f of files) {
    if (f === 'tests/harness.test.mjs') continue; // this file's made-up scripts
    const why = problem(fs.readFileSync(path.join(site, f), 'utf8'));
    if (!why) continue;
    if (UNBLOCKED[f]) allowedSeen.push(f); else bad.push(`${f}: ${why}`);
  }
  eq(bad, [], 'a script opens the live site in a browser without blocking ad and statistics requests: use require(\'./ad-block.cjs\').blockAds(context) on each context');
  eq(Object.keys(UNBLOCKED).filter((f) => !allowedSeen.includes(f)), [], 'a script let through no longer needs it: take it off UNBLOCKED');
  ok(Object.keys(UNBLOCKED).length <= UNBLOCKED_MAX, `UNBLOCKED lists ${Object.keys(UNBLOCKED).length} scripts, more than ${UNBLOCKED_MAX}: the list may only shrink`);
  liveScan = `${files.length} scripts scanned for the live address, ${allowedSeen.length} let through`;

  // ---------- the published records of engines made wrong on purpose (research/<id>/mutation*.csv) ----------
  // A row that says caught must say what the check found. A run that ended in an error, refused every file or left no word
  // checked nothing, so it is no catch. (2026-12-23: all 29 rows of Break Links in Excel's record said caught while every
  // run had stopped at a missing folder argument, and the page gave the number. A failed assertion is a catch, whatever
  // it quotes.) And a record starts with the engine as it is, which must pass: a check that fails on it catches nothing.
  const { parseCsv } = await import('./page-claims.test.mjs');
  const FAILED = /^\s*$|^threw:|^Traceback\b|^(?:Uncaught )?(?:[A-Z]\w*)?Error\b|\bERR_[A-Z]|\bE(?:NOENT|ACCES|PERM|TIMEDOUT|PIPE|NOBUFS|MFILE)\b|\[Errno \d|^spawn|\bargument must be of type\b|\bCannot (?:find|read)\b|\bis not (?:a function|defined)\b|^(?:\d+|[Aa]ll)(?: \w+)? (?:files|workbooks|samples|inputs) refused/;
  const notRun = (text) => {
    const [head, ...rows] = parseCsv(text), at = head.indexOf('caught');
    if (at < 0) return ['no column named caught'];
    // (what was found: the words after caught, or the differences before it)
    return rows.flatMap((row, i) => {
      if (!/^yes/i.test(row[at] || '')) return [];
      const found = row.slice(at + 1).join(' ').trim(), count = row.some((v, k) => k < at && /differ|wrong|refusals/i.test(head[k]) && !/^0?$/.test(v) && !FAILED.test(v));
      return (found ? !/^AssertionError/.test(found) && FAILED.test(found) : !count) ? [`row ${i + 2} (${row[0]}): ${found.slice(0, 80) || 'nothing said'}`] : [];
    });
  };
  const passes = (text) => { const [head, first] = parseCsv(text); return !!first && first.some((x) => /^\(none\b/.test(x)) && !/^yes/i.test(first[head.indexOf('caught')] || ''); };
  // records of before this rule, without the row of the engine as it is: the list may only shrink (measure again, take it out)
  const NO_CLEAN_ROW = ['compare-excel-files', 'excel-to-markdown', 'export-excel-comments', 'json-to-excel', 'mkv-head', 'pdf-signature-check', 'unmerge-cells-and-fill', 'vcs-to-ics', 'xml-to-excel'];
  const row = (found) => notRun(`mutation,breaks,caught,first_report_line\nx,"a, b",yes,"${found}"\n`).length;
  for (const x of ['threw: The  path  argument must be of type string', 'The path argument must be of type string. Received undefined', 'Traceback (most recent call last):', 'FileNotFoundError: [Errno 2] No such file', 'TypeError: a is not iterable', 'Error [ERR_MODULE_NOT_FOUND]: Cannot find module', 'spawnSync python3 ETIMEDOUT', '100 files refused', 'all workbooks refused', '', '  ']) eq(row(x), 1, `made-up: caught with «${x}» -> fails`);
  for (const x of ['b01.xlsx: the engine threw on the cell', 'AssertionError: TypeError expected', 'AssertionError [ERR_ASSERTION]: read: TypeError', 'b01.xlsx: the saved result went', 's07.xlsx: 1 file refused that should be read', 'the error #N/A became 0']) eq(row(x), 0, `made-up: caught with «${x}» -> passes`);
  eq([notRun('file,branch\na.js,b\n').length, notRun('branch,differences,caught\na,0,yes\nb,,yes\nc,3,yes\nd,0,NO\n').length], [1, 2], 'made-up: no caught column, and caught with no difference -> fails');
  eq([passes('mutation,breaks,caught,first\n(none: the engine as it is),"nothing",,"0 problems"\nx,y,yes,z\n'), passes('mutation,breaks,caught,first\nx,y,yes,z\n'), passes('mutation,breaks,caught,first\n(none),"nothing",yes,"3 problems"\n')], [true, false, false], 'made-up: the engine as it is stands first and passes');
  ok(records.length > 10, `the records are found (${records.length})`);
  const text = new Map(records.map((f) => [f, fs.readFileSync(path.join(site, f), 'utf8')])), idOf = (f) => f.split('/')[1];
  eq(records.flatMap((f) => notRun(text.get(f)).map((x) => `${f}: ${x}`)), [], 'a published record says caught of a run that checked nothing: measure it again');
  eq(records.filter((f) => !passes(text.get(f)) && !NO_CLEAN_ROW.includes(idOf(f))), [], 'a published record without a first row «(none: the engine as it is)» that passes: run the checks on the unchanged engine first');
  eq(NO_CLEAN_ROW.filter((id) => !records.some((f) => idOf(f) === id && !passes(text.get(f)))), [], 'a record now has its first row: take it off NO_CLEAN_ROW');
  ok(NO_CLEAN_ROW.length <= 9, 'NO_CLEAN_ROW may only shrink');
  liveScan += `; ${records.length} records of wrong engines, no failed run counted as caught, ${records.length - NO_CLEAN_ROW.length} start with the engine as it is`;
}

console.log(`square forms caught: ${indep.join('; ')}`);
console.log(liveScan);
console.log(`harness.test: ${n} checks (timing ratios and ceilings, counts said, hostile and indep declarations, TOOL_TESTS read as data, live-site browsers block ads)`);
