// PDF Form Data to Excel in Node: every made-up form (research/pdf-form-data-to-excel/make_samples.py, values known) is
// read with the site's reader (src/pdf-forms-read.js) and compared field by field with expected.json; the table is
// written as .xlsx and CSV in both row choices and each copy is judged by research/pdf-form-data-to-excel/check.py
// (zipfile, ElementTree and csv; nothing shared with the page), which is first given broken copies and must report
// each. A second reader, pdf-lib's form API, reads the same files. Encrypted copies are made by a third program
// (@cantoo/pdf-lib, AES-128 and AES-256). Every count the reader keeps has a sentence; limits, refusals, the memory of
// files over a limit and the time on long inputs are checked. XFA forms: the values of their data against a second
// reader (research/pdf-form-data-to-excel/xfa_independent.py) on made-up forms and on copies of the public IRS forms;
// copies of the reader with one rule changed must each be seen.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/pdf-form-data-to-excel');
const R = await import(pathToFileURL(path.join(ROOT, 'src/pdf-forms-read.js')).href);
const S = await import(pathToFileURL(path.join(ROOT, 'src/pdf-forms-sheet.js')).href);
const fflate = await import(pathToFileURL(path.join(ROOT, 'node_modules/fflate/esm/index.mjs')).href);
const { TOOLS } = await import(pathToFileURL(path.join(ROOT, 'tools.mjs')).href);
const { linear } = await import(pathToFileURL(path.join(ROOT, 'tests/timing.mjs')).href);
const { encryptedForm } = await import(pathToFileURL(path.join(ROOT, 'tests/pdf-forms-encrypt.mjs')).href);
const require = createRequire(import.meta.url);
const PL = require(path.join(ROOT, 'node_modules/pdf-lib'));
const CANTOO = require(path.join(ROOT, 'node_modules/@cantoo/pdf-lib'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pf-'));
const DEV = path.join(tmp, 'samples'), OUT = path.join(tmp, 'out');
fs.mkdirSync(OUT);
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV, '--heavy'], { stdio: 'ignore' });
const HEAVY = path.join(DEV, 'heavy');
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const bytesOf = (f, dir = DEV) => new Uint8Array(fs.readFileSync(path.join(dir, f)));
const read = (f, dir) => R.readForm(bytesOf(f, dir));
const check = (srcs, copy, view) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--copy', copy, '--view', view, DEV, ...srcs], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 600000 }));
const entry = TOOLS.find((x) => x.id === 'pdf-form-data-to-excel'), STR = entry.strings.en;
const fmt = (s, v) => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m));
// the page's sentence for a file not read (the same table of codes as src/tools/pdf-form-data-to-excel.js WHY)
const WHY = { empty: 'pfEmpty', 'not-pdf': 'pfNotPdf', 'too-large': 'pfBig', damaged: 'pfDamaged', password: 'pfPassword', 'no-copy': 'pfNoCopy', encryption: 'pfEncryption', 'text-too-long': 'pfTextLimit', 'too-many-fields': 'pfFieldsLimit', 'too-many-pages': 'pfPagesLimit', 'unpacked-too-large': 'pfUnpacked', memory: 'pfMemory', unverifiable: 'pfUnverifiable', 'name-too-long': 'pfNameLimit', 'names-too-long': 'pfNamesLimit', 'too-many-parts': 'pfPartsLimit', 'too-many-choices': 'pfChoicesLimit', 'too-deep': 'pfDepthLimit' };
const pageSrc = fs.readFileSync(path.join(ROOT, 'src/tools/pdf-form-data-to-excel.js'), 'utf8');
for (const [code, key] of Object.entries(WHY)) ok(pageSrc.includes(`'${code}': '${key}'`) || pageSrc.includes(`${code}: '${key}'`), `the page says ${code} with ${key}`);
const why = (f, e) => fmt(STR[WHY[e.code]], { file: f, mib: (e.limit || 0) / 1048576, limit: e.limit || 0 });
const docOf = async (f, dir) => { const r = await read(f, dir); return r.error ? { name: f, code: r.error.code, why: why(f, r.error) } : { name: f, read: r }; };
let saved = 0;
async function save(t, sum, kind, bom = true) {
  const p = path.join(OUT, `copy-${saved++}.${kind}`);
  const blob = kind === 'xlsx' ? await S.xlsxBlob(t, sum, { fflate }) : (await S.csvBlob(t, { bom })).blob;
  fs.writeFileSync(p, Buffer.from(await blob.arrayBuffer()));
  return p;
}

// ---------- every sentence is there ----------
for (const [, , key] of [...S.FIELD_FLAGS, ...S.FILE_NOTES]) ok(typeof STR[key] === 'string' && STR[key].length > 10, 'tools.mjs has ' + key);
for (const k of Object.values(WHY)) ok(typeof STR[k] === 'string', 'tools.mjs has ' + k);
{
  const r = await read('f08-odd-values.pdf');
  eq(Object.keys(r.counts).filter((k) => !S.FILE_NOTES.some(([f]) => f === k) && !(k in S.COUNTS_NOT_SAID)), [], 'every count of the reader is said or named in COUNTS_NOT_SAID');
  const flags = new Set(Object.values(EXP).flatMap((e) => (e.fields || []).flatMap((x) => x[5])));
  eq([...flags].filter((f) => !S.FIELD_FLAGS.some(([g]) => g === f)), [], 'every note of a field has a sentence (FIELD_FLAGS)');
  const src = fs.readFileSync(path.join(ROOT, 'src/pdf-forms-read.js'), 'utf8');
  const pushed = [...src.matchAll(/flags\.push\('([a-z-]+)'\)/g)].map((m) => m[1]);
  eq([...new Set(pushed)].filter((f) => !S.FIELD_FLAGS.some(([g]) => g === f)).sort(), [], 'every flag the reader can set is in FIELD_FLAGS');
}

