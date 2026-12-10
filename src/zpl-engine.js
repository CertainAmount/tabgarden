// ZPL Viewer: reads ZPL text and draws each label (^XA … ^XZ) as dots, the way a thermal printer lays them out, from the
// commands' meaning in the printer language's programming guide (in our own code, no renderer library). What it does
// not draw, or draws only roughly, it names with the command and its line (note(): each code is a sentence on the page,
// src/tools/zpl-viewer.js WHY). Text is drawn by the caller's font (src/zpl-worker.js: the site's Liberation Sans on
// an OffscreenCanvas; the Node tests: boxes), so this module touches no page and no canvas.
//
//   parseZpl(text)                      the commands, split into labels, with their line numbers; ZplError when the input
//                                       is over a limit or is not ZPL text
//   session(parsed, { fonts, inflate }) .render(i, opts): label i as { width, height, bits (one byte a dot, 1 = black),
//                                       size: { from }, notes }; the commands between labels (stored graphics) are taken
//                                       in order as the labels are drawn
//   pngBytes(label, zlib)               a 1-bit grey PNG of a drawn label
//   readZpl(text, deps)                 parse and draw every label small (the shared hostile-input test's reader)
import { BarcodeError, code128ModeN, code128Auto, code128Runs, code39, qrSegment, qrEncode, dmCodewords, dmEncode } from './zpl-barcodes.js';

export class ZplError extends Error { constructor(code, info = {}) { super(code); this.name = 'ZplError'; this.code = code; this.info = info; } }

// Limits (research/zpl-viewer/limits.csv, SOURCES.md): text read at once; labels and commands in it; dots of one label
// (width x height: 4 x 6 in at 24 dots/mm is 8.6 million); bytes of all pictures unpacked (^GF, ~DG); characters of
// one field's data (the guide's 3K for a text block, with room); fieldDots: dots of all the fields one label draws,
// counted as each field's own size (a field may be as large as the largest label, and a label may hold up to the
// command limit of fields: 100,000 boxes the size of the label took too long to wait for), past it the label's later
// fields are not drawn and are said (fields-total)
export const LIMITS = { bytes: 32 * 1048576, labels: 2000, commands: 300000, dots: 16000000, side: 32000, pictures: 64 * 1048576, field: 32768, fieldDots: 1000000000 };
// dots per inch the page uses for sizes given in inches, by dots per millimetre (6 x 25.4 = 152.4, the others as the
// guide's ^GB page writes them)
export const DPI = { 6: 152, 8: 203, 12: 300, 24: 600 };

// ---------- reading the text ----------
// Commands whose data runs to the next caret only (a tilde can be part of it)
const DATA_TO_CARET = new Set(['FD', 'FV', 'SN']);
export function parseZpl(text) {
  if (typeof text !== 'string') throw new ZplError('not-text');
  if (text.length > LIMITS.bytes) throw new ZplError('too-big', { limit: LIMITS.bytes, got: text.length });
  const n = text.length;
  const items = []; // in order: { label: { cmds, line, closed } } | { cmd }
  let label = null, labels = 0, count = 0, line = 1, i = 0, nextCaret = -1, nextTilde = -1, controls = 0;
  const caretFrom = (j) => { if (nextCaret !== -2 && nextCaret < j) { nextCaret = text.indexOf('^', j); if (nextCaret < 0) nextCaret = -2; } return nextCaret === -2 ? n : nextCaret; };
  const tildeFrom = (j) => { if (nextTilde !== -2 && nextTilde < j) { nextTilde = text.indexOf('~', j); if (nextTilde < 0) nextTilde = -2; } return nextTilde === -2 ? n : nextTilde; };
  const lines = (a, b) => { for (let k = a; k < b; k++) { const c = text.charCodeAt(k); if (c === 10) line++; else if (c < 9 || (c > 13 && c < 32)) controls++; } };
  while (i < n) {
    const at = Math.min(caretFrom(i), tildeFrom(i));
    lines(i, at);
    if (at >= n) break;
    const pre = text[at], cmdLine = line;
    const a = (text[at + 1] || '').toUpperCase(), b = (text[at + 2] || '').toUpperCase();
    let name, j;
    if (pre === '^' && a === 'A' && b !== '@') { name = 'A'; j = at + 2; } else { name = a + b; j = at + 3; }
    let end;
    if (name === 'GF' && /^[Bb]/.test(text.slice(j, j + 1))) {
      // binary picture data: exactly b bytes after the fourth comma
      const head = /^([^,^~]*),([^,^~]*),([^,^~]*),([^,^~]*),/.exec(text.slice(j, j + 64));
      const len = head ? Math.max(0, Math.min(99999, parseInt(head[2], 10) || 0)) : 0;
      end = head ? Math.min(n, j + head[0].length + len) : Math.min(caretFrom(j), tildeFrom(j));
    } else end = DATA_TO_CARET.has(name) ? caretFrom(j) : Math.min(caretFrom(j), tildeFrom(j));
    lines(at, end);
    const cmd = { c: (pre === '~' ? '~' : '^') + name, p: text.slice(j, end), line: cmdLine };
    i = end;
    if (++count > LIMITS.commands) throw new ZplError('too-many-commands', { limit: LIMITS.commands });
    if (cmd.c === '^XA') {
      if (label) label.closed = false;
      if (++labels > LIMITS.labels) throw new ZplError('too-many-labels', { limit: LIMITS.labels });
      label = { cmds: [], line: cmdLine, closed: true };
      items.push({ label });
      continue;
    }
    if (cmd.c === '^XZ') { if (label) label = null; else items.push({ cmd }); continue; }
    if (label) label.cmds.push(cmd); else items.push({ cmd });
  }
  if (label) label.closed = false;
  if (!labels) throw new ZplError(controls > Math.max(8, n / 100) ? 'binary' : 'not-zpl');
  return { items, labels, lines: line };
}

// ---------- commands ----------
// drawn here
const DRAWN = new Set(['^FO', '^FT', '^FD', '^FV', '^FS', '^A', '^A@', '^CF', '^CI', '^FH', '^FX', '^FW', '^FB', '^FR', '^LR', '^LH', '^PW', '^LL', '^PO', '^PM',
  '^BY', '^BC', '^B3', '^BQ', '^BX', '^GB', '^GC', '^GE', '^GD', '^GF', '^XG', '^IM', '~DG', '^PQ']);
// printer settings, host questions and memory commands that do not change the dots of a label
const NO_EFFECT = new Set(['^MM', '^MN', '^MT', '^MD', '~SD', '^PR', '~PR', '^MC', '^JU', '^JZ', '^MF', '^ML', '^MP', '^MW', '^KD', '^KL', '^KN', '^KP', '^SZ', '~JA', '~JB', '~JC', '~JD', '~JE', '~JF',
  '~JL', '~JN', '~JO', '~JP', '~JQ', '~JR', '~JS', '^JS', '^JW', '~PS', '~PL', '~HS', '~HI', '~HM', '~HQ', '~HD', '~HB', '~HU', '^HH', '^HV', '^HW', '^HY', '^HZ', '^HT', '^HG', '^XB', '^PH', '~PH',
  '^PP', '~PP', '^CM', '^CO', '^CV', '^SC', '^SL', '^SP', '^SQ', '^SX', '^SE', '^SO', '^ST', '^WD', '~WC', '~WQ', '^NC', '~NC', '^NI', '^ND', '^NN', '^NP', '^NB', '^NS', '^NT', '^NW', '~TA', '^TO',
  '^ID', '~EG', '^JB', '^JH', '^JI', '~JI', '^JJ', '^JT', '^KC', '^KV', '^MA', '^MI', '^PN', '^PF', '~JX', '~RO', '~DY', '~DU', '~DT', '~DB', '~DE', '~DN', '~DS', '^IS', '^HF', '^CN', '^CP']);
