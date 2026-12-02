// Turning bytes into text: declared charsets, common aliases, and a guess when the label is missing or wrong.
// Uses the platform TextDecoder (WHATWG Encoding labels) plus two small decoders it lacks (UTF-7, ISO-2022-KR).

const ALIAS = {
  // Korean: the WHATWG "euc-kr" decoder is the Windows code page 949 superset
  'ks_c_5601-1987': 'euc-kr', 'ks_c_5601-1989': 'euc-kr', 'ks_c_5601': 'euc-kr', 'ksc5601': 'euc-kr', 'ksc_5601': 'euc-kr',
  'cp949': 'euc-kr', 'ms949': 'euc-kr', 'x-windows-949': 'euc-kr', 'windows-949': 'euc-kr', 'uhc': 'euc-kr', 'x-uhc': 'euc-kr', 'korean': 'euc-kr', 'euckr': 'euc-kr', 'x-euc-kr': 'euc-kr',
  // Chinese
  'gb2312': 'gbk', 'gb_2312-80': 'gbk', 'cp936': 'gbk', 'ms936': 'gbk', 'x-gbk': 'gbk', 'euc-cn': 'gbk', 'x-euc-cn': 'gbk', 'csgb2312': 'gbk', 'chinese': 'gbk', 'gb18030-2000': 'gb18030',
  'cp950': 'big5', 'ms950': 'big5', 'big5-hkscs': 'big5', 'x-x-big5': 'big5', 'big-5': 'big5', 'big-five': 'big5', 'cn-big5': 'big5',
  // Japanese
  'sjis': 'shift_jis', 'x-sjis': 'shift_jis', 'shift-jis': 'shift_jis', 'cp932': 'shift_jis', 'ms932': 'shift_jis', 'windows-31j': 'shift_jis', 'ms_kanji': 'shift_jis', 'x-ms-cp932': 'shift_jis',
  'eucjp': 'euc-jp', 'x-euc-jp': 'euc-jp', 'iso-2022-jp-1': 'iso-2022-jp', 'iso-2022-jp-2': 'iso-2022-jp', 'iso-2022-jp-3': 'iso-2022-jp', 'csiso2022jp': 'iso-2022-jp',
  // Unicode
  'utf8': 'utf-8', 'utf-8-sig': 'utf-8', 'unicode-1-1-utf-8': 'utf-8', 'x-unicode20utf8': 'utf-8',
  'utf-7': 'utf-7', 'utf7': 'utf-7', 'unicode-1-1-utf-7': 'utf-7', 'x-unicode-2-0-utf-7': 'utf-7', 'csunicode11utf7': 'utf-7',
  'unicode': 'utf-16le', 'ucs-2': 'utf-16le', 'utf-16': 'utf-16le', 'ucs2': 'utf-16le',
  // Windows code pages written as "cp125x" or "win-125x"
  'cp1250': 'windows-1250', 'cp1251': 'windows-1251', 'cp1252': 'windows-1252', 'cp1253': 'windows-1253', 'cp1254': 'windows-1254',
  'cp1255': 'windows-1255', 'cp1256': 'windows-1256', 'cp1257': 'windows-1257', 'cp1258': 'windows-1258', 'cp874': 'windows-874',
  'win-1251': 'windows-1251', 'win1251': 'windows-1251', 'win-1252': 'windows-1252',
  'iso-2022-kr': 'iso-2022-kr', 'csiso2022kr': 'iso-2022-kr',
  'tis620': 'windows-874', 'x-mac-roman': 'macintosh', 'mac': 'macintosh',
};

/** Labels that mean "the sender did not know". */
const UNKNOWN = new Set(['unknown-8bit', 'x-unknown', 'unknown', 'default', 'x-user-defined', 'charset', '8bit', 'none', 'binary', '']);