// ---------- the encodings: PDFDocEncoding against pdf-lib's table and PDF.js's rule ----------
{
  const pl = require(path.join(ROOT, 'node_modules/pdf-lib/cjs/utils/pdfDocEncoding.js')).pdfDocEncodingDecode;
  // (pdf-lib maps 16h to 17h and 7F, 9F, AD to U+FFFD; ISO 32000-1 D.2 leaves 7F, 9F and AD undefined and 16h is
  // SYNCHRONOUS IDLE: this reader keeps the byte's own character there, as PDF.js does)
  const differ = [];
  for (let b = 0; b < 256; b++) if (R.decodeText(Uint8Array.of(b)).text !== pl(Uint8Array.of(b)) && ![0x16, 0x7f, 0x9f, 0xad].includes(b)) differ.push(b.toString(16));
  eq(differ, [], 'PDFDocEncoding = pdf-lib\'s table but 16, 7F, 9F, AD');
  eq([0x16, 0x7f, 0x9f, 0xad].map((b) => R.decodeText(Uint8Array.of(b)).text.charCodeAt(0)), [0x16, 0x7f, 0x9f, 0xad], 'undefined codes kept');
  eq(R.decodeText(Uint8Array.of(0xfe, 0xff, 0, 0x41, 0xd8, 0x3d, 0xde, 0x00)).text, 'A😀', 'UTF-16BE with a pair');
  eq(R.decodeText(Uint8Array.of(0xfe, 0xff, 0, 0x1b, 0, 0x6b, 0, 0x6f, 0, 0x1b, 0, 0x41)).text, 'A', 'a language mark is not text');
  eq(R.decodeText(Uint8Array.of(0xef, 0xbb, 0xbf, 0xed, 0x95, 0x9c)).text, '한', 'UTF-8 with its mark');
  eq(R.richText('<p>a &lt;b&gt; &amp; &#x48;&#105;</p><p>two</p>'), 'a <b> & Hi\ntwo', 'rich text: tags out, entities back, paragraphs as lines');
  eq(R.nameText('Caf#c3#a9'.replace(/#([0-9a-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16)))), 'Café', 'a UTF-8 name');
  lines.push('PDFDocEncoding: 252 of 256 codes as pdf-lib\'s table, the 4 it maps elsewhere kept as PDF.js does; UTF-16BE, UTF-8, language marks, rich text, names');
}

// ---------- the judge first: broken copies of a right table must each be reported ----------
{
  const docs = [await docOf('f01-form.pdf'), await docOf('f02-form.pdf')];
  const col = (t, h) => t.header.indexOf(h);
  const MUTANTS = [
    ['a value one letter short', (t) => { t.rows[0][col(t, 'applicant.name.first')] = 'Min'; }],
    ['a check box flipped', (t) => { t.rows[1][col(t, 'agree')] = 'Yes'; }],
    ['radio buttons empty', (t) => { t.rows[0][col(t, 'size')] = ''; }],
    ['two columns swapped', (t) => { const a = col(t, 'country'), b = col(t, 'days'); [t.header[a], t.header[b]] = [t.header[b], t.header[a]]; }],
    ['a row missing', (t) => { t.rows.splice(1, 1); t.length--; }],
    ['a note dropped', (t) => { t.rows[0][3] = ''; }],
    ['line break lost', (t) => { t.rows[0][col(t, 'notes')] = 'Line one Line two'; }],
    ['zeros or a sign lost', (t) => { t.rows[0][col(t, 'amount')] = '1234.50'; }],
  ];
  for (const [what, f] of MUTANTS) {
    const t = await S.table(docs); f(t);
    const c = check(docs.map((d) => d.name), await save(t, S.summary(docs), 'xlsx'), 'form');
    ok(!c.same, 'check.py misses a broken copy: ' + what);
  }
  lines.push(`check.py reported each of ${MUTANTS.length} broken copies (${MUTANTS.map((m) => m[0]).join(', ')})`);
}

// ---------- every made-up file: fields as expected.json says, then saved and judged ----------
let fields = 0, files = 0, refused = 0;
const allNames = Object.keys(EXP);
for (const [f, x] of Object.entries(EXP)) {
  const r = await read(f);
  if (x.refuse) { eq(r.error && r.error.code, x.refuse, f + ': refused as ' + x.refuse); refused++; continue; }
  ok(!r.error, f + ': read ' + JSON.stringify(r.error));
  eq(r.pages, x.pages, f + ': pages');
  eq(r.fields.map((y) => [y.name, y.kind, y.value, y.shown, y.page, y.flags]), x.fields, f + ': every field');
  eq(!!r.xfa, !!x.xfa, f + ': XFA'); eq(!!r.xfaDynamic, !!x.xfaDynamic, f + ': dynamic XFA'); eq(!!r.repaired, !!x.repaired, f + ': repaired'); eq(!!r.encrypted, !!x.encrypted, f + ': encrypted');
  eq(r.xfaData, x.xfaData || '', f + ': what became of the XFA data'); eq(r.fromXfa, !!x.fromXfa, f + ': fields from the XFA data');
  if (x.counts) for (const [k, v] of Object.entries(x.counts)) eq(r.counts[k], v, `${f}: ${k}`);
  fields += x.fields.length; files++;
}
lines.push(`${files} made-up forms: ${fields} fields, each name, kind, value, shown text, page and note as expected.json; ${refused} files refused with the expected code (password, no copying, empty, not a PDF, damaged)`);

// ---------- XFA forms: the data's values, against a second reader (research/pdf-form-data-to-excel/xfa_independent.py) ----------
// The made-up XFA forms (x01 … x07, x09 … x11, f06, f07), the public IRS Forms W-9 and W-4 as published (their XFA data blank) and
// XFA-only filled copies of them made by xfa_independent.py: the page's reader and the second reader (Python's standard
// library: its own search of the PDF, zlib, ElementTree) give the same names and values in the same order, and the
// copies the values put in. research/pdf-form-data-to-excel/xfa-independent.csv records the run; it must be what this
// run gives. Then the comparison is shown to see mistakes: copies of the reader with one rule changed each give values
// the second reader does not.
{
  const XC = await import(pathToFileURL(path.join(RES, 'xfa_compare.mjs')).href);
  const PUBX = path.join(tmp, 'xfa-public');
  execFileSync('python3', ['-I', path.join(RES, 'xfa_independent.py'), 'public', PUBX, path.join(XC.PUBLIC, 'fw9.pdf'), path.join(XC.PUBLIC, 'fw4.pdf'), '10'], { stdio: 'ignore' });
  const files = XC.filesOf(DEV, PUBX), filled = JSON.parse(fs.readFileSync(path.join(PUBX, 'xfa-public-expected.json'), 'utf8'));
  const { rows, differences } = await XC.compare(R.readForm, files, filled);
  eq(differences, [], 'XFA data: the page and the second reader give the same values');
  eq(XC.csvOf(rows), fs.readFileSync(path.join(RES, 'xfa-independent.csv'), 'utf8'), 'research/pdf-form-data-to-excel/xfa-independent.csv is this run');
  const sum = (g, k) => rows.filter((r) => r[1] === g).reduce((a, r) => a + (Number(r[k]) || 0), 0);
  // the copies of the public forms: no AcroForm field, so every value is a field of the table
  for (const f of fs.readdirSync(PUBX).filter((x) => x.endsWith('.pdf'))) {
    const r = await read(f, PUBX);
    ok(!r.error && r.fromXfa && r.fields.length === filled[f].length && r.fields.every((x, i) => x.kind === 'xfa' && x.name === filled[f][i][0] && x.value === filled[f][i][1]), `${f}: its XFA values are the fields`);
  }
  // the public forms read are the ones research/pdf-form-data-to-excel/public-files.csv names, byte for byte (its sha256)
  const listed = fs.readFileSync(path.join(RES, 'public-files.csv'), 'utf8').trim().split('\n').slice(1).map((l) => l.split(','));
  for (const f of ['fw9.pdf', 'fw4.pdf']) {
    const row = listed.find((x) => x[0] === f), bytes = fs.readFileSync(path.join(XC.PUBLIC, f));
    ok(row && row[1] === `https://www.irs.gov/pub/irs-pdf/${f}` && row[2] === crypto.createHash('sha256').update(bytes).digest('hex') && Number(row[3]) === bytes.length, `${f} is listed in public-files.csv with its source, sha256 and size`);
  }
  // copies of the reader, one rule changed each (in a copy of src/ in the temporary folder)
  const MUTANTS = [
    ['positions from 0', '`${k.local}[${i + 1}]`', '`${k.local}[${i}]`'],
    ['a position on every name', 'seen.get(k.local) > 1', 'seen.get(k.local) > 0'],
    ['line ends of CDATA kept', 'trimXml(lineFeeds(value))', 'trimXml(value)'],
    ['white space kept', 'trimXml(lineFeeds(value))', 'lineFeeds(value)'],
    ['dataGroup read as a value', "node === 'dataGroup'", "node === 'dataGroupX'"],
    ['dataValue with elements read as a group', "node === 'dataValue' || !kids.length", '!kids.length'],
    ['rich text read as a group', 'kids[0].ns === XHTML', "kids[0].ns === 'none'"],
    ['rich text without line breaks', "(y.local === 'p' || y.local === 'div' || y.local === 'br')", 'false'],
    ['the namespace prefix kept', 'localOf(q) === \'datasets\'', 'q === \'datasets\''],
    ['names that came out the same left so', 'if (n > 1) { v.name', 'if (n > 99) { v.name'],
    ['a datasets packet alone not read', "rootIsData = localOf(q) === 'datasets'", 'rootIsData = false'],
  ];
  const caught = [];
  for (const [what, from, to] of MUTANTS) {
    const dir = fs.mkdtempSync(path.join(tmp, 'mutant-'));
    fs.cpSync(path.join(ROOT, 'src'), path.join(dir, 'src'), { recursive: true });
    const f = path.join(dir, 'src/pdf-forms-xfa.js'), src = fs.readFileSync(f, 'utf8');
    ok(src.includes(from), `mutant ${what}: ${from} is in src/pdf-forms-xfa.js`);
    fs.writeFileSync(f, src.split(from).join(to));
    const M = await import(pathToFileURL(path.join(dir, 'src/pdf-forms-read.js')).href);
    const got = await XC.compare(M.readForm, files, filled);
    const n = got.rows.reduce((a, r) => a + r[7], 0);
    ok(n > 0, `the comparison sees a reader with ${what}`);
    caught.push(`${what} (${n})`);
  }
  lines.push(`XFA data against a second reader (Python standard library): made-up ${sum('made-up', 6)} of ${sum('made-up', 5)} values the same in ${rows.filter((r) => r[1] === 'made-up').length} files, public W-9 and W-4 ${sum('public', 6)} of ${sum('public', 5)}, their XFA-only filled copies ${sum('public-xfa-only', 6)} of ${sum('public-xfa-only', 5)} (${sum('public-xfa-only', 8)} as filled in); ${caught.length} copies of the reader with one rule changed each seen: ${caught.join(', ')}`);
}
// ---------- XFA forms: limits, damaged data, the notes ----------
{
  const X = await import(pathToFileURL(path.join(ROOT, 'src/pdf-forms-xfa.js')).href);
  // every limit the XFA data can be over is in the words of the note and of the page's sentence, as its value
  const L = R.LIMITS, n = (x) => x.toLocaleString('en-US'), mib = (x) => `${x / 1048576} MiB`;
  const limitWords = [mib(L.xfaChars), n(L.xfaNodes), `${L.xfaDepth} deep`, `${n(L.fields)} values`, `${mib(L.text)} of value text`, n(L.partName), n(L.fullName), `${mib(L.names)} of names`, mib(L.unpacked)];
  ok(L.xfaDepth === X.XFA_LIMITS.depth && L.xfaChars === X.XFA_LIMITS.chars && L.xfaNodes === X.XFA_LIMITS.nodes, 'LIMITS holds the XFA reader\'s own limits');
  const words = S.FILE_NOTES.find(([k]) => k === 'xfaTooLarge')[1];
  for (const w of limitWords) { ok(words.includes(w), `the note on XFA limits says ${w}: ${words}`); ok(STR.pfSayXfaTooLarge.includes(w), `the page's sentence on XFA limits says ${w}`); }
  // over a limit: the data not read, said; an AcroForm form is still read
  for (const [what, lim] of [['characters', { xfaChars: 200 }], ['elements', { xfaNodes: 5 }]]) {
    const r = await R.readForm(bytesOf('x01-xfa-static.pdf'), { limits: { ...R.LIMITS, ...lim } });
    eq([r.xfaData, r.fields.length, S.fileCount('xfaTooLarge', r)], ['too-large', 0, 1], `x01 over the XFA ${what}: not read, said`);
    const m = await R.readForm(bytesOf('x03-xfa-mixed.pdf'), { limits: { ...R.LIMITS, ...lim } });
    eq([m.xfaData, m.fields.length, m.fields.some((x) => x.flags.includes('xfa-differs'))], ['too-large', 14, false], `x03 over the XFA ${what}: AcroForm read, not compared`);
  }
  // over any other limit of one file: the XFA data alone is left out and said, the file not refused (review of
  // 2026-12-09: a form with AcroForm fields and 20,001 XFA values was refused whole); x12 at the real fields limit
  const over = [['fields', { fields: 10 }], ['full name', { fullName: 12 }], ['part name', { partName: 3 }], ['text', { text: 20 }], ['names', { names: 30 }], ['unpacked', { unpacked: 1000 }], ['depth', { xfaDepth: 3 }]];
  for (const [what, lim] of over) {
    const r = await R.readForm(bytesOf('x01-xfa-static.pdf'), { limits: { ...R.LIMITS, ...lim } });
    eq([r.error || null, r.xfaData, r.fields.length, S.fileCount('xfaTooLarge', r)], [null, 'too-large', 0, 1], `x01 over the ${what} limit: the XFA data not read, said, the file not refused`);
  }
  // x13: names of about 225,000 characters (250 elements of 900 deep) on 5,000 values: left out before a name is used,
  // in little processor time (before the review of 2026-12-09 it ran past 100 s and 1 GB)
  {
    const c = process.cpuUsage(), r = await R.readForm(bytesOf('x13-xfa-long-names.pdf')), u = process.cpuUsage(c), ms = (u.user + u.system) / 1000;
    eq([r.error || null, r.xfaData, r.fields.map((x) => [x.name, x.value]), S.fileCount('xfaTooLarge', r)], [null, 'too-large', [['keep', 'K']], 1], 'x13 (long names deep down): the XFA data left out and said, the AcroForm field read');
    ok(ms < 3000, `x13 read in ${ms.toFixed(0)} ms of processor time (under 3,000)`);
    lines.push(`x13, 5,000 XFA values with names of about 225,000 characters: left out in ${ms.toFixed(0)} ms of processor time`);
  }
  for (const [what, lim] of [['fields (20,000)', {}], ['text', { text: 20 }], ['full name', { fullName: 5 }], ['unpacked', { unpacked: 300 }]]) {
    const r = await R.readForm(bytesOf('x12-xfa-over-fields.pdf'), { limits: { ...R.LIMITS, ...lim } });
    eq([r.error || null, r.xfaData, r.fields.map((x) => [x.name, x.value])], [null, 'too-large', [['keep', 'K']]], `x12 over the ${what} limit: its AcroForm field read`);
  }
  // rules the second reader cannot show (its XML reader refuses these): an entity no DTD defines is kept as written;
  // a prefix declared nowhere still names the data
  const one = (data) => X.xfaValues(`<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><xfa:datasets xmlns:xfa="${X.XFA_DATA}"><xfa:data>${data}</xfa:data></xfa:datasets></xdp:xdp>`);
  eq(one('<f><a>x &nbsp; y</a></f>').values.map((v) => v.value), ['x &nbsp; y'], 'an undefined entity is kept as written');
  eq(X.xfaValues('<xfa:datasets><xfa:data><f><a>1</a></f></xfa:data></xfa:datasets>', { whole: false }).values.map((v) => [v.name, v.value]), [['f.a', '1']], 'xfa prefix declared nowhere: still the data');
  eq(one('<f><a>&#0;</a></f>').values[0].value, '�', 'a character reference XML does not allow: U+FFFD');
  eq(X.xfaValues('<xdp:xdp xmlns:xdp="x"><template/></xdp:xdp>').state, 'none', 'no datasets packet: none');
  eq(X.xfaValues('<xdp:xdp xmlns:xdp="x"><xfa:datasets xmlns:xfa="u"><xfa:data><a>1</a>').state, 'damaged', 'a packet cut off: damaged');
  eq(X.xfaValues('<!-- <xfa:datasets> --><xdp:xdp><!-- x --><t><xfa:datasets/></t><?pi <xfa:datasets>?></xdp:xdp>').state, 'none', 'datasets in a comment, a processing instruction or deeper: not the packet');
  eq(['a.b', 'a[2].b', 'a[x].b', 'a[].b'].map(X.acroKey), ['a[0].b[0]', 'a[2].b[0]', 'a[x][0].b[0]', 'a[][0].b[0]'], 'AcroForm names as keys');
  // what counts as a different value: true only when sure, null when it cannot be told without the template
  const DIFF = [['check', 'Off', '0', false], ['check', 'Yes', '1', false], ['check', 'Off', '', false], ['check', 'Off', 'off', false], ['check', 'Yes', 'on', false],
    ['check', 'Yes', 'Yes', false], ['check', 'Yes', '0', true], ['check', 'Off', 'on', true], ['check', 'Off', 'N', null], ['check', 'Off', 'false', null],
    ['check', 'Yes', 'Y', null], ['check', 'Off', 'Off', false], ['check', 'Yes', 'true', null], ['radio', 'Off', '', false], ['radio', 'A', 'A', false],
    ['radio', 'Choice1', '', true], ['radio', 'Choice2', '2', null], ['radio', 'Off', '3', null], ['text', ' a ', 'a', false], ['text', 'a', 'b', true]];
  eq(DIFF.map(([k, a, d]) => X.valuesDiffer(k, a, d)), DIFF.map((x) => x[3]), 'what counts as a different value');
  // drop-downs and lists (2026-12-09): the data holds the item's saved value, which the template (not read) may set
  // apart from the AcroForm's export value and from the text shown; so the same only when equal to the value or the
  // text shown, different only when the data is empty beside a choice, else not told. [kind, AcroForm, data, shown, said]
  const CHOICE = [['combo', 'US', '2', 'United States', null], ['combo', 'US', 'United States', 'United States', false], ['combo', 'US', '', 'United States', true],
    ['combo', 'US', 'US', 'United States', false], ['combo', '', 'KR', '', null], ['combo', 'KR', 'US', 'South Korea', null], ['combo', '', '', '', false],
    ['list', 'Mon\nWed', 'Mon\nWed', '', false], ['list', 'Mon\nWed', '1 3', '', null], ['list', 'Tue', '', '', true], ['list', 'Mon\nWed', 'Mon', '', null],
    ['list', '2', 'Tue', 'Tue', false], ['list', ' a ', 'a', '', false], ['combo', 'US', ' United States ', 'United States', null],
    // (2026-12-10) the text shown is another option's export value: options [1, shown 2] and [2, shown 3], 1 chosen, the
    // data 2 may be the other option's value, so not told; the same text shown that is no option's value: the same
    ['combo', '1', '2', '2', null, ['1', '2']], ['combo', '1', '2', '2', false, ['1', '5']], ['combo', '1', '3', '2', null, ['1', '2']],
    ['list', 'a\n1', 'a\nMon', 'a\nMon', false, ['a', '1']], ['list', 'a\n1', 'a\nb', 'a\nb', null, ['a', '1', 'b']], ['list', 'a\n1', 'Mon', 'a\nMon', null, ['a', '1']]];
  eq(CHOICE.map(([k, a, d, s, , v]) => X.valuesDiffer(k, a, d, s, new Set(v || []))), CHOICE.map((x) => x[4]), 'drop-downs and lists: different only when sure');
  // the same rule written again apart (research/pdf-form-data-to-excel/xfa_independent.py differs) on every row above,
  // and on each drop-down and list of x03 and x14 as read (the field's value and shown text, the data's value of its name)
  {
    const rows = [...DIFF.map(([k, a, d]) => [k, a, d, '', []]), ...CHOICE.map(([k, a, d, s, , v]) => [k, a, d, s, v || []])];
    for (const f of ['x03-xfa-mixed.pdf', 'x14-xfa-choices.pdf']) {
      const r = await R.readForm(bytesOf(f), { keepXfa: true }), data = new Map(r.xfaValues.map((v) => [v.name, v.value]));
      for (const fl of r.fields) if ((fl.kind === 'combo' || fl.kind === 'list') && data.has(fl.name)) rows.push([fl.kind, fl.value, data.get(fl.name), fl.shown, [...(fl.values ? fl.values.keys() : [])]]);
    }
    const theirs = JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'xfa_independent.py'), 'differs'], { input: JSON.stringify(rows), encoding: 'utf8' }));
    const mine = rows.map(([k, a, d, s, v]) => X.valuesDiffer(k, a, d, s, new Set(v))), apart = rows.filter((_, i) => mine[i] !== theirs[i]);
    eq(apart, [], `different or not: the page and the rule written apart in Python agree on ${rows.length} pairs`);
    ok(rows.length >= DIFF.length + CHOICE.length + 14, `the drop-downs and lists of x03 and x14 are among them (${rows.length - DIFF.length - CHOICE.length})`);
    lines.push(`XFA beside AcroForm, different or not: ${rows.length} pairs the same by the page and by xfa_independent.py differs (drop-downs and lists of x03 and x14: ${rows.length - DIFF.length - CHOICE.length})`);
  }
  eq(X.xfaValues(`<xfa:datasets xmlns:xfa="${X.XFA_DATA}"><xfa:data><f><a>1</a></f></xfa:data></xfa:datasets>`).values.map((v) => [v.name, v.value]), [['f.a', '1']], 'a datasets packet alone in one stream: read');
  eq(X.xfaValues(`<xfa:datasets xmlns:xfa="${X.XFA_DATA}"><xfa:data><f><a.b>1</a.b><a><b>2</b></a><a.b>3</a.b></f></xfa:data></xfa:datasets>`).values.map((v) => v.name), ['f.a.b[1]', 'f.a.b', 'f.a.b[2]'], 'names with a period: positions among the same names only');
  eq(X.xfaValues(`<xfa:datasets xmlns:xfa="${X.XFA_DATA}"><xfa:data><f><a.b>1</a.b><a><b>2</b></a><x><y>3</y></x><x.y>4</x.y><x.y.z>5</x.y.z><x><y.z>6</y.z></x></f></xfa:data></xfa:datasets>`).values.map((v) => v.name), ['f.a.b', 'f.a.b (2)', 'f.x[1].y', 'f.x.y', 'f.x.y.z', 'f.x[2].y.z'], 'names that come out the same: (2) after the later one');
  // time in step with the data: many values, a long value, many unclosed tags, a deep run of groups (processor time)
  const wrap = (body) => `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><xfa:datasets xmlns:xfa="${X.XFA_DATA}"><xfa:data><f>${body}</f></xfa:data></xfa:datasets></xdp:xdp>`;
  const big = { chars: 64 * 1048576, nodes: 4000000 };
  const t1 = await linear((c, m) => ok(c, m), { name: 'XFA data of many values', make: (k) => { const s = wrap('<a>v</a>'.repeat(k / 8)); return () => X.xfaValues(s, { limits: big }); }, sizes: [300000, 900000] });
  const t2 = await linear((c, m) => ok(c, m), { name: 'XFA data, one value of CR LF and spaces', make: (k) => { const s = wrap('<a><![CDATA[' + ' \r\n'.repeat(k / 3) + ']]></a>'); return () => X.xfaValues(s, { limits: big }); }, sizes: [1000000, 3000000] });
  const t3 = await linear((c, m) => ok(c, m), { name: 'XFA document of comments and unclosed tags', make: (k) => { const s = '<x><!-- -->'.repeat(k / 11) + '<'; return () => X.xfaValues(s, { limits: big }); }, sizes: [1000000, 3000000] });
  const t4 = await linear((c, m) => ok(c, m), { name: 'XFA data of many repeated names', make: (k) => { const s = wrap('<g><a>1</a><a>2</a></g>'.repeat(k / 24)); return () => X.xfaValues(s, { limits: big }); }, sizes: [300000, 900000] });
  lines.push(`XFA limits: over ${R.LIMITS.xfaChars / 1048576} MiB of data, ${R.LIMITS.xfaNodes.toLocaleString('en-US')} elements, ${R.LIMITS.xfaDepth} deep or any limit of one file (fields, names, text, unpacked; tried with the limits lowered, and 20,001 values beside an AcroForm field) the data not read and said, the AcroForm fields still read; processor time ${[t1, t2, t3, t4].map((t) => `${t.a.toFixed(0)}/${t.b.toFixed(0)}`).join(', ')} ms (3 times the input each)`);
}
{ // all files in one table, both row choices, .xlsx and CSV with and without BOM
  const docs = [];
  for (const f of allNames) docs.push(await docOf(f));
  const SETTINGS = [['form', 'xlsx'], ['form', 'csv', true], ['form', 'csv', false], ['field', 'xlsx'], ['field', 'csv', true]];
  for (const [view, kind, bom] of SETTINGS) {
    const t = await S.table(docs, { view });
    const c = check(allNames, await save(t, S.summary(docs), kind, bom !== false), view);
    ok(c.same && c.rows_copy === c.rows_expected, `all files ${view} ${kind}: ${JSON.stringify(c).slice(0, 2500)}`);
    if (kind === 'xlsx') eq([c.hyperlinks, c.formulas, c.cell_kinds.other, c.summary_sheet], [0, 0, 0, true], `${view} xlsx: no links, no formulas, every cell text, a Summary sheet`);
    else eq(c.bom, bom !== false, 'byte order mark as chosen');
  }
  const tf = await S.table(docs);
  eq(tf.length, allNames.length, 'one row per file chosen, read or not');
  eq(S.longCells(tf), [allNames.indexOf('f08-odd-values.pdf') + 2], 'the 40,000-letter value is the one long cell');
  const csv = await S.csvBlob(tf, {});
  ok(csv.formulas >= 2, 'CSV: =SUM and " =1+1" counted as formulas: ' + csv.formulas);
  lines.push(`all ${allNames.length} files in one table: ${tf.length} rows and ${tf.header.length} columns; one row per form and one row per field, .xlsx and CSV with and without BOM, each the same as check.py; 0 links, 0 formulas, every .xlsx cell text`);
}

