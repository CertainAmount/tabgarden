// Unit tests of scripts/notices.mjs (offline, no browser): the real declaration passes, and every way the notices can
// drift from what is served fails. Run: node tests/notices.test.mjs   (tests/e2e.cjs sourceChecks runs it too)
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { check, loadDecl, servedFromBuild, licenseFiles, findings, dirView, fontNames } from '../scripts/notices.mjs';
import { createHash } from 'node:crypto';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const served = servedFromBuild(fs.readFileSync(path.join(ROOT, 'build.mjs'), 'utf8'));
const decl = loadDecl(ROOT);
const clone = (x) => JSON.parse(JSON.stringify(x));
const page = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const pages = { about: page(decl.notices.about), terms: page(decl.notices.terms) };
let n = 0;
const t = (name, f) => { f(); n++; console.log(`ok ${n} ${name}`); };
const has = (errs, re, what) => assert.ok(errs.some((e) => re.test(e)), `${what}: expected a problem matching ${re}, got:\n  ${errs.join('\n  ')}`);

t('build.mjs serves the packages the declaration knows, and the site\'s own WebAssembly modules', () => {
  assert.deepEqual([...new Set(served.files.filter(([s]) => s.startsWith('node_modules/')).map(([s]) => s.split('/')[1]))].sort(), ['@cantoo', 'fflate', 'pdf-lib', 'pdfjs-dist', 'xslt-polyfill']); // @cantoo/pdf-lib: Unlock PDF and Protect PDF (2026-11-30); xslt-polyfill: XML + XSLT Viewer (2026-12-02)
  assert.deepEqual(served.files.map(([s]) => s).filter((s) => s.endsWith('.wasm')).sort(), ['src/jpegtran/jpegtran.wasm', 'src/mp3peak/mp3peak.wasm', 'src/png/png-fewer.wasm', 'src/png/png-same.wasm']); // mp3peak: MP3 Volume Without Re-encoding (2026-12-11)
  assert.ok(served.files.some(([s]) => s === 'src/tools/merge-pdf.js'), 'tool scripts listed from src/tools/');
  assert.deepEqual(served.dirs.map(([s]) => s), ['node_modules/pdfjs-dist/cmaps', 'node_modules/pdfjs-dist/standard_fonts']);
});
t('the real declaration and pages match what is served', () => assert.deepEqual(check({ root: ROOT, served }), []));

// the state before 2026-11-29: only pdf-lib, PDF.js and fflate declared and listed
const OLD = ['pdf-lib', 'pdfjs', 'fflate'];
const oldList = (md) => md.split('\n').filter((l) => !(/^-\s/.test(l) && l.includes('/vendor/LICENSE-') && !OLD.some((id) => l.includes(`/vendor/${decl.components.find((c) => c.id === id).publish}`)))).join('\n');
t('before: only pdf-lib, PDF.js and fflate declared -> fails, naming each missing component', () => {
  const d = clone(decl); d.components = d.components.filter((c) => OLD.includes(c.id));
  const errs = check({ root: ROOT, served, decl: d, pages: { about: oldList(pages.about), terms: oldList(pages.terms) } });
  for (const p of ['pako', '@pdf-lib/upng', '@pdf-lib/standard-fonts', 'tslib']) has(errs, new RegExp(`package-lock.json: ${p} `), p + ' (lock)');
  for (const p of ['pako', '@pdf-lib/upng', '@pdf-lib/standard-fonts', 'tslib']) has(errs, new RegExp(`bundles npm ${p},`), p + ' (source map)');
  has(errs, /credit not claimed.*Nodeca/, 'pako credit');
  has(errs, /license comment not claimed.*Microsoft/, 'tslib notice');
  has(errs, /embedded wasm not claimed.*openjpeg/, 'OpenJPEG wasm');
  has(errs, /external\/openjpeg.*not declared/, 'OpenJPEG source');
  has(errs, /cmaps: copied folder with no declared component/, 'cmaps');
  has(errs, /standard_fonts\/LICENSE_LIBERATION: license-like file/, 'Liberation license');
  has(errs, /standard_fonts: \d+ more files not claimed/, 'Liberation fonts (after the first 8)');
  has(errs, /standard_fonts\/FoxitSerif\.pfb: not claimed/, 'Foxit font');
  console.log(`   (${errs.length} problems, first: ${errs[0]})`);
});
t('pako left out of the declaration -> fails', () => {
  const d = clone(decl); d.components = d.components.filter((c) => c.id !== 'pako');
  const errs = check({ root: ROOT, served, decl: d, pages });
  has(errs, /package-lock.json: pako /, 'lock'); has(errs, /bundles npm pako,/, 'map'); has(errs, /credit not claimed.*Nodeca/, 'credit');
  has(errs, /links \/vendor\/LICENSE-pako\.txt, which is not declared/, 'about still links it');
});
t('declared in a bundle but no trace there -> fails', () => {
  const d = clone(decl); d.components.push({ id: 'ghost', name: 'ghost', spdx: 'MIT', home: 'x', npm: 'ghost', in: 'node_modules/pdf-lib/dist/pdf-lib.esm.min.js', trace: ['ghost-lib unique string 7f3a'], license: [{ from: 'node_modules/fflate/LICENSE' }], publish: 'LICENSE-ghost.txt' });
  has(check({ root: ROOT, served, decl: d, pages }), /declared ghost but its trace "ghost-lib unique string 7f3a" is not in the file/, 'ghost');
});
t('a trace string that drifted (upng renamed its message) -> fails', () => {
  const d = clone(decl); d.components.find((c) => c.id === 'upng').trace = ['The input is not a PNG image!'];
  has(check({ root: ROOT, served, decl: d, pages }), /declared upng but its trace/, 'upng');
});
t('about page without one item, or terms with an extra link -> fails', () => {
  const about = pages.about.split('\n').filter((l) => !l.includes('LICENSE-openjpeg.txt')).join('\n');
  has(check({ root: ROOT, served, pages: { ...pages, about } }), /_about\.md: no list item links \/vendor\/LICENSE-openjpeg\.txt/, 'about');
  const terms = pages.terms.replace('- [fflate]', '- [zstd](x), BSD ([license text](/vendor/LICENSE-zstd.txt))\n- [fflate]');
  has(check({ root: ROOT, served, pages: { ...pages, terms } }), /_terms\.md: links \/vendor\/LICENSE-zstd\.txt, which is not declared/, 'terms');
  const wrong = pages.terms.replace('[tslib](https://github.com/microsoft/tslib)', '[a helper library](https://github.com/microsoft/tslib)');
  has(check({ root: ROOT, served, pages: { ...pages, terms: wrong } }), /item linking LICENSE-tslib\.txt does not name tslib/, 'name');
});

