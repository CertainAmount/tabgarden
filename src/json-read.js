// JSON to Excel: reads a JSON or JSON Lines file as a stream of pieces (never as one tree in memory). Written from the
// texts, not from another reader: RFC 8259 (The JavaScript Object Notation (JSON) Data Interchange Format: 2 grammar and
// white space, 3 values, 4 objects, 5 arrays, 6 numbers, 7 strings, 8.1 character encoding) and the JSON Lines text at
// jsonlines.org (one value per line, lines ended by \n). No DOM here: the worker (src/json-worker.js) and the Node tests
// (tests/json-to-excel.mjs) use the same code.
//
// Strict: a comment, a comma before } or ], a string in single quotes, NaN or Infinity, a number such as 01, .5 or 1.,
// a control character inside a string, or a second value after the first are refused with the line and the column of
// the first character that cannot be read there (research/json-to-excel/SOURCES.md, "Where a broken file stops").
// Lines end at \n, at \r\n (counted once) and at \r; a column is the count of characters (code points, not UTF-16
// units) before it on its line, plus 1. A place inside a \r\n pair (at its \n) is said as the place of its \r.
//
// The reader is one loop over the characters with a stack of its own (no call per level), so a file nested deep
// stops at LIMITS.depth with a sentence, never with the engine's stack. Pieces may end anywhere: inside a string, an
// escape (\u12|34), a number, a word (tr|ue), between the two halves of a \r\n, and the bytes of one character may be
// split between pieces (the decoder keeps them); tests/json-to-excel.mjs reads the same files in pieces of 1 byte to
// the whole file and wants the same events.

export class JsonError extends Error { constructor(code, info = {}) { super(code); this.name = 'JsonError'; this.code = code; this.info = info; } }

export const PIECE = 4 * 1048576; // bytes read at a time
export const LIMITS = {
  bytes: 90 * 1048576,   // one file or paste (measured: research/json-to-excel/limits.csv)
  depth: 1000,           // objects and arrays inside one another
  value: 16 * 1048576,   // characters of one string, key or number
};

// ---------- bytes to characters (RFC 8259 8.1) ----------
// UTF-8, with or without a byte order mark; a file that starts with the UTF-16 byte order mark is read as UTF-16.
export function encodingOf(head) {
  if (head[0] === 0xff && head[1] === 0xfe) return { label: 'utf-16le', bom: true, name: 'UTF-16' };
  if (head[0] === 0xfe && head[1] === 0xff) return { label: 'utf-16be', bom: true, name: 'UTF-16' };
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) return { label: 'utf-8', bom: true, name: 'UTF-8' };
  return { label: 'utf-8', bom: false, name: 'UTF-8' };
}

// The text of a file, piece by piece, to onText(text); onBytes(done, total) after each piece. Returns
// { encoding, unreadable }: unreadable = U+FFFD in the text less those the file holds as that character itself.
export async function readText(file, onText, { onBytes = () => {}, piece = PIECE, limits = LIMITS } = {}) {
  const total = file.size;
  if (total > limits.bytes) throw new JsonError('big', { limit: limits.bytes });
  const enc = encodingOf(new Uint8Array(await file.slice(0, 3).arrayBuffer()));
  const dec = new TextDecoder(enc.label); // (it takes the byte order mark away; a character split between pieces waits for its rest)
  const utf16 = enc.label !== 'utf-8', le = enc.label === 'utf-16le';
  let made = 0, written = 0, tail = new Uint8Array(0);
  const countMade = (t) => { for (let i = t.indexOf('�'); i >= 0; i = t.indexOf('�', i + 1)) made++; };
  for (let at = 0; at < total; at += piece) {
    const b = new Uint8Array(await file.slice(at, Math.min(total, at + piece)).arrayBuffer());
    // U+FFFD written in the file (EF BF BD; FD FF or FF FD at an even place), with the bytes left from the piece before
    const look = tail.length ? concat(tail, b) : b;
    if (!utf16) {
      let i = 0;
      for (; i + 2 < look.length; i++) if (look[i] === 0xef && look[i + 1] === 0xbf && look[i + 2] === 0xbd) { written++; i += 2; }
      tail = look.subarray(Math.min(i, look.length)); // the last one or two bytes not yet looked at as a start
    } else {
      let i = 0;
      for (; i + 1 < look.length; i += 2) if ((le && look[i] === 0xfd && look[i + 1] === 0xff) || (!le && look[i] === 0xff && look[i + 1] === 0xfd)) written++;
      tail = look.subarray(i); // an odd byte left over
    }
    tail = tail.slice();
    const t = dec.decode(b, { stream: true });
    countMade(t);
    if (t) onText(t);
    onBytes(Math.min(total, at + piece), total);
  }
  const t = dec.decode();
  countMade(t);
  if (t) onText(t);
  return { encoding: enc, unreadable: Math.max(0, made - written) };
}
const concat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a, 0); o.set(b, a.length); return o; };

