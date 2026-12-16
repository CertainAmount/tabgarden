// WhatsApp Chat to Excel: Node checks of the reader (src/wa-chat-read.js) and the reading and copies
// (src/wa-chat-sheet.js) on the made-up exports of research/whatsapp-chat-to-excel/make_samples.mjs, judged by
// research/whatsapp-chat-to-excel/check.py (a second reader in Python that shares no code with the page).
//   node tests/wa-chat.mjs        (exit 0: all passed; one line per group)
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as fflate from 'fflate';
import { LIMITS, Lines, FormCount, ChatReader, headOf, orderOf, OrderStats, ymdOf } from '../src/wa-chat-read.js';
import { readFile, saveCopy, rowOf, cellText, HEAD, PREVIEW } from '../src/wa-chat-sheet.js';
import { linear } from './timing.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/whatsapp-chat-to-excel');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-wachat-node-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const DEV = path.join(tmp, 'dev');
execFileSync(process.execPath, [path.join(RES, 'make_samples.mjs'), DEV], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const py = (...a) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), ...a], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 600000 }));
const blob = (f) => new Blob([fs.readFileSync(path.join(DEV, f))]);
const said = [];
const want = (e, x) => [(e.mixed || []).includes(x.line) ? '' : x.date, x.time, x.sender, x.text, x.kind, x.attachment, String(x.line)];
const orderFor = (e, r) => r.order.order || e.order;

