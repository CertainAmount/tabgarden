// Hostile seed of whatsapp-chat-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a small made-up chat with the
// hostile body inside a message (its bytes read as Latin-1, so every byte is one character of the message), and the
// reader the page's worker runs (src/wa-chat-sheet.js readFile, given the ZIP unpacker the worker gives it).
import { te } from './common.mjs';
import { pageCode, bigFile } from './limits.mjs';
import * as fflate from 'fflate';
import { LIMITS } from '../../src/wa-chat-read.js';
import { readFile, fileNotes } from '../../src/wa-chat-sheet.js';

const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };
export function chat(body) {
  return te.encode(`[03/01/2024, 09:00:00] Ann: hello\n[13/01/2024, 09:00:05] Bo: ${latin1(body)}\n[14/01/2024, 10:00:00] Ann: bye\n`);
}
// the reader as the worker calls it (a Blob, no progress, the ZIP unpacker)
export const read = (blob) => readFile(blob, null, fflate);

// ---------- over each limit of src/wa-chat-read.js (tests/hostile.mjs over), sizes from LIMITS ----------
const L = (d, t) => `[${d}/01/2024, 09:00:00] ${t}\n`;
const lines = (k, f) => { const a = []; for (let i = 0; i < k; i++) a.push(f(i)); return a.join(''); };
// a ZIP of the chat and k other files (stored, no data), written here
function zipOf(k) {
  const files = [['_chat.txt', te.encode(L(13, 'Ann: hi'))]];
  for (let i = 0; i < k; i++) files.push([`f${i}.jpg`, new Uint8Array(0)]);
  const parts = [], cd = []; let off = 0;
  for (const [name, data] of files) {
    const n = te.encode(name), h = new Uint8Array(30 + n.length), dv = new DataView(h.buffer);
    dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(26, n.length, true); dv.setUint32(18, data.length, true); dv.setUint32(22, data.length, true);
    if (data.length) { let c = -1; for (const x of data) { c ^= x; for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } dv.setUint32(14, (c ^ -1) >>> 0, true); }
    h.set(n, 30); parts.push(h, data);
    const c = new Uint8Array(46 + n.length), cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint32(16, dv.getUint32(14, true), true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true); cv.setUint16(28, n.length, true); cv.setUint32(42, off, true);
    c.set(n, 46); cd.push(c); off += h.length + data.length;
  }
  const cdLen = cd.reduce((a, x) => a + x.length, 0), end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true); ev.setUint32(12, cdLen, true); ev.setUint32(16, off, true);
  const all = [...parts, ...cd, end], out = new Uint8Array(all.reduce((a, x) => a + x.length, 0));
  let at = 0; for (const x of all) { out.set(x, at); at += x.length; }
  return out;
}
// the page's sentences (src/tools/whatsapp-chat-to-excel.js, run as the page has them): a refusal (why()), the notes
// about the file (notesFor(), with src/wa-chat-sheet.js fileNotes), the line above the lines before the first message
// (looseHead()) and the line about an export .zip (zipLine())
const page = () => pageCode('whatsapp-chat-to-excel', ['QUIET', 'WHY', 'why', 'zipLine', 'notesFor', 'looseHead'], { fileNotes });
const refused = async (o) => (o.refused && o.error ? (await page()).why('a.txt', o.error) : null);
const noted = (words) => async (o) => { if (o.refused || !o.value || o.value.error) return null; const n = (await page()).notesFor(o.value, 'dmy', { invalid: 0 }); return [...n.first, ...n.rest].find((t) => t.includes(words)) || null; };
const loose = async (o) => (o.refused || !o.value || o.value.error ? null : (await page()).looseHead(o.value));
export const over = {
  limits: ['src/wa-chat-read.js#LIMITS'],
  cases: {
    // a stand-in of a text file over the bytes read (refused by its size before it is read)
    'LIMITS.fileBytes': { what: 'bytes) of text', code: 'too-big', make: () => bigFile(LIMITS.fileBytes + 1, te.encode(L(13, 'Ann: hi')), 'a.txt'), says: refused },
    'LIMITS.line': { cut: true, what: 'of which the rest was not read', count: 2, make: () => te.encode(lines(2, (i) => L(13 + i, 'Ann: ' + 'a'.repeat(LIMITS.line)))), under: () => te.encode(L(13, 'Ann: hi') + 'a'.repeat(LIMITS.line) + '\n'), says: noted('of which the rest was not read') },
    'LIMITS.cell': { cut: true, what: 'characters of an Excel cell', count: 2, make: () => te.encode(lines(2, (i) => L(13 + i, 'Ann: ' + 'a'.repeat(LIMITS.cell + 1)))), under: () => te.encode(L(13, 'Ann: ' + 'a'.repeat(LIMITS.cell))), says: noted('Excel cell') },
    'LIMITS.name': { cut: true, what: 'before “: ” is longer than', count: 2, make: () => te.encode(lines(2, (i) => L(13 + i, 'n'.repeat(LIMITS.name + 1) + ': hi'))), under: () => te.encode(L(13, 'n'.repeat(LIMITS.name) + ': hi')), says: noted('read as lines without a sender') },
    'LIMITS.senders': { what: 'different senders', code: 'too-many-senders', make: () => te.encode(lines(LIMITS.senders + 1, (i) => L(13, `P${i}: hi`))), says: refused },
    'LIMITS.messages': { what: 'messages, more than', code: 'too-many-messages', make: () => te.encode(lines(LIMITS.messages + 1, () => '[13/1/24, 1:00] a\n')), says: refused },
    'LIMITS.loose': { cut: true, what: 'the first 20 below', count: LIMITS.loose + 2, make: () => te.encode(lines(LIMITS.loose + 2, (i) => `note ${i}\n`) + L(13, 'Ann: hi')), under: () => te.encode(lines(LIMITS.loose, (i) => `note ${i}\n`) + L(13, 'Ann: hi')), says: loose,
      shows: 'the first 20 below', why: 'the page lists the first 20 lines before the first message and counts all of them in the same line; under the limit it lists every one' },
    'LIMITS.zipNames': { cut: true, what: 'names the first', count: LIMITS.zipNames + 2, make: () => zipOf(LIMITS.zipNames + 2), under: () => zipOf(LIMITS.zipNames), says: async (o) => (o.refused || !o.value || o.value.error ? null : (await page()).zipLine(o.value)) },
  },
};

