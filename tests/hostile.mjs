// Hostile files through every tool's own reader: one shared harness over TOOL_TESTS (tests/e2e.cjs). Five new tools in
// a row each had to find, with its own generator, an input that took square time or ran out of memory; this puts the
// same set of inputs through every reader that declares itself, so a new reader cannot skip them.
//
// Each tool's line in TOOL_TESTS has a field `hostile`:
//   hostile: { read: '<src file>#<function>', arg: 'bytes' | 'blob' | 'file:<name>' | 'text', rest: [<more arguments>],
//              source: '<src file>#<function>', errors: '<src file>#<error class>', seed: 'tests/hostile-seeds/<id>.mjs#<fn>' (or a list),
//              open: '<the format's opening mark>', deep: '<a nesting mark>', lie: '<a start with a false length>' }
//     read    the function the tool gives a chosen file to (it may be async); arg: how it takes the file (Uint8Array,
//             Blob, File with that name, or decoded text); rest: the arguments after it; source: a function the page
//             puts the file through first (a byte source), when it does
//     errors  the error class the reader refuses a file with (the page turns it into a sentence); a throw of anything
//             else fails. A returned object with an `error` counts as refused
//     seed    a function of the tool's own file tests/hostile-seeds/<tool id>.mjs (helpers shared by several in
//             tests/hostile-seeds/common.mjs) that puts a body inside a valid small file of the format (an MP3 tag frame,
//             a WAV chunk, a ZIP's names …), so the inputs reach past the first bytes of the file. One file per tool
//             (2026-12-03): a seed added or changed runs that tool's e2e sections only (tests/scope.mjs seedScope)
//     open    the mark a file of the format starts with ('<', 'BEGIN:VCARD\r\n', 'hex:ffd8'); deep and lie as wanted
//   hostile: 'none: <why>'   a tool without a reader of its own; the reason must be in tests/tool-exemptions.json
// A tool line without the field fails (tests/e2e.cjs file-types section).
//
// Inputs: empty (0 bytes), one byte, then at 1,000,000 and 3,000,000 bytes (at 100,000 and 300,000 most readers took
// under 20 ms, too little to compare a time; 2026-12-02): the opening mark repeated (open), one line
// without a line end (line), NUL bytes (nul), the nesting mark repeated (deep), the false length followed by filler
// (lie), a letter, spaces and a letter (space), < & repeated (unclosed); and, with a seed, the bodies open, line, nul,
// deep, space and unclosed put inside a valid file (seed-…, and seed2-… for a second seed). Each input runs in its
// own Node process. For each: (c, first, before anything else runs in that process) the input at MEM_SIZE (3,000,000)
// bytes grows the process's peak resident size by at most RSS_BASE + RSS_PER_BYTE x MEM_SIZE; (a) it ends with a result
// or the declared error, never another throw; (b) the time at 3,000,000 is under RATIO (6.5) times the time at 1,000,000
// (tests/timing.mjs linear(), measured again when over). A tool whose inputs all come back refused (none reached the reader's inside) fails, unless
// tests/tool-exemptions.json hostileNotReached gives the reason.
//
// KNOWN: inputs that failed when this harness came in (2026-12-02). They are run and reported; the list may only
// shrink (a new failure fails, and so does an entry here that passes now).
//
// Over the limits (2026-12-09: a fix moved where a reader checked its limit, and a 4 KB file it had refused in 0.13 s
// then took over 108 s of processor time and 1 GB; the same day a fix made a square time): a tool's seed file
// tests/hostile-seeds/<id>.mjs may export `over` = { limits: ['<src file>#<exported object of limits, or one number>', …],
// cases: { '<OBJECT>.<key>' (or '<NUMBER>'): { make, says } or 'skip: <why>' } }. Every key of every object named in limits has a case
// (made from the limit's value in the source, so it stays over the limit when the value changes) or a reason it is not
// run (a file over 100 MB, a limit the read function does not hold). Each case runs in its own process (over:<key>):
// make() gives the bytes; the reader must (a) end in under OVER_CPU_MS of processor time (process.cpuUsage around the
// read call alone; the parent also reads the process's processor time every OVER_WATCH_MS (ps) and kills it past
// OVER_KILL_S seconds, so a reader that runs on for minutes fails in seconds), (b) not throw anything but its declared error, and (c) say why in a
// sentence: says(outcome) gives the sentence the page shows for that outcome (outcome: { refused, error, value };
// without says, the message of the declared error or a returned { error: '<text>' }), and that sentence must hold
// the limit's value as the page writes it (limitForms: 1,000,000, 64 MiB …), so another limit's sentence fails; a case
// whose sentence does not hold the value declares shows: '<its own words>' and why. A refusal with an error code must
// be the code the case declares (code: '<code>'): the page picks its sentence by the code.
// More forms of a case (2026-12-10):
//   make() may give a Blob-like stand-in of a file too large to make (bigFile of tests/hostile-seeds/limits.mjs: a
//     size, its first and last bytes; a whole read of it throws), given to the reader as it is (through the declared
//     source), for a size limit held before the file is read
//   rest: [<the arguments after the file>] in place of the declaration's (an option the page gives, such as the ZIP reader)
//   after: (value, input) => <outcome> puts the read value (and the input the reader was given) through the step that
//     holds the limit (a conversion, a written file), timed with the read and refused in the same ways
//   cut: true, a limit past which the page shows less and says so: the case must come back as a result (not refused),
//     and the sentence is the one that says what was cut
//   what: '<words>', the words that name what is over this limit, held by the sentence besides the value, where a
//     sentence of several limits (or of another limit of the same value) holds the value too (2026-12-10 review: an
//     archive's one sentence that lists every limit, and a table depth's sentence given for an XML depth, passed)
// 알림·잘림 시험의 문장은 화면 길로 만든다 (2026-12-10 review: 12 changes of a page's sentence passed, since the seeds put
//   the sentence together from the strings): says gives the sentence the page's own code makes (pageSays, or the page's
//   functions run by pageCode of tests/hostile-seeds/limits.mjs), not one a seed writes from tools.mjs keys
// A tool with a reader and no `over` is listed as "no limit inputs" with the count; that count may only go down
// (OVER_NONE_MAX in tests/harness.test.mjs).
//
// Usage: node tests/hostile.mjs [--only <tool id>,…] [--case <case>,…] [--jobs n] [--table]
//   --case: only these inputs (seed-nul …, over:LIMITS.fields …, or over for all of a tool's limit inputs); a part of a
//   tool's inputs, so the check that some reached the inside and
//   the KNOWN entries of cases not run are not looked at (tests/harness.test.mjs runs one input of an old reader)
//   HOSTILE_ROOT=<folder with src/>: read the tools' modules from there (tests/harness.test.mjs puts a reader from
//   before a fix there to show the harness fails on it)
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { toolTests, ref, SITE } from './tool-tests.mjs';
import { linear } from './timing.mjs';