// ---------- the reader ----------
// new Lexer(handler, { jsonl, skip, limits }); push(text) for each piece; end() at the end of the file.
// The handler is told: begin(1) an object, begin(2) an array, end(), key(text), scalar(kind, text) with kind 's' a
// string (as read; U+FFFD for each half of a UTF-16 pair written alone), 'n' a number (as written), 't' true, 'f' false,
// 'z' null.
// jsonl: each line is a value of its own, given as an item of one array (begin(2) first, end() at the end). A line that
// cannot be read is told to badLine({ line, col, code, index }) (index: its place among the \n-separated lines, from 1);
// the lines whose index is in skip (a Set) give no values: the page reads the file a second time without the lines
// found broken, so a line broken half way gives no half record.
// Without jsonl, a file that cannot be read throws a JsonError with { line, col } and one of these codes:
//   'value'    where a value should start, none can (a comment, a single quote, NaN, a word, a comma after [ or ,)
//   'key'      where a key should start (after { or ,), another character: a } after a comma, a name in single quotes
//   'colon'    after a key, no :
//   'comma'    after a value in an object or array, no , and no closing } or ]
//   'extra'    after the value of the file, more than white space (jsonlLike: the first value was on the first line and
//              a \n came before the second, as in a JSON Lines file)
//   'string'   a string that is not closed: the place of its opening quote
//   'control'  a control character (U+0000 to U+001F) inside a string: it must be written as \n, \t, \u0001
//   'escape'   a backslash followed by a character other than " \ / b f n r t u: the place of the backslash
//   'unicode'  \u not followed by four hexadecimal digits: the place of the u
//   'number'   a number that stops part way: - with no digit (the place of -), a . or e with no digit after it (the
//              place of the . or e)
//   'empty'    nothing but white space in the file
//   (atEnd: the file, or a JSON Lines line, ends there: inside an object or array, or right after a key or a colon)
//   'deep'     more than limits.depth objects and arrays inside one another (with limit)
//   'long'     a string, key or number longer than limits.value characters (with limit)
// (The places agree with Python's json module, 3.12, wherever it refuses: tests/json-to-excel.mjs.)
const S_VALUE = 0, S_ARR_FIRST = 1, S_OBJ_FIRST = 2, S_KEY = 3, S_COLON = 4, S_AFTER = 5, S_DONE = 6, S_STR = 7, S_NUM = 8, S_LIT = 9, S_SKIP = 10, S_START = 11;
const N_MINUS = 1, N_ZERO = 2, N_INT = 3, N_DOT = 4, N_FRAC = 5, N_E = 6, N_ESIGN = 7, N_EXP = 8;
const HALF = /[\ud800-\udfff]/;
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const ESC = new Map([[34, '"'], [92, '\\'], [47, '/'], [98, '\b'], [102, '\f'], [110, '\n'], [114, '\r'], [116, '\t']]);
const hexOf = (c) => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);
const WORDS = new Map([[116, 'true'], [102, 'false'], [110, 'null']]);

