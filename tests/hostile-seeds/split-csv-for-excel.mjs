// Inputs over the limits of split-csv-for-excel (tests/hostile.mjs over), sizes from the source.
import { pageSays } from './limits.mjs';
import { LIMITS } from '../../src/csv-excel.js';
import { split, MAX_PARTS, HEAD_CAP } from '../../src/csv-split.js';
const te = new TextEncoder();
const fflate = await import(new URL('../../node_modules/fflate/esm/index.mjs', import.meta.url).href);
const opts = { encoding: 'utf-8', delimiter: ',' };
// the page's sentence (src/tools/split-csv-for-excel.js sentence(): the code's string, numbers written as the page does)
const refused = (o) => (o.refused && o.error ? pageSays('split-csv-for-excel', o.error.code, { file: 'a.csv', ...o.error.info, limit: o.error.info.limit ?? '', n: o.error.info.n ?? '', row: o.error.info.row ?? '' }) : null);
const toXlsx = (v, blob) => split(blob, { ...opts, to: 'xlsx', fflate });
export const over = {
  limits: ['src/csv-split.js#MAX_PARTS', 'src/csv-split.js#HEAD_CAP', 'src/csv-excel.js#LIMITS'],
  cases: {
    // parts of one row each (the rows in a part are the person's choice): one row more than the parts allowed
    MAX_PARTS: { what: 'parts, and this tool makes', code: 'parts', make: () => te.encode('h\n' + 'a\n'.repeat(MAX_PARTS + 1)), after: (v, blob) => split(blob, { ...opts, perPart: 1 }), says: refused },
    HEAD_CAP: { what: 'The first row of', code: 'head', make: () => te.encode('h'.repeat(HEAD_CAP + 1) + '\na\n'), says: refused },
    'LIMITS.rows': 'skip: a file with more rows than a sheet holds is what the tool splits; a part never holds more',
    'LIMITS.cols': { what: 'columns, more than the', code: 'cols', make: () => te.encode('a' + ','.repeat(LIMITS.cols) + '\n'), after: toXlsx, says: refused },
    'LIMITS.cell': { what: 'an Excel cell can hold', code: 'cell', make: () => te.encode('h\na,' + 'c'.repeat(LIMITS.cell + 1) + '\n'), after: toXlsx, says: refused },
  },
};
