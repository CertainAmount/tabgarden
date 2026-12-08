// VCS to ICS engine (src/vcs-read.js) in Node: the examples of vCalendar 1.0 and RFC 5545 as unit cases; the judge
// (research/vcs-to-ics/check.py, a separate reader in Python) first given broken files that it must report, then
// every made-up test file (research/vcs-to-ics/make_samples.py) and the public samples (fixtures/public-samples/vcs)
// converted and judged; the engine changed in one expression each (research/vcs-to-ics/mutate.mjs), each change
// caught; the limits at their values; every kind of note the engine makes seen in a case; and the time of hostile
// inputs growing with their size, not faster (tests/timing.mjs linear()).
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const E = await import(path.join(ROOT, 'src/vcs-read.js'));
const RES = path.join(ROOT, 'research/vcs-to-ics');
const PUBLIC = path.join(ROOT, '../fixtures/public-samples/vcs');
const { convertSamples } = await import(path.join(RES, 'measure.mjs'));
const { engineMutations, runMutation } = await import(path.join(RES, 'mutate.mjs'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const enc = new TextEncoder(), dec = new TextDecoder();
const SEEN = new Set();
const NOW = new Date(Date.UTC(2026, 11, 8));
// a .vcs from lines (CR LF), converted: { f, c, text, w, back }
function conv(lines, { charset, nl = '\r\n', name = 't.vcs' } = {}) {
  const f = E.readVcs(enc.encode(lines.join(nl) + nl), name);
  const c = E.convertFile(f, { charset, now: NOW });
  for (const x of c.notes) SEEN.add(x.code);
  const w = E.write([c]);
  const text = dec.decode(Buffer.concat(w.chunks.map((x) => Buffer.from(x))));
  return { f, c, w, text, back: E.readBack(w.chunks) };
}
const cal = (...body) => ['BEGIN:VCALENDAR', 'VERSION:1.0', ...body, 'END:VCALENDAR'];
const ev = (...lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'];
const codes = (c) => c.notes.map((x) => x.code + (x.why ? ':' + x.why : ''));
const unfold = (t) => t.replace(/\r\n /g, '');

// ---------- vCalendar 1.0 examples ----------
{ // 2.1.3: quoted-printable with soft line breaks and =0D=0A; folding keeps the space
  const r = conv(cal(...ev('DTSTART:19960415T083000Z', 'DESCRIPTION;ENCODING=QUOTED-PRINTABLE:Project XYZ Final Review=0D=0A=', 'Conference Room - 3B=0D=0A=', 'Come Prepared.', 'SUMMARY:A long', '  title')));
  ok(unfold(r.text).includes('DESCRIPTION:Project XYZ Final Review\\nConference Room - 3B\\nCome Prepared.'), 'QP with soft breaks: ' + r.text);
  ok(unfold(r.text).includes('SUMMARY:A long  title'), 'folding keeps the space (2.1.3)');
  ok(E.sameAsWritten(r.w, r.back), 'read back the same');
}
{ // 2.1.4: a bare QUOTED-PRINTABLE parameter; CHARSET on a value
  const r = conv(cal(...ev('DTSTART:20240101T000000Z', 'SUMMARY;QUOTED-PRINTABLE;CHARSET=UTF-8:=ED=95=9C', 'LOCATION;CHARSET=ISO-8859-8:' + 'à')));
  ok(r.text.includes('SUMMARY:한'), 'bare QP and CHARSET=UTF-8');
}
{ // the rule examples of 2.1.11, with their meaning in RFC 5545
  const rule = (r, s) => E.convertRule(r, E.parseVDate(s));
  eq(rule('D1 #10', '19940705T090000').rrule, 'FREQ=DAILY;COUNT=10', 'D1 #10');
  eq(rule('D1 19941224T000000Z', '19940705T090000Z').rrule, 'FREQ=DAILY;UNTIL=19941224T000000Z', 'D1 until');
  eq(rule('D2 #0', '19940705T090000').rrule, 'FREQ=DAILY;INTERVAL=2', 'D2 #0: forever');
  eq(rule('W2 TU TH #4', '19940705T090000'), { rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;UNTIL=19940821T235959', changes: ['countPeriods'], offRule: false }, 'W2 TU TH #4: 8 occurrences, as the end of the fourth period');
  eq(rule('MP1 1+ FR #10', '19940701T090000').rrule, 'FREQ=MONTHLY;BYDAY=1FR;COUNT=10', 'MP1 1+ FR #10');
  eq(rule('MP2 1+ SU 1- SU #10', '19940703T090000').rrule, 'FREQ=MONTHLY;INTERVAL=2;BYDAY=1SU,-1SU;UNTIL=19960131T235959', 'MP2 1+ SU 1- SU #10');
  eq(rule('MP6 2+ MO TU WE TH FR #10', '19940711T090000').rrule, 'FREQ=MONTHLY;INTERVAL=6;BYDAY=2MO,2TU,2WE,2TH,2FR;UNTIL=19990131T235959', 'MP6 2+ MO TU WE TH FR #10');
  eq(rule('MP1 #3', '19940720T090000').rrule, 'FREQ=MONTHLY;BYDAY=3WE;COUNT=3', 'MP1 #3 from the third Wednesday (2.1.11.7)');
  eq(rule('MD1 2- #5', '19960830').rrule, 'FREQ=MONTHLY;BYMONTHDAY=-2;COUNT=5', 'MD1 2- #5');
  eq(rule('MD1 1 LD #10', '19940701').rrule, 'FREQ=MONTHLY;BYMONTHDAY=1,-1;UNTIL=19950430', 'MD1 1 LD #10, a date start');
  eq(rule('YM1 6 7 #10', '19940610T090000').rrule, 'FREQ=YEARLY;BYMONTH=6,7;UNTIL=20031231T235959', 'YM1 6 7 #10');
  eq(rule('YD3 1 100 200 #10', '19940101T090000').rrule, 'FREQ=YEARLY;INTERVAL=3;BYYEARDAY=1,100,200;UNTIL=20211231T235959', 'YD3 1 100 200 #10');
  eq(rule('D4', '19940705T090000'), { rrule: 'FREQ=DAILY;INTERVAL=4;COUNT=2', changes: ['count2'], offRule: false }, 'D4 is D4 #2 (2.1.11.7)');
  eq(rule('W1 MO TH #5', '19940701T090000').offRule, true, 'a start that is not on its rule (2.1.11.7)');
  eq(rule('W1 MO 19941224T000000Z', '19940704T090000').changes, ['untilDropZ'], 'UTC end date on a local start');
  eq(rule('W1 MO 19941224', '19940704T090000Z'), { rrule: 'FREQ=WEEKLY;BYDAY=MO;UNTIL=19941224T235959Z', changes: ['untilDayEnd'], offRule: false }, 'an end date alone');
  eq(rule('MD1 2 15 #10 19940901T000000', '19940702T090000').rrule, 'FREQ=MONTHLY;BYMONTHDAY=2,15;UNTIL=19940901T000000', 'both: the end date first');
  eq(rule('D1 #10 19990101T000000', '19940705T090000').rrule, 'FREQ=DAILY;COUNT=10', 'both: the count first');
  eq(rule('YM1 6 #8000', '19940610T090000').rrule, 'FREQ=YEARLY;BYMONTH=6;COUNT=8000', 'a long count of one date a period, to 9993');
  eq(rule('YM1 6 #9000', '19940610T090000'), { why: 'ruleRange', token: '#9000' }, 'one date a period past the year 9999: not carried');
  eq(rule('YM1 6 7 #9000', '19940610T090000'), { why: 'ruleRange', token: '#9000' }, 'periods past the year 9999: not carried');
  eq(rule('W1 MO TU #99999999999', '20240101T090000'), { why: 'ruleRange', token: '#99999999999' }, 'a count too large for a date: not carried (no UNTIL=0NaN)');
  eq(rule('W1 MO TU #99999999999 20240301T000000', '20240101T090000').rrule, 'FREQ=WEEKLY;BYDAY=MO,TU;UNTIL=20240301T000000', 'a count too large with an end date: the end date');
  // one date a period too (2026-12-08 review 2): a count past the year 9999 or past a safe integer is not carried
  eq(rule('D1 #99999999999', '20240101T100000'), { why: 'ruleRange', token: '#99999999999' }, 'D1 #99999999999: not carried (was COUNT without a note)');
  eq(rule('D1 #99999999999999999999999', '20240101T100000'), { why: 'ruleRange', token: '#99999999999999999999999' }, 'a count past a safe integer: not carried (was COUNT=1e+23)');
  eq(rule('D1 #3', '99991229T100000').rrule, 'FREQ=DAILY;COUNT=3', 'the third date on 9999-12-31: carried');
  eq(rule('D1 #4', '99991229T100000'), { why: 'ruleRange', token: '#4' }, 'the fourth date in the year 10000: not carried');
  eq(rule('MD1 31 #2', '99991031').rrule, 'FREQ=MONTHLY;BYMONTHDAY=31;COUNT=2', 'October and December 31, 9999: carried (November has no 31st)');
  eq(rule('MD1 31 #3', '99991031'), { why: 'ruleRange', token: '#3' }, 'a third 31st past 9999: not carried');
  {
    const r = conv(cal(...ev('DTSTART:20240101T100000', 'SUMMARY:far', 'RRULE:D1 #99999999999999999999999'), ...ev('DTSTART:20240102T100000', 'SUMMARY:near', 'RRULE:D1 #3')));
    ok(codes(r.c).includes('repeat:ruleRange') && !/e\+|NaN/.test(r.text) && r.text.includes('FREQ=DAILY;COUNT=3') && (r.text.match(/^RRULE:/gm) || []).length === 1, 'the far one saved without its repeats and said, the other kept: ' + r.text);
    eq([r.w.events, E.sameAsWritten(r.w, r.back)], [2, true], 'both events written, read back the same');
  }
  // 2.1.11.7: a date a month lacks "does not generate an event and thus does not count against the duration"
  eq(rule('MD1 31 #3', '20240131').rrule, 'FREQ=MONTHLY;BYMONTHDAY=31;COUNT=3', 'MD1 31 #3: COUNT, the 31sts of January, March and May');
  eq(rule('MP1 5+ FR #3', '20240329T090000').rrule, 'FREQ=MONTHLY;BYDAY=5FR;COUNT=3', 'MP1 5+ FR #3: COUNT, three fifth Fridays');
  eq(rule('YD1 366 #2', '20241231').rrule, 'FREQ=YEARLY;BYYEARDAY=366;COUNT=2', 'YD1 366 #2: COUNT');
  eq(rule('MD1 31 #3 20240401', '20240131').rrule, 'FREQ=MONTHLY;BYMONTHDAY=31;UNTIL=20240401', 'one date a period, the end date before the third: UNTIL');
  eq(rule('MD1 31 #3 20240601', '20240131').rrule, 'FREQ=MONTHLY;BYMONTHDAY=31;COUNT=3', 'one date a period, the third (May 31) before the end date: COUNT');
  // several dates a period: periods, a period with none of its dates not counted
  eq(rule('MD1 30 31 #3', '20240130').rrule, 'FREQ=MONTHLY;BYMONTHDAY=30,31;UNTIL=20240430', 'MD1 30 31 #3: January, March, April (February has neither)');
  eq(rule('MD1 15 31 #3', '20240115').rrule, 'FREQ=MONTHLY;BYMONTHDAY=15,31;UNTIL=20240331', 'MD1 15 31 #3: February counts (it has the 15th)');
  eq(rule('W2 SU MO #2', '20240107T090000').changes, ['weekMonday', 'countPeriods'], 'Sunday among several weekdays with a count: weeks from Monday, said');
  eq(rule('W1 SU MO', '20240107T090000').changes.includes('weekMonday'), false, 'every week, no count: the start of a week does not matter');
  eq(rule('D1 20231231T000000', '20240101T090000').changes, ['untilBefore'], 'an end date before the start, said');
  eq(rule('D1 #3', '00500301T090000').rrule, 'FREQ=DAILY;COUNT=3', 'a start in the year 50');
  eq(rule('W1 TU TH #2', '00500301T090000').rrule, 'FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=00500313T235959', 'the end of the second week in the year 50, not 1950');
  eq(rule('M30 #4', '19940705T090000').why, 'ruleMinutes', 'minutes (section 6)');
  eq(rule('D2 1200 1600 #5', '19940705T090000').why, 'ruleExtended', 'times of day (section 6)');
  eq(rule('W1 0100$ 0200 #4', '19940705T090000').why, 'ruleExtended', '$ (section 6)');
  eq(rule('MP1 #3 W1 #3', '19940705T090000').why, 'ruleExtended', 'rules in a row (section 6)');
  eq(rule('W0 #3', '19940705T090000').why, 'ruleInterval', 'interval 0');
  eq([rule('D1001 #3', '19940705T090000').why, rule('D1000 #3', '19940705T090000').rrule], ['ruleInterval', 'FREQ=DAILY;INTERVAL=1000;COUNT=3'], 'interval over 1,000 not carried, 1,000 carried');
  eq(rule('', '19940705T090000').why, 'ruleEmpty', 'empty');
  eq(rule('Q1 #3', '19940705T090000').why, 'ruleGrammar', 'not a rule');
  eq(rule('W1 XX #3', '19940705T090000').why, 'ruleGrammar', 'not a weekday');
}
{ // the four alarms of 2.3.3, 2.3.9, 2.3.16, 2.3.19 on a local start: relative triggers; PALARM listed
  const r = conv(cal(...ev('DTSTART:19960415T235959', 'SUMMARY:Taxes', 'AALARM;TYPE=WAVE;VALUE=URL:19960415T235959; ; ; file:///mmedia/taps.wav',
    'DALARM:19960415T235000;PT5M;2;Your Taxes Are Due !!!', 'MALARM:19960416T000000;PT1H;24;IRS@us.gov;The Check Is In The Mail!', 'PALARM;VALUE=URL:19960415T235000;PT5M;2;file:///myapps/shockme.exe')));
  const t = unfold(r.text);
  ok(t.includes('ACTION:AUDIO\r\nATTACH:file:///mmedia/taps.wav\r\nTRIGGER:PT0S\r\nEND:VALARM'), 'audio alarm at the start');
  ok(t.includes('ACTION:DISPLAY\r\nDESCRIPTION:Your Taxes Are Due !!!\r\nTRIGGER:-PT9M59S\r\nDURATION:PT5M\r\nREPEAT:2'), 'display alarm before the start, snooze and repeat');
  ok(t.includes('ACTION:EMAIL\r\nSUMMARY:The Check Is In The Mail!\r\nDESCRIPTION:The Check Is In The Mail!\r\nATTENDEE:mailto:IRS@us.gov\r\nTRIGGER:PT1S\r\nDURATION:PT1H\r\nREPEAT:24'), 'mail alarm with the three fields RFC 5545 requires');
  ok(!/PROCEDURE|shockme/.test(t) && codes(r.c).includes('alarm:procedure'), 'PALARM left out and listed');
  eq([r.w.alarms, r.back.alarms], [3, 3], 'three alarms written and read back');
}
{ // alarms in UTC: absolute triggers; a local alarm on a UTC start is left out; a to-do without a start: from DUE
  const r = conv(cal(...ev('DTSTART:20240101T100000Z', 'DALARM:20240101T095000Z;;;Soon', 'DALARM:20240101T095000;;;Local'), 'BEGIN:VTODO', 'DUE:20240102T100000', 'DALARM:20240102T090000;;;Due', 'END:VTODO'));
  ok(r.text.includes('TRIGGER;VALUE=DATE-TIME:20240101T095000Z'), 'absolute trigger in UTC (3.8.6.3)');
  ok(codes(r.c).includes('alarm:form'), 'a local alarm on a UTC start listed');
  ok(r.text.includes('TRIGGER;RELATED=END:-PT1H'), 'a to-do without a start: before its DUE');
}
{ // dates: offsets to UTC, extended form, a date; end rules
  const r = conv(cal(...ev('DTSTART:2024-04-01T09:00:00+09:00', 'DTEND:20240401T010000Z'), ...ev('DTSTART:20240402', 'DTEND:20240403'), ...ev('DTSTART:20240403T100000', 'DTEND:20240403T090000'), ...ev('DTSTART:20240404T100000', 'DTEND:20240404T110000Z')));
  ok(r.text.includes('DTSTART:20240401T000000Z\r\nDTEND:20240401T010000Z'), 'an offset turned into UTC');
  ok(r.text.includes('DTSTART;VALUE=DATE:20240402\r\nDTEND;VALUE=DATE:20240403'), 'dates with VALUE=DATE');
  ok(codes(r.c).includes('endBefore') && codes(r.c).includes('endForm') && codes(r.c).includes('offset'), 'end before and end of another form listed');
}
{ // RFC 5545 3.1: lines of 75 octets at most, a fold not inside a UTF-8 letter
  const r = conv(cal(...ev('DTSTART:20240101T000000Z', 'SUMMARY;CHARSET=UTF-8:' + '가'.repeat(80))));
  ok(r.text.split('\r\n').every((l) => enc.encode(l).length <= 75), 'every line 75 octets or less');
  ok(!r.text.includes('�') && unfold(r.text).includes('가'.repeat(80)), 'folded between letters');
}
{ // text: ; and , escaped, \; of 1.0 read as ;, a CN with a quotation mark (RFC 6868)
  const r = conv(cal(...ev('DTSTART:20240101T000000Z', 'SUMMARY:Plan A\\; plan B, then C', 'ATTENDEE;STATUS=CONFIRMED:"Desk" Front <desk@example.org>', 'CATEGORIES:A;B')));
  ok(r.text.includes('SUMMARY:Plan A\\; plan B\\, then C'), 'escaped text');
  ok(unfold(r.text).includes('ATTENDEE;CN="^\'Desk^\' Front":mailto:desk@example.org') && codes(r.c).includes('attendeeParam'), 'attendee, a quotation mark in its name (RFC 6868), STATUS=CONFIRMED listed: ' + r.text);
  const q = conv(cal(...ev('DTSTART:20240101T000000Z', 'ATTENDEE;STATUS=ACCEPTED;RSVP=YES:"Desk, Front" <desk@example.org>')));
  ok(unfold(q.text).includes('ATTENDEE;CN="Desk, Front";PARTSTAT=ACCEPTED;RSVP=TRUE:mailto:desk@example.org'), 'a quoted name: ' + q.text);
  ok(r.text.includes('CATEGORIES:A,B'), 'categories');
}
{ // to-dos and their fields
  const r = conv(cal('BEGIN:VTODO', 'SUMMARY:Pay', 'DUE:20240201', 'STATUS:NEEDS ACTION', 'PRIORITY:1', 'COMPLETED:20240130T100000Z', 'DCREATED:20240101T000000Z', 'END:VTODO'));
  ok(r.text.includes('DUE;VALUE=DATE:20240201') && r.text.includes('STATUS:NEEDS-ACTION') && r.text.includes('PRIORITY:1') && r.text.includes('COMPLETED:20240130T100000Z') && r.text.includes('CREATED:20240101T000000Z'), 'to-do fields: ' + r.text);
  eq([r.w.todos, r.back.todos], [1, 1], 'one to-do');
}
{ // files the page refuses, in words
  const refused = (b, name = 'x.vcs') => { try { E.readVcs(b, name); return null; } catch (e) { return e instanceof E.VcsError ? e.code : 'thrown: ' + e; } };
  eq(refused(new Uint8Array(0)), 'empty', 'empty');
  eq(refused(enc.encode('BEGIN:VCARD\r\nVERSION:2.1\r\nFN:A\r\nEND:VCARD\r\n')), 'vcard', 'a vCard');
  eq(refused(enc.encode('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n')), 'ical2', 'already 2.0');
  eq(refused(enc.encode('BEGIN:VCALENDAR\r\nVERSION:3.5\r\nEND:VCALENDAR\r\n')), 'version', 'another version');
  eq(refused(enc.encode('hello\r\n')), 'notCal', 'not a calendar');
  eq(refused(new Uint8Array(E.MAX_BYTES + 1)), 'big', 'one byte over the file limit, at its value');
  ok(refused(new Uint8Array(E.MAX_BYTES).fill(0x20)) !== 'big', 'at the file limit: read');
  const many = enc.encode(['BEGIN:VCALENDAR', 'VERSION:1.0', ...Array.from({ length: E.MAX_ITEMS + 1 }, () => 'BEGIN:VEVENT\r\nEND:VEVENT'), 'END:VCALENDAR', ''].join('\r\n'));
  eq(refused(many), 'items', 'one item over the limit, at its value');
}
{ // a field over MAX_LINE and an attachment over MAX_ATTACH, at their values
  const long = 'x'.repeat(E.MAX_LINE + 1);
  const r = conv(cal(...ev('DTSTART:20240101T000000Z', 'SUMMARY:ok', 'DESCRIPTION:' + long)));
  ok(codes(r.c).includes('long') && !r.text.includes('xxxxxxxx'), 'a field over 16 MiB left out and listed');
  const b64 = 'QUFB'.repeat(E.MAX_ATTACH / 4 + 1);
  const a = conv(cal(...ev('DTSTART:20240101T000000Z', 'ATTACH;ENCODING=BASE64:' + b64, '', 'AALARM;ENCODING=BASE64:20240101T000000Z;;;' + b64, '')));
  ok(codes(a.c).includes('attach:big') && codes(a.c).includes('alarmSound:big') && a.w.alarms === 1, 'an attachment and a sound over 4 MiB left out, the alarm kept');
}
{ // many calendars in one file: one note per kind with the count and the first lines, not one for each calendar
  const many = [];
  for (let k = 0; k < 7; k++) many.push('BEGIN:VCALENDAR', ...ev('DTSTART:20240101T000000Z'));
  many.push('BEGIN:VCALENDAR', 'VERSION:2.0', ...ev('DTSTART:20240101T000000Z'), 'END:VCALENDAR', 'BEGIN:VCALENDAR', 'VERSION:2.0', 'END:VCALENDAR');
  const r = conv(many);
  const of = (code) => r.f.notes.filter((x) => x.code === code);
  eq(of('noCalEnd').map((x) => [x.n, x.lines]), [[7, [1, 5, 9, 13, 17]]], 'calendars without END: one note, 7, the first 5 lines (4 lines each)');
  eq(of('noVersion').map((x) => x.n), [7], 'calendars without VERSION: one note');
  eq(of('ical2Part').map((x) => [x.n, x.items]), [[2, 1]], 'iCalendar 2.0 parts: one note, 2 calendars, 1 item in them');
  eq(r.w.events, 7, 'the 7 events of the vCalendar parts converted');
}
{ // 2026-12-08 review: notes of the rule changes, an end equal to a date start, many lines and notes in one item
  const r = conv(cal(...ev('DTSTART:20240107T090000', 'RRULE:W2 SU MO #2'), ...ev('DTSTART:20240101T090000', 'RRULE:D1 20231231T000000'), ...ev('DTSTART:20240101', 'DTEND:20240101'), ...ev('DTSTART:20240101T090000', 'DTEND:20240101T090000'), ...ev('DTSTART:20240101T090000', 'RRULE:YM1 6 7 #9000')));
  for (const c of ['weekMonday', 'untilBefore', 'endSameDate', 'endSame', 'repeat:ruleRange']) ok(codes(r.c).includes(c), 'note ' + c + ': ' + codes(r.c));
  ok(!r.text.includes('NaN') && E.sameAsWritten(r.w, r.back), 'no NaN in the new file, read back the same');
  // 300,000 fields in one event: no spread of a long array (it overflowed the stack), the lines counted
  const big = ['BEGIN:VCALENDAR', 'VERSION:1.0', 'BEGIN:VEVENT', 'DTSTART:20240101T090000']; for (let i = 0; i < 300000; i++) big.push('X-A:' + i); big.push('END:VEVENT', 'END:VCALENDAR');
  const many = conv(big);
  eq([many.w.events, many.c.counts.lines], [1, 300005], 'an event of 300,000 fields converted');
  // notes of one kind: the first NOTE_KEEP kept, the others counted
  eq([many.c.notes.filter((n) => n.code === 'xKept').length, many.c.more['xKept|']], [E.NOTE_KEEP, 300000 - E.NOTE_KEEP], 'notes kept and counted');
  // the lines of the new files: over the limit (set lower here), the file is refused with the limit
  const f = E.readVcs(enc.encode(cal(...ev('DTSTART:20240101T090000', ...Array.from({ length: 20 }, () => 'DALARM:20240101T080000;PT5M;2;Wake'))).join('\r\n') + '\r\n'), 'al.vcs');
  let code = ''; try { E.convertFile(f, { now: NOW, maxLines: 100 }); } catch (e) { code = e instanceof E.VcsError ? e.code + ':' + e.info.limit : String(e); }
  eq(code, 'lines:100', 'over the line limit: refused, with the limit');
  eq(E.convertFile(f, { now: NOW, maxLines: 200 }).counts.lines, 145, 'under it: converted (5 lines of the event and 20 alarms of 7)');
  eq(E.MAX_LINES, 1000000, 'the line limit');
}
{ // three cases the 2026-12-08 review's own mutations passed: lower-case quoted-printable, a base64 ATTACH, a UTF-8 BOM
  const r = conv(cal(...ev('DTSTART:20240101T090000', 'SUMMARY;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:caf=c3=a9', 'ATTACH;ENCODING=BASE64:QUFB', '')));
  ok(r.text.includes('SUMMARY:café'), 'lower-case hexadecimal in quoted-printable decoded: ' + r.text);
  ok(r.text.includes('ATTACH;ENCODING=BASE64;VALUE=BINARY:QUFB') && !codes(r.c).some((c) => /^(attach|b64Bad)/.test(c)), 'a base64 attachment carried, without a note');
  const bom = E.readVcs(new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode(cal(...ev('DTSTART:20240101T090000', 'SUMMARY:x')).join('\r\n') + '\r\n')]), 'bom.vcs');
  eq([bom.calendars.length, bom.notes.map((n) => n.code)], [1, []], 'a UTF-8 BOM: the first line read as BEGIN:VCALENDAR, no note');
}
{ // the rest of the notes: the cases that make them
  conv(cal('TZ:-05', 'DAYLIGHT:TRUE;-04;19960407T025959;19961027T010000;EST;EDT', 'GEO:37.24;-17.87', 'X-CAL:1', ...ev('DTSTART:20240101T000000', 'DTEND:20240102T000000', 'UID:a', 'X-ONE:1', 'RNUM:3', 'GEO:1;2', 'MADEUP:1', 'SUMMARY:a', 'SUMMARY:b', 'STATUS:SENT', 'PRIORITY:12', 'TRANSP:5', 'CLASS:ODD', 'COMPLETED:20240101T000000Z', 'LAST-MODIFIED:20240101T000000', 'DUE:20240101T000000', 'RRULE:W1 #2', 'EXRULE:W2', 'BEGIN:VALARM', 'END:VALARM'),
    ...ev('DTSTART:20240101T000000', 'UID:a', 'ATTENDEE:Front Desk', 'ATTENDEE;ROLE=OWNER:desk@example.org', 'ATTACH;VALUE=CONTENT-ID:<part1@example.org>', 'ATTACH:just words', 'URL:not a link', 'SEQUENCE:x', 'AALARM;VALUE=CONTENT-ID:20240101T000000;;;<p@example.org>', 'DALARM:20240101T000000;PT5M;x;Text', 'DALARM:2024XX;;;T', 'DALARM:20240101;;;T', 'MALARM:20240101T000000;;;desk@example.org;', 'AALARM;ENCODING=BASE64:20240101T000000;;;@@@@', '', 'RRULE:W1 MO #2', 'EXDATE:20240108T000000Z'),
    ...ev('DTSTART:20240101T000000', 'RRULE:W1 #2', 'RDATE:2024-99'), ...ev('DTSTART:20240101T000000', 'SUMMARY;ENCODING=QUOTED-PRINTABLE:=ZZ', 'DESCRIPTION;ENCODING=BASE64:@@@', '', 'LOCATION;CHARSET=X-NONE:a', 'RESOURCES;CHARSET=SHIFT_JIS:ÿ')),
    'stray: no colon', 'END:VEVENT');
  conv(['BEGIN:VCALENDAR', ...ev('DTSTART:20240101T000000', 'BEGIN:VTODO'), 'BEGIN:VJOURNAL', 'END:VJOURNAL', 'BEGIN:VEVENT', 'DTSTART:x', 'END:VEVENT']);
  conv(['outside: a', 'BEGIN:VCARD', 'END:VCARD', ...cal(...ev('DTSTART:20240101T000000')), 'BEGIN:VCALENDAR', 'VERSION:2.0', 'END:VCALENDAR', 'BEGIN:VCALENDAR', 'VERSION:3.0', 'END:VCALENDAR']);
  const more = conv(cal('BEGIN:VJOURNAL', 'END:VJOURNAL', ...ev('DTSTART:20240101', 'DTEND:2024XX', 'RRULE:W1 20240301T000000'), ...ev('DTSTART:20240101T000000Z', 'RRULE:W1 20240301T000000')));
  ok(['calPart', 'badDate', 'untilDate', 'untilAddZ'].every((c) => codes(more.c).includes(c)), 'a journal, an end that is not a date, end dates of other forms: ' + codes(more.c));
  const t16 = cal(...ev('DTSTART:20240101T000000', 'SUMMARY:wide')).join('\r\n') + '\r\n';
  const u16 = new Uint8Array(2 + t16.length * 2); u16[0] = 0xff; u16[1] = 0xfe; for (let i = 0; i < t16.length; i++) { u16[2 + 2 * i] = t16.charCodeAt(i) & 255; u16[3 + 2 * i] = t16.charCodeAt(i) >> 8; }
  const c16 = E.convertFile(E.readVcs(u16, 'w.vcs'), { now: NOW }); for (const x of c16.notes) SEEN.add(x.code);
  ok(c16.items.length === 1 && codes(c16).includes('utf16'), 'a UTF-16 file');
}

// ---------- the judge: broken new files it must report ----------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-vcs-'));
const judge = (vcs, ics) => {
  const a = path.join(tmp, 'j.vcs'), b = path.join(tmp, 'j.ics');
  fs.writeFileSync(a, vcs); fs.writeFileSync(b, ics);
  const p = spawnSync('python3', ['-I', path.join(RES, 'check.py'), a, b], { encoding: 'utf8' });
  return JSON.parse(p.stdout).wrong;
};
{
  const vcs = cal(...ev('DTSTART:20240101T090000', 'DTEND:20240101T100000', 'SUMMARY:A, b', 'RRULE:W1 #3', 'DALARM:20240101T085000;;;Soon')).join('\r\n') + '\r\n';
  const good = E.write([E.convertFile(E.readVcs(enc.encode(vcs), 'j.vcs'), { now: NOW })]);
  const ics = dec.decode(Buffer.concat(good.chunks.map((x) => Buffer.from(x))));
  eq(judge(vcs, ics), [], 'the judge passes the page\'s file');
  { // counts past the year 9999 or past a safe integer, left out by the page: the judge does not count them wrong
    const far = cal(...ev('DTSTART:20240101T100000', 'SUMMARY:far', 'RRULE:D1 #99999999999'), ...ev('DTSTART:20240101T100000', 'SUMMARY:farther', 'RRULE:D1 #99999999999999999999999'), ...ev('DTSTART:99991229T100000', 'SUMMARY:edge', 'RRULE:D1 #4')).join('\r\n') + '\r\n';
    const w = E.write([E.convertFile(E.readVcs(enc.encode(far), 'j.vcs'), { now: NOW })]);
    eq(judge(far, dec.decode(Buffer.concat(w.chunks.map((x) => Buffer.from(x))))), [], 'the judge passes rules left out for a count past 9999');
  }
  const broken = [
    ['LF line ends', ics.replace(/\r\n/g, '\n'), /not CRLF/],
    ['a long line', ics.replace('SUMMARY:A\\, b', 'SUMMARY:' + 'x'.repeat(90)), /octets/],
    ['another title', ics.replace('SUMMARY:A\\, b', 'SUMMARY:A\\, c'), /texts:/],
    ['a comma not escaped', ics.replace('SUMMARY:A\\, b', 'SUMMARY:A, b'), /not escaped/],
    ['another start', ics.replace('DTSTART:20240101T090000', 'DTSTART:20240101T080000'), /starts:/],
    ['no end', ics.replace('DTEND:20240101T100000\r\n', ''), /ends:/],
    ['no UID', ics.replace(/UID:[^\r]*\r\n/, ''), /UID not once/],
    ['an alarm 10 minutes late', ics.replace('TRIGGER:-PT10M', 'TRIGGER:PT10M'), /alarms:/],
    ['another rule', ics.replace('FREQ=WEEKLY;COUNT=3', 'FREQ=WEEKLY;COUNT=4'), /repeats:/],
    ['COUNT and UNTIL', ics.replace('FREQ=WEEKLY;COUNT=3', 'FREQ=WEEKLY;COUNT=3;UNTIL=20240301T000000'), /COUNT and UNTIL/],
    ['an item left out', ics.replace(/BEGIN:VEVENT[\s\S]*END:VEVENT\r\n/, ''), /items:/],
  ];
  for (const [name, text, re] of broken) { const w = judge(vcs, text); ok(w.some((x) => re.test(x)), `the judge reports ${name}: ${JSON.stringify(w)}`); }
}

// ---------- every made-up file and public sample, converted and judged ----------
const samples = path.join(tmp, 'samples');
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), samples], { stdio: 'ignore' });
const rows = [...await convertSamples(samples, path.join(tmp, 'out')), ...await convertSamples(PUBLIC, path.join(tmp, 'pub'))];
for (const r of rows) {
  if (r.refused) continue;
  eq([r.file, r.check_py_wrong, r.check_py_first], [r.file, 0, ''], `check.py on ${r.file}`);
  eq([r.file, r.read_back_same], [r.file, true], `read back the same: ${r.file}`);
}
eq(rows.filter((r) => r.refused).map((r) => `${r.file}:${r.refused}`), ['v08-ical2.vcs:ical2', 'v09-contacts.vcs:vcard', 'v10-empty.vcs:empty'], 'refused files');
eq(rows.filter((r) => !r.refused).length, 15, 'converted files');
for (const f of fs.readdirSync(samples).filter((x) => x.endsWith('.vcs'))) {
  try { const c = E.convertFile(E.readVcs(new Uint8Array(fs.readFileSync(path.join(samples, f))), f), { charset: f.includes('euckr') ? 'euc-kr' : undefined }); for (const x of c.notes) SEEN.add(x.code); } catch { /* refused above */ }
}

