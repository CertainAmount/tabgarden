// Hostile seed of xml-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { pageCode, bigFile } from './limits.mjs';
import { LIMITS } from '../../src/xml-table-read.js';
// XML: the body as the content of the first of two repeating elements (XML to Excel reads it as the text of a row)
export function xml(body) {
  const te = new TextEncoder(), head = te.encode('<?xml version="1.0" encoding="UTF-8"?>\n<rows><row id="1">'), tail = te.encode('</row><row id="2">x</row></rows>\n');
  const out = new Uint8Array(head.length + body.length + tail.length);
  out.set(head, 0); out.set(body, head.length); out.set(tail, head.length + body.length);
  return out;
}

// ---------- over each limit of src/xml-table-read.js (tests/hostile.mjs over), sizes from LIMITS ----------
const te = new TextEncoder(), MiB = 1048576;
const doc = (s) => te.encode('<?xml version="1.0" encoding="UTF-8"?>\n' + s + '\n');
// the page's sentence for a refusal (src/tools/xml-to-excel.js refusal(), run as the page has it), given the error as
// src/xml-table-read.js TableJobs passes it on ({ ...info, code })
const refused = async (o) => (o.refused && o.error ? (await pageCode('xml-to-excel', ['QUIET', 'REFUSE', 'refusal'])).refusal('a.xml', { ...(o.error.info || {}), code: o.error.code }) : null);
// entity references that expand to more characters than the limit: each level ten of the one below
const entities = () => {
  let decl = '<!ENTITY e0 "' + 'x'.repeat(100) + '">', n = 100, k = 0;
  while (n <= LIMITS.entityChars) { k++; decl += `<!ENTITY e${k} "${`&e${k - 1};`.repeat(10)}">`; n *= 10; }
  return doc(`<!DOCTYPE rows [${decl}]><rows><row>&e${k};</row><row>x</row></rows>`);
};
export const over = {
  limits: ['src/xml-table-read.js#LIMITS'],
  cases: {
    // a stand-in of a file one byte over (test inputs stay under 100 MB): read() looks at its size before any byte
    // (2026-12-10 review, second: the page's sentence of this limit had no case)
    'LIMITS.bytes': { what: 'this page reads in a browser tab', code: 'big', make: () => bigFile(LIMITS.bytes + 1, doc('<r/>'), 'h.xml'), says: refused },
    'LIMITS.depth': { what: 'elements nested more than', code: 'deep', make: () => doc('<a>'.repeat(LIMITS.depth + 1) + '</a>'.repeat(LIMITS.depth + 1)), says: refused },
    'LIMITS.paths': { what: 'different element paths', code: 'paths', make: () => doc('<r>' + Array.from({ length: LIMITS.paths + 1 }, (_, i) => `<p${i}/>`).join('') + '</r>'), says: refused },
    'LIMITS.tag': { what: 'a tag, comment or DOCTYPE', code: 'tag', make: () => doc(`<r a="${'v'.repeat(LIMITS.tag + 1)}"><row>1</row><row>2</row></r>`), says: refused },
    'LIMITS.attrs': { what: 'an element with more than', code: 'attrs', make: () => doc(`<r${Array.from({ length: LIMITS.attrs + 1 }, (_, i) => ` a${i}="1"`).join('')}><row>1</row><row>2</row></r>`), says: refused },
    'LIMITS.value': { what: 'a value longer than', code: 'value', make: () => doc(`<r><row>${'v'.repeat(LIMITS.value + 1)}</row><row>2</row></r>`), says: refused },
    'LIMITS.entityChars': { what: 'its entities expand', code: 'entities', make: entities, says: refused },
    'LIMITS.columns': { what: 'This table would have', code: 'columns', make: () => doc('<r><row>' + Array.from({ length: LIMITS.columns + 1 }, (_, i) => `<c${i}>1</c${i}>`).join('') + '</row><row><c0>2</c0></row></r>'), says: refused },
    'LIMITS.chars': `skip: over ${LIMITS.chars / MiB} MiB of cell text needs a file over 100 MB, and entity references stop at ${LIMITS.entityChars / MiB} MiB`,
    // (2026-12-10) tried as an after case (scanXml, planTable, xlsxProblem on the same file): 8,000,001 cells need
    // 8,000,001 values with different element names (repeated names are joined into one cell), about 80 MB, and the
    // plan pass alone took 11 s of processor time for a 64 MB file here, past the 5 s an over case has
    'LIMITS.xlsxCells': 'skip: counted at conversion time (planTable, then xlsxProblem before an .xlsx is written), from a table of more than 8,000,000 cells: a file of about 80 MB whose plan pass takes over 10 s of processor time',
  },
};
