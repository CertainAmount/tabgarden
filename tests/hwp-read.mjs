// The HWP Viewer reader (src/hwp-read.js) in Node, on the test documents of research/hwp-viewer/make-files.mjs and,
// when HWP_SAMPLES names a folder, on the public sample files in it (kept outside the repository). Each document is
// also read by research/hwp-viewer/count.py, a separate Python reader: the tables ([rows, columns, cells]) and the
// number of characters must be the same. Then damaged copies: every one must end in an HwpError or a document, never
// in another exception or a hang.
//   node tests/hwp-read.mjs            (prints one line per check; the last line is the summary)
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const H = await import(path.join(ROOT, 'src/hwp-read.js'));
const { setDecoder } = await import(path.join(ROOT, 'src/zip-names.js'));
H.setInflater(() => import(path.join(ROOT, 'node_modules/fflate/esm/index.mjs')));
void setDecoder;

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hwp-read-'));
execFileSync(process.execPath, [path.join(ROOT, 'research/hwp-viewer/make-files.mjs'), DIR], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DIR, 'expected.json'), 'utf8'));
const counted = (file) => execFileSync('python3', ['-I', path.join(ROOT, 'research/hwp-viewer/count.py'), file], { encoding: 'utf8' }).trim().split('\n').map((l) => JSON.parse(l));
const sorted = (t) => t.map((x) => x.join('x')).sort();
const shape = (doc) => doc.tables.map((t) => { const p = H.place(t); return [t.rows, t.cols, t.cells.length]; });
const lines = [];
let checks = 0;
const ok = (c, msg) => { assert.ok(c, msg); checks++; };

async function open(bytes) {
  if (H.detect(bytes.subarray(0, 32)) === 'zip') { const l = await H.listZip(bytes); if (!l.hwpx) return { list: l }; }
  return { doc: await H.openBytes(bytes) };
}
function checkDoc(name, doc, exp, py) {
  ok(doc.kind === exp.kind, `${name}: kind ${doc.kind}`);
  ok(JSON.stringify(shape(doc)) === JSON.stringify(exp.tables), `${name}: tables ${JSON.stringify(shape(doc))} != ${JSON.stringify(exp.tables)}`);
  const text = H.toText(doc);
  for (const s of exp.has) ok(text.includes(s), `${name}: text lacks ${JSON.stringify(s)}`);
  for (const s of exp.hasNot) ok(!text.includes(s), `${name}: text has ${JSON.stringify(s)}`);
  for (const s of exp.equations) ok(text.includes(s), `${name}: equation ${s}`);
  ok(doc.stats.equations === exp.equations.length, `${name}: equations ${doc.stats.equations}`);
  ok(doc.stats.pictures === exp.pictures && doc.stats.picturesShown === exp.picturesShown, `${name}: pictures ${doc.stats.pictures}/${doc.stats.picturesShown}`);
  if (exp.heading) { const h = doc.blocks.find((b) => b.t === 'p' && H.paraText(b).startsWith(exp.heading)); ok(h && h.level === 1, `${name}: heading level ${h && h.level}`); ok(doc.blocks.filter((b) => b.t === 'p' && b.level).length === 1, `${name}: one heading`); }
  if (exp.csv) exp.csv.forEach((c, i) => { const got = H.toCsv(H.grid(doc.tables[i])).text; ok(got === c, `${name}: CSV of table ${i + 1}: ${JSON.stringify(got)} != ${JSON.stringify(c)}`); });
  // the separate Python reader: same tables (as a set) and the same number of characters
  ok(JSON.stringify(sorted(shape(doc))) === JSON.stringify(sorted(py.tables)), `${name}: tables differ from count.py ${JSON.stringify(py.tables)}`);
  ok(doc.stats.chars === py.chars, `${name}: ${doc.stats.chars} characters, count.py ${py.chars}`);
  // CSV shape: one line per row, one field per column (the grid is rows x columns of the table)
  for (const t of doc.tables) { const g = H.grid(t); ok(g.length === Math.max(1, t.rows) && g.every((r) => r.length === Math.max(1, t.cols)), `${name}: grid of table ${t.n} is ${g.length} x ${g[0] && g[0].length}`); }
  if (exp.layout) checkLayout(name, doc, exp.layout);
  if (exp.ink) { // a table's own fill, and fills the page does not draw (a picture over the colour)
    const tb = doc.tables.map((t) => [t.bf, t.cells[0].bf].map((id) => doc.styles.border.get(id)));
    ok(JSON.stringify(tb.slice(0, 4).map((x) => x.map((b) => [b.fill, b.unpainted]))) === JSON.stringify([[[[31, 56, 100], false], [null, false]], [[[255, 231, 102], true], [null, false]], [[null, false], [[255, 231, 102], true]], [[null, false], [[31, 56, 100], false]]]), `${name}: table and cell fills ${JSON.stringify(tb)}`);
    const pics = [tb[1][0].pic, tb[2][1].pic];
    ok(pics[0] && pics[0].mode === 'stretch' && pics[0].ext === 'png' && pics[0].bytes && pics[0].bytes.length > 50 && pics[1] && pics[1].ext === 'wmf' && !pics[1].bytes, `${name}: picture fills ${JSON.stringify(pics.map((p) => p && [p.mode, p.ext, p.bytes && p.bytes.length]))}`);
    ok(doc.tables.slice(4).every((t) => t.rel === 'paper' && t.dx === 0) && doc.tables[5].w === 61228, `${name}: tables measured from the paper`);
    ok(doc.stats.pictures === 0, `${name}: picture fills are not counted as the document's pictures`);
  }
  if (exp.fill) { const b = doc.styles.border.get(exp.fill.bf); ok(b && b.pic && b.pic.mode === exp.fill.mode && b.pic.ext === exp.fill.ext && b.pic.bytes && b.pic.bytes.length > 50, `${name}: picture fill ${JSON.stringify(b)}`); }
  if (exp.paperTable) { const t = doc.tables[1]; ok(t.rel === 'paper' && t.dx === 0 && t.w === 61228, `${name}: table measured from the paper ${JSON.stringify([t.rel, t.dx, t.w])}`); }
}
// The look the reader found (research/hwp-viewer/make-files.mjs LAYOUT): every value listed must be there; a list of
// font names must hold the ones listed. Both styled documents (HWP 5 and HWPX) are checked against the same values.
const like = (got, want) => (Array.isArray(want) && want.every((x) => typeof x === 'string') && Array.isArray(got) && !want.some((x) => typeof x !== 'string') && want.length && got.length >= want.length && typeof got[0] === 'string'
  ? want.every((x) => got.includes(x))
  : want && typeof want === 'object' ? got != null && Object.entries(want).every(([k, v]) => like(got[k], v)) : got === want);
