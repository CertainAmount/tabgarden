// BibTeX to CSV or Excel: from what src/bib-read.js read to what the page shows (the first rows, the places to check)
// and to the copies: a CSV of the entries, or an .xlsx with the sheets Entries, Problems (when there are any) and
// Notes. The .xlsx and CSV writers are WhatsApp Chat to Excel's (src/wa-chat-sheet.js Book and Csv: every text a text
// cell, no formulas, no links; the CSV UTF-8 with a byte order mark, its formula-like cells counted by
// src/safe-out.js csvFormula), handed to saveCopy by its caller, so the page itself (which shows what was read and does
// not write) does not load them. No DOM here: the page, its worker (src/bib-worker.js) and the Node tests use it.
import { BibReader, BibError, LIMITS, columns, cellsOf, rowsOf, CELL, KINDS, isOthers } from './bib-read.js';
import { splitNames, texText } from './bib-tex.js';
import { csvFormula } from './safe-out.js';

export const PREVIEW = 50; // rows shown on the page
export const LISTED = 20; // problems the page shows in its list (the .xlsx lists up to LIMITS.listed)
export const XLSX_ROWS = 1048575; // rows of an Excel sheet under its header (1,048,576 rows in all)
export const OUT_CHARS = 160 * 1048576; // characters written into one copy (counted row by row before each is written)

// the words of each kind of problem: the page's list, the Problems sheet
export const PROBLEM_WORDS = {
  unreadable: 'Not read', block: 'Block not read (@string, @preamble or @comment)', undefined: 'Abbreviation not defined before use (kept as its name)', repeated: 'Field given twice (the first is used)',
  duplicate: 'Same citation key as an earlier entry', missing: 'crossref names no entry in the files (nothing copied)',
  loop: 'crossref goes round in a ring (nothing copied)', year: 'Year is not a number',
};
// what is said about the files, on the page and on the Notes sheet: [count, sentence ({n}), said first (the table
// leaves something out or shows it otherwise)]; the counts of the copy itself (cut, math, commands) come with the copy
export const NOTES = [
  ['unreadable', 'Entries not read (a brace, quote or mark is missing), each listed with its line: {n}', true],
  ['badBlocks', '@string, @preamble and @comment blocks not read (a brace, quote or mark is missing), each listed with its line: {n}', true],
  ['deep', 'Entries and blocks not read because their braces are nested deeper than {limit} levels, more than this page reads: {n}', true],
  ['duplicates', 'Citation keys given more than once (every row is kept; each later one is listed): {n}', true],
  ['repeated', 'Fields given twice in one entry (the first is used, the later listed): {n}', true],
  ['undefined', 'Abbreviations not defined with @string before use, kept as their names and listed: {n}', true],
  ['missing', 'crossref fields that name a key not in the files, listed (nothing copied): {n}', true],
  ['loops', 'Entries whose crossref goes round in a ring, listed (nothing copied): {n}', true],
  ['years', 'Years that are not only digits, listed: {n}', true],
  ['latin', 'Files that are not UTF-8, read as Windows-1252 (check their accented letters): {n}', true],
  ['cut', 'Cells longer than the 32,767 characters of an Excel cell, cut there: {n}', true],
  ['renamed', 'Fields named like a column of this table, with “(field)” after the name: {n}', false],
  ['etal', 'Author lists that end with “and others” (et al.); with one row per author, “others” gets no row of its own: {n}', false],
  ['math', 'Math between $ signs, kept as written: {n}', false],
  ['commands', 'LaTeX commands this page does not turn into text, kept as written with the braces after them: {n}', false],
  ['inherited', 'Entries that took fields from the entry their crossref names (see the Inherited from crossref column): {n}', false],
  ['blocks', 'Comments, @preamble blocks and text between entries, not rows of the table: {n}', false],
  ['strings', 'Abbreviations defined with @string and put into the values: {n}', false],
];
export const NOTE_COUNT = {
  unreadable: (c) => c.unreadable, badBlocks: (c) => c.badBlocks, deep: (c) => c.deep, etal: (c) => c.etal, duplicates: (c) => c.duplicates, repeated: (c) => c.repeated, undefined: (c) => c.undefined, missing: (c) => c.missing,
  loops: (c) => c.loops, years: (c) => c.years, latin: (c) => c.latin, cut: (c) => c.cut, renamed: (c) => c.renamed, math: (c) => c.math,
  commands: (c) => c.commands, inherited: (c) => c.inherited, blocks: (c) => c.blocks, strings: (c) => c.strings,
};
const num = (n) => Number(n).toLocaleString('en-US');
// each kind of problem -> its count in the reader's counts
export const KIND_COUNT = { unreadable: 'unreadable', block: 'badBlocks', undefined: 'undefined', repeated: 'repeated', duplicate: 'duplicates', missing: 'missing', loop: 'loops', year: 'years' };
// [{ text, first }] for the counts given (those that are 0 say nothing)
export function notesOf(counts, keys = null) {
  const out = [];
  for (const [k, w, first] of NOTES) {
    if (keys && !keys.includes(k)) continue;
    const n = NOTE_COUNT[k](counts);
    if (!n) continue;
    let text = w.replace('{n}', num(n)).replace('{limit}', num(LIMITS.depth));
    if (k === 'inherited') text += ` (${num(counts.inheritedFields)} fields in all)`;
    out.push({ text, first });
  }
  return out;
}
// the counts known once the files are read (the others come with a copy)
export const READ_KEYS = ['unreadable', 'badBlocks', 'deep', 'duplicates', 'repeated', 'undefined', 'missing', 'loops', 'years', 'latin', 'renamed', 'etal', 'inherited', 'blocks', 'strings'];
// the counts of a kind of problem: each place is on the list (the page says these numbers only when its list is cut)
export const LISTED_KEYS = Object.values(KIND_COUNT);
export const COPY_KEYS = ['cut', 'math', 'commands'];
// what every copy says (the Notes sheet, and the page after saving)
export const COPY_SAYS = [
  'Accents and special letters written in LaTeX ({\\"u}, \\o, \\ss …) are turned into the letters; dashes (--, ---) and quotes (``, \'\') stay as written.',
  'url, doi, eprint, file and pdf are copied as written; abbreviations (@string, jan to dec) are put in; names in author and editor are split at “ and ” and joined with “; ”.',
];