// ---------- every kind of note the engine makes, seen in a case above ----------
{
  const src = fs.readFileSync(path.join(ROOT, 'src/vcs-read.js'), 'utf8');
  const made = [...new Set([...src.matchAll(/code: '([A-Za-z0-9]+)'/g)].map((m) => m[1]))];
  const page = fs.readFileSync(path.join(ROOT, 'src/tools/vcs-to-ics.js'), 'utf8');
  const errors = new Set(['empty', 'big', 'vcard', 'notCal', 'ical2', 'version', 'items', 'outBig', 'uidTwice']);
  for (const c of made) ok(page.includes(`${c}: [`) || errors.has(c), `the page has a sentence for the note ${c}`);
  const unseen = made.filter((c) => !SEEN.has(c) && !errors.has(c));
  eq(unseen, [], 'every note made in a case');
}
{ // UIDs twice in one new file
  const a = conv(cal(...ev('DTSTART:20240101T000000', 'UID:same'), ...ev('DTSTART:20240102T000000', 'UID:same')));
  eq(E.uidNotes([a.c]).map((x) => x.code), ['uidTwice'], 'a UID twice said');
}

// ---------- the engine changed in one expression each: caught ----------
{
  const missed = [];
  for (const m of engineMutations) {
    const r = await runMutation(m, samples);
    ok(r.changed, `mutation ${m[0]}: its text is in src/vcs-read.js`);
    if (!r.caught) missed.push(m[0]);
  }
  eq(missed, [], 'every mutation caught by check.py or the read-back');
}

