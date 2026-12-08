// Lexer and object parser for PDF syntax (ISO 32000-1:2008, 7.2 and 7.3).
// Every parsed value keeps the byte range it came from (buf, s, e), so a value
// that the engine does not change can be written back byte for byte.

export class PdfError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

const WS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
const DELIM = new Uint8Array(256);
for (const c of '()<>[]{}/%') DELIM[c.charCodeAt(0)] = 1;

export const isWhite = (c) => WS[c] === 1;
export const isDelim = (c) => DELIM[c] === 1;
const isRegular = (c) => WS[c] === 0 && DELIM[c] === 0;

const MAX_DEPTH = 64;
const MAX_STRING = 1 << 24;

function latin1(buf, s, e) {
  let out = '';
  for (let i = s; i < e; i += 4096) {
    out += String.fromCharCode.apply(null, buf.subarray(i, Math.min(e, i + 4096)));
  }
  return out;
}

export class Parser {
  constructor(buf, pos = 0, end = buf.length) {
    this.buf = buf;
    this.pos = pos;
    this.end = end;
  }

  skipWs() {
    const b = this.buf;
    while (this.pos < this.end) {
      const c = b[this.pos];
      if (WS[c]) this.pos++;
      else if (c === 37) { // % comment
        while (this.pos < this.end && b[this.pos] !== 10 && b[this.pos] !== 13) this.pos++;
      } else break;
    }
  }

  // Reads a run of regular characters at the current position (no skipping).
  readRegular() {
    const s = this.pos;
    while (this.pos < this.end && isRegular(this.buf[this.pos])) this.pos++;
    return latin1(this.buf, s, this.pos);
  }

  // Peeks the next keyword or number token without consuming it.
  peekWord() {
    const save = this.pos;
    this.skipWs();
    const w = this.pos < this.end && isRegular(this.buf[this.pos]) ? this.readRegular() : '';
    this.pos = save;
    return w;
  }

  // Reads a non-negative integer token; returns -1 if the next token is not one.
  readUint() {
    this.skipWs();
    const b = this.buf;
    const s = this.pos;
    let v = 0;
    while (this.pos < this.end && b[this.pos] >= 48 && b[this.pos] <= 57) {
      v = v * 10 + (b[this.pos] - 48);
      this.pos++;
    }
    if (this.pos === s || (this.pos < this.end && isRegular(b[this.pos])) || v > Number.MAX_SAFE_INTEGER) {
      this.pos = s;
      return -1;
    }
    return v;
  }

  expectWord(word, code = 'syntax') {
    this.skipWs();
    const s = this.pos;
    const w = this.readRegular();
    if (w !== word) {
      this.pos = s;
      throw new PdfError(code, `expected "${word}" at byte ${s}`);
    }
  }

  parseValue(depth = 0) {
    if (depth > MAX_DEPTH) throw new PdfError('too-deep', 'objects nested too deeply');
    this.skipWs();
    const b = this.buf;
    const s = this.pos;
    if (s >= this.end) throw new PdfError('syntax', 'unexpected end of data');
    const c = b[s];
    if (c === 47) return this.parseName();
    if (c === 40) return this.parseLiteral();
    if (c === 60) {
      if (b[s + 1] === 60) return this.parseDict(depth);
      return this.parseHex();
    }
    if (c === 91) {
      this.pos++;
      const items = [];
      for (;;) {
        this.skipWs();
        if (this.pos >= this.end) throw new PdfError('syntax', 'unterminated array');
        if (b[this.pos] === 93) { this.pos++; break; }
        items.push(this.parseValue(depth + 1));
      }
      return { t: 'arr', v: items, buf: b, s, e: this.pos };
    }
    if (!isRegular(c)) throw new PdfError('syntax', `unexpected byte ${c} at ${s}`);
    const w = this.readRegular();
    if (w === 'true' || w === 'false') return { t: 'bool', v: w === 'true', buf: b, s, e: this.pos };
    if (w === 'null') return { t: 'null', buf: b, s, e: this.pos };
    if (/^[+-]?(\d+(?:\.\d*)?|\.\d+)$/.test(w)) {
      const v = Number(w);
      const isInt = /^[+-]?\d+$/.test(w);
      if (isInt && v >= 0 && Number.isSafeInteger(v)) {
        // maybe "n g R"
        const save = this.pos;
        const g = this.readUint();
        if (g >= 0) {
          this.skipWs();
          if (this.buf[this.pos] === 82 && (this.pos + 1 >= this.end || !isRegular(this.buf[this.pos + 1]))) {
            this.pos++;
            return { t: 'ref', n: v, g, buf: b, s, e: this.pos };
          }
        }
        this.pos = save;
      }
      return { t: 'num', v, int: isInt, buf: b, s, e: this.pos };
    }
    this.pos = s;
    throw new PdfError('syntax', `unexpected token "${w.slice(0, 20)}" at byte ${s}`);
  }

  parseName() {
    const b = this.buf;
    const s = this.pos;
    this.pos++;
    let out = '';
    while (this.pos < this.end && isRegular(b[this.pos])) {
      const c = b[this.pos];
      if (c === 35 && this.pos + 2 < this.end) { // #xx
        const h = parseInt(String.fromCharCode(b[this.pos + 1], b[this.pos + 2]), 16);
        if (!Number.isNaN(h) && /^[0-9a-fA-F]{2}$/.test(String.fromCharCode(b[this.pos + 1], b[this.pos + 2]))) {
          out += String.fromCharCode(h);
          this.pos += 3;
          continue;
        }
      }
      out += String.fromCharCode(c);
      this.pos++;
    }
    return { t: 'name', v: out, buf: b, s, e: this.pos };
  }

