// Guessing the legacy character encoding of text whose bytes do not say which one they are in.
// The same file is used by the bookmarks and id3 engines (see their READMEs: a shared part to merge later).
//
// Method: each candidate decodes the bytes with the platform's TextDecoder (fatal). A candidate that cannot decode
// them, or whose result holds C1 controls, U+FFFD or private-use characters, is ruled out. Every character outside
// ASCII then scores between -1 and 1 by how typical it is of the candidate's language (Hangul syllables of KS X 1001,
// kana and JIS level-1 kanji, GB2312 level-1 hanzi, frequent Big5 hanzi, Cyrillic or accented Latin letters in a
// normal upper/lower case pattern ...). Characters that are rare in real text, and letters that are not Latin standing
// right next to an ASCII letter, score low. A sample's score is the mean over its non-ASCII characters.
// It is a guess and is returned as one, with the scores.

export const CANDIDATES = ['utf-8', 'euc-kr', 'shift_jis', 'gbk', 'big5', 'windows-1251', 'windows-1252', 'windows-1250'];
// id -> TextDecoder label
const LABEL = { 'utf-8': 'utf-8', 'euc-kr': 'euc-kr', shift_jis: 'shift_jis', gbk: 'gbk', big5: 'big5', 'windows-1251': 'windows-1251', 'windows-1250': 'windows-1250', 'windows-1252': 'windows-1252' };
// single-byte code pages (one character per byte); the ones not in CANDIDATES are offered by the id3 engine
export const SINGLE = new Set(['windows-1251', 'windows-1250', 'windows-1252', 'iso-8859-1', 'windows-1253', 'windows-1254', 'windows-1255', 'windows-1256', 'windows-1257', 'windows-874', 'koi8-r']);

const decoders = {};
// Node's ICU decoder for euc-kr knows only EUC-KR, not the CP949 extension that browsers decode under the same label
// (WHATWG euc-kr); tests put in a table decoder. A decoder is an object with decode(Uint8Array) that throws on bytes
// it cannot decode.
export const setDecoder = (enc, d) => { if (d) decoders[enc] = d; else delete decoders[enc]; };

// Decodes bytes as enc, or returns null when enc cannot decode them. 'iso-8859-1' is the real ISO-8859-1 (every byte
// is the code point of the same value), not the windows-1252 the label means to a TextDecoder.
// windows-1252 is decoded here, not by TextDecoder: Chromium 128 (the browser of the site's tests, 2026-12-02) read a
// byte 0x80-0x9F that comes after 8 or more ASCII bytes as the C1 control of the same value, fatal or not
// ("AAAAAAAA" + 0x80 gave U+0080 instead of the euro sign; a newer build, Chromium 153, gave the euro sign). The table
// is the WHATWG Encoding Standard's index for windows-1252, bytes 0x80-0x9F; every other byte is its own code point.
const W1252 = [0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178];
export function decode1252(b) {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, Array.from(b.subarray(i, i + 8192), (x) => (x >= 0x80 && x < 0xa0 ? W1252[x - 0x80] : x)));
  return s;
}
export function decodeAs(b, enc) {
  if (enc === 'iso-8859-1') { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192)); return s; }
  if (enc === 'windows-1252' && !decoders[enc]) return decode1252(b);
  let d = decoders[enc];
  if (!d) {
    const label = LABEL[enc] || enc;
    try { d = decoders[enc] = new TextDecoder(label, { fatal: true }); } catch { return null; }
  }
  let s;
  try { s = d.decode(b); } catch { return null; }
  // a single-byte page gives one character per byte, a two-byte encoding one character per pair; ICU (Node) drops
  // bytes it has no character for instead of failing, which shows as a shorter result
  if (SINGLE.has(enc) && s.length !== b.length) return null;
  if (TWO.has(enc) && countChars(s) !== expectedChars(b, enc)) return null;
  return s;
}
const TWO = new Set(['euc-kr', 'shift_jis', 'gbk', 'big5']);
function countChars(s) { let n = 0; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c < 0xd800 || c > 0xdbff) n++; } return n; }
function expectedChars(b, enc) {
  let n = 0;
  for (let i = 0; i < b.length; n++) {
    const c = b[i];
    if (c < 0x80 || (enc === 'shift_jis' && c >= 0xa1 && c <= 0xdf)) i++;
    else if (enc === 'gbk' && b[i + 1] >= 0x30 && b[i + 1] <= 0x39) i += 4;
    else i += 2;
  }
  return n;
}