// what the guide calls each barcode command (said when one is not drawn)
export const SYMBOLOGY = { '^B0': 'Aztec', '^BO': 'Aztec', '^B1': 'Code 11', '^B2': 'Interleaved 2 of 5', '^B4': 'Code 49', '^B5': 'Planet Code', '^B7': 'PDF417', '^B8': 'EAN-8', '^B9': 'UPC-E',
  '^BA': 'Code 93', '^BB': 'CODABLOCK', '^BD': 'MaxiCode', '^BE': 'EAN-13', '^BF': 'MicroPDF417', '^BI': 'Industrial 2 of 5', '^BJ': 'Standard 2 of 5', '^BK': 'ANSI Codabar', '^BL': 'LOGMARS',
  '^BM': 'MSI', '^BP': 'Plessey', '^BR': 'GS1 DataBar', '^BS': 'UPC/EAN extension', '^BT': 'TLC39', '^BU': 'UPC-A', '^BZ': 'POSTAL', '^BC': 'Code 128', '^B3': 'Code 39', '^BQ': 'QR Code', '^BX': 'Data Matrix' };

// bitmap fonts: [height, width] in dots and characters per inch, by dots per millimetre (the guide's font matrices;
// P to V only where the guide lists them)
const BITMAP = {
  6: { A: [9, 5, 25.4], B: [11, 7, 16.9], C: [18, 10, 12.7], D: [18, 10, 12.7], E: [21, 10, 11.7], F: [26, 13, 9.53], G: [60, 40, 3.18], H: [17, 11, 10.2], GS: [24, 24, 6.35] },
  8: { A: [9, 5, 33.3], B: [11, 7, 22.7], C: [18, 10, 16.9], D: [18, 10, 16.9], E: [28, 15, 10.2], F: [26, 13, 12.7], G: [60, 40, 4.2], H: [21, 13, 10.8], GS: [24, 24, 8.5] },
  12: { A: [9, 5, 50.8], B: [11, 7, 33.8], C: [18, 10, 25.4], D: [18, 10, 25.4], E: [42, 20, 23.4], F: [26, 13, 19.06], G: [60, 40, 6.36], H: [34, 22, 10.2], GS: [24, 24, 12.7] },
  24: { A: [9, 5, 100], B: [11, 7, 66.66], C: [18, 10, 50], D: [18, 10, 50], E: [42, 20, 11.54], F: [26, 13, 37.5], G: [60, 40, 12.5], H: [34, 22, 10.71], GS: [24, 24, 25] },
};
const SCALABLE_DEFAULT = { 0: [15, 12], P: [20, 18], Q: [28, 24], R: [35, 31], S: [40, 35], T: [48, 42], U: [59, 53], V: [80, 71] };

const int = (s, d) => { const v = parseInt(String(s ?? '').trim(), 10); return Number.isFinite(v) ? v : d; };
const num = (s, d) => { const v = parseFloat(String(s ?? '').trim()); return Number.isFinite(v) ? v : d; };
const yes = (s, d) => { const t = String(s ?? '').trim().toUpperCase(); return t === 'Y' ? true : t === 'N' ? false : d; };
const ORIENT = (s, d) => { const t = String(s ?? '').trim().toUpperCase(); return 'NRIB'.includes(t) && t ? t : d; };

// ---------- masks: what one field draws ----------
// { w, h, d: Uint8Array (1 = dark), ax, ay (the ^FT anchor: text baseline start, barcode base, picture bottom left) }
// a field (box, barcode, picture) of more dots than a label may hold is not made: its field is said as too large
class FieldTooBig extends Error {}
const mask = (w, h) => {
  w = Math.max(0, Math.floor(Number(w) || 0)); h = Math.max(0, Math.floor(Number(h) || 0));
  if (w > LIMITS.side || h > LIMITS.side || w * h > LIMITS.dots) throw new FieldTooBig();
  return { w, h, d: new Uint8Array(w * h), ax: 0, ay: 0 };
};
function rotate(m, o) {
  if (o === 'N') return m;
  const W = o === 'I' ? m.w : m.h, H = o === 'I' ? m.h : m.w, r = mask(W, H);
  for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) {
    if (!m.d[y * m.w + x]) continue;
    const [X, Y] = o === 'R' ? [m.h - 1 - y, x] : o === 'I' ? [m.w - 1 - x, m.h - 1 - y] : [y, m.w - 1 - x];
    r.d[Y * W + X] = 1;
  }
  [r.ax, r.ay] = o === 'R' ? [m.h - m.ay, m.ax] : o === 'I' ? [m.w - m.ax, m.h - m.ay] : [m.ay, m.w - m.ax];
  return r;
}
function fillRect(m, x0, y0, w, h, v = 1) {
  const x1 = Math.min(m.w, x0 + w), y1 = Math.min(m.h, y0 + h);
  for (let y = Math.max(0, y0); y < y1; y++) m.d.fill(v, y * m.w + Math.max(0, x0), y * m.w + x1);
}

// a box with rounded corners: radius = rounding / 8 x the shorter side / 2 (the guide's formula); thickness inward
function boxMask(w, h, t, r) {
  t = Math.max(1, t); w = Math.max(w, t); h = Math.max(h, t);
  const m = mask(w, h);
  const rad = (Math.min(Math.max(0, r), 8) / 8) * (Math.min(w, h) / 2);
  if (!rad) { fillRect(m, 0, 0, w, h); if (w > 2 * t && h > 2 * t) fillRect(m, t, t, w - 2 * t, h - 2 * t, 0); return m; }
  const inside = (px, py, x0, y0, x1, y1, rr) => {
    if (px < x0 || px > x1 || py < y0 || py > y1) return false;
    const cx = px < x0 + rr ? x0 + rr : px > x1 - rr ? x1 - rr : px, cy = py < y0 + rr ? y0 + rr : py > y1 - rr ? y1 - rr : py;
    return (px - cx) ** 2 + (py - cy) ** 2 <= rr * rr;
  };
  const inner = Math.max(0, rad - t);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const px = x + 0.5, py = y + 0.5;
    if (inside(px, py, 0, 0, w, h, rad) && !inside(px, py, t, t, w - t, h - t, inner)) m.d[y * w + x] = 1;
  }
  return m;
}
function ellipseMask(w, h, t) {
  w = Math.max(1, w); h = Math.max(1, h); t = Math.max(1, t);
  const m = mask(w, h), a = w / 2, b = h / 2, ai = a - t, bi = b - t;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = x + 0.5 - a, dy = y + 0.5 - b;
    if ((dx * dx) / (a * a) + (dy * dy) / (b * b) > 1) continue;
    if (ai > 0 && bi > 0 && (dx * dx) / (ai * ai) + (dy * dy) / (bi * bi) < 1) continue;
    m.d[y * w + x] = 1;
  }
  return m;
}
function diagonalMask(w, h, t, right) {
  w = Math.max(1, w); h = Math.max(1, h); t = Math.max(1, t);
  const m = mask(w, h);
  for (let y = 0; y < h; y++) {
    const f = h > 1 ? y / (h - 1) : 0, x0 = Math.round((right ? 1 - f : f) * Math.max(0, w - t));
    fillRect(m, x0, y, t, 1);
  }
  return m;
}

