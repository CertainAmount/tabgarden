// Trello JSON to Excel in Node: the made-up boards of research/trello-json-to-excel/make_samples.py (expected.json is
// written from the generator's own board descriptions, not from the JSON) are read with the site's reader
// (src/trello-read.js) and written as .xlsx and CSV (src/trello-sheet.js); each copy is judged by
// research/trello-json-to-excel/check.py (zipfile, ElementTree and csv; nothing shared with the page), which is first
// given broken copies and must report each. Every count the reader keeps has a sentence; refusals, the limits, the
// memory of a board over the card limit and the time on long inputs are checked.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/trello-json-to-excel');
const R = await import(pathToFileURL(path.join(ROOT, 'src/trello-read.js')).href);
const S = await import(pathToFileURL(path.join(ROOT, 'src/trello-sheet.js')).href);
const fflate = await import(pathToFileURL(path.join(ROOT, 'node_modules/fflate/esm/index.mjs')).href);
const { TOOLS } = await import(pathToFileURL(path.join(ROOT, 'tools.mjs')).href);
const { linear } = await import(pathToFileURL(path.join(ROOT, 'tests/timing.mjs')).href);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-tr-'));
const DEV = path.join(tmp, 'samples'), OUT = path.join(tmp, 'out');
fs.mkdirSync(OUT);
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const bytesOf = (f) => new Uint8Array(fs.readFileSync(path.join(DEV, f)));
const doc = (f) => { const r = R.readBoard(bytesOf(f)); return r.error ? { name: f, why: r.error.code, code: r.error.code } : { name: f, read: r }; };
const check = (srcs, copy, keep) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--copy', copy, '--archived', keep ? 'keep' : 'leave', DEV, ...srcs], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 600000 }));
const names = Object.keys(EXP).sort();
const boards = names.filter((f) => !EXP[f].refuse);

// ---------- each file: read or refused with the expected reason ----------
{
  for (const f of names) {
    const r = R.readBoard(bytesOf(f));
    if (EXP[f].refuse) { eq(r.error && r.error.code, EXP[f].refuse, `${f}: refused as ${EXP[f].refuse}`); continue; }
    ok(!r.error, `${f}: read`);
    eq(r.name, EXP[f].board, `${f}: board name`);
    eq(r.fields, EXP[f].fields, `${f}: custom field columns`);
    eq([r.cards.length, r.items.length, r.comments.length], [EXP[f].cards.length, EXP[f].items.length, EXP[f].comments.length], `${f}: cards, items, comments`);
  }
  lines.push(`${boards.length} boards read and ${names.length - boards.length} files refused, each as expected.json says`);
}

// ---------- copies judged by check.py ----------
{
  const sets = [[boards, true, 'xlsx'], [boards, false, 'xlsx'], [boards, true, 'csv'], [['b02-ops-board.json', 'b01-product-launch.json'], false, 'csv'], [['b03-odd-board.json'], true, 'xlsx'], [['b04-old-export.json', 'r02-array.json', 'b05-empty-board.json'], true, 'xlsx']];
  let k = 0, cells = 0;
  for (const [srcs, keep, kind] of sets) {
    const docs = srcs.map(doc);
    const t = await S.table(docs, { archived: keep });
    const p = path.join(OUT, `c${k++}.${kind}`);
    const blob = kind === 'xlsx' ? await S.xlsxBlob(t, S.summary(docs), { fflate }) : (await S.csvBlob(t, {})).blob;
    fs.writeFileSync(p, Buffer.from(await blob.arrayBuffer()));
    const c = check(srcs, p, keep);
    ok(c.same && c.hyperlinks === 0 && c.formulas === 0, `${srcs} ${keep} ${kind}: ${JSON.stringify(c).slice(0, 1500)}`);
    if (kind === 'xlsx') ok(c.cell_kinds.other === 0, 'every cell text or number');
    cells += (c.rows_expected + 1) * c.header.length;
  }
  const m = JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--mutants', path.join(OUT, 'c0.xlsx'), DEV, ...boards], { encoding: 'utf8' }));
  eq([m.reported, m.mutants], [8, 8], 'check.py reports every broken copy: ' + JSON.stringify(m.each));
  lines.push(`${k} copies (.xlsx and CSV, archived kept and left out, all boards and some) the same as check.py (${cells} card cells); check.py reported ${m.reported} of ${m.mutants} broken copies`);
}