export class Lexer {
  constructor(h, { jsonl = false, skip = null, limits = LIMITS } = {}) {
    this.h = h; this.jsonl = jsonl; this.skip = skip; this.limits = limits;
    this.line = 1; this.col = 1; this.prevCR = false; this.crLine = 0; this.crCol = 0;
    this.stack = new Uint8Array(64); this.depth = 0;
    this.state = S_VALUE;
    this.halves = 0;      // halves written alone, read as U+FFFD
    this.records = 0;     // JSON Lines: lines read as a value
    this.blank = 0;       // JSON Lines: lines of white space only
    this.sawNl = false; this.nlBeforeEnd = false;
    // a token being read: its start and the parts of its text (a piece may end inside it)
    this.tLine = 0; this.tCol = 0; this.parts = []; this.groups = []; this.plen = 0; this.isKey = false;
    this.esc = 0; this.hex = 0; this.hexN = 0; this.escLine = 0; this.escCol = 0;
    this.num = 0; this.markCol = 0;
    this.lit = ''; this.litI = 0;
    this.lineIndex = 1; this.lineAny = false;
    if (jsonl) { h.begin(2); this.lineStart(); }
  }
  fail(code, line, col, extra = {}) {
    if (!this.jsonl || code === 'deep' || code === 'long') throw new JsonError(code, { line, col, ...extra });
    this.h.badLine({ line, col, code, index: this.lineIndex, ...extra });
    this.state = S_SKIP; this.depth = 0; this.parts = []; this.groups = []; this.plen = 0; this.esc = 0;
  }
  lineStart() { this.lineAny = false; this.depth = 0; this.state = this.skip && this.skip.has(this.lineIndex) ? S_SKIP : S_START; }
  // JSON Lines: the line ends at (line, col): the place of its \n (or of the \r of \r\n), or the end of the file
  lineEnd(line, col) {
    const st = this.state;
    if (st === S_NUM) this.numEnd();
    if (this.state === S_SKIP) return;
    if (this.state === S_START) { this.blank++; return; }
    if (this.state === S_DONE) { this.records++; return; }
    if (this.state === S_STR) {
      if (this.esc >= 2) this.fail('unicode', this.escLine, this.escCol + 1);
      else this.fail('string', this.tLine, this.tCol);
      return;
    }
    if (this.state === S_LIT) { this.fail('value', this.tLine, this.tCol); return; }
    if (this.state === S_VALUE && this.depth === 0) { this.blank++; return; }
    this.fail(this.state === S_COLON ? 'colon' : this.state === S_AFTER ? 'comma' : this.state === S_OBJ_FIRST || this.state === S_KEY ? 'key' : 'value', line, col, { atEnd: true });
  }
  // a \n outside a string (or ending a JSON Lines line)
  newline() {
    this.sawNl = true;
    if (this.jsonl) this.lineEnd(this.prevCR ? this.crLine : this.line, this.prevCR ? this.crCol : this.col);
    if (!this.prevCR) this.line++;
    this.col = 1; this.prevCR = false;
    if (this.jsonl) { this.lineIndex++; this.lineStart(); }
  }
  cr() { this.crLine = this.line; this.crCol = this.col; this.line++; this.col = 1; this.prevCR = true; this.lineAny = true; }
  push(text) {
    const n = text.length;
    let i = 0;
    while (i < n) {
      const st = this.state;
      if (st === S_STR) { i = this.inString(text, i); continue; }
      if (st === S_NUM) { i = this.inNumber(text, i); continue; }
      if (st === S_LIT) { i = this.inWord(text, i); continue; }
      if (st === S_SKIP) { i = this.skipLine(text, i); continue; }
      const c = text.charCodeAt(i);
      // white space between tokens (RFC 8259 2)
      if (c === 32 || c === 9) { this.col++; this.prevCR = false; this.lineAny = true; i++; continue; }
      if (c === 10) { this.newline(); i++; continue; }
      if (c === 13) { this.cr(); i++; continue; }
      this.prevCR = false; this.lineAny = true;
      this.token(c);
      if (this.state === S_SKIP) continue; // (a JSON Lines line found broken: the rest of it from this character)
      this.col++; i++;
    }
  }
  inString(text, i) {
    const n = text.length;
    if (this.esc) {
      const c = text.charCodeAt(i);
      if (this.esc === 1) {
        if (c === 10 && this.jsonl) { this.newline(); return i + 1; } // (the line ends inside the string)
        if (c === 117) { this.esc = 2; this.hex = 0; this.hexN = 0; this.col++; return i + 1; }
        const e = ESC.get(c);
        if (e === undefined) { this.fail('escape', this.escLine, this.escCol); return i; }
        this.addPart(e); this.esc = 0; this.col++; return i + 1;
      }
      const d = hexOf(c);
      if (d < 0) {
        if (c === 10 && this.jsonl) { this.newline(); return i + 1; }
        this.fail('unicode', this.escLine, this.escCol + 1); return i;
      }
      this.hex = this.hex * 16 + d; this.col++;
      if (++this.hexN === 4) { this.addPart(String.fromCharCode(this.hex)); this.esc = 0; }
      return i + 1;
    }
    // the run of plain characters up to the next quote, backslash or control character, in one slice
    let j = i, col = this.col;
    for (; j < n; j++) { const d = text.charCodeAt(j); if (d === 34 || d === 92 || d < 32) break; if (d < 0xdc00 || d > 0xdfff) col++; }
    if (j > i) this.addPart(j - i === n ? text : text.slice(i, j));
    this.col = col;
    if (j >= n) return j;
    const d = text.charCodeAt(j);
    if (d === 34) {
      let s = this.take();
      if (HALF.test(s)) s = s.replace(LONE, () => { this.halves++; return '�'; });
      this.col++;
      if (this.isKey) { this.h.key(s); this.state = S_COLON; } else { this.h.scalar('s', s); this.state = this.after(); }
      return j + 1;
    }
    if (d === 92) { this.esc = 1; this.escLine = this.line; this.escCol = this.col; this.col++; return j + 1; }
    if (d === 10 && this.jsonl) { this.newline(); return j + 1; }
    // a control character: its place (a \n after \r is not reached here: the \r is the first control character)
    this.fail('control', this.line, this.col);
    return j;
  }
  inNumber(text, i) {
    const n = text.length;
    for (; i < n; i++) {
      const c = text.charCodeAt(i), k = this.num, digit = c >= 48 && c <= 57;
      let next = 0;
      if (k === N_MINUS) next = c === 48 ? N_ZERO : digit ? N_INT : 0;
      else if (k === N_ZERO) next = c === 46 ? N_DOT : c === 101 || c === 69 ? N_E : 0;
      else if (k === N_INT) next = digit ? N_INT : c === 46 ? N_DOT : c === 101 || c === 69 ? N_E : 0;
      else if (k === N_DOT) next = digit ? N_FRAC : 0;
      else if (k === N_FRAC) next = digit ? N_FRAC : c === 101 || c === 69 ? N_E : 0;
      else if (k === N_E) next = c === 43 || c === 45 ? N_ESIGN : digit ? N_EXP : 0;
      else if (k === N_ESIGN) next = digit ? N_EXP : 0;
      else if (k === N_EXP) next = digit ? N_EXP : 0;
      if (!next) break;
      if (next === N_DOT || next === N_E) this.markCol = this.col;
      this.num = next; this.addPart(text[i]); this.col++;
    }
    if (i < n) this.numEnd(); // (the character that ended it is read again after the number)
    return i;
  }
  inWord(text, i) {
    const n = text.length;
    for (; i < n; i++) {
      if (text.charCodeAt(i) !== this.lit.charCodeAt(this.litI)) { this.fail('value', this.tLine, this.tCol); return i; }
      this.col++;
      if (++this.litI === this.lit.length) { this.h.scalar(this.lit === 'true' ? 't' : this.lit === 'false' ? 'f' : 'z', this.lit); this.state = this.after(); return i + 1; }
    }
    return i;
  }
  // a JSON Lines line not read, up to its \n
  skipLine(text, i) {
    const n = text.length;
    for (; i < n; i++) {
      const d = text.charCodeAt(i);
      if (d === 10) { this.newline(); return i + 1; }
      this.lineAny = true;
      if (d === 13) this.cr();
      else { this.prevCR = false; if (d < 0xdc00 || d > 0xdfff) this.col++; }
    }
    return i;
  }
  // a token starts with character c at this.line, this.col (the state is between tokens)
  token(c) {
    const line = this.line, col = this.col, h = this.h;
    let s = this.state;
    if (s === S_DONE) { this.fail('extra', line, col, { jsonlLike: !this.nlBeforeEnd && this.sawNl }); return; }
    if (s === S_START) s = this.state = S_VALUE;
    if (s === S_COLON) { if (c === 58) this.state = S_VALUE; else this.fail('colon', line, col); return; }
    if (s === S_AFTER) {
      const top = this.stack[this.depth - 1];
      if (c === 44) { this.state = top === 1 ? S_KEY : S_VALUE; return; }
      if ((c === 125 && top === 1) || (c === 93 && top === 2)) { this.depth--; h.end(); this.state = this.after(); return; }
      this.fail('comma', line, col); return;
    }
    if (s === S_OBJ_FIRST || s === S_KEY) {
      if (c === 34) { this.beginString(true, line, col); return; }
      if (c === 125 && s === S_OBJ_FIRST) { this.depth--; h.end(); this.state = this.after(); return; }
      this.fail('key', line, col); return;
    }
    // a value (S_VALUE, S_ARR_FIRST)
    if (c === 93 && s === S_ARR_FIRST) { this.depth--; h.end(); this.state = this.after(); return; }
    if (c === 123 || c === 91) {
      if (this.depth >= this.limits.depth) { this.fail('deep', line, col, { limit: this.limits.depth }); return; }
      if (this.depth === this.stack.length) { const b = new Uint8Array(this.stack.length * 2); b.set(this.stack); this.stack = b; }
      this.stack[this.depth++] = c === 123 ? 1 : 2;
      h.begin(c === 123 ? 1 : 2);
      this.state = c === 123 ? S_OBJ_FIRST : S_ARR_FIRST;
      return;
    }
    if (c === 34) { this.beginString(false, line, col); return; }
    if (c === 45 || (c >= 48 && c <= 57)) { this.state = S_NUM; this.num = c === 45 ? N_MINUS : c === 48 ? N_ZERO : N_INT; this.tLine = line; this.tCol = col; this.parts = [String.fromCharCode(c)]; this.groups = []; this.plen = 1; return; }
    const w = WORDS.get(c);
    if (w) { this.state = S_LIT; this.lit = w; this.litI = 1; this.tLine = line; this.tCol = col; return; }
    this.fail('value', line, col);
  }
  beginString(isKey, line, col) { this.state = S_STR; this.isKey = isKey; this.tLine = line; this.tCol = col; this.parts = []; this.groups = []; this.plen = 0; this.esc = 0; }
  addPart(s) {
    this.plen += s.length;
    if (this.plen > this.limits.value) this.fail('long', this.tLine, this.tCol, { limit: this.limits.value });
    this.parts.push(s);
    // (many small parts, as a long run of escapes gives: each 4,096 joined into one group, the groups joined once at
    // the end. Joining the parts into the text so far every 4,096 parts copied that text again each time: quadratic
    // in time, and a 3,000,000-character key took 115 MiB; 2026-12-17)
    if (this.parts.length > 4096) { this.groups.push(this.parts.join('')); this.parts = []; }
  }
  // the text of the token read, and a new one begins
  take() {
    const s = this.groups.length ? (this.groups.push(...this.parts), this.groups.join('')) : this.parts.length === 1 ? this.parts[0] : this.parts.join('');
    this.parts = []; this.groups = []; this.plen = 0;
    return s;
  }
  // the number read ends where it is (said when it cannot end there)
  numEnd() {
    const k = this.num;
    if (k === N_MINUS) { this.fail('number', this.tLine, this.tCol); return; }
    if (k === N_DOT || k === N_E || k === N_ESIGN) { this.fail('number', this.tLine, this.markCol); return; }
    const s = this.take();
    this.h.scalar('n', s);
    this.state = this.after();
  }
  // the state after a value: inside a container, a comma or its end; at the top, done
  after() {
    if (this.depth > 0) return S_AFTER;
    this.nlBeforeEnd = this.sawNl;
    return S_DONE;
  }
  end() {
    if (this.jsonl) {
      if (this.lineAny || this.state !== S_START) this.lineEnd(this.line, this.col);
      this.h.end();
      return;
    }
    if (this.state === S_NUM) this.numEnd();
    const st = this.state;
    if (st === S_DONE) return;
    if (st === S_STR) { if (this.esc >= 2) this.fail('unicode', this.escLine, this.escCol + 1); this.fail('string', this.tLine, this.tCol); }
    if (st === S_LIT) this.fail('value', this.tLine, this.tCol);
    if (st === S_VALUE && this.depth === 0) this.fail('empty', this.line, this.col);
    this.fail(st === S_COLON ? 'colon' : st === S_AFTER ? 'comma' : st === S_OBJ_FIRST || st === S_KEY ? 'key' : 'value', this.line, this.col, { atEnd: true });
  }
}

