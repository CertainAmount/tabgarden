// Trello JSON to Excel: one board's JSON export read into rows with names in place of ids: one row per card, one per
// checklist item, one per comment. No DOM here: the page's worker (src/trello-worker.js) and the Node tests
// (tests/trello.mjs) use it.
//
// What is read (field names of Trello's REST API: Board, Card, TrelloList, Label, Member, CheckItem, Action,
// CustomField, CustomFieldItems): lists, cards, labels, members, checklists (with their checkItems), customFields (with
// their options) and the cards' customFieldItems, and the actions of type commentCard (the comments; the export holds
// the 1,000 most recent actions of a board). An id that names nothing in the file is kept as it is and counted; a
// section the file does not have is named (an older or partial export). Ids are used only as keys of a Map and only
// when they are strings of at most MAX_ID characters (a name or an id of megabytes is never a key; a key such as
// __proto__ is a key like any other).
//
// readBoard(bytes | text, { limits, onProgress }) -> { name, fields, cards, items, comments, counts, missing }
//   or { error: { code, limit } }: empty, too-large, too-deep, not-json, not-trello, too-many-cards, too-many-items,
//   too-many-comments, too-many-fields, text-too-long (the limits are checked before any row is made)
import { tally, LimitError } from './heavy.js';

const MiB = 1048576;
// columns: Excel's 16,384, counted with the custom field ids the file does not define (each its own column); cells:
// cards x columns of one board; chars: the characters of every row made (Cards, Checklist items, Comments), names
// repeated on each row counted each time, each cell at most CELL (what a cell of the copies holds). Measured
// 2026-12-03 in Node: 250,000 cards x 32 columns (8,000,000 cells, a file of 127.7 MiB, under the 128 MiB limit) read
// at 1,031 MB at the peak, most of it the file and its parse (research/trello-json-to-excel/heavy.csv); before these
// limits, 8,000 cards each naming another undefined field id (0.73 MiB) took 1,102 MB and one card naming 80,000 took
// 2.7 s of processor time. chars: twice the text limit (names repeated on rows, a cell cut at CELL).
export const LIMITS = { bytes: 128 * MiB, cards: 250000, items: 1000000, comments: 250000, fields: 1000, text: 64 * MiB, depth: 64, columns: 16384, cells: 8000000, chars: 128 * MiB };
export const CELL = 32767; // characters of one cell in the .xlsx and the CSV; also the longest name kept (board, list, label, member, field, option)
export const MAX_ID = 64;
export const CARD_HEAD = ['Board', 'List', 'Card', 'Labels', 'Members', 'Due (UTC)', 'Start (UTC)', 'Due complete', 'Checklist items done',
  'Comments', 'Attachments', 'Archived', 'Description', 'Last activity (UTC)', 'Card number', 'URL', 'Card ID', 'Due ISO', 'Start ISO',
  'Last activity ISO', 'Notes'];
export const ITEM_HEAD = ['Board', 'List', 'Card', 'Checklist', 'Item', 'Done', 'Archived', 'Card ID'];
export const COMMENT_HEAD = ['Board', 'List', 'Card', 'Author', 'Date (UTC)', 'Date ISO', 'Comment', 'Archived', 'Card ID'];
export const ARCHIVED = CARD_HEAD.indexOf('Archived'), I_ARCHIVED = ITEM_HEAD.indexOf('Archived'), C_ARCHIVED = COMMENT_HEAD.indexOf('Archived');
// the sections a full export has; one that is missing is named on the page
export const SECTIONS = ['labels', 'members', 'checklists', 'customFields', 'actions'];

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const arr = (x) => (Array.isArray(x) ? x : []);
const str = (x) => (typeof x === 'string' ? x : '');
// a position: a number, or a numeric string; anything else goes last (in file order)
const posOf = (x) => { if (x === 'top') return -Infinity; const n = typeof x === 'number' ? x : typeof x === 'string' && x.trim() !== '' ? Number(x) : NaN; return Number.isFinite(n) ? n : Infinity; }; // ('bottom' and the rest: last)
const byPos = (a, b) => a.pos - b.pos || a.at - b.at;
// "2026-12-03T14:05:00.000Z" -> "2026-12-03 14:05" (UTC); null when it is not a date written that way
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;
export function utcShown(s) {
  if (typeof s !== 'string' || s.length > 40 || !ISO.test(s)) return null;
  const [y, mo, d, h, mi] = s.slice(0, 16).split(/[-T:]/).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  if (new Date(Date.UTC(y, mo - 1, d)).getUTCDate() !== d) return null; // (February 30)
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString().slice(0, 16).replace('T', ' ');
}

