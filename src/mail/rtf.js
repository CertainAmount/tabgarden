// RTF in Outlook items: decompression ([MS-OXRTFCP]) and taking out the HTML or plain text that
// Outlook wraps in RTF ([MS-OXRTFEX]); for RTF that wraps nothing, its visible text.

import { decodeWith, codePageLabel } from './charset.js';

const PRELOAD = '{\\rtf1\\ansi\\mac\\deff0\\deftab720{\\fonttbl;}{\\f0\\fnil \\froman \\fswiss \\fmodern \\fscript \\fdecor MS Sans SerifSymbolArialTimes New RomanCourier{\\colortbl\\red0\\green0\\blue0\r\n\\par \\pard\\plain\\f0\\fs20\\b\\i\\u\\tab\\tx';

let CRC = null;
function crcTable() {
  if (CRC) return CRC;
  CRC = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC[n] = c >>> 0;
  }
  return CRC;
}

/**
 * Decompress PidTagRtfCompressed. Returns { bytes, crcOk } or { error }.
 * `maxSize` bounds the output (the header's RAWSIZE is not trusted for allocation).
 */
export function decompressRtf(b, maxSize = 256 * 1024 * 1024) {
  if (b.length < 16) return { error: 'cut' };
  const u32 = (o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const compSize = u32(0), rawSize = u32(4), type = u32(8), crc = u32(12);
  const end = Math.min(b.length, compSize + 4);
  if (type === 0x414c454d) { // "MELA": stored without compression
    return { bytes: b.slice(16, Math.min(end, 16 + Math.min(rawSize, maxSize))), crcOk: true };
  }
  if (type !== 0x75465a4c) return { error: 'unknown compression type' }; // not "LZFu"
  const dict = new Uint8Array(4096);
  for (let i = 0; i < PRELOAD.length; i++) dict[i] = PRELOAD.charCodeAt(i);
  let wp = PRELOAD.length;
  let out = new Uint8Array(Math.min(Math.max(rawSize, 1024), maxSize, 64 * 1024 * 1024));
  let o = 0;
  const push = (x) => {
    if (o >= out.length) {
      if (out.length >= maxSize) throw new RangeError('RTF larger than the limit');
      const n = new Uint8Array(Math.min(out.length * 2, maxSize));
      n.set(out);
      out = n;
    }
    out[o++] = x;
  };
  let p = 16;
  let done = false;
  try {
    while (p < end && !done) {
      const control = b[p++];
      for (let bit = 0; bit < 8 && !done; bit++) {
        if (control & (1 << bit)) {
          if (p + 1 >= end) { return { error: 'cut' }; }
          const ref = (b[p] << 8) | b[p + 1];
          p += 2;
          const off = ref >> 4;
          const len = (ref & 15) + 2;
          if (off === wp) { done = true; break; }
          for (let k = 0; k < len; k++) {
            const x = dict[(off + k) & 4095];
            push(x);
            dict[wp] = x;
            wp = (wp + 1) & 4095;
          }
        } else {
          if (p >= end) { return { error: 'cut' }; }
          const x = b[p++];
          push(x);
          dict[wp] = x;
          wp = (wp + 1) & 4095;
        }
      }
    }
  } catch (e) {
    return { error: String(e.message || e) };
  }
  if (!done) return { error: 'cut' };
  // the CRC covers every byte after the header, padding included
  const t = crcTable();
  let c = 0;
  for (let i = 16; i < end; i++) c = t[(c ^ b[i]) & 255] ^ (c >>> 8);
  return { bytes: out.subarray(0, o), crcOk: (c >>> 0) === crc };
}

// ---------- reading RTF ----------

const CHARSET_CP = { 0: 1252, 1: 1252, 2: 1252, 77: 10000, 128: 932, 129: 949, 130: 1361, 134: 936, 136: 950, 161: 1253, 162: 1254, 163: 1258, 177: 1255, 178: 1256, 186: 1257, 204: 1251, 222: 874, 238: 1250, 255: 437 };
const SKIP_DEST = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'objdata', 'themedata', 'colorschememapping', 'latentstyles', 'datastore',
  'xmlnstbl', 'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'mmathpr', 'pgdsctbl', 'header', 'footer', 'headerl', 'headerr', 'headerf', 'footerl',
  'footerr', 'footerf', 'fldinst', 'filetbl', 'revtbl', 'xe', 'tc', 'bkmkstart', 'bkmkend', 'nonshppict', 'shpinst', 'listtext', 'pntxtb', 'pntxta', 'ftnsep', 'ftnsepc', 'aftnsep', 'ftncn', 'annotation', 'atnid', 'atnauthor', 'userprops', 'docvar', 'blipuid', 'wgrffmtfilter', 'fchars', 'lchars']);
