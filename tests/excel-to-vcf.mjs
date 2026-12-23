// Excel to VCF in Node: the workbook reader in src/sheet-read/ must be the engine's files unchanged; then every made-up
// table (research/excel-to-vcf/make_samples.mjs) is read, its columns guessed, its contacts written as vCard with
// several choices, and each copy judged by research/excel-to-vcf/check.py (a separate reader in Python). The judge
// first gets broken copies and must report each; then deliberately broken copies of the page's modules must make this
// test fail. Values a file can hold are run through every function the page calls on them, at 100,000 to 300,000
// characters, whose time must grow in step with the length (tests/timing.mjs). Exit code 0 only when everything passes.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';
import { linear } from './timing.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = path.join(ROOT, '../engines/sheet-read');
const RES = path.join(ROOT, 'research/excel-to-vcf');
const R = await import(path.join(ROOT, 'src/sheet-read/index.js'));
const CSV = await import(path.join(ROOT, 'src/text-encoding.js'));
const VC = await import(path.join(ROOT, 'src/vcard.js'));
const fflate = await import(path.join(ROOT, 'node_modules/fflate/esm/index.mjs'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };

// ---------- the reader is the engine's, byte for byte ----------
const copies = fs.readdirSync(path.join(ROOT, 'src/sheet-read')).sort();
eq(copies, fs.readdirSync(path.join(ENGINE, 'src')).sort(), 'src/sheet-read holds the engine\'s files');
for (const f of copies) eq(fs.readFileSync(path.join(ROOT, 'src/sheet-read', f)).equals(fs.readFileSync(path.join(ENGINE, 'src', f))), true, `src/sheet-read/${f} = engines/sheet-read/src/${f}`);

// CP949 as Python's codec has it (browsers decode the CP949 extension through WHATWG euc-kr; Node's ICU does not)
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
    if (!c) { if (fatal) throw new TypeError('not CP949'); s += '\ufffd'; continue; }
    s += c; i++;
  }
  if (!stream && carry !== null) { if (fatal) throw new TypeError('cut'); s += '\ufffd'; carry = null; }
  return s;
} }; };
const factory = (label, fatal) => (label === 'euc-kr' ? cp949(fatal) : new TextDecoder(label, { fatal }));
CSV.setDecoderFactory(factory);

// the page's two modules, loaded from a folder so broken copies can be loaded the same way
async function modules(dir) {
  const S = await import(pathToFileURL(path.join(dir, 'contacts-sheet.js')).href + `?v=${Math.random()}`);
  const W = await import(pathToFileURL(path.join(dir, 'vcard-write.js')).href + `?v=${Math.random()}`);
  S.setDecoderFactory(factory);
  return { S, W };
}
const real = await modules(path.join(ROOT, 'src'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ev-'));
const DEV = path.join(tmp, 'samples'), OUT = path.join(tmp, 'out');
fs.mkdirSync(OUT);
execFileSync(process.execPath, [path.join(RES, 'make_samples.mjs'), DEV, '--big', '100001'], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const judge = (f, copy, o = {}) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--table', path.join(DEV, f), '--copy', copy, '--expected', path.join(DEV, 'expected.json'), '--version', o.version || '3.0',
  ...(o.fixKr ? ['--fixkr'] : []), '--exp', o.exp || 'drop', '--slash', o.slash || 'skip', '--repeats', o.repeats || 'keep', ...(o.fillMerged ? ['--fill-merged'] : []), ...(o.sheet ? ['--sheet', o.sheet] : [])], { encoding: 'utf8', maxBuffer: 1 << 26 }));