// ---------- a second reader: pdf-lib's form API on the same files ----------
{
  let same = 0, total = 0;
  const differ = [];
  const plValue = (fl) => {
    if (fl instanceof PL.PDFTextField) return fl.getText() ?? '';
    if (fl instanceof PL.PDFCheckBox) return fl.isChecked() ? 'on' : 'Off';
    if (fl instanceof PL.PDFRadioGroup) return fl.getSelected() ?? 'Off';
    if (fl instanceof PL.PDFDropdown || fl instanceof PL.PDFOptionList) return fl.getSelected().join('\n');
    if (fl instanceof PL.PDFSignature) return null;
    return null;
  };
  for (const f of ['f01-form.pdf', 'f02-form.pdf', 'f03-form.pdf', 'f04-other-form.pdf', 'f06-xfa-and-fields.pdf', 'f09-object-streams.pdf', 'f10-updated.pdf']) {
    const doc = await PL.PDFDocument.load(bytesOf(f), { updateMetadata: false });
    const ours = new Map((await read(f)).fields.map((x) => [x.name, x]));
    for (const fl of doc.getForm().getFields()) {
      const v = plValue(fl);
      if (v === null) continue;
      total++;
      const o = ours.get(fl.getName());
      const mine = !o ? '(missing)' : o.kind === 'check' ? (o.value === 'Off' ? 'Off' : 'on') : o.value;
      if (mine === v.replace(/\r\n?/g, '\n')) same++; else differ.push(`${f} ${fl.getName()}: pdf-lib ${JSON.stringify(v)}, ours ${JSON.stringify(mine)}`);
    }
  }
  eq(differ, [], 'pdf-lib reads the same values: ' + differ.join('; '));
  lines.push(`pdf-lib 1.17.1's form API on 7 made-up forms: ${same} of ${total} values the same (text, check boxes, radio buttons, drop-downs, lists)`);
}

