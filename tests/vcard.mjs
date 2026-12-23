// VCF to Excel engine (src/vcard.js) in Node: the generated test files of research/vcf-to-excel/make_samples.py and
// the 18 public sample files (../fixtures/public-samples/vcard next to the site folder, when it is there). Each
// copy is judged by research/vcf-to-excel/check.py, a separate vCard reader in Python, not by the engine's own code.
// The browser's TextDecoder is checked on the same files by tests/vcf-e2e.cjs.
//   node tests/vcard.mjs
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs'; import path from 'path'; import os from 'os'; import assert from 'assert'; import { execFileSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';
import * as fflate from 'fflate';
import { setDecoderFactory as setCsvDecoder } from '../src/text-encoding.js';
import { open, readContacts, tableFor, xlsxBlob, csvBlob, csvText, formulaCells, setDecoderFactory, scan, qpDecode, parseHead, VcfError, OUTLOOK, looksWestern, MAX_FIELDS } from '../src/vcard.js';
import * as NOW from '../src/vcard.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RES = path.join(HERE, '../research/vcf-to-excel');
const PUBLIC = path.join(HERE, '../../fixtures/public-samples/vcard');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vcard-'));
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), TMP, '--big', '2000'], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(TMP, 'expected.json'), 'utf8'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

let decoderFactory = null; // (the same decoders for the reader as it was, below)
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
  setCsvDecoder(f); setDecoderFactory(f); decoderFactory = f;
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
// ---------- the fields a file may hold ----------
{
  const card = (k) => new Blob(['BEGIN:VCARD\r\nVERSION:3.0\r\n' + Array.from({ length: k - 1 }, (_, i) => `TEL:${i}\r\n`).join('') + 'END:VCARD\r\n']);
  eq((await open(card(3), { maxFields: 3 })).scanned.cards[0].props.length, 3, 'fields: as many as the limit are read');
  let e = null; try { await open(card(4), { maxFields: 3 }); } catch (x) { e = x; }
  ok(e instanceof VcfError && e.code === 'many' && e.info.limit === 3, 'fields: one over the limit is refused with the limit: ' + (e && e.message));
  eq(MAX_FIELDS, 2000000, 'fields: the limit the page names (tools.mjs vcMany, content/en/vcf-to-excel.md)');
}

