// Hostile seed of zpl-viewer (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small label with the hostile body put
// where the reader has to go through it.
import { cat } from './common.mjs';
// a label whose text field holds the body
export function label(body) {
  return cat('^XA\n^PW400^LL300\n^FO10,10^GB100,50,3^FS\n^FO10,80^A0N,30,30^FD', body, '^FS\n^XZ\n');
}
// a label whose picture data (^GF, hexadecimal) is the body, its size the body's
export function picture(body) {
  const n = Math.max(1, Math.floor(body.length / 2));
  return cat(`^XA\n^PW400^LL300\n^FO10,10^GFA,${n},${n},${Math.min(n, 50)},`, body, '^FS\n^XZ\n');
}