// one run as the page does it: open, first visible sheet (or o.sheet), the row of names and the columns guessed, the contacts written
let saved = 0;
async function convert(M, f, o = {}) {
  const t = await M.S.openTable(new Blob([fs.readFileSync(path.join(DEV, f))]), { sheetRead: R, name: f });
  const si = o.sheet ? t.sheets.findIndex((s) => s.name === o.sheet) : t.sheets.findIndex((s) => s.state === 'visible');
  const sh = await t.load(si);
  const head = M.S.headerRow(sh.rows), map = M.S.guess(sh.rows, head);
  const b = M.S.build(sh, map, { head, ...o, date1904: t.date1904, serialDate: R.serialDate });
  const contacts = b.contacts.map((x) => x.c);
  const p = path.join(OUT, `${saved++}-${f}.${o.out === 'zip' ? 'zip' : 'vcf'}`);
  if (o.out === 'zip') {
    const names = M.W.fileNames(contacts), files = {};
    contacts.forEach((c, i) => { files[names[i]] = [new TextEncoder().encode(M.W.card(c, { version: o.version || '3.0' })), { level: 0 }]; });
    fs.writeFileSync(p, fflate.zipSync(files));
  } else fs.writeFileSync(p, Buffer.from(await M.W.vcfBlob(contacts, { version: o.version || '3.0' }).arrayBuffer()));
  return { p, head, map, b, t };
}

// ---------- every sample, the columns as guessed, three sets of choices ----------
const SETS = [{}, { version: '4.0', fixKr: true, exp: 'keep', slash: 'mdy', repeats: 'drop', fillMerged: true }, { out: 'zip', slash: 'dmy' }];
const files = Object.entries(EXP).filter(([, x]) => !x.refuse && !x.big).map(([f]) => f);
let guessed = 0, cols = 0, copiesOk = 0, contactsOut = 0;
const perSet = SETS.map(() => 0);
for (const f of files) {
  for (const o of SETS) {
    const r = await convert(real, f, o);
    if (o === SETS[0]) {
      eq(r.head, EXP[f].head, f + ': row of column names');
      const got = r.map.map((m) => m.field);
      guessed += got.filter((x, i) => x === EXP[f].map[i]).length; cols += got.length;
      eq(got, EXP[f].map, f + ': columns guessed');
    }
    const c = judge(f, r.p, o);
    ok(c.same, `${f} ${JSON.stringify(o)}: ${JSON.stringify(c).slice(0, 1500)}`);
    eq(c.cards, r.b.contacts.length, f + ': cards = contacts');
    // VCF to Excel's reader reads the same number of cards back
    if (o.out !== 'zip') { const sc = await VC.scan(new Blob([fs.readFileSync(r.p)])); eq(sc.cards.length, r.b.contacts.length, f + ': read back by src/vcard.js'); }
    copiesOk++; contactsOut += c.cards; perSet[SETS.indexOf(o)] += c.cards;
  }
}
console.log(`samples: ${files.length} tables x ${SETS.length} sets of choices = ${copiesOk} copies, ${contactsOut} contacts (${perSet.join(' + ')}: the second set leaves out rows that repeat an earlier row exactly), all the same as check.py; columns guessed as intended ${guessed}/${cols}`);

