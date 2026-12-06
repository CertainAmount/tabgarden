// Merge & Split ICS engine (src/ics-merge.js) in Node: unit cases from RFC 5545, the judge (research/merge-split-ics/
// check.py, a separate reader in Python) first given broken copies that it must report, then every made-up test file
// (research/merge-split-ics/make_samples.py) and every public sample (fixtures/public-samples/ics, the test files of
// ICS to CSV & Excel) merged and split and judged, a round trip (merge, split, merge, split: the same bytes), every
// count of the plan said in a sentence, and the time of hostile inputs growing with their size, not faster.
// With ICALENDAR_LIB=<folder of the icalendar package> the judge also reads every saved file with that library.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const E = await import(path.join(ROOT, 'src/ics-merge.js'));
const fflate = await import(path.join(ROOT, 'node_modules/fflate/esm/index.mjs'));
const RES = path.join(ROOT, 'research/merge-split-ics');
const PUBLIC = path.join(ROOT, '../fixtures/public-samples/ics');
const LIB = process.env.ICALENDAR_LIB || '';
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const enc = new TextEncoder(), dec = new TextDecoder();
const bytes = (lines, nl = '\r\n') => enc.encode(lines.join(nl) + nl);
const cal = (body, head = []) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//t//t//EN', ...head, ...body, 'END:VCALENDAR'];
const read = (lines, name = 't.ics', nl) => E.readIcs(bytes(lines, nl), name);
const text = (p) => E.write(p).map((o) => dec.decode(Buffer.concat(o.chunks.map((c) => Buffer.from(c)))));
const notesOf = (p) => E.viewOf(p).notes.map((x) => x.k);
const NOTES_SEEN = new Set();
const seen = (p) => { for (const k of notesOf(p)) NOTES_SEEN.add(k); return p; };

// ---------- hostile inputs: the processor time grows with the size (tests/timing.mjs linear(): 3 times the input, under
// 5 times the time, the two sizes timed in turn, best of 3) ----------
const { linear: timeRatio } = await import(path.join(ROOT, 'tests/timing.mjs'));
let linear = '', foldsPerByte = '';
{
  const cal = (lines) => enc.encode(['BEGIN:VCALENDAR', ...lines, 'END:VCALENDAR'].join('\r\n') + '\r\n');
  const run = (b, s = { split: { by: 'count', count: 1000 } }) => () => { const f = E.readIcs(b, 'h.ics'); E.write(E.plan([f], { stem: 'h', ...s })); };
  const cases = [
    ['items without END', (k) => run(cal(Array.from({ length: k }, (_, i) => `BEGIN:VEVENT\r\nUID:${i}`)))],
    ['one line folded many times', (k) => run(cal(['BEGIN:VEVENT', 'SUMMARY:x', ...Array.from({ length: k }, () => ' y'), 'END:VEVENT']))],
    ['alarms never ended', (k) => run(cal(['BEGIN:VEVENT', 'UID:a', ...Array.from({ length: k }, () => 'BEGIN:VALARM'), 'END:VEVENT']))],
    ['END lines that end nothing', (k) => run(cal(['BEGIN:VEVENT', 'UID:a', ...Array.from({ length: k }, () => 'END:X'), 'END:VEVENT']))],
    // the judge's input (2026-12-03): parts opened k deep, then k END lines that end none of them (a scan of the open
    // parts for each END was square: 0.8 s, 3.1 s, 12.2 s at 20,000, 40,000, 80,000)
    ['deep parts, then END lines that end none of them', (k) => run(cal(['BEGIN:VEVENT', 'UID:a', ...Array.from({ length: k }, () => 'BEGIN:VALARM'), ...Array.from({ length: k }, () => 'END:FOO'), 'END:VEVENT'])), [20000, 60000]],
    ['the same UID many times', (k) => run(cal(Array.from({ length: k / 4 }, (_, i) => `BEGIN:VEVENT\r\nUID:same\r\nSUMMARY:${i}\r\nEND:VEVENT`)))],
    // the judge's input: one UID and one SEQUENCE many times, newest kept (a list search per item was square)
    ['newest with every version tied', (k) => run(cal(Array.from({ length: k }, (_, i) => `BEGIN:VEVENT\r\nUID:same\r\nSEQUENCE:1\r\nSUMMARY:${i}\r\nEND:VEVENT`)), { dup: 'newest' }), [50000, 150000]],
    ['time zone names on every line', (k) => run(cal(['BEGIN:VEVENT', 'UID:a', ...Array.from({ length: k }, (_, i) => `X-T;TZID="Zone ${i % 50}":20260101T000000`), 'END:VEVENT']))],
  ];
  const out = [];
  for (const [name, make, sizes] of cases) {
    const r = await timeRatio(ok, { name, make, sizes: sizes || [100000, 300000], cap: 120000 });
    out.push(`${name} ${r.a.toFixed(0)}/${r.b.toFixed(0)} ms`);
  }
  linear = out.join(', ');
}

