// WhatsApp Chat to Excel: the reader of a chat exported as text (a .txt, or the .txt inside an export .zip). No DOM
// here: the page (src/tools/whatsapp-chat-to-excel.js), its worker (src/wa-chat-worker.js) and the Node tests use it.
//
// A chat export is lines of text. A line that starts with a date and a time (the "head" of the line) starts a message;
// the lines after it, up to the next such line, belong to the same message (the export marks them in no other way). The
// head takes one of several forms: in square brackets ([31/12/2024, 22:05:09] Ann: …) or followed by " - "
// (31/12/2024, 22:05 - Ann: …), with /, . or - between the date's numbers, a year of 2 or 4 digits last or a year of 4
// digits first, a 24-hour or a 12-hour time (AM, PM, a.m., p.m. in any case, with or without a space, a no-break space
// or a narrow no-break space before it), with or without seconds. Left-to-right, right-to-left and other invisible
// direction marks in the head are not read.
//
// The whole file is looked at first (lookAt), and the one form most lines start with is the form of the file (form());
// only lines in that form start messages, so a line of another form inside a message (a pasted message) stays in it,
// counted. Which number of the date is the day and which the month is not in the file: when the numbers settle it (only
// one reading gives real calendar dates) that reading is taken; when both readings do, or neither does, the page asks
// (orderOf()).
//
// After the head, the text up to the first ": " is the sender and the rest the message; a head with no ": " after it is
// a line without a sender (a system line: someone joined, the security notice, …). A text before ": " longer than
// LIMITS.name characters is not taken as a name (the line is read as one without a sender, counted).
export const LIMITS = {
  fileBytes: 2 * 1073741824, // bytes of text read from one file, 2 GiB (set, not measured past research/whatsapp-chat-to-excel/measure.csv)
  line: 65536,               // characters of one line kept; the rest of a longer line is passed over (the message counted as cut)
  cell: 32767,               // characters of an Excel cell: a longer message is cut there and counted
  name: 100,                 // characters of a sender's name
  senders: 10000,            // different senders in one chat
  messages: 2000000,         // messages in one chat (set; the heavy sample has 400,000)
  loose: 20,                 // lines before the first message shown (all are counted)
  zipNames: 10000,           // names of the other files in an export .zip kept for the list (all are counted)
};
export class ChatError extends Error { constructor(code, info = {}) { super(code); this.name = 'ChatError'; this.code = code; this.info = info; } }

// invisible marks not read in a head: LRM, RLM, the embeddings and overrides, the isolates, the byte order mark
const MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const MARKS_AT_START = /^[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/;
// the marks and white space at both ends taken off, in one pass from each end (a regular expression for the end,
// /[…\s]+$/, takes time in the square of a run of spaces: 2.4 s for one line of 64,000)
const OFF_ENDS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff\s]/;
export function trimMarks(s) {
  let a = 0, b = s.length;
  while (a < b && OFF_ENDS.test(s[a])) a++;
  while (b > a && OFF_ENDS.test(s[b - 1])) b--;
  return s.slice(a, b);
}
const HEAD_LOOK = 64; // characters of a line looked at for its head (the longest head is under 40)
// the two heads, on the first HEAD_LOOK characters with the marks taken out and the no-break spaces made spaces
const BRACKET = /^\[(\d{1,4})([./-])(\d{1,2})\2(\d{1,4}),? (\d{1,2}):(\d{2})(?::(\d{2}))?(?: ?([AaPp])\.? ?[Mm]\.?)?\] /;
const DASH = /^(\d{1,4})([./-])(\d{1,2})\2(\d{1,4}),? (\d{1,2}):(\d{2})(?::(\d{2}))?(?: ?([AaPp])\.? ?[Mm]\.?)? - /;