// ---------- pictures (^GF, ~DG) ----------
const HEX = new Int8Array(128).fill(-1);
for (let k = 0; k < 16; k++) HEX['0123456789ABCDEF'.charCodeAt(k)] = k, HEX['0123456789abcdef'.charCodeAt(k)] = k;
// ASCII hexadecimal with the guide's compression (G..Y repeat 1..19, g..z repeat 20..400, ',' the rest of the row 0,
// '!' the rest of the row 1, ':' the row before again) -> `total` bytes, rows of `perRow`; null when the data ends short
function hexPicture(s, total, perRow) {
  const out = new Uint8Array(total), nib = perRow * 2;
  let pos = 0, rep = 0, row = 0; // pos: nibbles written in this row
  const put = (v) => { const at = row * perRow + (pos >> 1); if (pos & 1) out[at] |= v; else out[at] = v << 4; pos++; if (pos === nib) { pos = 0; row++; } };
  const rows = total / perRow;
  for (let k = 0; k < s.length && row < rows; k++) {
    const c = s.charCodeAt(k);
    if (c < 128 && HEX[c] >= 0) { const times = rep || 1; rep = 0; for (let t = 0; t < times && row < rows; t++) put(HEX[c]); continue; }
    if (c >= 71 && c <= 89) { rep += c - 70; continue; } // G..Y
    if (c >= 103 && c <= 122) { rep += (c - 102) * 20; continue; } // g..z
    if (c === 44 || c === 33) { const v = c === 33 ? 15 : 0; do put(v); while (pos !== 0 && row < rows); rep = 0; continue; }
    if (c === 58) { if (row > 0 && pos === 0) { out.copyWithin(row * perRow, (row - 1) * perRow, row * perRow); row++; } rep = 0; continue; }
  }
  return row >= rows ? out : null;
}
function base64Bytes(s) {
  const clean = s.replace(/[^A-Za-z0-9+/=]/g, '');
  if (typeof atob === 'function') { const bin = atob(clean); const out = new Uint8Array(bin.length); for (let k = 0; k < bin.length; k++) out[k] = bin.charCodeAt(k); return out; }
  return new Uint8Array(Buffer.from(clean, 'base64'));
}
// picture data in any of the forms the guide gives -> bytes, or null when it cannot be read (said by the caller)
function pictureBytes(data, total, perRow, deps, tally) {
  // (a picture of more dots than a label may hold is not unpacked: said as a picture not drawn)
  if (!(total > 0) || !(perRow > 0) || total % perRow || total * 8 > LIMITS.dots) return null;
  tally(total);
  const z = /^\s*:(Z64|B64):([^:]*)/.exec(data);
  if (z) {
    let bytes;
    try { bytes = base64Bytes(z[2]); } catch { return null; }
    if (z[1] === 'B64') return bytes.length >= total ? bytes.subarray(0, total) : null;
    const out = deps.inflate ? deps.inflate(bytes, total) : null;
    return out && out.length >= total ? out.subarray(0, total) : null;
  }
  return hexPicture(data, total, perRow);
}
function pictureMask(bytes, perRow, mx = 1, my = 1) {
  const rows = bytes.length / perRow, w = perRow * 8 * mx, h = rows * my, m = mask(w, h);
  for (let y = 0; y < rows; y++) for (let bx = 0; bx < perRow; bx++) {
    const v = bytes[y * perRow + bx];
    if (!v) continue;
    for (let k = 0; k < 8; k++) if (v & (0x80 >> k)) for (let yy = 0; yy < my; yy++) m.d.fill(1, (y * my + yy) * w + (bx * 8 + k) * mx, (y * my + yy) * w + (bx * 8 + k + 1) * mx);
  }
  return m;
}
// zlib or gzip data unpacked by fflate's Decompress (deps.fflate), fed in 1 KB pieces, refused past `cap` bytes (so a
// small picture that unpacks to a large one is stopped before it takes the memory)
export function inflateCapped(fflate, data, cap) {
  const parts = [];
  let got = 0, over = false;
  const d = new fflate.Decompress((chunk) => { if (over) return; got += chunk.length; if (got > cap + 1024) { over = true; return; } parts.push(chunk); });
  for (let k = 0; k < data.length && !over; k += 1024) d.push(data.subarray(k, Math.min(data.length, k + 1024)), k + 1024 >= data.length);
  if (over) return null;
  const out = new Uint8Array(Math.min(got, cap)); let at = 0;
  for (const p of parts) { const take = Math.min(p.length, out.length - at); out.set(p.subarray(0, take), at); at += take; if (at >= out.length) break; }
  return out;
}

// ---------- field data ----------
const WIN1252 = { 128: 8364, 130: 8218, 131: 402, 132: 8222, 133: 8230, 134: 8224, 135: 8225, 136: 710, 137: 8240, 138: 352, 139: 8249, 140: 338, 142: 381, 145: 8216, 146: 8217, 147: 8220, 148: 8221, 149: 8226, 150: 8211, 151: 8212, 152: 732, 153: 8482, 154: 353, 155: 8250, 156: 339, 158: 382, 159: 376 };
// ^FD data with ^FH escapes and the ^CI character set -> { text, bytes } (bytes: what a barcode encodes)
function fieldText(raw, fh, ci, note, line) {
  let data = raw.replace(/[\r\n]/g, '');
  // a field whose text is surely longer than LIMITS.field is not decoded (its per-character arrays would take hundreds
  // of MiB): each character of the text takes at most 9 characters of data (a 3-byte UTF-8 character as three ^FH
  // escapes); the caller says it as 'field-long', as for a decoded text over the limit
  if (data.length > 9 * LIMITS.field) return { long: true, text: '', bytes: new Uint8Array(0) };
  const utf8 = ci === 28;
  const bytes = [];
  const enc = new TextEncoder();
  for (let k = 0; k < data.length; k++) {
    const ch = data[k];
    if (fh && ch === fh && k + 2 < data.length + 0 && HEX[data.charCodeAt(k + 1)] >= 0 && HEX[data.charCodeAt(k + 2)] >= 0) { bytes.push(HEX[data.charCodeAt(k + 1)] * 16 + HEX[data.charCodeAt(k + 2)]); k += 2; continue; }
    const cp = data.codePointAt(k);
    if (cp > 0xffff) k++;
    if (cp < 128) bytes.push(cp);
    else if (utf8 || cp > 255) for (const b of enc.encode(String.fromCodePoint(cp))) bytes.push(b);
    else bytes.push(cp);
  }
  let text;
  if (utf8) text = new TextDecoder('utf-8').decode(new Uint8Array(bytes));
  else {
    let high = false;
    text = bytes.map((b) => { if (b >= 128) high = true; return String.fromCharCode(ci === 27 && WIN1252[b] ? WIN1252[b] : b); }).join('');
    if (high && ci !== 27) note({ code: 'charset', line, ci });
  }
  return { text, bytes: new Uint8Array(bytes) };
}

