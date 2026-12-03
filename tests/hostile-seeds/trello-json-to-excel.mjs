// Hostile seed of trello-json-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { te } from './common.mjs';
import { BIG } from '../trello-big.mjs';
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