// a scratch copy of the site folder: node_modules links to the real packages, pdfjs-dist is rebuilt from links so
// one file or folder can be replaced
function scratch(edit) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'notices-'));
  for (const f of ['package-lock.json', 'third-party.json', 'build.mjs']) fs.copyFileSync(path.join(ROOT, f), path.join(d, f));
  fs.cpSync(path.join(ROOT, 'licenses'), path.join(d, 'licenses'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'fonts'), path.join(d, 'fonts'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'content/en'), path.join(d, 'content/en'), { recursive: true });
  // license texts kept beside a module's source in research/ (MP3 Volume Without Re-encoding's decoder)
  for (const c of JSON.parse(fs.readFileSync(path.join(ROOT, 'third-party.json'), 'utf8')).components || []) for (const l of c.license || []) if (l.from && l.from.startsWith('research/')) { fs.mkdirSync(path.dirname(path.join(d, l.from)), { recursive: true }); fs.copyFileSync(path.join(ROOT, l.from), path.join(d, l.from)); }
  fs.mkdirSync(path.join(d, 'src'));
  for (const e of fs.readdirSync(path.join(ROOT, 'src'))) if (e === 'png') fs.cpSync(path.join(ROOT, 'src/png'), path.join(d, 'src/png'), { recursive: true, filter: (s) => !s.includes(`${path.sep}rust${path.sep}target`) }); else fs.symlinkSync(fs.realpathSync(path.join(ROOT, 'src', e)), path.join(d, 'src', e));
  const nm = path.join(d, 'node_modules'); fs.mkdirSync(nm);
  for (const e of fs.readdirSync(path.join(ROOT, 'node_modules'))) if (e !== 'pdfjs-dist') fs.symlinkSync(fs.realpathSync(path.join(ROOT, 'node_modules', e)), path.join(nm, e));
  const pj = path.join(nm, 'pdfjs-dist'); fs.mkdirSync(pj);
  for (const e of fs.readdirSync(path.join(ROOT, 'node_modules/pdfjs-dist'))) {
    const s = fs.realpathSync(path.join(ROOT, 'node_modules/pdfjs-dist', e));
    if (e === 'standard_fonts' || e === 'build') fs.cpSync(s, path.join(pj, e), { recursive: true }); else fs.symlinkSync(s, path.join(pj, e));
  }
  edit(d);
  try { return check({ root: d }); } finally { fs.rmSync(d, { recursive: true, force: true }); }
}
t('scratch copy unchanged -> passes (the copy itself is sound)', () => assert.deepEqual(scratch(() => {}), []));
t('a new font and a new license file in a copied folder -> fails', () => {
  const errs = scratch((d) => { const f = path.join(d, 'node_modules/pdfjs-dist/standard_fonts'); fs.writeFileSync(path.join(f, 'NewSans.otf'), 'x'); fs.writeFileSync(path.join(f, 'LICENSE_NEWSANS'), 'GPL'); });
  has(errs, /standard_fonts\/NewSans\.otf: not claimed/, 'font'); has(errs, /standard_fonts\/LICENSE_NEWSANS: license-like file/, 'license');
});
t('a second embedded WebAssembly module in the worker -> fails', () => {
  const wasm = Buffer.concat([Buffer.from('\0asm\x01\0\0\0', 'latin1'), Buffer.from('qcms/src/transform.rs\0', 'latin1')]).toString('base64');
  const errs = scratch((d) => fs.appendFileSync(path.join(d, 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs'), `\nvar q="data:application/octet-stream;base64,${wasm}";\n`));
  has(errs, /embedded wasm not claimed.*qcms\/src\/transform\.rs/, 'qcms');
});
t('a new license comment in a served file -> fails', () => {
  const errs = scratch((d) => fs.appendFileSync(path.join(d, 'node_modules/pdfjs-dist/build/pdf.min.mjs'), '\n/*! zxing (c) 2020 Example, Apache-2.0 */\n'));
  has(errs, /pdf\.min\.mjs: license comment not claimed.*zxing/, 'comment');
});
t('a fetched license file that changed -> fails (sha256 pinned in the declaration)', () => {
  const errs = scratch((d) => fs.appendFileSync(path.join(d, 'licenses/openjpeg-LICENSE'), 'x'));
  has(errs, /licenses\/openjpeg-LICENSE: sha256/, 'sha');
});
// Liberation Sans: the 2.1.5 files (OFL) replace the 1.07.4 files of pdfjs-dist (Liberation Fonts license)
const OLD_FONT = path.join(ROOT, 'node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf');
t('without the replacement, the fonts pdfjs-dist ships fail on their name table', () => {
  const d = clone(decl); delete d.components.find((c) => c.id === 'liberation').replaces;
  const errs = check({ root: ROOT, served, decl: d, pages });
  has(errs, /LiberationSans-Regular\.ttf.*name table version "Version 1\.07\.4", liberation declares 2\.1\.5/, 'version');
  has(errs, /LiberationSans-Regular\.ttf.*name table license "Licensed under the Liberation Fonts license/, 'license');
});
t('the 1.07.4 font put in place of a 2.1.5 file -> fails on its sha256', () => {
  const errs = scratch((d) => fs.copyFileSync(OLD_FONT, path.join(d, 'fonts/liberation-fonts-2.1.5/LiberationSans-Regular.ttf')));
  has(errs, /replacement fonts\/liberation-fonts-2\.1\.5\/LiberationSans-Regular\.ttf has sha256/, 'sha');
});
t('the 1.07.4 font put in place with its sha256 declared too -> fails on its name table', () => {
  const errs = scratch((d) => {
    fs.copyFileSync(OLD_FONT, path.join(d, 'fonts/liberation-fonts-2.1.5/LiberationSans-Regular.ttf'));
    const j = JSON.parse(fs.readFileSync(path.join(d, 'third-party.json'), 'utf8'));
    j.components.find((c) => c.id === 'liberation').replaces.files.find((f) => f.name === 'LiberationSans-Regular.ttf').sha256 = createHash('sha256').update(fs.readFileSync(OLD_FONT)).digest('hex');
    fs.writeFileSync(path.join(d, 'third-party.json'), JSON.stringify(j));
  });
  has(errs, /LiberationSans-Regular\.ttf \(fonts\/liberation-fonts-2\.1\.5\/LiberationSans-Regular\.ttf\): name table version "Version 1\.07\.4"/, 'name table');
  assert.ok(!errs.some((e) => /has sha256/.test(e)), 'the sha256 matches the declaration here');
});
t('a replacement that adds a file instead of replacing one -> fails', () => {
  const d = clone(decl); d.components.find((c) => c.id === 'liberation').replaces.files.push({ name: 'LiberationSerif-Regular.ttf', from: 'fonts/liberation-fonts-2.1.5/LiberationSans-Regular.ttf', sha256: decl.components.find((c) => c.id === 'liberation').replaces.files[0].sha256 });
  has(check({ root: ROOT, served, decl: d, pages }), /replaces node_modules\/pdfjs-dist\/standard_fonts\/LiberationSerif-Regular\.ttf, which is not in the npm copy/, 'add');
});
t('dirView serves the four 2.1.5 fonts and the release LICENSE, everything else from npm', () => {
  const v = Object.fromEntries(dirView(ROOT, 'node_modules/pdfjs-dist/standard_fonts', decl));
  for (const s of ['Regular', 'Bold', 'Italic', 'BoldItalic']) assert.equal(v[`LiberationSans-${s}.ttf`], `fonts/liberation-fonts-2.1.5/LiberationSans-${s}.ttf`);
  assert.equal(v.LICENSE_LIBERATION, 'fonts/liberation-fonts-2.1.5/LICENSE'); assert.equal(v['FoxitSerif.pfb'], 'node_modules/pdfjs-dist/standard_fonts/FoxitSerif.pfb');
  for (const s of ['Regular', 'Bold', 'Italic', 'BoldItalic']) { const nm = fontNames(fs.readFileSync(path.join(ROOT, v[`LiberationSans-${s}.ttf`]))); assert.ok(nm[5].startsWith('Version 2.1.5') && nm[13] === 'Licensed under the SIL Open Font License, Version 1.1', s); }
});

// the site's own WebAssembly modules (src/png, src/jpegtran)
t('Rust standard library left out -> fails on the PNG modules', () => {
  const d = clone(decl); d.components = d.components.filter((c) => c.id !== 'rust-std');
  const errs = check({ root: ROOT, served, decl: d, pages });
  for (const m of ['png-same', 'png-fewer']) { has(errs, new RegExp(`${m}\\.wasm: rustc-library is not accounted for`), m + ' std'); has(errs, new RegExp(`${m}\\.wasm: rust-deps:dlmalloc \\S+ is not accounted for`), m + ' dlmalloc'); }
});
t('Rust crates left out -> fails, crate by crate', () => {
  const d = clone(decl); d.components = d.components.filter((c) => c.id !== 'png-crates');
  const errs = check({ root: ROOT, served, decl: d, pages });
  for (const c of ['zopfli', 'miniz_oxide', 'quantette']) has(errs, new RegExp(`png-fewer\\.wasm: cargo:${c} \\S+ is not accounted for`), c);
});
t('IJG libjpeg left out -> its copyright line in jpegtran.wasm is not claimed', () => {
  const d = clone(decl); d.components = d.components.filter((c) => c.id !== 'libjpeg');
  has(check({ root: ROOT, served, decl: d, pages }), /jpegtran\.wasm: copyright not claimed.*Thomas G\. Lane/, 'libjpeg');
});
t('a crate missing from THIRD-PARTY.txt (only named in passing) -> fails', () => {
  const errs = scratch((d) => { const f = path.join(d, 'src/png/THIRD-PARTY.txt'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^== zopfli /m, '== zopfli-renamed ')); });
  has(errs, /png-same\.wasm: crate zopfli \S+ has no heading in the license text of png-crates/, 'zopfli');
});
t('a new crate or C file compiled into a module -> fails', () => {
  const errs = scratch((d) => fs.appendFileSync(path.join(d, 'src/png/png-same.wasm'), Buffer.from('\0/cargo-registry/index.crates.io-0/newcrate-1.2.3/src/lib.rs\0vendor/lz4/lz4.c\0', 'latin1')));
  has(errs, /png-same\.wasm: crate newcrate 1\.2\.3 has no heading in the license text of png-crates/, 'crate'); has(errs, /png-same\.wasm: source file vendor\/lz4\/lz4\.c is not accounted for/, 'C file');
});
t('license files: every declared one plus NOTICES.txt, with the bundled notices in them', () => {
  const f = licenseFiles(ROOT);
  assert.deepEqual(Object.keys(f).sort(), [...decl.components.map((c) => c.publish), 'NOTICES.txt'].sort());
  assert.match(f['LICENSE-pako.txt'], /Vitaly Puzrin[\s\S]*Jean-loup Gailly and Mark Adler[\s\S]*This notice may not be removed or altered/);
  assert.match(f['LICENSE-tslib.txt'], /Copyright \(c\) Microsoft Corporation[\s\S]*TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION/);
  assert.match(f['LICENSE-standard-fonts.txt'], /Andrew Dillon[\s\S]*Helvetica: Copyright \(c\) 1985, 1987, 1989, 1990, 1997 Adobe Systems Incorporated/);
  assert.match(f['LICENSE-liberation.txt'], /SIL Open Font License,\s*Version 1\.1/);
  assert.match(f['LICENSE-openjpeg.txt'], /Universite catholique de Louvain[\s\S]*Mozilla Foundation/);
  assert.match(f['LICENSE-rust-std.txt'], /Rust Standard Library is dual-licensed[\s\S]*\ndlmalloc-0\.2\.14\n[\s\S]*Permission is hereby granted[\s\S]*UNICODE LICENSE V3/);
  assert.match(f['NOTICES.txt'], /OpenJPEG\n  version: 2\.5\.3, commit 6e92b398/);
  for (const c of decl.components) assert.ok(f['NOTICES.txt'].includes(`license text: ${c.publish}`), c.id);
});
t('findings: doc comments and glyph names are not license text', () => {
  assert.deepEqual(findings('/** Streaming DEFLATE compression */ e.copyright=169; x="Copyright"'), []);
});
console.log(`notices: ${n} tests passed`);
