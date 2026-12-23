// The guess of src/text-encoding.js against the answers of the two versions before it, on 15,411 made-up tables, as a CSV
// (Fix CSV for Excel and the tools that read through it) and as a web page saved under an .xls name (XLS to XLSX):
//   1. what an earlier version read right is read right: no table is lost but those in KNOWN, each with its text
//   2. a table that is read wrong is never read wrong without a word: another encoding is named
// Why both forms and both versions: three rules for this guess were written on December 23, 2026, and the first two each read
// right all the tables of the person who wrote them. One lost Korean tables with a broken byte, the other Chinese columns of
// numbers with a counter, which the page people were using read right. So whoever changes the guess runs this before anything
// else, and adds the shape of table a mistake was found in to a make_*.py, not only the one file.
//   node tests/encoding-answers.test.mjs
//   node tests/encoding-answers.test.mjs --lost           prints the tables lost, with their text
//   node tests/encoding-answers.test.mjs --write <site>   keeps the answers of another version (below) in encoding-answers.json
// encoding-answers.json: for each set the number of its tables, a hash of them, and one bit for each table: did the
// version of commit 6ad83df8 (src/csv-excel.js detect for a CSV, src/fake-xls-read.js for a page) read it right? The old code
// is not needed to run this; <site> is that commit's bets/webtools/site, from git archive.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createHash } from 'node:crypto'; import { execFileSync } from 'node:child_process'; import { fileURLToPath, pathToFileURL } from 'node:url';
import { cp949Factory } from '../research/fix-csv-for-excel/cp949.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), SITE = path.join(HERE, '..'), KEPT = path.join(HERE, 'encoding-answers.json');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'encoding-answers-')); process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
const args = process.argv.slice(2), WRITE = args[0] === '--write' ? path.resolve(args[1]) : null;
const LABEL = { cp949: 'euc-kr', cp932: 'shift_jis', cp1252: 'windows-1252', cp1250: 'windows-1250', cp1251: 'windows-1251', gbk: 'gb18030', big5: 'big5', 'utf-8': 'utf-8' };
const gb = (e) => (e === 'gbk' ? 'gb18030' : e); // (the page's name for it)
const load = async (site) => {
  const get = (f) => import(pathToFileURL(path.join(site, 'src', f)).href), T = WRITE ? await get('csv-excel.js') : await get('text-encoding.js'), page = await get('fake-xls-read.js');
  T.setDecoderFactory(cp949Factory);
  if (WRITE) (await get('bookmarks/guess.js')).setDecoder('euc-kr', { decode: (b) => cp949Factory('euc-kr', true).decode(b) });
  return { csv: (b) => T.detect(new Blob([b])), page: async (b) => { const r = await page.readFake(new Blob([b]), page.sniff(b.subarray(0, 8192))); return { encoding: gb(r.encoding.enc), other: gb(r.encoding.other) }; } };
};
const { decoderFor, setDecoderFactory } = await import('../src/text-encoding.js'); setDecoderFactory(cp949Factory);
const guess = await load(WRITE || SITE);