// ---------- custom fields named like an object's own members: names, values and column widths ----------
{
  const id = (n) => n.toString(16).padStart(24, '0'), names = ['__proto__', 'constructor', 'toString', 'Plain'];
  const b = { id: id(1), name: 'b', lists: [{ id: id(2), name: 'l', closed: false }], labels: [], members: [], checklists: [], actions: [], customFields: names.map((n, i) => ({ id: id(20 + i), name: n, type: 'text' })),
    cards: [{ id: id(3), name: 'c', idList: id(2), closed: false, labels: [], idMembers: [], idChecklists: [], customFieldItems: names.map((n, i) => ({ idCustomField: id(20 + i), value: { text: 'v' + i } })) }] };
  const docs = [{ name: 'own-names.json', read: R.readBoard(Buffer.from(JSON.stringify(b))) }], t = await S.table(docs);
  const xml = Buffer.from(fflate.unzipSync(new Uint8Array(await (await S.xlsxBlob(t, S.summary(docs), { fflate })).arrayBuffer()))['xl/worksheets/sheet1.xml']).toString();
  eq([t.header.slice(-4), t.rows[0].slice(-4)], [names, ['v0', 'v1', 'v2', 'v3']], 'fields named __proto__, constructor, toString keep their names and values');
  const widths = [...xml.matchAll(/<col [^>]*width="([^"]*)"/g)].map((m) => m[1]);
  eq([widths.length, widths.filter((w) => !/^\d+$/.test(w))], [t.header.length, []], 'every column width is a number, whatever the field is called');
}

// ---------- every count of the reader is said; every string the page uses is in tools.mjs ----------
{
  const r = R.readBoard(bytesOf('b03-odd-board.json'));
  const totals = ['lists', 'listsArchived', 'cards', 'cardsArchived', 'cardsInArchivedLists', 'checklists', 'checkItems', 'comments'];
  for (const k of Object.keys(r.counts)) ok(totals.includes(k) || k in S.NOTE_COUNT, `count ${k} is said`);
  eq(S.BOARD_NOTES.map((x) => x[0]).sort(), Object.keys(S.NOTE_COUNT).sort(), 'a sentence for each note count');
  const tool = TOOLS.find((t) => t.id === 'trello-json-to-excel'), strs = tool.strings.en;
  const page = fs.readFileSync(path.join(ROOT, 'src/tools/trello-json-to-excel.js'), 'utf8');
  for (const [, , key] of S.BOARD_NOTES) ok(strs[key], `tools.mjs has ${key}`);
  for (const m of page.matchAll(/\bT\.(tr\w+)/g)) ok(strs[m[1]], `tools.mjs has ${m[1]}`);
  for (const m of page.matchAll(/'(tr[A-Z]\w+)'/g)) ok(strs[m[1]], `tools.mjs has ${m[1]}`);
  const notes = S.boardNotes(r).join('; ');
  for (const w of ['label ids not in the file, kept as ids: 1', 'member ids not in the file, kept as ids: 1', 'comments on cards that are not in the file, left out: 1', 'ids given twice', 'custom fields named like a column'])
    ok(notes.includes(w), 'b03 notes: ' + w + ' in ' + notes);
  ok(S.boardNotes(R.readBoard(bytesOf('b04-old-export.json')))[0].startsWith('no section of labels, members, checklists, custom fields, actions (comments)'), 'b04: the sections it lacks');
  const b01 = R.readBoard(bytesOf('b01-product-launch.json'));
  eq(b01.counts.commentsShort, 4, 'b01: 4 comments the cards count and the file lacks');
  // a board whose export holds 1,000 actions: the note that older comments are not in it
  const j = JSON.parse(fs.readFileSync(path.join(DEV, 'b02-ops-board.json'), 'utf8'));
  j.actions = Array.from({ length: 1000 }, (_, i) => ({ id: 'a' + i, type: 'updateCard', date: '2026-11-01T00:00:00.000Z', data: {} }));
  ok(S.boardNotes(R.readBoard(JSON.stringify(j))).some((x) => x.startsWith('holds 1,000 actions')), '1,000 actions: said');
  lines.push(`every count said (${Object.keys(S.NOTE_COUNT).length} notes and ${totals.length} totals); page strings all in tools.mjs; 1,000 actions said`);
}

