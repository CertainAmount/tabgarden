// Inputs over the limits of fix-csv-for-excel (tests/hostile.mjs over). The tool's reader (preview) reads the first
// 1 MiB only; the limits are Excel's, held when the whole file is converted to .xlsx (convert), so each case puts the
// file through that step.
import { pageCode } from './limits.mjs';
import { LIMITS, CsvError, convert } from '../../src/csv-excel.js';
const te = new TextEncoder();
const fflate = await import(new URL('../../node_modules/fflate/esm/index.mjs', import.meta.url).href);
const toXlsx = (v, blob) => convert(blob, { encoding: 'utf-8', delimiter: ',', to: 'xlsx', fflate });
// the page's sentence (src/tools/fix-csv-for-excel.js sentence(), run as the page has it)
const refused = async (o) => (o.refused && o.error ? (await pageCode('fix-csv-for-excel', ['sentence'], { CsvError })).sentence(o.error, { name: 'a.csv' }) : null);
export const over = {
  limits: ['src/csv-excel.js#LIMITS'],
  cases: {
    // empty lines: the cheapest rows
    'LIMITS.rows': { what: 'rows a sheet in Excel', code: 'rows', make: () => te.encode('a\n' + '\n'.repeat(LIMITS.rows)), after: toXlsx, says: refused },
    'LIMITS.cols': { what: 'columns, more than the', code: 'cols', make: () => te.encode('a' + ','.repeat(LIMITS.cols) + '\n'), after: toXlsx, says: refused },
    'LIMITS.cell': { what: 'an Excel cell can hold', code: 'cell', make: () => te.encode('a,' + 'c'.repeat(LIMITS.cell + 1) + '\n'), after: toXlsx, says: refused },
  },
};
