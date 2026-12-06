// Fix MP3 Tag Encoding in Node: the reader in src/id3/ must be the id3 engine's files unchanged (and its guess.js the
// same file as src/bookmarks/guess.js); then every made-up test file (research/fix-mp3-tag-encoding/make_samples.py)
// goes through what the page does (src/mp3-tags.js: the table, the first pick, the changes, the copy) in both write
// formats and both ID3v1 choices, and each copy is judged by research/fix-mp3-tag-encoding/check.py, a separate reader
// in Python. The id3 engine's own samples go through the same steps, judged by "the original after its tags ends the
// copy". Worst-case inputs must open and be written within time caps that grow at most linearly.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { linear } from './timing.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = path.join(ROOT, '../engines/id3');
const RES = path.join(ROOT, 'research/fix-mp3-tag-encoding');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };

// ---------- the reader is the engine's, byte for byte ----------
const copies = fs.readdirSync(path.join(ROOT, 'src/id3')).sort();
eq(copies, fs.readdirSync(path.join(ENGINE, 'src')).sort(), 'src/id3 holds the engine\'s files');
for (const f of copies) eq(fs.readFileSync(path.join(ROOT, 'src/id3', f)).equals(fs.readFileSync(path.join(ENGINE, 'src', f))), true, `src/id3/${f} = engines/id3/src/${f}`);
eq(fs.readFileSync(path.join(ROOT, 'src/id3/guess.js')).equals(fs.readFileSync(path.join(ROOT, 'src/bookmarks/guess.js'))), true, 'src/id3/guess.js = src/bookmarks/guess.js (the two engines share it)');

const S = await import(path.join(ROOT, 'src/mp3-tags.js'));
const { setDecoder } = await import(path.join(ROOT, 'src/id3/index.js'));
// Node's TextDecoder('euc-kr') lacks the CP949 extension that browsers decode under that label: the engine's tests
// replace it with a table made by Python's cp949 codec, and so does this one
const { installTableDecoders } = await import(path.join(ENGINE, 'tests/decoders.mjs'));
installTableDecoders(setDecoder, 'python3');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-mt-'));
const DEV = path.join(tmp, 'samples'), OUT = path.join(tmp, 'out');
fs.mkdirSync(OUT);
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const check = (...a) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), ...a], { encoding: 'utf8', maxBuffer: 1 << 26 }));
const blobOf = (file) => new Blob([fs.readFileSync(file)]);

// ---------- the made-up files ----------
const st = { files: 0, refused: 0, right: 0, garbled: 0, firstRight: 0, copies: 0, judged: 0, fields: 0 };
for (const [name, x] of Object.entries(EXP)) {
  st.files++;
  const file = path.join(DEV, name);
  const doc = await S.open(blobOf(file));
  if (x.refuse) { eq(doc.error && doc.error.code, x.refuse, name + ': refused'); st.refused++; continue; }
  ok(!doc.error, name + ': opens ' + (doc.error && doc.error.code));
  const m = S.fileModel(doc);
  const pick = S.firstPick(m, {});
  if (x.group === 'right') { eq([m.nothing, pick], [true, 'keep'], name + ': nothing looks garbled'); st.right++; continue; }
  st.garbled++;
  if (pick === x.encoding) st.firstRight++;
  ok(m.columns.includes(x.encoding) || pick === x.encoding, `${name}: ${x.encoding} among the columns (${m.columns})`);
  ok(m.columns.length <= S.COLUMNS, name + ': at most COLUMNS');
  if (x.title) ok(m.rows.every((r) => r.key !== 't0.TIT2'), name + ': an ASCII title is not a row');
  // the side-by-side cell of the right encoding is the text the file was made from
  for (const [key, want] of Object.entries(x.fields)) {
    const r = m.rows.find((y) => y.key === key);
    if (!r) continue;
    const shown = r.kind === 'usertext' ? `${r.description}: ${want}` : want; // a user text field shows its description first
    ok(r.notExamined || S.cut(r.read[x.encoding] ?? '') === S.cut(shown), `${name} ${key}: shown as ${x.encoding}: ${r.read[x.encoding]} (want ${want})`);
  }
  // written with the right encoding, in both formats and both ID3v1 choices
  for (const [format, v1] of [['v23', 'keep'], ['v24', 'keep'], ['v23', 'remove']]) {
    const { changes, skipped } = S.changesFor(m, x.encoding, S.firstTicked(m));
    eq(skipped, [], name + ': nothing skipped');
    const r = await S.fixFile(doc, changes, S.writeOptions(format, v1));
    ok(!r.error && !r.unchanged, `${name} ${format}: copy made (${r.error || 'unchanged'})`);
    ok(r.rows.length > 0, name + ': rows read back');
    const o = path.join(OUT, `${format}-${v1}-${name}`);
    fs.writeFileSync(o, Buffer.from(await r.blob.arrayBuffer()));
    const c = check('verify', file, o, path.join(DEV, 'expected.json'), name, format, v1);
    ok(c.ok, `${name} ${format} ${v1}: ${c.problems.join('; ')}`);
    eq(c.audioSha256, x.layout.audioSha256, name + ': audio SHA-256 by check.py');
    st.copies++; st.judged += c.ok ? 1 : 0; st.fields += Object.keys(x.fields).length;
  }
}
eq(st.firstRight, st.garbled, `first pick right on every made-up garbled file (${st.firstRight}/${st.garbled})`);
console.log(`made-up files: ${st.files} (${st.garbled} garbled, first pick right ${st.firstRight}; ${st.right} right, nothing flagged; ${st.refused} refused with the expected code); ${st.copies} copies in 3 settings, ${st.judged} passed check.py`);