export const SIZES = [1000000, 3000000], MEM_SIZE = 3000000;
// 3 times the input: about 3 times the time when linear, 9 when square. At these sizes the garbage collector's share
// grows with the heap (ics-to-csv's repeated BEGIN:VCALENDAR: 6.3 with every core busy, in processor time), so the
// limit is 6.5, still well under 9
export const RATIO = 6.5;
export const RSS_BASE = 32 * 1048576, RSS_PER_BYTE = 40;
// space and unclosed (2026-12-09): a run of white space inside a text (a, spaces, a: /^\s+|\s+$/ and /\s*\n\s*/ look
// at the whole run from each of its places), and opening marks no closing mark follows (<&<&…: /<[^>]*>/ and
// /&[^;]*;/ look to the end from each). Readers already shipped had patterns of these shapes (Bookmarks to CSV's
// description and address, found with a seed that puts the body there), and in seeds the unclosed body, written as
// references, made six XML readers hold every replaced piece to the end (290 to 440 MiB at 3,000,000 bytes)
export const RAW = ['empty', 'one', 'open', 'line', 'nul', 'deep', 'lie', 'space', 'unclosed'], SEEDED = ['seed-open', 'seed-line', 'seed-nul', 'seed-deep', 'seed-space', 'seed-unclosed'];
export const CASES = [...RAW, ...SEEDED];
// the seeds a declaration names (hostile.seed: one reference or a list; 2026-12-03: Crop & Rotate Image's broken
// orientation tag had taken the place of its plain JPEG); the cases of a tool: the bodies inside each seed, seed-… for
// the first, seed2-…, seed3-… for the others
export const seedsOf = (h) => (h && typeof h === 'object' && h.seed ? (Array.isArray(h.seed) ? h.seed : [h.seed]) : []);
export const casesOf = (h) => [...RAW, ...seedsOf(h).slice(1).reduce((a, _, k) => a.concat(SEEDED.map((c) => c.replace(/^seed-/, `seed${k + 2}-`))), [...SEEDED])];
// (2026-12-09: vcf-to-excel deep left the list: 257 MiB, now 68 MiB, src/vcard.js store())
export const KNOWN = {};
const KNOWN_MAX = 0;                                    // the number of entries above; it may go down, never up