// Files ([{ name, size }]: File or Blob) over the bytes the reader takes, refused by their size before they are read:
// { error: { code, limit, file } }, or null
export function sizeRefusal(files, limits = LIMITS) {
  let total = 0;
  for (const f of files) {
    if (f.size > limits.fileBytes) return { error: { code: 'file-bytes', limit: limits.fileBytes, file: f.name } };
    total += f.size;
    if (total > limits.totalBytes) return { error: { code: 'total-bytes', limit: limits.totalBytes, file: f.name } };
  }
  return null;
}

// Read files [{ name, bytes }] in order as one file. Returns { res, reader } or { error: { code, limit, file } }; files
// that are empty are left out with their name (skipped), and a choice with no entry and nothing to check is refused. A
// choice whose entries could none be read is a result with no rows (res.entries empty), so the page lists them.
export function readAll(files, tell = null, limits = LIMITS) {
  const reader = new BibReader({ limits }), skipped = [];
  const total = files.reduce((a, f) => a + f.bytes.length, 0);
  let before = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (!f.bytes.length) { skipped.push({ name: f.name, code: 'empty' }); continue; }
    try {
      reader.read(f.name, f.bytes, tell ? (done, n, entries) => tell({ what: 'read', index: i + 1, count: files.length, name: f.name, done: before + Math.round((done / Math.max(1, n)) * f.bytes.length), total, entries }) : null);
    } catch (e) {
      if (e instanceof BibError) return { error: { code: e.code, limit: e.info.limit, file: f.name } };
      throw e;
    }
    before += f.bytes.length;
  }
  const res = reader.done();
  if (!res.entries.length && !res.counts.problemsFound) return { error: { code: skipped.length === files.length ? 'empty' : 'no-entries', file: files.length === 1 ? files[0].name : '' }, skipped };
  res.skipped = skipped;
  res.noEntries = res.files.filter((f) => f.entries === 0 && f.unread === 0).map((f) => f.name);
  res.counts.renamed = columns(res).renamed;
  // rows of a copy with one row per author (an entry without authors keeps one; an "others" at the end is no author)
  let perAuthor = 0;
  for (const [m] of res.merged) {
    const a = m.get('author');
    if (a === undefined) { perAuthor++; continue; }
    const names = splitNames(a), etal = names.length > 0 && isOthers(texText(names[names.length - 1], null));
    if (etal) res.counts.etal++;
    perAuthor += Math.max(1, names.length - (etal ? 1 : 0));
  }
  res.rowsPerAuthor = perAuthor;
  return { res, reader };
}

// What the page needs to show (sent from the worker; the entries stay there): the columns, the first rows, the first
// problems, the counts
export function viewOf(res) {
  const cols = columns(res), preview = [];
  for (let k = 0; k < Math.min(PREVIEW, res.entries.length); k++) preview.push(rowsOf(res, k, cols, cellsOf(res, k, null))[0].map(String));
  return {
    files: res.files.map((f) => ({ name: f.name, encoding: f.encoding, bytes: f.bytes, entries: f.entries })), skipped: res.skipped, noEntries: res.noEntries,
    head: cols.head, preview, entries: res.entries.length, rowsPerAuthor: res.rowsPerAuthor, counts: res.counts,
    problems: res.problems.slice(0, LISTED).map((p) => [res.files[p[0]].name, p[1], p[2], p[3], p[4]]), problemsTotal: res.counts.problemsFound,
    columns: cols.head.length,
  };
}