// ---------- the judge catches broken copies ----------
{
  const name = 'g-ko-v1+v23-1.mp3', file = path.join(DEV, name);
  const doc = await S.open(blobOf(file)), m = S.fileModel(doc);
  const r = await S.fixFile(doc, S.changesFor(m, 'euc-kr', S.firstTicked(m)).changes, S.writeOptions('v23', 'keep'));
  const good = Buffer.from(await r.blob.arrayBuffer());
  const tagEnd = 10 + ((good[6] << 21) | (good[7] << 14) | (good[8] << 7) | good[9]);
  const tit = good.indexOf(Buffer.from('TIT2'));
  const MUT = {
    'one audio byte changed': (b) => { b[tagEnd + 1000] ^= 1; return b; },
    'one audio byte left out': (b) => Buffer.concat([b.subarray(0, tagEnd + 500), b.subarray(tagEnd + 501)]),
    'a byte of the fixed title changed': (b) => { b[tit + 14] ^= 1; return b; },
    'the title written as ISO-8859-1': (b) => { b[tit + 10] = 0; return b; },
    'the ID3v1 tag changed': (b) => { b[b.length - 100] ^= 1; return b; },
    'the picture of an unchanged frame cut': (b) => { const at = b.indexOf(Buffer.from('APIC')); b[at + 30] ^= 0x10; return b; },
  };
  let caught = 0;
  for (const [what, f] of Object.entries(MUT)) {
    const o = path.join(OUT, 'mutant.mp3'); fs.writeFileSync(o, f(Buffer.from(good)));
    const c = check('verify', file, o, path.join(DEV, 'expected.json'), name, 'v23', 'keep');
    ok(!c.ok, 'check.py must fail: ' + what); caught++;
  }
  const o = path.join(OUT, 'good.mp3'); fs.writeFileSync(o, good);
  ok(check('verify', file, o, path.join(DEV, 'expected.json'), name, 'v23', 'keep').ok, 'check.py passes the unbroken copy');
  console.log(`check.py caught ${caught} of ${Object.keys(MUT).length} broken copies and passed the unbroken one`);
}