// ---------- over the limits ----------
// generous on purpose: a refusal reads at most a little past the limit; the 2026-12-09 regression took over 108,000 ms
export const OVER_CPU_MS = 5000;
// the parent kills the process at this much processor time: the whole process (imports, making the input, the read),
// so a reader that would run for minutes fails in seconds. HOSTILE_OVER_KILL_S may lower it, never raise it.
// (Not ulimit -t: on this Mac, node under sh's ulimit -t 2 ran on past it, where python was stopped by SIGXCPU; a
// review of 2026-12-10. So the parent reads the child's processor time with ps every OVER_WATCH_MS.)
export const OVER_KILL_S = Math.min(30, +(process.env.HOSTILE_OVER_KILL_S || 30));
export const OVER_WATCH_MS = 250;
// processor time of a process in seconds, as ps writes it ([[dd-]hh:]mm:ss.cc); null when it is gone
export function cpuSecondsOf(pid) {
  return new Promise((resolve) => execFile('ps', ['-o', 'cputime=', '-p', String(pid)], (err, out) => {
    const t = String(out || '').trim();
    if (err || !t) return resolve(null);
    const [d, rest] = t.includes('-') ? t.split('-') : ['0', t];
    resolve(rest.split(':').reduce((a, x) => a * 60 + Number(x), 0) + Number(d) * 86400);
  }));
}
// the sentence of an input killed by the parent for its processor time
export const cutOffSaid = (key, s) => `over ${key}: cut off by the parent at ${s.toFixed(2)} s of processor time (read with ps; limit ${OVER_KILL_S} s): the reader did not answer in time`;
export const seedFile = (id) => `tests/hostile-seeds/${id}.mjs`;
// the over declaration of a tool (null: none), read from its seed file when there is one
export async function overOf(id, site = SITE) {
  const f = path.join(site, seedFile(id));
  if (!fs.existsSync(f)) return null;
  const m = await import(pathToFileURL(f).href);
  return m.over === undefined ? null : m.over;
}
// how a limit's value may be written in a sentence: with thousands commas as the pages write numbers (1,000,000), as
// it is (1000000), and a size in MiB or KiB when it is a whole number of them (64 MiB, 16 KiB)
export function limitForms(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return [];
  const f = [n.toLocaleString('en-US'), String(n)];
  // (2026-12-10) also with thousands commas, as pages write their numbers (2,048 MiB)
  if (n >= 1048576 && n % 1048576 === 0) f.push(`${n / 1048576} MiB`, `${(n / 1048576).toLocaleString('en-US')} MiB`);
  if (n >= 1024 && n % 1024 === 0) f.push(`${n / 1024} KiB`, `${(n / 1024).toLocaleString('en-US')} KiB`);
  return [...new Set(f)];
}
// whether the sentence says the limit: one of its forms, not part of a longer number (2026-12-10 review: a sentence
// with any number in it passed, so a refusal with another limit's sentence, cards over their limit said as checklist
// items, passed); shows: the declared words instead, for a limit whose value the sentence does not hold
const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function saysLimit(said, n, shows) {
  if (typeof said !== 'string') return false;
  if (shows !== undefined) return said.includes(shows);
  return limitForms(n).some((f) => new RegExp(`(?<![0-9.,])${escRe(f)}(?![0-9]|[.,][0-9])`).test(said));
}
// the value of a limit key of a declaration (LIMITS.cards, MAX_ITEMS), from the source the seed reads
export async function limitValue(over, key, site = SITE) {
  for (const l of over.limits || []) {
    const r = ref(l, 'over.limits'), obj = (await import(pathToFileURL(path.join(site, r.file)).href))[r.name];
    if (typeof obj === 'number' && key === r.name) return obj;
    if (obj && typeof obj === 'object' && key.startsWith(r.name + '.')) return obj[key.slice(r.name.length + 1)];
  }
  return undefined;
}
// a sentence: words, a space, a number (the limit), no {placeholder} left
export const sentenceProblem = (s) => typeof s !== 'string' ? 'no sentence' : s.length < 20 || !/[A-Za-z]{2,}\s+\S/.test(s) ? `not a sentence: ${JSON.stringify(s).slice(0, 120)}` : /\{[a-z]+\}/i.test(s) ? `a placeholder left in: ${s.slice(0, 120)}` : !/\d/.test(s) ? `no number (the limit) in: ${s.slice(0, 160)}` : null;
// what is wrong with a tool's over declaration ([] when nothing); limits: the objects it names, by reference
export async function overProblems(id, over, site = SITE) {
  const p = [], at = `${seedFile(id)} over`;
  if (!over || typeof over !== 'object' || !Array.isArray(over.limits) || !over.limits.length || !over.cases || typeof over.cases !== 'object') return [`${at}: { limits: ['src/<file>.js#<LIMITS>'], cases: { '<LIMITS>.<key>': { make, says } | 'skip: <why>' } }`];
  const keys = [];
  for (const l of over.limits) {
    let r; try { r = ref(l, `${at}.limits`); } catch (e) { p.push(e.message); continue; }
    if (!r.file.startsWith('src/')) { p.push(`${at}.limits ${l}: an object of the site's source (src/)`); continue; }
    const obj = (await import(pathToFileURL(path.join(site, r.file)).href))[r.name];
    if (typeof obj === 'number') { keys.push(r.name); continue; } // one exported number (MAX_BYTES): its own name
    if (!obj || typeof obj !== 'object') { p.push(`${at}.limits ${l}: not an exported object or number`); continue; }
    for (const k of Object.keys(obj)) keys.push(`${r.name}.${k}`);
  }
  for (const k of keys) if (!(k in over.cases)) p.push(`${at}: no case for ${k} (an input over it, or 'skip: <why>')`);
  if (!Object.values(over.cases).some((c) => c && typeof c === 'object')) p.push(`${at}: every case is a skip: a declaration that runs nothing is no declaration (leave over out)`);
  for (const [k, c] of Object.entries(over.cases)) {
    if (!keys.includes(k)) p.push(`${at}.cases.${k}: not a key of the limits it names`);
    else if (typeof c === 'string') { if (!/^skip: \S.{7,}$/.test(c)) p.push(`${at}.cases.${k}: 'skip: <why>' (a reason of a few words)`); }
    else if (!c || typeof c.make !== 'function' || (c.says !== undefined && typeof c.says !== 'function') || (c.after !== undefined && typeof c.after !== 'function')) p.push(`${at}.cases.${k}: { make: () => <bytes>, says: (outcome) => <the sentence>, after?: (value) => <outcome of the step that holds the limit> }`);
    else if (c.rest !== undefined && !Array.isArray(c.rest)) p.push(`${at}.cases.${k}: rest: [<the arguments after the file>]`);
    else if (c.cut !== undefined && (c.cut !== true || c.code !== undefined)) p.push(`${at}.cases.${k}: cut: true (a result that says what was cut), without a refusal code`);
    else if (c.code !== undefined && (typeof c.code !== 'string' || !c.code)) p.push(`${at}.cases.${k}: code: '<the refusal code of this limit>'`);
    else if (c.shows !== undefined && (typeof c.shows !== 'string' || c.shows.length < 8 || typeof c.why !== 'string' || !/\S.{7,}/.test(c.why))) p.push(`${at}.cases.${k}: shows: '<words of that sentence alone>' with why: '<why the limit's value is not in it>'`);
    else if (c.what !== undefined && (typeof c.what !== 'string' || c.what.length < 8)) p.push(`${at}.cases.${k}: what: '<the words that name what is over this limit, in its sentence alone>'`);
  }
  return p;
}
export const overCases = (over) => (over && over.cases ? Object.entries(over.cases).filter(([, c]) => typeof c === 'object').map(([k]) => 'over:' + k) : []);
// the tools with a reader that declare no over (the number tests/harness.test.mjs keeps from growing)
export async function overUndeclared(tests, site = SITE) {
  const out = [];
  for (const [id, t] of Object.entries(tests)) if (t.hostile && typeof t.hostile === 'object' && !(await overOf(id, site))) out.push(id);
  return out;
}

