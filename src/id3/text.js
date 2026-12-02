// Text inside ID3v2 frames: encoding bytes, terminated strings, and the reverse of a wrong Latin-1 reading.
// Encoding byte (ID3v2.4.0-structure 4. / ID3v2.3.0 3.3): 0 ISO-8859-1, 1 UTF-16 with BOM (UCS-2 in v2.2),
// 2 UTF-16BE without BOM, 3 UTF-8 (2 and 3 are defined from v2.4 on and accepted in older tags with a note).

export const ENCODING_NAMES = ['iso-8859-1', 'utf-16', 'utf-16be', 'utf-8'];
const unit = (enc) => (enc === 1 || enc === 2 ? 2 : 1);

// Splits b[from..to) into strings ended by the encoding's terminator ($00, or $00 00 on a two-byte boundary of the
// string). Returns [{ start, end }] (terminator not included) for at most max strings; the last one runs to `to`.
// At most MAX_STRINGS strings: the rest of the field is the last one. A field of 32 MB of $00 bytes would otherwise be
// 32 million empty strings (2.3 GB in Chromium, review of 2026-12-02).
export const MAX_STRINGS = 1000;
export function splitStrings(b, from, to, enc, max = MAX_STRINGS) {
  const out = [];
  const u = unit(enc);
  let s = from;
  while (out.length < max - 1 && s <= to) {
    let i = s, found = -1;
    if (u === 1) { for (; i < to; i++) if (b[i] === 0) { found = i; break; } } else { for (; i + 1 < to; i += 2) if (b[i] === 0 && b[i + 1] === 0) { found = i; break; } }
    if (found < 0) break;
    out.push({ start: s, end: found });
    s = found + u;
  }
  out.push({ start: Math.min(s, to), end: to });
  return out;
}

// strips terminators (and only those) from the end of a string's bytes
export function trimTerminators(b, start, end, enc) {
  const u = unit(enc);
  if (u === 1) { while (end > start && b[end - 1] === 0) end--; } else { while (end - start >= 2 && b[end - 1] === 0 && b[end - 2] === 0 && (end - start) % 2 === 0) end -= 2; }
  return end;
}

const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192)); return s; };
let u16le, u16be, u8;
// Decodes one string as its encoding byte says. Returns { text, note } where note is set for oddities:
// 'utf16-no-bom' (guessed byte order), 'utf16-odd-length', 'utf8-invalid' (shown with U+FFFD).
export function decodeDeclared(b, enc) {
  if (enc === 0) return { text: latin1(b) };
  if (enc === 3) {
    u8 ||= new TextDecoder('utf-8');
    let note;
    try { new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { note = 'utf8-invalid'; }
    return { text: u8.decode(b), note };
  }
  u16le ||= new TextDecoder('utf-16le'); u16be ||= new TextDecoder('utf-16be');
  let note;
  let body = b, le;
  if (enc === 1 && b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) { le = true; body = b.subarray(2); } else if (enc === 1 && b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) { le = false; body = b.subarray(2); } else if (enc === 2) {
    le = false;
    if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) body = b.subarray(2);
  } else {
    // UTF-16 without its byte order mark: the side with more zero bytes is the high byte (ASCII text)
    let even = 0, odd = 0;
    for (let i = 0; i + 1 < b.length; i += 2) { if (b[i] === 0) even++; if (b[i + 1] === 0) odd++; }
    le = odd >= even;
    if (b.length) note = 'utf16-no-bom';
  }
  if (body.length % 2) { note = 'utf16-odd-length'; body = body.subarray(0, body.length - 1); }
  return { text: (le ? u16le : u16be).decode(body), note };
}

// Encodes a string for writing: enc 1 is UTF-16 little-endian with its byte order mark, 3 is UTF-8.
export function encodeString(s, enc) {
  if (enc === 3) return new TextEncoder().encode(s);
  if (enc === 1) {
    const out = new Uint8Array(2 + s.length * 2);
    out[0] = 0xff; out[1] = 0xfe;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out[2 + 2 * i] = c & 0xff; out[3 + 2 * i] = c >> 8; }
    return out;
  }
  if (enc === 0) { const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; }
  throw new Error('encoding ' + enc);
}
export const terminator = (enc) => (enc === 1 || enc === 2 ? new Uint8Array(2) : new Uint8Array(1));

// The bytes a program would have had in front of it when it showed these characters by reading each byte as
// windows-1252 (or ISO-8859-1): U+0000-U+00FF are their own byte, and the 27 other characters of windows-1252
// (U+20AC euro, U+2018 quote ...) are their byte in that code page. null when a character is outside both.
let REV = null;
function reverse1252() {
  REV = new Map();
  for (let b = 0x80; b <= 0x9f; b++) {
    let s = '';
    try { s = new TextDecoder('windows-1252').decode(new Uint8Array([b])); } catch { s = ''; }
    if (s.length === 1 && s.charCodeAt(0) !== b) REV.set(s.charCodeAt(0), b);
  }
}
export function bytesShownAs(s) {
  if (!REV) reverse1252();
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c <= 0xff) out[i] = c;
    else if (REV.has(c)) out[i] = REV.get(c);
    else return null;
  }
  return out;
}
export const hasHigh = (b) => { for (let i = 0; i < b.length; i++) if (b[i] > 0x7f) return true; return false; };