// ---------- encrypted copies made by another program (@cantoo/pdf-lib: AES-128, AES-256) ----------
{
  const base = await CANTOO.PDFDocument.load(bytesOf('f01-form.pdf'), { updateMetadata: false });
  const want = (await read('f01-form.pdf')).fields.map((x) => [x.name, x.value]);
  const made = [];
  for (const [algorithm, copying, expect] of [['AES-128', true, null], ['AES-256', true, null], ['AES-128', false, 'no-copy'], ['AES-256', false, 'no-copy']]) {
    const d = await CANTOO.PDFDocument.load(bytesOf('f01-form.pdf'), { updateMetadata: false });
    d.encrypt({ algorithm, userPassword: '', ownerPassword: 'owner', permissions: { copying, printing: 'highResolution', modifying: false, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: false } });
    const out = await d.save({ addDefaultPage: false, updateFieldAppearances: false });
    const r = await R.readForm(out);
    if (expect) eq(r.error && r.error.code, expect, `${algorithm} copying forbidden: refused`);
    else { ok(!r.error && r.encrypted, `${algorithm}: read ${JSON.stringify(r.error)}`); eq(r.fields.map((x) => [x.name, x.value]), want, `${algorithm}: the same values as the file before encryption`); }
    made.push(`${algorithm} ${copying ? 'copy allowed: same values' : 'no copying: refused'}`);
  }
  const d = await CANTOO.PDFDocument.load(bytesOf('f01-form.pdf'), { updateMetadata: false });
  d.encrypt({ algorithm: 'AES-256', userPassword: 'open', ownerPassword: 'owner' });
  eq((await R.readForm(await d.save({ addDefaultPage: false }))).error.code, 'password', 'AES-256 with an open password: refused');
  void base;
  lines.push(`encrypted by @cantoo/pdf-lib 2.11.1: ${made.join(', ')}; with an open password refused; RC4 made by make_samples.py read`);
}