// The head of a line, or null: { form, f1, f2, f3, h, m, s, at } (h: 0 to 23; at: where the text after the head starts
// in the line). form: the key of its form, five words: '[' or '-', the separator, 'Y' (year first) or 'y2' / 'y4'
// (year last, its digits), '12' or '24', 's' (seconds) or ''.
const MARK = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
export function headOf(line) {
  const raw = line.length > HEAD_LOOK ? line.slice(0, HEAD_LOOK) : line;
  const n = raw.replace(MARKS, '').replace(/[\u202f\u00a0]/g, ' ');
  let m = BRACKET.exec(n), br = true;
  if (!m) { m = DASH.exec(n); br = false; }
  if (!m) return null;
  const [all, a, sep, b, c, hh, mm, ss, ap] = m;
  let year;
  if (a.length === 4) { if (c.length > 2) return null; year = 'Y'; } else if (a.length <= 2 && (c.length === 2 || c.length === 4)) year = 'y' + c.length; else return null;
  const h = +hh, mi = +mm, s = ss === undefined ? 0 : +ss;
  if (mi > 59 || s > 59) return null;
  if (ap) { if (h < 1 || h > 12) return null; } else if (h > 23) return null;
  // where the head ends in the line itself (the marks taken out of n counted back in)
  let at = 0, k = 0;
  while (k < all.length && at < line.length) { if (!MARK.test(line[at])) k++; at++; }
  return { form: [br ? '[' : '-', sep, year, ap ? '12' : '24', ss === undefined ? '' : 's'].join(' '), f1: +a, f2: +b, f3: +c,
    h: ap ? (h % 12) + (ap === 'P' || ap === 'p' ? 12 : 0) : h, m: mi, s, at };
}

// a form's key in words, for the page and the Summary sheet
export function formWords(key) {
  const [br, sep, year, clock, sec] = String(key).split(' ');
  return `${br === '[' ? 'date and time in square brackets' : 'date and time followed by a dash'}, “${sep}” between the date’s numbers, ${year === 'Y' ? 'the 4-digit year first' : `a ${year.slice(1)}-digit year last`}, a ${clock}-hour clock${sec === 's' ? ' with seconds' : ''}`;
}