const mark = (s) => (s.startsWith('hex:') ? Uint8Array.from(s.slice(4).match(/../g) || [], (h) => parseInt(h, 16)) : new TextEncoder().encode(s));
const repeat = (u, n) => { const o = new Uint8Array(n); if (!u.length) return o; for (let i = 0; i < n; i += u.length) o.set(u.subarray(0, Math.min(u.length, n - i)), i); return o; };
// the input of a case at size n (null: the declaration has no mark or seed for it); seed: the declared seed function,
// or the list of them (seed-… takes the first, seed2-… the second …)
export function input(h, c, n, seed = null) {
  const sm = /^seed(\d*)-(.+)$/.exec(c);
  if (sm) { const k = sm[1] ? +sm[1] - 1 : 0, fn = Array.isArray(seed) ? seed[k] : k === 0 ? seed : null; if (!fn) return null; const body = input(h, sm[2], n); return body && fn(body); }
  const open = mark(h.open);
  if (c === 'empty') return new Uint8Array(0);
  if (c === 'one') return open.subarray(0, 1);
  if (c === 'open') return repeat(open, n);
  if (c === 'line') return repeat(new TextEncoder().encode('a'), n);
  if (c === 'nul') return new Uint8Array(n);
  if (c === 'deep') return h.deep ? repeat(mark(h.deep), n) : null;
  if (c === 'space') { const o = repeat(new TextEncoder().encode(' '), n); if (n) { o[0] = 97; o[n - 1] = 97; } return o; }
  if (c === 'unclosed') return repeat(new TextEncoder().encode('<&'), n);
  if (c === 'lie') { if (!h.lie) return null; const l = mark(h.lie), o = repeat(new TextEncoder().encode('a'), Math.max(n, l.length)); o.set(l); return o; }
  throw new Error('no case ' + c);
}
export function checkDeclaration(id, h) {
  if (h === undefined) return `TOOL_TESTS ${id}: no hostile field. Name the function the tool gives a chosen file to, so the shared hostile inputs run through it: hostile: { read: 'src/<file>.js#<function>', arg: 'bytes', errors: 'src/<file>.js#<ErrorClass>', seed: 'tests/hostile-seeds/<tool id>.mjs#<a valid file around a body>', open: '<opening mark of the format>' }, or hostile: 'none: <why the tool has no reader of its own>' (tests/hostile.mjs)`;
  if (typeof h === 'string') return /^none: \S.{7,}$/.test(h) ? null : `TOOL_TESTS ${id}: hostile '${h}' — write 'none: <why>' (a reason of a few words) or { read, arg, open, … }`;
  const extra = Object.keys(h).filter((k) => !['read', 'arg', 'source', 'rest', 'errors', 'seed', 'open', 'deep', 'lie'].includes(k));
  if (extra.length) return `TOOL_TESTS ${id}: hostile has unknown fields ${extra.join(', ')}`;
  try {
    ref(h.read, `TOOL_TESTS ${id} hostile.read`);
    if (h.errors) ref(h.errors, `TOOL_TESTS ${id} hostile.errors`);
    if (h.source) ref(h.source, `TOOL_TESTS ${id} hostile.source`);
    if (h.seed !== undefined && (Array.isArray(h.seed) ? !h.seed.length || new Set(h.seed).size !== h.seed.length : typeof h.seed !== 'string')) return `TOOL_TESTS ${id}: hostile.seed is one reference or a list of different ones`;
    for (const sd of seedsOf(h)) if (ref(sd, `TOOL_TESTS ${id} hostile.seed`).file !== `tests/hostile-seeds/${id}.mjs`) return `TOOL_TESTS ${id}: hostile.seed is a function of the tool's own file tests/hostile-seeds/${id}.mjs`;
  } catch (e) { return e.message; }
  if (!/^(bytes|blob|text|file:[^/\\]+)$/.test(h.arg || '')) return `TOOL_TESTS ${id}: hostile.arg must be bytes, blob, text or file:<name>`;
  if (typeof h.open !== 'string' || !h.open) return `TOOL_TESTS ${id}: hostile.open (the opening mark of the format) is required`;
  if (h.rest !== undefined && !Array.isArray(h.rest)) return `TOOL_TESTS ${id}: hostile.rest must be a list`;
  return null;
}