// ---------- numbers (research/json-to-excel/SOURCES.md, "Numbers") ----------
// A number as written -> how it goes into a cell: { t: 'n', v } a number cell, or { t: 's', v: text } kept as text as
// written, with why ('long': a whole number of 16 digits or more, which Excel would end in zeros after its 15th; 'range':
// a number outside what an Excel cell holds, 1e400 or 1e-400) and the counts: negZero (-0 and the like, a number cell 0),
// digits (a decimal with more than 15 significant digits: a number cell, which Excel shows with 15).
export const EXCEL_MAX = 9.99999999999999e307, EXCEL_MIN = 2.2250738585072014e-308;
export function numberCell(text) {
  let e = -1, dot = -1;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); if (c === 46) dot = i; else if (c === 101 || c === 69) { e = i; break; } }
  if (e < 0 && dot < 0) {
    const digits = text.charCodeAt(0) === 45 ? text.length - 1 : text.length;
    if (digits >= 16) return { t: 's', v: text, why: 'long' };
    if (text === '-0') return { t: 'n', v: 0, negZero: true };
    return { t: 'n', v: Number(text) };
  }
  const x = Number(text);
  const sig = significant(e < 0 ? text : text.slice(0, e));
  if (!Number.isFinite(x) || Math.abs(x) > EXCEL_MAX) return { t: 's', v: text, why: 'range' };
  if (x === 0 && sig > 0) return { t: 's', v: text, why: 'range' };
  if (x !== 0 && Math.abs(x) < EXCEL_MIN) return { t: 's', v: text, why: 'range' };
  if (x === 0) return { t: 'n', v: 0, negZero: text.charCodeAt(0) === 45 };
  return sig > 15 ? { t: 'n', v: x, digits: true } : { t: 'n', v: x };
}
// the significant digits of a mantissa as written (sign and point left out, zeros at both ends left out)
function significant(m) {
  let a = 0, b = m.length - 1;
  const z = (c) => c === 48 || c === 46 || c === 45;
  while (a <= b && z(m.charCodeAt(a))) a++;
  while (b >= a && z(m.charCodeAt(b))) b--;
  let n = 0;
  for (let i = a; i <= b; i++) if (m.charCodeAt(i) !== 46) n++;
  return n;
}

// a text in a date or time form, kept as written (ISO 8601 calendar dates, with a time and a zone or not)
const DATE_LIKE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:[T ][0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,9})?)?(?:Z|[+-][0-9]{2}:?[0-9]{2})?)?$/;
export const dateLike = (s) => s.length <= 40 && DATE_LIKE.test(s);
