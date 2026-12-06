// VCF to Excel engine (src/vcard.js) in Node: the generated test files of research/vcf-to-excel/make_samples.py and
// the 18 public sample files (../fixtures/public-samples/vcard next to the site folder, when it is there). Each
// copy is judged by research/vcf-to-excel/check.py, a separate vCard reader in Python, not by the engine's own code.
// The browser's TextDecoder is checked on the same files by tests/vcf-e2e.cjs.
//   node tests/vcard.mjs
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs'; import path from 'path'; import os from 'os'; import assert from 'assert'; import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import * as fflate from 'fflate';
import { setDecoderFactory as setCsvDecoder } from '../src/csv-excel.js';
import { open, readContacts, tableFor, xlsxBlob, csvBlob, csvText, formulaCells, setDecoderFactory, scan, qpDecode, parseHead, VcfError, OUTLOOK, looksWestern } from '../src/vcard.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RES = path.join(HERE, '../research/vcf-to-excel');
const PUBLIC = path.join(HERE, '../../fixtures/public-samples/vcard');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vcard-'));
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), TMP, '--big', '2000'], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(TMP, 'expected.json'), 'utf8'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

// CP949 as Python's codec has it (Node's ICU euc-kr lacks the CP949 extension that browsers decode)
{
  const table = JSON.parse(execFileSync('python3', ['-I', '-c', `import json
t={}
for a in range(0x81,0xff):
  for b in range(0x41,0xff):
    try: t['%02x%02x'%(a,b)]=bytes([a,b]).decode('cp949')
    except UnicodeDecodeError: pass
print(json.dumps(t))`], { encoding: 'utf8', maxBuffer: 1 << 24 }));
  const cp949 = (fatal) => { let carry = null; return { decode(b = new Uint8Array(0), { stream = false } = {}) {
    let s = '', i = 0;
    if (carry !== null) { b = new Uint8Array([carry, ...b]); carry = null; }
    for (; i < b.length; i++) {
      if (b[i] < 0x80) { s += String.fromCharCode(b[i]); continue; }
      if (i + 1 >= b.length && stream) { carry = b[i]; break; }
      const c = table[b[i].toString(16).padStart(2, '0') + (b[i + 1] ?? 0).toString(16).padStart(2, '0')];
      if (!c) { if (fatal) throw new TypeError('not CP949'); s += '�'; continue; }
      s += c; i++;
    }
    if (!stream && carry !== null) { if (fatal) throw new TypeError('cut'); s += '�'; carry = null; }
    return s;
  } }; };
  const f = (label, fatal) => (['euc-kr', 'cp949', 'ks_c_5601-1987'].includes(String(label).toLowerCase()) ? cp949(fatal) : new TextDecoder(label, { fatal }));
  setCsvDecoder(f); setDecoderFactory(f);
}
const save = async (blob, name) => { const p = path.join(TMP, 'out-' + name); fs.writeFileSync(p, Buffer.from(await blob.arrayBuffer())); return p; };
const check = (src, copy, codec, extra = []) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), src, copy, '--codec', codec, ...extra], { encoding: 'utf8', maxBuffer: 1 << 26 }));
const blobOf = (p) => new Blob([fs.readFileSync(p)]);

