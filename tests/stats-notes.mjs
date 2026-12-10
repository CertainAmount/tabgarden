// Every count a tool's reader keeps is said on the page (or named with why not): one shared check over TOOL_TESTS.
// A reader that counts what it left out, changed or could not read and a page that never says it gives a result that
// is wrong without a word; six of the sixteen blocking findings of the new tools of 2026-12-02 were of that kind.
//
// Each tool's line in TOOL_TESTS (tests/e2e.cjs) has a field `notes`:
//   notes: { from: ['<src file>#<name>', …], said: ['<src file>#<function>', …], quiet: ['<name>.<key>', …] }
//     from   where the counts are made: an object written `const <name> = { key: …, … }` (or `const <name> = () => ({ … })`)
//            in that file; its keys, and every key the file writes later as <name>.<key> = / ++ / += / .push( / .set( /
//            .add(, are the counts
//     said   the functions (or constants: a table of codes to sentences) that make the page's sentences from them; each
//            count must be read there as .<key>, ['<key>'] or by name in a destructuring. '<file>#*': the whole file
//            (sentences made in callbacks without a name), whole-line comments left out
//            from may also name codes: '<file>#<function>()' or '#<name>.push()' / '.add()' — the quoted codes given to
//            those calls (or their code: value); each must be written in a said function as a quoted string or a key
//     quiet  counts that need no sentence, each with why: { '<name>.<key>': '<why>' } (a total of what was read, not a
//            problem; a count said through another one)
//            from may also be '<file>#<function>:return': the keys of the object literals the function returns
//   notes: 'none: <why>'   a tool that keeps no such counts (its reader is a library, or it gives no table or file)
// A tool line without the field fails (tests/e2e.cjs file-types section), so a new tool cannot leave it out.
//
// KNOWN: counts kept and not said when this check came in (2026-12-02). They pass, each is reported, and the list may
// only shrink: a new count not said fails, and so does an entry here that is said now (take it out).
//
// Usage: node tests/stats-notes.mjs [--survey]   (--survey prints every tool's counts and where each is said)
import { toolTests, ref, definitionOf, blockEnd, readSite, noneReasons } from './tool-tests.mjs';

// confirmed: a judge checked it is counted and not said (2026-12-02); candidate: found by this check, not judged yet
const C = 'confirmed', K = 'candidate';
export const KNOWN = {
  'sign-pdf': { 'info.sigFlags': C, 'info.unsignedFields': C, 'info.lastSignatureCoversFile': C, 'info.incomplete': K },
  'fix-mp3-tag-encoding': { 'notes:unknown-id3v2-version': K, 'notes:bytes-before-first-frame': K, 'notes:v1-kept': K, 'notes:v1-field-has-v2-frame': K, 'notes:audio-section-includes-kept-bytes': K, 'notes:unknown-version': K, 'notes:footer-missing': C, 'notes:unknown-header-flags': K, 'notes:compressed-tag': K, 'notes:extended-header-odd-size': K, 'notes:extended-header-broken': K, 'notes:frame-sizes-not-synchsafe': K, 'notes:frame-sizes-synchsafe': K, 'notes:frame-overruns-tag': K, 'notes:junk-after-frames': K, 'notes:tag-size-covers-audio': K, 'notes:frame-size-fields-rewritten': K },
  'hwp-viewer': { 'newStats.dutmal': K, 'newStats.overlap': C, 'newStats.tracked': C, 'newStats.unknown': K },
  'email-file-viewer': { 'notice:emlx': K },
  'word-comments-to-excel': { 'info.objects': K, 'info.symbols': K },
  'vcf-to-excel': { 'stats.endWithout': K, 'notes.binary': C, 'notes.noVersion': K, 'notes.empty': K, 'notes.emptyAt': K, 'notes.charsets': K },
  'ics-to-csv': { 'counts.version1': C, 'counts.outsideComponents': K },
  'bookmarks-to-csv': { 'notes:encoding-guessed': K, 'notes:formula-like-cells': K },
  'excel-to-vcf': { 'stats.bdayNoYear': C },
  'fix-zip-file-names': { 'out.legacyFirst': K, 'out.changed': K },
};
const KNOWN_MAX = 41; // entries above (2026-12-02: 43 of the first survey less 3 found wrong, plus 2 from zip-names out; 2026-12-10: email notice:limit said now); it may go down, never up
// confirmed by a judge but not of the kind this check can see (a count read, then left out on one path)
export const CONFIRMED_ELSEWHERE = [
  "add-page-numbers: if (r.smaller) … else if (r.moved) (src/tools/add-page-numbers.js): a page both made smaller and moved is said only as smaller",
];

