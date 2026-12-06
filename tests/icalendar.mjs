// ICS to CSV & Excel engine (src/icalendar-read.js) in Node: unit cases from RFC 5545, then every made-up test file
// (research/ics-to-csv/make_samples.py) and every public sample (fixtures/public-samples/ics) saved with several
// settings and judged by research/ics-to-csv/check.py, a separate reader (Python, dateutil, zoneinfo). The judge is
// first given broken copies and must report each one.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const E = await import(path.join(ROOT, 'src/icalendar-read.js'));
const fflate = await import(path.join(ROOT, 'node_modules/fflate/esm/index.mjs'));
const RES = path.join(ROOT, 'research/ics-to-csv');
const PUBLIC = path.join(ROOT, '../fixtures/public-samples/ics');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const ics = (body, name = 't.ics') => new File([['BEGIN:VCALENDAR', 'VERSION:2.0', ...body, 'END:VCALENDAR', ''].join('\r\n')], name);
const rowsOf = async (file, s = {}) => { const found = [await E.readFile(file, { fflate })]; const p = E.plan(found, { mode: 'occurrences', from: '1900-01-01', to: '2030-12-31', target: 'UTC', ...s }); const t = E.table(p, { eventsMode: s.mode === 'events' }); return { p, rows: [...t.rows()].map((r) => r.map(E.cellText)) }; };

