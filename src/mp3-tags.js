// Fix MP3 Tag Encoding: what the page shows and writes for each file, without the page itself (tests/mp3-tags.mjs
// runs this in Node on the test files). The ID3 reading, the guess and the rewrite are the id3 engine's
// (src/id3/, a copy of bets/webtools/engines/id3/src).
//
// Nothing is fixed on its own: for each file the page lays out the fields whose bytes can be read another way, what
// players show now, and what the bytes read as in a few encodings side by side, with the likeliest one picked; the
// person checks the table and Start writes only what is picked. A copy is given only when the engine's own check
// says every byte outside the rewritten tags is the same as before (keptSame) and the fixed fields read back as
// written.
import { open, rewrite, guessAcross, FIX_ENCODINGS, LIMITS } from './id3/index.js';
import { decode1252 } from './id3/guess.js';

export { open, guessAcross, FIX_ENCODINGS, LIMITS };

export const COLUMNS = 4; // encodings side by side for one file (plus the picked one when it is not among them)
export const CELL = 200; // characters of a value shown in a cell (the whole value is written)

// The order of the picker: the encodings of most garbled tags first (Korean, Japanese, Chinese, Russian, Western),
// then the rest of the engine's list.
export const ORDER = ['euc-kr', 'shift_jis', 'gbk', 'big5', 'windows-1251', 'windows-1252', 'utf-8', 'windows-1250',
  'windows-1253', 'windows-1254', 'windows-1255', 'windows-1256', 'windows-1257', 'windows-874', 'koi8-r', 'iso-8859-1'];

const shownOf = (values, kind) => {
  const v = (values || []).filter((x) => x !== '');
  return kind === 'lang' || kind === 'usertext' ? v.join(': ') : v.join(' / ');
};
// What a field declared ISO-8859-1 looks like, for the "Shown now" column only: read as Windows-1252 (as most
// players on Windows show it) through the engine's table, not TextDecoder (Chromium 128 decodes 0x80-0x9F after 8 ASCII
// bytes as C1 controls). The five bytes Windows-1252 leaves undefined and every other control character are written
// as \x81 and so on, so they do not vanish (a Shift_JIS title looked like blanks). Unicode fields only get the
// controls written that way. The engine's values, and what is written, are not changed.
const hex2 = (c) => '\\x' + c.toString(16).toUpperCase().padStart(2, '0');
export function visible(s, latin) {
  let out = '';
  for (const ch of s) {
    let c = ch.codePointAt(0);
    if (latin && c >= 0x80 && c < 0xa0) { const w = decode1252(Uint8Array.of(c)).codePointAt(0); if (w >= 0xa0) { out += String.fromCodePoint(w); continue; } }
    out += c < 0x20 || (c >= 0x7f && c < 0xa0) ? hex2(c) : ch;
  }
  return out;
}
// a string cut to CELL characters (whole code points), with … when cut
export const cut = (s) => { const a = [...s]; return a.length > CELL ? a.slice(0, CELL).join('') + '…' : s; };

// One file: { rows, columns, guess, nothing, frameNames } from an opened doc.
// rows: the fields whose bytes the engine examined (bytes above ASCII, read as declared or as the bytes a wrong
// Latin-1 reading stands for), each { key, id, kind, tag, now, read: { encoding: text }, suspect, notExamined }.
// columns: the encodings that read every examined field and give something other than what players show, best
// first (the engine's file-wide ranking), at most COLUMNS.
export function fileModel(doc) {
  const rows = [];
  for (const f of doc.frames) {
    if (!f.readable || !f.values) continue;
    if (!(f.candidates && f.candidates.length) && !f.notExamined) continue;
    const read = {};
    for (const c of f.candidates || []) read[c.encoding] = shownOf(c.values, f.kind);
    rows.push({ key: f.key, id: f.id, kind: f.kind, tag: f.tag, description: f.kind === 'usertext' ? f.values[0] : '', now: shownOf(f.values, f.kind), nowShown: cut(visible(shownOf(f.values, f.kind).slice(0, 2 * CELL + 2), f.encoding === 'iso-8859-1')), /* only what a cell shows: a title can be megabytes */ read, suspect: !!f.suspect, notExamined: f.notExamined || null });
  }
  const examined = rows.filter((r) => !r.notExamined);
  const garbled = examined.filter((r) => r.suspect);
  // the fields an encoding must read to be offered: the garbled ones, or every examined one when none looks garbled
  const need = garbled.length ? garbled : examined;
  const differs = (enc) => examined.some((r) => r.read[enc] !== undefined && r.read[enc] !== r.now);
  const readsAll = (enc, list = garbled) => list.every((r) => r.read[enc] !== undefined);
  const ranked = (doc.guess.ranking || []).map((r) => r.encoding);
  const columns = [];
  for (const enc of [...ranked, ...ORDER]) {
    if (columns.length >= COLUMNS) break;
    if (!columns.includes(enc) && FIX_ENCODINGS.includes(enc) && readsAll(enc, need) && differs(enc)) columns.push(enc);
  }
  const suspect = rows.some((r) => r.suspect);
  // the file's own first guess, when it reads every garbled field and changes something
  const guess = doc.guess.encoding && !doc.guess.latin && suspect && readsAll(doc.guess.encoding) && differs(doc.guess.encoding) ? doc.guess.encoding : null;
  return { rows, columns, guess, confident: !!(guess && doc.guess.confident), suspect, nothing: !suspect, readsAll: (enc) => readsAll(enc), differs };
}

