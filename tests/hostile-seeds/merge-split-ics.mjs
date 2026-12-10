// Hostile seed of merge-split-ics (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { zip } from './common.mjs';
import { toolString } from './limits.mjs';
import { MAX_BYTES, MAX_TOTAL, MAX_PARTS, plan } from '../../src/ics-merge.js';
// iCalendar: one event of a calendar with the body as its lines (Merge & Split ICS reads each item's lines)
export function ics(body) {
  const te = new TextEncoder(), head = te.encode('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:seed\r\n'), tail = te.encode('\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
  const out = new Uint8Array(head.length + body.length + tail.length);
  out.set(head, 0); out.set(body, head.length); out.set(tail, head.length + body.length);
  return out;
}

// ---------- over the limits of src/ics-merge.js (tests/hostile.mjs over), sizes from the source ----------
const te = new TextEncoder(), MiB = 1048576;
const fflate = await import(new URL('../../node_modules/fflate/esm/index.mjs', import.meta.url).href);
const cal = (inside) => te.encode('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n' + inside + 'END:VCALENDAR\r\n');
// a ZIP of calendar files whose central directory says each unpacks to the size given (the reader counts those sizes
// before it unpacks anything)
function zipSaying(sizes) {
  const z = zip(sizes.map((_, i) => ({ name: `c${i}.ics`, data: cal('') })));
  let k = 0;
  for (let i = 0; i + 4 <= z.length && k < sizes.length; i++) if (z[i] === 0x50 && z[i + 1] === 0x4b && z[i + 2] === 1 && z[i + 3] === 2) { new DataView(z.buffer).setUint32(i + 24, sizes[k++], true); }
  return z;
}
// the page's sentence (src/tools/merge-split-ics.js refusal(): a ZIP's own sentence, then one for each file of it), its
// sizes in MB of 1,048,576 bytes as the page says at its top
const KEY = { big: 'mxBig', zipTotal: 'mxZipTotal', zipNothing: 'mxZipNothing', tooManyParts: 'mxTooManyParts' };
const one = (file, e) => toolString('merge-split-ics', KEY[e.code], { file: e.file || file, mib: (e.limit || 0) / MiB, parts: e.parts || 0, limit: e.limit || 0, mb: Math.ceil((e.bytes || 0) / MiB) });
const refused = async (o) => { if (!o.refused || !o.error || !KEY[o.error.code]) return null; const i = { code: o.error.code, ...o.error.info }; return [await one('a.zip', i), ...await Promise.all((i.reasons || []).map((r) => one(r.entry, { code: r.code, file: r.entry, limit: r.limit })))].join(' '); };
const inMB = (n) => ({ shows: `the ${n / MiB} MB this tool reads`, why: 'the page writes sizes in MB of 1,048,576 bytes, as it says at its top' });
export const over = {
  limits: ['src/ics-merge.js#MAX_BYTES', 'src/ics-merge.js#MAX_TOTAL', 'src/ics-merge.js#MAX_PARTS'],
  cases: {
    // a calendar file of a ZIP over it (one chosen file over it takes a file over 100 MB)
    MAX_BYTES: { code: 'zipNothing', make: () => zipSaying([MAX_BYTES + 1]), rest: ['a.zip', { fflate }], says: refused, ...inMB(MAX_BYTES) },
    // calendar files of a ZIP each under the one-file limit, together over all the files read at once
    MAX_TOTAL: { code: 'zipTotal', make: () => { const n = Math.floor(MAX_BYTES / 2); return zipSaying(Array.from({ length: Math.ceil(MAX_TOTAL / n) + 1 }, () => n)); }, rest: ['a.zip', { fflate }], says: refused, ...inMB(MAX_TOTAL) },
    // events in parts of one each
    MAX_PARTS: { what: 'parts, and this tool makes', code: 'tooManyParts', make: () => cal(Array.from({ length: MAX_PARTS + 1 }, (_, i) => `BEGIN:VEVENT\r\nUID:e${i}\r\nDTSTART:20240101T000000Z\r\nEND:VEVENT\r\n`).join('')), after: (v) => plan([v], { stem: 'a', split: { by: 'count', count: 1 } }), says: refused },
  },
};
