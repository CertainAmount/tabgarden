// Hostile seed of vcs-to-ics (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { pageCode } from './limits.mjs';
import { MAX_BYTES, MAX_ITEMS, MAX_LINE } from '../../src/vcs-read.js';
// vCalendar 1.0: one event of a calendar with the body as its lines (VCS to ICS reads each item's lines)
export function vcs(body) {
  const te = new TextEncoder(), head = te.encode('BEGIN:VCALENDAR\r\nVERSION:1.0\r\nBEGIN:VEVENT\r\nDTSTART:20240101T000000\r\n'), tail = te.encode('\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
  const out = new Uint8Array(head.length + body.length + tail.length);
  out.set(head, 0); out.set(body, head.length); out.set(tail, head.length + body.length);
  return out;
}

// ---------- over the limits of src/vcs-read.js that readVcs holds (tests/hostile.mjs over) ----------
const te = new TextEncoder(), MiB = 1048576;
const cal = (inside) => te.encode('BEGIN:VCALENDAR\r\nVERSION:1.0\r\n' + inside + 'END:VCALENDAR\r\n');
// the page's own sentences (src/tools/vcs-to-ics.js): a file refused (refusal, given the error as src/vcs-worker.js
// open passes it on: { code, file, limit, version }) and a note of a file (sentence, with its NOTE table)
const page = () => pageCode('vcs-to-ics', ['MB', 'REFUSE', 'refusal', 'NOTE', 'keyOf', 'sentence']);
const refused = async (o) => { if (!o.refused || !o.error) return null; const i = o.error.info || {}; return (await page()).refusal('a.vcs', { code: o.error.code, file: 'a.vcs', limit: i.limit || 0, version: i.version || '' }); };
// every note of the file, each in the page's sentence
const notes = async (o) => { const l = !o.refused && o.value && o.value.notes; if (!l || !l.length) return null; const P = await page(); return l.map((n) => P.sentence(n, 'a.vcs')).join('\n'); };
const across = 'skip: a limit of all the files chosen together or of the new files, held by convertFile and the page, not by readVcs';
export const over = {
  limits: ['src/vcs-read.js#MAX_BYTES', 'src/vcs-read.js#MAX_TOTAL', 'src/vcs-read.js#MAX_ITEMS', 'src/vcs-read.js#MAX_LINE', 'src/vcs-read.js#MAX_ATTACH', 'src/vcs-read.js#MAX_OUT', 'src/vcs-read.js#MAX_LINES'],
  cases: {
    MAX_BYTES: { what: 'is larger than the', code: 'big', make: () => { const b = new Uint8Array(MAX_BYTES + 1).fill(32); b.set(cal('')); return b; }, says: refused },
    MAX_TOTAL: across,
    MAX_ITEMS: { what: 'events and to-dos', code: 'items', make: () => cal('BEGIN:VEVENT\r\nDTSTART:20240101T000000\r\nEND:VEVENT\r\n'.repeat(MAX_ITEMS + 1)), says: refused },
    // two fields over it, counted (under: one of the limit's length, its name and colon in it)
    MAX_LINE: { cut: true, what: 'fields longer than', count: 2, make: () => cal(('BEGIN:VEVENT\r\nDTSTART:20240101T000000\r\nDESCRIPTION:' + 'd'.repeat(MAX_LINE + 1) + '\r\nEND:VEVENT\r\n').repeat(2)),
      under: () => cal('BEGIN:VEVENT\r\nDTSTART:20240101T000000\r\nDESCRIPTION:' + 'd'.repeat(MAX_LINE - 12) + '\r\nEND:VEVENT\r\n'), says: notes },
    MAX_ATTACH: 'skip: an attachment over it is left out when the file is converted (convertFile), not when it is read',
    MAX_OUT: across,
    MAX_LINES: across,
  },
};