// ---------- a damaged encrypted file is never read as if it were not encrypted (review of 2026-12-03, 1) ----------
// @cantoo/pdf-lib encrypts f01 (its default save: strings encrypted, object streams and a cross-reference stream), then
// the file is damaged where its encryption is named: cut before its last cross-reference, the words trailer and /XRef
// broken, the cross-reference overwritten, /Encrypt pointed at an object that is not there. A file that forbids copying
// is refused every time; one that allows it is read with the right values or refused, never read with other values.
const latin = (b) => Buffer.from(b).toString('latin1'), fromLatin = (t) => new Uint8Array(Buffer.from(t, 'latin1'));
const lastXrefAt = (b) => Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(latin(b))[1]);
const DAMAGE = {
  intact: (b) => b,
  'cross-reference and trailer cut off': (b) => b.slice(0, lastXrefAt(b)),
  'trailer and /XRef words broken': (b) => fromLatin(latin(b).replace(/trailer/g, 'trailex').replace(/\/XRef/g, '/XRex')),
  'cross-reference overwritten': (b) => { const c = b.slice(), o = lastXrefAt(b) + 10; for (let i = o; i < o + 40 && i < c.length; i++) c[i] = 88; return c; },
  '/Encrypt pointing nowhere': (b) => fromLatin(latin(b).replace(/\/Encrypt\s+(\d+)\s+0\s+R/g, (m, k) => m.replace(k, '9'.repeat(k.length)))),
};
{
  const base = bytesOf('f01-form.pdf');
  const want = (await read('f01-form.pdf')).fields.map((x) => [x.name, x.value]);
  const tableRows = [];
  for (const algorithm of ['RC4-40', 'RC4-128', 'AES-128', 'AES-256']) for (const copying of [false, true]) {
    const d = await CANTOO.PDFDocument.load(base, { updateMetadata: false });
    d.encrypt({ algorithm, allowWeakCryptography: true, userPassword: '', ownerPassword: 'owner', permissions: { copying, printing: 'highResolution', modifying: false, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: false } });
    const enc = await d.save({ addDefaultPage: false });
    for (const [how, damage] of Object.entries(DAMAGE)) {
      const r = await R.readForm(damage(enc));
      const what = `${algorithm} ${copying ? 'copying allowed' : 'copying forbidden'}, ${how}`;
      if (!copying) ok(!!r.error, what + ': refused, not ' + JSON.stringify(r.fields && r.fields.slice(0, 2)));
      else if (!r.error) eq(r.fields.map((x) => [x.name, x.value]), want, what + ': read with the values of the file before encryption');
      tableRows.push(`${algorithm}/${copying ? 'copy' : 'no-copy'}/${how}: ${r.error ? r.error.code : 'read'}`);
    }
  }
  // the same damage on make_samples.py's RC4 files (a cross-reference table and a trailer)
  for (const [f, copying] of [['e02-no-copy.pdf', false], ['f12-rc4-copy-allowed.pdf', true]]) for (const [how, damage] of Object.entries(DAMAGE)) {
    const r = await R.readForm(damage(bytesOf(f)));
    if (!copying) ok(!!r.error, `${f} ${how}: refused`);
    else if (!r.error) eq(r.fields.map((x) => [x.name, x.value]), (await read(f)).fields.map((x) => [x.name, x.value]), `${f} ${how}: right values`);
  }
  // a damaged file that names encryption nowhere the reader can find but holds the word: not read
  eq((await R.readForm(fromLatin(latin(bytesOf('f01-form.pdf')).replace('/DA', '/Encrypt 1 0 R /DA').replace(/xref[\s\S]*$/, '')))).error.code, 'unverifiable', 'encryption that cannot be checked: refused');
  lines.push(`damaged encrypted files: 4 ciphers (@cantoo/pdf-lib) x copying forbidden / allowed x ${Object.keys(DAMAGE).length} kinds of damage, and make_samples.py's RC4 table files: every one that forbids copying refused, every one that allows it read with the right values or refused (${tableRows.filter((x) => x.endsWith('read')).length} of 40 read)`);
}