  // A literal string is read twice: once to find where it ends and how many bytes it holds (nothing kept, so a
  // string over MAX_STRING is refused before any memory is taken for it), then into one array of that size. Before,
  // the bytes went one by one into a growing array: a 17 MiB string took about 400 MB before it was refused.
  parseLiteral() {
    const b = this.buf;
    const s = this.pos;
    const n = this.literalLength(); // throws as the one-pass reader did, at the same place
    const e = this.pos;
    const out = new Uint8Array(n);
    let k = 0;
    let p = s + 1;
    for (; p < e - 1; ) {
      let c = b[p++];
      if (c === 92) { // backslash
        c = b[p++];
        if (c === 110) out[k++] = 10;
        else if (c === 114) out[k++] = 13;
        else if (c === 116) out[k++] = 9;
        else if (c === 98) out[k++] = 8;
        else if (c === 102) out[k++] = 12;
        else if (c === 13) { if (b[p] === 10) p++; }
        else if (c === 10) { /* line continuation */ }
        else if (c >= 48 && c <= 55) {
          let v = c - 48;
          for (let j = 0; j < 2 && p < this.end && b[p] >= 48 && b[p] <= 55; j++) v = v * 8 + (b[p++] - 48);
          out[k++] = v & 255;
        } else out[k++] = c;
      } else if (c === 13) { out[k++] = 10; if (b[p] === 10) p++; }
      else out[k++] = c;
    }
    return { t: 'str', v: out, buf: b, s, e };
  }

  // The first reading of a literal string: moves past its closing parenthesis and returns the number of bytes it
  // holds; PdfError 'too-large' once that passes MAX_STRING, 'syntax' when it does not end.
  literalLength() {
    const b = this.buf;
    this.pos++;
    let n = 0;
    let depth = 1;
    while (this.pos < this.end) {
      let c = b[this.pos++];
      if (c === 92) { // backslash
        if (this.pos >= this.end) break;
        c = b[this.pos++];
        if (c === 13) { if (b[this.pos] === 10) this.pos++; }
        else if (c === 10) { /* line continuation */ }
        else {
          if (c >= 48 && c <= 55) for (let k = 0; k < 2 && this.pos < this.end && b[this.pos] >= 48 && b[this.pos] <= 55; k++) this.pos++;
          n++;
        }
      } else if (c === 40) { depth++; n++; }
      else if (c === 41) {
        depth--;
        if (depth === 0) return n;
        n++;
      } else {
        if (c === 13 && b[this.pos] === 10) this.pos++;
        n++;
      }
      if (n > MAX_STRING) throw new PdfError('too-large', 'string too long');
    }
    throw new PdfError('syntax', 'unterminated string');
  }

  // A hex string, read the same two ways: its length first (refused over MAX_STRING before memory is taken), then
  // the bytes into one array.
  parseHex() {
    const b = this.buf;
    const s = this.pos;
    this.pos++;
    let digits = 0;
    for (;;) {
      if (this.pos >= this.end) throw new PdfError('syntax', 'unterminated hex string');
      const c = b[this.pos++];
      if (c === 62) break;
      if (WS[c]) continue;
      if (!((c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102))) throw new PdfError('syntax', `bad hex string at byte ${this.pos - 1}`);
      digits++;
      if (digits >> 1 > MAX_STRING) throw new PdfError('too-large', 'string too long');
    }
    const e = this.pos;
    const out = new Uint8Array((digits + 1) >> 1);
    let hi = -1;
    let k = 0;
    for (let p = s + 1; p < e - 1; p++) {
      const c = b[p];
      if (WS[c]) continue;
      const v = c <= 57 ? c - 48 : c <= 70 ? c - 55 : c - 87;
      if (hi < 0) hi = v;
      else { out[k++] = (hi << 4) | v; hi = -1; }
    }
    if (hi >= 0) out[k] = hi << 4;
    return { t: 'str', v: out, hex: true, buf: b, s, e };
  }

  parseDict(depth) {
    const b = this.buf;
    const s = this.pos;
    this.pos += 2;
    const map = new Map();
    const keys = [];
    for (;;) {
      this.skipWs();
      if (this.pos >= this.end) throw new PdfError('syntax', 'unterminated dictionary');
      if (b[this.pos] === 62 && b[this.pos + 1] === 62) { this.pos += 2; break; }
      if (b[this.pos] !== 47) throw new PdfError('syntax', `dictionary key is not a name at byte ${this.pos}`);
      const k = this.parseName();
      const v = this.parseValue(depth + 1);
      if (!map.has(k.v)) keys.push(k);
      map.set(k.v, v);
    }
    return { t: 'dict', v: map, keys, buf: b, s, e: this.pos };
  }
}

// Helpers to read typed values.
export const get = (dict, key) => (dict && dict.t === 'dict' ? dict.v.get(key) : undefined);
export const isNum = (o) => !!o && o.t === 'num';
export const isInt = (o) => !!o && o.t === 'num' && o.int;
export const isName = (o, n) => !!o && o.t === 'name' && (n === undefined || o.v === n);
export const raw = (o) => o.buf.subarray(o.s, o.e);
export { latin1 };