// ---------- values and lines ----------
eq(E.parseLine('DTSTART;TZID="Pacific Standard Time":20260528T140000'), { name: 'DTSTART', params: { TZID: ['Pacific Standard Time'] }, value: '20260528T140000' }, 'quoted parameter');
eq(E.parseLine('ATTENDEE;CN="A: B";ROLE=X:mailto:x').params.CN, ['A: B'], 'colon inside quotes');
eq(E.parseLine('X;P=a^nb^^c^\'d:v').params.P, ['a\nb^c"d'], 'RFC 6868 carets');
eq(E.parseLine('NOCOLON'), null, 'no colon');
eq(E.unText('a\\nb\\,c\\;d\\\\e\\:f'), 'a\nb,c;d\\e\\:f', 'TEXT escapes (only those of RFC 5545 3.3.11)');
eq(E.textList('a\\,b,c, d'), ['a,b', 'c', 'd'], 'list at unescaped commas');
eq(E.parseDuration('P1W'), { days: 7, secs: 0 }, 'P1W'); eq(E.parseDuration('-PT15M'), { days: -0, secs: -900 }, '-PT15M');
eq(E.parseDuration('P1DT2H3M4S'), { days: 1, secs: 7384 }, 'P1DT2H3M4S'); eq(E.parseDuration('PT'), null, 'PT'); eq(E.parseDuration('P999999999999999999W'), null, 'huge');
eq(E.parseOffset('-0530'), -19800, 'offset'); eq(E.parseOffset('+013015'), 5415, 'offset with seconds');
eq(E.parseDT('20261340T250000Z'), null, 'bad date'); eq(E.parseDT('20240229').date, true, 'leap day');
{ // a fold inside a UTF-8 letter is joined as bytes
  const b = new TextEncoder().encode('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:가나\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
  const at = b.indexOf(0xea) + 1; // inside 가
  const folded = new Uint8Array([...b.subarray(0, at), 0x0d, 0x0a, 0x20, ...b.subarray(at)]);
  const s = E.scan(folded);
  eq(s.roots[0].kids[0].props[0].value, '가나', 'fold inside a letter'); eq(s.stats.unreadable, 0, 'no replacement char');
}
// ---------- Excel dates (1900 date system) ----------
eq(E.excelDate(E.wall(2026, 12, 1)), 46357, '2026-12-01'); eq(E.excelDate(E.wall(1900, 3, 1)), 61, '1900-03-01');
eq(E.excelDate(E.wall(1900, 2, 28)), 59, '1900-02-28'); eq(E.excelDate(E.wall(1900, 1, 1)), 1, '1900-01-01'); eq(E.excelDate(E.wall(1899, 12, 31)), null, 'before 1900: text');
eq(E.excelTime(E.wall(2026, 1, 1, 14, 30)), 14.5 / 24, '14:30');

// ---------- RFC 5545 cases ----------
{ // 3.6.1: June 28 to July 8, 2007 inclusive has DTEND July 9: End Date is the last day
  const { rows } = await rowsOf(ics(['BEGIN:VEVENT', 'UID:a', 'DTSTART;VALUE=DATE:20070628', 'DTEND;VALUE=DATE:20070709', 'END:VEVENT']));
  eq([rows[0][1], rows[0][3], rows[0][5]], ['2007-06-28', '2007-07-08', 'True'], 'all-day End Date = DTEND - 1 day');
}
{ // 3.3.5: a time in the gap uses the offset before it; a time that happens twice is the first (America/New_York via Intl)
  const z = E.intlZone('America/New_York');
  eq(new Date(E.toUtc(E.wall(2026, 3, 8, 2, 30), z).utc).toISOString(), '2026-03-08T07:30:00.000Z', 'gap');
  eq(new Date(E.toUtc(E.wall(2026, 11, 1, 1, 30), z).utc).toISOString(), '2026-11-01T05:30:00.000Z', 'twice: the first');
  eq(E.toUtc(E.wall(2026, 3, 8, 2, 30), z).gap, true, 'gap flagged'); eq(E.toUtc(E.wall(2026, 11, 1, 1, 30), z).twice, true, 'twice flagged');
}
{ // 3.8.5.3 examples: monthly on the last Friday; every other week Mon, Wed, Fri (25 instances until 1997-12-24)
  const r = E.parseRule('FREQ=WEEKLY;INTERVAL=2;WKST=SU;UNTIL=19971224T000000Z;BYDAY=MO,WE,FR');
  const x = E.expandRule(r, E.wall(1997, 9, 1, 9), { afterUntil: (w) => w > E.wall(1997, 12, 24) });
  eq(x.starts.length, 25, 'RFC example: 25 instances');
  const m = E.expandRule(E.parseRule('FREQ=MONTHLY;BYDAY=-1FR;COUNT=4'), E.wall(2026, 1, 30, 10));
  eq(m.starts.map((w) => new Date(w).toISOString().slice(0, 10)), ['2026-01-30', '2026-02-27', '2026-03-27', '2026-04-24'], 'last Friday');
  const s = E.expandRule(E.parseRule('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=3'), E.wall(2026, 1, 30));
  eq(s.starts.map((w) => new Date(w).toISOString().slice(0, 10)), ['2026-01-30', '2026-02-27', '2026-03-31'], 'last work day');
  eq(E.expandRule(E.parseRule('FREQ=WEEKLY'), E.wall(2026, 1, 1), { to: E.wall(2026, 2, 1) }).more, -1, 'no end: said');
  eq(E.parseRule('FREQ=HOURLY').unsupported, ['FREQ=HOURLY'], 'hourly not expanded'); ok(E.parseRule('FREQ=FORTNIGHTLY').bad.length > 0, 'unknown freq');
}
{ // EXDATE, RDATE, a changed and a cancelled instance
  const { rows, p } = await rowsOf(ics(['BEGIN:VEVENT', 'UID:s', 'SUMMARY:S', 'DTSTART:20260105T090000Z', 'DURATION:PT15M', 'RRULE:FREQ=DAILY;COUNT=5', 'EXDATE:20260106T090000Z', 'RDATE:20260110T090000Z', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:s', 'SUMMARY:S moved', 'RECURRENCE-ID:20260107T090000Z', 'DTSTART:20260107T150000Z', 'DURATION:PT15M', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:s', 'SUMMARY:S', 'STATUS:CANCELLED', 'RECURRENCE-ID:20260108T090000Z', 'DTSTART:20260108T090000Z', 'END:VEVENT']));
  eq(rows.map((r) => `${r[1]} ${r[2]} ${r[13]} ${r[16]}`), ['2026-01-05 09:00  False', '2026-01-07 15:00  True', '2026-01-08 09:00 CANCELLED True', '2026-01-09 09:00  False', '2026-01-10 09:00  False'], 'exdate, rdate, changed, cancelled');
  eq(p.notes.cancelled, 1, 'cancelled counted');
}
{ // a VTIMEZONE with old rules: the file wins, the difference is counted
  const NY_OLD = ['BEGIN:VTIMEZONE', 'TZID:America/New_York', 'BEGIN:DAYLIGHT', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'DTSTART:19870405T020000', 'RRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=1SU', 'END:DAYLIGHT',
    'BEGIN:STANDARD', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'DTSTART:19671029T020000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD', 'END:VTIMEZONE'];
  const { rows, p } = await rowsOf(ics([...NY_OLD, 'BEGIN:VEVENT', 'UID:o', 'DTSTART;TZID=America/New_York:20260316T100000', 'END:VEVENT']));
  eq(rows[0][2], '15:00', 'old rules: standard time in March'); eq(p.notes.zoneDiffer, 1, 'difference counted');
}
{ // unknown zone: left as written, its name in Time Zone; floating stays; as-written mode
  const { rows, p } = await rowsOf(ics(['BEGIN:VEVENT', 'UID:u', 'DTSTART;TZID=Nowhere/Middle:20260301T120000', 'END:VEVENT', 'BEGIN:VEVENT', 'UID:f', 'DTSTART:20260302T120000', 'END:VEVENT']));
  eq([rows[0][2], rows[0][7], rows[1][2], rows[1][7]], ['12:00', 'Nowhere/Middle', '12:00', ''], 'unknown and floating');
  eq([...p.notes.unknownZones], [['Nowhere/Middle', 1]], 'unknown zone counted');
}
{ // refusals
  for (const [file, code] of [[new File([''], 'e.ics'), 'empty'], [new File(['a,b\r\n'], 'x.ics'), 'notIcs'], [new File(['BEGIN:VCALENDAR\r\nVERSION:1.0\r\nEND:VCALENDAR\r\n'], 'v.ics'), 'vcal']]) {
    let got = null; try { await E.readFile(file, { fflate }); } catch (e) { got = e.code; }
    eq(got, code, 'refused: ' + code);
  }
  let got = null; try { E.plan([], { mode: 'occurrences', from: '2026-05-01', to: '2026-04-01', target: 'UTC' }); } catch (e) { got = e.code; }
  eq(got, 'period', 'period the wrong way round');
}
{ // the .xlsx: styles for dates and times, date columns 11 wide, every other cell text
  const found = [await E.readFile(ics(['BEGIN:VEVENT', 'UID:x', 'SUMMARY:010', 'DTSTART:20261201T143015Z', 'DTEND:20261201T150000Z', 'END:VEVENT']), { fflate })];
  const t = E.table(E.plan(found, { mode: 'events', target: 'UTC' }), {});
  const z = fflate.unzipSync(new Uint8Array(await (await E.xlsxBlob(t, { fflate, name: 't' })).arrayBuffer()));
  const sheet = new TextDecoder().decode(z['xl/worksheets/sheet1.xml']);
  ok(sheet.includes('<c r="B2" s="2"><v>46357</v></c>') && sheet.includes('<c r="C2" s="4">') && sheet.includes('<c r="E2" s="3">'), 'date and time cells');
  ok(sheet.includes('<c r="A2" t="inlineStr" s="1"><is><t>010</t></is></c>'), 'text kept as written');
  ok(sheet.includes('<col min="2" max="2" width="11" customWidth="1"/>'), 'date column width');
  eq(new TextDecoder().decode(z['xl/styles.xml']), E.STYLES, 'styles');
}

// ---------- the judge reports broken copies ----------
const DEV = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ics-node-'));
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ics-copies-'));
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV], { stdio: 'ignore' });
const judge = (src, copy, args) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), src, copy, ...args], { encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL' }));
const save = async (src, name, s, kind, other = false) => {
  const found = [await E.readFile(new File([fs.readFileSync(src)], path.basename(src)), { fflate })];
  const p = E.plan(found, s);
  const t = E.table(p, { layout: kind === 'google' ? 'google' : 'standard', other, eventsMode: s.mode === 'events' });
  const out = path.join(OUT, name);
  fs.writeFileSync(out, Buffer.from(await (kind === 'xlsx' ? await E.xlsxBlob(t, { fflate, name }) : E.csvBlob(t).blob).arrayBuffer()));
  return { out, p };
};
{
  const S = { mode: 'occurrences', from: '2026-01-01', to: '2026-12-31', target: 'Europe/Berlin' };
  const src = path.join(DEV, 'g02-repeating.ics');
  const { out } = await save(src, 'good.csv', S, 'csv');
  const args = ['--tz', S.target, '--from', S.from, '--to', S.to];
  ok(judge(src, out, args).same, 'judge: good copy');
  const lines = fs.readFileSync(out, 'utf8').split('\r\n');
  const broken = {
    'a missing row': lines.filter((l, i) => i !== 5).join('\r\n'),
    'a start an hour off': lines.map((l, i) => (i === 7 ? l.replace(/,(\d\d):(\d\d),/, (m, h, mi) => `,${String((+h + 1) % 24).padStart(2, '0')}:${mi},`) : l)).join('\r\n'),
    'all-day end = DTEND': lines.map((l) => (l.startsWith('Gym day,') ? l.replace(/^Gym day,(\d{4}-\d\d-)(\d\d),,(\d{4}-\d\d-)(\d\d)/, (m, a, b, c, d) => `Gym day,${a}${b},,${c}${String(+d + 1).padStart(2, '0')}`) : l)).join('\r\n'),
    'a row twice': [...lines.slice(0, -1), lines[3], ''].join('\r\n'),
  };
  for (const [what, text] of Object.entries(broken)) {
    assert.notStrictEqual(text, lines.join('\r\n'), 'broken copy differs: ' + what);
    const f = path.join(OUT, 'broken.csv'); fs.writeFileSync(f, text);
    ok(!judge(src, f, args).same, 'judge reports ' + what);
  }
  ok(!judge(src, out, ['--tz', 'Asia/Tokyo', '--from', S.from, '--to', S.to]).same, 'judge reports another zone');
}

// ---------- every made-up file and every public sample, several settings ----------
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const SETS = [
  [{ mode: 'occurrences', from: '1900-01-01', to: '2027-12-31', target: 'America/New_York' }, 'xlsx', []],
  [{ mode: 'occurrences', from: '2026-03-01', to: '2026-11-30', target: 'Asia/Seoul' }, 'csv', []],
  [{ mode: 'occurrences', from: '1900-01-01', to: '2027-12-31', target: 'asis' }, 'csv', []],
  [{ mode: 'events', target: 'UTC' }, 'xlsx', ['--mode', 'events']],
  [{ mode: 'occurrences', from: '2026-01-01', to: '2026-12-31', target: 'Europe/London' }, 'google', ['--layout', 'google']],
];
const tally = { files: 0, copies: 0, rows: 0, rep: [0, 0] };
const sources = [...Object.keys(EXP).filter((f) => !EXP[f].refuse).map((f) => path.join(DEV, f)), ...fs.readdirSync(PUBLIC).filter((f) => f.endsWith('.ics')).sort().map((f) => path.join(PUBLIC, f))];
for (const src of sources) {
  try { await E.readFile(new File([fs.readFileSync(src)], path.basename(src)), { fflate }); } catch (e) { if (e instanceof E.IcsError) continue; throw e; }
  tally.files++;
  for (const [s, kind, extra] of SETS) {
    const { out } = await save(src, `${path.basename(src)}.${s.target}.${kind === 'google' ? 'csv' : kind}`.replace(/\//g, '_'), s, kind);
    const c = judge(src, out, ['--tz', s.target === 'asis' ? 'asis' : s.target, '--from', s.from || '1900-01-01', '--to', s.to || '2100-12-31', ...extra]);
    ok(c.same, `${path.basename(src)} ${JSON.stringify(s)} ${kind}: ${JSON.stringify(c).slice(0, 2000)}`);
    tally.copies++; tally.rows += c.rows_copy; tally.rep[0] += c.repeat_rows_expected; tally.rep[1] += c.repeat_rows_matched;
  }
}
fs.rmSync(DEV, { recursive: true, force: true }); fs.rmSync(OUT, { recursive: true, force: true });
console.log(`icalendar: ${n} checks; ${tally.files} calendar files x ${SETS.length} settings = ${tally.copies} copies, ${tally.rows} rows, the same as check.py (repeating-event rows ${tally.rep[1]}/${tally.rep[0]}); the judge reported 5 of 5 broken copies`);
