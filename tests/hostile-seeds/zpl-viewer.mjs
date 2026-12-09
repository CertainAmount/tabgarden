// Hostile seed of zpl-viewer (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small label with the hostile body put
// where the reader has to go through it.
import { cat } from './common.mjs';
import { pageSays } from './limits.mjs';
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
const refused = (o) => { if (!o.refused || !o.error) return null; const e = o.error, i = e.info || {}; return pageSays('zpl-viewer', e.code, { ...i, limit: e.code === 'too-big' ? i.limit / MiB : i.limit || 0, mib: (i.limit || 0) / MiB, mb: Math.round((i.got || 0) / 104857.6) / 10 }); }; // (as the page fills it)
// a label drawn with a note of this code (readZpl counts each note's code): the page's sentence for it
const noted = (code, vars) => (o) => (!o.refused && o.value && o.value.codes && o.value.codes[code] ? pageSays('zpl-viewer', code, { lines: '1', cmd: '^GF', fields: 1, ...vars }) : null);
// a picture of 2,000,000 bytes (the most dots one may have), declared and left empty: counted when it is read
const side = Math.floor(Math.sqrt(L.dots)), big = Math.floor(L.dots / 8);
export const over = {
  limits: ['src/zpl-engine.js#LIMITS'],
  cases: {
    'LIMITS.bytes': { code: 'too-big', make: () => te.encode('^XA^FD' + 'a'.repeat(L.bytes + 1) + '^FS^XZ'), says: refused },
    'LIMITS.labels': { code: 'too-many-labels', make: () => te.encode('^XA^FO1,1^FDa^FS^XZ\n'.repeat(L.labels + 1)), says: refused },
    'LIMITS.commands': { code: 'too-many-commands', make: () => te.encode('^XA' + '^FS'.repeat(L.commands + 1) + '^XZ'), says: refused },
    'LIMITS.dots': 'skip: held when a label is drawn at its own size; readZpl draws each at most 100 dots a side (checked in the ZPL viewer unit test)',
    'LIMITS.side': 'skip: held when a label is drawn at its own size; readZpl draws each at most 100 dots a side (checked in the ZPL viewer unit test)',
    'LIMITS.pictures': { code: 'pictures', make: () => te.encode('^XA^PW400^LL300' + `^FO1,1^GFA,${big},${big},250,^FS`.repeat(Math.ceil(L.pictures / big) + 1) + '^XZ'), says: refused },
    'LIMITS.field': { make: () => te.encode('^XA^PW400^LL300^FO10,10^A0N,30,30^FD' + 'a'.repeat(L.field + 1) + '^FS^XZ'), says: noted('field-long', { limit: L.field }) },
    // boxes of a label's most dots, one after another: their dots add up past the limit for one label
    'LIMITS.fieldDots': { make: () => te.encode(`^XA^PW${side}^LL${side}` + `^FO0,0^GB${side},${side},1^FS`.repeat(Math.ceil(L.fieldDots / (side * side)) + 2) + '^XZ'), says: noted('fields-total') },
  },
};