// ---------- the batch choice, the guess over files, a wrong pick ----------
{
  const docs = [];
  for (const f of ['g-ko-v23-1.mp3', 'g-ja-v1-1.mp3', 'r-de-latin1-v24.mp3']) docs.push(await S.open(blobOf(path.join(DEV, f))));
  const g = S.guessAcross(docs);
  const across = { encoding: g.encoding, confident: g.confident };
  const picks = docs.map((d) => S.firstPick(S.fileModel(d), { across }));
  eq(picks, ['euc-kr', 'shift_jis', 'keep'], 'mixed languages: each file keeps its own guess (across: ' + g.encoding + (g.confident ? ' confident' : '') + ')');
  const ko = S.fileModel(docs[0]);
  eq(S.firstPick(ko, { batch: 'gbk' }), 'gbk', 'batch GBK reads a Korean file and is taken (the person chose it)');
  eq(S.firstPick(ko, { batch: 'keep' }), 'keep', 'batch keep');
  eq(S.firstPick(S.fileModel(docs[1]), { batch: 'utf-8' }), 'shift_jis', 'batch UTF-8 cannot read this Japanese file: its own guess stays');
  eq(S.columnsFor(ko, 'windows-1253').slice(-1), ['windows-1253'], 'a picked encoding outside the columns gets a column');
  // untick every row: nothing to write
  eq(Object.keys(S.changesFor(ko, 'euc-kr', new Set()).changes), [], 'unticked: no change');
  eq((await S.fixFile(docs[0], {}, S.writeOptions('v23', 'keep'))).unchanged, true, 'no change, no copy');
  // a wrong pick is written as picked (the page does not overrule the person) and the audio is still kept
  const r = await S.fixFile(docs[0], S.changesFor(ko, 'gbk', S.firstTicked(ko)).changes, S.writeOptions('v23', 'keep'));
  ok(!r.error && r.rows.find((x) => x.id === 'TIT2').value === ko.rows.find((x) => x.id === 'TIT2').read.gbk, 'wrong pick written as shown in its column');
}
eq(S.outNames(['a.mp3', 'A.MP3', 'b:c?.mp3', '..', 'x.MP3', 'x.mp3']), ['a.mp3', 'A (2).MP3', 'b_c_.mp3', 'file.mp3', 'x.MP3', 'x (2).mp3'], 'copy names');
eq(S.outNames(['CON.mp3', 'nul.MP3', 'com1.mp3', 'Lpt9.x.mp3', 'console.mp3']), ['_CON.mp3', '_nul.MP3', '_com1.mp3', '_Lpt9.x.mp3', 'console.mp3'], 'names Windows reserves get _');
// "Shown now": a field declared ISO-8859-1 drawn as Windows-1252, undefined bytes and controls written out; the
// values compared and written stay the engine's
eq(S.visible('\u0082\u00b1\u0081A\u0009\u008d\u00e9', true), '\u201a\u00b1\\x81A\\x09\\x8D\u00e9', 'visible: 1252 letters, \\x for undefined and controls');
eq(S.visible('\u0082\u00e9', false), '\\x82\u00e9', 'visible: a Unicode field keeps its letters, controls written out');
{
  const ja = S.fileModel(await S.open(blobOf(path.join(DEV, 'g-ja-v23-1.mp3'))));
  ok(ja.rows.every((r) => !/[\u0000-\u001f\u007f-\u009f]/.test(r.nowShown)), 'Shift_JIS file: no invisible control left in Shown now');
  ok(ja.rows.some((r) => r.nowShown !== r.now), 'Shift_JIS file: Shown now differs from the declared Latin-1 reading');
}
{ // a garbled title over 64 KB: not examined, not ticked at first; ticked, it is written
  const ss = (k) => [(k >> 21) & 127, (k >> 14) & 127, (k >> 7) & 127, k & 127];
  const t = Buffer.concat([Buffer.from([0]), Buffer.alloc(70000, 0xb0)]), fr = Buffer.concat([Buffer.from('TIT2'), Buffer.from([t.length >>> 24, (t.length >>> 16) & 255, (t.length >>> 8) & 255, t.length & 255, 0, 0]), t]);
  const ar = Buffer.concat([Buffer.from('TPE1'), Buffer.from([0, 0, 0, 5, 0, 0, 0, 0xc7, 0xd1, 0xba, 0xb0])]);
  const body = Buffer.concat([fr, ar, Buffer.alloc(16)]); const au = Buffer.alloc(417 * 3); for (let i = 0; i < 3; i++) au.set([0xff, 0xfb, 0x90, 0xc0], i * 417);
  const d = await S.open(new Blob([Buffer.from('ID3'), Buffer.from([3, 0, 0, ...ss(body.length)]), body, au]));
  const m = S.fileModel(d), tk = S.firstTicked(m);
  eq([m.rows.find((r) => r.key === 't0.TIT2').notExamined, tk.has('t0.TIT2'), tk.has('t0.TPE1')], ['too-long', false, true], 'a 70 KB title starts unticked');
  const r = await S.fixFile(d, S.changesFor(m, 'euc-kr', new Set([...tk, 't0.TIT2'])).changes, S.writeOptions('v23', 'keep'));
  ok(!r.error && r.rows.some((x) => x.key === 't0.TIT2'), 'ticked, the long title is written');
}