// ---------- limits, odd inputs ----------
{
  const L = R.LIMITS, b01 = bytesOf('b01-product-launch.json');
  for (const [k, code] of [['cards', 'too-many-cards'], ['items', 'too-many-items'], ['comments', 'too-many-comments'], ['fields', 'too-many-fields'], ['text', 'text-too-long'], ['bytes', 'too-large'], ['depth', 'too-deep']])
    eq(R.readBoard(b01, { limits: { ...L, [k]: 3 } }).error.code, code, `${k} over its limit: refused`);
  const odd = (j) => R.readBoard(JSON.stringify(j));
  eq(R.readBoard('['.repeat(3000000)).error.code, 'too-deep', '3,000,000 [ refused before JSON.parse'); eq(R.readBoard('{"a":"' + '['.repeat(1000) + '"}').error.code, 'not-trello', 'brackets inside a string are not nesting');
  eq(odd([]).error.code, 'not-trello', 'an array'); eq(odd(null).error.code, 'not-trello', 'null'); eq(odd({ lists: [], cards: [] }).error, undefined, 'an empty board is read');
  eq(odd({ lists: [{ _id: 'a' }], cards: [] }).error.code, 'not-trello', 'lists without ids');
  // ids as objects and numbers, an id of 1 MB, a name of 1 MB, keys named like object properties: no throw, counted
  const big = 'x'.repeat(1 << 20);
  const r = odd({ name: 'b', lists: [{ id: 'l', name: 'L' }, { id: { o: 1 }, name: 'bad' }, { id: 5 }], members: [{ id: big, fullName: 'Big' }, { id: '__proto__', fullName: 'Proto' }],
    cards: [{ id: 'c1', idList: 'l', name: big, idMembers: [big, '__proto__', 'constructor', 7], idLabels: 'not a list', customFieldItems: [{ idCustomField: 'hasOwnProperty', value: { text: 'v' } }] }, 3, null] });
  ok(!r.error, 'odd ids read');
  eq(r.cards[0][4], 'Proto, constructor', 'members: the long and the number id left out, __proto__ named, constructor kept as an id');
  ok(r.counts.badIds >= 4 && r.counts.skipped === 2 && r.counts.unknownFields === 1, 'odd ids counted: ' + JSON.stringify(r.counts));
  eq(r.fields, ['(custom field hasOwnProperty)'], 'a field id named like a property: its own column');
  // a board of 1,000,000 cards: refused by the card limit, in a process of its own (peak memory)
  const p = path.join(tmp, 'million.json');
  { const fd = fs.openSync(p, 'w'); fs.writeSync(fd, '{"name":"m","lists":[{"id":"l"}],"cards":['); for (let i = 0; i < 1e6; i += 10000) fs.writeSync(fd, Array.from({ length: 10000 }, (_, k) => `${i + k ? ',' : ''}{"id":"c${i + k}","idList":"l"}`).join('')); fs.writeSync(fd, ']}'); fs.closeSync(fd); }
  const c = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'src/trello-read.js')).href)}); const fs = await import('node:fs'); const r = m.readBoard(new Uint8Array(fs.readFileSync(${JSON.stringify(p)}))); console.log(JSON.stringify({ code: r.error && r.error.code, limit: r.error && r.error.limit, rss: process.resourceUsage().maxRSS }));`], { encoding: 'utf8', timeout: 300000 });
  const o = JSON.parse(c.stdout.trim().split('\n').pop());
  eq([o.code, o.limit], ['too-many-cards', 250000], 'a board of 1,000,000 cards: refused with the limit');
  const mb = Math.round(o.rss / 1024);
  ok(mb < 600, `1,000,000 cards: ${mb} MB at the peak`);
  lines.push(`limits refused (cards, items, comments, fields, text, size, nesting); odd ids, ids of 1 MB and keys such as __proto__ read without a throw; a board of 1,000,000 cards (${(fs.statSync(p).size / 1048576).toFixed(1)} MiB) refused at ${mb} MB peak`);
}

// ---------- the reviews' inputs (2026-12-03): columns, cells, repeated ids, long names; and the guards shown to matter ----------
// each case: [name, make the input, check the answer]; run on the site's reader and on copies with one guard taken out
const { BIG } = await import(pathToFileURL(path.join(ROOT, 'tests/trello-big.mjs')).href);
const cases = (Rm) => [
  ['8,000 cards, each with a custom field id the file does not define', () => BIG.fieldIds(8000), (r) => r.error && r.error.code === 'too-many-cells'],
  ['one card with 80,000 field ids the file does not define', () => BIG.oneCardIds(80000), (r) => r.error && r.error.code === 'too-many-columns'],
  ['one label id 100,000 times on a card', () => BIG.sameLabel(100000), (r) => !r.error && r.cards[0][3] === 'Label' && r.counts.repeatRefs === 99999],
  ['one label id 1,000,000 times on a card', () => BIG.sameLabel(1000000), (r) => !r.error && r.cards[0][3] === 'Label' && r.counts.repeatRefs === 999999],
  ['a list name of 1 MB on 100 cards', () => BIG.longList(1 << 20), (r) => !r.error && r.counts.namesCut === 1 && r.cards.every((c) => c[1].length === Rm.CELL) && r.chars < 4 * (1 << 20)],
];
{
  const tellOf = (Rm) => cases(Rm).map(([name, make, good]) => { let r; try { r = Rm.readBoard(make()); } catch (e) { r = { threw: String(e) }; } return [name, !r.threw && good(r), r]; });
  for (const [name, good, r] of tellOf(R)) ok(good, `${name}: ${JSON.stringify(r.error || r.threw || r.counts)}`);
  // the copies of a list name of 1 MB: each .xlsx and CSV under 4 times the input, every cell at most 32,767 characters
  const input = BIG.longList(1 << 20), docs = [{ name: 'long.json', read: R.readBoard(input) }], t = await S.table(docs);
  const csv = (await S.csvBlob(t, {})).blob, xlsx = await S.xlsxBlob(t, S.summary(docs), { fflate });
  ok(csv.size < 4 * input.length && xlsx.size < 4 * input.length, `a list name of 1 MB: CSV ${csv.size} and .xlsx ${xlsx.size} bytes for ${input.length} in`);
  // the page's notes say the new counts
  ok(S.boardNotes(R.readBoard(BIG.sameLabel(10))).some((x) => x.startsWith('label or member ids listed more than once on a card, shown once: 9')), 'repeats said');
  ok(S.boardNotes(docs[0].read).some((x) => x.startsWith('names longer than the 32,767 characters a cell holds, cut there: 1')), 'cut names said');
  // memory: each case in a process of its own (limit 400 MB at the peak)
  const rss = {};
  for (const [k, n] of [['fieldIds', 8000], ['oneCardIds', 80000], ['sameLabel', 1000000], ['longList', 1 << 20]]) {
    const c = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'src/trello-read.js')).href)}); const t = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'tests/trello-big.mjs')).href)}); const r = m.readBoard(t.BIG.${k}(${n})); console.log(JSON.stringify({ code: r.error && r.error.code, rss: process.resourceUsage().maxRSS, cpu: process.cpuUsage().user / 1000 }));`], { encoding: 'utf8', timeout: 300000 });
    const o = JSON.parse(c.stdout.trim().split('\n').pop());
    rss[k] = Math.round(o.rss / 1024);
    ok(rss[k] < 400, `${k}: ${rss[k]} MB`);
  }
  // mutants: a copy of the reader with one guard taken out must fail one of the cases above
  const M = path.join(tmp, 'mutants');
  const guards = [
    ['the limit on cells', "  t.add('cells', j.cards.length * columns);\n", ''],
    ['the limit on columns', "  t.add('columns', columns);\n", ''],
    ['each id once on a card', 'if (seen.has(id)) { n.repeat++; continue; }', ''],
    ['names cut at a cell', 'if (s0.length <= CELL) return s0;', 'return s0;'],
    ['the count of the rows\' characters', "t.add('chars', k);", ''],
  ];
  const src = fs.readFileSync(path.join(ROOT, 'src/trello-read.js'), 'utf8');
  let caught = 0;
  for (const [i, [name, from, to]] of guards.entries()) {
    const dir = path.join(M, String(i), 'src');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'src/heavy.js'), path.join(dir, 'heavy.js'));
    ok(src.includes(from), `mutant ${name}: the guard is in the reader`);
    fs.writeFileSync(path.join(dir, 'trello-read.js'), src.replace(from, to));
    const Rm = await import(pathToFileURL(path.join(dir, 'trello-read.js')).href);
    let lim = Rm.LIMITS;
    if (name.startsWith('the count')) lim = { ...Rm.LIMITS, chars: 1000 }; // (a small limit: the case of a 1 MB name passes it with the guard, not without)
    const failed = name.startsWith('the count') ? !(Rm.readBoard(BIG.longList(1 << 20), { limits: lim }).error) : tellOf(Rm).some(([, good]) => !good);
    ok(failed, `mutant without ${name}: a case fails`);
    if (failed) caught++;
  }
  ok(R.readBoard(BIG.longList(1 << 20), { limits: { ...R.LIMITS, chars: 1000 } }).error.code === 'output-too-large', 'the characters of the rows over a small limit: refused');
  lines.push(`the review's inputs: 8,000 cards of other field ids and one card of 80,000 refused (cells, columns), one label id 100,000 and 1,000,000 times shown once, a 1 MB list name cut (CSV ${csv.size}, .xlsx ${xlsx.size} bytes for ${input.length} in); peak MB ${JSON.stringify(rss)}; ${caught} of ${guards.length} mutants without a guard caught`);
}

