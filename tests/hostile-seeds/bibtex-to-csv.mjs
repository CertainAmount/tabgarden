// Hostile seed of bibtex-to-csv (tests/hostile.mjs, TOOL_TESTS hostile.seed): a small made-up .bib with the hostile
// body inside a value (its bytes read as Latin-1, so every byte is one character of the value), and the reading the
// page's worker does (src/bib-sheet.js: the size check before reading, then readAll).
import { te } from './common.mjs';
import { pageCode, bigFile } from './limits.mjs';
import { LIMITS } from '../../src/bib-read.js';
import { readAll, sizeRefusal, notesOf, problemLine, READ_KEYS, LISTED_KEYS, KIND_COUNT, PROBLEM_WORDS } from '../../src/bib-sheet.js';

const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };
export function bib(body) {
  return te.encode(`@article{a1, title = {Hello}, year = 2001}\n@misc{a2, note = {${latin1(body)}}}\n@book{a3, title = {Bye}}\n`);
}
// the body between two entries, outside any (where the reader looks for the "@" that starts the next entry: "@a@a@a…"
// there once took square time, each "@" starting a name that ran to the end of the run)
export function between(body) {
  return te.encode(`@article{a1, title = {Hello}, year = 2001}\n${latin1(body)}\n@book{a3, title = {Bye}}\n`);
}
// the reading as the worker does it: a file over the bytes read is refused by its size first; bytes are read as one file
export async function read(x) {
  if (x instanceof Uint8Array) return readAll([{ name: 'a.bib', bytes: x }]);
  return sizeRefusal([x]) || readAll([{ name: x.name, bytes: new Uint8Array(await x.arrayBuffer()) }]);
}

// ---------- over each limit of src/bib-read.js (tests/hostile.mjs over), sizes from LIMITS ----------
const lines = (k, f) => { const a = []; for (let i = 0; i < k; i++) a.push(f(i)); return a.join(''); };
// the page's sentences (src/tools/bibtex-to-csv.js, run as the page has them): a refusal (why()), the notes about the
// files (notesFor(), with src/bib-sheet.js notesOf) and the line above the places to check (problemsHead())
const page = () => pageCode('bibtex-to-csv', ['QUIET', 'WHY', 'why', 'notesFor', 'problemsHead'], { notesOf, problemLine, READ_KEYS, LISTED_KEYS, KIND_COUNT, PROBLEM_WORDS, LIMITS });
const view = async (o) => (await import('../../src/bib-sheet.js')).viewOf(o.value.res);
const refused = async (o) => (o.refused && o.error ? (await page()).why(o.error, [{ name: 'a.bib' }]) : null);
const noted = (words) => async (o) => { if (o.refused || !o.value || o.value.error) return null; const n = (await page()).notesFor(await view(o)); return [...n.first, ...n.rest].find((t) => t.includes(words)) || null; };
const head = async (o) => (o.refused || !o.value || o.value.error ? null : (await page()).problemsHead(await view(o)));
const nest = (n) => '{'.repeat(n) + 'x' + '}'.repeat(n);
export const over = {
  limits: ['src/bib-read.js#LIMITS'],
  cases: {
    // a stand-in of a file over the bytes read (refused by its size before it is read)
    'LIMITS.fileBytes': { what: 'than this page reads from one file', code: 'file-bytes', make: () => bigFile(LIMITS.fileBytes + 1, te.encode('@misc{a, title = {x}}\n'), 'a.bib'), says: refused },
    'LIMITS.totalBytes': 'skip: as large as LIMITS.fileBytes, so one file over it is over fileBytes first; two files over it together are refused with this sentence in tests/bibtex.mjs H',
    'LIMITS.entries': { what: 'entries, more than this page reads at once', code: 'entries', make: () => te.encode(lines(LIMITS.entries + 1, (i) => `@misc{e${i},}\n`)), says: refused },
    'LIMITS.chars': { what: 'abbreviations put in, come to more than', code: 'chars', make: () => { let d = '@string{s0 = "' + 'x'.repeat(1024) + '"}\n'; let k = 0; while (1024 * 2 ** k <= LIMITS.chars) { d += `@string{s${k + 1} = s${k} # s${k}}\n`; k++; } return te.encode(d + `@misc{a, note = s${k}}\n`); }, says: refused },
    'LIMITS.fields': { what: 'different field names, each a column', code: 'fields', make: () => te.encode('@misc{a, ' + lines(LIMITS.fields + 1, (i) => `f${i} = {x}, `) + '}\n'), says: refused },
    'LIMITS.depth': { cut: true, what: 'because their braces are nested deeper than', count: 2, make: () => te.encode(`@misc{d1, title = {${nest(LIMITS.depth)}}}\n@misc{d2, title = {${nest(LIMITS.depth)}}}\n@misc{ok, title = {x}}\n`),
      under: () => te.encode(`@misc{d1, title = {${nest(LIMITS.depth - 1)}}}\n@misc{ok, title = {x}}\n`), says: noted('because their braces are nested deeper than') },
    'LIMITS.listed': { cut: true, what: 'lists the first', count: LIMITS.listed + 2, make: () => te.encode(lines(LIMITS.listed + 2, (i) => `@misc{y${i}, year = {n${i}}}\n`)), under: () => te.encode(lines(LIMITS.listed, (i) => `@misc{y${i}, year = {n${i}}}\n`)), says: head },
  },
};