// ---------- the id3 engine's samples ----------
{
  const dir = path.join(tmp, 'engine');
  execFileSync('python3', ['-I', path.join(ENGINE, 'tests/make_samples.py'), dir], { stdio: 'ignore' });
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const e = { files: 0, refused: 0, nothing: 0, copies: 0, same: 0, refusedWrite: 0, firstRight: 0, garbled: 0 };
  for (const m of man) {
    e.files++;
    const file = path.join(dir, m.file), x = m.expect;
    const doc = await S.open(blobOf(file));
    if (x.error) { eq(doc.error && doc.error.code, x.error, m.file + ': refused'); e.refused++; continue; }
    ok(!doc.error, m.file + ': opens');
    const md = S.fileModel(doc);
    const pick = x.garbled ? x.encoding : S.firstPick(md, {});
    if (x.garbled && m.group === 'garbled') { e.garbled++; if (S.firstPick(md, {}) === x.encoding) e.firstRight++; }
    if (pick === 'keep') { e.nothing++; continue; }
    const { changes } = S.changesFor(md, pick, S.firstTicked(md));
    for (const format of ['v23', 'v24']) {
      const r = await S.fixFile(doc, changes, S.writeOptions(format, 'keep'));
      if (r.unchanged) continue;
      if (r.error) { e.refusedWrite++; ok(['not-writable', 'cannot-decode'].includes(r.error), `${m.file}: ${r.error}`); continue; }
      const o = path.join(OUT, `engine-${format}-${m.file}`);
      fs.writeFileSync(o, Buffer.from(await r.blob.arrayBuffer()));
      // a tag appended at the end is rewritten too: the check is the audio section the sample maker wrote down
      const c = m.layout && !doc.tail.some((t) => t.kind === 'id3v2') ? check('suffix', file, o, 'keep') : check('audio', file, o, String(m.layout.audioStart), String(m.layout.audioEnd));
      ok(c.ok, `${m.file} ${format}: the original's audio is in the copy unchanged`);
      e.copies++; if (c.ok) e.same++;
    }
  }
  console.log(`engine samples: ${e.files} files, ${e.refused} refused, ${e.nothing} with nothing picked, ${e.copies} copies, the original's audio unchanged in the copy (check.py) ${e.same}/${e.copies}, ${e.refusedWrite} writes refused by the engine; first pick right on ${e.firstRight}/${e.garbled} garbled files of the engine's phrase sets`);
}

// ---------- worst-case inputs: time grows at most linearly, under caps ----------
{
  const ss = (k) => [(k >> 21) & 127, (k >> 14) & 127, (k >> 7) & 127, k & 127];
  const be = (k) => [k >>> 24, (k >>> 16) & 255, (k >>> 8) & 255, k & 255];
  const fr = (id, d) => Buffer.concat([Buffer.from(id), Buffer.from([...be(d.length), 0, 0]), d]);
  const ko = Buffer.from('bdbabfeb20b1e2beef20', 'hex');
  const fill = (k) => { const b = Buffer.alloc(k); for (let i = 0; i < k; i++) b[i] = ko[i % ko.length]; return b; };
  const audio = (() => { const f = Buffer.alloc(417); f[0] = 0xff; f[1] = 0xfb; f[2] = 0x90; return Buffer.concat(Array(10).fill(f)); })();
  const mp3 = (frames, extra = Buffer.alloc(0)) => { const body = Buffer.concat([...frames, Buffer.alloc(16)]); return Buffer.concat([Buffer.from('ID3'), Buffer.from([3, 0, 0, ...ss(body.length)]), body, extra, audio]); };
  const SHAPES = {
    'k x 100,000 empty frames (over the 10,000 limit)': (k) => mp3(Array.from({ length: k * 100000 }, () => fr('TXXX', Buffer.from([0, 0x41])))),
    'k x 1,500 garbled frames': (k) => mp3(Array.from({ length: k * 1500 }, (_, i) => fr('TXXX', Buffer.concat([Buffer.from([0]), Buffer.from('k' + i), Buffer.from([0]), fill(200)])))),
    'a garbled title of k x 2 MB': (k) => mp3([fr('TIT2', Buffer.concat([Buffer.from([0]), fill(k * 2e6)]))]),
    'frame sizes larger than the tag, k x 50,000 times': (k) => mp3(Array.from({ length: k * 50000 }, () => Buffer.from([0x54, 0x49, 0x54, 0x32, 0x7f, 0xff, 0xff, 0xff, 0, 0]))),
    'k x 2 MB of 0xFF bytes after a garbled tag (false frame syncs)': (k) => mp3([fr('TIT2', Buffer.concat([Buffer.from([0]), fill(20)]))], Buffer.alloc(k * 2e6, 0xff)),
    'k x 4,000 ID3 headers in a row (over the 8-tag limit)': (k) => Buffer.concat([...Array(k * 4000).fill(Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0])), audio]),
  };
  // tests/timing.mjs: the smallest of 3 runs at k = 1 and 2, taken the same moment; doubling the input may take at most
  // 2.6 times as long (not compared when both are under 100 ms); 15,000 ms at 2k only as a ceiling for a run that hangs
  const out = [];
  for (const [label, make] of Object.entries(SHAPES)) {
    const run = (k) => { const b = make(k); return async () => {
      const d = await S.open(new Blob([b]));
      if (!d.error) { const md = S.fileModel(d); const p = md.guess || md.columns[0]; if (p) await S.fixFile(d, S.changesFor(md, p, S.firstTicked(md)).changes, S.writeOptions('v23', 'keep')); }
    }; };
    const r = await linear(ok, { name: label, make: run, sizes: [1, 2], ratio: 2.6, floor: 100, cap: 15000 });
    out.push(`${label} ${r.a.toFixed(0)}/${r.b.toFixed(0)} ms`);
  }
  console.log('worst cases, open + table + write at k = 1 and 2: ' + out.join('; '));
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`mp3-tags: ${n} checks passed`);