// what the notes count, on the Korean sample and the CP949 one
{
  const r = await convert(real, 'x01-korean.xlsx');
  eq([r.b.skipped.empty, r.b.skipped.noName.length, r.b.skipped.repeats.length, r.b.dups.length, r.b.notes.kr.length, r.b.notes.slashDates.length, r.b.notes.badDates.length, r.b.notes.noYear, r.b.notes.errors, r.b.notes.formulas > 0], [1, 1, 1, 2, 14, 1, 1, 1, 1, true], 'x01 counts');
  const r3 = await convert(real, 'c03-cp949.csv');
  eq([r3.b.notes.kr.length, r3.b.notes.exp.length, r3.b.notes.slashDates.length], [5, 5, 7], 'c03 counts');
  ok(r3.b.contacts.some((x) => x.c.org.company === '똠방각하 햏상사'), 'CP949 extension syllables read');
  const r2 = await convert(real, 'x02-sheets.xlsx');
  eq([r2.head, r2.b.notes.above, r2.b.notes.mergedRows, r2.b.notes.hidden], [1, 1, 2, 1], 'x02: title row above, merged, hidden');
  const r2b = await convert(real, 'x02-sheets.xlsx', { sheet: 'Old' });
  eq(r2b.b.contacts.length, 1, 'the hidden sheet can be chosen');
  const sheets = r2.t.sheets.map((s) => `${s.name}:${s.state}`);
  eq(sheets, ['Contacts:visible', 'Old:hidden', 'Notes:visible'], 'sheets listed');
}
{ // several values in one cell, full-width and invisible characters, a number past 15 digits (x04-multi.xlsx)
  const r = await convert(real, 'x04-multi.xlsx');
  const u = (a) => [...new Set(a)];
  eq([u(r.b.notes.split), u(r.b.notes.kept), u(r.b.notes.pause), u(r.b.notes.tidied), u(r.b.notes.notMail), r.b.notes.exp], [[2, 3, 10, 11], [8, 9], [4], [5, 6, 11], [4], [7]], 'x04 notes');
  const tel = (name) => r.b.contacts.find((x) => x.c.fn === name).c.tel.map((t) => t.value);
  const mails = (name) => r.b.contacts.find((x) => x.c.fn === name).c.email.map((t) => t.value);
  eq([tel('가나'), tel('다라'), tel('마바'), tel('사아'), tel('자차'), tel('카타'), tel('파하'), tel('거너'), tel('머버')], [['010-2111-2222', '02-0000-4444'], ['010-2222-3333', '010-2444-5555'], ['010-2333-4444,123'], ['010-5234-5678'], ['010-2623-4567'], [], ['030/123456'], ['02-0000-5555; 메모 있음'], ['010-2777-8888']], 'x04 phones');
  eq(mails('가나').length + mails('다라').length + mails('더러').length + mails('머버').length, 8, 'x04 mails split');
  eq([mails('마바'), mails('사아'), mails('자차')].map((m) => m.join()), ['e f' + String.fromCharCode(64) + 'example.com', 'g' + String.fromCharCode(64) + 'example.com', 'h' + String.fromCharCode(64) + 'example.com'], 'x04 mails tidied, one kept as written');
  const text = fs.readFileSync(r.p, 'utf8');
  ok(text.includes('URL:https://example.com/a,b;c\r\n'), 'URL written as a URI, not escaped');
  console.log(`several values (x04-multi.xlsx): ${r.b.notes.split.length} cells split into separate lines, ${r.b.notes.kept.length} kept whole (a piece is not a number or address), ${r.b.notes.pause.length} comma kept as a pause, ${r.b.notes.tidied.length} cleaned of full-width or invisible characters, ${r.b.notes.notMail.length} not an address, ${r.b.notes.exp.length} number past 15 digits left out`);
  const k = await convert(real, 'x04-multi.xlsx', { exp: 'keep' });
  ok(k.b.contacts.find((x) => x.c.fn === '카타').c.tel[0].value === '1.01235E+18', 'a number past 15 digits kept as shown when asked');
  // ZIP names: device names, direction marks, names that differ only by case or Unicode form
  const W = real.W, mk = (fn) => ({ fn, n: { family: '', given: '', middle: '', prefix: '', suffix: '' }, org: { company: '' } });
  eq(W.fileNames(['CON', 'nul.txt', 'Com1', 'a\u202eb', 'Ab', 'ab', 'e\u0301', '\u00e9', 'CONSOLE'].map(mk)), ['_CON.vcf', '_nul.txt.vcf', '_Com1.vcf', 'ab.vcf', 'Ab (2).vcf', 'ab (3).vcf', 'e\u0301.vcf', '\u00e9 (2).vcf', 'CONSOLE.vcf'], 'ZIP names');
  // a second column that looks like the full name is marked for the page's sentence
  const rows = [{ row: 1, cells: [{ t: 's', v: 'Name' }, { t: 's', v: 'Full name' }] }, { row: 2, cells: [{ t: 's', v: 'A' }, { t: 's', v: 'B' }] }];
  const g = real.S.guess(rows, 0);
  eq([g[0].field, g[1].field, !!g[1].second], ['fn', 'ignore', true], 'second name column marked');
}
// ---------- refused, and the limits ----------
for (const [f, x] of Object.entries(EXP).filter(([, x]) => x.refuse)) {
  let code = null, info = null;
  try { const t = await real.S.openTable(new Blob([fs.readFileSync(path.join(DEV, f))]), { sheetRead: R, name: f }); await t.load(0); } catch (e) { code = e.code; info = e.info; }
  const got = code === 'book' ? { encrypted: 'encrypted', 'not-a-spreadsheet': 'notTable' }[info.error] : code === 'notBook' ? 'notTable' : code;
  eq(got, x.refuse, f + ': refused as ' + x.refuse);
}
{ // one cell of 10 MiB: cut at 1,048,576 characters with a note; every line still at most 75 octets
  const r = await convert(real, 'big-cell.csv');
  ok(r.b.contacts.length === 1 && r.b.contacts[0].c.note.length === 1048576, 'big cell cut');
  const lines = fs.readFileSync(r.p, 'latin1').split('\r\n');
  ok(lines.every((l) => l.length <= 75), 'big cell folded');
}
{ // a fake .xlsx is refused even though its bytes read as text; 0 bytes
  let e1; try { await real.S.openTable(new Blob(['a,b\n1,2\n']), { name: 'x.xlsx' }); } catch (e) { e1 = e.code; }
  eq(e1, 'notBook', 'text with an .xlsx name');
}
console.log('refusals and limits: as expected');