// ---------- a copy-forbidden file cut anywhere is never read (review of 2026-12-03, 2nd round, A) ----------
// Encrypted here (tests/pdf-forms-encrypt.mjs: Node's crypto, not the site's), the encryption dictionary as the last
// object and as the first, cut every 7 bytes: no cut of a file that forbids copying is read (no value, no field name,
// no check box state). The same form not encrypted, cut the same way: read with its fields, or refused in a sentence
// (a code of the page's table), never read as a form without fields. The guard that makes this so (a file read by
// searching must show a whole trailer without /Encrypt) was taken out once on 2026-12-03: 163 of these cuts were read.
{
  let cuts = 0, plainRead = 0, plainRefused = 0;
  for (const encryptFirst of [false, true]) {
    for (const cipher of ['RC4-128', 'AES-128', 'AES-256']) {
      eq((await R.readForm(encryptedForm({ cipher, copying: false, encryptFirst }))).error.code, 'no-copy', `${cipher} ${encryptFirst ? 'first' : 'last'}: whole, copying forbidden: refused`);
      const allowed = await R.readForm(encryptedForm({ cipher, copying: true, encryptFirst }));
      eq(allowed.fields && allowed.fields.map((x) => x.value), ['Secret value 42', 'Yes', 'KR'], `${cipher} ${encryptFirst ? 'first' : 'last'}: whole, copying allowed: read (an independent encryption)`);
      const b = encryptedForm({ cipher, copying: false, encryptFirst });
      for (let at = 7; at < b.length; at += 7) { cuts++; const r = await R.readForm(b.slice(0, at)); ok(!!r.error, `${cipher}, encryption dictionary ${encryptFirst ? 'first' : 'last'}, cut at ${at} of ${b.length}: refused, not ${JSON.stringify(r.fields && r.fields.map((x) => [x.name, x.value]))}`); }
    }
    const p = encryptedForm({ cipher: 'none', copying: true, encryptFirst });
    for (let at = 7; at < p.length; at += 7) {
      const r = await R.readForm(p.slice(0, at));
      if (r.error) { ok(typeof STR[WHY[r.error.code]] === 'string', `plain cut at ${at}: refused with a sentence (${r.error.code})`); plainRefused++; } else { ok(r.fields.length > 0 && r.repaired, `plain cut at ${at}: read with fields and said as damaged`); plainRead++; }
    }
  }
  // a whole file with a comment or other bytes after %%EOF is not sent to the repair path
  for (const extra of ['%comment\n', '<!-- generated -->\n', 'x'.repeat(100)]) { const r = await R.readForm(new Uint8Array([...bytesOf('f01-form.pdf'), ...fromLatin(extra)])); ok(!r.error && !r.repaired, 'bytes after %%EOF: read as a whole file: ' + JSON.stringify(extra.slice(0, 20))); }
  lines.push(`cut files: ${cuts} cuts of copy-forbidden RC4-128, AES-128 and AES-256 files (encryption dictionary last and first) all refused; the same form not encrypted: ${plainRead} cuts read with fields and said as damaged, ${plainRefused} refused in a sentence, none read as empty; bytes after %%EOF accepted`);
}

// ---------- protection that was cut off, faked or removed (narrow check of 2026-12-03) ----------
// Three layers, each shown by its own case (the generator: tests/pdf-forms-encrypt.mjs, Node's crypto):
//   a trailer counts only as a keyword between objects (not in a comment, not inside an unfinished object);
//   an object shaped like an encryption dictionary that no trailer names: not read, on any path;
//   field names (or, when searched for, text values) that read as encrypted bytes in a file taken as not encrypted:
//   not read (the characters measured in research/pdf-form-data-to-excel/SOURCES.md).
// When the third layer was taken out on 2026-12-03, (a) read some cuts; when the second was, (c) gave another reason.
{
  const fake = '\ntrailer\n<< /Size 8 /Root 1 0 R >>\n';
  const codeWhy = (e) => (e ? `${e.code}/${e.why || '-'}` : 'read');
  let a = 0, b = 0;
  for (const cipher of ['RC4-128', 'AES-128', 'AES-256']) for (const encryptFirst of [false, true]) {
    const e = encryptedForm({ cipher, copying: false, encryptFirst });
    // (a) cut anywhere, then a trailer without /Encrypt added (also with startxref and %%EOF)
    for (let at = 7; at < e.length; at += 7) for (const tail of [fake, fake + 'startxref\n0\n%%EOF\n']) {
      a++; const r = await R.readForm(new Uint8Array([...e.subarray(0, at), ...fromLatin(tail)]));
      ok(!!r.error, `(a) ${cipher} ${encryptFirst ? 'first' : 'last'} cut at ${at} + a trailer added: refused, not ${JSON.stringify(r.fields && r.fields.map((x) => [x.name, x.value]))}`);
    }
    // (b) the text of a trailer in a comment after the header, then cut anywhere
    const c = encryptedForm({ cipher, copying: false, encryptFirst, prefix: '%trailer << /Root 1 0 R /Size 8 >>\n' });
    for (let at = 7; at < c.length; at += 7) { b++; const r = await R.readForm(c.subarray(0, at)); ok(!!r.error, `(b) ${cipher} ${encryptFirst ? 'first' : 'last'} comment, cut at ${at}: refused`); }
    // (c) whole files: the trailer leaves out /Encrypt (the dictionary still there), or the dictionary is gone too
    for (const copying of [false, true]) {
      eq(codeWhy((await R.readForm(encryptedForm({ cipher, copying, encryptFirst, noEncryptKey: true }))).error), 'unverifiable/-', `(c) ${cipher} ${encryptFirst ? 'first' : 'last'} ${copying ? 'copy' : 'no-copy'}: an encryption dictionary no trailer names: refused`);
      const g = await R.readForm(encryptedForm({ cipher, copying, encryptFirst, gutted: true }));
      eq(codeWhy(g.error), 'unverifiable/names', `(c) ${cipher} ${encryptFirst ? 'first' : 'last'} ${copying ? 'copy' : 'no-copy'}: dictionary removed, names read as encrypted bytes: refused`);
    }
  }
  // (d) files that are not encrypted, or are decrypted, are not refused by these checks: the public IRS forms, every
  // made-up form, every heavy form, and a copy with bytes after %%EOF that look like a trailer
  const PUB = path.join(ROOT, '..', 'fixtures/public-samples/pdf-forms');
  let d = 0;
  for (const f of ['fw9.pdf', 'fw4.pdf']) { const r = await R.readForm(new Uint8Array(fs.readFileSync(path.join(PUB, f)))); ok(!r.error && r.fields.length > 20 && !r.repaired, `(d) public-samples/pdf-forms/${f}: read`); d++; }
  for (const [f, x] of Object.entries(EXP)) if (!x.refuse) { const r = await read(f); ok(!r.error, `(d) ${f}: read`); d++; }
  for (const f of fs.readdirSync(HEAVY).filter((f) => /^h-form-/.test(f))) { const r = await read(f, HEAVY); ok(!r.error, `(d) ${f}: read`); d++; }
  { const r = await R.readForm(new Uint8Array([...bytesOf('f01-form.pdf'), ...fromLatin(fake)])); ok(!r.error && !r.repaired, '(d) a trailer written after %%EOF of a whole file: read as it is'); d++; }
  { const r = await R.readForm(new Uint8Array([...bytesOf('f01-form.pdf'), ...fromLatin('5\0 0\0obj\n<< >>\nendobj\n')])); ok(!r.error && r.repaired, 'an object after %%EOF, its numbers apart with NUL: read as damaged'); }
  lines.push(`protection cut, faked or removed: (a) ${a} cuts of copy-forbidden RC4-128, AES-128 and AES-256 files with a trailer added, (b) ${b} cuts with a trailer in a comment: all refused; (c) an encryption dictionary no trailer names, and one removed, in 12 whole files each: refused; (d) ${d} files not encrypted (2 public IRS forms, the made-up and heavy forms, a trailer after %%EOF): read`);
}