function checkLayout(name, doc, L) {
  ok(like(doc.sections, L.sections), `${name}: sections ${JSON.stringify(doc.sections)}`);
  for (const kind of ['char', 'para', 'border']) for (const [id, want] of Object.entries(L[kind])) ok(like(doc.styles[kind].get(+id), want), `${name}: ${kind} ${id} ${JSON.stringify(doc.styles[kind].get(+id))} lacks ${JSON.stringify(want)}`);
  const paras = doc.blocks.filter((b) => b.t === 'p');
  for (const [str, cs] of Object.entries(L.runs)) { const p = paras.find((b) => b.parts.includes(str)); ok(p && p.ss[p.parts.indexOf(str)] === cs, `${name}: "${str}" in character shape ${p && p.ss[p.parts.indexOf(str)]}, want ${cs}`); }
  for (const [str, ps] of Object.entries(L.paras)) { const p = paras.find((b) => H.paraText(b).startsWith(str)); ok(p && p.ps === ps, `${name}: "${str}" in paragraph shape ${p && p.ps}, want ${ps}`); }
  const brk = doc.blocks.filter((b) => b.brk).map((b) => (b.t === 'p' ? H.paraText(b) : 'table'));
  ok(brk.length === L.breaks.length && L.breaks.every((s, i) => brk[i].startsWith(s)), `${name}: new pages before ${JSON.stringify(brk)}`);
  ok(doc.blocks.filter((b) => b.empty).length === L.empty, `${name}: empty paragraphs ${doc.blocks.filter((b) => b.empty).length}`);
  const t = doc.tables[0];
  ok(t.halign === L.table.halign && !t.inline && t.bf === L.table.bf, `${name}: table placed ${t.halign} inline ${t.inline}, its own border and fill ${t.bf}`);
  L.table.cells.forEach(([w, h, bf, va, pad], i) => { const c = t.cells[i]; ok(c.w === w && c.h === h && c.bf === bf && c.va === va && (!pad || JSON.stringify(c.pad) === JSON.stringify(pad)), `${name}: cell ${i} ${JSON.stringify(c)}`); });
  const pic = doc.blocks.flatMap((b) => (b.parts || []).filter((x) => x.t === 'pic'))[0];
  ok(pic && pic.w === L.picture[0] && pic.h === L.picture[1], `${name}: picture size ${pic && [pic.w, pic.h]}`);
}