// ---------- the tables ----------
const bytes = (s) => new Uint8Array(Buffer.from(s, 'latin1')), quoted = (c) => (/[",\n]/.test(c) ? `"${c}"` : c);
const csvOf = (rows) => bytes(rows.map((r) => r.map(quoted).join(',') + '\r\n').join(''));
const pageOf = (rows) => bytes('<html><body><table>\r\n' + rows.map((r) => '<tr>' + r.map((c) => `<td>${c}</td>`).join('') + '</tr>').join('\r\n') + '\r\n</table></body></html>');
const SETS = {
  words: path.join(HERE, '../research/xls-to-xlsx/make_encodings.py'),     // words of 24 kinds in 8 encodings, cells of numbers among them
  shapes: path.join(HERE, '../research/fix-csv-for-excel/make_shapes.py'), // broken bytes, signs or Han characters only, one language in the header only
  units: path.join(HERE, '../research/fix-csv-for-excel/make_units.py'),   // a unit after each number, the same few values in every row
};
const tablesOf = (name) => {
  execFileSync('python3', ['-I', SETS[name], path.join(TMP, 'tables.json')], { stdio: 'ignore' });
  const list = JSON.parse(fs.readFileSync(path.join(TMP, 'tables.json'), 'utf8'));
  if (name !== 'words') return list;
  return list.map((p) => { // (its pages, three cells to a row)
    const cells = [...Buffer.from(p.html, 'base64').toString('latin1').matchAll(/<td>(.*?)<\/td>/gs)].map((m) => m[1]), rows = [];
    for (let i = 0; i < cells.length; i += 3) rows.push(cells.slice(i, i + 3));
    return { kind: p.kind, shape: 'words', size: p.size, encoding: p.encoding, rows };
  });
};
const textOf = (b, e) => { try { return decoderFor(e).decode(b); } catch { return null; } };
const short = (t) => textOf(csvOf(t.rows), LABEL[t.encoding]).trim().replace(/\r\n/g, ' / ').slice(0, 70);

// ---------- tables an earlier version read right and this one does not ----------
// A page of two Chinese characters, each in a column of its own, whose bytes are Han characters of Korean too (套 = 敬), which
// nothing in the file tells apart: the page names the other encoding (below, 'the same bytes').
const KNOWN = [
  'page | Chinese (simplified) | unit apart, header in English | euc-kr | type,v,qty / 1,3197,套 / 2,91,辆 / 3,8571,辆 / 4,1290,套 / 5,6989,套 / 6,84',
];

const FORMS = { csv: csvOf, page: pageOf }, kept = WRITE ? {} : JSON.parse(fs.readFileSync(KEPT, 'utf8')), lost = [], silent = [], said = [];
for (const name of Object.keys(SETS)) {
  const list = tablesOf(name), hash = createHash('sha256').update(JSON.stringify(list.map((t) => [t.encoding, t.rows]))).digest('hex').slice(0, 16), bits = {};
  if (!WRITE) assert.deepEqual([kept[name].tables, kept[name].sha256], [list.length, hash], `${SETS[name]} writes other tables than the answers were kept for: keep them again (--write)`);
  for (const [form, make] of Object.entries(FORMS)) {
    const was = WRITE ? null : Buffer.from(kept[name][form], 'base64'), now = Buffer.alloc(Math.ceil(list.length / 8));
    let before = 0, right = 0;
    for (const [i, t] of list.entries()) {
      const b = make(t.rows), own = LABEL[t.encoding]; let g;
      try { g = await guess[form](b); } catch (e) { g = { encoding: null, error: e }; }
      const ok = g.encoding === own || (g.encoding !== null && textOf(b, g.encoding) === textOf(b, own));
      if (ok) { right++; now[i >> 3] |= 1 << (i & 7); }
      if (WRITE) continue;
      const had = was[i >> 3] >> (i & 7) & 1; before += had;
      if (had && !ok) lost.push(`${form} | ${t.kind} | ${t.shape} | ${g.encoding} | ${short(t)}`);
      if (!ok && !g.other && !g.doubt) silent.push(`${form} | ${t.kind} | ${t.shape} | ${g.encoding} | ${short(t)}`);
    }
    bits[form] = now.toString('base64');
    said.push(`${name} as ${form === 'csv' ? 'CSV' : 'page'} ${right} of ${list.length}${WRITE ? '' : ` (${before} before)`}`);
  }
  if (WRITE) kept[name] = { tables: list.length, sha256: hash, ...bits };
}
if (WRITE) { fs.writeFileSync(KEPT, JSON.stringify(kept, null, 1) + '\n'); console.log('kept: ' + said.join('; ')); process.exit(0); }
if (args[0] === '--lost') { for (const x of lost) console.log(x); for (const x of silent) console.log('without a word: ' + x); }
assert.deepEqual(lost, KNOWN, 'a table that an earlier version read right is read wrong (or one of KNOWN is read right again: take it out)');
assert.deepEqual(silent, [], 'a table is read wrong and no other encoding is named');

// ---------- the mistakes that were found, as small tables of our own ----------
const py = (list) => JSON.parse(execFileSync('python3', ['-I', '-c', "import json,sys\nprint(json.dumps([t.encode(e).decode('latin-1') for e,t in json.loads(sys.argv[1])]))", JSON.stringify(list)], { encoding: 'utf8' }));
const rowsOf = (head, cells) => [head, ...cells].map((c) => [c]), many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const PAGES = [ // [encoding, column]: a web page of a unit alone, or of one value again and again
  ['gbk', rowsOf('qty', ['28台', '350件', '4个', '96元'])], ['gbk', rowsOf('qty', many(400, (i) => i * 7 % 500 + '台件个'[i % 3]))],
  ['gbk', rowsOf('name', ['张丽', '王涛', '李强'])], ['gbk', rowsOf('item', ['桌子', '椅子', '台灯'])],
  ['big5', rowsOf('status', many(60, (i) => ['完成', '等待'][i % 2]))], ['big5', rowsOf('qty', ['12個', '3台', '40件'])],
  ['cp1251', rowsOf('city', many(3, () => 'Тверь'))], ['cp1251', rowsOf('Кол-во', many(500, (i) => i + ' шт'))], ['cp1251', rowsOf('qty', ['5 шт', '12 кг', '3 руб.'])],
];
const KOREAN = [ // both forms (~80, ~bc: that one byte)
  rowsOf('v', ['이름', 'x~80', '홍길동']), rowsOf('v', ['부산광역시', '~bc_1', '김영희']), rowsOf('v', many(10, () => '①②③④⑤')), rowsOf('v', many(10, (i) => '男女'[i % 2])),
  rowsOf('qty', many(300, (i) => i + '개')), rowsOf('status', many(300, () => '완료')),
];
const unescape = (s) => s.replace(/~(..)/g, (_, x) => String.fromCharCode(parseInt(x, 16)));
let small = 0;
const reads = async (form, enc, rows, what) => { const g = await guess[form](FORMS[form](rows)); assert.equal(g.encoding, LABEL[enc], `${form}: ${what} (${JSON.stringify(g)})`); small++; };
const encode = (enc, rows) => { const flat = py(rows.map((r) => [enc, r[0]])); return flat.map((c) => [unescape(c)]); };
for (const [enc, rows] of PAGES) await reads('page', enc, encode(enc, rows), `${enc} ${rows[1][0]}`);
for (const rows of KOREAN) for (const form of ['csv', 'page']) await reads(form, 'cp949', encode('cp949', rows), `Korean ${rows[1][0]}`);

// ---------- the same bytes ----------
// A column of numbers with one Chinese unit is, byte for byte, the same column with one Han character of Korean (100台 =
// 100憩). No rule can read both right. These are counted apart: the page must say the other one, whichever it answers.
{
  const UNITS = [...'台件个元箱套张只条双本瓶盒包袋斤吨米人次天辆份批根支桶'], cells = py(UNITS.map((u) => ['gbk', u])), count = { csv: [0, 0, 0], page: [0, 0, 0] }, KO = /^[\u4e00-\u9fff\uf900-\ufaff]$/;
  for (const [i, c] of cells.entries()) {
    if (!KO.test(textOf(bytes(c), 'euc-kr') || '')) continue; // (个 is no character of Korean, 双 a rare syllable)
    for (const form of ['csv', 'page']) {
      const g = await guess[form](FORMS[form](rowsOf('qty', ['100', '107', '114', '121'].map((x) => x + c)))), two = new Set([g.encoding, g.other || g.doubt]);
      count[form][0]++; if (g.encoding === 'gb18030') count[form][1]++; if (g.encoding === 'utf-8') count[form][2]++;
      assert.ok(two.has('gb18030') || two.has('euc-kr'), `${UNITS[i]} as ${form}: ${JSON.stringify(g)}`);
      assert.ok(two.size === 2 && !two.has(undefined) && !two.has(null), `${UNITS[i]} as ${form}: the other encoding is named (${JSON.stringify(g)})`);
    }
  }
  said.push(`the same bytes in Chinese and Korean: ${count.page[0]} units, ${count.page[1]} read as Chinese on a page and ${count.csv[1]} in a CSV, ${count.page[2]} as UTF-8 (valid as that too), the other always named`);
}
console.log('encoding-answers: ' + said.join('; ') + `; ${small} small tables`);