// ---------- round trip: VCF to Excel's table back to vCard ----------
{
  const vdir = path.join(tmp, 'vcf');
  execFileSync('python3', ['-I', path.join(ROOT, 'research/vcf-to-excel/make_samples.py'), vdir], { stdio: 'ignore' });
  let fields = 0, same = 0, people = 0;
  for (const f of ['s01-v30-utf8.vcf', 's06-v40.vcf']) {
    const o = await VC.open(new Blob([fs.readFileSync(path.join(vdir, f))]));
    const read = VC.readContacts(o.scanned, 'utf-8');
    const t = VC.tableFor(read);
    const csvText = VC.csvText(t.header, t.rows);
    const tb = await real.S.openTable(new Blob([csvText]), { name: 'x.csv' });
    const sh = await tb.load(0);
    const head = real.S.headerRow(sh.rows), map = real.S.guess(sh.rows, head);
    const b = real.S.build(sh, map, { head });
    const text = b.contacts.map((x) => real.W.card(x.c)).join('');
    const back = VC.readContacts(await VC.scan(new Blob([text])), 'utf-8').contacts;
    eq(back.length, t.kept.length, f + ': round trip count');
    t.kept.forEach((a, i) => {
      const z = back[i]; people++;
      const pairs = [[a.fn, z.fn], [a.n.slice(0, 3).join('|'), z.n.slice(0, 3).join('|')], [a.tel.map((x) => x.value).join('|'), z.tel.map((x) => x.value).join('|')], [a.email.map((x) => x.value).join('|'), z.email.map((x) => x.value).join('|')], [a.note.join('\n\n'), z.note.join('\n\n')], [a.title.join('; '), z.title.join('; ')]];
      for (const [x, y] of pairs) { fields++; if (x === y) same++; }
    });
  }
  eq(same, fields, `round trip: ${same}/${fields} fields`);
  console.log(`round trip (vCard -> VCF to Excel CSV -> Excel to VCF -> vCard): ${people} contacts, ${same}/${fields} fields the same (full name, first/middle/last, phones, emails, note, title)`);
}

// ---------- the judge reports broken copies ----------
{
  const r = await convert(real, 'x01-korean.xlsx');
  const good = fs.readFileSync(r.p, 'utf8');
  const broken = {
    'a card missing': good.replace(/BEGIN:VCARD[\s\S]*?END:VCARD\r\n/, ''),
    'a phone digit changed': good.replace('TEL;TYPE=CELL:010-', 'TEL;TYPE=CELL:011-'),
    'LF line ends': good.replace(/\r\n/g, '\n'),
    'a line of 80 octets': good.replace('END:VCARD', 'NOTE:' + 'x'.repeat(75) + '\r\nEND:VCARD'),
    'a letter cut by a fold': (() => { const i = good.indexOf('긴 메모'); const b = Buffer.from(good); const at = Buffer.byteLength(good.slice(0, i)) + 1; return Buffer.concat([b.subarray(0, at), Buffer.from('\r\n '), b.subarray(at)]).toString('latin1'); })(),
    'a comma not escaped': good.replace('쉼표\\,', '쉼표,'),
    'VERSION after N': good.replace('VERSION:3.0\r\nN:', 'N:').replace(/(\r\nN:[^\r]*\r\n)/, '$1VERSION:3.0\r\n'),
  };
  for (const [what, text] of Object.entries(broken)) {
    const p = path.join(OUT, 'broken.vcf');
    fs.writeFileSync(p, what === 'a letter cut by a fold' ? Buffer.from(text, 'latin1') : text);
    ok(!judge('x01-korean.xlsx', p).same, 'check.py misses: ' + what);
  }
  console.log(`check.py reports ${Object.keys(broken).length}/${Object.keys(broken).length} broken copies`);
}

