// SMS Backup XML to Excel in Node: the made-up backups of research/sms-backup-xml-to-excel/make_samples.py (whose
// expected.json is written from the generator's own lists, not from the XML) are read with the site's reader
// (src/sms-read.js) in pieces of 1, 7, 4,096 bytes and whole, and written as .xlsx and CSV the way the page's workers do
// (src/sms-sheet.js readFile and saveCopy); each copy is judged by research/sms-backup-xml-to-excel/check.py (expat,
// zipfile and csv; nothing shared with the page), which is first given broken copies and must report each. Every count
// the reader keeps has a sentence; refusals, the times on long inputs and the memory of a large attachment are checked.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/sms-backup-xml-to-excel');
const R = await import(pathToFileURL(path.join(ROOT, 'src/sms-read.js')).href);
const S = await import(pathToFileURL(path.join(ROOT, 'src/sms-sheet.js')).href);
const fflate = await import(pathToFileURL(path.join(ROOT, 'node_modules/fflate/esm/index.mjs')).href);
const { linear } = await import(pathToFileURL(path.join(ROOT, 'tests/timing.mjs')).href);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-sb-'));
const DEV = path.join(tmp, 'samples'), OUT = path.join(tmp, 'out');
fs.mkdirSync(OUT);
try {
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV], { stdio: 'ignore' });
  const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const names = Object.keys(EXP).sort();
  const bytesOf = (f) => new Uint8Array(fs.readFileSync(path.join(DEV, f)));
  const fileOf = async (f) => new File([await fs.openAsBlob(path.join(DEV, f))], f);
  const judge = (copy, files, extra = []) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--copy', copy, ...extra, DEV, ...files], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 600000, killSignal: 'SIGKILL' }));

  { // the reader: each file in pieces of 1, 7, 4,096 bytes and whole gives the same records, as many as the generator put in
    let files = 0;
    for (const f of names.filter((x) => x.endsWith('.xml'))) {
      const b = bytesOf(f), want = EXP[f];
      const runs = [1, 7, 4096, b.length || 1].map((piece) => R.readBytes(b, { piece }));
      for (const r of runs.slice(1)) eq(JSON.stringify(r), JSON.stringify(runs[0]), `${f}: the same in every piece size`);
      const r = runs[0];
      if (want.refuse) { eq(r.error && r.error.code, want.refuse, `${f}: refused as ${want.refuse}`); files++; continue; }
      ok(!r.error, `${f}: read (${JSON.stringify(r.error)})`);
      eq(r.records.length, want.records.length, `${f}: records`);
      r.records.forEach((x, k) => {
        const g = want.records[k];
        eq([x.k, x.date], [g.k, String(g.date)], `${f} #${k}: kind and date`);
        if (g.k !== 'call') eq([x.body, x.dir], [R.fitCell(g.body), g.dir], `${f} #${k}: body and direction`);
        else eq([x.number, x.type, x.duration, x.presentation], [g.number, g.type, g.duration, g.presentation], `${f} #${k}: call`);
        if (g.k === 'mms') eq(x.files.map((y) => [y.name, y.type]), g.files, `${f} #${k}: attachments`);
      });
      if (want.truncated) eq(r.counts.truncated, 1, `${f}: cut off, said`);
      if (want.broken) eq(r.counts.broken, 1, `${f}: not XML part way, said`);
      files++;
    }
    const odd = R.readBytes(bytesOf('s05-odd.xml')).counts;
    eq([odd.oddDates, odd.halves, odd.badRefs, odd.unknownEntities, odd.cut, odd.otherElements], [2, 1, 1, 2, 1, 1], 's05: odd dates, a half alone, &#0;, &nbsp; and a lone &, a body over a cell, another element');
    eq(R.readBytes(bytesOf('s02-mms.xml')).counts.attachments, 2, 's02: the picture and the video (the layout part and text parts are not attachments)');
    lines.push(`reader: ${files} files in pieces of 1, 7, 4,096 bytes and whole, the same records as the generator put in (kinds, dates, bodies, calls, attachments), refusals by code`);
  }
  { // files written by another XML writer: Python's xml.etree.ElementTree (its own escaping: &#10;, &#09;, &#13;, &quot;,
    // &lt;, its own order), read by the page's reader: each value as given to the library
    let k = 0;
    for (const f of ['l01-etree-sms.xml', 'l02-etree-calls.xml']) {
      const r = R.readBytes(bytesOf(f), { piece: 5 }), want = EXP[f].records;
      eq(r.records.length, want.length, `${f}: records`);
      r.records.forEach((x, i) => {
        const g = want[i];
        if (g.k === 'call') eq([x.number, x.duration, x.type, x.name], [g.number, g.duration, g.type, g.name], `${f} #${i}`);
        else eq([x.body, x.address, x.name, x.dir], [g.body, g.address, g.name, g.dir], `${f} #${i}: ${JSON.stringify(g.body)}`);
        k++;
      });
    }
    ok(R.readBytes(bytesOf('l01-etree-sms.xml')).records.some((x) => x.body === 'carriage\rreturn'), 'a CR written as &#13; stays a CR');
    lines.push(`another writer: ${k} records of 2 backups written by xml.etree.ElementTree (Python 3.12.10), each value as given to it (line ends, a tab as &#09;, a CR, quotes, markup, emoji, spaces at both ends)`);
  }
  { // people and conversations: groups from <addr> without my token, RCS groups, business chats, numbers with and without a country code
    const recs = R.readBytes(bytesOf('s02-mms.xml')).records;
    eq(R.people(recs[2]).list, ['+15550000005', '+15550000006'], 'a group: the others, not my token');
    eq(R.people(recs[2]).from, '+15550000005', 'a group: From is type 137');
    eq(R.people(recs[4]).list, ['+15550000007', '+15550000008', '+15550000009'], 'an RCS group: its <addr> participants');
    eq(R.people(recs[7]).list, ['+15550000010', '+15550000011'], 'no <addrs>: the address split at ~');
    const four = R.readBytes(bytesOf('s04-numbers.xml')).records.map((r) => R.keyOf(R.people(r).list));
    eq([four[0] === four[1], four[0] === four[2]], [true, false], '+1 555-000-0012 = +15550000012; 5550000012 is another conversation');
    const c = new S.Conversations();
    const bank = c.of(recs[5]).e, old = c.of(recs[6]).e;
    eq([S.labelOf(bank), S.labelOf(old)], ['Example Bank', 'oldbot' + String.fromCharCode(64) + 'bot.rcs.google.com'], 'business chats: the name, or the address when (Unknown)');
    eq([S.matches(bank, 'bank'), S.matches(c.of(recs[2]).e, '555 000 0006'), S.matches(bank, 'zz')], [true, true, false], 'the filter: names and numbers, spaces left out');
    lines.push('people: groups from <addr> (From = 137, my token left out), an RCS group, no <addrs>, business chats; +1 555-000-0012 and +15550000012 one conversation, 5550000012 another');
  }
  { // dates: UTC milliseconds to text and Excel numbers, cut to the second; a day's start in UTC
    eq(S.dateText(1764547260999, 'utc'), '2025-12-01 00:01:00', 'cut to the second');
    eq(S.excelDate(1764547260999, 'utc'), (1764547260000) / 86400000 + 25569, 'Excel number of the same second');
    eq(S.dayStart('2025-12-01', 'utc'), 1764547200000, 'a day in UTC');
    eq([S.dateText(NaN, 'utc'), S.excelDate(-2208988800000 - 86400000 * 400, 'utc')], ['', null], 'no date, and a date before 1900-03-01 left empty');
    lines.push('dates: to the second in text and as Excel numbers; empty when not a date or before 1900-03-01');
  }
  { // whole choices as the page's workers do, each copy judged apart from the page
    const files = [], reads = [];
    for (const f of names) { const file = await fileOf(f); const r = await S.readFile(file, () => {}, fflate); if (!r.error) { files.push({ file, root: r.root, name: f }); reads.push(r); } else eq(r.error.code, EXP[f].refuse, `${f}: refused`); }
    eq(JSON.stringify(reads[names.filter((f) => !EXP[f].refuse).indexOf('z01-sms.xml.zip')].preview), JSON.stringify(reads[names.filter((f) => !EXP[f].refuse).indexOf('s01-sms.xml')].preview), 'the .xml.zip reads as its .xml');
    const byKey = new Map();
    for (const r of reads) for (const e of r.entries) { const g = byKey.get(e.key); if (!g) byKey.set(e.key, { ...e }); else if (!g.name && e.name) g.name = e.name; }
    const entries = [...byKey.values()].map((e) => ({ ...e, label: S.labelOf(e) }));
    const all = reads.reduce((a, r) => a + r.n, 0), msgs = reads.filter((r) => r.root === 'smses').reduce((a, r) => a + r.n, 0);
    let k = 0;
    for (const out of ['xlsx', 'messages', 'calls']) {
      const said = [];
      const res = await S.saveCopy({ out, tz: 'utc', files, keep: reads.map((r) => new Uint8Array(r.n).fill(1)), entries, sentCol: true, total: all,
        summary: { files: files.map((f, i) => ({ name: f.name, kind: f.root, counts: reads[i].counts, encoding: reads[i].encoding })), from: '', to: '', text: '', messages: out === 'calls' ? 0 : msgs, calls: out === 'messages' ? 0 : all - msgs } }, (p) => said.push(p), fflate);
      const copy = path.join(OUT, `all-${k++}.${out === 'xlsx' ? 'xlsx' : 'csv'}`);
      fs.writeFileSync(copy, Buffer.from(await res.blob.arrayBuffer()));
      const c = judge(copy, names, ['--out', out]);
      ok(c.same, `${out}: ${JSON.stringify(c).slice(0, 1500)}`);
      if (out === 'xlsx') eq(c.sheets, ['Messages', 'Calls', 'Conversations', 'Summary'], 'sheets');
      if (out === 'messages') ok(res.formulas >= 1, 'CSV: the =SUM body counted as a formula-like cell');
      const bytes = said.filter((p) => p.what === 'save').map((p) => p.bytes);
      ok(bytes.every((b, i) => i === 0 || b >= bytes[i - 1]) && bytes.at(-1) === said.at(-1).allBytes, `${out}: the saving count goes up to the bytes read again`);
    }
    lines.push(`${names.length} made-up files (${names.length - files.length} refused, each by its code): .xlsx (Messages, Calls, Conversations, Summary) and both CSVs the same as check.py in every cell; the .xml.zip reads as its .xml; the saving count goes up to the bytes read`);
  }
  { // summer time: a From = To day in America/New_York (the device's zone here) covers 23 hours on 2026-03-08 and 25
    // hours on 2026-11-01; the copy holds the messages of that calendar day (judged by check.py from calendar days)
    const child = `
      const fs = await import('node:fs');
      const S = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'src/sms-sheet.js')).href)});
      const fflate = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'node_modules/fflate/esm/index.mjs')).href)});
      const file = new File([await fs.openAsBlob(${JSON.stringify(path.join(DEV, 's08-dst.xml'))})], 's08-dst.xml');
      const r = await S.readFile(file, () => {}, fflate), out = [];
      for (const day of ['2026-03-08', '2026-11-01']) {
        const [lo, hi] = S.dayRange(day, day, 'device'), keep = new Uint8Array(r.n);
        r.date.forEach((t, i) => { keep[i] = t >= lo && t < hi ? 1 : 0; });
        const entries = r.entries.map((e) => ({ ...e, label: S.labelOf(e) }));
        const res = await S.saveCopy({ out: 'messages', tz: 'device', files: [{ file, root: r.root, name: file.name }], keep: [keep], entries, sentCol: false, total: 0, summary: {} }, () => {}, fflate);
        const p = ${JSON.stringify(OUT)} + '/dst-' + day + '.csv';
        fs.writeFileSync(p, Buffer.from(await res.blob.arrayBuffer()));
        out.push({ day, hours: (hi - lo) / 3600000, utcHours: (S.dayRange(day, day, 'utc')[1] - S.dayRange(day, day, 'utc')[0]) / 3600000, rows: res.rows, p });
      }
      console.log(JSON.stringify(out));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', child], { encoding: 'utf8', env: { ...process.env, TZ: 'America/New_York' } });
    ok(r.status === 0, 'summer-time child: ' + r.stderr);
    const days = JSON.parse(r.stdout);
    eq(days.map((d) => [d.day, d.hours, d.utcHours, d.rows]), [['2026-03-08', 23, 24, 2], ['2026-11-01', 25, 24, 2]], 'a day of 23 and of 25 hours, each with its own 2 messages (24 hours in UTC)');
    for (const d of days) {
      const c = judge(d.p, ['s08-dst.xml'], ['--out', 'messages', '--tz', 'America/New_York', '--from', d.day, '--to', d.day]);
      ok(c.same && c.rows_expected === 2, `${d.day} in America/New_York: ${JSON.stringify(c).slice(0, 600)}`);
    }
    lines.push('summer time (America/New_York): From = To = 2026-03-08 covers 23 hours, 2026-11-01 25 hours; each copy holds the 2 messages of that calendar day, the same as check.py (calendar days of its own)');
  }
  { // dates an Excel cell cannot show (1874, past 9999): empty in the .xlsx and the CSV alike, counted, said in Summary
    const file = await fileOf('s05-odd.xml'), r = await S.readFile(file, () => {}, fflate);
    const entries = r.entries.map((e) => ({ ...e, label: S.labelOf(e) }));
    const job = (out) => ({ out, tz: 'utc', files: [{ file, root: r.root, name: 's05-odd.xml' }], keep: [new Uint8Array(r.n).fill(1)], entries, sentCol: r.flags.some((f) => f & 16), /* (as the page: the file has a sent time) */ total: r.n, summary: { files: [{ name: 's05-odd.xml', kind: 'smses', counts: r.counts }], from: '', to: '', text: '', messages: r.n, calls: 0 } });
    const x = await S.saveCopy(job('xlsx'), () => {}, fflate), c = await S.saveCopy(job('messages'), () => {}, fflate);
    eq([x.unshown, c.unshown], [3, 3], 'two Date cells and one Sent time cell an Excel cell cannot show, the same in both forms (First and Last of the conversation are its dates a copy shows)');
    eq([S.dateText(-3000000000000, 'utc'), S.dateText(999999999999999, 'utc'), S.excelDate(-3000000000000, 'utc')], ['', '', null], 'the same rule for text and cells');
    const p = path.join(OUT, 'unshown.xlsx'); fs.writeFileSync(p, Buffer.from(await x.blob.arrayBuffer()));
    const j = judge(p, ['s05-odd.xml']);
    ok(j.same && j.unshown === 3, 'the judge: empty cells and the Summary line ' + JSON.stringify(j).slice(0, 600));
    lines.push('dates before 1900-03-01 or after 9999: empty in .xlsx and CSV alike, counted the same (2 Date cells and 1 Sent time cell), said in the Summary sheet (judged)');
  }
  { // the judge reports broken copies (a changed body, a moved date, a text number made a number, a row taken out)
    const file = await fileOf('s01-sms.xml'), r = await S.readFile(file, () => {}, fflate);
    const entries = r.entries.map((e) => ({ ...e, label: S.labelOf(e) }));
    const job = (out) => ({ out, tz: 'utc', files: [{ file, root: r.root, name: 's01-sms.xml' }], keep: [new Uint8Array(r.n).fill(1)], entries, sentCol: true, total: r.n, summary: { files: [{ name: 's01-sms.xml', kind: 'smses', counts: r.counts }], from: '', to: '', text: '', messages: r.n, calls: 0 } });
    const csvText = new TextDecoder().decode(await (await S.saveCopy(job('messages'), () => {}, fflate)).blob.arrayBuffer());
    const xlsx = new Uint8Array(await (await S.saveCopy(job('xlsx'), () => {}, fflate)).blob.arrayBuffer());
    const sheet = new TextDecoder().decode(fflate.unzipSync(xlsx)['xl/worksheets/sheet1.xml']);
    const rezip = (x) => { const parts = fflate.unzipSync(xlsx); parts['xl/worksheets/sheet1.xml'] = new TextEncoder().encode(x); return fflate.zipSync(parts); };
    const broken = [
      ['body.csv', csvText.replace('Hi, are we still on for Friday?', 'Hi, are we still on for Friday!')],
      ['row.csv', csvText.replace(/\r\n[^\r\n]*outbox message[^\r\n]*/, '')],
      ['date.xlsx', rezip(sheet.replace(/(<c r="A2" s="4"><v>)([\d.]+)/, (m, a, v) => a + (Number(v) + 1)))],
      ['number.xlsx', rezip(sheet.replace(/<c r="E2" t="inlineStr" s="1"><is><t>\+15550000001<\/t><\/is><\/c>/, '<c r="E2"><v>15550000001</v></c>'))],
      ['emoji.xlsx', rezip(sheet.replace('😀', '?'))],
    ];
    for (const [f, body] of broken) {
      const p = path.join(OUT, 'broken-' + f);
      fs.writeFileSync(p, body);
      ok(body !== csvText && body !== sheet, `${f}: the copy was changed`);
      const c = judge(p, ['s01-sms.xml'], f.endsWith('.csv') ? ['--out', 'messages'] : []);
      ok(!c.same && c.mismatches.length, `the judge did not see ${f}: ${JSON.stringify(c).slice(0, 400)}`);
    }
    lines.push(`judge: ${broken.length} broken copies (a body, a row, a date, a number made a number, an emoji), each reported`);
  }
  { // every count of the reader has a sentence on the page and in the Summary sheet
    const counts = R.newCounts();
    const said = Object.keys(counts).filter((k) => !['sms', 'mms', 'calls', 'attachmentBytes'].includes(k));
    for (const k of said) ok(k in S.NOTE_COUNT, `count ${k}: no sentence (src/sms-sheet.js FILE_NOTES)`);
    for (const k of said) { const c = R.newCounts(); c[k] = 3; c.attachmentBytes = 3145728; ok(S.fileNotes(c).length === 1, `count ${k}: said once`); }
    lines.push(`counts: ${said.length} counts each with a sentence (sms, mms, calls and the attachment bytes in the counted line and the attachments sentence)`);
  }
  { // limits: a file of more records than read, other roots, a too-deep file; memory of a large attachment
    const big = (k) => new TextEncoder().encode('<smses>' + '<sms address="1" date="1" type="1" body="b"/>'.repeat(k) + '</smses>');
    const lim = R.LIMITS.records;
    R.LIMITS.records = 1000;
    try { eq(R.readBytes(big(1001)).error.code, 'too-many-records', 'more records than one file is read with: refused'); } finally { R.LIMITS.records = lim; }
    eq(R.readBytes(new TextEncoder().encode('<smses>' + '<a>'.repeat(300))).error.code, 'too-deep', 'deeper than 256: refused');
    // an MMS whose picture is 64 MB of base64 in one attribute: read in 4 MiB pieces, the picture is not kept
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
      const R = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'src/sms-read.js')).href)});
      const head = new TextEncoder().encode('<smses><mms date="1" msg_box="1" address="1"><parts><part seq="0" ct="image/jpeg" cl="a.jpg" data="');
      const tail = new TextEncoder().encode('"/></parts></mms></smses>');
      const piece = new Uint8Array(4 << 20).fill(65);
      const rd = new R.SmsReader({ onRecord: (x) => { globalThis.got = x; } });
      rd.push(head); for (let i = 0; i < 16; i++) rd.push(piece); rd.push(tail);
      const end = rd.end();
      console.log(JSON.stringify({ bytes: end.counts.attachmentBytes, files: globalThis.got.files, rss: process.resourceUsage().maxRSS * 1024 }));`], { encoding: 'utf8' });
    const m = JSON.parse(r.stdout);
    eq([m.bytes, m.files], [64 << 20, [{ name: 'a.jpg', type: 'image/jpeg' }]], 'a 64 MiB attachment: counted, named, not kept');
    ok(m.rss < 200 * 1048576, `a 64 MiB attachment read with at most 200 MiB of memory (${Math.round(m.rss / 1048576)} MiB)`);
    lines.push(`limits: more records than read and deeper than 256 refused; a 64 MiB attachment read at ${Math.round(m.rss / 1048576)} MiB peak, its data not kept`);
  }
  { // time in step with the input: entities, pairs of halves, long names and many records
    const enc = new TextEncoder();
    const a = await linear((c, m) => ok(c, m), { name: 'a body of &#55357;&#56832; pairs', make: (k) => { const b = enc.encode('<smses><sms address="1" date="1" type="1" body="' + '&#55357;&#56832;'.repeat(k / 16) + '"/></smses>'); return () => R.readBytes(b); }, sizes: [1000000, 3000000] });
    const b = await linear((c, m) => ok(c, m), { name: 'lone & and unknown entities', make: (k) => { const b = enc.encode('<smses><sms address="1" date="1" type="1" body="' + '& &x; '.repeat(k / 6) + '"/></smses>'); return () => R.readBytes(b); }, sizes: [1000000, 3000000] });
    const c = await linear((c2, m) => ok(c2, m), { name: 'many small records', make: (k) => { const b = enc.encode('<smses>' + '<sms address="+15550000001" date="1764547200000" type="1" body="hello there"/>'.repeat(k / 80) + '</smses>'); return () => R.readBytes(b, { keep: false }); }, sizes: [1000000, 3000000] });
    lines.push(`time: ratios ${[a, b, c].map((x) => x.ratio.toFixed(2)).join(', ')} for three times the input (processor time)`);
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(lines.join('\n'));
console.log(`SMS BACKUP NODE OK (${n} checks)`);