// ---------- RFC 5545 cases ----------
{ // 3.1: a folded line stays folded where it was, an X- field and an alarm stay inside the item; LF becomes CR LF
  const f = read(cal(['BEGIN:VEVENT', 'UID:a', 'SUMMARY:Long', ' er', 'X-ODD;X-P="a:b":v', 'BEGIN:VALARM', 'TRIGGER:-PT5M', 'END:VALARM', 'END:VEVENT']), 'a.ics', '\n');
  const [t] = text(seen(E.plan([f], { stem: 'x' })));
  ok(t.includes('\r\nBEGIN:VEVENT\r\nUID:a\r\nSUMMARY:Long\r\n er\r\nX-ODD;X-P="a:b":v\r\nBEGIN:VALARM\r\nTRIGGER:-PT5M\r\nEND:VALARM\r\nEND:VEVENT\r\n'), 'item as written, CR LF: ' + t);
  ok(t.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:' + E.PRODID + '\r\nCALSCALE:GREGORIAN\r\n') && t.endsWith('END:VCALENDAR\r\n'), 'header and end');
}
{ // a fold inside a UTF-8 letter is kept as it is (the bytes are not decoded and written again)
  const raw = enc.encode('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:k\r\nSUMMARY:가나\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
  const at = raw.indexOf(0xea) + 1;
  const folded = new Uint8Array([...raw.subarray(0, at), 0x0d, 0x0a, 0x20, ...raw.subarray(at)]);
  const o = E.write(E.plan([E.readIcs(folded, 'k.ics')], { stem: 'k' }))[0];
  const out = Buffer.concat(o.chunks.map((c) => Buffer.from(c)));
  ok(out.includes(Buffer.from(folded.subarray(raw.indexOf(0x42, 30), folded.length - 15))), 'the bytes of the item, fold inside a letter kept');
}
{ // 3.6.5: one VTIMEZONE per TZID; the first file's when two differ; the same one written once
  const ny = (from) => ['BEGIN:VTIMEZONE', 'TZID:America/New_York', 'BEGIN:DAYLIGHT', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', `DTSTART:${from}T020000`, `RRULE:FREQ=YEARLY;BYMONTH=${from.startsWith('2007') ? 3 : 4};BYDAY=${from.startsWith('2007') ? '2SU' : '1SU'}`, 'END:DAYLIGHT',
    'BEGIN:STANDARD', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'DTSTART:19671029T020000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD', 'END:VTIMEZONE'];
  const a = read(cal([...ny('19870405'), 'BEGIN:VEVENT', 'UID:1', 'DTSTART;TZID=America/New_York:20260320T090000', 'END:VEVENT']), 'old.ics');
  const b = read(cal([...ny('20070311'), 'BEGIN:VEVENT', 'UID:2', 'DTSTART;TZID=America/New_York:20260320T090000', 'END:VEVENT', 'BEGIN:VEVENT', 'UID:3', 'DTSTART;TZID=America/New_York:20260720T090000', 'END:VEVENT']), 'new.ics');
  const c = read(cal([...ny('19870405'), 'BEGIN:VEVENT', 'UID:4', 'DTSTART;TZID=America/New_York:20260321T090000', 'END:VEVENT']), 'old2.ics');
  const p = seen(E.plan([a, b, c], { stem: 'm' }));
  const [t] = text(p);
  eq(t.split('BEGIN:VTIMEZONE').length - 1, 1, 'one VTIMEZONE');
  ok(t.includes('DTSTART:19870405T020000'), 'the first file\'s definition');
  eq(p.notes.zonesSame, 1, 'the same definition again: counted'); eq(p.notes.zoneConflicts.map((x) => [x.tzid, x.file, x.events, x.moved]), [['America/New_York', 'new.ics', 2, 1]], 'different: March moves, July does not');
  ok(notesOf(p).includes('mxZoneMoved'), 'said');
}
{ // a TZID the file does not define: taken from another file, or defined nowhere (a name the browser knows or not)
  const z = ['BEGIN:VTIMEZONE', 'TZID:Asia/Seoul', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0900', 'TZOFFSETTO:+0900', 'END:STANDARD', 'END:VTIMEZONE'];
  const a = read(cal([...z, 'BEGIN:VEVENT', 'UID:1', 'DTSTART;TZID=Asia/Seoul:20260101T090000', 'END:VEVENT']), 'a.ics');
  const b = read(cal(['BEGIN:VEVENT', 'UID:2', 'DTSTART;TZID=Asia/Seoul:20260102T090000', 'END:VEVENT', 'BEGIN:VEVENT', 'UID:3', 'DTSTART;TZID=Europe/Paris:20260102T090000', 'END:VEVENT', 'BEGIN:VEVENT', 'UID:4', 'DTSTART;TZID=Nowhere/Land:20260102T090000', 'END:VEVENT']), 'b.ics');
  const p = seen(E.plan([a, b], { stem: 'm' }));
  eq([...p.notes.borrowed.values()].map((x) => [x.tzid, x.from, x.n]), [['Asia/Seoul', 'a.ics', 1]], 'borrowed');
  eq([...p.notes.undefinedZones].map(([k, v]) => [k, v.n, v.known]), [['Europe/Paris', 1, true], ['Nowhere/Land', 1, false]], 'defined nowhere');
}
{ // copies: the same UID, RECURRENCE-ID and content (DTSTAMP and the order of the lines apart) -> one; a different
  // content is kept, said; newest: the higher SEQUENCE, then LAST-MODIFIED
  const ev = (...p) => ['BEGIN:VEVENT', ...p, 'END:VEVENT'];
  const a = read(cal([...ev('UID:x', 'DTSTAMP:20260101T000000Z', 'SUMMARY:A', 'DTSTART:20260105T090000Z'), ...ev('UID:x', 'RECURRENCE-ID:20260112T090000Z', 'DTSTART:20260113T090000Z', 'SUMMARY:moved'), ...ev('UID:y', 'SEQUENCE:1', 'SUMMARY:old'), ...ev('UID:z', 'SEQUENCE:2', 'SUMMARY:z2', 'LAST-MODIFIED:20260101T000000Z')]), 'a.ics');
  const b = read(cal([...ev('DTSTART:20260105T090000Z', 'UID:x', 'SUMMARY:A', 'DTSTAMP:20261201T000000Z'), ...ev('UID:x', 'RECURRENCE-ID:20260119T090000Z', 'DTSTART:20260119T100000Z', 'SUMMARY:moved too'), ...ev('UID:y', 'SEQUENCE:2', 'SUMMARY:new'), ...ev('UID:z', 'SEQUENCE:2', 'SUMMARY:z2b', 'LAST-MODIFIED:20260102T000000Z')]), 'b.ics');
  const p = seen(E.plan([a, b], { stem: 'm' }));
  eq([p.notes.copies, p.notes.sameIdKept, p.items.length], [1, 4, 7], 'exact: one copy; y and z kept twice each');
  const q = seen(E.plan([a, b], { dup: 'newest', stem: 'm' }));
  eq([q.notes.copies, q.notes.replaced, q.items.map((x) => x.uid + (x.rid ? '+' : '') + x.seq).join()], [1, 2, 'x0,x+0,x+0,y2,z2'], 'newest: SEQUENCE 2 of y, the later LAST-MODIFIED of z; both changed dates of x');
  eq(q.perFile.map((f) => [f.copies, f.replaced]), [[0, 2], [1, 0]], 'counted per file: a.ics had the older y and z');
}
{ // METHOD: REQUEST merged without METHOD; CANCEL and REPLY left out; all PUBLISH -> PUBLISH
  const ev = ['BEGIN:VEVENT', 'UID:1', 'DTSTART:20260101T090000Z', 'END:VEVENT'];
  const pub = read(cal(ev, ['METHOD:PUBLISH']), 'p.ics'), pub2 = read(cal(ev, ['METHOD:PUBLISH']), 'p2.ics'), req = read(cal(ev, ['METHOD:REQUEST']), 'r.ics'), can = read(cal(ev, ['METHOD:CANCEL']), 'c.ics'), rep = read(cal(ev, ['METHOD:REPLY']), 'y.ics');
  ok(text(E.plan([pub, pub2], { stem: 'm' }))[0].includes('METHOD:PUBLISH\r\n'), 'all PUBLISH');
  const p = seen(E.plan([pub, req, can, rep], { stem: 'm' }));
  ok(!text(p)[0].includes('METHOD:'), 'no METHOD');
  eq(p.notes.methodLeftOut.map((x) => x.method), ['CANCEL', 'REPLY'], 'left out'); eq(p.notes.methodDropped.map((x) => x.method), ['PUBLISH', 'REQUEST'], 'METHOD dropped, said');
  eq(p.perFile.map((f) => f.leftOut), [0, 0, 1, 1], 'left out per file');
}
{ // header: a line every calendar has the same is kept; others are left out and named
  const a = read(cal(['BEGIN:VEVENT', 'UID:1', 'END:VEVENT'], ['X-WR-CALNAME:Work', 'X-WR-TIMEZONE:Asia/Seoul', 'X-PUBLISHED-TTL:PT1H']), 'a.ics');
  const b = read(cal(['BEGIN:VEVENT', 'UID:2', 'END:VEVENT'], ['X-WR-CALNAME:Home', 'X-WR-TIMEZONE:Europe/Paris', 'X-PUBLISHED-TTL:PT1H']), 'b.ics');
  const p = seen(E.plan([a, b], { stem: 'm' }));
  ok(text(p)[0].includes('X-PUBLISHED-TTL:PT1H\r\n') && !text(p)[0].includes('X-WR-'), 'kept the shared line only');
  eq([...p.notes.headerDropped], [['X-WR-CALNAME', 2], ['X-WR-TIMEZONE', 2]], 'named'); eq([...p.notes.wrTimezones], ['Asia/Seoul', 'Europe/Paris'], 'two default zones');
}
{ // broken files: an item without END is left out; a part without END gets its END; an END that ends nothing is left out;
  // bytes that are not UTF-8 become U+FFFD and the line is folded again at 75 bytes; lines outside are left out
  const raw = Buffer.concat([Buffer.from('outside\r\nBEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VTODO\r\nBEGIN:VEVENT\r\nUID:open\r\nBEGIN:VEVENT\r\nUID:b\r\nBEGIN:VALARM\r\nTRIGGER:-PT1M\r\nEND:VJOURNAL\r\nSUMMARY:'), Buffer.from([0x43, 0x61, 0x66, 0xe9]), Buffer.from('x'.repeat(90) + '\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n')]);
  const f = E.readIcs(new Uint8Array(raw), 'b.ics');
  eq([f.stats.outside, f.stats.unclosed, f.stats.strayEnd, f.stats.nestedOpen, f.stats.badLines], [1, 1, 2, 1, 1], 'counted');
  const [t] = text(seen(E.plan([f], { stem: 'b' })));
  const item = t.slice(t.indexOf('BEGIN:VEVENT'), t.indexOf('END:VEVENT') + 12);
  eq(item, 'BEGIN:VEVENT\r\nUID:b\r\nBEGIN:VALARM\r\nTRIGGER:-PT1M\r\nSUMMARY:Caf�' + 'x'.repeat(61) + '\r\n ' + 'x'.repeat(29) + '\r\nEND:VALARM\r\nEND:VEVENT\r\n', 'repaired item: ' + JSON.stringify(item));
  ok(!t.includes('UID:open') && !t.includes('END:VTODO') && !t.includes('END:VJOURNAL') && !t.includes('outside'), 'left out');
  eq(E.refold(enc.encode('가'.repeat(30))).length, 90 + 2 + 3, 'refold: 25 letters (75 bytes), then a space and 5 letters');
}
{ // empty lines, CR alone, a byte order mark, UTF-16, two calendars in a file, a component outside any calendar
  const u16 = new Uint8Array([0xff, 0xfe, ...Buffer.from('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:w\r\nSUMMARY:한\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n', 'utf16le')]);
  const w = E.readIcs(u16, 'w.ics'); eq(w.encoding, 'utf-16le', 'UTF-16');
  ok(text(E.plan([w], { stem: 'w' }))[0].includes('SUMMARY:한\r\n'), 'as UTF-8');
  const m = E.readIcs(new Uint8Array(Buffer.from('﻿BEGIN:VCALENDAR\rVERSION:2.0\r\rBEGIN:VEVENT\rUID:c\rEND:VEVENT\rEND:VCALENDAR\nBEGIN:VCARD\nFN:x\nEND:VCARD\nBEGIN:VCALENDAR\nBEGIN:VTODO\nUID:t\nEND:VTODO\n')), 'm.ics');
  eq([m.encoding, m.calendars.length, m.stats.blank, m.stats.ends.cr, m.stats.noCalEnd, [...m.stats.otherRoots]], ['utf-8-bom', 2, 1, 6, 1, [['VCARD', 1]]], 'counted');
  const p = seen(E.plan([m], { stem: 'm' }));
  eq(p.items.map((x) => x.kind + ':' + x.uid), ['VEVENT:c', 'VTODO:t'], 'both calendars');
}
{ // refusals
  for (const [b, code] of [[new Uint8Array(0), 'empty'], [enc.encode('a,b\r\n'), 'notIcs'], [enc.encode('BEGIN:VCALENDAR\r\nVERSION:1.0\r\nEND:VCALENDAR\r\n'), 'vcal']]) {
    let got = null; try { E.readIcs(b, 'r.ics'); } catch (e) { got = e.code; }
    eq(got, code, 'refused: ' + code);
  }
  let got = null; try { E.readIcs(enc.encode('PK\x03\x04xxxx'), 'z.zip', { fflate }); } catch (e) { got = e.code; }
  eq(got, 'zip', 'a broken ZIP');
  got = null; try { E.readIcs({ length: E.MAX_BYTES + 1 }, 'huge.ics'); } catch (e) { got = [e.code, e.info.limit]; }
  eq(got, ['big', E.MAX_BYTES], 'over the size limit: refused before a byte is read, with the limit');
}
{ // review 2026-12-03, 1: a ZIP counts its calendar files unpacked, before they are unpacked (the judge's ZIP: six
  // files of 50 MB in a 293 KB ZIP read as 300 MB; here six of 50 KB against a budget of 200 KB, the same shape)
  const big = enc.encode(['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:z', 'DESCRIPTION:' + 'x'.repeat(50000), 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'));
  const zip = fflate.zipSync(Object.fromEntries([1, 2, 3, 4, 5, 6].map((i) => [`c${i}.ics`, big])));
  ok(zip.length < 10000, 'the ZIP is small: ' + zip.length);
  let got = null; try { E.readIcs(zip, 'six.zip', { fflate, budget: 200000 }); } catch (e) { got = [e.code, e.info.bytes]; }
  eq(got, ['zipTotal', 6 * big.length], 'refused by the unpacked total, with it');
  eq(E.readIcs(zip, 'six.zip', { fflate, budget: 6 * big.length }).took, 6 * big.length, 'within the budget: read, and the unpacked total counted');
}
{ // review 2026-12-03, 2: what a ZIP holds and is not read, said for each file (the judge's ZIP)
  const ok1 = enc.encode('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:g\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
  const zip = fflate.zipSync({ 'good.ics': ok1, 'garbage.ics': enc.encode('not a cal..'), 'old.ics': enc.encode('BEGIN:VCALENDAR\r\nVERSION:1.0\r\nEND:VCALENDAR\r\n'), 'empty.ics': new Uint8Array(0), 'readme.txt': enc.encode('hello'), 'note.ical': ok1, 'inner.zip': fflate.zipSync({ 'a.ics': ok1 }) });
  const p = seen(E.plan([E.readIcs(zip, 'mixed.zip', { fflate })], { stem: 'm' }));
  const v = E.viewOf(p).notes;
  eq(v.filter((x) => x.k === 'mxZipRefused').map((x) => [x.v.entry, x.v.code]), [['garbage.ics', 'notIcs'], ['old.ics', 'vcal']], 'refused entries, each with its reason');
  eq(['mxZipEmptyEntries', 'mxZipOther', 'mxZipInZip'].map((k) => (v.find((x) => x.k === k) || { v: {} }).v.n), [1, 1, 1], 'empty, other and ZIP entries counted');
  ok(v.filter((x) => /^mxZip/.test(x.k)).every((x) => x.out), 'said as left out');
  let got = null; try { E.readIcs(fflate.zipSync({ 'bad.ics': enc.encode('nothing') }), 'bad.zip', { fflate }); } catch (e) { got = e.code; }
  eq(got, 'zipNothing', 'a ZIP whose calendar files are all refused');
}
{ // review 2026-12-03, 3: the new files' total, before anything is written (the judge's input: a VTIMEZONE of 1,500
  // changes and 500 events naming it, split one item a part: 178 KB in, 69.9 MB out)
  const tz = ['BEGIN:VTIMEZONE', 'TZID:Big/Zone'];
  for (let i = 0; i < 1500; i++) tz.push('BEGIN:STANDARD', `DTSTART:${1700 + Math.floor(i / 6)}0${1 + (i % 6)}01T020000`, `TZOFFSETFROM:+0${i % 2}00`, `TZOFFSETTO:+0${(i + 1) % 2}00`, 'END:STANDARD');
  tz.push('END:VTIMEZONE');
  const evs = Array.from({ length: 500 }, (_, i) => ['BEGIN:VEVENT', `UID:e${i}`, 'DTSTART;TZID=Big/Zone:20260101T090000', 'END:VEVENT']).flat();
  const f = read(cal([...tz, ...evs]), 'zones.ics');
  ok(f.size < 200000, 'small input: ' + f.size);
  let got = null; try { E.plan([f], { stem: 'z', split: { by: 'count', count: 1 }, maxOut: 50 << 20 }); } catch (e) { got = e; }
  ok(got && got.code === 'outBig' && got.info.bytes > 60e6 && got.info.parts === 500, 'refused before writing, with the total: ' + (got && JSON.stringify(got.info)));
  eq(E.plan([f], { stem: 'z', split: { by: 'count', count: 100 }, maxOut: 50 << 20 }).parts.length, 5, 'fewer, larger parts fit');
}
{ // review 2026-12-03, 7: the merged file carries its weighty notes in its header (X-TABGARDEN-NOTE), the items unchanged
  const ny = (y) => ['BEGIN:VTIMEZONE', 'TZID:Test/Fixed', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', `TZOFFSETFROM:+0${y}00`, `TZOFFSETTO:+0${y}00`, 'END:STANDARD', 'END:VTIMEZONE'];
  const a = read(cal([...ny(1), 'BEGIN:VEVENT', 'UID:1', 'DTSTART;TZID=Test/Fixed:20260101T090000', 'END:VEVENT']), 'a; b, c.ics');
  const b = read(cal([...ny(2), 'BEGIN:VEVENT', 'UID:2', 'DTSTART;TZID=Test/Fixed:20260101T090000', 'END:VEVENT']), 'b.ics');
  const [t] = text(E.plan([a, b], { stem: 'n' }));
  ok(/\r\nX-TABGARDEN-NOTE:Time zone Test\/Fixed is defined differently in a\\; b\\, c\.ics and b\.ics/.test(t.replace(/\r\n /g, '')), 'the note, escaped: ' + t.slice(0, 400));
  ok(t.split('\r\n').every((l) => enc.encode(l).length <= 75), 'folded at 75 bytes');
  ok(t.indexOf('X-TABGARDEN-NOTE') < t.indexOf('BEGIN:VTIMEZONE'), 'in the header');
  ok(!text(E.plan([a, b], { stem: 'n', fileNotes: false }))[0].includes('X-TABGARDEN-NOTE'), 'left out when asked');
  ok(!text(E.plan([a, b], { stem: 'n', split: { by: 'year' } })).some((x) => x.includes('X-TABGARDEN-NOTE')), 'not in parts (they have notes.txt)');
  const p = E.plan([a, b], { stem: 'n' });
  eq(E.write(p)[0].size, p.parts[0].bytes, 'the planned size counts the note');
}
{ // review 2 of 2026-12-03: a file name or TZID holding a line end must not start a line of its own in the note
  const zone = (y) => ['BEGIN:VTIMEZONE', 'TZID:Test/Fixed', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', `TZOFFSETFROM:+0${y}00`, `TZOFFSETTO:+0${y}00`, 'END:STANDARD', 'END:VTIMEZONE'];
  const a = read(cal([...zone(1), 'BEGIN:VEVENT', 'UID:1', 'DTSTART;TZID=Test/Fixed:20260101T090000', 'END:VEVENT']), 'a\rBEGIN:VEVENT\rUID:evil.ics');
  const b = read(cal([...zone(2), 'BEGIN:VEVENT', 'UID:2', 'DTSTART;TZID=Test/Fixed:20260101T090000', 'END:VEVENT']), 'b\nBEGIN:VEVENT\u2028\u0085x.ics');
  const o = Buffer.concat(E.write(E.plan([a, b], { stem: 'n' }))[0].chunks.map((c) => Buffer.from(c)));
  const t = o.toString('latin1');
  ok(t.includes('X-TABGARDEN-NOTE'), 'the note is there');
  eq([(t.match(/\r(?!\n)/g) || []).length, (t.match(/(?<!\r)\n/g) || []).length], [0, 0], 'no CR or LF alone');
  ok(!/[\u2028\u2029\u0085]/.test(o.toString('utf8')), 'no NEL, U+2028 or U+2029');
  const again = E.readIcs(new Uint8Array(o), 'again.ics');
  eq([again.stats.unclosed, again.calendars[0].items.filter((x) => x.kind === 'VEVENT').length], [0, 2], 'read again: nothing unclosed, the same 2 events');
  eq(E.oneLine('a\rb\nc\u0085d\u2028e\u2029f\u0000g\u007fh\u009fi\tj'), 'a b c d e f g h i j', 'oneLine: every line end and control as a space');
  ok(!/[\r\n\u2028\u2029\u0085]/.test(E.stemOf('x\u2028y\u0085z\rw.ics')), 'file names too');
  let got = null; try { E.readIcs(fflate.zipSync({ 'one.ics': enc.encode('nothing'), 'two.ics': enc.encode('BEGIN:VCALENDAR\r\nVERSION:1.0\r\nEND:VCALENDAR\r\n') }), 'none.zip', { fflate }); } catch (e) { got = e; }
  eq([got.code, got.info.reasons.map((r) => r.code)], ['zipNothing', ['notIcs', 'vcal']], 'a ZIP of refused files: the reasons go with the refusal');
}
{ // review 2026-12-03, 8: control characters counted; names under 255 bytes
  const f = read(cal(['BEGIN:VEVENT', 'UID:c', 'SUMMARY:a\u0000b\u0007c', 'END:VEVENT']), 'ctl.ics');
  eq(f.stats.controls, 1, 'NUL and BEL counted');
  ok(notesOf(seen(E.plan([f], { stem: 'c' }))).includes('mxControls'), 'and said');
  const st = E.stemOf('😀'.repeat(80) + '.ics');
  ok(enc.encode(st).length <= 200 && enc.encode(st + '-merged.ics').length <= 255, 'an emoji name: ' + enc.encode(st).length + ' bytes');
}
{ // review 2026-12-03, 5: a line folded millions of times: its bytes are joined as they come (no list of pieces); the
  // peak resident size of a child process, 4-byte folds, 1,000,000 and 4,000,000 of them (3.8 and 15.3 MB)
  const code = `const E = await import(${JSON.stringify(path.join(ROOT, 'src/ics-merge.js'))}); const k = +process.argv[1];
    const head = 'BEGIN:VCALENDAR\\r\\nBEGIN:VEVENT\\r\\nUID:a\\r\\nX-LONG:x\\r\\n', tail = 'END:VEVENT\\r\\nEND:VCALENDAR\\r\\n';
    const b = new Uint8Array(head.length + 4 * k + tail.length); const te = new TextEncoder(); b.set(te.encode(head));
    for (let i = 0; i < k; i++) b.set([32, 121, 13, 10], head.length + 4 * i); b.set(te.encode(tail), head.length + 4 * k);
    const r0 = process.resourceUsage().maxRSS; E.write(E.plan([E.readIcs(b, 'f.ics')], { stem: 'f' }));
    console.log(JSON.stringify({ bytes: b.length, grew: (process.resourceUsage().maxRSS - r0) * 1024 }));`;
  const grew = [1000000, 4000000].map((k) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code, String(k)], { encoding: 'utf8', timeout: 300000 }).trim()));
  const per = grew.map((g) => g.grew / g.bytes);
  ok(per[1] < 10, `folds: the peak grows ${per.map((x) => x.toFixed(1)).join(' and ')} times the input (it was about 42 times)`);
  foldsPerByte = per[1].toFixed(1);
}
{ // split: by year (the series' start; its changed dates with it; no date last), by count and by size (a UID's items never
  // parted; a part only over the limit when one UID alone is); too many parts refused
  const ev = (uid, d, ...p) => ['BEGIN:VEVENT', `UID:${uid}`, ...(d ? [`DTSTART;VALUE=DATE:${d}`] : []), ...p, 'END:VEVENT'];
  const f = read(cal([...ev('a', '20240105', 'RRULE:FREQ=YEARLY'), ...ev('b', '20250101'), ...ev('a', '20260105', 'RECURRENCE-ID;VALUE=DATE:20260105'), ...ev('c', null), ...ev('d', '20250601')]), 's.ics');
  const y = seen(E.plan([f], { stem: 's', split: { by: 'year' } }));
  eq(y.parts.map((x) => [x.name, x.items.map((i) => i.uid).join('')]), [['s-2024.ics', 'aa'], ['s-2025.ics', 'bd'], ['s-no-date.ics', 'c']], 'by year');
  eq([y.notes.repeatingInYear, y.notes.movedWithSeries], [1, 1], 'series counted');
  const c = seen(E.plan([f], { stem: 's', split: { by: 'count', count: 1 } }));
  eq(c.parts.map((x) => [x.name, x.items.length]), [['s-part-01.ics', 2], ['s-part-02.ics', 1], ['s-part-03.ics', 1], ['s-part-04.ics', 1]], 'by count, the series whole');
  eq(c.notes.bigGroups, 1, 'a series larger than a part: counted');
  const s = seen(E.plan([f], { stem: 's', split: { by: 'size', bytes: 300 } }));
  const outs = E.write(s);
  eq(outs.map((o) => o.size), s.parts.map((x) => x.bytes), 'the planned sizes are the written sizes');
  ok(s.parts.every((x) => x.bytes <= 300 || x.groups.length === 1), 'within the size unless alone');
  const tiny = seen(E.plan([f], { stem: 's', split: { by: 'size', bytes: 150 } }));
  eq(tiny.notes.overSize.map((x) => x.name), tiny.parts.filter((x) => x.bytes > 150).map((x) => x.name), 'parts over the size said: ' + tiny.parts.map((x) => x.bytes));
  ok(tiny.notes.overSize.length > 0 && tiny.parts.every((x) => x.groups.length === 1), 'over the size only alone');
  let got = null; try { E.plan([f], { stem: 's', split: { by: 'count', count: 1 } }); const big = read(cal(Array.from({ length: E.MAX_PARTS + 1 }, (_, i) => ev('u' + i, null)).flat()), 'big.ics'); E.plan([big], { stem: 'b', split: { by: 'count', count: 1 } }); } catch (e) { got = e.code; }
  eq(got, 'tooManyParts', 'too many parts');
}
{ // file names: no folder, no reserved characters, no direction marks, a device name gets a _
  eq([E.stemOf('a/b\\c.ics'), E.stemOf('CON.ics'), E.stemOf('x‮y:z.ics'), E.stemOf('...'), E.stemOf('lpt1.backup.ics')], ['c', '_CON', 'xy_z', 'calendar', '_lpt1.backup'], 'stems');
}

// ---------- the judge reports broken copies ----------
const DEV = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-msi-node-'));
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-msi-out-'));
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const judge = (src, outs, s) => {
  const args = ['-I', path.join(RES, 'check.py'), '--sources', ...src, '--outputs', ...outs, '--dup', s.dup || 'exact'];
  if (s.split) args.push('--split', s.split.by === 'year' ? 'year' : `${s.split.by}:${s.split.count || s.split.bytes}`);
  if (LIB) args.push('--icalendar', LIB);
  return JSON.parse(execFileSync('python3', args, { encoding: 'utf8', timeout: 300000, killSignal: 'SIGKILL', maxBuffer: 1 << 26 }));
};
const readPath = (f) => E.readIcs(new Uint8Array(fs.readFileSync(f)), f, { fflate });
let runN = 0, mutants = 0;
const save = (files, s, tag) => {
  const p = seen(E.plan(files.map(readPath), { stem: `${tag}-${++runN}`, ...s }));
  const outs = E.write(p).map((o) => { const f = path.join(OUT, o.name); fs.writeFileSync(f, Buffer.concat(o.chunks.map((c) => Buffer.from(c)))); return f; });
  return { p, outs };
};
{
  const src = ['m01-work.ics', 'm03-home.ics', 'm10-years.ics'].map((f) => path.join(DEV, f));
  const good = save(src, {}, 'good');
  ok(judge(src, good.outs, {}).same, 'judge: good copy');
  const t = fs.readFileSync(good.outs[0], 'latin1');
  const firstEv = t.indexOf('BEGIN:VEVENT'), endEv = t.indexOf('END:VEVENT', firstEv) + 12;
  const broken = {
    'an item missing': t.slice(0, firstEv) + t.slice(endEv),
    'an item twice': t.slice(0, endEv) + t.slice(firstEv, endEv) + t.slice(endEv),
    'a byte changed in an item': t.slice(0, firstEv + 20) + (t[firstEv + 20] === 'x' ? 'y' : 'x') + t.slice(firstEv + 21),
    'a line end LF': t.replace('\r\nEND:VEVENT', '\nEND:VEVENT'),
    'a time zone left out': t.replace(/BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE\r\n/, ''),
    'a fold undone': t.replace(/\r\n (?=\S)/, ''),
    'METHOD written': t.replace('CALSCALE:GREGORIAN\r\n', 'CALSCALE:GREGORIAN\r\nMETHOD:PUBLISH\r\n'),
  };
  for (const [what, x] of Object.entries(broken)) {
    assert.notStrictEqual(x, t, 'broken copy differs: ' + what);
    const f = path.join(OUT, 'broken.ics'); fs.writeFileSync(f, x, 'latin1');
    ok(!judge(src, [f], {}).same, 'judge reports ' + what); mutants++;
  }
  const parts = save(src, { split: { by: 'count', count: 30 } }, 'cnt');
  ok(judge(src, parts.outs, { split: { by: 'count', count: 30 } }).same, 'judge: good parts');
  ok(!judge(src, parts.outs, { split: { by: 'count', count: 20 } }).same, 'judge reports a part over the count'); mutants++;
  ok(!judge(src, parts.outs.slice(0, -1), { split: { by: 'count', count: 30 } }).same, 'judge reports a part missing'); mutants++;
}

// ---------- every made-up file and every public sample: merged, split, judged ----------
const tally = { runs: 0, items: 0, lib: 0, libSkipped: 0, utcDiffer: 0, zoneOnlySaved: 0, utcSame: 0 };
const judged = (src, s, tag) => {
  const { p, outs } = save(src, s, tag);
  const r = judge(src, outs, s);
  ok(r.same, `${tag} ${JSON.stringify(s)}: ${JSON.stringify(r).slice(0, 1500)}`);
  eq(r.items_saved, p.items.length, tag + ': items'); eq(r.copies_left_out, p.notes.copies, tag + ': copies'); eq(r.older_left_out, p.notes.replaced, tag + ': older');
  tally.runs++; tally.items += r.items_saved;
  if (r.library) { if (r.library.skipped) tally.libSkipped++; else { tally.lib++; tally.utcDiffer += r.library.starts_utc_differ; tally.zoneOnlySaved += r.library.starts_zone_only_in_saved; tally.utcSame += r.library.starts_utc_same; } }
  return { p, outs, r };
};
const made = Object.keys(EXP).filter((f) => !EXP[f].refuse).map((f) => path.join(DEV, f));
for (const f of made) { const { p } = judged([f], {}, 'one'); eq(p.notes.items + p.perFile.reduce((k, x) => k + x.copies + x.leftOut, 0), EXP[path.basename(f)].items, path.basename(f) + ': every item saved, a copy or left out'); }
for (const [f, x] of Object.entries(EXP)) if (x.refuse) { let got = null; try { readPath(path.join(DEV, f)); } catch (e) { got = e.code; } eq(got, x.refuse, f + ' refused'); }
const SETS = [{}, { dup: 'newest' }, { split: { by: 'year' } }, { split: { by: 'count', count: 25 } }, { split: { by: 'size', bytes: 12000 } }, { split: { by: 'count', count: 1 }, dup: 'newest' }];
for (const s of SETS) judged(made, s, 'made');
// the round trip: merge, split by year, merge the parts, split again: the same parts, byte for byte
{
  const m1 = save(made, {}, 'rt').outs;
  const p1 = save(m1, { split: { by: 'year' } }, 'rt').outs;
  const m2 = save(p1, {}, 'rt').outs;
  const p2 = save(m2, { split: { by: 'year' } }, 'rt').outs;
  eq(p2.length, p1.length, 'round trip: as many parts');
  const body = (f) => fs.readFileSync(f).toString('latin1');
  eq(p2.map(body), p1.map(body), 'round trip: the same parts, byte for byte');
  const items = (f) => (body(f).match(/BEGIN:(?!VCALENDAR|VTIMEZONE|STANDARD|DAYLIGHT|VALARM)[A-Z-]+\r\n[\s\S]*?\r\nEND:(?!VALARM)/g) || []);
  eq(items(m2[0]).sort(), items(m1[0]).sort(), 'round trip: the merged items, byte for byte');
  tally.roundTrip = `${p1.length} parts, ${items(m1[0]).length} items`;
}
const pub = fs.readdirSync(PUBLIC).filter((f) => f.endsWith('.ics')).sort().map((f) => path.join(PUBLIC, f));
const pubOk = pub.filter((f) => { try { readPath(f); return true; } catch (e) { if (e instanceof E.MergeError) return false; throw e; } });
for (const f of pubOk) judged([f], {}, 'pub');
for (const s of [{}, { split: { by: 'year' } }, { split: { by: 'size', bytes: 20000 }, dup: 'newest' }]) judged(pubOk, s, 'puball');

// ---------- every count said: each note of the engine was produced by some case above, and has its sentence ----------
{
  const keys = [...new Set([...fs.readFileSync(path.join(ROOT, 'src/ics-merge.js'), 'utf8').matchAll(/'(mx[A-Z][A-Za-z0-9]*)'/g)].map((m) => m[1]))];
  const tools = fs.readFileSync(path.join(ROOT, 'tools.mjs'), 'utf8');
  for (const k of keys) { ok(NOTES_SEEN.has(k), 'a note no case produced: ' + k); ok(new RegExp(`\\b${k}: '`).test(tools), 'no sentence in tools.mjs for ' + k); }
  const st = E.readIcs(enc.encode('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n'), 's').stats;
  const said = new Set([...E.STAT_NOTES.map((x) => x[0]), 'lines', 'ends', 'otherRoots']);
  eq(Object.keys(st).filter((k) => !k.endsWith('At') && !said.has(k)), [], 'every count of reading has a sentence');
  tally.notes = keys.length;
}

fs.rmSync(DEV, { recursive: true, force: true }); fs.rmSync(OUT, { recursive: true, force: true });
console.log(`ics-merge: ${n} checks; ${tally.runs} merges and splits (${made.length} made-up files, ${pubOk.length} of ${pub.length} public samples) judged by check.py, ${tally.items} items byte for byte; the judge reported ${mutants} of ${mutants} broken copies; a line folded 4,000,000 times grows the peak by ${foldsPerByte} times its bytes; round trip ${tally.roundTrip}; ${tally.notes} kinds of note each produced and worded; processor time of two sizes (tests/timing.mjs) ${linear}` +
  (LIB ? `; icalendar library on ${tally.lib} runs (${tally.libSkipped} skipped: it cannot read a source either): starts in UTC by the files' own VTIMEZONE ${tally.utcSame} the same, ${tally.utcDiffer} moved by a kept definition, ${tally.zoneOnlySaved} newly defined` : '; icalendar library: not given (ICALENDAR_LIB)'));