// ---------- small pieces ----------
eq([...qpDecode(new TextEncoder().encode('a=3Db=C3=91=ZZ='))], [...new TextEncoder().encode('a=bÑ=ZZ=')], 'quoted-printable: =XX bytes, other = kept');
eq(parseHead('item1.TEL;TYPE="cell,voice";PREF=1'), { group: 'item1', name: 'TEL', params: [['TYPE', ['cell,voice']], ['PREF', ['1']]] }, 'head: group, a quoted value is one value (types are split at commas later)');
eq(parseHead('tel;HOME;FAX').params, [['', ['HOME']], ['', ['FAX']]], 'head: 2.1 bare types');
{ // folding across chunk-free line ends; CR CR LF; a fold inside a UTF-8 letter
  const s = await scan(new Blob([new Uint8Array([...new TextEncoder().encode('BEGIN:VCARD\r\r\nVERSION:3.0\r\nFN:\xea'.replace('\xea', '')), 0xea, 0xb0, 0x0d, 0x0a, 0x20, 0x80, ...new TextEncoder().encode('\rEND:VCARD')])]));
  const r = readContacts(s, 'utf-8');
  eq(r.contacts[0].fn, '가', 'a fold inside a UTF-8 letter is joined as bytes');
}
{ // a vCard 2.1 AGENT property holding a whole card: the inner card is counted and left out, the outer one keeps its fields
  const s = await scan(new Blob(['BEGIN:VCARD\r\nVERSION:2.1\r\nN:Outer;A;;;\r\nAGENT:\r\nBEGIN:VCARD\r\nVERSION:2.1\r\nN:Inner;B;;;\r\nTEL:1\r\nEND:VCARD\r\nTEL:010-0000-0002\r\nEND:VCARD\r\n']));
  eq([s.cards.length, s.stats.nested], [1, 1], 'AGENT: one card, one nested');
  const c = readContacts(s, 'utf-8').contacts[0];
  eq([c.n[0], c.tel.map((t) => t.value)], ['Outer', ['010-0000-0002']], 'AGENT: the outer card keeps its own fields');
}
// ---------- generated files ----------
const results = [];
for (const [f, x] of Object.entries(EXP)) {
  const src = path.join(TMP, f);
  if (x.refuse) {
    let code = null; try { await open(blobOf(src)); } catch (e) { code = e instanceof VcfError ? e.code : String(e); }
    eq(code, x.refuse, f + ': refused'); continue;
  }
  const o = await open(blobOf(src));
  eq(o.utf16 || o.guess.encoding, x.auto, f + ': automatic encoding ' + JSON.stringify(o.guess));
  const read = readContacts(o.scanned, o.guess.encoding);
  if (x.photos != null) eq(read.notes.photos, x.photos, f + ': photos');
  if (x.cards != null) eq(o.scanned.cards.length, x.cards, f + ': cards');
  for (const k of ['outside', 'noColon', 'nested', 'unclosed', 'endWithout']) if (x[k] != null) eq(o.scanned.stats[k], x[k], `${f}: ${k}`);
  const t = tableFor(read);
  eq(t.kept.length, x.contacts, f + ': contacts');
  if (x.contacts_other != null) eq(tableFor(read, { other: true }).kept.length, x.contacts_other, f + ': contacts with Other');
  const codec = x.codec;
  const cx = check(src, await save(await xlsxBlob(t.header, t.rows, { fflate, name: f }), f + '.xlsx'), codec);
  ok(cx.same && cx.text_style && cx.rows === x.contacts, `${f} xlsx: ${JSON.stringify(cx)}`);
  ok(cx.phones_0_or_plus[0] === cx.phones_0_or_plus[1] && cx.cjk_names[0] === cx.cjk_names[1], f + ' xlsx kept as written');
  const cc = check(src, await save(csvBlob(t.header, t.rows), f + '.csv'), codec);
  ok(cc.same && cc.bom === true, `${f} csv: ${JSON.stringify(cc)}`);
  const to = tableFor(read, { other: true });
  const co = check(src, await save(await xlsxBlob(to.header, to.rows, { fflate, name: f }), f + '-other.xlsx'), codec, ['--other']);
  ok(co.same, `${f} xlsx with Other: ${JSON.stringify(co)}`);
  const ol = tableFor(read, { layout: 'outlook' });
  eq(ol.header, OUTLOOK, 'Outlook header');
  const cl = check(src, await save(csvBlob(ol.header, ol.rows), f + '-outlook.csv'), codec, ['--layout', 'outlook']);
  ok(cl.same && cl.phones_0_or_plus[1] + ol.left.tel >= cl.phones_0_or_plus[0], `${f} outlook: ${JSON.stringify(cl)} left ${JSON.stringify(ol.left)}`);
  if (x.formula_cells_csv != null) eq(formulaCells(t.rows), x.formula_cells_csv, f + ': formula-like cells');
  results.push(`${f}: ${t.kept.length} contacts, phones 0/+ ${cx.phones_0_or_plus.join('/')}, CJK names ${cx.cjk_names.join('/')}`);
}
// the judge itself: broken copies must be reported (a missing row, a lost leading zero, the wrong encoding, no BOM)
{
  const src = path.join(TMP, 's03-v21-cp949.vcf');
  const o = await open(blobOf(src)), t = tableFor(readContacts(o.scanned, 'euc-kr'));
  const drop = check(src, await save(await xlsxBlob(t.header, t.rows.slice(1), { fflate, name: 'x' }), 'm1.xlsx'), 'cp949');
  ok(!drop.same, 'judge: a missing row is reported');
  const zero = t.rows.map((r) => r.map((v) => v.replace(/^010-/, '10-')));
  const z = check(src, await save(await xlsxBlob(t.header, zero, { fflate, name: 'x' }), 'm2.xlsx'), 'cp949');
  ok(!z.same && z.phones_0_or_plus[1] < z.phones_0_or_plus[0], 'judge: a lost leading zero is reported');
  const wrong = tableFor(readContacts(o.scanned, 'utf-8'));
  ok(!check(src, await save(await xlsxBlob(wrong.header, wrong.rows, { fflate, name: 'x' }), 'm3.xlsx'), 'cp949').same, 'judge: text read in the wrong encoding is reported');
  const nobom = await save(new Blob([csvText(t.header, t.rows)]), 'm4.csv');
  eq(check(src, nobom, 'cp949').bom, false, 'judge: a CSV without a BOM is reported');
}
// a hand-chosen encoding changes text without CHARSET only
{
  const o = await open(blobOf(path.join(TMP, 's04-v21-shift-jis.vcf')));
  const a = readContacts(o.scanned, 'utf-8'), b = readContacts(o.scanned, 'euc-kr');
  eq(a.contacts.map((c) => c.fn), b.contacts.map((c) => c.fn), 'CHARSET=SHIFT_JIS values do not follow the chosen encoding');
  const o3 = await open(blobOf(path.join(TMP, 's03-v21-cp949.vcf')));
  ok(readContacts(o3.scanned, 'utf-8').notes.unreadable > 0, 'CP949 read as UTF-8: unreadable letters counted');
  eq(readContacts(o3.scanned, 'euc-kr').contacts[0].n[1], '똠방', 'CP949 extension syllable');
}
// cell over Excel's limit: refused by the writer with the sheet row
{
  let code = null; try { await xlsxBlob(['Note'], [['x'.repeat(40000)]], { fflate, name: 'a.vcf' }); } catch (e) { code = e.code + ' ' + e.info.row; }
  eq(code, 'cell 2', 'a cell longer than 32,767 characters stops the .xlsx at sheet row 2');
}
eq(csvText(['a', 'b'], [['1,2', 'say "hi"\nnext']]), 'a,b\r\n"1,2","say ""hi""\nnext"\r\n', 'CSV quoting');