// the top-level keys of the object literal whose '{' is at text[at]
function keysAt(text, at) {
  const end = blockEnd(text, at); if (end < 0) return null;
  const body = text.slice(at + 1, end), keys = [];
  let d = 0, part = '';
  const take = () => {
    const p = part.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').trim(); part = '';
    if (!p || p.startsWith('...')) return;
    const m = /^(?:([A-Za-z_$][\w$]*)|'([^']*)'|"([^"]*)")\s*(?::|\(|$)/.exec(p);
    if (m) keys.push(m[1] || m[2] || m[3]);
  };
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "'" || c === '"' || c === '`') { let j = i + 1; for (; j < body.length && body[j] !== c; j++) if (body[j] === '\\') j++; part += body.slice(i, j + 1); i = j; continue; }
    if ('{(['.includes(c)) { const e = blockEnd(body, i); if (e < 0) throw new Error('stats-notes: a bracket that never closes (a bracket inside a comment or string?)'); part += body.slice(i, e + 1); i = e; continue; }
    if (c === ',' && !d) { take(); continue; }
    part += c;
  }
  take();
  return keys;
}
// the counts of '<file>#<name>': keys of its object literal(s) and the keys written to it later in the file
export function countsOf(text, name) {
  const esc = name.replace(/\$/g, '\\$'), keys = new Set();
  const init = new RegExp(`(?:\\b(?:const|let|var)\\s+|,\\s*)${esc}\\s*=\\s*(?:\\(\\)\\s*=>\\s*\\(\\s*)?\\{`, 'g'); // also a, name = { … } and a default value
  let m, found = false;
  while ((m = init.exec(text))) { const k = keysAt(text, m.index + m[0].length - 1); if (k) { found = true; k.forEach((x) => keys.add(x)); } }
  if (!found) return null;
  const write = new RegExp(`(?<![\\w$.])${esc}\\.([A-Za-z_$][\\w$]*)\\s*(?:=(?!=)|\\+\\+|--|\\+=|-=|\\|=|\\.push\\(|\\.set\\(|\\.add\\()`, 'g');
  while ((m = write.exec(text))) keys.add(m[1]);
  return [...keys];
}
// the codes of '<file>#<callee>()': the quoted strings given to each call of callee (name( or name.push( …), or, when the
// argument is an object, the quoted strings of its code: value ({ code: a ? 'x' : 'y' }); { codes, dynamic } where
// dynamic counts calls whose code is not written out (made at run time: not checked here, reported)
export function codesOf(text, callee) {
  const esc = callee.replace(/\$/g, '\\$').replace(/\./g, '\\.');
  const re = new RegExp(`(?<![\\w$])(?<!function )${esc}\\(`, 'g');
  const codes = new Set(); let dynamic = 0, m;
  const strings = (t) => [...t.matchAll(/'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"/g)].map((x) => x[1] ?? x[2]);
  while ((m = re.exec(text))) {
    const open = m.index + m[0].length - 1, end = blockEnd(text, open);
    if (end < 0) continue;
    let arg = text.slice(open + 1, end).trim();
    const c = /^\{[\s\S]*?(?<![\w$])code\s*:\s*/.exec(arg);
    if (c) { let v = arg.slice(c[0].length), d = 0, k = 0; for (; k < v.length; k++) { const ch = v[k]; if ('([{'.includes(ch)) d++; else if (')]}'.includes(ch)) { if (!d) break; d--; } else if (ch === ',' && !d) break; } arg = v.slice(0, k); }
    else if (arg.startsWith('{')) { dynamic++; continue; }
    // a quoted code, or a choice between quoted codes (cond ? 'a' : 'b'); anything else is made at run time
    const q = arg.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, (x) => '_'.repeat(x.length)).indexOf('?');
    if (q >= 0) arg = arg.slice(q + 1);                // the choices of cond ? 'a' : 'b', not the condition
    const lit = strings(arg), bare = arg.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, '').replace(/[\s?:()]/g, '');
    if (!lit.length || bare) { dynamic++; continue; }
    lit.forEach((x) => codes.add(x));
  }
  return { codes: [...codes], dynamic };
}
// whether a function's text names a code: as a quoted string, or as a key (code: …)
export function names(body, code) {
  const q = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`'${q}'|"${q}"`).test(body) || (/^[A-Za-z_$][\w$]*$/.test(code) && new RegExp(`(?<![\\w$.'"-])${q}\\s*:`).test(body));
}
// whether a function's text reads a key: .key / ?.key / ['key'] / { …, key, … } = or ({ key }) =>
export function reads(body, key) {
  const k = key.replace(/\$/g, '\\$');
  return new RegExp(`(?:\\?\\.|\\.)${k}(?![\\w$])|\\[['"]${k}['"]\\]`).test(body)
    || new RegExp(`\\{[^{}]*(?<![\\w$.])${k}(?![\\w$])[^{}]*\\}\\s*(?:=(?!=)|\\)\\s*=>)`).test(body);
}