const SYMBOL = { emdash: '\u2014', endash: '\u2013', bullet: '\u2022', lquote: '\u2018', rquote: '\u2019', ldblquote: '\u201c', rdblquote: '\u201d', emspace: '\u2003', enspace: '\u2002', qmspace: '\u2005' };

/**
 * Read RTF bytes. Returns { kind: 'html' | 'text' | 'rtf', content } where 'html' and 'text' are
 * the encapsulated originals and 'rtf' means plain RTF whose visible text is in `content`.
 */
export function readRtf(b, limits = {}) {
  const maxOut = limits.maxOut ?? 128 * 1024 * 1024;
  const n = b.length;
  // look at the first 10 tokens for \fromhtml1 or \fromtext ([MS-OXRTFEX] 2.2.3.1)
  let mode = 'rtf';
  {
    let i = 0, tokens = 0;
    while (i < n && tokens < 10) {
      const c = b[i];
      if (c === 123) { tokens++; i++; continue; }
      if (c === 13 || c === 10 || c === 32) { i++; continue; }
      if (c !== 92) break;
      let j = i + 1;
      while (j < n && ((b[j] >= 97 && b[j] <= 122) || (b[j] >= 65 && b[j] <= 90))) j++;
      const word = String.fromCharCode(...b.subarray(i + 1, j));
      let k = j;
      if (b[k] === 45) k++;
      while (k < n && b[k] >= 48 && b[k] <= 57) k++;
      const param = String.fromCharCode(...b.subarray(j, k));
      if (word === 'fromhtml' && param === '1') { mode = 'html'; break; }
      if (word === 'fromtext') { mode = 'text'; break; }
      if (j === i + 1) break; // a control symbol
      tokens++;
      i = k;
      if (b[i] === 32) i++;
    }
  }
  let defaultCp = 1252;
  const fonts = new Map(); // font number -> code page
  let deff = 0;
  let out = '';
  let pend = []; // bytes waiting to be decoded in `pendCp`
  let pendCp = 1252;
  const flush = () => {
    if (!pend.length) return;
    const label = codePageLabel(pendCp) || 'windows-1252';
    out += decodeWith(label, Uint8Array.from(pend)) ?? '';
    pend = [];
  };
  const emitByte = (x, cp) => {
    if (pend.length && cp !== pendCp) flush();
    pendCp = cp;
    pend.push(x);
    if (pend.length > 65536) flush();
  };
  const emitText = (s) => { flush(); out += s; };

  // group state
  let st = { skip: false, htmlrtf: false, uc: 1, font: -1, inTag: false, dest: null, fonttbl: false, fontNum: -1 };
  const stack = [];
  let ucSkip = 0; // characters still to skip after \uN
  let groupStart = false; // just after '{' (for \* detection)
  let starNext = false;
  const cpNow = () => (st.font >= 0 && fonts.has(st.font) ? fonts.get(st.font) : fonts.has(deff) && st.font < 0 ? fonts.get(deff) : defaultCp);
  const visible = () => {
    if (st.skip) return false;
    if (mode === 'html') return st.inTag || !st.htmlrtf;
    return true;
  };

  let i = 0;
  while (i < n) {
    if (out.length > maxOut) break;
    const c = b[i];
    if (c === 123) { // {
      stack.push(st);
      if (stack.length > 2000) break;
      st = { ...st };
      groupStart = true;
      i++;
      continue;
    }
    if (c === 125) { // }
      flush();
      st = stack.pop() || st;
      groupStart = false;
      starNext = false;
      ucSkip = 0;
      i++;
      continue;
    }
    if (c === 13 || c === 10) { i++; continue; }
    if (c === 92) { // backslash
      const d = b[i + 1];
      if (d === undefined) break;
      if ((d >= 97 && d <= 122) || (d >= 65 && d <= 90)) {
        let j = i + 1;
        while (j < n && j - i < 33 && ((b[j] >= 97 && b[j] <= 122) || (b[j] >= 65 && b[j] <= 90))) j++;
        const word = String.fromCharCode(...b.subarray(i + 1, j)).toLowerCase();
        let k = j;
        let neg = false;
        if (b[k] === 45) { neg = true; k++; }
        let ps = k;
        while (k < n && k - ps < 10 && b[k] >= 48 && b[k] <= 57) k++;
        const hasParam = k > ps;
        let param = hasParam ? parseInt(String.fromCharCode(...b.subarray(ps, k)), 10) : null;
        if (neg && hasParam) param = -param;
        if (!hasParam && neg) k = j;
        i = k;
        if (b[i] === 32) i++;
        const atStart = groupStart;
        groupStart = false;
        // a destination: the first control word of a group
        if (atStart || starNext) {
          const star = starNext;
          starNext = false;
          if (word === 'htmltag' && mode === 'html') { st.inTag = true; st.skip = false; continue; }
          if (word === 'fonttbl') { st.fonttbl = true; st.skip = true; continue; }
          if (star || SKIP_DEST.has(word)) { st.skip = true; continue; }
        }
        if (st.fonttbl) {
          if (word === 'f') st.fontNum = param ?? 0;
          else if (word === 'fcharset' && st.fontNum >= 0 && CHARSET_CP[param] && !fonts.has(st.fontNum)) fonts.set(st.fontNum, CHARSET_CP[param]);
          else if (word === 'cpg' && st.fontNum >= 0 && param > 0) fonts.set(st.fontNum, param);
          continue;
        }
        switch (word) {
          case 'ansicpg': if (param > 0) defaultCp = param; break;
          case 'deff': deff = param ?? 0; break;
          case 'f': st.font = param ?? 0; break;
          case 'htmlrtf': st.htmlrtf = param !== 0; break;
          case 'uc': st.uc = Math.max(0, param ?? 1); break;
          case 'u': {
            if (visible()) {
              let cp = param ?? 0;
              if (cp < 0) cp += 65536;
              emitText(String.fromCharCode(cp));
            }
            ucSkip = st.uc;
            break;
          }
          case 'bin': {
            // binary data: skipped
            i += Math.max(0, param ?? 0);
            break;
          }
          case 'par': case 'line': case 'sect': case 'page': case 'row':
            if (visible()) emitText(mode === 'html' || mode === 'text' ? '\r\n' : '\n');
            break;
          case 'tab': if (visible()) emitText('\t'); break;
          case 'cell': if (visible() && mode === 'rtf') emitText('\t'); break;
          default:
            if (SYMBOL[word] && visible()) emitText(SYMBOL[word]);
        }
        continue;
      }
      // control symbols
      groupStart = false;
      if (d === 42) { starNext = true; i += 2; continue; } // \*
      if (d === 39) { // \'hh
        const h = parseInt(String.fromCharCode(b[i + 2] || 0, b[i + 3] || 0), 16);
        i += 4;
        if (ucSkip > 0) { ucSkip--; continue; }
        if (!Number.isNaN(h) && visible()) emitByte(h, cpNow());
        continue;
      }
      i += 2;
      if (ucSkip > 0) { ucSkip--; continue; }
      if (!visible()) continue;
      if (d === 92 || d === 123 || d === 125) emitByte(d, cpNow());
      else if (d === 126) emitText('\u00a0');
      else if (d === 95) emitText('\u2011');
      else if (d === 13 || d === 10) emitText(mode === 'rtf' ? '\n' : '\r\n');
      continue;
    }
    // plain text bytes
    groupStart = false;
    starNext = false;
    i++;
    if (ucSkip > 0) { ucSkip--; continue; }
    if (visible()) emitByte(c, cpNow());
  }
  flush();
  return { kind: mode, content: out };
}