{ // A. the second reader reads every made-up file as the generator wrote it
  const r = py('--expected', path.join(DEV, 'expected.json'), DEV);
  assert.ok(r.all, 'check.py against expected.json: ' + JSON.stringify(r.files));
  said.push(`A. check.py reads ${Object.keys(r.files).length} of ${Object.keys(EXP).length} made-up files as the generator wrote them`);
}
const read = {};
{ // B. the page's reader: refusals, forms, orders, counts and the first rows
  let n = 0;
  for (const [f, e] of Object.entries(EXP)) {
    const r = await readFile(blob(f), null, fflate);
    read[f] = r;
    if (e.refuse) { assert.equal(r.error && r.error.code, e.refuse, f + ': refused'); n++; continue; }
    assert.ok(!r.error, f + ': ' + JSON.stringify(r.error));
    assert.equal(r.key, e.key, f + ': form');
    assert.equal(r.n, e.messages.length, f + ': messages');
    assert.deepEqual([r.counts.loose, r.counts.otherForm, r.counts.cut], [e.loose, e.otherForm, e.cut], f + ': loose, other form, cut');
    if (e.ask) assert.deepEqual([r.order.order, r.order.why, r.order.suggest], [null, e.ask, e.suggest], f + ': asks');
    else assert.equal(r.order.order, e.order, f + ': order');
    r.preview.forEach((m, i) => assert.deepEqual(rowOf(m, r.key, orderFor(e, r)).map(cellText), want(e, e.messages[i]), `${f} row ${i + 1}`));
    assert.equal(r.preview.length, Math.min(PREVIEW, e.messages.length), f + ': preview rows');
    if (e.zip) assert.deepEqual([r.zip.entry, r.zip.others], [e.zip.entry, e.zip.others], f + ': zip');
    assert.equal(r.counts.replaced, e.replaced || 0, f + ': characters read as U+FFFD');
    n++;
  }
  said.push(`B. the page's reader: ${n} of ${Object.keys(EXP).length} files as expected (refusals, form, day/month order or the question with its estimate, counts, every row of the preview)`);
}
{ // C. text in pieces of 1, 2, 7 and 4,096 characters gives the same messages (a CR at the end of a piece and its LF
  // at the start of the next: one line end)
  const texts = ['c01-brackets-dmy.txt', 'c06-bom-crlf.txt', 'c02-dash-mdy-12h.txt'].map((f) => [f, fs.readFileSync(path.join(DEV, f), 'utf8').replace(/^\ufeff/, '')]);
  const all = (text, size) => {
    const fc = new FormCount(), l1 = new Lines((s) => fc.line(s));
    for (let i = 0; i < text.length; i += size) l1.push(text.slice(i, i + size)); l1.end();
    const out = [], rd = new ChatReader(fc.form().key, { onMessage: (m) => out.push(m) }), l2 = new Lines((s, k, o) => rd.line(s, k, o));
    for (let i = 0; i < text.length; i += size) l2.push(text.slice(i, i + size)); l2.end();
    return JSON.stringify([out, rd.end()]);
  };
  for (const [f, t] of texts) { const whole = all(t, t.length); for (const size of [1, 2, 7, 4096]) assert.equal(all(t, size), whole, `${f} in pieces of ${size}`); }
  said.push('C. 3 files in pieces of 1, 2, 7 and 4,096 characters: the same messages and counts as whole');
}
{ // D. every copy (.xlsx and CSV) the same as check.py in every cell; the .xlsx with date and time cells, no formula, no link
  let k = 0, cells = 0;
  for (const [f, e] of Object.entries(EXP)) {
    if (e.refuse) continue;
    const r = read[f], order = orderFor(e, r);
    for (const out of ['xlsx', 'csv']) {
      const a = await saveCopy({ file: blob(f), key: r.key, order, out, n: r.n, summary: { file: f, formWords: 'x', order, why: 'y', first: '', last: '', read: { n: r.n, counts: r.counts, senders: r.senders, perSender: r.perSender, zip: r.zip } } }, null, fflate);
      const p = path.join(tmp, `${k++}-${f}.${out}`);
      fs.writeFileSync(p, Buffer.from(await a.blob.arrayBuffer()));
      const c = py('--copy', p, '--order', order, path.join(DEV, f));
      assert.ok(c.same, `${f} ${out}: ${JSON.stringify(c).slice(0, 1500)}`);
      assert.equal(a.rows, e.messages.length, `${f} ${out}: rows`);
      assert.equal(a.invalid, (e.mixed || []).length, `${f} ${out}: dates that are no calendar date`);
      if (out === 'xlsx') {
        assert.deepEqual(c.sheets, ['Messages', 'Summary'], f + ': sheets');
        assert.ok(c.formulas === 0 && c.hyperlinks === 0 && c.cell_kinds.other === 0, f + ': ' + JSON.stringify(c));
        assert.equal(c.cell_kinds.date, e.messages.length - (e.mixed || []).length, f + ': a date cell for each message with a calendar date');
        assert.equal(c.cell_kinds.time, e.messages.length, f + ': a time cell for each message');
      } else assert.equal(c.bom, true, f + ': BOM');
      cells += (c.rows_copy + 1) * HEAD.length;
    }
  }
  said.push(`D. ${k} copies of the ${Object.values(EXP).filter((e) => !e.refuse).length} readable files (.xlsx and CSV), ${cells.toLocaleString('en-US')} cells: the same as check.py; .xlsx with date cells, time cells, no formula, no link; CSV with a BOM`);
}
{ // E. the judge finds broken copies: a sender, a row taken out, a date, a message
  const f = 'c01-brackets-dmy.txt', r = read[f];
  const a = await saveCopy({ file: blob(f), key: r.key, order: 'dmy', out: 'csv', n: r.n, summary: {} }, null, fflate);
  const good = Buffer.from(await a.blob.arrayBuffer()).toString('utf8');
  const breaks = [['a sender', (s) => s.replace(',Bo,', ',Bob,')], ['a row', (s) => s.split('\r\n').filter((x, i) => i !== 3).join('\r\n')], ['a date', (s) => s.replace('2024-01-14', '2024-14-01')], ['a message', (s) => s.replace('Hello all', 'Hello al')], ['day and month', null]];
  let caught = 0;
  for (const [what, br] of breaks) {
    const p = path.join(tmp, `broken-${caught}.csv`);
    if (br) { const s = br(good); assert.notEqual(s, good, what + ': broken'); fs.writeFileSync(p, s); } else fs.writeFileSync(p, good);
    const c = py('--copy', p, '--order', br ? 'dmy' : 'mdy', path.join(DEV, f));
    assert.equal(c.same, false, `check.py finds ${what}`);
    caught++;
  }
  said.push(`E. check.py finds ${caught} of ${breaks.length} broken copies (a sender, a row taken out, a date, a message, a copy judged in the other order)`);
}
{ // F. day and month: what the numbers settle, and the estimate when they do not
  // 29 February: a leap year every 4 years, not in a century year unless it divides by 400 (1900 and 2100 no, 2000 yes)
  const feb29 = (y) => ymdOf(29, 2, y, 'dmy', '- / y4 24 ');
  assert.deepEqual([1900, 2000, 2023, 2024, 2100].map((y) => !!feb29(y)), [false, true, false, true, false], 'leap years');
  const st = new OrderStats('- / y4 24 ');
  for (const [a, b] of [[1, 2], [3, 4], [5, 6]]) st.add({ f1: a, f2: b, f3: 2024, secs: 0 });
  assert.deepEqual(orderOf('- / y4 24 ', st.json()), { order: null, why: 'both', suggest: null }, 'every date either way, in order both ways: no estimate');
  assert.deepEqual(orderOf('[ - Y 24 s', st.json()).order, 'ymd', 'year first');
  const heads = ['[1/2/24, 10:00 PM] A: x', '[1/2/24, 10:00\u202fPM] A: x', '[1/2/24, 10:00\u00a0PM] A: x', '[1/2/24, 10:00PM] A: x', '[1/2/24, 10:00 p. m.] A: x', '\u200e[1/2/24, 10:00:05 pm] A: x', '1.2.24 10:00 - A: x', '2024-01-02, 22:00 - A: x'];
  const got = heads.map((h) => { const x = headOf(h); return x && [x.form, x.h]; });
  assert.deepEqual(got, [['[ / y2 12 ', 22], ['[ / y2 12 ', 22], ['[ / y2 12 ', 22], ['[ / y2 12 ', 22], ['[ / y2 12 ', 22], ['[ / y2 12 s', 22], ['- . y2 24 ', 10], ['- - Y 24 ', 22]], 'heads: ' + JSON.stringify(got));
  for (const no of ['[13/1/24, 25:00] A: x', '[13/1/24, 10:60] A: x', '[13/1/24, 0:10 AM] A: x', '[13/1/245, 10:00] A: x', '[2024/1/2024, 10:00] A: x', '13/1/24, 10:00 A: x', '[13/1/24 - 10:00] A: x', '[12 Aug 2016, 10:00] A: x', '[1/2/24, 10:00 \uc624\ud6c4] A: x'])
    assert.equal(headOf(no), null, 'not a head: ' + no);
  said.push(`F. day and month settled or asked; ${heads.length} head forms read (a narrow no-break space, a no-break space, no space, p. m., a mark before the bracket), 9 near-heads not read (a month name, another word for PM among them)`);
}
{ // G. limits said with their value: 10,001 senders refused; a name of 101 characters read as a line without a sender
  const many = []; for (let i = 0; i <= LIMITS.senders; i++) many.push(`[13/01/2020, 08:00:00] P${i}: hi`);
  const r = await readFile(new Blob([many.join('\n')]), null, fflate);
  assert.deepEqual(r.error, { code: 'too-many-senders', limit: LIMITS.senders }, '10,001 senders');
  const r2 = await readFile(new Blob([`[13/01/2020, 08:00:00] ${'n'.repeat(LIMITS.name + 1)}: hi\n[13/01/2020, 08:00:01] ${'n'.repeat(LIMITS.name)}: hi\n`]), null, fflate);
  assert.deepEqual([r2.counts.longNames, r2.counts.system, r2.senders.length], [1, 1, 1], 'a name over 100 characters');
  // a line that ends with ":" is that sender's message with an empty first line; spaces and direction marks around a
  // name are left out; a line with neither ": " nor a final ":" has no sender
  const r3 = await readFile(new Blob(['[13/01/2020, 08:00:00] Ann:\nsecond line\n[13/01/2020, 08:00:01] ‎ Bo ‏: hi\n[13/01/2020, 08:00:02] Cy joined\n']), null, fflate);
  assert.deepEqual(r3.preview.map((m) => [m.sender, m.text, m.system]), [['Ann', '\nsecond line', false], ['Bo', 'hi', false], [null, 'Cy joined', true]], 'a line ending with ":", a name with spaces and marks around it, a line without a sender');
  said.push('G. 10,001 senders refused with the limit; a 101-character name read as a line without a sender, a 100-character one as a name; a line ending with ":" is that sender\'s message; spaces and marks around a name left out');
}
{ // H. time in step with the input (processor time, 1,000,000 and 3,000,000 units): text that looks like heads, colons,
  // spaces and marks where the reader looks
  const cases = {
    'heads, one per line': (n) => '[13/01/2024, 10:00:00] Ann: x\n'.repeat(Math.ceil(n / 30)),
    'one message of many lines of ": "': (n) => '[13/01/2024, 10:00:00] Ann: x\n' + ': : : : : : : :\n'.repeat(Math.ceil(n / 16)),
    'a name of spaces': (n) => `[13/01/2024, 10:00:00] a${' '.repeat(n)}b: c\n`,
    'a line of spaces after a head': (n) => `[13/01/2024, 10:00:00] ${' '.repeat(n)}\n`,
    'marks and near-heads': (n) => '\u200e\u200f[13/01/2024, 10:00:00\u202f'.repeat(Math.ceil(n / 25)) + '\n[13/01/2024, 10:00:00] A: b\n',
    'a file attached with no end': (n) => '[13/01/2024, 10:00:00] A: ' + 'x '.repeat(Math.ceil(n / 2)) + '(file attached\n',
  };
  const ratios = [];
  for (const [name, make] of Object.entries(cases)) {
    const r = await linear(assert.ok, { name, sizes: [1000000, 3000000], make: (n) => { const b = new Blob([make(n)]); return () => readFile(b, null, fflate); } });
    ratios.push(`${name} ${r.compared ? r.ratio.toFixed(2) : 'under the floor'}`);
  }
  // inside one line (a line is cut at 65,536 characters): a name, and an attached file's name, of spaces between letters
  for (const [name, make] of [['a name of spaces in one line', (n) => `[13/01/2024, 10:00:00] a${' '.repeat(n)}b: c\n`], ['an attached name of spaces in one line', (n) => `[13/01/2024, 10:00:00] A: <attached: a${' '.repeat(Math.min(n, 990))}b>\n`.repeat(Math.ceil(n / 1000))]]) {
    const r = await linear(assert.ok, { name, sizes: [20000, 60000], make: (n) => { const b = new Blob([make(n)]); return () => readFile(b, null, fflate); } });
    ratios.push(`${name} (20,000 and 60,000) ${r.compared ? r.ratio.toFixed(2) : 'under the floor'}`);
  }
  said.push('H. processor time at 3,000,000 against 1,000,000 units: ' + ratios.join('; '));
}
console.log(said.join('\n'));