export function check(tests, { read = readSite, known: KNOWN_ = KNOWN, knownMax = KNOWN_MAX } = {}) {
  const rows = [], problems = [], debts = [];
  for (const [id, t] of Object.entries(tests)) {
    const n = t.notes;
    if (n === undefined) { problems.push(`TOOL_TESTS ${id}: no notes field. Name where the reader keeps its counts and the function that makes the page's sentences: notes: { from: ['src/<file>.js#<object>'], said: ['src/tools/${id}.js#<function>'], quiet: [] }, or notes: 'none: <why the tool keeps no counts>' (tests/stats-notes.mjs)`); continue; }
    if (typeof n === 'string') { if (!/^none: \S.{7,}$/.test(n)) problems.push(`TOOL_TESTS ${id}: notes '${n}' — write 'none: <why>' (a reason of a few words) or { from, said, quiet }`); else rows.push({ id, none: n.slice(6) }); continue; }
    const extra = Object.keys(n).filter((k) => !['from', 'said', 'quiet'].includes(k));
    if (extra.length) { problems.push(`TOOL_TESTS ${id}: notes has unknown fields ${extra.join(', ')}`); continue; }
    const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
    if (n.quiet !== undefined && (Array.isArray(n.quiet) || typeof n.quiet !== 'object' || Object.values(n.quiet).some((v) => typeof v !== 'string' || v.length < 8))) { problems.push(`TOOL_TESTS ${id}: notes.quiet is { '<count>': '<why no sentence is needed>' }`); continue; }
    const from = list(n.from), said = list(n.said), quiet = Object.keys(n.quiet || {});
    if (!from.length || !said.length) { problems.push(`TOOL_TESTS ${id}: notes needs from and said`); continue; }
    const counts = [], seenNames = new Set();
    let bad = false, dynamic = 0;
    for (const f of from) {
      let r; try { r = ref(f, `TOOL_TESTS ${id} notes.from`, { calls: true }); } catch (e) { problems.push(e.message); bad = true; continue; }
      let text; try { text = read(r.file); } catch { problems.push(`TOOL_TESTS ${id}: notes.from ${r.file} not found`); bad = true; continue; }
      if (r.returns) {                                  // the keys of the objects a function returns: name.key
        const body = definitionOf(text, r.name);
        if (!body) { problems.push(`TOOL_TESTS ${id}: notes.from ${f}: no function ${r.name} in ${r.file}`); bad = true; continue; }
        const keys = new Set();
        for (const m of body.matchAll(/\breturn\s*\{/g)) (keysAt(body, m.index + m[0].length - 1) || []).forEach((k) => keys.add(k));
        if (!keys.size) { problems.push(`TOOL_TESTS ${id}: notes.from ${f}: ${r.name} returns no object literal`); bad = true; continue; }
        if (seenNames.has(r.name)) { problems.push(`TOOL_TESTS ${id}: notes.from names ${r.name} twice`); bad = true; continue; }
        seenNames.add(r.name);
        counts.push(...[...keys].map((k) => `${r.name}.${k}`));
        continue;
      }
      if (r.call) {                                     // codes given to a function: name:'code'
        const { codes, dynamic: dyn } = codesOf(text, r.name);
        if (!codes.length) { problems.push(`TOOL_TESTS ${id}: notes.from ${f}: no call of ${r.name}( with a quoted code in ${r.file}`); bad = true; continue; }
        const label = r.name.replace(/\.(push|add)$/, '');
        codes.forEach((c) => { const l = `${label}:${c}`; if (!counts.includes(l)) counts.push(l); });
        dynamic += dyn;
        continue;
      }
      if (seenNames.has(r.name)) { problems.push(`TOOL_TESTS ${id}: notes.from names ${r.name} twice`); bad = true; continue; }
      seenNames.add(r.name);
      const keys = countsOf(text, r.name);
      if (!keys) { problems.push(`TOOL_TESTS ${id}: notes.from ${f}: no "const ${r.name} = { … }" in ${r.file}`); bad = true; continue; }
      counts.push(...keys.map((k) => `${r.name}.${k}`));
    }
    const bodies = [];
    for (const s of said) {
      let r; try { r = ref(s, `TOOL_TESTS ${id} notes.said`, { whole: true }); } catch (e) { problems.push(e.message); bad = true; continue; }
      let text; try { text = read(r.file); } catch { problems.push(`TOOL_TESTS ${id}: notes.said ${r.file} not found`); bad = true; continue; }
      const body = r.whole ? text.replace(/^\s*\/\/.*$/gm, '') : definitionOf(text, r.name);
      if (!body) { problems.push(`TOOL_TESTS ${id}: notes.said ${s}: no function ${r.name} in ${r.file}`); bad = true; continue; }
      bodies.push(body);
    }
    if (bad) continue;
    if (bodies.length !== said.length) continue;
    for (const q of quiet) if (!counts.includes(q)) problems.push(`TOOL_TESTS ${id}: notes.quiet ${q} is not one of the counts (${counts.join(', ')})`);
    const saidIn = (c) => { const k = c.search(/[.:]/); return c[k] === ':' ? bodies.some((b) => names(b, c.slice(k + 1))) : bodies.some((b) => reads(b, c.slice(k + 1))); };
    const notSaid = counts.filter((c) => !quiet.includes(c) && !saidIn(c));
    const known = Object.keys(KNOWN_[id] || {});
    for (const c of notSaid) if (known.includes(c)) debts.push(`${id} ${c} (${KNOWN_[id][c]})`); else problems.push(`TOOL_TESTS ${id}: the reader counts ${c} and ${said.join(', ')} never says it. Add a sentence for it, or put it in notes.quiet if it is not a problem`);
    for (const c of known) if (!notSaid.includes(c)) problems.push(`tests/stats-notes.mjs KNOWN ${id}: ${c} is said now (or no longer counted): take it out of KNOWN`);
    rows.push({ id, counts, quiet, notSaid, dynamic });
  }
  for (const id of Object.keys(KNOWN_)) if (!tests[id]) problems.push(`tests/stats-notes.mjs KNOWN: ${id} is not a tool of TOOL_TESTS`);
  const total = Object.values(KNOWN_).reduce((a, l) => a + Object.keys(l).length, 0);
  if (total > knownMax) problems.push(`tests/stats-notes.mjs KNOWN: ${total} entries, more than ${knownMax}: the list of counts not said may only shrink`);
  return { rows, problems, debts };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { rows, problems, debts } = check(toolTests());
  if (process.argv.includes('--survey')) for (const l of noneReasons(toolTests())) console.log('none: ' + l);
  if (process.argv.includes('--survey')) for (const r of rows) console.log(r.none ? `${r.id}: none (${r.none})` : `${r.id}: ${r.counts.length} counts, quiet ${r.quiet.length}, not said: ${r.notSaid.join(', ') || '-'}`);
  for (const p of problems) console.log('FAIL ' + p);
  const declared = rows.filter((r) => !r.none);
  console.log(`confirmed by a judge, not said: ${debts.filter((d) => d.endsWith('(confirmed)')).length}; ${CONFIRMED_ELSEWHERE.join('; ')}`);
  console.log(`stats-notes: ${declared.length} tools with counts (${declared.reduce((a, r) => a + r.counts.length, 0)} counts, ${declared.reduce((a, r) => a + r.quiet.length, 0)} quiet), ${rows.length - declared.length} with none; ${debts.length} known counts not said${debts.length ? ' (' + debts.join('; ') + ')' : ''}; ${problems.length} problems`);
  process.exit(problems.length ? 1 : 0);
}
