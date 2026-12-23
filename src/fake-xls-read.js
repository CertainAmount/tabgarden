// XLS to XLSX: files with an .xls name that are not Excel workbooks, told by their first bytes, and the two kinds read
// into a workbook the page's .xlsx writer (src/xls-xlsx-write.js) writes:
//   - a web page whose tables are the data (an HTML table): one sheet per table, the text of its <td> and <th> cells,
//     colspan and rowspan as merged ranges, <br> as a line break in the cell;
//   - an Excel 2003 XML spreadsheet (Microsoft's "XML Spreadsheet Reference", Office XP, 2001): a sheet per Worksheet,
//     Row, Cell (ss:Index, ss:MergeAcross, ss:MergeDown) and Data (ss:Type).
// Only the values come across, and the document's title and other properties: no formatting, no formula (a cell with
// ss:Formula keeps the value the file saved), no hyperlink, picture or comment, and no text that stands outside the cells
// (a caption, a heading over a table); each of those is counted and said. Nothing in a file is run or fetched: the text is
// read here token by token (no DOM, no HTML parser), so a <script>, <img>, <iframe>, <link>, <base> or <meta refresh>
// is only counted. No DOM here: the worker (src/xls-xlsx-worker.js) and the site's Node tests use it.
//
//   sniff(head) -> { kind, bom, wide, root }   kind: 'cfb' | 'zip' | 'xml2003' | 'xml' | 'html' | 'mhtml' | 'tabs' | 'text' | 'binary'
//     (root: the name of the first element of another kind of XML)
//   readFake(src, kind, { piece, onProgress, decoder, guess, limits }) -> book | { error, detail }
//     src: a Blob or a Uint8Array; piece: bytes read at a time (the result is the same for any piece size);
//     onProgress({ phase: 'read', done, total, cells }) after each piece.
//   cellOf(text) -> { t: 'n', v } | { t: 's', v, why }   (the rule for an HTML cell, also used for XML Number)
//
// Text is decoded in pieces (TextDecoder stream), and the markup is read from those pieces as they come: a tag is
// kept until its '>' (at most LIMITS.tag characters), comments, scripts and styles are skipped where they stand with
// only their last characters kept, and text is kept only inside a cell (at most LIMITS.raw characters a cell).
import { unescapeHtml } from './bookmarks/index.js';
import { CANDIDATES, decode1252, decodeAs, rank } from './bookmarks/guess.js';
import { detect } from './csv-excel.js';
import { tally, LimitError } from './heavy.js';
import { BOOK_LIMITS, WEIGHTS } from './sheet-read/xls-book.js';

export const LIMITS = {
  rows: 1048576, cols: 16384, cell: 32767,  // Excel specifications and limits (Microsoft): a table past them is refused
  tables: 1000,                              // tables (sheets) of one file
  depth: 64,                                 // tables inside table cells, one in another
  xmlDepth: 256,                             // XML elements inside one another
  tag: 1 << 20,                              // characters of one tag (a start tag with its attributes)
  raw: 1 << 20,                              // characters kept of one cell's text before its references are read
  spans: 50000000,                           // cells of the grid looked at to place merged ranges (rowspan) in all
  colspan: 1000, rowspan: 65534,             // HTML: the values a colspan and a rowspan are taken to (WHATWG HTML, tables)
};
export const SS = 'urn:schemas-microsoft-com:office:spreadsheet';
const XL = 'urn:schemas-microsoft-com:office:excel', OFFICE = 'urn:schemas-microsoft-com:office:office';

export class FakeError extends Error { constructor(code, detail = '') { super(code); this.code = code; this.detail = detail; } }

const isWs = (c) => c === 32 || c === 9 || c === 10 || c === 12 || c === 13 || c === 0xa0;