// ---------- one label ----------
// opts: { dpmm, width, height (dots, the person's choice), fromUser (true: the person typed the size), small (Node:
// draw at most 100 x 100 dots) }
export function session(parsed, deps = {}) {
  const fonts = deps.fonts || boxFonts();
  const stored = new Map(); // name -> mask (~DG)
  let cursor = 0, labelIndex = -1, picturesUsed = 0;
  // the settings the maker's guide says are kept until a new value is sent or the printer is turned off: ^LH, ^LL,
  // ^FW, ^LR, ^PO, ^PM and ^BY carry from one label to the next; ^CF, ^CI and ^PW do not here (NOT_CARRIED)
  const carry = { home: [0, 0], fw: 'N', by: [2, 3, 10], lr: false, po: 'N', pm: false, ll: null };
  const setBefore = new Set();
  const labelsAt = parsed.items.map((x, k) => (x.label ? k : -1)).filter((k) => k >= 0);
  const pictureTally = (n) => { picturesUsed += n; if (picturesUsed > LIMITS.pictures) throw new ZplError('pictures', { limit: LIMITS.pictures }); };
  const store = (cmd, note) => {
    const m = /^([^,]*),([^,]*),([^,]*),([\s\S]*)$/.exec(cmd.p);
    if (!m) { note({ code: 'picture', cmd: cmd.c, line: cmd.line }); return; }
    const name = pictureName(m[1]), total = int(m[2], 0), perRow = int(m[3], 0);
    const bytes = pictureBytes(m[4], total, perRow, deps, pictureTally);
    if (!bytes) { note({ code: 'picture', cmd: cmd.c, line: cmd.line }); return; }
    stored.set(name, { bytes, perRow });
  };
  function render(i, opts = {}) {
    if (i !== labelIndex + 1) throw new Error('labels are drawn in order');
    labelIndex = i;
    const notes = [];
    const note = (n) => notes.push(n); // n: { code, …what the sentence names }
    // the commands before this label (graphics stored between labels)
    for (; cursor < labelsAt[i]; cursor++) {
      const it = parsed.items[cursor];
      if (it.cmd.c === '~DG') store(it.cmd, note);
      else if (NO_EFFECT.has(it.cmd.c)) note({ code: 'no-effect', cmd: it.cmd.c, line: it.cmd.line });
      else note({ code: 'outside', cmd: it.cmd.c, line: it.cmd.line });
    }
    cursor = labelsAt[i] + 1;
    const lab = parsed.items[labelsAt[i]].label;
    if (!lab.closed) note({ code: 'unclosed', line: lab.line });
    // a setting an earlier label made that this page does not carry over (the guide does not say it is kept), when
    // this label does not make it itself
    for (const c of setBefore) if (!lab.cmds.some((x) => x.c === c)) note({ code: 'not-carried', cmd: c, line: lab.line });
    const r = drawLabel(lab, opts, { fonts, deps, note, notes, stored, store, pictureTally, carry });
    for (const x of lab.cmds) if (NOT_CARRIED.has(x.c)) setBefore.add(x.c);
    return r;
  }
  return { render, count: labelsAt.length };
}
const NOT_CARRIED = new Set(['^CF', '^CI', '^PW']);
// the most characters of cps from `at` (0 to all the rest) whose text passes ok (ok holds for a piece if it holds for
// a longer one: widths only grow): doubling, then halving between the last that passed and the first that did not
export function fitted(cps, at, ok) {
  const rest = cps.length - at, piece = (n) => cps.slice(at, at + n).join('');
  let good = 0, bad = 1;
  while (bad <= rest && ok(piece(bad))) { good = bad; bad *= 2; }
  if (bad > rest) { if (good === rest || ok(piece(rest))) return rest; bad = rest; }
  while (bad - good > 1) { const mid = (good + bad) >> 1; if (ok(piece(mid))) good = mid; else bad = mid; }
  return good;
}
// the commands whose shape or picture is made when the command is read (not at the field's end)
const MADE_AT_ONCE = new Set(['^GB', '^GC', '^GE', '^GD', '^GF', '^XG', '^IM']);
const pictureName = (s) => String(s || '').trim().toUpperCase().replace(/^[REBA]:/, '').replace(/\.GRF$/, '') || 'UNKNOWN';