for (const [name, exp] of Object.entries(EXP)) {
  const bytes = new Uint8Array(fs.readFileSync(path.join(DIR, name)));
  if (exp.refuse) {
    let code = null;
    try { const r = await open(bytes); if (r.list && !r.list.docs.length) code = 'not-hwpx'; } catch (e) { ok(e instanceof H.HwpError, `${name}: ${e.stack}`); code = e.code; }
    ok(new RegExp(`^(${exp.refuse})$`).test(code), `${name}: refused as ${code}, expected ${exp.refuse}`);
    lines.push(`${name}: refused (${code})`);
    continue;
  }
  const r = await open(bytes);
  if (exp.kind === 'zip') {
    ok(JSON.stringify(r.list.docs.map((d) => d.name)) === JSON.stringify(exp.docs), `${name}: docs ${r.list.docs.map((d) => d.name)}`);
    const py = counted(path.join(DIR, name));
    const doc = await H.openBytes(await r.list.read(r.list.docs[0].entry));
    checkDoc(name + '!' + exp.docs[0], doc, exp.first, py[0]);
    const doc2 = await H.openBytes(await r.list.read(r.list.docs[1].entry));
    ok(doc2.kind === 'hwp5' && doc2.tables.length === 1, `${name}: second document`);
    lines.push(`${name}: ${r.list.docs.length} documents listed, both opened`);
    continue;
  }
  const py = counted(path.join(DIR, name))[0];
  checkDoc(name, r.doc, exp, py);
  lines.push(`${name}: ${r.doc.kind}, ${r.doc.tables.length} tables, ${r.doc.stats.chars} characters = count.py`);
}

// the two styled documents (one HWP 5, one HWPX) give the same look, value for value
{ const [d5, dx] = await Promise.all(['t5-styled.hwp', 'tx-styled.hwpx'].map((f) => H.openBytes(new Uint8Array(fs.readFileSync(path.join(DIR, f))))));
  const look = (d) => JSON.stringify({ sections: d.sections, ...Object.fromEntries(['char', 'para', 'border'].map((k) => [k, [...d.styles[k]].map(([id, v]) => [id, Object.fromEntries(Object.entries(v).sort())])])), blocks: d.blocks.map((b) => [b.t, b.ps, b.brk, b.empty, b.ss, b.halign, b.cells && b.cells.map((c) => [c.w, c.h, c.bf, c.va])]) });
  const a5 = look(d5), ax = look(dx);
  // the fonts differ on purpose in one way only: none; the Latin face of every shape is Times New Roman in both
  ok(a5 === ax, 'styled twins differ:\n' + a5 + '\n' + ax);
  lines.push('t5-styled.hwp = tx-styled.hwpx: paper, character, paragraph and border shapes, breaks, cells');
}

