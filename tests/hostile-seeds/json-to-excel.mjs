// Hostile seed of json-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a small valid JSON file with the hostile
// body inside a text value (its bytes read as Latin-1 and written as JSON escapes where JSON needs them, so every byte
// is one character of the value), a second with the body as the keys' text, and the whole way the page's worker takes a
// file (src/json-table.js: scan, plan with the first choices, then the CSV files).
import { te } from './common.mjs';
import { pageCode, bigFile } from './limits.mjs';
import { LIMITS as READ } from '../../src/json-read.js';
import { scan, plan, write, firstChoice, openAnswer, LIMITS, EXCEL } from '../../src/json-table.js';

const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };
// the body as the text of a value in the second of three records
export function json(body) {
  return te.encode(`[{"id":1,"name":"Ana"},{"id":2,"note":${JSON.stringify(latin1(body))},"items":[{"sku":"A"}]},{"id":3}]\n`);
}
// the body as a key (each record a new column named by it) and, raw, between two JSON Lines lines
export function lines(body) {
  return te.encode(`{"a":1}\n{${JSON.stringify(latin1(body))}:2}\n${latin1(body).replace(/\n/g, ' ')}\n{"a":3}\n`);
}
// the way a file goes through the worker: its size first (readText), then the scan, the plan of the first choices and
// the CSV files; the value keeps what the page is told (for the sentences of over below)
export async function read(file) {
  const sc = await scan(file);
  const settings = { mode: 'sheets', chosen: firstChoice(sc), keys: {} };
  const v = await plan(file, sc, settings);
  const w = await write(file, sc, settings, v, { format: 'csv' });
  return { scan: openAnswer(sc), view: v, written: w.written };
}

// ---------- over each limit of src/json-read.js and src/json-table.js (tests/hostile.mjs over), sizes from LIMITS ----------
const MiB = 1048576;
const doc = (s) => te.encode(s);
// the page's sentences (src/tools/json-to-excel.js, run as the page has them): a refusal (refusal()) and the notes
// (notesOf())
const page = () => pageCode('json-to-excel', ['QUIET', 'WHY', 'REFUSE', 'where', 'refusal', 'notesOf'], { LIMITS, EXCEL });
const refused = async (o) => (o.refused && o.error ? (await page()).refusal('a.json', { ...(o.error.info || {}), code: o.error.code }) : null);
const noted = (words) => async (o) => { if (o.refused || !o.value) return null; const n = (await page()).notesOf(o.value.scan, o.value.view, 'csv'); return [...n.first, ...n.changed, ...n.info].find((t) => t.includes(words)) || null; };
const keys = (n, len = 0) => '{' + Array.from({ length: n }, (_, i) => `"${'k'.repeat(len)}${i}":1`).join(',') + '}';
// (a first line that reads, so a file named .json is taken as JSON Lines at its second value; then n lines that do not)
const badLines = (n) => doc('{"a":"ok"}\n' + Array.from({ length: n }, (_, i) => `{"a":${i},}`).join('\n') + '\n');
const lists = (n) => doc('{' + Array.from({ length: n }, (_, i) => `"s${i}":[{"a":${i}}]`).join(',') + '}');
export const over = {
  limits: ['src/json-read.js#LIMITS', 'src/json-table.js#TABLE_LIMITS'],
  cases: {
    // a stand-in of a file one byte over (test inputs stay under 100 MB): readText looks at its size before any byte
    'LIMITS.bytes': { what: 'this page reads in a browser tab', code: 'big', make: () => bigFile(READ.bytes + 1, doc('[{"a":1}]'), 'h.json'), says: refused },
    'LIMITS.depth': { what: 'objects and arrays nested more than', code: 'deep', make: () => doc('['.repeat(READ.depth + 1) + ']'.repeat(READ.depth + 1)), says: refused },
    'LIMITS.value': { what: 'one text, key or number longer than', code: 'long', make: () => doc(`[{"a":"${'v'.repeat(READ.value + 1)}"}]`), says: refused },
    'TABLE_LIMITS.paths': { what: 'different paths of keys', code: 'paths', make: () => doc(`[${keys(LIMITS.paths + 1)}]`), says: refused },
    'TABLE_LIMITS.sheets': { cut: true, what: 'a workbook from this page holds at most', count: 2, make: () => lists(LIMITS.sheets + 1), under: () => lists(LIMITS.sheets - 1), says: noted('a workbook from this page holds at most') },
    'TABLE_LIMITS.columns': { what: 'columns, the most an Excel sheet has', code: 'columns', make: () => doc(`[${keys(LIMITS.columns + 1)}]`), says: refused },
    'TABLE_LIMITS.cells': 'skip: 8,000,001 cells need a file of about 40 MB of values whose plan pass takes over the 5 s of processor time an over case has; the refusal is checked in tests/json-to-excel.mjs N with a lower limit',
    'TABLE_LIMITS.chars': `skip: over ${LIMITS.chars / MiB} MiB of cell text needs a file over 100 MB`,
    'TABLE_LIMITS.names': { what: 'The column names of', code: 'names', make: () => doc(`[${keys(Math.ceil(LIMITS.names / 1100) + 10, 1100)}]`), says: refused },
    'TABLE_LIMITS.cellText': { what: 'One list kept in a cell is longer than', code: 'cell-text', make: () => doc(`{"a":[${Array.from({ length: Math.ceil(LIMITS.cellText / 1000) + 5 }, () => `"${'x'.repeat(998)}"`).join(',')}]}`), says: refused },
    'TABLE_LIMITS.lines': { cut: true, what: 'are counted, not listed', count: 2, make: () => badLines(LIMITS.lines + 2), under: () => badLines(LIMITS.lines), says: noted('Lines that are not valid JSON') },
  },
};