// ---------- field names: lengths and their total limited before they are keys of maps (2nd round, B) ----------
{
  const deep = (depth, len, leaves) => { const objs = []; for (let d = 0; d < depth; d++) { const n = 4 + d; const kids = d < depth - 1 ? `${n + 1} 0 R` : Array.from({ length: leaves }, (_, i) => `${4 + depth + i} 0 R`).join(' '); objs.push(`<< /T (${String.fromCharCode(97 + (d % 26)).repeat(len)}) /Kids [${kids}] >>`); } for (let i = 0; i < leaves; i++) objs.push(`<< /FT /Tx /T (f${i}) /V (v) >>`); return choicePdf(objs); };
  eq((await R.readForm(deep(60, 1000, 5000))).error, { code: 'name-too-long', limit: R.LIMITS.fullName }, '60 parents of 1,000 letters: a full name over the limit, refused');
  // fields nested deeper than the limit: refused with a sentence (before 2026-12-09 the deeper ones were left out and
  // nothing said it; found by tests/hostile.mjs over LIMITS.depth); at the limit, read
  eq((await R.readForm(deep(R.LIMITS.depth + 1, 1, 1))).error, { code: 'too-deep', limit: R.LIMITS.depth }, `${R.LIMITS.depth + 1} parents: a field nested over the limit, refused`);
  { const r = await R.readForm(deep(R.LIMITS.depth, 1, 1)); eq([r.error || null, r.fields.length], [null, 1], `${R.LIMITS.depth} parents: the field at the limit read`); }
  eq((await R.readForm(deep(1, 1001, 1))).error, { code: 'name-too-long', limit: R.LIMITS.partName }, 'a partial name over the limit, refused');
  eq((await R.readForm(deep(3, 1000, 1000))).error, { code: 'names-too-long', limit: R.LIMITS.names }, '1,000 names of 3,000 letters: over the total, refused');
  const free = { ...R.LIMITS, names: Infinity };
  const t = await linear((c, m) => ok(c, m), { name: 'fields under three parents of 1,000 letters (names at 3,000)', make: (k) => { const b = deep(3, 1000, k); return () => R.readForm(b, { limits: free }); }, sizes: [2500, 5000], ratio: 3 });
  lines.push(`field names: over ${R.LIMITS.partName} letters a part, ${R.LIMITS.fullName} a name or ${R.LIMITS.names / 1048576} MiB in all refused; 2,500 and 5,000 fields with names of 3,002 letters ${t.a.toFixed(0)}/${t.b.toFixed(0)} ms of CPU`);
}

// ---------- damaged files are said as damaged, not as forms without fields (review of 2026-12-03, 3) ----------
{
  const f10 = bytesOf('f10-updated.pdf'), cut = latin(f10).lastIndexOf('\nxref\n') + 1;
  const last = await R.readForm(f10.slice(0, cut));
  ok(!last.error && last.repaired && last.fields[0].value === 'Updated', 'an update whose cross-reference is cut: its values, said as damaged: ' + JSON.stringify(last.error || [last.repaired, last.fields[0]]));
  eq((await R.readForm(fromLatin('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>\nendobj\n'))).error.code, 'unverifiable', 'header and catalog only: refused (no trailer: whether it was encrypted cannot be shown), not "no fields"');
  const f01 = bytesOf('f01-form.pdf');
  for (const frac of [0.25, 0.5, 0.75]) { const r = await R.readForm(f01.slice(0, Math.floor(f01.length * frac))); ok(r.error ? r.error.code === 'damaged' : r.repaired && r.fields.length > 0, `${frac * 100}% of a form: damaged or read and said as damaged`); }
  const tailObj = await R.readForm(new Uint8Array([...f01, ...fromLatin('99 0 obj\n<< /Junk 1 >>\nendobj\n')]));
  ok(!tailObj.error && tailObj.repaired, 'objects after the last %%EOF: read as damaged');
  lines.push('damaged: a cut last update read with its last values and said as damaged; header and catalog only, and cut copies, refused as damaged or said as damaged; objects after %%EOF said');
}

