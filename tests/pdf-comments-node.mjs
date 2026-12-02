// PDF Comments to Excel's reader as the shared hostile harness (tests/hostile.mjs) calls a reader: the file's bytes in,
// the reader's result out. The page hands src/pdf-comments-read.js#readComments the PDF.js module this site ships and
// its worker; in Node this hands it the same PDF.js release (its legacy build, as research/pdf-comments-to-excel/dump.mjs
// does), so the hostile inputs go through the same reader code.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let lib = null;
export async function readBytes(bytes) {
  lib ||= await import(pathToFileURL(path.join(SITE, 'research/pdf-comments-to-excel/dump.mjs')).href).then((m) => m.loadReader());
  return lib.read.readComments(lib.pdfjs, bytes, lib.opts);
}