// ---------- hostile inputs: time grows with the size ----------
const { linear: timeRatio } = await import(path.join(ROOT, 'tests/timing.mjs'));
const said = [];
{
  const vcs = (lines) => enc.encode(['BEGIN:VCALENDAR', 'VERSION:1.0', ...lines, 'END:VCALENDAR'].join('\r\n') + '\r\n');
  const run = (b) => () => { const f = E.readVcs(b, 'h.vcs'); const c = E.convertFile(f, { now: NOW }); const w = E.write([c]); E.readBack(w.chunks); };
  const cases = [
    ['items without END', (k) => run(vcs(Array.from({ length: k / 10 }, (_, i) => `BEGIN:VEVENT\r\nDTSTART:20240101T000000\r\nUID:${i}`)))],
    ['one line folded many times', (k) => run(vcs(['BEGIN:VEVENT', 'DTSTART:20240101T000000', 'SUMMARY:x', ...Array.from({ length: k }, () => ' y'), 'END:VEVENT']))],
    ['quoted-printable soft breaks', (k) => run(vcs(['BEGIN:VEVENT', 'DTSTART:20240101T000000', 'SUMMARY;ENCODING=QUOTED-PRINTABLE:a=', ...Array.from({ length: k }, () => 'b='), 'c', 'END:VEVENT']))],
    ['parts inside an event', (k) => run(vcs(['BEGIN:VEVENT', 'DTSTART:20240101T000000', ...Array.from({ length: k / 2 }, () => 'BEGIN:VALARM'), 'END:VEVENT']))],
    ['END lines that end nothing', (k) => run(vcs(['BEGIN:VEVENT', 'DTSTART:20240101T000000', ...Array.from({ length: k / 6 }, () => 'END:X'), 'END:VEVENT']))],
    ['the same UID many times', (k) => run(vcs(Array.from({ length: k / 40 }, (_, i) => `BEGIN:VEVENT\r\nDTSTART:20240101T000000\r\nUID:same\r\nSUMMARY:${i}\r\nEND:VEVENT`)))],
    ['many dates in an EXDATE', (k) => run(vcs(['BEGIN:VEVENT', 'DTSTART:20240101T000000', 'RRULE:D1 #0', 'EXDATE:' + Array.from({ length: k / 2 }, () => '20240102T000000').join(';'), 'END:VEVENT']))],
    ['many alarms on one event', (k) => run(vcs(['BEGIN:VEVENT', 'DTSTART:20240101T000000', ...Array.from({ length: k / 30 }, () => 'DALARM:20240101T000000;;;x'), 'END:VEVENT']))],
  ];
  for (const [name, make] of cases) {
    const r = await timeRatio(ok, { name, make, sizes: [100000, 300000], cap: 120000 });
    said.push(`${name} ${r.a.toFixed(0)}/${r.b.toFixed(0)} ms`);
  }
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`vcs-to-ics: ${n} checks passed (${rows.length} files judged, ${engineMutations.length} mutations caught; CPU time of hostile inputs at 100,000 / 300,000: ${said.join(', ')})`);