// ---------- one input in this process (--child <id> <case>) ----------
async function child(id, c) {
  const h = toolTests()[id].hostile, root = process.env.HOSTILE_ROOT || SITE;
  const load = async (s, what) => { const r = ref(s, what); return (await import(pathToFileURL(path.join(r.file.startsWith('tests/') ? SITE : root, r.file)).href))[r.name]; };
  const fn = await load(h.read, 'read');
  if (typeof fn !== 'function') throw new Error(`${h.read}: not an exported function`);
  const Err = h.errors ? await load(h.errors, 'errors') : null;
  if (h.errors && typeof Err !== 'function') throw new Error(`${h.errors}: not an exported class`);
  const through = h.source ? await load(h.source, 'source') : (x) => x;
  const seed = await Promise.all(seedsOf(h).map((sd) => load(sd, 'seed')));
  const wrap = (u) => {
    if (h.arg === 'bytes') return through(u);
    if (h.arg === 'blob') return through(new Blob([u]));
    if (h.arg === 'text') return through(new TextDecoder().decode(u));
    return through(new File([u], h.arg.slice(5)));
  };
  const out = { id, case: c, outcomes: [], problems: [] };
  if (c.startsWith('over:')) {
    const key = c.slice(5), oc = ((await overOf(id)) || { cases: {} }).cases[key];
    if (!oc || typeof oc !== 'object') { out.problems.push(`no over case ${key}`); return out; }
    // bytes, or a stand-in of a file too large to make (given as it is)
    const made = await oc.make(), u = made instanceof Uint8Array ? made : { length: made && made.size }, arg = made instanceof Uint8Array ? wrap(made) : through(made);
    const o = { refused: false, error: null, value: null };
    const isRefusal = (v) => v && typeof v === 'object' && v.error;
    const t0 = process.cpuUsage();
    try {
      o.value = await fn(arg, ...(oc.rest || h.rest || []));
      if (oc.after && !isRefusal(o.value)) o.value = await oc.after(o.value, arg);
      if (isRefusal(o.value)) { o.refused = true; o.error = o.value.error; }
    }
    catch (e) { if (Err && e instanceof Err) { o.refused = true; o.error = e; } else out.problems.push(`threw ${e && e.name}: ${String(e && e.message).slice(0, 160)} (${u.length} bytes)`); }
    const t1 = process.cpuUsage(t0);
    out.cpuMs = +((t1.user + t1.system) / 1000).toFixed(1); out.bytes = u.length;
    if (oc.cut && o.refused) out.problems.push(`over ${key}: refused, the case declares a cut (a result that says what was cut)`);
    out.outcomes.push(o.refused ? 'refused' : 'result');
    let said = null;
    try { said = oc.says ? await oc.says(o) : o.refused ? (typeof o.error === 'string' ? o.error : o.error && o.error.message) : null; } catch (e) { said = null; out.problems.push(`says threw: ${e.message}`); }
    out.said = typeof said === 'string' ? said.slice(0, 200) : said;
    if (!out.problems.length) { const sp = sentenceProblem(said); if (sp) out.problems.push(`over ${key} (${u.length.toLocaleString('en-US')} bytes, ${out.outcomes[0]}): ${sp}`); }
    // the refusal of this limit: a reader that refuses with an error code must give the code the case declares, since a
    // page's sentence is chosen by the code and filled with the error's own limit, so a sentence of another limit can
    // still hold this limit's value (2026-12-10 review: cards over their limit refused as too-many-items, said as
    // "more than 250,000 checklist items")
    const code = o.refused && o.error && typeof o.error === 'object' ? o.error.code : undefined;
    out.code = code;
    if (!out.problems.length && code !== undefined && oc.code !== code) out.problems.push(`over ${key}: refused as ${JSON.stringify(code)}, ${oc.code === undefined ? "the case declares no code: code: '<the refusal code of this limit>'" : `the case declares ${JSON.stringify(oc.code)}`}`);
    if (!out.problems.length && oc.code !== undefined && !o.refused) out.problems.push(`over ${key}: not refused, the case declares the code ${JSON.stringify(oc.code)}`);
    // the sentence of this limit: its value written as the page writes it (or the words declared for it)
    if (!out.problems.length) {
      const n = await limitValue(await overOf(id), key);
      if (!saysLimit(said, n, oc.shows)) out.problems.push(`over ${key}: the sentence does not say this limit (${oc.shows !== undefined ? JSON.stringify(oc.shows) : limitForms(n).join(' or ')}): ${String(said).slice(0, 200)}`);
      else if (oc.what !== undefined && !said.includes(oc.what)) out.problems.push(`over ${key}: the sentence does not name what is over this limit (${JSON.stringify(oc.what)}): ${String(said).slice(0, 200)}`);
    }
    if (out.cpuMs >= OVER_CPU_MS) out.problems.push(`over ${key}: ${out.cpuMs.toFixed(0)} ms of processor time to answer (${u.length.toLocaleString('en-US')} bytes; limit ${OVER_CPU_MS})`);
    return out;
  }
  const once = async (u) => {
    try { const v = await fn(wrap(u), ...(h.rest || [])); return v && typeof v === 'object' && v.error ? 'refused' : 'result'; }
    catch (e) { if (Err && e instanceof Err) return 'refused'; return `threw ${e && e.name}: ${String(e && e.message).slice(0, 120)}`; }
  };
  const sized = c !== 'empty' && c !== 'one';
  const inputs = sized ? SIZES.map((n) => input(h, c, n, seed)) : [input(h, c, 0, seed)];
  if (inputs.some((u) => u === null)) { out.skipped = true; return out; }
  if (sized) {
    // memory first, in a process that has run nothing else yet: the input at MEM_SIZE once, measured as growth of the
    // peak resident size over the most held before (imports, the inputs)
    const big = input(h, c, MEM_SIZE, seed);
    const before = Math.max(process.resourceUsage().maxRSS * 1024, process.memoryUsage().rss);
    const o = await once(big);
    if (o.startsWith('threw')) out.problems.push(`${o} (${big.length} bytes)`);
    const grew = Math.max(0, process.resourceUsage().maxRSS * 1024 - before), limit = RSS_BASE + RSS_PER_BYTE * MEM_SIZE;
    out.grewMiB = +(grew / 1048576).toFixed(1);
    if (grew > limit) out.problems.push(`memory grew ${out.grewMiB} MiB at ${MEM_SIZE.toLocaleString('en-US')} bytes (limit ${(limit / 1048576).toFixed(0)} MiB)`);
  }
  for (const u of inputs) { const o = await once(u); out.outcomes.push(o); if (o.startsWith('threw')) out.problems.push(`${o} (${u.length} bytes)`); }
  if (sized && !out.problems.length) {
    const t = await linear((ok, m) => { if (!ok) out.problems.push(m); }, { name: 'time', make: (n) => { const u = inputs[SIZES.indexOf(n)]; return () => once(u); }, sizes: SIZES, ratio: RATIO, cap: 10000 });
    out.ms = [t.a, t.b];
  }
  return out;
}