function drawLabel(lab, opts, { fonts, deps, note, notes, stored, store, pictureTally, carry }) {
  const dpmm = [6, 8, 12, 24].includes(opts.dpmm) ? opts.dpmm : 8;
  // the size: the person's when typed, else ^PW / ^LL of this label (^LL: or of an earlier label), else the person's
  // (the page's default)
  let pw = null, ll = null, llLast = null;
  for (const c of lab.cmds) {
    if (c.c === '^PW' && pw === null) pw = int(c.p, null);
    if (c.c === '^LL') { const v = int(String(c.p).split(',')[0], null); if (ll === null) ll = v; if (v > 0) llLast = v; }
  }
  if (ll === null && carry.ll > 0) ll = carry.ll;
  if (llLast) carry.ll = llLast;
  let W = opts.width || 812, H = opts.height || 1218, from = 'choice';
  if (!opts.fromUser) { if (pw > 0) { W = pw; from = 'zpl'; } if (ll > 0) { H = ll; from = 'zpl'; } }
  if (opts.small) { W = Math.min(W, 100); H = Math.min(H, 100); }
  if (W > LIMITS.side || H > LIMITS.side || W * H > LIMITS.dots) throw new ZplError('label-dots', { w: W, h: H, limit: LIMITS.dots });
  const bits = new Uint8Array(W * H);
  // state
  const st = {
    home: [...carry.home], fw: carry.fw, cf: ['A', 9, 5], font: null, by: [...carry.by], ci: 0, lr: carry.lr, po: carry.po, pm: carry.pm,
    fo: null, ft: null, fh: null, fr: false, fb: null, field: null, lastEnd: [0, 0],
  };
  let off = 0, drawnFields = 0, fieldDots = 0, skipped = 0, skippedLine = 0;
  const over = () => fieldDots > LIMITS.fieldDots;
  const place = (m, op, how, line) => {
    if (!m || !m.w || !m.h) return;
    fieldDots += m.w * m.h;
    const [x0, y0] = how.ft ? [how.x - m.ax, how.y - m.ay] : [how.x, how.y];
    let outside = false;
    for (let y = 0; y < m.h; y++) {
      const Y = y0 + y;
      if (Y < 0 || Y >= H) { if (m.d.subarray(y * m.w, (y + 1) * m.w).includes(1)) outside = true; continue; }
      for (let x = 0; x < m.w; x++) {
        if (!m.d[y * m.w + x]) continue;
        const X = x0 + x;
        if (X < 0 || X >= W) { outside = true; continue; }
        const k = Y * W + X;
        bits[k] = op === 'xor' ? bits[k] ^ 1 : op === 'clear' ? 0 : 1;
      }
    }
    if (outside) { off++; note({ code: 'off-label', line }); }
    drawnFields++;
  };
  const opOf = (white) => (st.fr || st.lr ? 'xor' : white ? 'clear' : 'or');
  // a field is drawn at ^FS (or at the next ^FO/^FT, or at the end of the label, when ^FS is missing)
  const endField = () => {
    const f = st.field;
    st.field = null;
    if (!f) { st.fr = false; st.fb = null; st.fh = null; st.font = null; return; }
    // past the dots of fields one label draws: not drawn, counted (said once at the end of the label)
    if (over()) { if (f.data !== null || f.graphic || f.barcode || f.skip) { skipped++; skippedLine ||= f.line; } st.fr = false; st.fb = null; st.fh = null; st.font = null; return; }
    const pos = f.ft || f.fo || { x: 0, y: 0, ft: false };
    const how = { x: pos.x + st.home[0], y: pos.y + st.home[1], ft: !!pos.ft };
    try { drawField(f, how); } catch (e) { if (e instanceof BarcodeError) note({ code: 'barcode-data', cmd: f.barcode ? f.barcode.c : '^FD', line: f.line, why: e.code }); else if (e instanceof FieldTooBig) note({ code: 'field-big', line: f.line }); else throw e; }
    st.fr = false; st.fb = null; st.fh = null; st.font = null;
  };
  const field = () => (st.field ||= { fo: st.fo, ft: st.ft, line: null, data: null, barcode: null, graphic: null });
  function fontOf() {
    const f = st.font || { name: st.cf[0], o: st.fw, h: st.cf[1], w: st.cf[2], named: null };
    return f;
  }
  // a text field -> mask (normal orientation, anchor at the baseline start), or null when its font cannot draw it
  function textMask(text, f, line, block) {
    const name = String(f.name || 'A').toUpperCase();
    const bm = (BITMAP[dpmm] || BITMAP[8])[name];
    let style;
    if (bm && !f.named) {
      const mh = Math.min(10, Math.max(1, Math.round((f.h || bm[0]) / bm[0]) || 1));
      const mw = f.w ? Math.min(10, Math.max(1, Math.round(f.w / bm[1]) || 1)) : mh;
      style = { mono: true, cellH: bm[0] * mh, cellW: bm[1] * mw, advance: Math.max(bm[1] * mw + 1, Math.round(((25.4 * dpmm) / bm[2]) * mw)), bold: false };
    } else {
      const def = SCALABLE_DEFAULT[name] || SCALABLE_DEFAULT[0];
      if (!SCALABLE_DEFAULT[name] && !f.named) note({ code: 'font-stand-in', line, font: name });
      let h = f.h, w = f.w;
      if (!h && !w) { h = def[0]; w = def[1]; } else if (!h) h = Math.round((w * def[0]) / def[1]); else if (!w) w = Math.round((h * def[1]) / def[0]);
      style = { mono: false, cellH: Math.max(1, h), cellW: Math.max(1, w), bold: true };
    }
    for (const ch of text) if (!fonts.covers(ch.codePointAt(0))) { note({ code: 'font-missing', line }); return null; }
    if (!block) { const g = fonts.draw(text, style); if (!g) note({ code: 'field-big', line }); return g; }
    // ^FB: words wrapped to the block width, \& a new line, lines past the last drawn over the last (the guide)
    const width = Math.max(0, block.w);
    if (width < style.cellW) { note({ code: 'block-overflow', line }); return null; }
    // not done here: J (justified) is drawn as L; \\ (a backslash) and \<character> (a soft hyphen) are drawn as typed
    // — each said. A word too long for a line of its own is broken with a hyphen at the block's right edge, the rest on
    // the next line, as the guide says a printer does (where the break falls follows the stand-in typeface's widths); a
    // single character wider than the block is drawn cut at its edge and said.
    if (block.just === 'J') note({ code: 'block-justify', line });
    if (/\\[^&]/.test(text)) note({ code: 'block-escape', line });
    const lines = [];
    let wide = false;
    for (const para of text.split('\\&')) {
      let cur = '';
      for (let word of para.split(' ')) {
        if (word && fonts.measure(word, style) > width) {
          if (cur) { lines.push(cur); cur = ''; }
          const cps = Array.from(word);
          let at = 0;
          // (each piece is found by measuring pieces of up to twice its length, never the whole rest of the word)
          while (fitted(cps, at, (s) => fonts.measure(s, style) <= width) < cps.length - at) {
            const k = fitted(cps, at, (s) => fonts.measure(s + '-', style) <= width);
            if (!k && !wide) { wide = true; note({ code: 'block-overflow', line }); }
            lines.push(k ? cps.slice(at, at + k).join('') + '-' : cps[at]);
            at += Math.max(1, k);
          }
          word = cps.slice(at).join('');
        }
        const tryLine = cur ? cur + ' ' + word : word;
        if (fonts.measure(tryLine, style) <= width || !cur) { cur = tryLine; continue; }
        lines.push(cur); cur = word;
      }
      lines.push(cur);
    }
    const max = Math.max(1, block.lines), lh = style.cellH + block.gap;
    if (lines.length > max && !wide) note({ code: 'block-overflow', line });
    const m = mask(width, Math.max(1, lh * (max - 1) + style.cellH));
    let ay = 0;
    lines.forEach((ln, k) => {
      const row = Math.min(k, max - 1), g = fonts.draw(ln, style);
      if (!g) { note({ code: 'field-big', line }); return; }
      const lw = g.w, x = block.just === 'C' ? Math.round((width - lw) / 2) : block.just === 'R' ? width - lw : (k ? block.indent : 0);
      const y = row * lh;
      for (let yy = 0; yy < g.h; yy++) for (let xx = 0; xx < g.w; xx++) if (g.d[yy * g.w + xx] && x + xx >= 0 && x + xx < m.w && y + yy < m.h) m.d[(y + yy) * m.w + x + xx] = 1;
      ay = (max - 1) * lh + g.ay;
    });
    m.ax = 0; m.ay = ay || style.cellH;
    return m;
  }
  function barcodeMask(bc, data, line) {
    const [mw, ratio, byh] = st.by;
    const p = bc.p.split(','), o = ORIENT(p[0], st.fw);
    const font = fontOf();
    const line1d = (runs, h, text, showText, above) => {
      const width = runs.reduce((a, b) => a + b, 0);
      let tm = null;
      if (showText && text) tm = textMask(text, font, line, null);
      const th = tm ? tm.h : 0;
      const m = mask(Math.max(width, tm ? tm.w : 0), h + th);
      let x = 0, dark = true;
      const top = above ? th : 0;
      for (const r of runs) { if (dark) fillRect(m, x, top, r, h); x += r; dark = !dark; }
      if (tm) { const tx = Math.max(0, Math.round((width - tm.w) / 2)), ty = above ? 0 : h; for (let yy = 0; yy < tm.h; yy++) for (let xx = 0; xx < tm.w; xx++) if (tm.d[yy * tm.w + xx]) m.d[(ty + yy) * m.w + tx + xx] = 1; }
      m.ax = 0; m.ay = top + h;
      return { m, o };
    };
    if (bc.c === '^BC') {
      const h = int(p[1], byh), f = yes(p[2], true), g = yes(p[3], false), e = yes(p[4], false), mode = String(p[5] || 'N').trim().toUpperCase() || 'N';
      if (mode === 'U' || mode === 'D') { note({ code: 'barcode-mode', cmd: '^BC', line, mode }); return null; }
      if (e) { note({ code: 'barcode-mode', cmd: '^BC', line, mode: 'e' }); return null; }
      const enc = mode === 'A' ? code128Auto(data.text) : code128ModeN(data.text);
      return line1d(code128Runs(enc.values).map((r) => r * mw), h, enc.text, f, g);
    }
    if (bc.c === '^B3') {
      const e = yes(p[1], false), h = int(p[2], byh), f = yes(p[3], true), g = yes(p[4], false);
      const enc = code39(data.text, e);
      const wide = Math.max(mw * 2, Math.floor(mw * Math.min(3, Math.max(2, ratio)) + 1e-9)); // (the guide's table: whole dots, rounded down)
      // bar, space, … of each character, and a narrow space ('g') between characters
      const merged = enc.elements.map((x) => (x === 'w' ? wide : mw));
      return line1d(merged, h, enc.text, f, g);
    }
    if (bc.c === '^BQ') {
      const model = int(p[1], 2), mag = Math.min(100, Math.max(1, int(p[2], { 6: 1, 8: 2, 12: 3, 24: 6 }[dpmm]))), mask7 = int(p[4], 7);
      if (model !== 2) { note({ code: 'barcode-mode', cmd: '^BQ', line, mode: 'model ' + model }); return null; }
      const s = data.text;
      const head = /^([HQML])([AM]),/.exec(s);
      if (!head) { note({ code: 'barcode-mode', cmd: '^BQ', line, mode: s.startsWith('D') ? 'mixed' : 'switches' }); return null; }
      const body = data.bytes.subarray(3);
      // the error level is the one the field data names (a switch the guide makes mandatory); a different one in ^BQ's
      // fourth parameter is said
      const lv = String(p[3] ?? '').trim().toUpperCase();
      if (lv && lv !== head[1]) note({ code: 'qr-level', line, level: head[1], asked: lv });
      if (!body.length || (head[2] === 'M' && body.length < 2)) throw new BarcodeError('empty');
      let segs;
      if (head[2] === 'A') segs = [qrSegment('B', body)];
      else {
        const mch = String.fromCharCode(body[0] || 0);
        if (mch === 'N' || mch === 'A') segs = [qrSegment(mch, body.subarray(1))];
        else if (mch === 'B') { const cnt = int(String.fromCharCode(...body.subarray(1, 5)), -1); if (cnt < 0 || cnt > body.length - 5) throw new BarcodeError('qr-mode'); if (!cnt) throw new BarcodeError('empty'); segs = [qrSegment('B', body.subarray(5, 5 + cnt))]; }
        else { note({ code: 'barcode-mode', cmd: '^BQ', line, mode: 'kanji' }); return null; }
      }
      const q = qrEncode(segs, head[1], mask7);
      const m = mask(q.size * mag, q.size * mag);
      for (let y = 0; y < q.size; y++) for (let x = 0; x < q.size; x++) if (q.modules[y][x]) fillRect(m, x * mag, y * mag, mag, mag);
      m.ax = 0; m.ay = m.h;
      return { m, o: 'N' };
    }
    if (bc.c === '^BX') {
      // the escape character: the one ^BX names, else the default, which the maker's guide gives as the underscore in
      // its field data notes and for firmware V60.13.0.12 and later, and as the tilde in its table of parameters (for
      // the firmware before): data holding either is not drawn without a named one (escape-default)
      const quality = int(p[2], 0), cols = int(p[3], 0), rows = int(p[4], 0), named = (p[6] ?? '').length ? p[6][0] : null, aspect = int(p[7], 1);
      if (quality !== 200) { note({ code: 'barcode-mode', cmd: '^BX', line, mode: 'quality ' + quality }); return null; }
      if (named !== null ? data.text.includes(named) : /[_~]/.test(data.text)) { note({ code: 'barcode-mode', cmd: '^BX', line, mode: named !== null ? 'escape' : 'escape-default' }); return null; }
      const sym = dmEncode(dmCodewords(data.bytes), { rectangular: aspect === 2, rows: rows && cols ? rows : 0, cols: rows && cols ? cols : 0 });
      let mod = int(p[1], 0);
      if (!mod) mod = Math.max(1, Math.round(byh / sym.rows));
      const m = mask(sym.cols * mod, sym.rows * mod);
      for (let y = 0; y < sym.rows; y++) for (let x = 0; x < sym.cols; x++) if (sym.modules[y][x] === 1) fillRect(m, x * mod, y * mod, mod, mod);
      m.ax = 0; m.ay = m.h;
      return { m, o };
    }
    note({ code: 'barcode', cmd: bc.c, line, name: SYMBOLOGY[bc.c] || bc.c });
    return null;
  }
  function drawField(f, how) {
    if (f.graphic) { const g = f.graphic; place(rotate(g.m, g.o || 'N'), opOf(g.white), how, f.line); return; }
    if (f.data === null) return;
    const data = fieldText(f.data, f.fh, st.ci, note, f.line);
    if (data.long || data.text.length > LIMITS.field) { note({ code: 'field-long', line: f.line }); return; }
    if (f.barcode) {
      const r = barcodeMask(f.barcode, data, f.line);
      if (r) place(rotate(r.m, r.o), opOf(false), how, f.line);
      return;
    }
    const font = f.font || fontOf();
    if (font.named) note({ code: 'named-font', line: f.line, font: font.named });
    const m = textMask(data.text, font, f.line, f.fb);
    if (!m) return;
    const r = rotate(m, font.o || st.fw);
    place(r, opOf(false), how, f.line);
    st.lastEnd = [how.x + r.w, how.y];
  }
  for (const c of lab.cmds) {
    // past the dots of fields: a shape or picture is not made at all (only marked, to be counted at its field's end)
    if (over() && MADE_AT_ONCE.has(c.c)) { const f = field(); f.skip = true; f.line ??= c.line; continue; }
    const p = c.p.split(',');
    try {
    switch (c.c) {
      case '^FO': case '^FT': {
        if (st.field && (st.field.data !== null || st.field.graphic)) endField();
        const ft = c.c === '^FT';
        const x = int(p[0], ft ? st.lastEnd[0] - st.home[0] : 0), y = int(p[1], ft ? st.lastEnd[1] - st.home[1] : 0);
        if (p[2] !== undefined && p[2].trim() && p[2].trim() !== '0') note({ code: 'justify', cmd: c.c, line: c.line });
        const pos = { x, y, ft };
        if (st.field) { st.field.fo = ft ? null : pos; st.field.ft = ft ? pos : null; }
        st.fo = ft ? null : pos; st.ft = ft ? pos : null;
        field().fo = st.fo; field().ft = st.ft;
        break;
      }
      case '^FD': case '^FV': { const f = field(); f.data = (f.data || '') + c.p; f.line ??= c.line; f.fh = st.fh; f.fb = st.fb; f.font = st.font; break; }
      case '^FS': if (st.field) { st.field.line ??= c.line; endField(); } else { st.fr = false; st.fb = null; st.fh = null; st.font = null; } st.fo = st.ft = null; break;
      case '^A': {
        const name = c.p[0] || st.cf[0], rest = c.p.slice(1).split(',');
        st.font = { name, o: ORIENT(rest[0], st.fw), h: int(rest[1], 0) || (rest[1] === undefined ? st.cf[1] : 0), w: int(rest[2], 0), named: null };
        if (!st.font.h && !st.font.w) { st.font.h = st.cf[1]; st.font.w = st.cf[2]; }
        if (st.field) st.field.font = st.font;
        break;
      }
      case '^A@': {
        const where = (p[3] || '').trim();
        st.font = { name: '0', o: ORIENT(p[0], st.fw), h: int(p[1], 0), w: int(p[2], 0), named: where || 'default' };
        if (!st.font.h && !st.font.w) { st.font.h = st.cf[1]; st.font.w = st.cf[2]; }
        if (st.field) st.field.font = st.font;
        break;
      }
      case '^CF': { const name = (p[0] || '').trim() || st.cf[0]; const h = int(p[1], 0), w = int(p[2], 0); st.cf = [name, h || (w ? 0 : st.cf[1]), w || (h ? 0 : st.cf[2])]; break; }
      case '^CI': { const v = int(p[0], 0); st.ci = v; if (v === 29 || v === 30 || v === 31 || v === 34 || v === 35 || v === 36) note({ code: 'charset-unread', line: c.line, ci: v }); break; }
      case '^FH': st.fh = c.p.trim()[0] || '_'; if (st.field) st.field.fh = st.fh; break;
      case '^FX': break;
      case '^FW': st.fw = ORIENT(p[0], st.fw); if (p[1] !== undefined && p[1].trim() && p[1].trim() !== '0') note({ code: 'justify', cmd: c.c, line: c.line }); break;
      case '^FB': st.fb = { w: int(p[0], 0), lines: Math.max(1, int(p[1], 1)), gap: int(p[2], 0), just: String(p[3] || 'L').trim().toUpperCase() || 'L', indent: int(p[4], 0) }; if (st.field) st.field.fb = st.fb; break;
      case '^FR': st.fr = true; break;
      case '^LR': st.lr = yes(p[0], false); break;
      case '^LH': st.home = [int(p[0], 0), int(p[1], 0)]; break;
      case '^PW': case '^LL': break;
      case '^PO': st.po = String(p[0] || 'N').trim().toUpperCase() === 'I' ? 'I' : 'N'; break;
      case '^PM': st.pm = yes(p[0], false); break;
      case '^BY': st.by = [Math.min(10, Math.max(1, int(p[0], st.by[0]))), num(p[1], st.by[1]), int(p[2], st.by[2])]; break;
      case '^PQ': { const q = int(p[0], 1); if (q > 1) note({ code: 'quantity', line: c.line, n: q }); break; }
      case '^GB': { const t = Math.max(1, int(p[2], 1)); const w = int(p[0], t), h = int(p[1], t); const f = field(); f.graphic = { m: boxMask(w || t, h || t, t, int(p[4], 0)), white: String(p[3] || '').trim().toUpperCase() === 'W' }; f.graphic.m.ay = f.graphic.m.h; f.line ??= c.line; break; }
      case '^GC': { const d = Math.min(4095, Math.max(3, int(p[0], 3))), t = Math.max(1, int(p[1], 1)); const f = field(); f.graphic = { m: ellipseMask(d, d, t), white: String(p[2] || '').trim().toUpperCase() === 'W' }; f.graphic.m.ay = d; f.line ??= c.line; break; }
      case '^GE': { const t = Math.max(1, int(p[2], 1)); const w = Math.min(4095, int(p[0], t)), h = Math.min(4095, int(p[1], t)); const f = field(); f.graphic = { m: ellipseMask(w, h, t), white: String(p[3] || '').trim().toUpperCase() === 'W' }; f.graphic.m.ay = h; f.line ??= c.line; break; }
      case '^GD': { const t = Math.max(1, int(p[2], 1)); const w = int(p[0], Math.max(3, t)), h = int(p[1], Math.max(3, t)); const o = String(p[4] || 'R').trim(); const f = field(); f.graphic = { m: diagonalMask(w, h, t, o !== 'L' && o !== '\\'), white: String(p[3] || '').trim().toUpperCase() === 'W' }; f.graphic.m.ay = h; f.line ??= c.line; break; }
      case '^GF': {
        const m4 = /^([^,]*),([^,]*),([^,]*),([^,]*),([\s\S]*)$/.exec(c.p);
        const type = m4 ? m4[1].trim().toUpperCase() || 'A' : 'A';
        if (!m4 || type === 'C') { note({ code: m4 ? 'picture-kind' : 'picture', cmd: '^GF', line: c.line }); break; }
        const total = int(m4[3], 0), perRow = int(m4[4], 0);
        let bytes;
        if (type === 'B') { const raw = m4[5]; bytes = raw.length >= total && total > 0 && perRow > 0 && !(total % perRow) && total * 8 <= LIMITS.dots ? Uint8Array.from(raw.slice(0, total), (ch) => ch.charCodeAt(0) & 255) : null; if (bytes) pictureTally(total); }
        else bytes = pictureBytes(m4[5], total, perRow, deps, pictureTally);
        if (!bytes) { note({ code: 'picture', cmd: '^GF', line: c.line }); break; }
        const f = field(); f.graphic = { m: pictureMask(bytes, perRow), white: false }; f.graphic.m.ay = f.graphic.m.h; f.line ??= c.line;
        break;
      }
      case '~DG': store(c, note); break;
      case '^XG': case '^IM': {
        const name = pictureName(p[0]), g = stored.get(name);
        if (!g) { note({ code: 'picture-missing', cmd: c.c, line: c.line, name }); break; }
        const mx = c.c === '^XG' ? Math.min(10, Math.max(1, int(p[1], 1))) : 1, my = c.c === '^XG' ? Math.min(10, Math.max(1, int(p[2], 1))) : 1;
        if (g.perRow * 8 * mx * (g.bytes.length / g.perRow) * my > LIMITS.dots) { note({ code: 'picture', cmd: c.c, line: c.line }); break; }
        const f = field(); f.graphic = { m: pictureMask(g.bytes, g.perRow, mx, my), white: false }; f.graphic.m.ay = f.graphic.m.h; f.line ??= c.line;
        break;
      }
      default: {
        if (/^\^B[0-9A-Z]$/.test(c.c)) { const f = field(); f.barcode = c; f.line ??= c.line; if (c.c === '^BQ') { /* QR ignores ^FW */ } break; }
        if (DRAWN.has(c.c)) break;
        if (NO_EFFECT.has(c.c)) note({ code: 'no-effect', cmd: c.c, line: c.line });
        else note({ code: 'unsupported', cmd: c.c, line: c.line });
      }
    }
    } catch (e) { if (e instanceof FieldTooBig) note({ code: 'field-big', line: c.line }); else throw e; }
  }
  if (st.field) endField();
  if (skipped) note({ code: 'fields-total', line: skippedLine, n: skipped });
  Object.assign(carry, { home: [...st.home], fw: st.fw, by: [...st.by], lr: st.lr, po: st.po, pm: st.pm });
  // the whole label turned (^PO I) or mirrored (^PM Y)
  if (st.po === 'I') bits.reverse();
  if (st.pm) for (let y = 0; y < H; y++) bits.subarray(y * W, (y + 1) * W).reverse();
  return { width: W, height: H, bits, size: { from, pw, ll }, notes, fields: drawnFields, dpmm };
}