// ---------- choices: one /Opt read once, chosen values found through an index; limits on their product (review 2026-12-03, 2) ----------
function choicePdf(fieldObjs) {
  const head = ['<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>', ...fieldObjs];
  let out = '%PDF-1.7\n'; const offs = [];
  head.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${head.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${head.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return fromLatin(out);
}
const listField = (n) => { const opt = [], v = []; for (let i = 0; i < n; i++) { opt.push(`(o${i})`); v.push(`(o${n - 1 - i})`); } return choicePdf([`<< /FT /Ch /Ff 2097152 /T (big) /Opt [${opt.join(' ')}] /V [${v.join(' ')}] >>`]); };
const sharedOpt = (n, kids) => choicePdf([`<< /FT /Ch /T (p) /Opt [${'() '.repeat(n)}] /Kids [${Array.from({ length: kids }, (_, i) => `${5 + i} 0 R`).join(' ')}] >>`, ...Array.from({ length: kids }, (_, i) => `<< /T (k${i}) /Parent 4 0 R /V (x) >>`)]);
{
  const free = { ...R.LIMITS, choices: Infinity, parts: Infinity };
  const a = await linear((c, m) => ok(c, m), { name: 'a list of N chosen values among N options', make: (k) => { const b = listField(k / 10); return () => R.readForm(b, { limits: free }); }, sizes: [100000, 300000] });
  const b = await linear((c, m) => ok(c, m), { name: 'N empty options shared by 2,000 fields', make: (k) => { const p = sharedOpt(k / 10, 2000); return () => R.readForm(p, { limits: free }); }, sizes: [100000, 300000] });
  eq((await R.readForm(sharedOpt(25000, 2000))).error.code, 'too-many-choices', '25,000 options x 2,000 fields: over the choices limit, refused');
  eq((await R.readForm(listField(5000))).fields[0].value.split('\n').length, 5000, '5,000 chosen values read');
  lines.push(`choices: processor time for a list of 10,000 and 30,000 chosen values among as many options ${a.a.toFixed(0)}/${a.b.toFixed(0)} ms, 10,000 and 30,000 empty options shared by 2,000 fields ${b.a.toFixed(0)}/${b.b.toFixed(0)} ms; 25,000 x 2,000 refused over ${R.LIMITS.choices.toLocaleString('en-US')} choices`);
}

// ---------- parts: a file of huge arrays is refused before its memory is taken (review 2026-12-03, 9) ----------
{
  const kidsArr = '[' + '5 0 R '.repeat(1200000) + ']';
  const p = path.join(tmp, 'h-kids.pdf');
  fs.writeFileSync(p, choicePdf([`<< /T (a) /Kids ${kidsArr} >>`, '<< /FT /Tx /T (c) /V (v) >>']));
  const c = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'src/pdf-forms-read.js')).href)}); const fs = await import('node:fs'); const r = await m.readForm(new Uint8Array(fs.readFileSync(${JSON.stringify(p)}))); console.log(JSON.stringify({ code: r.error && r.error.code, rss: process.resourceUsage().maxRSS }));`], { encoding: 'utf8', timeout: 300000 });
  const o = JSON.parse(c.stdout.trim().split('\n').pop());
  eq(o.code, 'too-many-parts', 'a /Kids of 1,200,000 references: refused');
  ok(o.rss / 1024 < 400, `... at ${Math.round(o.rss / 1024)} MB`);
  lines.push(`parts: a /Kids of 1,200,000 references (${(fs.statSync(p).size / 1048576).toFixed(1)} MB) refused over ${R.LIMITS.parts.toLocaleString('en-US')} parts at ${Math.round(o.rss / 1024)} MB`);
}

// ---------- the table: a field named like a fixed column ----------
{
  const t = await S.table([await docOf('f08-odd-values.pdf')]);
  ok(t.header.includes('Notes (field)') && t.header.filter((h) => h === 'Notes').length === 1 && t.renamed === 1, 'a field called Notes is headed "Notes (field)"');
}

// ---------- the files of make_independent.py, when present (research/…/expected-independent.csv records the run) ----------

// ---------- heavy files and limits ----------
{
  const hexp = JSON.parse(fs.readFileSync(path.join(HEAVY, 'expected.json'), 'utf8'));
  // one child process for each file over a limit: its refusal and the most memory it took (the reader's own cost)
  const rss = {};
  for (const [f, x] of Object.entries(hexp)) {
    if (!x.refuse) continue;
    const c = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'src/pdf-forms-read.js')).href)}); const fs = await import('node:fs'); const r = await m.readForm(new Uint8Array(fs.readFileSync(${JSON.stringify(path.join(HEAVY, f))}))); console.log(JSON.stringify({ code: r.error && r.error.code, rss: process.resourceUsage().maxRSS }));`], { encoding: 'utf8', timeout: 300000 });
    const o = JSON.parse(c.stdout.trim().split('\n').pop());
    eq(o.code, x.refuse, `${f}: refused as ${x.refuse}`);
    rss[f] = Math.round(o.rss / 1024);
    ok(rss[f] < 400, `${f}: ${rss[f]} MB at most while refusing it (limit 400)`);
  }
  // 300 forms in one table
  let k = 0;
  const docs = [];
  for (const f of Object.keys(hexp).filter((f) => f.startsWith('h-form-'))) { const r = await read(f, HEAVY); ok(!r.error, f); eq(r.fields.map((y) => y[ 'value']), hexp[f].fields.map((y) => y[2]), f + ' values'); docs.push({ name: f, read: r }); k++; }
  const t = await S.table(docs);
  eq([t.length, t.fields], [300, 14], '300 forms: 300 rows, 14 columns of fields');
  // a value over the object limit is refused before it is parsed (made here: 17 MiB, under the 100 MB of a test file)
  const big = Buffer.concat([Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>\nendobj\n4 0 obj\n<< /FT /Tx /T (big) /V ('), Buffer.alloc(17 * 1048576, 65), Buffer.from(') >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n')]);
  const bigPath = path.join(tmp, 'h-17mib.pdf'); fs.writeFileSync(bigPath, big);
  const c = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'src/pdf-forms-read.js')).href)}); const fs = await import('node:fs'); const r = await m.readForm(new Uint8Array(fs.readFileSync(${JSON.stringify(bigPath)}))); console.log(JSON.stringify({ code: r.error && r.error.code, rss: process.resourceUsage().maxRSS }));`], { encoding: 'utf8', timeout: 300000 });
  const o = JSON.parse(c.stdout.trim().split('\n').pop());
  eq(o.code, 'text-too-long', 'a 17 MiB value (no cross-reference): refused');
  rss['h-17mib.pdf'] = Math.round(o.rss / 1024);
  ok(rss['h-17mib.pdf'] < 400, `a 17 MiB value: ${rss['h-17mib.pdf']} MB`);
  // the limits of one file, lowered: fields, pages, text
  eq((await R.readForm(bytesOf('f01-form.pdf'), { limits: { ...R.LIMITS, fields: 5 } })).error.code, 'too-many-fields', 'more fields than the limit: refused');
  eq((await R.readForm(bytesOf('f01-form.pdf'), { limits: { ...R.LIMITS, pages: 1 } })).error.code, 'too-many-pages', 'more pages than the limit: refused');
  eq((await R.readForm(bytesOf('f01-form.pdf'), { limits: { ...R.LIMITS, text: 50 } })).error.code, 'text-too-long', 'more text than the limit: refused');
  eq((await R.readForm(bytesOf('f01-form.pdf'), { limits: { ...R.LIMITS, bytes: 100 } })).error.code, 'too-large', 'a file over the size limit: refused');
  // a broken file next to good ones: the reader answers, never throws
  for (const bad of [new Uint8Array(0), Uint8Array.from(Buffer.from('%PDF-1.7\n' + '<<'.repeat(5000))), Uint8Array.from(Buffer.from('%PDF-1.7\n1 0 obj << /Kids [1 0 R] >> endobj trailer << /Root 1 0 R >>')), bytesOf('f01-form.pdf').subarray(0, 2000)]) {
    const r = await R.readForm(bad);
    ok(r && (r.error || Array.isArray(r.fields)), 'a broken file gives an answer');
  }
  lines.push(`limits: ${Object.entries(rss).map(([f, m]) => `${f} refused at ${m} MB`).join(', ')} (each in its own process; limit 400 MB); 300 forms in one table; fields, pages, text and size limits refused; broken files answered`);
}

// ---------- time: linear in the input (tests/timing.mjs: processor time, the ratio of two sizes) ----------
{
  const te = new TextEncoder();
  const a = await linear((c, m) => ok(c, m), { name: 'rich text, a tag left open at the end', make: (k) => { const s = '<p>x</p>&amp;<b'.repeat(k / 16); return () => R.richText(s); }, sizes: [1000000, 3000000] });
  const b = await linear((c, m) => ok(c, m), { name: 'a file of objects without a cross-reference', make: (k) => { const s = te.encode('%PDF-1.7\n' + '1 0 obj (a) endobj\n'.repeat(k / 20)); return () => R.readForm(s); }, sizes: [1000000, 3000000] });
  const c = await linear((c2, m) => ok(c2, m), { name: 'many fields', make: (k) => { const parts = ['%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [', '] >> >> endobj 2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n']; const ids = []; const objs = []; for (let i = 0; i < k / 50; i++) { ids.push(`${i + 3} 0 R`); objs.push(`${i + 3} 0 obj << /FT /Tx /T (f${i}) /V (v) >> endobj\n`); } const s = te.encode(parts[0] + ids.join(' ') + parts[1] + objs.join('') + 'trailer << /Root 1 0 R >>\n'); return () => R.readForm(s, { limits: { ...R.LIMITS, fields: 1e6 } }); }, sizes: [200000, 600000] });
  lines.push(`processor time: rich text ${a.a.toFixed(0)}/${a.b.toFixed(0)} ms, objects found without a cross-reference ${b.a.toFixed(0)}/${b.b.toFixed(0)} ms, fields ${c.a.toFixed(0)}/${c.b.toFixed(0)} ms (3 times the input each)`);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`pdf-forms: ${n} checks passed`);