// ---------- the reader as it was before the memory change of 2026-12-09, and now: the same results ----------
// Before, each property kept its head and value in buffers of its own (260 MiB at most for a 3,000,000-byte file of
// short lines, tests/hostile.mjs vcf-to-excel deep); now they share blocks (src/vcard.js store()). The old reader is
// read from the repository's history; every file and choice below must give the same scan counts, encoding guess,
// contacts, notes and tables. A copy broken on purpose (the blocks' place not moved on, so a property overwrites the
// one before) must differ, so the comparison would see such a mistake.
{
  const OLD_COMMIT = 'd3f29a05';
  let oldSrc = null;
  try { oldSrc = execFileSync('git', ['show', `${OLD_COMMIT}:bets/webtools/site/src/vcard.js`], { cwd: path.join(HERE, '../../../..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { oldSrc = null; }
  if (!oldSrc) results.push(`old and new reader: commit ${OLD_COMMIT} not in this checkout, not compared`);
  else {
    const dir = path.join(TMP, 'old', 'src'); fs.mkdirSync(dir, { recursive: true });
    // the old reader with today's CSV parts and encoding guess (one module each, so one decoder factory)
    const today = (f) => JSON.stringify(pathToFileURL(path.join(HERE, '../src', f)).href);
    for (const f of ['csv-read.js', 'text-encoding.js']) fs.writeFileSync(path.join(dir, f), `export * from ${today(f)};\n`);
    fs.writeFileSync(path.join(dir, 'csv-excel.js'), `export { CsvError, formulaLike } from ${today('csv-excel.js')};\nexport { convert } from ${today('csv-read.js')};\nexport { detect } from ${today('text-encoding.js')};\n`);
    const load = async (name, text) => { fs.writeFileSync(path.join(dir, name), text); const m = await import(pathToFileURL(path.join(dir, name)).href); m.setDecoderFactory(decoderFactory); return m; };
    // the guess names another encoding too since December 23, 2026 (src/text-encoding.js other): the old reader is given that one word more, so the whole guess is compared
    const said = 'how: d.how, doubt:'; ok(oldSrc.split(said).length === 2, 'the old reader: its line that hands on the guess');
    const OLD = await load('vcard-old.js', oldSrc.replace(said, 'how: d.how, other: d.other || null, doubt:'));
    const nowSrc = fs.readFileSync(path.join(HERE, '../src/vcard.js'), 'utf8'), wrong = 'to = block; at = used; used += len;';
    ok(nowSrc.includes(wrong), 'the broken copy: its line is in src/vcard.js');
    const BROKEN = await load('vcard-broken.js', nowSrc.replace(wrong, 'to = block; at = used;'));
    const plain = (v) => JSON.stringify(v, (k, x) => (x instanceof Map ? [...x] : x));
    const whole = async (V, bytes) => {
      let o; try { o = await V.open(new Blob([bytes])); } catch (e) { return plain({ error: e instanceof V.VcfError ? e.code : String(e) }); }
      const out = { guess: o.guess, utf16: o.utf16, stats: o.scanned.stats, cards: o.scanned.cards.map((c) => [c.line, c.props.length, c.props.map((p) => [p.line, p.binLen, p.enc, p.binary])]) };
      for (const enc of new Set([o.guess.encoding, 'utf-8', 'euc-kr'])) {
        const read = V.readContacts(o.scanned, enc);
        out[enc] = { notes: read.notes, contacts: read.contacts, t: ['standard', 'other', 'outlook'].map((l) => { const t = V.tableFor(read, { layout: l === 'outlook' ? 'outlook' : 'standard', other: l === 'other' }); return [t.header, t.rows, t.left, t.skipped.map((c) => c.card)]; }) };
      }
      return plain(out);
    };
    // made-up files from pieces that matter to the reader: folds (inside a letter too), quoted-printable soft breaks,
    // base64 lines with and without indent, data: photos, nested cards, CHARSET, groups and labels, CR CR LF, text in
    // CP949 and Windows-1252 without a CHARSET, and values longer than a quarter of a block (16 KiB)
    let seed = 11;
    const rnd = (k) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % k; };
    const B = (s) => Buffer.from(s, 'latin1');
    const PIECES = [
      () => B('VERSION:3.0\r\n'), () => B('VERSION:2.1\r\n'), () => B('FN:Ann Lee\r\n'), () => B('N:Lee;Ann;;;\r\n'),
      () => Buffer.concat([B('FN:'), Buffer.from('김민수', 'utf8'), B('\r\n')]), () => Buffer.concat([B('N:'), Buffer.from([0xb1, 0xe8, 0xb9, 0xce]), B(';X;;;\r\n')]),
      () => B('N:M\xfcller;Jos\xe9;;;\r\n'), () => Buffer.concat([B('NOTE:'), Buffer.from('가나다라', 'utf8').subarray(0, 4), B('\r\n '), Buffer.from('가나다라', 'utf8').subarray(4), B('\r\n')]),
      () => B('TEL;TYPE=cell:010-0000-1234\r\n'), () => B('TEL;HOME;FAX:02-0000-1234\r\n'), () => B('item1.EMAIL;TYPE=INTERNET:a' + String.fromCharCode(64) + 'example.com\r\nitem1.X-ABLabel:_$!<Other>!$_\r\n'),
      () => B('NOTE;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:=EA=B0=80=\r\n=EB=82=98\r\n'), () => B('ADR;WORK:;;1 Main St;Town;;00000;KR\r\n'),
      () => B('PHOTO;ENCODING=BASE64;TYPE=JPEG:\r\n /9j/4AAQSkZJRgABAQ\r\n AAAQABAAD\r\n\r\n'), () => B('LOGO;ENCODING=b:AAAA\r\nAAAA\r\n'), () => B('PHOTO:data:image/png;base64,AAAA\r\n'),
      () => B('AGENT:\r\nBEGIN:VCARD\r\nFN:Inner\r\nEND:VCARD\r\n'), () => B('ORG:Co\;Inc;Dept\r\n'), () => B('X-CUSTOM;CHARSET=SHIFT_JIS:abc\r\n'), () => B('NOCOLON\r\n'),
      () => B('NOTE:' + 'x'.repeat(16000 + rnd(3000)) + '\r\n'), () => B('NOTE:a\\nb\\,c\;d\r\r\n'), () => B('TITLE:' + 'y'.repeat(rnd(200)) + '\n'), () => B('URL:http://example.com/\r'),
      // a value over thousands of lines: folded (escapes cut by a fold), quoted-printable soft breaks (a letter cut by
      // one), a compound value of hundreds of parts with escapes
      () => B('NOTE:a' + Array.from({ length: 2000 + rnd(2000) }, (_, k) => '\r\n ' + ['x', '\\', 'n', ';', '\\,', 'y\\;z'][k % 6]).join('') + '\r\n'),
      () => B('NOTE;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:a=\r\n' + 'x=EA=B0=\r\n=80=\r\n'.repeat(1000 + rnd(1000)) + 'end\r\n'),
      () => B('ORG:' + Array.from({ length: 500 + rnd(500) }, (_, k) => ['a', 'b\\;c', '\\\\', 'd\\x'][k % 4]).join(';') + '\r\n'),
    ];
    const madeFile = () => { const parts = []; if (rnd(5) === 0) parts.push(B('text before\r\n')); for (let c = rnd(4) + 1; c > 0; c--) { parts.push(B('BEGIN:VCARD\r\n')); for (let k = rnd(12); k >= 0; k--) parts.push(PIECES[rnd(PIECES.length)]()); if (rnd(8)) parts.push(B('END:VCARD\r\n')); } return Buffer.concat(parts); };
    const inputs = [...Object.keys(EXP).map((f) => [f, fs.readFileSync(path.join(TMP, f))]), ...(fs.existsSync(PUBLIC) ? fs.readdirSync(PUBLIC).filter((x) => x.endsWith('.vcf')).sort().map((f) => ['public ' + f, fs.readFileSync(path.join(PUBLIC, f))]) : [])];
    for (let i = 0; i < 400; i++) inputs.push([`made ${i}`, madeFile()]);
    // many short fields: the shape of the hostile input, across several blocks
    inputs.push(['short fields', B('BEGIN:VCARD\r\n' + 'AGENT:BEGIN:VCARD\r\nTEL:1\r\n'.repeat(20000) + 'END:VCARD\r\n')]);
    // one value over 50,000 lines, folded and quoted-printable (the shapes of tests/hostile-seeds/vcf-to-excel.mjs)
    inputs.push(['folded note', B('BEGIN:VCARD\r\nVERSION:3.0\r\nNOTE:a' + '\r\n x'.repeat(50000) + '\r\nEND:VCARD\r\n')]);
    inputs.push(['quoted-printable note', B('BEGIN:VCARD\r\nVERSION:2.1\r\nNOTE;ENCODING=QUOTED-PRINTABLE:a=' + '\r\nx='.repeat(50000) + '\r\nEND:VCARD\r\n')]);
    let same = 0, caught = 0;
    for (const [name, bytes] of inputs) {
      const a = await whole(OLD, bytes), b = await whole(NOW, bytes);
      if (a === b) same++; else ok(false, `old and new reader differ on ${name}`);
      if ((await whole(BROKEN, bytes)) !== a) caught++;
    }
    eq(same, inputs.length, 'old and new reader: the same on every input');
    ok(caught > 0, `the broken copy differs from the old reader on ${caught} of ${inputs.length} inputs`);
    results.push(`old (${OLD_COMMIT}) and new reader: the same on ${same} of ${inputs.length} inputs (${Object.keys(EXP).length} made-up files, public samples, 400 made of pieces, one of short fields, two of one value over 50,000 lines); the broken copy differs on ${caught}`);
  }
}
fs.rmSync(TMP, { recursive: true, force: true });
console.log(results.join('\n'));
console.log(`vcard.mjs: ${n} checks passed`);