// the label turned for viewing (0, 90, 180, 270 degrees clockwise)
export function turn(label, deg) {
  const { width: W, height: H, bits } = label;
  if (!deg) return label;
  const nw = deg === 180 ? W : H, nh = deg === 180 ? H : W, out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!bits[y * W + x]) continue;
    const [X, Y] = deg === 90 ? [H - 1 - y, x] : deg === 180 ? [W - 1 - x, H - 1 - y] : [y, W - 1 - x];
    out[Y * nw + X] = 1;
  }
  return { ...label, width: nw, height: nh, bits: out };
}

// ---------- PNG (1-bit grey, 0 = black) ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (bytes) => { let c = 0xffffffff; for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
// comment: a short ASCII text kept in the file (tEXt "Comment"): what the picture is
export function pngBytes(label, zlibSync, dpmm = 8, comment = '') {
  const { width: W, height: H, bits } = label, rowBytes = (W + 7) >> 3;
  const raw = new Uint8Array((rowBytes + 1) * H);
  for (let y = 0; y < H; y++) {
    const o = y * (rowBytes + 1) + 1;
    raw.fill(255, o, o + rowBytes);
    for (let x = 0; x < W; x++) if (bits[y * W + x]) raw[o + (x >> 3)] &= ~(0x80 >> (x & 7));
  }
  const z = zlibSync(raw, { level: 6 });
  const chunk = (type, data) => {
    const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let k = 0; k < 4; k++) out[4 + k] = type.charCodeAt(k);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, W); dv.setUint32(4, H); ihdr[8] = 1; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  // the label's dots per metre, so an image program shows it at its printed size
  const phys = new Uint8Array(9), pv = new DataView(phys.buffer); pv.setUint32(0, dpmm * 1000); pv.setUint32(4, dpmm * 1000); phys[8] = 1;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('pHYs', phys), ...(comment ? [chunk('tEXt', Uint8Array.from('Comment\0' + comment.replace(/[^\x20-\x7e]/g, '?').slice(0, 1000), (c) => c.charCodeAt(0)))] : []), chunk('IDAT', z), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0; for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