// a problem as one line of words: "Line 12 · key: Same citation key as an earlier entry (line 3)"
export function problemLine(p, many) {
  const [file, line, key, kind, detail] = p;
  const where = many ? `${file} line ${num(line)}` : `Line ${num(line)}`;
  return `${where}${key ? ` · ${key}` : ''}: ${PROBLEM_WORDS[kind]}${detail !== '' && detail !== undefined ? ` (${detail})` : ''}`;
}

// The copy. job: { out: 'xlsx' | 'csv', perAuthor, writers: { Book, Csv } of src/wa-chat-sheet.js, fflate }. tell({ what: 'save', done, total }) (entries). Returns
// { blob, rows, formulas, counts: { cut, math, commands } } or throws BibError ('rows': too many rows for a sheet,
// 'output': more characters than a copy holds).
export function saveCopy(res, { out, perAuthor = false, writers, fflate = null, tell = null, outChars = OUT_CHARS } = {}) {
  const { Book, Csv } = writers;
  const cols = columns(res, { perAuthor }), counts = { cut: 0, math: 0, commands: 0 };
  const total = res.entries.length, many = res.files.length > 1;
  const rows = perAuthor ? res.rowsPerAuthor : total;
  if (!total) throw new BibError('nothing');
  if (out === 'xlsx' && rows > XLSX_ROWS) throw new BibError('rows', { limit: XLSX_ROWS, rows });
  const book = out === 'xlsx' ? new Book(fflate) : null, csv = out === 'xlsx' ? null : new Csv(cols.head);
  if (book) book.sheet('Entries', cols.head);
  let written = 0, chars = 0;
  const step = Math.max(1, Math.floor(total / 64));
  if (tell) tell({ what: 'save', done: 0, total });
  for (let k = 0; k < total; k++) {
    const made = cellsOf(res, k, counts);
    for (const v of made.cells.values()) if (v.length > CELL) counts.cut++;
    for (const row of rowsOf(res, k, cols, made)) {
      for (const v of row) chars += typeof v === 'string' ? v.length : 8;
      if (chars > outChars) throw new BibError('output', { limit: outChars });
      if (book) book.row(row); else csv.row(row);
      written++;
    }
    if (tell && (k + 1) % step === 0) tell({ what: 'save', done: k + 1, total });
  }
  if (tell) tell({ what: 'save', done: total, total });
  const all = { ...res.counts, ...counts };
  // (the header too: a field's name may start like a formula)
  if (!book) return { blob: csv.blob(), rows: written, formulas: csv.formulas + cols.head.filter((h) => h && csvFormula(h)).length, counts };
  if (res.problems.length) {
    book.sheet('Problems', [...(many ? ['File'] : []), 'Line', 'Citation key', 'Problem', 'Detail']);
    for (const p of res.problems.slice(0, LIMITS.listed)) book.row([...(many ? [res.files[p[0]].name] : []), p[1], p[2], PROBLEM_WORDS[p[3]], p[4]]);
  }
  book.sheet('Notes', ['What', 'Value'], false);
  for (const r of notesRows(res, all, written, perAuthor)) book.row(r);
  return { blob: book.blob(), rows: written, formulas: 0, counts };
}

// the Notes sheet: the files, the counts, every note
export function notesRows(res, counts, rows, perAuthor) {
  const out = [];
  for (const f of res.files) out.push([`File: ${f.name}`, `${num(f.entries)} entries, read as ${f.encoding === 'utf-16' ? 'UTF-16' : f.encoding === 'utf-8' ? 'UTF-8' : 'Windows-1252'}`]);
  for (const s of res.skipped || []) out.push([`File: ${s.name}`, 'empty (0 bytes), not read']);
  out.push(['Entries', res.entries.length], ['Rows of the Entries sheet', rows], ['One row per author', perAuthor ? 'yes' : 'no']);
  const found = counts.problemsFound, listed = Math.min(res.problems.length, LIMITS.listed);
  out.push(['Problems found', found]);
  if (found > listed) out.push([`The Problems sheet lists the first ${num(listed)} found, in line order; all ${num(found)} are counted here.`]);
  for (const k of KINDS) { const n = counts[KIND_COUNT[k]]; if (n) out.push([`  ${PROBLEM_WORDS[k]}`, n]); }
  for (const x of notesOf(counts)) out.push([x.text]);
  for (const x of COPY_SAYS) out.push([x]);
  return out;
}
