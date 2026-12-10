// Hostile seed of trello-json-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { te } from './common.mjs';
import { BIG } from '../trello-big.mjs';
import { pageCode } from './limits.mjs';
import { LIMITS, CELL, CARD_HEAD } from '../../src/trello-read.js';
// a Trello board export whose card description holds the body (its bytes read as Latin-1, written as a JSON string) and
// whose label id, comment text, custom field value and due date hold its first 70,000 characters (an id longer than a
// Map key should be), so the reader parses it and goes through it as text, as an id and as a date (Trello JSON to Excel)
export function board(body) {
  let s = ''; for (let i = 0; i < body.length; i += 8192) s += String.fromCharCode(...body.subarray(i, i + 8192));
  const t = s.slice(0, 70000);
  const j = { id: 'b', name: 'Board', lists: [{ id: 'l', name: 'List', pos: 1 }], labels: [{ id: 'lb', name: 'Label' }], customFields: [{ id: 'f', name: 'Field', type: 'text' }],
    cards: [{ id: 'c', idList: 'l', name: 'Card', desc: s, idLabels: ['lb', t], customFieldItems: [{ idCustomField: 'f', value: { text: t } }], due: t }],
    actions: [{ type: 'commentCard', date: '2026-12-03T00:00:00.000Z', data: { text: t, card: { id: 'c' } } }] };
  return te.encode(JSON.stringify(j));
}

// The inputs of the review of 2026-12-03 (tests/trello-big.mjs, which tests/trello.mjs uses too): each seed makes k from
// the body's length (longList also writes the body's bytes as the list name), so the two sizes of the shared test
// (1,000,000 and 3,000,000 bytes) compare the reader's time and memory on them.
const latin1 = (body) => { let s = ''; for (let i = 0; i < body.length; i += 8192) s += String.fromCharCode(...body.subarray(i, i + 8192)); return s; };
export const fieldIds = (body) => te.encode(BIG.fieldIds(Math.max(1, Math.floor(body.length / 100))));
export const oneCardIds = (body) => te.encode(BIG.oneCardIds(Math.max(1, Math.floor(body.length / 50))));
export const sameLabel = (body) => te.encode(BIG.sameLabel(Math.max(1, Math.floor(body.length / 5))));
export const longList = (body) => te.encode(BIG.longList(0, latin1(body)));

// ---------- over each limit of src/trello-read.js (tests/hostile.mjs over), sizes from LIMITS ----------
const MiB = 1048576, L = LIMITS;
const boardOf = (j) => te.encode(JSON.stringify({ id: 'b', name: 'Board', lists: [{ id: 'l', name: 'List' }], cards: [{ id: 'c', idList: 'l', name: 'Card' }], ...j }));
const many = (n, x) => Array.from({ length: n }, (_, i) => (typeof x === 'function' ? x(i) : x));
// the page's sentence for a refusal (src/tools/trello-json-to-excel.js why(), run as the page has it)
const refused = async (o) => (o.refused && o.error ? (await pageCode('trello-json-to-excel', ['MiB', 'ROWS', 'WHY', 'why'])).why('a.json', o.error) : null);
// cards that name custom field ids the file does not define: a column each
const undefinedFields = (cards, ids) => many(cards, (i) => ({ id: 'c' + i, idList: 'l', name: 'c', customFieldItems: i ? [] : many(ids, (k) => ({ idCustomField: 'f' + k, value: { text: 'v' } })) }));
export const over = {
  limits: ['src/trello-read.js#LIMITS'],
  cases: {
    // the length of the bytes the page gives one byte over, before any of them is looked at: a stand-in with that length
    // and nothing in it (test inputs stay under 100 MB; 2026-12-10 review, second: the page's sentence had no case)
    'LIMITS.bytes': { what: 'is larger than this page reads', code: 'too-large', make: () => ({ length: L.bytes + 1, size: L.bytes + 1 }), says: refused },
    'LIMITS.cards': { what: 'cards, more than this page', code: 'too-many-cards', make: () => boardOf({ cards: many(L.cards + 1, { idList: 'l' }) }), says: refused },
    'LIMITS.items': { what: 'checklist items, more', code: 'too-many-items', make: () => boardOf({ checklists: [{ id: 'k', idCard: 'c', checkItems: many(L.items + 1, {}) }] }), says: refused },
    'LIMITS.comments': { what: `${LIMITS.comments.toLocaleString('en-US')} comments`, code: 'too-many-comments', make: () => boardOf({ actions: many(L.comments + 1, { type: 'commentCard' }) }), says: refused },
    'LIMITS.fields': { what: 'custom fields, more than', code: 'too-many-fields', make: () => boardOf({ customFields: many(L.fields + 1, {}) }), says: refused },
    'LIMITS.text': { what: 'of card names, descriptions', code: 'text-too-long', make: () => boardOf({ cards: [{ id: 'c', idList: 'l', name: 'Card', desc: 'd'.repeat(L.text + 1) }] }), says: refused },
    'LIMITS.depth': { what: 'nests more than', code: 'too-deep', make: () => boardOf({ extra: JSON.parse('['.repeat(L.depth + 1) + ']'.repeat(L.depth + 1)) }), says: refused },
    'LIMITS.columns': { what: 'columns, more than an Excel sheet', code: 'too-many-columns', make: () => boardOf({ cards: undefinedFields(1, L.columns + 1) }), says: refused },
    'LIMITS.cells': { what: 'cards times its columns', code: 'too-many-cells', make: () => { const cols = CARD_HEAD.length + 1000; return boardOf({ cards: undefinedFields(Math.ceil(L.cells / cols) + 1, 1000) }); }, says: refused },
    // a list name as long as a cell, on every card's row: the characters of the rows add up past the limit
    'LIMITS.chars': { what: 'its rows would hold', code: 'output-too-large', make: () => boardOf({ lists: [{ id: 'l', name: 'n'.repeat(CELL) }], cards: many(Math.ceil(L.chars / CELL) + 1, (i) => ({ id: 'c' + i, idList: 'l', name: 'c' })) }), says: refused },
  },
};
