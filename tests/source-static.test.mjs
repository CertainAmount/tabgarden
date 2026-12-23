// Source checks of tests/e2e.cjs that need no browser and no build, run here too so a branch sees them before e2e
// (bets/webtools/checks.sh). The e2e assertions stay as they are; this file reads the same things from the source:
//   1. every tool script's import() and importAgain() has a written-out path (e2e sourceChecks: "an import() whose
//      path is not written out"), with the same reader of imports, checked on a known text first
//   2. the number of src/ files the build hashes into the manifest (build.mjs ASSET_FILES) is the number the e2e
//      asserts ("src files in manifest"): a src file added or taken out without that number fails here, not after
//      the build
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const { TOOLS } = await import(path.join(ROOT, 'tools.mjs'));
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };

// 1. (the reader of tests/e2e.cjs sourceChecks importsOf, the same expressions)
const importsOf = (code) => {
  const q = `(?:'([^'\\n]+)'|"([^"\\n]+)"|\`([^\`$\\n]+)\`)`;
  const paths = [
    ...code.matchAll(new RegExp(`^\\s*(?:import|export)\\b[^'"\`;]*?\\bfrom\\s*${q}`, 'gm')),
    ...code.matchAll(new RegExp(`^\\s*import\\s*${q}`, 'gm')),
    ...code.matchAll(new RegExp(`\\b(?:import|importAgain|import\\.meta\\.resolve)\\s*\\(\\s*${q}`, 'g')),
  ].map((m) => m[1] || m[2] || m[3]);
  const calls = [...code.matchAll(/\b(?:import|importAgain)\s*\(/g)].length, literal = [...code.matchAll(new RegExp(`\\b(?:import|importAgain)\\s*\\(\\s*${q}`, 'g'))].length;
  return { paths, unread: calls - literal };
};
// (the reader is the e2e's: the same text of its regular expressions)
const e2e = fs.readFileSync(path.join(ROOT, 'tests/e2e.cjs'), 'utf8');
for (const line of String(importsOf).split('\n').map((l) => l.trim()).filter((l) => /RegExp|matchAll/.test(l))) {
  eq(e2e.includes(line.replace(/\)\),$/, ')),')), true, `the import reader is the one in tests/e2e.cjs: ${line}`);
}
{
  const t = importsOf("import { a } from '../common.js';\nimport '../x.js';\nconst m = await import('../pdf-pages.js');\nimportAgain(\"../y.js\", import.meta, 0);\nexport { b } from `../z.js`;\nnew Worker(import.meta.resolve('../w.js'), { type: 'module' });");
  eq(t.paths.sort(), ['../common.js', '../pdf-pages.js', '../w.js', '../x.js', '../y.js', '../z.js'], 'importsOf sees static and dynamic imports and worker modules');
  eq([t.unread, importsOf('import(base + "pdf-pages.js")').unread, importsOf('importAgain(`../${name}.js`)').unread], [0, 1, 1], 'importsOf refuses a computed import');
}
// (stricter than the e2e's: a written-out path is the whole argument, a quoted text then , or ); the e2e's reader takes
// import('../' + name + '.js') as written out, since it starts with a quote: 2026-12-10, a mutation of this kind passed)
const q = `(?:'[^'\\n]+'|"[^"\\n]+"|\`[^\`$\\n]+\`)`;
const unwritten = (code) => [...code.matchAll(/\b(?:import|importAgain)\s*\(/g)].length - [...code.matchAll(new RegExp(`\\b(?:import|importAgain)\\s*\\(\\s*${q}\\s*[,)]`, 'g'))].length;
eq([unwritten("import('../a.js'); importAgain(\"../b.js\", import.meta, 0);"), unwritten("import('../' + n + '.js')"), unwritten('import(base)')], [0, 1, 1], 'a path joined to a quoted start is not written out');
const scripts = new Map(TOOLS.map((x) => [x.id, fs.readFileSync(path.join(SRC, 'tools', `${x.id}.js`), 'utf8')]));
const unread = TOOLS.filter((x) => { const t = scripts.get(x.id); return importsOf(t).unread || unwritten(t); }).map((x) => x.id);
eq(unread, [], 'tool scripts with an import() whose path is not written out (cannot check tools.mjs uses)');

// 1b. column widths looked up by a heading: the heading can be a file's own text (a Trello custom field named
// constructor gave width="function Object() …" in the .xlsx, 2026-12-17), so the table holds its own keys only:
// `const WIDE = { __proto__: null, …`, or the lookup asks hasOwnProperty first
const openWidths = (code) => [...code.matchAll(/const (WIDE|WIDTH) = \{(?! __proto__: null,)/g)].filter((w) => !code.includes(`hasOwnProperty.call(${w[1]}, h)`)).length;
eq([openWidths('const WIDE = { A: 1 }; WIDE[h] || 8'), openWidths('const WIDE = { __proto__: null, A: 1 };'), openWidths('const WIDE = { A: 1 }; hasOwnProperty.call(WIDE, h) && WIDE[h]')], [1, 0, 0], 'the reader of width tables');
eq(fs.readdirSync(SRC).filter((f) => f.endsWith('.js') && openWidths(fs.readFileSync(path.join(SRC, f), 'utf8'))), [], 'src files whose width table would answer constructor or __proto__');

// 1c. every string a tool's script reads as T.key is carried by its page: JS_KEYS of build.mjs, the jsKeys of its tools.mjs
// entry, its own strings, and next (build.mjs nextOf). One left out of the lists is undefined there, and the sentence came
// out blank or as "undefined" (2026-12-23: Split Long PDF Page before it was published, Remove Hyperlinks from Excel live)
const leftOut = (code, tool, common) => {
  const have = new Set([...common, ...(tool.jsKeys || []), ...Object.keys((tool.strings || {}).en || {}), 'next']);
  return [...new Set([...code.matchAll(/(?<![\w$.])T\.([A-Za-z_$][\w$]*)/g)].map((k) => k[1]))].filter((k) => !have.has(k));
};
eq(leftOut('note(T.one); note(fmt(T.two, {})); T.three; T.four; x.T.no; T.next', { jsKeys: ['one'], strings: { en: { three: '' } } }, ['four']), ['two'], 'the reader of T.keys: one in no list');
const build = fs.readFileSync(path.join(ROOT, 'build.mjs'), 'utf8');
const JS_KEYS = [...((/^const JS_KEYS = \[([\s\S]*?)\];/m.exec(build) || [])[1] || '').matchAll(/'([^']+)'/g)].map((k) => k[1]);
assert.ok(JS_KEYS.length > 50, 'build.mjs: const JS_KEYS = [ … ]; not found');
eq(TOOLS.flatMap((x) => leftOut(scripts.get(x.id), x, JS_KEYS).map((k) => `${x.id}: ${k}`)), [], "strings a tool's script reads that its page does not carry: put them in jsKeys of its tools.mjs entry");

// 2. ASSET_FILES read from build.mjs (its text between `const ASSET_FILES = [` and the first `];` after it), run with
// fs, path and ROOT, and a version for the npm files (those are not src/ files and are not counted)
const at = build.indexOf('const ASSET_FILES = ['), end = build.indexOf('\n];', at);
assert.ok(at >= 0 && end > at, 'build.mjs: const ASSET_FILES = [ … ]; not found');
const ASSET_FILES = new Function('fs', 'path', 'ROOT', 'pkgVer', `return [${build.slice(at + 'const ASSET_FILES = ['.length, end)}\n];`)(fs, path, ROOT, () => 'x');
const srcFiles = ASSET_FILES.filter(([file, , from]) => (from || file).startsWith('src/'));
for (const [file] of srcFiles) eq(fs.existsSync(path.join(ROOT, file)), true, `build.mjs ASSET_FILES names ${file}, which is not there`);
const m = /assert\.equal\(n, (\d+), 'src files in manifest'\)/.exec(e2e);
assert.ok(m, "tests/e2e.cjs: assert.equal(n, <number>, 'src files in manifest') not found");
eq(srcFiles.length, +m[1], `src files the build hashes into the manifest (build.mjs ASSET_FILES) = the number tests/e2e.cjs asserts: change both, with the file named in its note`);
// 3. the one query for a mouse on a wide screen: the browser checks of several tools (sheetMq in crop-pdf-e2e.cjs,
//    mkv-e2e.cjs, pdf-sig-e2e.cjs and others) ask that style.css has a single one, so a second spelling written for one
//    tool stops another tool's check (deploy 134, 2026-12-23: a max-width written into the query itself). A width limit
//    goes in an @media nested inside the block.
{
  const MQ = '(hover: hover) and (pointer: fine) and (min-width: 768px) and (not (any-pointer: coarse))';
  const spellings = (css) => [...new Set([...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/@media\s*([^{]*?)\s*\{/g)].map((m) => m[1].replace(/\s+/g, ' ')).filter((q) => /pointer:\s*fine/.test(q)))];
  eq(spellings(`/* @media (pointer: fine) { } */ @media ${MQ} { a { b: c } @media (max-width: 9px) { a { b: d } } }`), [MQ], 'a nested width limit is not a second spelling');
  eq(spellings(`@media ${MQ} { }\n@media ${MQ.replace(' and (not', ' and (max-width: 947px) and (not')} { }`).length, 2, 'a width written into the query is a second spelling');
  eq(spellings(fs.readFileSync(path.join(SRC, 'style.css'), 'utf8')), [MQ], 'style.css has one spelling of the mouse-and-wide-screen query (put a width limit in an @media nested inside it)');
  // (tests/e2e.cjs only, read above: a look through the whole tests folder would make every test file part of each deploy's
  // scope, tests/scope.test.mjs)
  eq([...new Set([...e2e.matchAll(/const MQ = '([^']*)'/g)].map((m) => m[1]))], [MQ], 'the query here is the one tests/e2e.cjs tries');
}

console.log(`source-static: ${checks} checks (import() paths written out in ${TOOLS.length} tool scripts; ${srcFiles.length} src files in the manifest)`);