/** Windows code page numbers (used by Outlook items) to labels. */
const CODEPAGE = {
  37: null, 437: 'ibm866', 708: 'iso-8859-6', 720: 'iso-8859-6', 850: 'windows-1252', 852: 'iso-8859-2', 855: 'ibm866', 866: 'ibm866',
  874: 'windows-874', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5',
  1200: 'utf-16le', 1201: 'utf-16be', 1250: 'windows-1250', 1251: 'windows-1251', 1252: 'windows-1252', 1253: 'windows-1253', 1254: 'windows-1254',
  1255: 'windows-1255', 1256: 'windows-1256', 1257: 'windows-1257', 1258: 'windows-1258',
  10000: 'macintosh', 10007: 'x-mac-cyrillic', 20127: 'windows-1252', 20866: 'koi8-r', 21866: 'koi8-u',
  28591: 'windows-1252', 28592: 'iso-8859-2', 28593: 'iso-8859-3', 28594: 'iso-8859-4', 28595: 'iso-8859-5', 28596: 'iso-8859-6',
  28597: 'iso-8859-7', 28598: 'iso-8859-8', 28599: 'windows-1254', 28603: 'iso-8859-13', 28605: 'iso-8859-15', 38598: 'iso-8859-8-i',
  50220: 'iso-2022-jp', 50221: 'iso-2022-jp', 50222: 'iso-2022-jp', 50225: 'iso-2022-kr', 51932: 'euc-jp', 51936: 'gbk', 51949: 'euc-kr',
  52936: null, 54936: 'gb18030', 65000: 'utf-7', 65001: 'utf-8',
};

export function codePageLabel(cp) {
  const l = CODEPAGE[cp];
  return l === undefined ? null : l;
}

const decoders = new Map();
function decoder(label, fatal) {
  const key = label + (fatal ? '!' : '');
  let d = decoders.get(key);
  if (d === undefined) {
    try { d = new TextDecoder(label, { fatal }); } catch { d = null; }
    decoders.set(key, d);
  }
  return d;
}

/**
 * The label to decode with, or null when the name is unknown.
 * Returns 'utf-7' and 'iso-2022-kr' for the two decoders in this file.
 */
export function charsetLabel(name) {
  if (name == null) return null;
  let n = String(name).trim().toLowerCase().replace(/^["']|["']$/g, '');
  n = n.replace(/\*[a-z0-9-]*$/, ''); // RFC 2231 language suffix inside RFC 2047 words: "utf-8*en"
  if (UNKNOWN.has(n)) return null;
  if (ALIAS[n]) return ALIAS[n];
  if (/^(x-)?(cp|windows-|win)?(\d{3,5})$/.test(n)) {
    const cp = +n.match(/(\d{3,5})$/)[1];
    const l = codePageLabel(cp);
    if (l) return l;
  }
  const d = decoder(n, false);
  if (d) return d.encoding;
  return null;
}

export function isUtf8(b) {
  const d = decoder('utf-8', true);
  try { d.decode(b); return true; } catch { return false; }
}

function hasHigh(b) {
  for (let i = 0; i < b.length; i++) if (b[i] > 127) return true;
  return false;
}
function hasEsc(b) {
  for (let i = 0; i < b.length; i++) if (b[i] === 27 || b[i] === 14) return true;
  return false;
}

/** UTF-7 (RFC 2152). Broken shifts end at the first character outside base64. */
function decodeUtf7(b) {
  let s = '';
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c !== 43) { s += String.fromCharCode(c); continue; }
    let j = i + 1;
    if (b[j] === 45) { s += '+'; i = j; continue; }
    let bits = 0, n = 0;
    const units = [];
    for (; j < b.length; j++) {
      const ch = b[j];
      let v;
      if (ch >= 65 && ch <= 90) v = ch - 65; else if (ch >= 97 && ch <= 122) v = ch - 71; else if (ch >= 48 && ch <= 57) v = ch + 4;
      else if (ch === 43) v = 62; else if (ch === 47) v = 63; else break;
      bits = (bits << 6) | v; n += 6;
      if (n >= 16) { n -= 16; units.push((bits >> n) & 0xffff); bits &= (1 << n) - 1; }
    }
    s += String.fromCharCode(...units);
    i = b[j] === 45 ? j : j - 1;
  }
  return s;
}

/** ISO-2022-KR (RFC 1557): SO/SI switch between ASCII and KS X 1001, which is EUC-KR without the high bit. */
function decodeIso2022Kr(b) {
  const out = [];
  let shifted = false;
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c === 27 && b[i + 1] === 36 && b[i + 2] === 41 && b[i + 3] === 67) { i += 3; continue; } // ESC $ ) C
    if (c === 14) { shifted = true; continue; }
    if (c === 15) { shifted = false; continue; }
    if (c === 10 || c === 13) shifted = false;
    out.push(shifted && c > 32 && c < 127 ? c | 0x80 : c);
  }
  return decoder('euc-kr', false).decode(Uint8Array.from(out));
}

function decodeWith(label, b) {
  if (label === 'utf-7') return decodeUtf7(b);
  if (label === 'iso-2022-kr') return decodeIso2022Kr(b);
  const d = decoder(label, false);
  return d ? d.decode(b) : null;
}