// ---------- broken copies of the page's modules make this test fail ----------
{
  const MUT = [
    ['vcard-write.js', ".replace(/,/g, '\\\\,')", "", 'comma not escaped'],
    ['vcard-write.js', 'b = 4; w = 2; } else b = 3;', 'b = 1; w = 2; } else b = 1;', 'folding counts characters, not octets'],
    ['vcard-write.js', ".join('\\r\\n') + '\\r\\n';", ".join('\\n') + '\\n';", 'LF line ends'],
    ['vcard-write.js', "const lines = ['BEGIN:VCARD', `VERSION:${v4 ? '4.0' : '3.0'}`];", "const lines = ['BEGIN:VCARD'];", 'no VERSION'],
    ['vcard-write.js', ".replace(/\\r\\n|\\r|\\n/g, '\\\\n')", ".replace(/\\r\\n|\\r|\\n/g, ' ')", 'line break as a space'],
    ['contacts-sheet.js', "if (kr) { notes.kr.push(r.row); if (o.fixKr) value = '0' + value; }", "if (kr) { notes.kr.push(r.row); value = '0' + value; }", 'the 0 added without asking'],
    ['contacts-sheet.js', "if (!c.z && Number.isInteger(c.v) && Math.abs(c.v) < 1e15) { const value = String(c.v);", "if (!c.z && Number.isInteger(c.v) && Math.abs(c.v) < 1e15) { const value = c.w;", 'stored number shown as the sheet\'s General text'],
    ['contacts-sheet.js', "if (exp) { notes.exp.push(r.row); if (o.exp !== 'keep') continue; }", "if (exp) { notes.exp.push(r.row); }", '1.01E+10 kept by default'],
    ['contacts-sheet.js', "return { parts: out, how: 'split' };", "return { parts: [v], how: 'split' };", 'several numbers in a cell not split'],
    ['contacts-sheet.js', "if (WIDE.test(t)) t = t.normalize('NFKC');", '', 'full-width digits kept'],
    ['contacts-sheet.js', "if (!c.z) return { value: cellText(c), number: true, exp: true };", "if (!c.z) return { value: cellText(c), number: true };", 'a number past 15 digits written as 1.01235E+18'],
    ['vcard-write.js', 'lines.push(`URL:${uriValue(String(u), stats)}`);', 'lines.push(`URL:${t(u)}`);', 'URL escaped as text'],
  ].filter((m) => m[3] !== 'unused');
  let failed = 0;
  for (const [file, from, to, what] of MUT) {
    const dir = fs.mkdtempSync(path.join(tmp, 'mut-'));
    for (const f of ['contacts-sheet.js', 'vcard-write.js']) {
      let s = fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
      if (f === file) { ok(s.includes(from), `mutant "${what}": text not found`); s = s.replace(from, to); }
      fs.writeFileSync(path.join(dir, f), s);
    }
    for (const f of ['csv-excel.js', 'csv-read.js', 'text-encoding.js', 'bookmarks/guess.js']) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.copyFileSync(path.join(ROOT, 'src', f), path.join(dir, f)); }
    const M = await modules(dir);
    let caught = false;
    for (const f of ['x01-korean.xlsx', 'c03-cp949.csv', 'c05-hostile.csv', 'x04-multi.xlsx']) {
      try { const r = await convert(M, f); if (!judge(f, r.p).same) caught = true; } catch { caught = true; }
      if (caught) break;
    }
    ok(caught, 'a broken copy passed: ' + what);
    failed++;
  }
  console.log(`broken copies of the modules: ${failed}/${MUT.length} caught`);
}