// ---------- what the file is ----------
const startsWith = (b, sig) => sig.every((v, i) => b[i] === v);
export function bomOf(b) {
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return 'utf-8';
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return 'utf-16le';
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return 'utf-16be';
  return null;
}
// mostly-ASCII UTF-16 without a byte order mark: a zero in every other byte
function zeros(b) {
  const n = Math.min(b.length & ~1, 4096);
  let even = 0, odd = 0;
  for (let i = 0; i < n; i += 2) { if (b[i] === 0) even++; if (b[i + 1] === 0) odd++; }
  const pairs = n / 2;
  if (pairs >= 8 && odd >= pairs * 0.3 && even <= pairs * 0.05) return 'utf-16le';
  if (pairs >= 8 && even >= pairs * 0.3 && odd <= pairs * 0.05) return 'utf-16be';
  return null;
}
// The name of a text's first element, past comments, <?…?> and a <!DOCTYPE …>, or null (each look goes on from the last)
function firstElement(t) {
  for (let i = 0; i < t.length;) {
    if (isWs(t.charCodeAt(i))) { i++; continue; }
    if (t.startsWith(']>', i)) { i += 2; continue; } // the end of a DOCTYPE with declarations, read one by one here
    const end = t.startsWith('<!--', i) ? '-->' : t.startsWith('<?', i) ? '?>' : t.startsWith('<!', i) ? '>' : null;
    if (!end) { const m = /^<([A-Za-z_][^\s/>]{0,60})/.exec(t.slice(i, i + 64)); return m ? m[1] : null; }
    const at = t.indexOf(end, i + 2);
    if (at < 0) return null;
    i = at + end.length;
  }
  return null;
}
// elements a piece of a web page may start with (another name first, and no table: XML of another kind)
const HTML_FIRST = new Set('html head body title meta base link style script noscript table caption thead tbody tr td th a b i u s p br hr div span font center big small strong em tt code pre h1 h2 h3 h4 h5 h6 ul ol li dl form input button select label img iframe object embed map section main article header footer nav aside blockquote address marquee'.split(' '));
// head: the first bytes of the file (4 KiB is enough)
export function sniff(head) {
  if (startsWith(head, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return { kind: 'cfb' };
  if (head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5 || head[2] === 7)) return { kind: 'zip' };
  const bom = bomOf(head), wide = bom && bom !== 'utf-8' ? bom : zeros(head);
  let text;
  if (wide) text = new TextDecoder(wide).decode(head.subarray(bom ? 2 : 0));
  else { text = ''; for (let i = bom ? 3 : 0; i < head.length; i++) text += String.fromCharCode(head[i]); } // ASCII markers only
  const t = text.replace(/^\ufeff/, '').trimStart(), low = t.slice(0, 4096).toLowerCase();
  const root = t[0] === '<' ? firstElement(t.slice(0, 4096)) : null, local = root && root.replace(/^[^:]*:/, '');
  if (/^<\?xml/.test(low) && !(root && /^html$/i.test(root))) {
    if (/urn:schemas-microsoft-com:office:spreadsheet|<\?mso-application\s+progid\s*=\s*["']excel\.sheet["']/.test(low)) return { kind: 'xml2003', bom, wide };
    if (!/<html/.test(low)) return { kind: 'xml', bom, wide, root };
  }
  if (local === 'Workbook' && low.includes(SS)) return { kind: 'xml2003', bom, wide }; // (XML may leave its first line out)
  if (/^mime-version\s*:/m.test(low.slice(0, 2048)) || /content-type\s*:\s*multipart\/related/.test(low.slice(0, 2048))) return { kind: 'mhtml', bom, wide };
  if (root && !HTML_FIRST.has(root.toLowerCase()) && !/<html[\s>]|<table[\s>]/.test(low)) return { kind: 'xml', bom, wide, root };
  if (/^<(!doctype\s+html|html|head|body|table|meta|style|title|!--)/.test(low) || /<html[\s>]|<table[\s>]/.test(low)) return { kind: 'html', bom, wide };
  if (!wide) { for (let i = 0; i < Math.min(head.length, 4096); i++) if (head[i] === 0) return { kind: 'binary' }; }
  const printable = ![...t.slice(0, 4096)].some((c) => { const u = c.charCodeAt(0); return u < 9 || u === 11 || u === 12 || (u > 13 && u < 32); });
  if (printable && t.includes('\t')) return { kind: 'tabs', bom, wide };
  if (printable) return { kind: 'text', bom, wide };
  return { kind: 'binary' };
}

// ---------- the encoding ----------
// HTML: a byte order mark, else a <meta charset> or <meta http-equiv content="…charset=…"> in the first 4 KiB (a meta
// that says UTF-16 is read as UTF-8, as the HTML standard does), else a guess over the first MiB (src/csv-excel.js
// detect: UTF-8 when the bytes are valid UTF-8, else CP949 or Shift_JIS; and when it is not UTF-8, guessPage below, which
// also knows Windows-1252, 1250 and 1251, GBK and Big5). XML: a byte order mark, else the encoding of the XML
// declaration, else UTF-8 (XML 1.0, 4.3.3).
const labelOf = (label, decoder) => { try { return decoder(label).encoding; } catch { return null; } };
async function encodingOf(src, kind, sniffed, decoder, guess) {
  if (sniffed.bom) return { enc: sniffed.bom, how: 'bom' };
  const head = await src.read(0, Math.min(src.size, 4096));
  const ascii = (() => { let s = ''; for (let i = 0; i < head.length; i++) s += String.fromCharCode(head[i]); return s; })();
  if (kind === 'xml2003') {
    if (sniffed.wide) return { enc: sniffed.wide, how: 'zeros' };
    const m = /^\s*<\?xml\s[^>]*?encoding\s*=\s*["']([^"']{1,40})["']/.exec(ascii);
    if (!m) return { enc: 'utf-8', how: 'default' };
    const enc = labelOf(m[1].trim(), decoder);
    if (!enc) throw new FakeError('encoding', m[1].trim().slice(0, 40));
    return { enc, how: 'declared', label: m[1].trim() };
  }
  if (sniffed.wide) return { enc: sniffed.wide, how: 'zeros' };
  const m = /<meta\b[^>]*?charset\s*=\s*["']?\s*([A-Za-z0-9_.:-]{1,40})/i.exec(ascii);
  if (m) {
    let enc = labelOf(m[1], decoder);
    if (enc === 'utf-16le' || enc === 'utf-16be') enc = 'utf-8';
    if (enc) return { enc, how: 'declared', label: m[1] };
  }
  const g = await guess(src);
  return { enc: g.encoding, how: g.how === 'ascii' ? 'ascii' : 'guessed', label: m ? m[1] : null, ...(g.other ? { other: g.other } : {}) };
}
// A page that names no encoding. csv-excel.js detect answers for UTF-8, Korean (CP949) and Japanese (Shift_JIS); its answer
// stays unless the bytes have the shape of another writing, looked for run by run (a run: bytes past ASCII side by side):
//   Latin     letters stand alone among ASCII letters (M\xFCller), signs alone by a digit or a space (\xA3 5, 20 \xB0C)
//   Cyrillic  runs of Russian letters, small ones or a capital first, hardly any other byte
//   Chinese   pairs in the rows of the common characters, not in those of Hangul alone (GB 2312), or many second bytes
//             in ASCII (Big5)
// A few characters can have more than one of these shapes: Korean signs (circled digits, the won sign, square metres) are
// Cyrillic letters or Big5 characters by their bytes, half-width katakana Cyrillic capitals or GBK. So the last three need
// several characters, and a byte from 0xE0 up, which half-width katakana has not; and the page says so when it was close.
const HIGH_LETTER = (c) => c >= 0xc0 && c !== 0xd7 && c !== 0xf7;
const EAST = new Set([0x8a, 0x8c, 0x8d, 0x8e, 0x8f, 0x9a, 0x9c, 0x9d, 0x9e, 0x9f, 0xa3, 0xa5, 0xaa, 0xaf, 0xb3, 0xb9, 0xba, 0xbc, 0xbe, 0xbf]); // letters of 1250 (some of 1252) below 0xC0
const letterByte = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const digitByte = (c) => c >= 48 && c <= 57;
// one byte past ASCII with ASCII on both sides, as a sign of Windows-1252 where such a sign stands: 1 yes, 0 it may be
function signAt(c, p, i) {
  const at = (k) => (k >= 0 && k < p.length ? p[k] : 32), prev = at(i - 1), next = at(i + 1);
  const before = digitByte(prev) || (prev === 32 && digitByte(at(i - 2))), after = digitByte(next) || (next === 32 && digitByte(at(i + 2)));
  const m = prev === 109 && (!letterByte(at(i - 2)) || ([99, 100, 107, 109].includes(at(i - 2)) && !letterByte(at(i - 3)))); // m, cm, dm, km, mm
  if (c === 0x80 || c === 0xa3 || c === 0xa5) return (before || after) && !letterByte(prev) && !letterByte(next) ? 1 : 0; // euro, pound, yen
  if (c === 0xb0) return before && (next < 0x40 || next === 0x43 || next === 0x46) ? 1 : 0;                       // degree
  if (c >= 0xbc && c <= 0xbe) return before || after || (prev < 0x40 && next === 32 && letterByte(at(i + 2))) ? 1 : 0; // a fraction
  if (c === 0xb1 || c === 0xd7 || c === 0xf7) return before || after ? 1 : 0;                                       // plus-minus, times, divided by
  if (c === 0xb2 || c === 0xb3) return m && next < 0x40 ? 1 : 0;                                                   // square and cubic metres
  if (c === 0xaa || c === 0xba) return (digitByte(prev) || prev === 46 || prev === 78 || prev === 110) && next < 0x40 ? 1 : 0; // 1.a, N.o
  if (c === 0xa7) return after ? 1 : 0;                                                                            // section
  if (c === 0xb5) return before && letterByte(next) ? 1 : 0;                                                       // micro
  if (c === 0xa1 || c === 0xbf) return prev < 0x40 && letterByte(next) && p.subarray(i, i + 300).includes(c === 0xa1 ? 33 : 63) ? 1 : 0; // Spanish marks, with ! or ? after
  if (c === 0x92) return letterByte(prev) && (letterByte(next) || next < 0x40) ? 1 : 0;                            // apostrophe
  if (c === 0x91 || c === 0x93) return prev < 0x40 && letterByte(next) ? 1 : 0;                                    // opening quotes
  if (c === 0x85 || (c >= 0x94 && c <= 0x97) || c === 0x99 || c === 0xa9 || c === 0xae) return next < 0x40 ? 1 : 0; // dots, quotes, dashes, marks
  return 0;
}
// the bytes past ASCII of the text between the tags: at most 64 KiB of text from the first MiB
async function shapeOf(src) {
  const b = await src.read(0, Math.min(src.size, 1 << 20)), samples = [];
  const h = { letters: 0, lone: 0, twos: 0, signs: 0, east: 0, other: 0, beside: 0, runs: 0, bytes: 0, top: 0, seen: new Set(), russian: 0, slavic: 0, small: 0, turned: 0, half: 0, pairs: [] };
  let total = 0;
  for (let i = 0; i < b.length && total < 65536;) {
    let j = b.indexOf(0x3c, i);
    if (j < 0) { if (src.size > b.length) break; j = b.length; } // (cut by the MiB: a character may be cut too)
    // (one long text is cut after a byte of ASCII, so that no character is cut in two)
    let q = j;
    if (j - i > 65536 - total) { q = i + 65536 - total; while (q > i && b[q - 1] > 0x7f) q--; if (q === i) q = i + ((65536 - total) & ~1); }
    const p = b.subarray(i, q);
    let high = false;
    for (let k = 0; k < p.length;) {
      if (p[k] < 0x80) { k++; continue; }
      let e = k;
      while (e < p.length && p[e] > 0x7f) e++;
      high = true; h.runs++; h.bytes += e - k;
      const prev = k ? p[k - 1] : 32, next = e < p.length ? p[e] : 32, beside = letterByte(prev) || letterByte(next), c = p[k], d = p[k + 1];
      if (e - k > 1 && beside) h.beside++;
      if (e - k === 1) {
        if (HIGH_LETTER(c)) { if (beside) h.letters++; else h.lone++; }
        else if (signAt(c, p, k)) h.signs++;
        else if (EAST.has(c) && beside) { if ((c !== 0x9c && c !== 0x8c) || (next | 32) !== 117) h.east++; } // (oeuvre, soeur in 1252)
        else h.other++;
      } else if (e - k === 2 && ((c === 0x92 && letterByte(prev)) || ((c === 0x91 || c === 0x93) && !letterByte(prev))) && HIGH_LETTER(d) && letterByte(next)) h.letters++; // an apostrophe or a quote, then a letter
      else if (e - k <= 4 && (beside || e - k > 2) && p.subarray(k, e).every((x) => HIGH_LETTER(x) || EAST.has(x))) h.twos++;
      else h.other++;
      for (let q = k; q < e; q++) {
        const x = p[q];
        h.seen.add(x);
        if (x >= 0xe0) h.top++;
        if (x >= 0xa1 && x <= 0xdf) h.half++;
        if (x >= 0xc0 || x === 0xa8 || x === 0xb8) h.russian++; else if (x === 0xaa || x === 0xaf || x === 0xb2 || x === 0xb3 || x === 0xba || x === 0xbf) h.slavic++;
        if (x >= 0xe0) h.small++;
        if (q > k && p[q - 1] >= 0xe0 && x >= 0xc0 && x < 0xe0) h.turned++;
      }
      k = e;
    }
    // the same bytes as pairs (a second byte may be in ASCII)
    if (high) {
      for (let k = 0; k < p.length; k++) if (p[k] > 0x7f) { h.pairs.push([p[k], k + 1 < p.length ? p[k + 1] : 0]); k++; }
      samples.push(p); total += p.length;
    }
    const end = b.indexOf(0x3e, j);
    if (end < 0) break;
    i = end + 1;
  }
  return { h, samples };
}
const share = (l, f) => (l.length ? l.filter(f).length / l.length : 0);
// { encoding, how, other: another encoding the same bytes fit, when it was close }
async function guessPage(src, first) {
  const { h, samples } = await shapeOf(src);
  if (!samples.length) return first;
  const legacy = CANDIDATES.filter((e) => e !== 'utf-8'), all = rank(samples, legacy), valid = (e) => all.some((x) => x.encoding === e && x.valid), broken = first.how === 'unreadable';
  const text = (e) => samples.map((b) => decodeAs(b, e)).join('\n');
  // the best other encoding that reads the bytes as other text
  const rival = (enc, among = legacy) => { const own = text(enc), x = all.find((r) => r.valid && r.encoding !== enc && among.includes(r.encoding) && text(r.encoding) !== own); return x ? x.encoding : null; };
  const as = (encoding, sure, among) => { const other = sure ? null : rival(encoding, among); return { encoding, how: 'guess', ...(other ? { other } : {}) }; };
  const good = h.letters + h.signs + (h.letters || broken ? h.east : 0) + (broken ? h.lone : 0), seen = (...l) => l.filter((c) => h.seen.has(c)).length;
  if (good && h.other <= 0.1 * h.runs && h.twos <= good) {
    // Windows-1250 or 1252: bytes that are letters only in 1250, else letters that go together in one language
    const czech = (seen(0xf8) && seen(0xec, 0xe1, 0xed, 0xe8, 0xfd, 0xf9, 0x9a, 0x9e) && !seen(0xe5, 0xe6)) || (seen(0x8a, 0x8e, 0x9a, 0x9e) && seen(0xe8, 0xf8, 0xec, 0xf2, 0xc8, 0xe1, 0xed));
    const magyar = seen(0xf5, 0xfb) && seen(0xe1, 0xe9, 0xed, 0xf3, 0xfa) > 1 && !seen(0xe0, 0xe3, 0xe4, 0xe7, 0xe8, 0xea);
    const enc = valid('windows-1250') && (h.east || czech || magyar) ? 'windows-1250' : 'windows-1252';
    return as(enc, good >= 12, broken || good > 2 ? ['windows-1250', 'windows-1252'] : legacy);
  }
  const n = h.pairs.length, cyr = h.russian + h.slavic;
  if (valid('windows-1251') && h.bytes >= (broken ? 3 : 8) && h.bytes >= (broken ? 2 : 3) * h.runs && h.beside <= 0.2 * h.runs && cyr >= 0.95 * h.bytes && h.russian >= 0.7 * h.bytes && h.small >= 0.3 * h.bytes && h.turned <= 0.03 * h.bytes) return as('windows-1251', broken || h.bytes > 20);
  const row = (lo, hi) => share(h.pairs, ([c]) => c >= lo && c <= hi), twoHigh = share(h.pairs, ([, d]) => d >= 0xa1), korean = first.encoding === 'euc-kr' && !broken;
  if (h.top && valid('gbk') && n >= (broken ? 3 : 6) && twoHigh >= 0.95 && row(0xb0, 0xd7) >= 0.75 && row(0x81, 0xa0) < 0.05 && (!korean || (row(0xc9, 0xd7) >= 0.25 && row(0xd8, 0xfe) <= 0.15))) return as('gbk', n > 12);
  if (h.top && valid('big5') && n >= (broken ? 3 : 6) && row(0xa4, 0xc6) >= 0.8 && twoHigh <= 0.85 && !korean) return as('big5', n > 12); // (CP949 has no such second bytes but for rare syllables)
  // the first guess: close when few characters speak for it (Hangul or the rows of signs; kana, kanji or katakana in half width)
  const own = first.encoding === 'euc-kr' ? share(h.pairs, ([c, d]) => ((c >= 0xb0 && c <= 0xc8) || (c >= 0xa1 && c <= 0xac)) && d >= 0xa1) : Math.max(h.half >= 0.95 * h.bytes ? 1 : 0, share(h.pairs, ([c]) => (c >= 0x81 && c <= 0x9f) || (c >= 0xe0 && c <= 0xea)));
  const other = n >= 6 && own >= (n > 30 ? 0.5 : 0.9) ? null : rival(first.encoding);
  return other ? { ...first, other } : first;
}
const defaultGuess = async (src) => {
  let g;
  try { g = await detect(src.blob()); } catch { return { encoding: 'utf-8', how: 'unreadable' }; }
  return ['bom', 'zeros', 'ascii', 'utf-8'].includes(g.how) ? g : guessPage(src, g);
};

// ---------- a cell's text as a value ----------
// The rule for an HTML cell (the rule of this page, not Excel's; the page's text says it): a number
// only when it can mean one thing — a whole number without a leading zero, or a decimal with one point, at most 15
// digits, with a minus sign or none; everything else stays text, and what it looked like is counted.
// spaces and U+00A0 at both ends taken off by two indexes, not by a regular expression: /^\s+|\s+$/g looks at every
// run of spaces to the end of the text, which is the square of its length for a long run that does not end the text
export function trimWs(s) {
  let a = 0, b = s.length;
  while (a < b && isWs(s.charCodeAt(a))) a++;
  while (b > a && isWs(s.charCodeAt(b - 1))) b--;
  return a === 0 && b === s.length ? s : s.slice(a, b);
}
// a number written with commas: -? then a digit, then digits and commas with at least one comma, then .digits or
// nothing; read in one pass (the regular expression of the same shape, [0-9,]*,[0-9,]*, tries every comma as the one)
function commaNumber(s) {
  const n = s.length, digit = (k) => { const c = s.charCodeAt(k); return c >= 48 && c <= 57; };
  let i = s.charCodeAt(0) === 45 ? 1 : 0;
  if (i >= n || !digit(i)) return false;
  let comma = false, j = i;
  for (; j < n; j++) { if (s.charCodeAt(j) === 44) comma = true; else if (!digit(j)) break; }
  if (!comma) return false;
  if (j === n) return true;
  if (s.charCodeAt(j) !== 46 || j + 1 === n) return false;
  for (let k = j + 1; k < n; k++) if (!digit(k)) return false;
  return true;
}
const INT = /^-?(?:0|[1-9][0-9]*)$/, DEC = /^-?(?:0|[1-9][0-9]*)\.[0-9]+$/;
const digits = (s) => s.replace(/[^0-9]/g, '').length;
const DATE = /^(?:\d{1,4}[-/.]\d{1,2}(?:[-/.]\d{1,4})?(?:[ T]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?|\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s?[AaPp][Mm])?)$/;
const OTHER_NUM = /^[(]?[-+]?[$€£¥₩]?\s?(?:[0-9][0-9 ,.]*|\.[0-9][0-9 ,.]*)\s?[%$€£¥₩]?[)]?$|^[$€£¥₩]/;
export function cellOf(text) {
  const s = trimWs(text);
  if (s === '') return { t: 's', v: text, why: null };
  if ((INT.test(s) && s !== '-0') || DEC.test(s)) {
    if (digits(s) <= 15) return { t: 'n', v: Number(s) };
    return { t: 's', v: text, why: 'digits' };
  }
  if (/^-?0[0-9]+(?:\.[0-9]+)?$/.test(s)) return { t: 's', v: text, why: 'zero' };
  if ((/^-?[0-9]+$/.test(s) || /^-?[0-9]+\.[0-9]+$/.test(s)) && digits(s) > 15) return { t: 's', v: text, why: 'digits' };
  if (commaNumber(s)) return { t: 's', v: text, why: 'comma' };
  if (/^-?[0-9]+(?:\.[0-9]+)?[eE][-+]?[0-9]+$/.test(s)) return { t: 's', v: text, why: 'exponent' };
  if (/^[=+@-]/.test(s)) return { t: 's', v: text, why: 'formula' };
  if (DATE.test(s)) return { t: 's', v: text, why: 'date' };
  if (OTHER_NUM.test(s) && /[0-9]/.test(s)) return { t: 's', v: text, why: 'number' };
  return { t: 's', v: text, why: null };
}
// XML 2003 ss:Type="Number": the same two forms as an HTML cell, or an exponent form with at most 15 significant
// digits; else text, counted: more than 15 digits, a leading zero (01, as in an HTML cell), or a value that does not
// fit its type (abc, -0)
export function numberOf(text) {
  const s = trimWs(text);
  if ((INT.test(s) && s !== '-0') || DEC.test(s)) return digits(s) <= 15 ? { t: 'n', v: Number(s) } : { t: 's', v: text, why: 'digits' };
  const e = /^-?([0-9]+)(?:\.([0-9]+))?[eE][-+]?[0-9]+$/.exec(s);
  if (e) {
    const sig = (e[1] + (e[2] || '')).replace(/^0+/, '').length;
    const v = Number(s);
    if (sig <= 15 && Number.isFinite(v)) return { t: 'n', v };
  }
  if (/^-?[0-9]+(?:\.[0-9]+)?$/.test(s)) {
    if (digits(s) > 15) return { t: 's', v: text, why: 'digits' };
    if (/^-?0[0-9]/.test(s)) return { t: 's', v: text, why: 'zero' };
  }
  return { t: 's', v: text, why: 'type' };
}
// XML 2003 ss:Type="DateTime": YYYY-MM-DDThh:mm:ss with .fff or not, from 1899-12-31 (Excel's day 0, which Excel
// writes for a time alone) to 9999-12-31 -> the serial number of the 1900 date system, counted from the day number
// itself (no clock and no time zone of the device: the same value in every zone). Else null.
export function serialOf(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(trimWs(text));
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1, 7).map(Number), ms = m[7] ? Number(m[7].padEnd(3, '0')) : 0;
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || se > 59) return null;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  if (d > [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]) return null;
  if (y < 1899 || (y === 1899 && (mo < 12 || d < 31)) || y > 9999) return null;
  const days = Math.round((Date.UTC(y, mo - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
  // before 1 March 1900 Excel's count is one lower (it holds a 29 February 1900 that the calendar does not have)
  const serial = (days < 61 ? days - 1 : days) + (h * 3600000 + mi * 60000 + se * 1000 + ms) / 86400000;
  return { v: serial, form: y === 1899 ? 'time' : h || mi || se || ms ? 'datetime' : 'date' };
}

// a cell's text cut to the characters a cell holds (a pair of halves is not split)
function fit(s, counts) {
  if (s.length <= LIMITS.cell) return s;
  counts.textCut++;
  let n = LIMITS.cell;
  const c = s.charCodeAt(n - 1);
  if (c >= 0xd800 && c <= 0xdbff) n--;
  return s.slice(0, n);
}

// ---------- the counts (every one is said by the page: src/tools/xls-to-xlsx.js fakeSentences) ----------
export const newCounts = () => ({
  asText: { zero: 0, digits: 0, comma: 0, exponent: 0, formula: 0, date: 0, number: 0 }, // HTML cells and XML numbers kept as text, by what they looked like
  tables: 0, nested: 0, emptyTables: 0, hiddenRows: 0, hiddenCells: 0, hiddenTables: 0, hiddenCols: 0,
  spanFixed: 0, overlap: 0, covered: 0, shortened: 0, cellLinks: 0, outside: 0, unclosed: 0, textCut: 0, badChars: 0,
  scripts: 0, pictures: 0, frames: 0, styleSheets: 0,
  around: 0, aroundText: [], captions: [], fields: 0, // a web page: pieces of text outside its tables (the first five of them), [{ sheet, text }], form fields
  hiddenSheets: [], customProps: 0, parts: Object.create(null), // XML: names, the document's custom properties, elements of other kinds by name
  formulas: 0, mismatch: 0, dates: 0, errors: 0, comments: 0, names: 0, rules: { filter: 0, cf: 0, dv: 0, pivot: 0 }, rich: 0, renamed: [], indexBack: 0,
});

// ---------- references ----------
// XML: the five named references and character references only (a file that defines entities of its own is refused
// before); any other named reference is not XML, and the file is refused as not well-formed
function xmlRefs(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9A-Fa-f]{1,8}|#[0-9]{1,10}|[A-Za-z_][A-Za-z0-9._-]{0,31})?(;?)/g, (all, body, semi) => {
    if (!body || !semi) throw new FakeError('xml-broken', 'a & that starts no reference');
    if (body[0] !== '#') { const v = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[body]; if (v === undefined) throw new FakeError('xml-broken', `the reference &${body.slice(0, 20)};`); return v; }
    const n = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    if (!(n === 9 || n === 10 || n === 13 || (n >= 0x20 && n <= 0xd7ff) || (n >= 0xe000 && n <= 0xfffd) || (n >= 0x10000 && n <= 0x10ffff))) throw new FakeError('xml-broken', 'a reference to a character XML does not allow');
    return String.fromCodePoint(n);
  });
}
// attributes of a start tag: [name, value] pairs (value null when the attribute has none; first one of a name wins)
function attrsOf(src) {
  const out = new Map();
  const re = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'=<`]+)))?/g;
  for (let m; (m = re.exec(src));) { const k = m[1]; if (!out.has(k)) out.set(k, m[2] ?? m[3] ?? m[4] ?? null); }
  return out;
}

// ---------- the tokens ----------
// new Tokens(mode, sink): push(text) … end(). sink.start(name, attrText, selfClosing), sink.end(name), sink.text(raw),
// sink.decl(text) (XML: a <!DOCTYPE …>), sink.raw(name, text) (HTML: the text of a raw-text element). The mode decides what is not markup: in HTML a '<' that starts no tag is text,
// and script, style and the other raw-text elements are skipped to their end tag; in XML a '<' that starts nothing is
// an error (FakeError 'xml-broken').
const RAW = new Set(['script', 'style', 'title', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes', 'template']);
const T = { TEXT: 0, TAG: 1, COMMENT: 2, RAW: 3, DECL: 4, PI: 5, CDATA: 6, BOGUS: 7 };
export class Tokens {
  constructor(mode, sink) { this.xml = mode === 'xml'; this.sink = sink; this.buf = ''; this.state = T.TEXT; this.q = 0; this.eq = false; this.scan = 0; this.raw = ''; this.depth = 0; }
  push(s) {
    this.buf = this.buf ? this.buf + s : s;
    let i = 0;
    const b = this.buf, n = b.length;
    for (;;) {
      if (this.state === T.TEXT) {
        const at = b.indexOf('<', i);
        if (at < 0) {
          // a reference may go on in the next piece: the text from an '&' with no ';' after it waits (at most 40 characters)
          let to = n;
          const amp = b.lastIndexOf('&');
          if (amp >= i && n - amp < 40 && b.indexOf(';', amp) < 0) to = amp;
          if (to > i) this.sink.text(b.slice(i, to));
          i = to; break;
        }
        if (at > i) this.sink.text(b.slice(i, at));
        i = at;
        if (n - i < 2) break; // '<' at the end: wait for what follows
        const c = b[i + 1];
        if (c === '!') {
          const rest = b.slice(i, i + 9);
          if (rest.startsWith('<!--')) { this.state = T.COMMENT; i += 4; continue; }
          if (this.xml && rest.startsWith('<![CDATA[')) { this.state = T.CDATA; i += 9; continue; }
          if ('<!--'.startsWith(rest) || (this.xml && '<![CDATA['.startsWith(rest))) break; // not enough yet
          this.state = this.xml ? T.DECL : T.BOGUS; this.scan = i + 2; this.tagAt = i; this.depth = 0; continue;
        }
        if (c === '?') { this.state = this.xml ? T.PI : T.BOGUS; this.scan = i + 2; this.tagAt = i; continue; }
        const tagStart = c === '/' ? b[i + 2] : c;
        if (c === '/' && n - i < 3) break;
        if (tagStart !== undefined && (/[A-Za-z]/.test(tagStart) || (this.xml && (tagStart === '_' || tagStart === ':' || tagStart > '\u007f')))) { this.state = T.TAG; this.tagAt = i; this.scan = i + 1; this.q = 0; this.eq = false; continue; }
        if (this.xml) throw new FakeError('xml-broken', 'a < that starts no tag');
        if (c === '/') { this.state = T.BOGUS; this.scan = i + 2; this.tagAt = i; continue; } // </ and not a letter: a comment to HTML
        this.sink.text('<'); i++; continue;
      }
      if (this.state === T.TAG) {
        let j = this.scan, end = -1;
        for (; j < n; j++) {
          const c = b.charCodeAt(j);
          if (this.q) { if (c === this.q) { this.q = 0; this.eq = false; } continue; }
          if (c === 62) { end = j; break; } // >
          if ((c === 34 || c === 39) && this.eq) { this.q = c; continue; }
          if (c === 61) this.eq = true; else if (c !== 32 && c !== 9 && c !== 10 && c !== 13 && c !== 12) this.eq = false;
        }
        if (end < 0) { if (n - this.tagAt > LIMITS.tag) throw new FakeError('tag', String(LIMITS.tag)); this.scan = n; break; }
        this.tag(b.slice(this.tagAt + 1, end));
        i = end + 1;
        if (this.state === T.TAG) this.state = T.TEXT;
        continue;
      }
      if (this.state === T.COMMENT || this.state === T.CDATA) {
        const mark = this.state === T.COMMENT ? '-->' : ']]>';
        const at = b.indexOf(mark, i);
        if (at < 0) { if (this.state === T.CDATA && n - 2 > i) this.sink.text(xmlEscape(b.slice(i, n - 2))); i = Math.max(i, n - 2); break; }
        if (this.state === T.CDATA && at > i) this.sink.text(xmlEscape(b.slice(i, at)));
        i = at + 3; this.state = T.TEXT; continue;
      }
      if (this.state === T.RAW) {
        const want = '</' + this.raw, low = b.slice(i).toLowerCase();
        let k = -1;
        for (let from = 0; ; ) { const at = low.indexOf(want, from); if (at < 0) break; const after = low[at + want.length]; if (after === undefined) { k = -2 - at; break; } if (/[\s/>]/.test(after)) { k = at; break; } from = at + 1; }
        const to = k === -1 ? Math.max(i, n - want.length) : i + (k < -1 ? -2 - k : k);
        if (to > i) this.sink.raw(this.raw, b.slice(i, to));
        i = to;
        if (k < 0) break; // its end tag is not here yet, or its name ends the piece: wait
        this.state = T.TEXT; continue; // the end tag is read as a tag
      }
      if (this.state === T.DECL || this.state === T.PI || this.state === T.BOGUS) {
        let j = this.scan, end = -1;
        for (; j < n; j++) {
          const c = b.charCodeAt(j);
          if (this.state === T.DECL) { if (c === 91) this.depth++; else if (c === 93 && this.depth) this.depth--; else if (c === 62 && !this.depth) { end = j; break; } }
          else if (this.state === T.PI) { if (c === 62 && b.charCodeAt(j - 1) === 63 && j - 1 > this.tagAt + 1) { end = j; break; } }
          else if (c === 62) { end = j; break; }
        }
        if (end < 0) { if (n - this.tagAt > LIMITS.tag) throw new FakeError('tag', String(LIMITS.tag)); this.scan = n; break; }
        if (this.state === T.DECL) this.sink.decl(b.slice(this.tagAt, end + 1));
        i = end + 1; this.state = T.TEXT; continue;
      }
    }
    // what is left: an unfinished tag (kept from its '<'), or a few characters of an end mark
    if (this.state === T.TAG || this.state === T.DECL || this.state === T.PI || this.state === T.BOGUS) { const keep = Math.min(i, this.tagAt); this.buf = b.slice(keep); this.scan -= keep; this.tagAt -= keep; }
    else this.buf = b.slice(i);
  }
  tag(t) {
    if (t[0] === '/') { const name = /^\/\s*([^\s/>]+)/.exec(t); if (name) this.sink.end(name[1]); else if (this.xml) throw new FakeError('xml-broken', 'an end tag without a name'); return; }
    const m = /^([^\s/>]+)/.exec(t);
    const name = m[1], selfClosing = /\/\s*$/.test(t);
    this.sink.start(name, t.slice(name.length), selfClosing);
    if (!this.xml && !selfClosing && RAW.has(name.toLowerCase())) { this.state = T.RAW; this.raw = name.toLowerCase(); }
  }
  end() {
    if (this.state === T.TEXT && this.buf) { this.sink.text(this.buf); this.buf = ''; return true; }
    return this.state === T.TEXT || this.state === T.RAW || this.state === T.COMMENT || this.state === T.BOGUS;
  }
}
// CDATA text handed on as escaped text, so the sink reads references in one way
const xmlEscape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

// ---------- the grid of one sheet ----------
// Cells are placed row by row; a merged range that goes down (rowspan, ss:MergeDown) keeps its columns busy for the
// rows below (busy[c]: the last row it covers, end[c]: its last column). A range that would cover a busy cell is left
// out and counted (its text is kept). Every cell looked at is counted against LIMITS.spans.
function grid(sheet, budget, counts) {
  const busy = [], endOf = [];
  let busyMax = -1;
  const g = {
    skip(r, c) { while (c <= busyMax && busy[c] >= r) { budget.add('spans', 1); c = endOf[c] + 1; } return c; },
    put(r, c, rs, cs, cell) {
      if (r >= LIMITS.rows) throw new FakeError('excel-rows', String(LIMITS.rows));
      if (c >= LIMITS.cols) throw new FakeError('excel-cols', String(LIMITS.cols));
      if (cell) {
        if (c <= busyMax && busy[c] >= r) counts.covered++; // (XML: a cell written where a range of a row above is)
        let row = sheet.rows.get(r);
        if (!row) { budget.add('rows', 1); row = { cells: [] }; sheet.rows.set(r, row); }
        if (row.cells[c] === undefined) budget.add('cells', 1);
        row.cells[c] = cell;
      }
      if (rs === 1 && cs === 1) return;
      // (a rowspan past the last row of an HTML table is shortened when the table ends; XML MergeDown is checked before)
      const r2 = r + rs - 1, c2 = c + cs - 1;
      if (c2 >= LIMITS.cols) throw new FakeError('excel-cols', String(LIMITS.cols));
      const top = Math.min(c2, busyMax);
      for (let k = c; k <= top; k++) { budget.add('spans', 1); if (busy[k] >= r) { counts.overlap++; return; } }
      budget.add('parts', 1);
      sheet.merges.push([r, c, r2, c2]);
      if (rs > 1) { for (let k = c; k <= c2; k++) { busy[k] = r2; endOf[k] = c2; } budget.add('spans', cs); if (c2 > busyMax) busyMax = c2; }
    },
  };
  return g;
}

function newSheet(name) {
  return {
    name, state: 'visible', rows: new Map(), cols: [], merges: [], links: [], view: {}, pane: null, protect: null,
    margins: {}, setup: null, header: '', footer: '', print: {}, rowBreaks: [], colBreaks: [], tabColor: null, format: { rowHeight: 15 }, outline: {}, fitToPage: false,
    values: new Map(),
  };
}

// the styles the copy uses: the default, three date forms, and wrapped text for cells with line breaks
export const XF = { def: 0, date: 1, datetime: 2, time: 3, wrap: 4 };
function bookOf(kind, sheets, counts, encoding, props) {
  const xf = (o) => ({ font: 0, fmt: 0, locked: true, hidden: false, fls: 0, ...o });
  return {
    format: kind, fake: kind, date1904: false, fmts: { 164: 'yyyy-mm-dd', 165: 'yyyy-mm-dd hh:mm:ss', 166: 'hh:mm:ss' }, activeTab: 0, protect: {}, names: [],
    fonts: [{ sz: 11, name: 'Calibri', icv: 0x7fff, family: 2 }], xfs: [xf({}), xf({ fmt: 164 }), xf({ fmt: 165 }), xf({ fmt: 166 }), xf({ wrap: true })], palette: [],
    sheets, counts, encoding, props,
  };
}

// ---------- HTML ----------
const BLOCK = new Set(['p', 'div', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'dl', 'dt', 'dd', 'address', 'center', 'section', 'article', 'header', 'footer', 'hr']);
const PARTS = new Set(['table', 'caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']); // of a table
const BR = { br: 1 }, SOFT = { soft: 1 };
const hiddenBy = (a) => a.has('hidden') || /display\s*:\s*none/i.test(a.get('style') || '');
// HTML's rules for parsing non-negative integers: leading spaces, digits; anything else -> null
const htmlInt = (v) => { const m = /^[\t\n\f\r ]*\+?([0-9]+)/.exec(v || ''); return m ? (m[1].length > 9 ? Infinity : Number(m[1])) : null; };

// the parts of a cell (text pieces, <br> and block edges) as the text the cell shows: runs of HTML spaces as one, line
// breaks where <br> and block elements are, no spaces at the start and end of a line
function cellText(parts) {
  const lines = [];
  let line = '', pend = false;
  const flush = () => { let a = 0, b = line.length; while (a < b && line.charCodeAt(a) === 32) a++; while (b > a && line.charCodeAt(b - 1) === 32) b--; lines.push(line.slice(a, b)); line = ''; };
  for (const p of parts) {
    if (p === BR) { flush(); pend = false; continue; }
    if (p === SOFT) { if (line.trim()) pend = true; continue; }
    const t = unescapeHtml(p).replace(/\u0000/g, '\ufffd').replace(/[\t\n\f\r ]+/g, ' ');
    if (pend && t.trim()) { flush(); pend = false; }
    line += t;
  }
  flush();
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  while (lines.length > 1 && lines[0] === '') lines.shift();
  return lines.join('\n');
}

function htmlSink(counts, budget, sheets, onTable) {
  const stack = []; // open tables: { sheet | null (written into the cell of the table around it), g, r, c, rowOpen, cell, rows (nested: lines) }
  const top = () => stack[stack.length - 1];
  let stray = false; // text inside a table and outside its cells has been counted since the last tag
  let place = null;  // the text outside the tables since the last block edge
  let select = false; // inside a <select>: its choices are not the cell's text
  let title = '', titled = false;
  const props = {};
  const addText = (cell, s) => {
    if (cell.cut) return;
    const last = cell.parts.length - 1;
    if (last >= 0 && typeof cell.parts[last] === 'string') cell.parts[last] += s; else cell.parts.push(s);
    if ((cell.len += s.length) > LIMITS.raw) cell.cut = true; // (counted once, when the cell ends)
  };
  // a text outside the cells as one line, or '' when it is only spaces
  const line = (parts) => trimWs(cellText(parts).replace(/\n/g, ' '));
  const cutAt = (t, n) => (t.length > n ? t.slice(0, n).replace(/[\ud800-\udbff]$/, '') + '…' : t);
  const outsideText = (t) => { if (!t) return; counts.around++; if (counts.aroundText.length < 5) counts.aroundText.push(cutAt(t, 60)); };
  const endPlace = () => { if (place) { const p = place; place = null; outsideText(line(p.parts)); } };
  const endCaption = (t) => { if (t.cap) { const c = t.cap; t.cap = null; const text = line(c.parts); if (text) t.caps.push(text); } };
  const endCell = (t) => {
    const cell = t.cell;
    if (!cell) return;
    t.cell = null;
    let text = cellText(cell.parts);
    if (t.flat) { if (!t.lines.length || t.lineDone) { t.lines.push([]); t.lineDone = false; } t.lines[t.lines.length - 1].push(text.replace(/\n/g, ' ')); return; }
    if (cell.cut && text.length <= LIMITS.cell) counts.textCut++; // (cut at LIMITS.raw although shorter once read)
    // a cell that is cut stays text: its kind is not read from what is left of it (12, a long run of spaces, then 99
    // would otherwise be the number 12); told by the length alone, before anything else is read
    const cut = cell.cut || text.length > LIMITS.cell;
    text = fit(text, counts);
    let value = null;
    if (trimWs(text) !== '') { // (a cell of spaces and U+00A0 only, such as <td>&nbsp;</td>, is left empty)
      if (cut || text.includes('\n')) value = { t: 's', v: text, s: text.includes('\n') ? XF.wrap : XF.def };
      else {
        const k = cellOf(text);
        if (k.why) counts.asText[k.why]++;
        value = k.t === 'n' ? { t: 'n', v: k.v, s: XF.def } : { t: 's', v: text, s: XF.def };
      }
      budget.add('textChars', value.t === 's' ? text.length : 0);
    }
    t.g.put(cell.r, cell.c, cell.rs, cell.cs, value);
  };
  const newRow = (t) => { endCell(t); if (t.flat) { t.lineDone = true; return; } t.r++; t.c = 0; t.rowOpen = true; t.lastRow = t.r; };
  const endRow = (t) => { endCell(t); t.rowOpen = false; if (t.flat) t.lineDone = true; };
  const openTable = (a) => {
    const outer = top();
    if (stack.length >= LIMITS.depth) throw new FakeError('deep', String(LIMITS.depth));
    if (hiddenBy(a)) counts.hiddenTables++;
    if (outer && outer.cell) { counts.nested++; stack.push({ flat: true, lines: [], lineDone: true, cell: null, outer }); return; }
    if (outer) { endCell(outer); endCaption(outer); } else endPlace();
    const sheet = newSheet('');
    const t = { sheet, r: -1, c: 0, rowOpen: false, cell: null, cells: 0, lastRow: -1, flat: false, cap: null, caps: [], hidden: false };
    t.g = grid(sheet, budget, counts);
    stack.push(t);
  };
  const closeTable = () => {
    const t = stack.pop();
    endCell(t);
    if (t.flat) {
      // a line per row, its cells' text with a space between (a BR between lines: the parts are read as HTML text)
      const lines = t.lines.map((l) => l.filter((x) => x !== '').join(' ')).filter((l) => l !== '');
      if (lines.length && t.outer.cell) {
        const parts = t.outer.cell.parts;
        parts.push(SOFT);
        lines.forEach((l, k) => { if (k) parts.push(BR); parts.push(l.replace(/&/g, '&amp;')); });
        parts.push(SOFT);
        t.outer.cell.len += lines.reduce((a, l) => a + l.length + 1, 0);
      }
      return;
    }
    endCaption(t);
    if (!t.cells) { counts.emptyTables++; t.caps.forEach(outsideText); return; }
    // a rowspan that reaches past the last row of its table ends at that row (HTML's table model)
    const kept = [];
    for (const m of t.sheet.merges) {
      if (m[2] > t.lastRow) { m[2] = t.lastRow; counts.shortened++; }
      if (m[0] !== m[2] || m[1] !== m[3]) kept.push(m);
    }
    t.sheet.merges = kept;
    if (sheets.length >= LIMITS.tables) throw new FakeError('tables', String(LIMITS.tables));
    t.sheet.name = `Table ${sheets.length + 1}`;
    sheets.push(t.sheet);
    counts.tables++;
    for (const text of t.caps) counts.captions.push({ sheet: t.sheet.name, text: cutAt(text, 200) });
    if (onTable) onTable(sheets.length);
  };
  const sink = {
    start(name, attrText, selfClosing) {
      const n = name.toLowerCase();
      const t = top();
      stray = false;
      if (n === 'script') counts.scripts++;
      else if (n === 'img' || n === 'image' || n === 'picture' || n === 'svg') counts.pictures++;
      else if (n === 'iframe' || n === 'frame' || n === 'object' || n === 'embed') counts.frames++;
      else if (n === 'link' || n === 'style') counts.styleSheets++;
      else if (n === 'select' || n === 'textarea' || (n === 'input' && !/\btype\s*=\s*["']?hidden/i.test(attrText))) counts.fields++;
      if (n === 'select') { select = true; return; }
      if (PARTS.has(n)) select = false;
      if (n === 'table') { openTable(attrsOf(attrText)); return; }
      if (!t) { if (n === 'br') { if (place) place.parts.push(BR); } else if (BLOCK.has(n) || PARTS.has(n)) endPlace(); return; }
      if (n === 'caption') {
        endCell(t);
        if (t.flat) { t.lines.push([]); t.lineDone = false; t.cell = { parts: [], len: 0 }; } else { endCaption(t); t.cap = { parts: [], len: 0 }; } // (inside a cell: a line of its own)
        return;
      }
      if (PARTS.has(n) && t.cap) endCaption(t); // (a caption without its end tag ends where the table's columns or rows start)
      if (n === 'col') { if (!t.flat) { const a = attrsOf(attrText); if (hiddenBy(a)) counts.hiddenCols += Math.min(htmlInt(a.get('span')) || 1, LIMITS.colspan); } return; }
      if (n === 'tr') { newRow(t); if (!t.flat && (t.hidden || hiddenBy(attrsOf(attrText)))) counts.hiddenRows++; return; }
      if (n === 'thead' || n === 'tbody' || n === 'tfoot') { endRow(t); t.hidden = hiddenBy(attrsOf(attrText)); return; }
      if (n === 'td' || n === 'th') {
        if (t.flat) { endCell(t); if (t.lineDone) { t.lines.push([]); t.lineDone = false; } t.cell = { parts: [], len: 0 }; return; }
        if (!t.rowOpen) newRow(t); else endCell(t);
        const a = attrsOf(attrText);
        let cs = a.has('colspan') ? htmlInt(a.get('colspan')) : 1, rs = a.has('rowspan') ? htmlInt(a.get('rowspan')) : 1;
        const cs0 = cs, rs0 = rs;
        if (cs === null || cs < 1) cs = 1; else if (cs > LIMITS.colspan) cs = LIMITS.colspan;
        if (rs === null || rs < 1) rs = 1; else if (rs > LIMITS.rowspan) rs = LIMITS.rowspan;
        if (cs !== cs0 || rs !== rs0) counts.spanFixed++;
        if (hiddenBy(a)) counts.hiddenCells++;
        const c = t.g.skip(t.r, t.c);
        t.cell = { parts: [], len: 0, r: t.r, c, rs, cs };
        t.c = c + cs;
        t.cells++;
        return;
      }
      const cell = t.cell || t.cap;
      if (!cell) return;
      if (n === 'br') { cell.parts.push(BR); return; }
      if (n === 'a' && /\bhref\s*=/i.test(attrText) && !t.flat) { counts.cellLinks++; return; }
      if (BLOCK.has(n)) cell.parts.push(SOFT);
      void selfClosing;
    },
    end(name) {
      const n = name.toLowerCase();
      const t = top();
      stray = false;
      if (n === 'title') titled = true;
      if (n === 'select' || PARTS.has(n)) select = false;
      if (n === 'table') { if (t) closeTable(); return; }
      if (!t) { if (BLOCK.has(n) || PARTS.has(n)) endPlace(); return; }
      if (n === 'caption') { if (t.flat) { endCell(t); t.lineDone = true; } else endCaption(t); return; }
      if (n === 'td' || n === 'th') { endCell(t); return; }
      if (n === 'tr') { endRow(t); return; }
      if (n === 'thead' || n === 'tbody' || n === 'tfoot') { endRow(t); t.hidden = false; return; }
      const cell = t.cell || t.cap;
      if (n === 'br' && cell) { cell.parts.push(BR); return; } // </br> is a <br> in HTML
      if (BLOCK.has(n) && cell) cell.parts.push(SOFT);
    },
    text(s) {
      const t = top();
      if (select) return;
      if (!t) { if (place || /[^\t\n\f\r ]/.test(s)) addText(place ||= { parts: [], len: 0 }, s); return; }
      if (t.cell || t.cap) { addText(t.cell || t.cap, s); return; }
      if (!stray && !t.flat && /[^\t\n\f\r ]/.test(s)) { counts.outside++; stray = true; } // (one place, however many pieces it came in)
    },
    raw(name, s) {
      if (name === 'title' && !titled && !stack.length && title.length < 4096) title += s;
      else if (name === 'xmp') this.text(s.replace(/&/g, '&amp;'));
    },
    decl() {},
    finish() {
      if (stack.length) { counts.unclosed = 1; while (stack.length) closeTable(); }
      endPlace();
      const t = line([title]);
      if (t) props.title = cutAt(t, 255);
    },
    props,
  };
  return sink;
}

// ---------- XML Spreadsheet 2003 ----------
// (no prototype: a file may name an element or a namespace "constructor")
const RULES = { __proto__: null, AutoFilter: 'filter', ConditionalFormatting: 'cf', DataValidation: 'dv', PivotTable: 'pivot' };
// The elements the reference lists under Workbook, Worksheet, Table, Row and Cell that are read, counted, or hold what the
// page says it leaves out of every such file (styles, options, page breaks, the last sort); any other one is named
const KNOWN = { __proto__: null, [SS]: new Set('Workbook Styles Names Worksheet Table Column Row Cell Data Comment NamedCell'.split(' ')), [XL]: new Set(['ExcelWorkbook', 'WorksheetOptions', 'PageBreaks', 'Sorting', ...Object.keys(RULES)]), [OFFICE]: new Set(['DocumentProperties', 'CustomDocumentProperties', 'OfficeDocumentSettings']) };
const HOLDS = new Set(['Workbook', 'Worksheet', 'Table', 'Row', 'Cell']);
const PROPS = { __proto__: null, Title: 'title', Subject: 'subject', Author: 'creator', Keywords: 'keywords', Description: 'description', LastAuthor: 'lastModifiedBy', Created: 'created', LastSaved: 'modified', Category: 'category', Manager: 'manager', Company: 'company' };
const FORBIDDEN = /[\\/?*[\]:\u0000-\u001f]/g;
// sheet names an .xlsx can hold: none of \ / ? * [ ] :, not starting or ending with ', at most 31 characters, not
// "History", none empty, none the same as another ignoring case (the rule of src/sheet-read/xls-book.js outNames)
// the quotes at either end each made _ (what n.replace(/^'+|'+$/g, (m) => '_'.repeat(m.length)) gives; the second pattern
// looked from each quote of a run that does not end the name to the end of the run: time in the square of it)
export function quoteEnds(n) {
  let a = 0, b = n.length;
  while (a < b && n[a] === "'") a++;
  while (b > a && n[b - 1] === "'") b--;
  return a === 0 && b === n.length ? n : '_'.repeat(a) + n.slice(a, b) + '_'.repeat(n.length - b);
}
export function sheetNames(list) {
  const used = new Set(), out = [];
  for (const [k, n0] of list.entries()) {
    let n = quoteEnds(n0.replace(FORBIDDEN, '_'));
    if (/^history$/i.test(n)) n += '_';
    n = [...n].slice(0, 31).join('');
    if (!n) n = `Sheet${k + 1}`;
    let m = n, i = 2;
    while (used.has(m.toLowerCase())) { const suf = ` (${i++})`; m = [...n].slice(0, 31 - suf.length).join('') + suf; }
    used.add(m.toLowerCase());
    out.push(m);
  }
  return out;
}

function xmlSink(counts, budget, sheets, onTable) {
  const stack = []; // { name, ns: Map | null } open elements
  const scopes = [new Map([['xml', 'http://www.w3.org/XML/1998/namespace']])];
  let root = null, rootDone = false, ws = null, row = -1, col = 0, inTable = false, cell = null, data = null, dataDepth = 0, comment = 0, names = [], grab = null;
  const props = {};
  const resolve = (qname, isAttr) => {
    const k = qname.indexOf(':');
    const prefix = k < 0 ? '' : qname.slice(0, k), local = k < 0 ? qname : qname.slice(k + 1);
    if (isAttr && !prefix) return [null, local];
    for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(prefix)) return [scopes[i].get(prefix), local];
    if (prefix) throw new FakeError('xml-broken', `the prefix ${prefix.slice(0, 20)} is not declared`);
    return [null, local];
  };
  const ss = (a, local) => { for (const [k, v] of a) { const [ns, l] = resolve(k, true); if (ns === SS && l === local) return v === null ? null : xmlRefs(v); } return undefined; };
  const index = (v, max, code) => {
    if (v === undefined) return null;
    const m = /^\s*([0-9]{1,9})\s*$/.exec(v || '');
    if (!m || +m[1] < 1) throw new FakeError('xml-broken', 'an ss:Index that is not a whole number from 1');
    if (+m[1] > max) throw new FakeError(code, String(max));
    return +m[1] - 1;
  };
  const span = (v) => { if (v === undefined) return 0; const m = /^\s*([0-9]{1,9})\s*$/.exec(v || ''); if (!m) throw new FakeError('xml-broken', 'a merge that is not a whole number'); return +m[1]; };
  const endCell = () => {
    const c = cell; cell = null;
    let value = null;
    if (c.data) {
      const raw = c.text.join('');
      if (c.cut && raw.length <= LIMITS.cell) counts.textCut++; // (cut at LIMITS.raw although shorter once read)
      const cut = c.cut || raw.length > LIMITS.cell;
      const text = fit(raw, counts); // (cut to what a cell holds; a cut value stays text, its type not read: see the HTML cells)
      if (cut) value = { t: 's', v: text, s: text.includes('\n') ? XF.wrap : XF.def };
      else if (c.type === 'Number') {
        const k = numberOf(text);
        if (k.t === 'n') value = { t: 'n', v: k.v, s: XF.def };
        else { if (k.why === 'digits' || k.why === 'zero') counts.asText[k.why]++; else counts.mismatch++; value = { t: 's', v: text, s: XF.def }; }
      } else if (c.type === 'DateTime') {
        const d = serialOf(text);
        if (d) { counts.dates++; value = { t: 'n', v: d.v, s: XF[d.form] }; } else { counts.mismatch++; value = { t: 's', v: text, s: XF.def }; }
      } else if (c.type === 'Boolean') {
        const s = trimWs(text);
        if (s === '0' || s === '1') value = { t: 'b', v: s === '1', s: XF.def }; else { counts.mismatch++; value = { t: 's', v: text, s: XF.def }; }
      } else if (c.type === 'Error') { counts.errors++; value = { t: 's', v: text, s: XF.def }; }
      else if (c.type === 'String') value = { t: 's', v: text, s: text.includes('\n') ? XF.wrap : XF.def };
      else { counts.mismatch++; value = { t: 's', v: text, s: XF.def }; }
      if (value.t === 's' && value.v === '') value = null;
      if (value && value.t === 's') budget.add('textChars', value.v.length);
    }
    ws.g.put(row, c.c, c.down + 1, c.across + 1, value);
  };
  return {
    start(qname, attrText, selfClosing) {
      const raw = attrsOf(attrText);
      let scope = null;
      for (const [k, v] of raw) {
        if (k === 'xmlns' || k.startsWith('xmlns:')) { (scope ||= new Map()).set(k === 'xmlns' ? '' : k.slice(6), v === null ? '' : xmlRefs(v)); }
        else if (v === null) throw new FakeError('xml-broken', 'an attribute without a value');
      }
      scopes.push(scope || scopes[scopes.length - 1]);
      const [ns, local] = resolve(qname, false);
      if (!root) {
        if (rootDone) throw new FakeError('xml-broken', 'a second root element');
        if (ns !== SS || local !== 'Workbook') throw new FakeError('xml-other', local.slice(0, 40));
        root = 'Workbook';
      }
      const parent = stack.length ? stack[stack.length - 1] : null;
      if (stack.length >= LIMITS.xmlDepth) throw new FakeError('xml-deep', String(LIMITS.xmlDepth));
      stack.push({ ns, local });
      if (data) { dataDepth++; c_rich(); }
      else if (comment) { /* inside a comment: not the cell's */ }
      else if (ns === SS) {
        const p = parent && parent.ns === SS ? parent.local : null;
        if (local === 'Worksheet' && p === 'Workbook') {
          ws = { name: ss(raw, 'Name') ?? '', sheet: newSheet(''), hidden: 0 };
          ws.g = grid(ws.sheet, budget, counts);
          row = -1; col = 0; inTable = false;
        } else if (local === 'Table' && p === 'Worksheet' && ws) { inTable = true; row = -1; }
        else if (local === 'Column' && p === 'Table' && inTable) {
          const h = ss(raw, 'Hidden');
          if (h === '1' || /^true$/i.test(h || '')) counts.hiddenCols += 1 + (span(ss(raw, 'Span')) || 0);
        } else if (local === 'Row' && p === 'Table' && inTable) {
          const i = index(ss(raw, 'Index'), LIMITS.rows, 'excel-rows');
          if (i !== null && i <= row) counts.indexBack++;
          row = i !== null && i > row ? i : row + 1;
          if (row >= LIMITS.rows) throw new FakeError('excel-rows', String(LIMITS.rows));
          col = 0;
          const h = ss(raw, 'Hidden');
          if (h === '1' || /^true$/i.test(h || '')) counts.hiddenRows++;
        } else if (local === 'Cell' && p === 'Row' && inTable) {
          const i = index(ss(raw, 'Index'), LIMITS.cols, 'excel-cols');
          if (i !== null && i < col) counts.indexBack++;
          const c = i !== null && i >= col ? i : col;
          if (c >= LIMITS.cols) throw new FakeError('excel-cols', String(LIMITS.cols));
          const across = span(ss(raw, 'MergeAcross')), down = span(ss(raw, 'MergeDown'));
          if (row + down >= LIMITS.rows) throw new FakeError('excel-rows', String(LIMITS.rows));
          if (c + across >= LIMITS.cols) throw new FakeError('excel-cols', String(LIMITS.cols));
          if (ss(raw, 'Formula') !== undefined) counts.formulas++;
          if (ss(raw, 'HRef') !== undefined) counts.cellLinks++;
          cell = { c, across, down, data: false, type: null, text: [], len: 0 };
          col = c + across + 1;
          if (selfClosing) endCell();
        } else if (local === 'Data' && p === 'Cell' && cell) {
          cell.data = true; cell.type = ss(raw, 'Type') ?? ''; data = cell; dataDepth = 0;
          if (selfClosing) data = null;
        } else if (local === 'Comment' && p === 'Cell') { counts.comments++; comment = stack.length; }
        else if (local === 'NamedRange') counts.names++;
      } else if (ns === XL && RULES[local] && (!parent || parent.local !== local)) counts.rules[RULES[local]]++;
      if (!data && !comment && parent && !(KNOWN[ns] && KNOWN[ns].has(local)) && parent.ns === SS && HOLDS.has(parent.local)) counts.parts[local.slice(0, 40)] = (counts.parts[local.slice(0, 40)] || 0) + 1;
      if (parent && parent.ns === OFFICE && parent.local === 'CustomDocumentProperties') counts.customProps++;
      // texts read outside the cells: a document property, whether a sheet is hidden
      if (!selfClosing && parent && ((ns === OFFICE && parent.ns === OFFICE && parent.local === 'DocumentProperties' && PROPS[local]) || (ns === XL && local === 'Visible' && parent.local === 'WorksheetOptions'))) grab = { depth: stack.length, local, text: '' };
      if (selfClosing) this.end(qname, true);
    },
    end(qname, fromStart = false) {
      const top = stack.pop();
      if (!top) throw new FakeError('xml-broken', 'an end tag with no start');
      if (grab && stack.length < grab.depth) { grabbed(grab.local, trimWs(grab.text)); grab = null; }
      const [ns, local] = resolve(qname, false);
      if (!fromStart && (ns !== top.ns || local !== top.local)) throw new FakeError('xml-broken', 'an end tag of another element');
      scopes.pop();
      if (comment && stack.length < comment) comment = 0;
      if (data) {
        if (dataDepth) { dataDepth--; return; }
        if (ns === SS && local === 'Data') { data = null; return; }
      }
      if (ns !== SS || comment) { if (!stack.length) rootDone = true; return; }
      if (local === 'Cell' && cell && !fromStart) endCell();
      else if (local === 'Table') inTable = false;
      else if (local === 'Worksheet' && ws) {
        if (sheets.length >= LIMITS.tables) throw new FakeError('tables', String(LIMITS.tables));
        names.push(ws.name); sheets.push(ws.sheet); ws = null;
        if (onTable) onTable(sheets.length);
      }
      if (!stack.length) rootDone = true;
    },
    text(s) {
      if (data && !comment) {
        if (data.cut) return;
        // (line ends are LF already: readFake; a CR written as &#13; stays a CR)
        const t = xmlRefs(s);
        data.text.push(t);
        if ((data.len += t.length) > LIMITS.raw) data.cut = true; // (counted once, when the cell ends)
        return;
      }
      if (!root || rootDone) { if (/[^\t\n\r ]/.test(s)) throw new FakeError('xml-broken', 'text outside the root element'); return; }
      const t = xmlRefs(s); // (a broken reference anywhere is not XML)
      if (grab && grab.text.length < LIMITS.cell) grab.text += t;
    },
    decl(text) {
      if (/<!ENTITY/i.test(text)) throw new FakeError('entities', '');
    },
    finish() {
      if (!root) throw new FakeError('xml-other', '');
      if (stack.length || !rootDone) throw new FakeError('xml-broken', 'the file ends before its last element is closed');
      const out = sheetNames(names);
      out.forEach((n, k) => { if (n !== names[k]) counts.renamed.push({ from: names[k], to: n }); sheets[k].name = n; if (sheets[k].wasHidden) counts.hiddenSheets.push(n); });
    },
    props,
  };
  function grabbed(local, text) {
    if (local === 'Visible') { if (ws && /^Sheet(?:Very)?Hidden$/.test(text)) ws.sheet.wasHidden = true; return; }
    const k = PROPS[local], date = k === 'created' || k === 'modified';
    if (text && (!date || /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z?$/.test(text))) props[k] = date ? text.replace(/Z?$/, 'Z') : text.slice(0, LIMITS.cell);
  }
  function c_rich() { if (data && !data.rich) { data.rich = true; counts.rich++; } }
}

// ---------- the whole file ----------
const source = (input) => (input instanceof Uint8Array
  ? { size: input.length, read: async (a, b) => input.subarray(a, Math.min(b, input.length)), blob: () => new Blob([input]) }
  : { size: input.size, read: async (a, b) => new Uint8Array(await input.slice(a, Math.min(b, input.size)).arrayBuffer()), blob: () => input });

export async function readFake(input, sniffed, { piece = 1 << 20, onProgress = null, decoder = (label) => new TextDecoder(label), guess = defaultGuess, limits = {} } = {}) {
  const src = source(input);
  const counts = newCounts();
  const L = { ...BOOK_LIMITS, ...limits };
  // totals checked while the file is read, before anything is written (src/heavy.js tally; the weights of the .xls
  // reader, src/sheet-read/xls-book.js: bytes each item takes until the copy is written)
  let memory = 0;
  const box = tally({ cells: { limit: L.cells, code: 'cells' }, rows: { limit: L.rows, code: 'rows' }, parts: { limit: L.parts, code: 'parts' }, textChars: { limit: L.textChars, code: 'textChars' }, spans: { limit: limits.spans ?? LIMITS.spans, code: 'spans' } });
  const budget = { add(what, n) { box.add(what, n); if (what !== 'spans' && (memory += (WEIGHTS[what] || 0) * n) > L.memory) throw new LimitError('memory', { limit: L.memory, got: memory }); } };
  try {
    const kind = sniffed.kind;
    const enc = await encodingOf(src, kind, sniffed, decoder, guess);
    const sheets = [];
    let tables = 0;
    const sink = kind === 'xml2003' ? xmlSink(counts, budget, sheets, (n) => { tables = n; }) : htmlSink(counts, budget, sheets, (n) => { tables = n; });
    const tokens = new Tokens(kind === 'xml2003' ? 'xml' : 'html', sink);
    // (Windows-1252 through a table of our own: Chromium 128's TextDecoder read some of its bytes wrong, see decode1252)
    const dec = enc.enc === 'windows-1252' ? { decode: (b) => (b ? decode1252(b) : '') } : decoder(enc.enc);
    const skip = sniffed.bom === 'utf-8' ? 3 : sniffed.bom ? 2 : 0;
    let first = true, cr = false;
    const xml = kind === 'xml2003';
    const take = (text) => {
      if (first) { first = false; text = text.replace(/^\ufeff/, ''); }
      // XML 1.0, 2.11: CR LF and a CR alone are read as LF before anything else (a CR at the end of a piece waits)
      if (xml) { if (cr) text = '\r' + text; cr = text.endsWith('\r'); if (cr) text = text.slice(0, -1); text = text.replace(/\r\n?/g, '\n'); }
      for (let k = text.indexOf('\ufffd'); k >= 0; k = text.indexOf('\ufffd', k + 1)) counts.badChars++;
      tokens.push(text);
    };
    for (let at = skip; at < src.size; at += piece) {
      const bytes = await src.read(at, Math.min(src.size, at + piece));
      take(dec.decode(bytes, { stream: true }));
      if (onProgress) onProgress({ phase: 'read', done: Math.min(src.size, at + piece), total: src.size, cells: box.used('cells'), tables });
    }
    take(dec.decode());
    if (cr) tokens.push('\n');
    if (!tokens.end() && kind === 'xml2003') throw new FakeError('xml-broken', 'the file ends inside a tag');
    sink.finish();
    if (!sheets.length) throw new FakeError(kind === 'xml2003' ? 'no-worksheets' : 'no-tables', '');
    return bookOf(kind, sheets, counts, enc, sink.props);
  } catch (e) {
    if (e instanceof FakeError) return { error: e.code, detail: e.detail };
    if (e instanceof LimitError) return { error: 'too-big', detail: `limit:${e.code}:${e.info.limit}` };
    throw e;
  }
}