// ---------- dates ----------
const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const leap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
export const fullYear = (y, key) => (String(key).split(' ')[2] === 'y2' ? 2000 + y : y); // a 2-digit year is read as 20xx
// [year, month, day] of a head's numbers in an order ('dmy', 'mdy' or 'ymd'), or null when they are not a calendar date
export function ymdOf(f1, f2, f3, order, key) {
  let y, mo, d;
  if (order === 'ymd') { y = f1; mo = f2; d = f3; } else { y = fullYear(f3, key); if (order === 'dmy') { d = f1; mo = f2; } else { mo = f1; d = f2; } }
  if (mo < 1 || mo > 12 || d < 1 || y < 1900 || y > 9999) return null;
  if (d > (mo === 2 && leap(y) ? 29 : DAYS[mo - 1])) return null;
  return [y, mo, d];
}
// the Excel date number (days since 1899-12-30) of a calendar date
export const serialOf = (y, mo, d) => Date.UTC(y, mo - 1, d) / 86400000 + 25569;
export const dateText = (ymd) => (ymd ? `${String(ymd[0]).padStart(4, '0')}-${String(ymd[1]).padStart(2, '0')}-${String(ymd[2]).padStart(2, '0')}` : '');
export const timeText = (secs, withSec) => { const h = Math.floor(secs / 3600), m = Math.floor(secs / 60) % 60, s = secs % 60; return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}${withSec ? ':' + String(s).padStart(2, '0') : ''}`; };
export const hasSeconds = (key) => String(key).split(' ')[4] === 's';

// ---------- lines ----------
// Text in pieces to lines: push(text) … end(). onLine(line, number) for each line (number counts from 1); a line end is
// LF, CR LF or a lone CR. A line longer than LIMITS.line characters is given cut there, with onLine's third argument true.
export class Lines {
  constructor(onLine) { this.onLine = onLine; this.carry = ''; this.n = 0; this.over = false; this.cr = false; }
  push(text) {
    let i = 0;
    if (this.cr && text.length && text[0] === '\n') i = 1; // (a CR at the end of the last piece and its LF here: one line end)
    this.cr = false;
    const len = text.length;
    while (i < len) {
      let j = i;
      while (j < len) { const c = text.charCodeAt(j); if (c === 10 || c === 13) break; j++; }
      if (j === len) { this.add(text, i, len); return; }
      this.add(text, i, j);
      this.flush();
      if (text.charCodeAt(j) === 13) { if (j + 1 < len) { if (text.charCodeAt(j + 1) === 10) j++; } else this.cr = true; }
      i = j + 1;
    }
  }
  add(text, i, j) {
    if (j <= i || this.over) { if (j > i) this.over = true; return; }
    const room = LIMITS.line - this.carry.length;
    if (j - i > room) { this.carry += text.slice(i, i + room); this.over = true; } else this.carry += text.slice(i, j);
  }
  flush() { this.n++; const s = this.carry, o = this.over; this.carry = ''; this.over = false; this.onLine(s, this.n, o); }
  end() { if (this.carry.length || this.over) this.flush(); }
}

// ---------- the first look: which form ----------
// lookAt(): counts the heads of each form over the whole file
export class FormCount {
  constructor() { this.forms = new Map(); this.lines = 0; }
  line(s) {
    this.lines++;
    if (!s.length) return;
    const c = s.charCodeAt(0);
    if (!(c === 91 || (c >= 48 && c <= 57) || c >= 0x200e)) return; // (a head starts with [, a digit or a mark)
    const h = headOf(s);
    if (!h) return;
    const f = this.forms.get(h.form);
    if (f) f.n++; else this.forms.set(h.form, { n: 1, line: this.lines });
  }
  // the form of the file: the one most lines start with (the first seen among equals), or null when no line has a head
  form() {
    let best = null;
    for (const [key, f] of this.forms) if (!best || f.n > best.n) best = { key, ...f };
    return best;
  }
}

// ---------- the messages ----------
// new ChatReader(key, { onMessage, keep }) reads the lines (line(s, number, cut)) of a file whose form is key. Each
// message, when its last line has been read, goes to onMessage(m): { line, f1, f2, f3, secs, sender (null: none),
// text (when keep(index) is true; else ''), chars (its text's length), system, attachment ('' or the file name, or
// MEDIA_OMITTED), cut (longer than an Excel cell or than a line kept) }.
// Counts: messages, system, otherForm (lines of another form read as part of a message), loose (lines with text before
// the first message; the first LIMITS.loose kept as [number, text]), cut (messages cut at a cell), longLines (lines cut at
// LIMITS.line), longNames, attachments, omitted, lines.
export const MEDIA_OMITTED = '(media not included)';
// an attachment as the first line of a message says it, or null (only these three ways of writing it are read)
export function attachmentOf(first) {
  const t = first.replace(MARKS_AT_START, '');
  let m = /^<attached: ([^<>\n]{1,1000})>$/.exec(t);
  if (m) return trimMarks(m[1]);
  m = /^(\S[^\n]{0,999}?) \(file attached\)$/.exec(t);
  if (m) return trimMarks(m[1]);
  if (/^<Media omitted>$/.test(t)) return MEDIA_OMITTED;
  return null;
}
export const newCounts = () => ({ messages: 0, system: 0, otherForm: 0, loose: 0, looseLines: [], cut: 0, longLines: 0, longNames: 0, attachments: 0, omitted: 0, lines: 0, replaced: 0 }); // (replaced: set by src/wa-chat-sheet.js readFile)
export class ChatReader {
  constructor(key, { onMessage, keep = () => true }) { this.key = key; this.onMessage = onMessage; this.keep = keep; this.cur = null; this.counts = newCounts(); }
  line(s, number, over) {
    this.counts.lines = number;
    if (over) this.counts.longLines++;
    const h = s.length && (s.charCodeAt(0) === 91 || (s.charCodeAt(0) >= 48 && s.charCodeAt(0) <= 57) || s.charCodeAt(0) >= 0x200e) ? headOf(s) : null;
    if (h && h.form === this.key) {
      this.done();
      if (this.counts.messages >= LIMITS.messages) throw new ChatError('too-many-messages', { limit: LIMITS.messages });
      const rest = s.slice(h.at);
      const i = rest.indexOf(': ');
      const colonEnd = i < 0 && /:$/.test(rest) && rest.length > 1 ? rest.length - 1 : -1; // ("Ann:" with nothing after it)
      const at = i >= 0 ? i : colonEnd;
      let sender = null, text = rest.replace(MARKS_AT_START, '');
      if (at > 0) {
        const raw = rest.slice(0, at), name = raw.length > LIMITS.name ? '' : trimMarks(raw);
        if (raw.length > LIMITS.name) this.counts.longNames++;
        else if (name.length) { sender = name; text = i >= 0 ? rest.slice(i + 2).replace(MARKS_AT_START, '') : ''; }
      }
      const index = this.counts.messages;
      const keep = this.keep(index);
      const first = text;
      this.cur = { line: number, f1: h.f1, f2: h.f2, f3: h.f3, secs: h.h * 3600 + h.m * 60 + h.s, sender, parts: keep ? [text] : null, chars: text.length, first, system: sender === null, cut: over, keep };
      this.counts.messages++;
      return;
    }
    if (!this.cur) { if (s.replace(MARKS, '').trim()) { this.counts.loose++; if (this.counts.looseLines.length < LIMITS.loose) this.counts.looseLines.push([number, s.slice(0, 200)]); } return; }
    if (h) this.counts.otherForm++;
    const c = this.cur;
    if (c.cut || c.chars + 1 + s.length > LIMITS.cell) { c.cut = true; if (c.parts && c.chars < LIMITS.cell) { const room = LIMITS.cell - c.chars - 1; if (room > 0) c.parts.push(s.slice(0, room)); } c.chars = LIMITS.cell; return; }
    if (c.parts) c.parts.push(s);
    c.chars += 1 + s.length;
    if (over) c.cut = true;
  }
  done() {
    const c = this.cur;
    if (!c) return;
    this.cur = null;
    let text = c.parts ? c.parts.join('\n') : '';
    if (text.length > LIMITS.cell) { text = text.slice(0, LIMITS.cell); c.cut = true; }
    if (text.length && /[\ud800-\udbff]$/.test(text) && c.cut) text = text.slice(0, -1);
    if (c.cut) this.counts.cut++;
    if (c.system) this.counts.system++;
    let attachment = '';
    if (!c.system) {
      const a = attachmentOf(c.first);
      if (a !== null) {
        attachment = a;
        if (a === MEDIA_OMITTED) this.counts.omitted++; else this.counts.attachments++;
        const nl = text.indexOf('\n');
        text = nl < 0 ? '' : text.slice(nl + 1); // (the line that names the attachment is in the Attachment column; a caption after it stays)
      }
    }
    this.onMessage({ line: c.line, f1: c.f1, f2: c.f2, f3: c.f3, secs: c.secs, sender: c.sender, text, chars: c.chars, system: c.system, attachment, cut: c.cut });
  }
  end() { this.done(); return this.counts; }
}

// ---------- which number is the day ----------
// Order stats: of the messages read in a form with the year last, how many dates are not calendar dates when read as
// day/month and as month/day, and how many times the next message's date and time comes before the one before it.
export class OrderStats {
  constructor(key) { this.key = key; this.bad = { dmy: 0, mdy: 0 }; this.back = { dmy: 0, mdy: 0 }; this.prev = { dmy: null, mdy: null }; }
  add(m) {
    for (const o of ['dmy', 'mdy']) {
      const ymd = ymdOf(m.f1, m.f2, m.f3, o, this.key);
      if (!ymd) { this.bad[o]++; continue; }
      const t = serialOf(...ymd) * 86400 + m.secs;
      if (this.prev[o] !== null && t < this.prev[o]) this.back[o]++;
      this.prev[o] = t;
    }
  }
  json() { return { bad: { ...this.bad }, back: { ...this.back } }; }
}
// What the numbers say: { order: 'ymd' | 'dmy' | 'mdy' | null (ask), why, suggest: null | 'dmy' | 'mdy' }
//   why: 'year-first' (the 4-digit year comes first: year, month, day); 'day-over-12' (only day/month gives calendar
//   dates); 'month-day' (only month/day does); 'both' (both do: ask); 'neither' (neither does for every date: ask)
//   suggest: when asking, the reading whose dates go back in time fewer times from one message to the next (an
//   estimate; none when equal)
export function orderOf(key, stats) {
  if (String(key).split(' ')[2] === 'Y') return { order: 'ymd', why: 'year-first', suggest: null };
  const { bad, back } = stats;
  if (!bad.dmy && bad.mdy) return { order: 'dmy', why: 'day-over-12', suggest: null };
  if (!bad.mdy && bad.dmy) return { order: 'mdy', why: 'month-day', suggest: null };
  const why = !bad.dmy && !bad.mdy ? 'both' : 'neither';
  const sd = why === 'both' ? back.dmy : bad.dmy, sm = why === 'both' ? back.mdy : bad.mdy;
  return { order: null, why, suggest: sd < sm ? 'dmy' : sm < sd ? 'mdy' : null };
}

// ---------- bytes to text ----------
// The text decoder for a file's first bytes: UTF-16 when it starts with a UTF-16 byte order mark, else UTF-8 (a UTF-8
// byte order mark is taken off by the decoder). Bytes that are not UTF-8 become U+FFFD.
export function decoderFor(first) {
  if (first.length >= 2 && first[0] === 0xff && first[1] === 0xfe) return { enc: 'utf-16le', dec: new TextDecoder('utf-16le') };
  if (first.length >= 2 && first[0] === 0xfe && first[1] === 0xff) return { enc: 'utf-16be', dec: new TextDecoder('utf-16be') };
  return { enc: 'utf-8', dec: new TextDecoder('utf-8') };
}
