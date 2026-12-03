// Trello JSON to Excel: the inputs of the review of 2026-12-03, used by tests/trello.mjs and the tool's hostile seed
// file: k cards each naming a custom field id the
// file does not define; one card naming k of them; one label id k times on a card; a list name of k characters on 100
// cards.
export const BIG = {
  fieldIds: (k) => JSON.stringify({ name: 'b', lists: [{ id: 'l', name: 'L' }], cards: Array.from({ length: k }, (_, i) => ({ id: 'c' + i, idList: 'l', customFieldItems: [{ idCustomField: 'u' + i, value: { text: 'v' } }] })) }),
  oneCardIds: (k) => JSON.stringify({ name: 'b', lists: [{ id: 'l' }], cards: [{ id: 'c', idList: 'l', customFieldItems: Array.from({ length: k }, (_, i) => ({ idCustomField: 'u' + i, value: { text: 'v' } })) }] }),
  sameLabel: (k) => JSON.stringify({ name: 'b', lists: [{ id: 'l' }], labels: [{ id: 'lb', name: 'Label' }], cards: [{ id: 'c', idList: 'l', idLabels: Array(k).fill('lb') }] }),
  longList: (k, name = 'n'.repeat(k)) => JSON.stringify({ name: 'b', lists: [{ id: 'l', name }], cards: Array.from({ length: 100 }, (_, i) => ({ id: 'c' + i, idList: 'l', name: 'x' })) }),
};