function fatalOk(label, b) {
  const d = decoder(label, true);
  if (!d) return null;
  try { return d.decode(b); } catch { return null; }
}

// Scores for a guess: the share of characters that belong to the script the charset is mostly used for.
function score(label, s) {
  let good = 0, bad = 0, n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c < 128) continue;
    n++;
    const hangul = c >= 0xac00 && c <= 0xd7a3;
    const kana = (c >= 0x3041 && c <= 0x30ff);
    const han = c >= 0x4e00 && c <= 0x9fff;
    const punct = (c >= 0x3000 && c <= 0x303f) || (c >= 0xff01 && c <= 0xff5e);
    const halfKana = c >= 0xff61 && c <= 0xff9f;
    const latin = c >= 0xa0 && c <= 0x24f;
    const pua = (c >= 0xe000 && c <= 0xf8ff) || c === 0xfffd;
    if (pua) { bad += 3; continue; }
    if (label === 'euc-kr') { if (hangul) good += 2; else if (han || punct) good += 0.5; else bad++; }
    else if (label === 'shift_jis' || label === 'euc-jp') { if (kana) good += 2; else if (han || punct) good += 1; else if (halfKana) bad += 0.5; else bad++; }
    else if (label === 'gbk' || label === 'big5') { if (han) good += 1.2; else if (punct) good += 0.5; else bad++; }
    else if (label === 'windows-1252') { if (latin) good += 0.6; else bad += 0.5; }
  }
  return n ? (good - bad) / n : 0;
}

const GUESS_ORDER = ['euc-kr', 'shift_jis', 'euc-jp', 'gbk', 'big5'];

/** A guess for bytes without a usable label. Returns a label. */
export function guessCharset(b) {
  if (!hasHigh(b)) {
    if (hasEsc(b)) {
      const s = String.fromCharCode(...b.subarray(0, Math.min(b.length, 65536)));
      if (s.includes('\x1b$)C')) return 'iso-2022-kr';
      if (/\x1b\$[@B]|\x1b\(J/.test(s)) return 'iso-2022-jp';
    }
    return 'utf-8';
  }
  if (isUtf8(b)) return 'utf-8';
  const sample = b.length > 262144 ? b.subarray(0, 262144) : b;
  let best = 'windows-1252', bestScore = score('windows-1252', decodeWith('windows-1252', sample)) - 0.2;
  for (const label of GUESS_ORDER) {
    let s = fatalOk(label, sample);
    if (s == null && sample !== b) {
      // a multi-byte character may be cut at the sample's end
      s = fatalOk(label, sample.subarray(0, sample.length - 1)) ?? fatalOk(label, sample.subarray(0, sample.length - 2));
    }
    if (s == null) continue;
    const sc = score(label, s);
    if (sc > bestScore) { best = label; bestScore = sc; }
  }
  return best;
}

/**
 * Decode bytes for display.
 * Returns { text, charset, declared, guessed } where `guessed` is true when the declared label was
 * missing, unknown, or did not fit the bytes, and the charset was chosen by looking at the bytes.
 */
export function decodeText(b, declared) {
  const label = charsetLabel(declared);
  const named = declared != null && String(declared).trim() !== '';
  if (label) {
    // a label of US-ASCII (decoded as windows-1252) or UTF-8 that does not fit the bytes is a known mistake
    if (label === 'utf-8' && !isUtf8(b)) {
      const g = guessCharset(b);
      return { text: decodeWith(g, b), charset: g, declared: label, guessed: true, reason: 'declared-utf-8-invalid' };
    }
    if (/^(us-)?ascii$|^ansi_x3\.4-1968$|^iso646-us$|^us$/.test(String(declared).trim().toLowerCase()) && hasHigh(b)) {
      const g = guessCharset(b);
      return { text: decodeWith(g, b), charset: g, declared: 'us-ascii', guessed: true, reason: 'declared-ascii-8bit' };
    }
    const text = decodeWith(label, b);
    if (text != null) return { text, charset: label, declared: label, guessed: false };
  }
  const g = guessCharset(b);
  const reason = named ? 'unknown-charset' : 'no-charset';
  // plain ASCII without a label is not a guess worth reporting
  return { text: decodeWith(g, b), charset: g, declared: named ? String(declared).trim() : null, guessed: hasHigh(b) || hasEsc(b) || (named && label == null), reason };
}

export { decodeWith };