// how deep the JSON nests, by one pass over its bytes (or UTF-16 units) outside strings, stopping past `limit`: a
// file of 3,000,000 '[' took 278 MB in JSON.parse before it failed (the shared hostile-file test, 2026-12-03); a board
// export nests a few levels
export function depthOver(input, limit) {
  const text = typeof input === 'string';
  let d = 0, inStr = false;
  for (let i = 0, n = input.length; i < n; i++) {
    const c = text ? input.charCodeAt(i) : input[i];
    if (inStr) { if (c === 92) i++; else if (c === 34) inStr = false; continue; }
    if (c === 34) inStr = true;
    else if (c === 91 || c === 123) { if (++d > limit) return true; } else if (c === 93 || c === 125) d--;
  }
  return false;
}

// A limit passed while rows are made (LimitError) is a refusal with its limit; a string or array the engine cannot make
// (RangeError) is a refusal too ('memory'), never a throw out of the reader
export function readBoard(input, { limits = LIMITS, onProgress = null } = {}) {
  try { return read(input, limits, onProgress); } catch (e) {
    if (e instanceof LimitError) return { error: { code: e.code, limit: e.info.limit } };
    if (e instanceof RangeError) return { error: { code: 'memory' } };
    throw e;
  }
}
function read(input, limits, onProgress) {
  const size = typeof input === 'string' ? input.length : input ? input.length : 0;
  if (!size) return { error: { code: 'empty' } };
  if (size > limits.bytes) return { error: { code: 'too-large', limit: limits.bytes } };
  // UTF-8 (a byte order mark taken off), or UTF-16 when the file starts with its byte order mark
  const bom = typeof input === 'string' ? '' : input[0] === 0xff && input[1] === 0xfe ? 'utf-16le' : input[0] === 0xfe && input[1] === 0xff ? 'utf-16be' : '';
  const text = typeof input === 'string' ? input : new TextDecoder(bom || 'utf-8').decode(input);
  if (depthOver(text, limits.depth)) return { error: { code: 'too-deep', limit: limits.depth } };
  let j;
  try { j = JSON.parse(text); } catch { return { error: { code: 'not-json' } }; }
  // a Trello board: an object with lists and cards, its cards pointing at lists by idList and its lists having ids
  if (!isObj(j) || !Array.isArray(j.cards) || !Array.isArray(j.lists)) return { error: { code: 'not-trello' } };
  if (j.cards.length && !j.cards.some((c) => isObj(c) && typeof c.idList === 'string')) return { error: { code: 'not-trello' } };
  if (j.lists.length && !j.lists.some((l) => isObj(l) && typeof l.id === 'string')) return { error: { code: 'not-trello' } };

  const counts = { lists: 0, listsArchived: 0, cards: 0, cardsArchived: 0, cardsInArchivedLists: 0, checklists: 0, checkItems: 0, comments: 0, actions: 0,
    commentsShort: 0, commentsOtherCards: 0, commentsNoText: 0, unknownList: 0, unknownLabels: 0, unknownMembers: 0,
    unknownChecklists: 0, checklistsLoose: 0, unknownFields: 0, unknownOptions: 0, badIds: 0, sameIds: 0, oddDates: 0, oddValues: 0, skipped: 0, renamed: 0,
    repeatRefs: 0, namesCut: 0 };
  const missing = SECTIONS.filter((k) => !Array.isArray(j[k]));
  const actions = arr(j.actions), checklistsIn = arr(j.checklists), fieldsIn = arr(j.customFields);
  counts.actions = actions.length;

  // ---------- limits, before any row (a LimitError is the refusal: readBoard) ----------
  const okId = (x) => typeof x === 'string' && x.length > 0 && x.length <= MAX_ID;
  const t = tally({ cards: { limit: limits.cards, code: 'too-many-cards' }, items: { limit: limits.items, code: 'too-many-items' },
    comments: { limit: limits.comments, code: 'too-many-comments' }, fields: { limit: limits.fields, code: 'too-many-fields' }, text: { limit: limits.text, code: 'text-too-long' },
    columns: { limit: limits.columns, code: 'too-many-columns' }, cells: { limit: limits.cells, code: 'too-many-cells' }, chars: { limit: limits.chars, code: 'output-too-large' } });
  t.add('cards', j.cards.length); t.add('fields', fieldsIn.length);
  for (const c of j.cards) if (isObj(c)) t.add('text', str(c.name).length + str(c.desc).length);
  for (const l of checklistsIn) if (isObj(l)) { const its = arr(l.checkItems); t.add('items', its.length); for (const it of its) if (isObj(it)) t.add('text', str(it.name).length); }
  for (const a of actions) if (isObj(a) && a.type === 'commentCard') { t.add('comments', 1); if (isObj(a.data)) t.add('text', str(a.data.text).length); }
  // the columns: the card columns, one per field the file defines, one per other field id the cards name
  const defined = new Set(), undefinedIds = new Set();
  for (const f of fieldsIn) if (isObj(f) && okId(f.id)) defined.add(f.id);
  for (const c of j.cards) if (isObj(c)) for (const it of arr(c.customFieldItems)) if (isObj(it) && okId(it.idCustomField) && !defined.has(it.idCustomField)) undefinedIds.add(it.idCustomField);
  const columns = CARD_HEAD.length + defined.size + undefinedIds.size;
  t.add('columns', columns);
  t.add('cells', j.cards.length * columns);
  // the characters of the rows as they are made (names repeated on every row): over the limit, the board is refused
  const cellChars = (v) => (typeof v === 'string' ? Math.min(v.length, CELL) : 12);
  const rowChars = (row) => { let k = 0; for (const v of row) k += cellChars(v); t.add('chars', k); };
  // a name longer than a cell holds is cut there and counted
  const nameOf = (v) => { const s0 = str(v); if (s0.length <= CELL) return s0; counts.namesCut++; let k = CELL; const c = s0.charCodeAt(k - 1); if (c >= 0xd800 && c <= 0xdbff) k--; return s0.slice(0, k); };

  // an id usable as a key: a string of 1 to MAX_ID characters; another value that is there is counted
  const idOf = (x) => { if (typeof x === 'string' && x.length && x.length <= MAX_ID) return x; if (x !== undefined && x !== null && x !== '') counts.badIds++; return null; };
  const keep = (map, id, v) => { if (id === null) return; if (map.has(id)) { counts.sameIds++; return; } map.set(id, v); };

  // ---------- what ids name ----------
  const lists = new Map(), listOrder = [];
  j.lists.forEach((l, at) => {
    if (!isObj(l)) { counts.skipped++; return; }
    const id = idOf(l.id);
    if (id === null || lists.has(id)) { if (id !== null) counts.sameIds++; return; }
    const x = { name: nameOf(l.name), closed: l.closed === true, pos: posOf(l.pos), at };
    lists.set(id, x); listOrder.push([id, x]);
    counts.lists++; if (x.closed) counts.listsArchived++;
  });
  listOrder.sort((a, b) => byPos(a[1], b[1]));
  const rank = new Map(listOrder.map(([id], k) => [id, k]));
  const labels = new Map();
  const labelName = (l) => (nameOf(l.name) || (str(l.color) ? `(${nameOf(l.color)})` : ''));
  for (const l of arr(j.labels)) if (isObj(l)) keep(labels, idOf(l.id), labelName(l)); else counts.skipped++;
  if (missing.includes('labels')) for (const c of j.cards) if (isObj(c)) for (const l of arr(c.labels)) if (isObj(l) && typeof l.id === 'string' && l.id.length <= MAX_ID && !labels.has(l.id)) labels.set(l.id, labelName(l));
  const members = new Map();
  for (const m of arr(j.members)) if (isObj(m)) keep(members, idOf(m.id), nameOf(m.fullName) || nameOf(m.username)); else counts.skipped++;
  const checklists = new Map(), byCard = new Map();
  checklistsIn.forEach((l, at) => {
    if (!isObj(l)) { counts.skipped++; return; }
    const id = idOf(l.id);
    const x = { name: nameOf(l.name), pos: posOf(l.pos), at, items: arr(l.checkItems), used: false };
    if (id === null || checklists.has(id)) { if (id !== null) counts.sameIds++; return; }
    checklists.set(id, x); counts.checklists++;
    const card = typeof l.idCard === 'string' ? l.idCard : null;
    if (card) { if (!byCard.has(card)) byCard.set(card, []); byCard.get(card).push(id); }
  });
  // custom fields in their order on the board; a name like a column above gets " (custom field)", a name twice " (2)"
  const fields = new Map(), names = [], taken = new Set(CARD_HEAD);
  fieldsIn.map((f, at) => (isObj(f) ? { f, pos: posOf(f.pos), at } : (counts.skipped++, null))).filter(Boolean).sort(byPos).forEach(({ f }) => {
    const id = idOf(f.id);
    if (id === null) return;
    if (fields.has(id)) { counts.sameIds++; return; }
    let name = nameOf(f.name) || `(custom field ${id})`;
    if (CARD_HEAD.includes(name)) { name += ' (custom field)'; counts.renamed++; }
    while (taken.has(name)) name += ' (2)';
    taken.add(name);
    const options = new Map();
    for (const o of arr(f.options)) if (isObj(o) && typeof o.id === 'string' && o.id.length <= MAX_ID && !options.has(o.id)) options.set(o.id, isObj(o.value) ? nameOf(o.value.text) : '');
    fields.set(id, { col: names.length, type: str(f.type), options });
    names.push(name);
  });
  // comments by card
  const said = new Map();
  actions.forEach((a, at) => {
    if (!isObj(a) || a.type !== 'commentCard') return;
    counts.comments++;
    const card = isObj(a.data) && isObj(a.data.card) && typeof a.data.card.id === 'string' ? a.data.card.id : null;
    if (!said.has(card)) said.set(card, []);
    said.get(card).push({ a, at });
  });

  // ---------- cards in board order: lists by position, then cards by position; a list the file lacks goes last ----------
  const board = nameOf(j.name);
  const order = [], lost = new Map();
  j.cards.forEach((c, at) => {
    if (!isObj(c)) { counts.skipped++; return; }
    const lid = typeof c.idList === 'string' && c.idList.length <= MAX_ID ? c.idList : null;
    let r = lid !== null && rank.has(lid) ? rank.get(lid) : null;
    if (r === null) { const k = lid === null ? '' : lid; if (!lost.has(k)) lost.set(k, listOrder.length + lost.size); r = lost.get(k); }
    order.push({ c, rank: r, pos: posOf(c.pos), at });
  });
  order.sort((a, b) => a.rank - b.rank || a.pos - b.pos || a.at - b.at);

  const cards = [], items = [], comments = [], extra = new Map(), cardIds = new Set(); // extra: a field id the file does not define -> its column after the defined ones, in the order the cards name them
  const total = order.length;
  let k = 0;
  for (const { c } of order) {
    if (onProgress && k % 2000 === 0) onProgress({ what: 'cards', done: k, total });
    k++;
    const notes = [], n = { labels: 0, members: 0, repeat: 0, checklists: 0, fields: 0, options: 0, dates: 0, odd: 0 };
    const text = (v) => { if (typeof v === 'string') return v; if (v !== undefined && v !== null) n.odd++; return ''; };
    const date = (v) => { if (v === undefined || v === null || v === '') return ['', '']; const s = utcShown(v); if (s !== null) return [s, v]; n.dates++; return ['', typeof v === 'string' ? v : '']; };
    const cid = idOf(c.id);
    if (cid !== null) { if (cardIds.has(cid)) counts.sameIds++; cardIds.add(cid); }
    const lidRaw = c.idList, lid = typeof lidRaw === 'string' && lidRaw.length <= MAX_ID ? lidRaw : null;
    if (lid === null && lidRaw !== undefined && lidRaw !== null) counts.badIds++;
    const list = lid !== null ? lists.get(lid) : undefined;
    if (!list) { counts.unknownList++; notes.push('list id not in the file'); }
    const listName = list ? list.name : lid || '';
    const closed = c.closed === true;
    const archived = closed ? 'yes' : list && list.closed ? 'list archived' : '';
    counts.cards++; if (closed) counts.cardsArchived++; else if (list && list.closed) counts.cardsInArchivedLists++;
    const name = text(c.name);
    // each id once (a repeat is counted, not shown again); a label with neither name nor color adds nothing
    const shownIds = (ids, map, key) => {
      const out = [], seen = new Set();
      for (const x of arr(ids)) {
        const id = idOf(x); if (id === null) continue;
        if (seen.has(id)) { n.repeat++; continue; }
        seen.add(id);
        if (map.has(id)) { const v = map.get(id); if (v) out.push(v); } else { out.push(id); n[key]++; }
      }
      return out.join(', ');
    };
    const labelText = shownIds(c.idLabels, labels, 'labels'), memberText = shownIds(c.idMembers, members, 'members');
    if (n.labels) { counts.unknownLabels += n.labels; notes.push(`label ids not in the file: ${n.labels}`); }
    if (n.members) { counts.unknownMembers += n.members; notes.push(`member ids not in the file: ${n.members}`); }
    if (n.repeat) { counts.repeatRefs += n.repeat; notes.push(`label or member ids listed more than once, shown once: ${n.repeat}`); }
    const [due, dueIso] = date(c.due), [start, startIso] = date(c.start), [last, lastIso] = date(c.dateLastActivity);
    const hasDue = c.due !== undefined && c.due !== null && c.due !== '';
    // checklists: the card's idChecklists, or (an export without them) the checklists that name the card
    const ids = Array.isArray(c.idChecklists) ? c.idChecklists : cid !== null ? byCard.get(cid) || [] : [];
    const mine = [];
    for (const x of ids) { const id = idOf(x); if (id === null) continue; const l = checklists.get(id); if (l) { if (!l.used) { l.used = true; mine.push(l); } } else n.checklists++; }
    if (n.checklists) { counts.unknownChecklists += n.checklists; notes.push(`checklist ids not in the file: ${n.checklists}`); }
    mine.sort(byPos);
    let done = 0, all = 0;
    for (const l of mine) {
      const its = l.items.map((it, at) => (isObj(it) ? { it, pos: posOf(it.pos), at } : (counts.skipped++, null))).filter(Boolean).sort(byPos);
      for (const { it } of its) {
        all++; counts.checkItems++;
        const ok = it.state === 'complete';
        if (ok) done++;
        const row = [board, listName, name, l.name, text(it.name), ok ? 'yes' : 'no', archived, cid || ''];
        rowChars(row); items.push(row);
      }
    }
    // comments in the file, oldest first; the card's badge says how many it has in all
    const found = cid !== null && said.has(cid) ? said.get(cid) : [];
    if (cid !== null) said.delete(cid);
    found.sort((x, y) => (str(x.a.date) < str(y.a.date) ? -1 : str(x.a.date) > str(y.a.date) ? 1 : x.at - y.at));
    for (const { a } of found) {
      const who = isObj(a.memberCreator) && (str(a.memberCreator.fullName) || str(a.memberCreator.username));
      const mid = idOf(a.idMemberCreator);
      const author = who || (mid !== null && members.has(mid) ? members.get(mid) : mid || '');
      if (!who && mid !== null && !members.has(mid)) counts.unknownMembers++;
      const body = isObj(a.data) && typeof a.data.text === 'string' ? a.data.text : null;
      if (body === null) counts.commentsNoText++;
      const [when, whenIso] = date(a.date);
      const row = [board, listName, name, author, when, whenIso, body || '', archived, cid || ''];
      rowChars(row); comments.push(row);
    }
    const badge = isObj(c.badges) && Number.isInteger(c.badges.comments) ? c.badges.comments : null;
    if (badge !== null && badge > found.length) { counts.commentsShort += badge - found.length; notes.push(`comments in this file: ${found.length} of ${badge}`); }
    const attachments = Array.isArray(c.attachments) ? c.attachments.length : isObj(c.badges) && Number.isInteger(c.badges.attachments) ? c.badges.attachments : '';
    // custom fields: a value in the field's column; a field the file does not define gets a column named by its id
    const custom = new Array(names.length + undefinedIds.size).fill('');
    for (const it of arr(c.customFieldItems)) {
      if (!isObj(it)) { counts.skipped++; continue; }
      const fid = idOf(it.idCustomField);
      if (fid === null) continue;
      const f = fields.get(fid), v = isObj(it.value) ? it.value : {};
      let out;
      if (f && f.type === 'list' || !f && it.idValue !== undefined) {
        const o = idOf(it.idValue);
        out = o === null ? '' : f && f.options.has(o) ? f.options.get(o) : (f && n.options++, o);
      } else if (f && f.type === 'date') out = date(v.date)[0] || str(v.date);
      else if (f && f.type === 'checkbox') out = v.checked === 'true' || v.checked === true ? 'yes' : 'no';
      else if (v.number !== undefined) out = typeof v.number === 'number' ? String(v.number) : text(v.number);
      else if (v.text !== undefined) out = text(v.text);
      else if (v.date !== undefined) out = date(v.date)[0] || str(v.date);
      else if (v.checked !== undefined) out = v.checked === 'true' || v.checked === true ? 'yes' : 'no';
      else out = '';
      if (f) custom[f.col] = out;
      else {
        n.fields++;
        let col = extra.get(fid);
        if (col === undefined) { col = extra.size; extra.set(fid, col); }
        custom[names.length + col] = out;
      }
    }
    if (n.fields) { counts.unknownFields += n.fields; notes.push(`custom field ids not in the file: ${n.fields}`); }
    if (n.options) { counts.unknownOptions += n.options; notes.push(`list options not in the file: ${n.options}`); }
    const desc = text(c.desc);
    if (n.dates) { counts.oddDates += n.dates; notes.push(`dates not readable, kept as written: ${n.dates}`); }
    if (n.odd) { counts.oddValues += n.odd; notes.push(`values that are not text, left empty: ${n.odd}`); }
    const url = typeof c.url === 'string' ? c.url : str(c.shortUrl);
    const row = [board, listName, name, labelText, memberText, due, start, hasDue ? (c.dueComplete === true ? 'yes' : 'no') : '', all ? `${done} of ${all}` : '',
      found.length, attachments, archived, desc, last, Number.isInteger(c.idShort) ? c.idShort : '', url, cid || '', dueIso, startIso, lastIso, notes.join('; ')];
    for (let i = 0; i < custom.length; i++) row.push(custom[i]);
    rowChars(row); cards.push(row);
  }
  for (const l of checklists.values()) if (!l.used) counts.checklistsLoose++;
  for (const list of said.values()) counts.commentsOtherCards += list.length;
  if (onProgress) onProgress({ what: 'cards', done: total, total });
  // chars: the characters of the rows made (for the page's limit on all boards together; not a note)
  return { name: board, fields: [...names, ...[...extra.keys()].map((id) => `(custom field ${id})`)], cards, items, comments, counts, missing, chars: t.used('chars') };
}
