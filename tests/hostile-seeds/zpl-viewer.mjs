// Hostile seed of zpl-viewer (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small label with the hostile body put
// where the reader has to go through it.
import { cat } from './common.mjs';
import { pageCode } from './limits.mjs';
import { LIMITS } from '../../src/zpl-engine.js';
// a label whose text field holds the body
export function label(body) {
  return cat('^XA\n^PW400^LL300\n^FO10,10^GB100,50,3^FS\n^FO10,80^A0N,30,30^FD', body, '^FS\n^XZ\n');
}
// a label whose picture data (^GF, hexadecimal) is the body, its size the body's
export function picture(body) {
  const n = Math.max(1, Math.floor(body.length / 2));
  return cat(`^XA\n^PW400^LL300\n^FO10,10^GFA,${n},${n},${Math.min(n, 50)},`, body, '^FS\n^XZ\n');
}

// ---------- over each limit of src/zpl-engine.js (tests/hostile.mjs over), sizes from LIMITS ----------
const te = new TextEncoder(), MiB = 1048576, L = LIMITS;
// the page's sentence for a refusal (src/tools/zpl-viewer.js refusal(), run as the page has it, given the error as
// src/zpl-worker.js passes it on: { code, info })
const refused = async (o) => (o.refused && o.error ? (await pageCode('zpl-viewer', ['QUIET', 'REFUSED', 'MiB', 'refusal'])).refusal(o.error.code, o.error.info, 'a.zpl') : null);
// a label drawn with a note of this code (readZpl counts each note's code): the page's sentence for it
// (2026-12-10: the page's own sayNotes, run on the reader's notes of that code, so a count or a line the page gets
// wrong fails; the reader keeps the notes of the codes it is given, rest: [{ keep }])
const page = () => pageCode('zpl-viewer', ['WHY', 'MODE', 'DATA_WHY', 'ORDER', 'sayNotes']);
const noted = (code) => async (o) => (!o.refused && o.value && o.value.notes && o.value.notes.some((n) => n.code === code) ? (await page()).sayNotes(o.value.notes.filter((n) => n.code === code)).map((x) => x.text).join(' ') : null);
const keep = (code) => [{ keep: [code] }];
const fieldLines = (n, k) => te.encode('^XA^PW400^LL300' + `\n^FO10,10^A0N,30,30^FD${'a'.repeat(n)}^FS`.repeat(k) + '^XZ');
const boxes = (k) => te.encode(`^XA^PW${side}^LL${side}` + `^FO0,0^GB${side},${side},1^FS`.repeat(k) + '^XZ');
// a picture of 2,000,000 bytes (the most dots one may have), declared and left empty: counted when it is read
const side = Math.floor(Math.sqrt(L.dots)), big = Math.floor(L.dots / 8);
export const over = {
  limits: ['src/zpl-engine.js#LIMITS'],
  cases: {
    'LIMITS.bytes': { what: 'of code at once', code: 'too-big', make: () => te.encode('^XA^FD' + 'a'.repeat(L.bytes + 1) + '^FS^XZ'), says: refused },
    'LIMITS.labels': { what: 'labels, the most this page draws', code: 'too-many-labels', make: () => te.encode('^XA^FO1,1^FDa^FS^XZ\n'.repeat(L.labels + 1)), says: refused },
    'LIMITS.commands': { what: 'commands, the most', code: 'too-many-commands', make: () => te.encode('^XA' + '^FS'.repeat(L.commands + 1) + '^XZ'), says: refused },
    'LIMITS.dots': 'skip: held when a label is drawn at its own size; readZpl draws each at most 100 dots a side (checked in the ZPL viewer unit test)',
    'LIMITS.side': 'skip: held when a label is drawn at its own size; readZpl draws each at most 100 dots a side (checked in the ZPL viewer unit test)',
    'LIMITS.pictures': { what: 'The pictures in the code', code: 'pictures', make: () => te.encode('^XA^PW400^LL300' + `^FO1,1^GFA,${big},${big},250,^FS`.repeat(Math.ceil(L.pictures / big) + 1) + '^XZ'), says: refused },
    // two fields over it, on lines 2 and 3 (Seen 2 times); under: one of the limit's length
    'LIMITS.field': { cut: true, what: 'characters is not drawn', count: 2, rest: keep('field-long'), make: () => fieldLines(L.field + 1, 2), under: () => fieldLines(L.field, 1), says: noted('field-long') },
    // boxes of a label's most dots, one after another: their dots add up past the limit for one label (the box that
    // passes it is drawn, the two after it are not); under: as many as fit in it
    'LIMITS.fieldDots': { cut: true, what: 'later fields (from lines', count: 2, rest: keep('fields-total'), make: () => boxes(Math.floor(L.fieldDots / (side * side)) + 3), under: () => boxes(Math.floor(L.fieldDots / (side * side))), says: noted('fields-total') },
  },
};