// The encoding picked for a file before anyone chooses: the batch choice when it reads the file's garbled fields;
// otherwise the file's own guess when it is confident; otherwise the guess over all chosen files (an album is usually
// tagged by one program) when that one is confident and reads the file; otherwise the file's own first guess. 'keep'
// when nothing looks garbled. A guess over files of several languages lands on a single-byte page that reads
// anything (seen: Windows-1251 for a Korean, a Japanese and a German file together), and is then not confident.
export function firstPick(m, { batch = 'auto', across = null } = {}) {
  if (m.nothing) return 'keep';
  if (batch === 'keep') return 'keep';
  if (batch !== 'auto' && m.readsAll(batch) && m.differs(batch)) return batch;
  if (m.confident) return m.guess;
  if (across && across.confident && m.readsAll(across.encoding) && m.differs(across.encoding)) return across.encoding;
  return m.guess || 'keep';
}

// The columns shown for a file: its own, with the picked encoding added when it is not among them.
export const columnsFor = (m, pick) => (pick && pick !== 'keep' && !m.columns.includes(pick) ? [...m.columns, pick] : m.columns);

// The engine changes for one file: every ticked field the encoding reads into other text. Returns
// { changes, skipped: [keys the encoding cannot read] }.
export function changesFor(m, pick, ticked) {
  const changes = {}, skipped = [];
  if (!pick || pick === 'keep') return { changes, skipped };
  for (const r of m.rows) {
    if (!ticked.has(r.key)) continue;
    if (r.notExamined) { changes[r.key] = { encoding: pick }; continue; } // too long to show; read as picked when written
    if (r.read[pick] === undefined) { skipped.push(r.key); continue; }
    if (r.read[pick] !== r.now) changes[r.key] = { encoding: pick };
  }
  return { changes, skipped };
}
// fields ticked at first: the ones that look garbled
// fields ticked at first: the ones that look garbled, and fields left out of the comparison by the per-file budget; a
// field over 64 KB (not shown, so it cannot be checked) is not ticked: the person can tick it
export const firstTicked = (m) => new Set(m.rows.filter((r) => (r.suspect || r.notExamined === 'budget') && r.notExamined !== 'too-long').map((r) => r.key));

// format: 'v23' (UTF-16 with a byte order mark, a new tag as ID3v2.3) or 'v24' (UTF-8 in ID3v2.4 tags, a new tag as
// ID3v2.4); an ID3v2.2 or 2.3 tag already in the file keeps its version and gets UTF-16 either way (no UTF-8 there).
// v1: 'keep' | 'remove'.
export const writeOptions = (format, v1) => ({ v24Text: format === 'v24' ? 'utf-8' : 'utf-16', newVersion: format === 'v24' ? 4 : 3, v1: v1 === 'remove' ? 'remove' : 'keep' });

// Writes one file. Returns { blob, rows, sha, notes } or { unchanged: true } (the picked fixes change no byte: for
// example only ID3v1 fields whose fixed text has nowhere to go) or { error: code }.
export async function fixFile(doc, changes, options) {
  if (!Object.keys(changes).length) return { unchanged: true };
  const out = await rewrite(doc, changes, options);
  if (out.error) return { error: out.error.code, key: out.error.key };
  // the engine's own check (rewrite refuses otherwise); asked again here so that no copy leaves without it
  if (out.keptSame !== true || !out.reread || out.reread.error) return { error: 'self-check-failed' };
  const fresh = out.parts.some((p) => p instanceof Uint8Array);
  if (!fresh && out.size === doc.size) return { unchanged: true, notes: out.notes };
  const blob = out.blob || new Blob([out.bytes]);
  const back = new Map(out.reread.frames.map((f) => [f.key, f]));
  const rows = [];
  for (const key of out.changed) {
    if (key.startsWith('v1.')) continue;
    const f = back.get(key);
    if (f) rows.push({ key, id: f.id, kind: f.kind, description: f.kind === 'usertext' ? f.values[0] : '', value: shownOf(f.values, f.kind), encoding: f.encoding });
  }
  // frames the engine added to an ID3v2 tag for fixed ID3v1 fields (or a new tag made for them)
  const before = new Set(doc.frames.map((f) => f.key));
  for (const f of out.reread.frames) if (f.tag !== 'v1' && !before.has(f.key) && f.values) rows.push({ key: f.key, id: f.id, kind: f.kind, value: shownOf(f.values, f.kind), encoding: f.encoding, added: true });
  // extra: bytes the old tag held after its frames (its size field said more), kept as they were right after the new
  // tag, where a reader now meets them before the audio
  const extra = (out.reread.audio.end - out.reread.audio.start) - (doc.audio.end - doc.audio.start);
  return { blob, rows, notes: out.notes, audioSame: out.audioSame, extra: Math.max(0, extra), sha: out.audioSha256Before, version: out.reread.versions.find((v) => v.startsWith('ID3v2')) || '' };
}

// A name for each copy: the chosen file's own name (so the copies can replace the originals), made safe for file
// systems, and unique inside one ZIP (" (2)" before the extension).
export function outNames(names) {
  const used = new Set(), out = [];
  for (const n of names) {
    const m = /\.(mp3|mp2|mpga|mpeg)$/i.exec(n);
    const stem = String(m ? n.slice(0, -m[0].length) : n).replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '');
    let s = [...stem].slice(0, 100).join('').trim() || 'file';
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s)) s = '_' + s; // names Windows reserves for devices
    const ext = m ? m[0] : '.mp3';
    let name = s + ext, k = 1;
    while (used.has(name.toLowerCase())) name = `${s} (${++k})${ext}`;
    used.add(name.toLowerCase());
    out.push(name);
  }
  return out;
}