const BAD = /[\u0080-\u009f\ufffd\ue000-\uf8ff]/;
const isAsciiLetter = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isLatinLetter = (u) => (u >= 0xc0 && u <= 0x24f && u !== 0xd7 && u !== 0xf7) || u === 0x160 || u === 0x161;
const isCyr = (u) => u >= 0x400 && u <= 0x4ff;
const isGreek = (u) => u >= 0x370 && u <= 0x3ff;
const isUpper = (ch) => ch !== ch.toLowerCase() && ch === ch.toUpperCase();
const isLower = (ch) => ch !== ch.toUpperCase() && ch === ch.toLowerCase();
const PUNCT_1252 = new Set([0x2019, 0x2018, 0x201c, 0x201d, 0x2013, 0x2014, 0x2026, 0x20ac, 0xa1, 0xbf, 0xa0, 0xab, 0xbb, 0xb7, 0xb0, 0xae, 0xa9, 0x2122]);
const PUNCT_1251 = new Set([0x2116, 0xab, 0xbb, 0x2013, 0x2014, 0x2026, 0x201c, 0x201d, 0x201e, 0xa0, 0xb7, 0x2019]);
const isKana = (u) => (u >= 0x3041 && u <= 0x3096) || (u >= 0x30a1 && u <= 0x30fa) || u === 0x30fc || u === 0x3005;
const isHan = (u) => u >= 0x4e00 && u <= 0x9fff;
const isHangul = (u) => u >= 0xac00 && u <= 0xd7a3;
const isOtherLetter = (u) => isHangul(u) || isKana(u) || isHan(u) || isCyr(u) || (u >= 0x370 && u <= 0x3ff) || (u >= 0x590 && u <= 0x6ff) || (u >= 0xe00 && u <= 0xe7f) || (u >= 0xff61 && u <= 0xff9f);
const isCjkPunct = (u) => (u >= 0x3000 && u <= 0x303f) || (u >= 0xff01 && u <= 0xff0f) || (u >= 0xff1a && u <= 0xff20) || u === 0x30fb;

// the two bytes of each non-ASCII character of a two-byte encoding, in order
function pairs(b, enc) {
  const out = [];
  for (let i = 0; i < b.length;) {
    const c = b[i];
    if (c < 0x80) { i++; continue; }
    if (enc === 'shift_jis' && c >= 0xa1 && c <= 0xdf) { out.push([c, 0]); i++; continue; }
    if (enc === 'gbk' && b[i + 1] >= 0x30 && b[i + 1] <= 0x39) { out.push([c, -1]); i += 4; continue; }
    out.push([c, b[i + 1]]); i += 2;
  }
  return out;
}

function charScore(enc, u, lead, trail) {
  switch (enc) {
    case 'utf-8':
      // valid UTF-8 with these characters is rare by chance; Latin letters beyond Latin-1 (U+0100-U+024F) count less
      // so that a short CP949 pair such as C5 A9 stays Korean rather than u-tilde
      if (isHangul(u) || isKana(u) || isHan(u)) return 1;
      if ((u >= 0xc0 && u <= 0xff && u !== 0xd7 && u !== 0xf7) || isCyr(u) || (u >= 0x370 && u <= 0x3ff) || (u >= 0x590 && u <= 0x6ff) || (u >= 0xe00 && u <= 0xe7f)) return 1;
      if (isLatinLetter(u)) return 0.6;
      if ((u >= 0x2010 && u <= 0x2027) || u === 0x20ac || u === 0x2122) return 1; // typographic punctuation
      if (isCjkPunct(u) || u >= 0x1f000) return 0.5;
      return 0;
    case 'euc-kr':
      if (isHangul(u)) return lead >= 0xb0 && lead <= 0xc8 && trail >= 0xa1 ? 1 : 0.3;
      if (isHan(u)) return 0.3;
      return lead >= 0xa1 && lead <= 0xac ? 0 : -1;
    case 'shift_jis':
      if (u >= 0xff61 && u <= 0xff9f) return -0.5; // half-width katakana
      if (isKana(u)) return 1;
      if (isHan(u)) return ((lead << 8) | trail) <= 0x9872 ? 1 : 0.5;
      if (isCjkPunct(u) || (u >= 0xff10 && u <= 0xff5e)) return 0.25;
      return lead === 0x81 || lead === 0x83 || lead === 0x84 ? 0 : -1;
    case 'gbk':
      if (trail === -1) return -0.5;
      if (isHan(u)) return lead >= 0xb0 && lead <= 0xd7 && trail >= 0xa1 ? 1 : lead >= 0xd8 && lead <= 0xf7 && trail >= 0xa1 ? 0.5 : 0;
      if (isCjkPunct(u)) return 0.25;
      return lead >= 0xa1 && lead <= 0xa9 && trail >= 0xa1 ? 0 : -1;
    case 'big5':
      if (isHan(u)) return lead >= 0xa4 && lead <= 0xc6 ? 1 : lead >= 0xc9 && lead <= 0xf9 ? 0.5 : 0;
      if (isCjkPunct(u) || (lead >= 0xa1 && lead <= 0xa3)) return 0.25;
      return -1;
    case 'windows-1251':
    case 'koi8-r':
      if (isCyr(u)) return 1;
      return PUNCT_1251.has(u) ? 0.25 : -1;
    case 'windows-1253':
      if (isGreek(u)) return 1;
      return PUNCT_1252.has(u) || u === 0x385 || u === 0x386 ? 0.25 : -1;
    case 'windows-1255':
      if (u >= 0x5d0 && u <= 0x5ea) return 1; // Hebrew letters
      if (u >= 0x5b0 && u <= 0x5c7) return 0; // points
      return PUNCT_1252.has(u) || u === 0x20aa ? 0.25 : -1;
    case 'windows-1256':
      if ((u >= 0x621 && u <= 0x64a) || u === 0x67e || u === 0x686 || u === 0x698 || u === 0x6af || u === 0x6cc) return 1; // Arabic and Persian letters
      return PUNCT_1252.has(u) || u === 0x60c || u === 0x61f ? 0.25 : -1;
    case 'windows-874':
      if (u >= 0xe01 && u <= 0xe5b) return 1; // Thai
      return PUNCT_1252.has(u) ? 0.25 : -1;
    case 'windows-1254':
    case 'windows-1257':
    case 'windows-1250':
      // letters of windows-1250 that are rare in the languages it serves (French a-grave and i-diaeresis read as
      // windows-1250 come out as these)
      if (u === 0x155 || u === 0x154 || u === 0x13a || u === 0x139) return 0.5;
      if (isLatinLetter(u)) return 1;
      return PUNCT_1252.has(u) ? 0.25 : -1;
    case 'windows-1252':
    case 'iso-8859-1':
      if (isLatinLetter(u)) return 1;
      return PUNCT_1252.has(u) ? 0.25 : -1;
  }
  return 0;
}