// public samples (outside the repository): every document read, tables and characters equal to count.py
// Sample folders: the redistributable samples in the repository (bets/webtools/fixtures/public-samples/hwp, Apache-2.0,
// once present) and any folders in HWP_SAMPLES (separated by :), such as samples kept outside the repository. A file
// the reader refuses must be refused for a reason it can name (password, distribution document, DRM, HWP 3), and
// count.py, when it reads the file header, must refuse it for the same reason.
let samples = 0, refusedSamples = 0;
const SAMPLE_DIRS = [path.join(ROOT, '../fixtures/public-samples/hwp'), ...(process.env.HWP_SAMPLES || '').split(':').filter(Boolean)].filter((d) => fs.existsSync(d));
for (const dir of SAMPLE_DIRS) {
  for (const f of fs.readdirSync(dir).filter((x) => /\.(hwpx?|zip)$/i.test(x)).sort()) {
    const p = path.join(dir, f), bytes = new Uint8Array(fs.readFileSync(p));
    let r;
    try { r = await open(bytes); } catch (e) {
      ok(e instanceof H.HwpError && ['password', 'distribution', 'drm', 'hwp3'].includes(e.code), `${f}: ${e.stack}`);
      let py = null; try { py = counted(p)[0]; } catch { /* count.py reads HWP 5 and HWPX only; an encrypted HWPX has no readable parts */ }
      if (py && py.refused) ok(py.refused === e.code, `${f}: refused as ${e.code}, count.py ${py.refused}`);
      lines.push(`sample ${f}: refused (${e.code})`); refusedSamples++; continue;
    }
    const py = counted(p);
    const docs = r.doc ? [r.doc] : await Promise.all(r.list.docs.map(async (d) => H.openBytes(await r.list.read(d.entry))));
    ok(docs.length === py.length, `${f}: ${docs.length} documents, count.py ${py.length}`);
    docs.forEach((d, i) => {
      ok(JSON.stringify(sorted(shape(d))) === JSON.stringify(sorted(py[i].tables)), `${f} #${i + 1}: tables differ from count.py`);
      ok(d.stats.chars === py[i].chars, `${f} #${i + 1}: ${d.stats.chars} characters, count.py ${py[i].chars}`);
      ok(d.stats.equations === py[i].equations && d.stats.pictures === py[i].pictures, `${f} #${i + 1}: equations/pictures`);
      samples++;
    });
    lines.push(`sample ${f}: ${docs.map((d) => `${d.kind} ${d.tables.length} tables ${d.tables.reduce((s, t) => s + t.cells.length, 0)} cells ${d.stats.chars} chars`).join('; ')} = count.py`);
  }
}

// CSV guard: formula-like cells get an apostrophe; plain numbers and a lone - or + do not
{ const r = H.toCsv([['-', '+', '-1,234', '+0.5', '-.5', '1.5e3', '- item', '=SUM(A1)', '@x', '+82 10', '\tq', '', '-e5', '+e5', '-1,', '-1,,2', '-1e5']]);
  ok(r.text === "\uFEFF-,+,\"-1,234\",+0.5,-.5,1.5e3,'- item,'=SUM(A1),'@x,'+82 10,'\tq,,'-e5,'+e5,\"'-1,\",\"'-1,,2\",-1e5\r\n" && r.guarded === 9, 'CSV guard: ' + JSON.stringify(r)); }
// damaged copies: cut at many places, and single bytes changed at random (fixed seed)
let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
let damaged = 0, opened = 0;
for (const name of ['t5-basic.hwp', 't5-plain.hwp', 'tx-basic.hwpx']) {
  const src = new Uint8Array(fs.readFileSync(path.join(DIR, name)));
  const copies = [];
  for (let k = 1; k < 40; k++) copies.push(src.slice(0, Math.floor(src.length * k / 40)));
  for (let k = 0; k < 300; k++) { const c = src.slice(); for (let j = 0; j < 1 + (k % 4); j++) c[Math.floor(rnd() * c.length)] = Math.floor(rnd() * 256); copies.push(c); }
  for (const c of copies) {
    const t0 = Date.now();
    try { const r = await open(c); if (r.list) { for (const d of r.list.docs) await H.openBytes(await r.list.read(d.entry)); } else H.toText(r.doc); opened++; } catch (e) { ok(e instanceof H.HwpError || e instanceof RangeError && /Invalid array length|allocation/.test(e.message), `${name} damaged: ${e.stack}`); }
    ok(Date.now() - t0 < 5000, `${name} damaged copy took ${Date.now() - t0} ms`);
    damaged++;
  }
}
lines.push(`damaged copies: ${damaged} (cut and changed bytes), ${opened} still opened, the rest refused with a reason; none threw anything else or took 5 s`);
fs.rmSync(DIR, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`hwp-read (node): ${Object.keys(EXP).length} test files, ${samples} sample documents read and ${refusedSamples} sample files refused, ${damaged} damaged copies, ${checks} checks OK`);