// ---------- every declared tool, each input in its own process ----------
function runChild(id, c) {
  return new Promise((resolve) => {
    const args = [fileURLToPath(import.meta.url), '--child', id, c];
    // an over case: watched by this process, killed past OVER_KILL_S seconds of processor time
    const over = c.startsWith('over:');
    const p = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let so = '', se = '', cut = null, reading = false;
    const kill = setTimeout(() => p.kill('SIGKILL'), 180000);
    const watch = over ? setInterval(async () => {
      if (reading || cut) return;
      reading = true;
      const s = await cpuSecondsOf(p.pid);
      reading = false;
      if (s !== null && s >= OVER_KILL_S && p.exitCode === null) { cut = s; p.kill('SIGKILL'); }
    }, OVER_WATCH_MS) : null;
    p.stdout.on('data', (d) => (so += d)); p.stderr.on('data', (d) => (se += d));
    p.on('close', (code, sig) => {
      clearTimeout(kill); if (watch) clearInterval(watch);
      const line = so.trim().split('\n').pop();
      const cpuOut = cut !== null ? cutOffSaid(c.slice(5), cut) : null;
      try { resolve(JSON.parse(line)); } catch { resolve({ id, case: c, outcomes: [], problems: [cpuOut || (sig ? `ended by ${sig} (over 180 s, or out of memory)` : `exit ${code}: ${(se || so).trim().slice(-300)}`)] }); }
    });
  });
}
export async function main(argv) {
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const tests = toolTests(), only = opt('--only') ? opt('--only').split(',') : null, cases = opt('--case') ? opt('--case').split(',') : null, jobs = +(opt('--jobs') || Math.min(4, os.cpus().length));
  const ex = JSON.parse(fs.readFileSync(path.join(SITE, 'tests/tool-exemptions.json'), 'utf8')), notReached = ex.hostileNotReached || {};
  const known = process.env.HOSTILE_ROOT ? {} : KNOWN;   // a reader from elsewhere: every failure is reported as one
  const problems = [], declared = [], none = [];
  for (const [id, t] of Object.entries(tests)) {
    const p = checkDeclaration(id, t.hostile);
    if (p) problems.push(p); else if (typeof t.hostile === 'string') none.push(id); else if (!only || only.includes(id)) declared.push(id);
  }
  // over the limits: each reader's declaration (its seed file), its problems, and the readers without one
  const overs = {}, overNone = [];
  for (const [id, t] of Object.entries(tests)) {
    if (!t.hostile || typeof t.hostile !== 'object') continue;
    const o = await overOf(id);
    if (!o) { overNone.push(id); continue; }
    overs[id] = o;
    if (declared.includes(id)) problems.push(...await overProblems(id, o));
  }
  const allCases = (id) => [...casesOf(tests[id].hostile), ...overCases(overs[id])];
  const wanted = (c) => !cases || cases.includes(c) || (c.startsWith('over:') && cases.includes('over'));
  const caseList = Object.fromEntries(declared.map((id) => [id, allCases(id).filter(wanted)]));
  if (cases) for (const c of cases) if (!declared.some((id) => (c === 'over' ? overCases(overs[id]).length : allCases(id).includes(c)))) problems.push(`--case ${c}: no tool run has that input`);
  const queue = declared.flatMap((id) => caseList[id].map((c) => [id, c])), results = [];
  await Promise.all(Array.from({ length: Math.max(1, jobs) }, async () => { for (let j; (j = queue.shift());) results.push(await runChild(...j)); }));
  results.sort((a, b) => declared.indexOf(a.id) - declared.indexOf(b.id) || caseList[a.id].indexOf(a.case) - caseList[a.id].indexOf(b.case));
  const failed = [], knownSeen = [];
  for (const r of results) {
    if (!r.problems.length) continue;
    const line = `${r.id} ${r.case}: ${r.problems.join('; ')}`;
    if ((known[r.id] || []).includes(r.case)) knownSeen.push(line); else failed.push(line);
  }
  // how far the inputs got: a sized input that came back as a result at both sizes reached the reader's inside
  const reached = Object.fromEntries(declared.map((id) => [id, results.filter((r) => r.id === id && !r.skipped && r.case !== 'empty' && r.case !== 'one' && r.outcomes.length === 2 && r.outcomes.every((o) => o === 'result')).length]));
  const compared = results.filter((r) => r.ms && r.ms[0] >= 20).length;
  for (const id of cases ? [] : declared) {
    if (!reached[id] && !notReached[id]) problems.push(`${id}: none of its sized inputs came back as a result (all refused at the start): declare hostile.seed (tests/hostile-seeds/<id>.mjs), or give the reason in tests/tool-exemptions.json hostileNotReached`);
    if (reached[id] && notReached[id]) problems.push(`tests/tool-exemptions.json hostileNotReached.${id}: ${reached[id]} inputs reach it now: take it out`);
  }
  for (const [id, l] of Object.entries(known)) {
    if (!tests[id]) problems.push(`tests/hostile.mjs KNOWN: ${id} is not a tool of TOOL_TESTS`);
    else if (!only || only.includes(id)) for (const c of l) if ((!cases || cases.includes(c)) && !results.some((r) => r.id === id && r.case === c && r.problems.length)) problems.push(`tests/hostile.mjs KNOWN ${id} ${c}: passes now (or was not run): take it out of KNOWN`);
  }
  const total = Object.values(KNOWN).reduce((a, l) => a + l.length, 0);
  if (total > KNOWN_MAX) problems.push(`tests/hostile.mjs KNOWN: ${total} entries, more than ${KNOWN_MAX}: the list may only shrink`);
  if (argv.includes('--table')) for (const r of results) console.log(`${r.id}\t${r.case}\t${r.skipped ? 'not declared' : r.outcomes.join('/')}\t${r.ms ? r.ms.map((x) => x.toFixed(1)).join('/') + ' ms' : r.cpuMs != null ? `${r.cpuMs.toFixed(1)} ms CPU, ${r.bytes.toLocaleString('en-US')} bytes` : ''}\t${r.grewMiB ?? ''}${r.said !== undefined ? JSON.stringify(r.said) : ' MiB'}\t${r.problems.join('; ')}`);
  for (const l of knownSeen) console.log('known: ' + l);
  for (const l of [...problems, ...failed]) console.log('FAIL ' + l);
  const ran = results.filter((r) => !r.skipped).length;
  const mem = results.filter((r) => r.grewMiB != null).sort((a, b) => b.grewMiB - a.grewMiB)[0];
  console.log(`reached the inside (sized inputs that came back as a result): ${declared.map((id) => `${id} ${reached[id]}`).join(', ')}`);
  const overRun = results.filter((r) => r.case.startsWith('over:')), slowest = overRun.filter((r) => r.cpuMs != null).sort((a, b) => b.cpuMs - a.cpuMs)[0];
  const skips = Object.entries(overs).filter(([id]) => declared.includes(id)).reduce((a, [, o]) => a + Object.values(o.cases || {}).filter((c) => typeof c === 'string').length, 0);
  console.log(`over the limits: ${Object.keys(overs).length} readers declare inputs over their limits (${overRun.length} run here, the most processor time ${slowest ? `${slowest.id} ${slowest.case.slice(5)} ${slowest.cpuMs.toFixed(0)} ms` : '-'}, limit ${OVER_CPU_MS} ms; ${skips} limits not run, each with a reason); ${overNone.length} readers with no limit inputs: ${overNone.join(', ')}`);
  console.log(`hostile: ${declared.length} readers, ${ran} inputs run (${results.length - ran} without a mark or seed), ${Object.values(reached).reduce((a, b) => a + b, 0)} reached the inside on ${Object.values(reached).filter(Boolean).length} readers, ${compared} with the smaller size over 20 ms (ratio compared); ${none.length} tools with none; most memory at 3,000,000 bytes ${mem ? `${mem.id} ${mem.case} ${mem.grewMiB} MiB` : '-'}; ${knownSeen.length} known failures, ${failed.length + problems.length} problems`);
  return failed.length + problems.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  if (process.argv[2] === '--child') child(process.argv[3], process.argv[4]).then((o) => { console.log(JSON.stringify(o)); process.exit(0); }, (e) => { console.log(JSON.stringify({ id: process.argv[3], case: process.argv[4], outcomes: [], problems: [`harness: ${e.message}`] })); process.exit(0); });
  else main(process.argv.slice(2)).then((code) => process.exit(code));
}