// ---------- time: linear in the input (tests/timing.mjs: processor time, the ratio of two sizes) ----------
{
  const board = (k) => JSON.stringify({ name: 'b', lists: [{ id: 'l', name: 'L' }], labels: [{ id: 'lb', name: 'Label' }], members: [{ id: 'm', fullName: 'M' }],
    checklists: Array.from({ length: k }, (_, i) => ({ id: 'k' + i, checkItems: [{ id: 'i' + i, name: 'x', state: 'complete' }] })),
    actions: Array.from({ length: k }, (_, i) => ({ type: 'commentCard', date: '2026-01-01T00:00:00.000Z', data: { text: 't', card: { id: 'c' + i } } })),
    cards: Array.from({ length: k }, (_, i) => ({ id: 'c' + i, idList: 'l', name: 'n', pos: k - i, idLabels: ['lb', 'zz'], idMembers: ['m'], idChecklists: ['k' + i], due: '2026-12-03T10:00:00.000Z' })) });
  const a = await linear((c, m) => ok(c, m), { name: 'cards with labels, members, a checklist and a comment each', make: (k) => { const s = board(k / 100); return () => R.readBoard(s); }, sizes: [1000000, 3000000] });
  const many = (k) => JSON.stringify({ name: 'b', lists: [{ id: 'l' }], cards: [{ id: 'c', idList: 'l', idLabels: Array.from({ length: k }, (_, i) => 'x' + i) }] });
  const b = await linear((c, m) => ok(c, m), { name: 'one card with many label ids not in the file', make: (k) => { const s = many(k / 10); return () => R.readBoard(s); }, sizes: [1000000, 3000000] });
  const c = await linear((c2, m) => ok(c2, m), { name: 'cards each naming a field id the file does not define', make: (k) => { const s2 = BIG.fieldIds(k / 100); return () => R.readBoard(s2); }, sizes: [1000000, 3000000] });
  const d = await linear((c2, m) => ok(c2, m), { name: 'one card naming many field ids', make: (k) => { const s2 = BIG.oneCardIds(k / 50); return () => R.readBoard(s2); }, sizes: [1000000, 3000000] });
  const e = await linear((c2, m) => ok(c2, m), { name: 'one label id many times', make: (k) => { const s2 = BIG.sameLabel(k / 5); return () => R.readBoard(s2); }, sizes: [1000000, 3000000] });
  lines.push(`processor time: cards ${a.a.toFixed(0)}/${a.b.toFixed(0)} ms, label ids ${b.a.toFixed(0)}/${b.b.toFixed(0)} ms, other field ids on cards ${c.a.toFixed(0)}/${c.b.toFixed(0)}, on one card ${d.a.toFixed(0)}/${d.b.toFixed(0)}, one label repeated ${e.a.toFixed(0)}/${e.b.toFixed(0)} ms (3 times the input each)`);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`trello: ${n} checks passed`);