// ---------- PDF (one page per label, the size of the label) ----------
// pngs: the PNGs made by pngBytes (1-bit grey, rows with filter byte 0): each one's compressed rows go into the PDF as
// they are (FlateDecode with the PNG predictor), so nothing is drawn or compressed again. dpi: of each page. subject: an
// ASCII sentence kept in the document's information. onPage(k): after each page is written.
export function pdfFromPngs(pngs, dpis, subject = '', onPage = null) {
  const enc = new TextEncoder(), parts = [], offsets = [];
  let length = 0;
  const put = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); length += b.length; };
  const obj = (n, body, stream) => {
    offsets[n] = length;
    put(`${n} 0 obj\n${body}\n`);
    if (stream) { put('stream\n'); put(stream); put('\nendstream\n'); }
    put('endobj\n');
  };
  const n = pngs.length, pageIds = [];
  put(Uint8Array.from([...'%PDF-1.4\n%'].map((c) => c.charCodeAt(0)).concat([0xe2, 0xe3, 0xcf, 0xd3, 10]))); // (the second line: the file holds binary data)
  for (let k = 0; k < n; k++) pageIds.push(3 + k * 3);
  const info = 3 + n * 3;
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(' ')}] /Count ${n} >>`);
  const num = (v) => (Math.round(v * 1000) / 1000).toString();
  for (let k = 0; k < n; k++) {
    const png = pngs[k] instanceof Uint8Array ? pngs[k] : new Uint8Array(pngs[k]);
    const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
    const W = dv.getUint32(16), H = dv.getUint32(20);
    if (png[24] !== 1 || png[25] !== 0) throw new Error('not a 1-bit grey PNG');
    const idat = [];
    for (let at = 8; at + 8 <= png.length;) {
      const len = dv.getUint32(at), type = String.fromCharCode(png[at + 4], png[at + 5], png[at + 6], png[at + 7]);
      if (type === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len));
      at += 12 + len;
    }
    const data = new Uint8Array(idat.reduce((a, b) => a + b.length, 0));
    let o = 0; for (const b of idat) { data.set(b, o); o += b.length; }
    const pw = (W * 72) / dpis[k], ph = (H * 72) / dpis[k], id = pageIds[k];
    const content = enc.encode(`q ${num(pw)} 0 0 ${num(ph)} 0 0 cm /Im0 Do Q`);
    obj(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(pw)} ${num(ph)}] /Resources << /XObject << /Im0 ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R >>`);
    obj(id + 1, `<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 1 /BitsPerComponent 1 /Columns ${W} >> /Length ${data.length} >>`, data);
    obj(id + 2, `<< /Length ${content.length} >>`, content);
    if (onPage) onPage(k + 1);
  }
  const pdfText = (t) => '(' + String(t).replace(/[^\x20-\x7e]/g, '?').replace(/[\\()]/g, (c) => '\\' + c) + ')';
  obj(info, `<< /Producer ${pdfText('ZPL Viewer')} /Creator ${pdfText('ZPL Viewer')}${subject ? ` /Subject ${pdfText(subject.slice(0, 1000))}` : ''} >>`);
  const xref = length, count = info + 1;
  let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let i = 1; i < count; i++) table += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  put(table + `trailer\n<< /Size ${count} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let at = 0; for (const b of parts) { out.set(b, at); at += b.length; }
  return out;
}

// ---------- a font made of boxes (Node tests; the page uses src/zpl-worker.js) ----------
// each character but a space a filled cell: the positions of text fields can be counted without a font
export function boxFonts() {
  const widthOf = (text, s) => (s.mono ? s.advance * text.length : Math.round(s.cellW * 0.6) * text.length);
  return {
    covers: (cp) => cp >= 32 && cp < 0x250,
    measure: (text, s) => widthOf(text, s),
    draw(text, s) {
      const adv = s.mono ? s.advance : Math.round(s.cellW * 0.6), cw = s.mono ? s.cellW : adv - 1;
      const m = mask(Math.max(1, adv * text.length), s.cellH);
      [...text].forEach((ch, k) => { if (ch !== ' ') fillRect(m, k * adv, 0, cw, s.cellH); });
      m.ax = 0; m.ay = s.cellH;
      return m;
    },
  };
}

// The shared hostile-input test's reader (tests/hostile.mjs): parse, then draw every label at most 100 x 100 dots with
// the box font; returns the notes' codes counted (and, with deps.keep: [codes], the notes of those codes, as the page
// says them)
export function readZpl(text, deps = {}) {
  const parsed = parseZpl(text);
  const s = session(parsed, deps);
  const codes = {}, notes = [];
  for (let i = 0; i < s.count; i++) for (const nt of s.render(i, { small: true }).notes) { codes[nt.code] = (codes[nt.code] || 0) + 1; if (deps.keep && deps.keep.includes(nt.code)) notes.push(nt); }
  return { labels: s.count, codes, ...(deps.keep ? { notes } : {}) };
}