// ---------- the public sample files (in the repository only) ----------
if (fs.existsSync(PUBLIC)) {
  let files = 0, cards = 0, same = 0;
  for (const f of fs.readdirSync(PUBLIC).filter((x) => x.endsWith('.vcf')).sort()) {
    const src = path.join(PUBLIC, f);
    const o = await open(blobOf(src));
    const read = readContacts(o.scanned, o.guess.encoding);
    const t = tableFor(read);
    const py = JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), src, '--dump', '--codec', 'utf-8'], { encoding: 'utf8' }));
    eq(o.scanned.cards.length, py.cards, f + ': cards, as the Python reader counts them');
    const c = check(src, await save(await xlsxBlob(t.header, t.rows, { fflate, name: f }), 'pub-' + f + '.xlsx'), 'utf-8');
    ok(c.same && c.text_style, `${f}: ${JSON.stringify(c)}`);
    files++; cards += o.scanned.cards.length; same += c.same;
  }
  eq(files, 18, 'public samples'); results.push(`public samples: ${files} files, ${cards} cards, ${same} copies the same as the Python reader`);
}
// Western European text without a CHARSET (Windows-1252): read as such, not as UTF-8 or Shift_JIS; Korean and Japanese
// text without a CHARSET keeps the guess it had
{
  const card = (name, codec) => Buffer.concat([Buffer.from('BEGIN:VCARD\r\nVERSION:2.1\r\nN:'), codec === 'latin1' ? Buffer.from(name, 'latin1') : new Uint8Array(name), Buffer.from(';X;;;\r\nTEL;CELL:+82 10-0000-0000\r\nEND:VCARD\r\n')]);
  for (const name of ['M\u00fcller', '\u00dcnal', 'Jos\u00e9', 'Fran\u00e7ois']) {
    const o = await open(new Blob([card(name, 'latin1')]));
    eq(o.guess.encoding, 'windows-1252', `${name}: encoding`); eq(o.guess.how, 'western', `${name}: how`);
    eq(readContacts(o.scanned, o.guess.encoding).contacts[0].n[0], name, `${name}: read back`);
  }
  // 김민수 in CP949 and 田中 in Shift_JIS: runs of high bytes, so not Western
  for (const [bytes, want] of [[[0xb1, 0xe8, 0xb9, 0xce, 0xbc, 0xf6], 'euc-kr'], [[0x93, 0x63, 0x92, 0x86], 'shift_jis']]) {
    const o = await open(new Blob([card(bytes, 'raw')]));
    eq(o.guess.encoding, want, `${want}: still its own guess`);
  }
  ok(!looksWestern([new TextEncoder().encode('M\u00fcller')]), 'valid UTF-8 is not taken for Windows-1252');
}
fs.rmSync(TMP, { recursive: true, force: true });
console.log(results.join('\n'));
console.log(`vcard.mjs: ${n} checks passed`);
