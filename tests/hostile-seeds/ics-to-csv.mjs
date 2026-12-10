// Inputs over the limits of ics-to-csv (tests/hostile.mjs over), sizes from the source.
import { pageSays, toolString, bigFile } from './limits.mjs';
import { MAX_BYTES, PER_EVENT, CSV_ROWS, plan, table, csvBlob } from '../../src/icalendar-read.js';
const te = new TextEncoder(), MiB = 1048576;
const cal = (inside) => te.encode('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n' + inside + 'END:VCALENDAR\r\n');
// k events repeating every day from 1900 (UTC), each with more occurrences than the period lists for one event
const daily = (k) => cal(Array.from({ length: k }, (_, i) => `BEGIN:VEVENT\r\nUID:e${i}\r\nDTSTART:19000101T000000Z\r\nRRULE:FREQ=DAILY\r\nSUMMARY:e\r\nEND:VEVENT\r\n`).join(''));
const PERIOD = { mode: 'occurrences', from: '1900-01-01', to: '2099-12-31', target: 'asis' };
// the page's sentence for a refusal (src/tools/ics-to-csv.js sentence(): the code's string, its numbers)
const refused = (o) => (o.refused && o.error ? pageSays('ics-to-csv', o.error.code, { file: 'a.ics', limit: o.error.info.limit || 0, rows: o.error.info.rows || 0, mib: MAX_BYTES / MiB }) : null);
export const over = {
  limits: ['src/icalendar-read.js#MAX_BYTES', 'src/icalendar-read.js#PER_EVENT', 'src/icalendar-read.js#CSV_ROWS'],
  cases: {
    MAX_BYTES: { what: 'is larger than the', code: 'big', make: () => bigFile(MAX_BYTES + 1, cal(''), 'a.ics'), says: refused },
    // two events every day for 200 years: the period lists the first PER_EVENT of each, and the page says so (under: one
    // event of as many occurrences as the limit)
    PER_EVENT: { cut: true, what: 'occurrences in the period', count: 2, make: () => daily(2), after: (v) => plan([v], PERIOD),
      under: () => cal(`BEGIN:VEVENT\r\nUID:e\r\nDTSTART:19000101T000000Z\r\nRRULE:FREQ=DAILY;COUNT=${PER_EVENT}\r\nSUMMARY:e\r\nEND:VEVENT\r\n`),
      says: (o) => (!o.refused && o.value && o.value.notes && o.value.notes.capped ? toolString('ics-to-csv', 'icCapped', { n: o.value.notes.capped, max: PER_EVENT }) : null) },
    // enough such events that their rows add up past the limit of one CSV
    CSV_ROWS: { what: 'this page writes to one CSV', code: 'csvRows', make: () => daily(Math.ceil(CSV_ROWS / PER_EVENT) + 1), after: (v) => csvBlob(table(plan([v], PERIOD))), says: refused },
  },
};