// Score of one sample (Uint8Array) for one encoding: { score, chars, text } or null when enc is ruled out.
// chars is the number of characters outside ASCII that were scored.
export function scoreBytes(b, enc) {
  const s = decodeAs(b, enc);
  if (s === null || BAD.test(s)) return null;
  const chars = [...s];
  const two = !SINGLE.has(enc) && enc !== 'utf-8';
  const pr = two ? pairs(b, enc) : null;
  let k = 0, sum = 0, n = 0, run = 0;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i], u = ch.codePointAt(0);
    if (u < 0x80) { run = 0; continue; }
    const [lead, trail] = pr && pr[k] ? pr[k] : [0, 0];
    k++;
    let v = charScore(enc, u, lead, trail);
    const prev = chars[i - 1], next = chars[i + 1];
    const near = (prev && isAsciiLetter(prev.codePointAt(0))) || (next && isAsciiLetter(next.codePointAt(0)));
    // a letter of another script inside a Latin word (M\u5b57ller) is not real text; punctuation next to letters is
    if (near && isOtherLetter(u) && !(enc === 'utf-8' && u < 0x800)) v = -1;
    // rules of the scripts themselves: Greek final sigma ends a word; the five Hebrew final forms end a word; a Thai
    // preposed vowel is followed by a consonant, and a Thai combining mark follows a Thai letter
    const nu = next ? next.codePointAt(0) : 0, pu = prev ? prev.codePointAt(0) : 0;
    if (enc === 'windows-1253' && u === 0x3c2 && isGreek(nu)) v = -1;
    if (enc === 'windows-1255' && (u === 0x5da || u === 0x5dd || u === 0x5df || u === 0x5e3 || u === 0x5e5) && nu >= 0x5d0 && nu <= 0x5ea) v = -1;
    if (enc === 'windows-874') {
      if (u >= 0xe40 && u <= 0xe44 && !(nu >= 0xe01 && nu <= 0xe2e)) v = -1;
      if ((u === 0xe31 || (u >= 0xe34 && u <= 0xe3a) || (u >= 0xe47 && u <= 0xe4e)) && !(pu >= 0xe01 && pu <= 0xe4e)) v = -1;
    }
    // letters of an alphabet: a capital right after a small letter is rare in real words (\u00c7\u00d1\u00b1\u00db, \u0413\u041e\u0410\u0431)
    if (v > 0 && (isLatinLetter(u) || isCyr(u) || isGreek(u)) && SINGLE.has(enc)) {
      if (isUpper(ch) && prev && isLower(prev)) v = -1;
      run = isLatinLetter(u) ? run + 1 : 0;
      // accented Latin letters come one or two in a word, not four in a row
      if (isLatinLetter(u) && run >= 3) v = -1;
    } else run = 0;
    sum += v; n++;
  }
  return { score: n ? sum / n : 0, chars: n, text: s };
}

// Ranks the candidates over several samples (each a Uint8Array). Every sample must decode for a candidate to stay
// valid; the score is the mean over all scored characters of all samples. Returns
// [{ encoding, valid, score, chars }] best first (valid ones first, ties keep the order of encs).
export function rank(samples, encs = CANDIDATES) {
  const out = [];
  encs.forEach((enc, order) => {
    let sum = 0, n = 0, ok = true;
    for (const b of samples) {
      const r = scoreBytes(b, enc);
      if (!r) { ok = false; break; }
      sum += r.score * r.chars; n += r.chars;
    }
    out.push({ encoding: enc, valid: ok, score: ok && n ? sum / n : ok ? 0 : -Infinity, chars: ok ? n : 0, order });
  });
  out.sort((a, b) => (b.valid - a.valid) || (b.score - a.score) || (a.order - b.order));
  return out.map(({ order, ...r }) => r);
}