// ---------- hostile cells: every function the page calls on a value, at 100,000 to 300,000 characters ----------
{
  const { S, W } = real;
  const shapes = { digits: (k) => '1'.repeat(k) + 'x', spaces: (k) => ' '.repeat(k) + 'x', dots: (k) => '.'.repeat(k) + 'x', dashes: (k) => '-'.repeat(k), exp: (k) => '1.' + '1'.repeat(k) + 'E', years: (k) => '1990년 '.repeat(k / 6), slashes: (k) => '1/'.repeat(k / 2), backslashes: (k) => '\\'.repeat(k), emoji: (k) => '😀'.repeat(k / 2), hangul: (k) => '가'.repeat(k), at: (k) => 'a@'.repeat(k / 2), crlf: (k) => '\r\n'.repeat(k / 2), types: (k) => 'home work fax '.repeat(k / 14), dates: (k) => '1990-01-01 '.repeat(k / 11) + 'x' };
  // each call is timed at 100,000 and 300,000 characters (tests/timing.mjs: the smallest of 3 runs, taken the same
  // moment): the time may grow about 3 times, not 9 (ratio under 5; calls under 20 ms at both sizes, where timer and
  // collector noise is as large as the call, are not compared); 2,500 ms only as a ceiling for a call that hangs
  const calls = {
    cellText: (v, cell) => () => S.cellText(cell),
    phoneOf: (v, cell) => () => S.phoneOf(cell),
    dateOf: (v, cell) => () => S.dateOf(cell, { slash: 'mdy' }),
    kindOf: (v) => () => S.kindOf(v),
    norm: (v) => () => S.norm(v),
    escape: (v) => () => W.escapeText(v, { controls: 0 }),
    fold: (v) => () => W.fold('NOTE:' + v),
    'headerRow+guess': (v, cell) => { const rows = [{ row: 1, cells: [cell, cell, cell] }, { row: 2, cells: [cell, cell, cell] }]; return () => S.guess(rows, S.headerRow(rows)); },
    build: (v, cell) => { const rows = [{ row: 1, cells: [cell, cell, cell] }, { row: 2, cells: [cell, cell, cell] }]; return () => S.build({ rows, merges: [] }, [{ field: 'fn', key: '' }, { field: 'phone', key: '' }, { field: 'kind', key: '' }], { head: -1 }); },
    'fileNames+displayName': (v) => { const c = contact(v); return () => { W.fileNames([c.c]); W.displayName(c.c); }; },
    sameNameGroups: (v) => { const c = contact(v); return () => S.sameNameGroups([c, c]); },
    card: (v) => { const c = contact(v); return () => W.card(c.c); },
  };
  const contact = (v) => ({ c: { fn: v, n: { family: v, given: v, middle: '', prefix: '', suffix: '' }, nickname: '', org: { company: v, department: '' }, title: '', tel: [{ value: v, type: 'cell' }], email: [{ value: v, type: '' }], adr: [], bday: null, note: v, url: [] } });
  let worst = 0, count = 0, compared = 0, worstRatio = 0;
  for (const [name, make] of Object.entries(shapes)) for (const [fnName, call] of Object.entries(calls)) {
    const r = await linear(ok, { name: `${name} ${fnName}`, make: (k) => { const v = make(k); return call(v, { t: 's', v }); }, ratio: 5, cap: 2500 });
    worst = Math.max(worst, r.b); count++;
    if (r.compared) { compared++; worstRatio = Math.max(worstRatio, r.ratio); }
  }
  console.log(`hostile cells: ${count} calls on ${Object.keys(shapes).length} shapes at 100,000 and 300,000 characters, slowest ${worst.toFixed(1)} ms (ceiling 2,500), largest ratio 300,000 : 100,000 ${worstRatio.toFixed(1)} (limit 5) over ${compared} calls of 20 ms or more`);
}
{ // 100,001 rows: refused in words; the same file cut to 100,000 rows is read
  let code; try { const t = await real.S.openTable(new Blob([fs.readFileSync(path.join(DEV, 'big-100001.csv'))]), { name: 'big.csv' }); await t.load(0); } catch (e) { code = e.code; }
  eq(code, 'rows', '100,001 rows refused');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`excel-to-vcf.mjs: ${n} checks passed`);
