// SMS Backup XML to Excel: from the records of src/sms-read.js to rows, and rows to an .xlsx workbook (sheets Messages,
// Calls, Conversations and Summary) or a CSV, written piece by piece as the records come (nothing waits in a big array).
// No DOM here: the page (its preview), the worker (src/sms-worker.js, the copy) and the Node tests use the same rows,
// so the preview shows what the copy holds.
// Dates: `date` is milliseconds since 1970 in UTC (the app maker's FAQ); a copy shows them in UTC or in the time zone
// of this device, and says which. Date cells are dates (a number with a date format); phone numbers and every text are
// text cells (a number keeps its + and zeros, a text starting with = stays words). No links, no formulas.
import { xlsxText, xlsxAttr, csvFormula } from './safe-out.js';
import { DIRECTION, CALL_TYPE, PRESENTATION, ME, people, keyOf, nameOf, msOf, fitCell, SmsError, SmsReader } from './sms-read.js';

// ---------- dates ----------
// tz: 'utc' or 'device'. Times are shown to the second (a date in ms is cut to its second, the same in the .xlsx and
// the CSV: Excel would show half a second as the next second where the text cuts it). The minutes to add to UTC for that date (a device's
// offset changes with summer time)
const sec = (ms) => Math.floor(ms / 1000) * 1000;
const shift = (ms, tz) => (tz === 'utc' ? 0 : -new Date(ms).getTimezoneOffset());
const pad = (n, w = 2) => String(n).padStart(w, '0');
// 'yyyy-mm-dd hh:mm:ss' of a date in that time zone, or '' when it is not one an Excel date cell shows (before
// 1900-03-01 or after 9999): the CSV, the preview and the .xlsx leave the same dates empty, and they are counted
// (showable(); the page and the Summary sheet say how many)
export function dateText(ms, tz) {
  if (excelDate(ms, tz) === null) return '';
  ms = sec(ms);
  const d = new Date(ms + shift(ms, tz) * 60000), y = d.getUTCFullYear();
  return `${pad(y, 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
// the Excel date number of that time (days since 1899-12-30, the 1900 date system), or null before 1900-03-01 or after 9999
export function excelDate(ms, tz) {
  if (!Number.isFinite(ms)) return null;
  ms = sec(ms);
  const v = (ms + shift(ms, tz) * 60000) / 86400000 + 25569;
  return v >= 61 && v < 2958466 ? v : null;
}
// a date (ms) that a copy shows in that time zone
export const showable = (ms, tz) => excelDate(ms, tz) !== null;
// the start of a day (y-m-d) in that time zone, in UTC milliseconds
export function dayStart(ymd, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) return NaN;
  const [y, mo, d] = [+m[1], +m[2] - 1, +m[3]];
  return tz === 'utc' ? Date.UTC(y, mo, d) : new Date(y, mo, d).getTime();
}
// the dates the From and To days cover in that time zone, [from, to) in UTC ms: To counts to the end of its day, which
// ends where the next calendar day starts (a day of 23 or 25 hours when summer time starts or ends: not 24 hours)
export function dayRange(from, to, tz) {
  let hi = Infinity;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(to || ''));
  if (m) { const [y, mo, d] = [+m[1], +m[2] - 1, +m[3] + 1]; hi = tz === 'utc' ? Date.UTC(y, mo, d) : new Date(y, mo, d).getTime(); }
  return [from ? dayStart(from, tz) : -Infinity, hi];
}
// "UTC" or the device's zone by name
export const zoneName = (tz) => (tz === 'utc' ? 'UTC' : `this device's time zone (${Intl.DateTimeFormat().resolvedOptions().timeZone || 'unnamed'})`);
const DATE = (ms) => ({ ms });           // a date cell
const isDate = (v) => v !== null && typeof v === 'object' && 'ms' in v;

// ---------- conversations ----------
// One entry per set of other people (src/sms-read.js keyOf): the numbers as first written, the first name found, and
// the counts. Calls are entries too (their number), so the filter by name or number finds them; the Conversations
// sheet lists the entries with messages.
export const CONVERSATIONS = 200000;
export class Conversations {
  constructor(limit = CONVERSATIONS) { this.limit = limit; this.byKey = new Map(); this.list = []; }
  // the entry of a record (made when new): { id, key, numbers, name, bot, … }
  of(rec) {
    const p = people(rec), key = keyOf(p.list);
    let e = this.byKey.get(key);
    if (!e) {
      if (this.list.length >= this.limit) throw new SmsError('too-many-conversations', { limit: this.limit });
      e = { id: this.list.length, key, numbers: p.list.slice(0, 50), more: Math.max(0, p.list.length - 50), name: '', bot: p.list.some((a) => /@bot\.rcs\.google\.com$/i.test(a)), messages: 0, received: 0, sent: 0, other: 0, calls: 0, first: NaN, last: NaN };
      this.byKey.set(key, e); this.list.push(e);
    }
    if (!e.name && rec.k !== 'call' && p.list.length === 1) e.name = nameOf(rec.name);
    if (!e.name && rec.k === 'call') e.name = nameOf(rec.name);
    if (!e.name && e.bot) e.name = nameOf(rec.name);
    return { e, p };
  }
  // tz: First and Last of the conversation are its earliest and latest dates a copy shows in that zone (a date before
  // 1900-03-01 or after 9999 is counted with the empty Date cell of its row, not made a First or Last); without tz any
  count(e, rec, tz = null) {
    if (rec.k === 'call') { e.calls++; return; }
    e.messages++;
    const c = dirClass(rec.dir);
    if (c === 1) e.received++; else if (c === 2) e.sent++; else e.other++;
    const ms = msOf(rec.date);
    if (Number.isFinite(ms) && (tz === null || showable(ms, tz))) { if (!(e.first <= ms)) e.first = ms; if (!(e.last >= ms)) e.last = ms; }
  }
}
// 1 received, 2 sent, 0 the others (draft, outbox, failed, queued, a value the maker's page does not name)
export const dirClass = (d) => (d === '1' ? 1 : d === '2' ? 2 : 0);
// what the Conversation column says: a business chat its name; one person the name, or the number; a group the numbers
export function labelOf(e) {
  if (!e.numbers.length) return '(no address)';
  if (e.bot && e.name) return e.name;
  if (e.numbers.length === 1) return e.name || e.numbers[0];
  return e.numbers.join(', ') + (e.more ? ` and ${e.more.toLocaleString('en-US')} more` : '');
}
// whether an entry is one the filter keeps: its name, its label or one of its numbers holds the text (letters in any
// case; spaces, - ( ) . left out of numbers on both sides)
export function matches(e, text) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return true;
  const tn = t.replace(/[\s\-().]/g, '');
  if (labelOf(e).toLowerCase().includes(t) || e.name.toLowerCase().includes(t)) return true;
  return !!tn && e.numbers.some((n) => n.toLowerCase().replace(/[\s\-().]/g, '').includes(tn));
}

// ---------- rows ----------
export const MESSAGE_HEAD = ['Date', 'Direction', 'Conversation', 'Name', 'Number', 'From', 'Message', 'Kind', 'Attachments', 'Attachment files'];
export const SENT_HEAD = 'Sent time';
export const CALL_HEAD = ['Date', 'Type', 'Name', 'Number', 'Duration (seconds)', 'Duration', 'Caller ID', 'File'];
export const CONVERSATION_HEAD = ['Conversation', 'Numbers', 'Name', 'Messages', 'Received', 'Sent', 'Other', 'First', 'Last'];
export const messageHead = (sentCol) => [...MESSAGE_HEAD, ...(sentCol ? [SENT_HEAD] : []), 'File'];
// a message's row; label: the Conversation column (labelOf of its entry); sentCol: with the Sent time column
export function messageRow(rec, { label, file, sentCol }) {
  const ms = msOf(rec.date), p = rec.k === 'call' ? null : people(rec);
  const c = dirClass(rec.dir);
  const from = c === 1 ? (rec.k === 'sms' ? rec.address || '' : p.from === ME ? 'Me' : p.from || '') : /^[2-6]$/.test(rec.dir || '') ? 'Me' : '';
  const files = rec.k === 'mms' ? rec.files : [];
  const row = [Number.isFinite(ms) ? DATE(ms) : '', DIRECTION[rec.dir] || rec.dir || '', label, nameOf(rec.name), rec.k === 'sms' ? rec.address || '' : fitCell(p.list.join(', ')), from,
    rec.body || '', rec.k === 'sms' ? 'SMS' : 'MMS', files.length, fitCell(files.map((f) => (f.name ? `${f.name} (${f.type || 'no type'})` : `(${f.type || 'no type'})`)).join('; '))];
  if (sentCol) { const s = msOf(rec.dateSent); row.push(s > 0 ? DATE(s) : ''); }
  row.push(file);
  return row;
}
const durationText = (s) => `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
// a call's row: the type and caller ID named as the maker's page names them, other values as written; the number as
// written (very old backups put -1, -2 or -3 there, which the maker's page does not match to a caller ID: kept)
export function callRow(rec, { file }) {
  const ms = msOf(rec.date), d = /^\d{1,12}$/.test(String(rec.duration || '').trim()) ? Number(String(rec.duration).trim()) : null;
  return [Number.isFinite(ms) ? DATE(ms) : '', CALL_TYPE[rec.type] || rec.type || '', nameOf(rec.name), rec.number || '', d === null ? rec.duration || '' : d, d === null ? '' : { dur: d }, PRESENTATION[rec.presentation] || rec.presentation || '', file];
}
export function conversationRow(e) {
  return [e.label || labelOf(e), fitCell(e.numbers.join(', ')), e.name, e.messages, e.received, e.sent, e.other, Number.isFinite(e.first) ? DATE(e.first) : '', Number.isFinite(e.last) ? DATE(e.last) : ''];
}
// a cell as text (the preview, the CSV)
export function cellText(v, tz) {
  if (v === null || v === undefined) return '';
  if (isDate(v)) return dateText(v.ms, tz);
  if (typeof v === 'object' && 'dur' in v) return durationText(v.dur);
  return String(v);
}
// the characters a row of this record may hold in a copy, roughly (for the totals checked before a copy is made)
export const rowChars = (rec) => 80 + String(rec.body || '').length + String(rec.address || rec.number || '').length + String(rec.name || '').length * 2 + (rec.files ? rec.files.reduce((a, f) => a + f.name.length + f.type.length + 4, 0) : 0);

// ---------- what is said about a file (the page and the Summary sheet) ----------
// [count, sentence ({n}, {mib}), said first (the copy leaves it out or shows it otherwise)]
export const FILE_NOTES = [
  ['truncated', 'the file ends part way, as a file cut off does: the records before the cut are in the copy, the rest is not', true],
  ['broken', 'the file stops being XML part way: the records before that point are in the copy, the rest of the file was not read', true],
  ['attachments', 'attachments: {n} ({mib} MiB of attachment data in the file); their names and types are in the copy, the pictures and videos are not', true],
  ['cut', 'values longer than the 32,767 characters of an Excel cell, cut there: {n}', true],
  ['oddDates', 'records whose date is not a number of milliseconds, with an empty Date cell: {n}', true],
  ['otherElements', 'elements other than sms, mms and call (or in a file of the other kind), left out: {n}', true],
  ['partsLeft', 'parts or addresses past 10,000 in one MMS, left out: {n}', true],
  ['longNames', 'attribute names longer than 256 bytes, skipped: {n}', true],
  ['halves', 'halves of an emoji or other character pair written alone (&#55357; without its other half), shown as �: {n}', true],
  ['badRefs', 'character references to no character (&#0; and the like), shown as �: {n}', true],
  ['badBytes', 'values with bytes that are not UTF-8, shown with �: {n}', true],
  ['unknownEntities', 'an & that does not start a reference XML knows (&amp; &lt; &gt; &quot; &apos; or &#…;), kept as written: {n}', false],
  ['unknownContact', 'names written as (Unknown) (a number not saved as a contact), left empty: {n}', false],
];
export const NOTE_COUNT = {
  truncated: (c) => c.truncated, broken: (c) => c.broken, attachments: (c) => c.attachments, cut: (c) => c.cut, oddDates: (c) => c.oddDates,
  otherElements: (c) => c.otherElements, partsLeft: (c) => c.partsLeft, longNames: (c) => c.longNames, halves: (c) => c.halves, badRefs: (c) => c.badRefs,
  badBytes: (c) => c.badBytes, unknownEntities: (c) => c.unknownEntities, unknownContact: (c) => c.unknownContact,
};
export const ENCODING_NOTE = 'the file says its encoding is {enc}; it was read as UTF-8';
// the sentences of one file read: counts (src/sms-read.js newCounts) and the encoding its declaration names;
// [{ text, first }] (first: the copy leaves it out or shows it otherwise)
export function fileNotes(counts, encoding = null) {
  const out = [];
  if (encoding) out.push({ text: ENCODING_NOTE.replace('{enc}', encoding), first: true });
  for (const [k, w, first] of FILE_NOTES) {
    const n = NOTE_COUNT[k](counts);
    if (n) out.push({ text: w.replace('{n}', n.toLocaleString('en-US')).replace('{mib}', (counts.attachmentBytes / 1048576).toLocaleString('en-US', { maximumFractionDigits: 1 })), first });
  }
  return out;
}

// what every copy says (the Summary sheet), and the page under the result
export const COPY_SAYS = [
  'This copy holds other people’s numbers, names and messages as they are in the backup: share it with care.',
  'Numbers written with and without a country code (+15551234567 and 5551234567) are different conversations here; they are not merged.',
  'Attachments (pictures, videos, audio) are not in this copy; their file names and types are, in the Attachment files column.',
];

// dates a copy cannot show (src/sms-sheet.js showable), said on the page after saving and in the Summary sheet
export const UNSHOWN = 'Date and Sent time cells left empty in this copy because their date is before 1900-03-01 or after the year 9999, which an Excel date cell cannot show: {n}';

// ---------- the Summary sheet ----------
// s: { files: [{ name, kind, counts, encoding, why }], tz, from, to, text, messages, calls }
export function summaryRows(s) {
  const rows = [['Time zone of the dates', zoneName(s.tz)],
    ['Dates from', s.from || 'the first'], ['Dates to', s.to || 'the last'],
    ['Only conversations whose name or number holds', s.text || '(any)'],
    ['Messages in this copy', s.messages], ['Calls in this copy', s.calls]];
  if (s.unshown) rows.push([UNSHOWN.replace('{n}', s.unshown.toLocaleString('en-US'))]);
  for (const x of COPY_SAYS) rows.push([x]);
  rows.push([''], ['File', 'Kind', 'SMS', 'MMS', 'Calls', 'Notes']);
  for (const f of s.files) {
    if (f.why) { rows.push([f.name, '', '', '', '', 'Not read: ' + f.why]); continue; }
    rows.push([f.name, f.kind === 'calls' ? 'Call log' : 'Messages', f.counts.sms, f.counts.mms, f.counts.calls, fileNotes(f.counts, f.encoding).map((x) => x.text).join('; ')]);
  }
  return rows;
}

// ---------- .xlsx, written as the rows come ----------
// Styles: 0 General (counts), 1 text (49), 2 text with wrapping, 3 bold text, 4 date and time, 5 duration ([h]:mm:ss)
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
export const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/><numFmt numFmtId="165" formatCode="[h]:mm:ss"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const WIDE = { __proto__: null, Date: 20, Direction: 10, Conversation: 26, Name: 20, Number: 18, From: 16, Message: 60, Kind: 6, Attachments: 12, 'Attachment files': 30, 'Sent time': 20, File: 24, Type: 10, 'Duration (seconds)': 10, Duration: 10, 'Caller ID': 11, Numbers: 30, Messages: 10, Received: 10, Sent: 10, Other: 8, First: 20, Last: 20 };
function cellXml(ref, v, tz, head) {
  if (v === '' || v === null || v === undefined) return '';
  if (!head && typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"><v>${v}</v></c>`;
  if (!head && isDate(v)) { const x = excelDate(v.ms, tz); return x === null ? '' : `<c r="${ref}" s="4"><v>${x}</v></c>`; }
  if (!head && typeof v === 'object' && 'dur' in v) return `<c r="${ref}" s="5"><v>${v.dur / 86400}</v></c>`;
  const s = String(v);
  return `<c r="${ref}" t="inlineStr" s="${head ? 3 : s.includes('\n') ? 2 : 1}"><is><t${/^\s|\s$/.test(s) ? ' xml:space="preserve"' : ''}>${xlsxText(s)}</t></is></c>`;
}
// new Workbook(fflate, tz): sheet(name, header) … row(cells) … then blob(). One sheet is open at a time; each sheet is
// a part of the ZIP compressed as it is written, in pieces of about 1 MiB of XML.
export class Workbook {
  constructor(fflate, tz) {
    this.f = fflate; this.tz = tz; this.enc = new TextEncoder(); this.chunks = []; this.failed = null; this.names = []; this.part = null;
    this.zip = new fflate.Zip((err, dat) => { if (err) this.failed = err; else this.chunks.push(dat); });
  }
  sheet(name, header, { pane = 'A2', xSplit = 0 } = {}) {
    this.close();
    const k = this.names.push(name);
    this.part = new this.f.ZipDeflate(`xl/worksheets/sheet${k}.xml`, { level: 6 }); this.zip.add(this.part);
    this.letters = header.map((h, i) => colName(i)); this.n = 0;
    const cols = header.map((h, i) => `<col min="${i + 1}" max="${i + 1}" width="${WIDE[h] || 14}" customWidth="1"/>`).join('');
    const view = xSplit ? `<pane xSplit="${xSplit}" ySplit="1" topLeftCell="${pane}" activePane="bottomRight" state="frozen"/>` : `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>`;
    this.xml = `${XML_HEAD}<worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0">${view}</sheetView></sheetViews><cols>${cols}</cols><sheetData>`;
    this.row(header, true);
  }
  row(cells, head = false) {
    const n = ++this.n;
    let s = `<row r="${n}">`;
    for (let i = 0; i < cells.length; i++) s += cellXml((this.letters[i] || colName(i)) + n, cells[i], this.tz, head);
    this.xml += s + '</row>';
    if (this.xml.length >= 1 << 20) { this.part.push(this.enc.encode(this.xml), false); this.xml = ''; if (this.failed) throw this.failed; }
  }
  close() {
    if (!this.part) return;
    this.part.push(this.enc.encode(this.xml + '</sheetData></worksheet>'), true); this.part = null; this.xml = '';
  }
  blob() {
    this.close();
    const statics = {
      '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/>${this.names.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${CT}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${CT}.styles+xml"/></Types>`,
      '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${this.names.map((s, i) => `<sheet name="${xlsxAttr(s)}" sheetId="${i + 1}" r:id="rId${i + 2}"/>`).join('')}</sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/>${this.names.map((s, i) => `<Relationship Id="rId${i + 2}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
      'xl/styles.xml': STYLES,
    };
    for (const [n, x] of Object.entries(statics)) { const f = new this.f.ZipDeflate(n, { level: 6 }); this.zip.add(f); f.push(this.enc.encode(x), true); }
    this.zip.end();
    if (this.failed) throw this.failed;
    return new Blob(this.chunks, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
}

// ---------- CSV, written as the rows come ----------
// UTF-8 with a byte order mark (so Excel reads other scripts right), CRLF after each row, dates as yyyy-mm-dd hh:mm:ss;
// formulas: the cells a spreadsheet may take as formulas (src/safe-out.js csvFormula), counted for the sentence after
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export class CsvFile {
  constructor(header, tz) { this.tz = tz; this.enc = new TextEncoder(); this.parts = [new Uint8Array([0xef, 0xbb, 0xbf])]; this.buf = ''; this.formulas = 0; this.row(header); }
  row(cells) {
    const s = cells.map((c) => cellText(c, this.tz));
    for (const v of s) if (v && csvFormula(v)) this.formulas++;
    this.buf += s.map(csvCell).join(',') + '\r\n';
    if (this.buf.length > 1 << 20) { this.parts.push(this.enc.encode(this.buf)); this.buf = ''; }
  }
  blob() { this.parts.push(this.enc.encode(this.buf)); this.buf = ''; return new Blob(this.parts, { type: 'text/csv;charset=utf-8' }); }
}

export const PIECE = 4 * 1048576;
const PREVIEW = 50;

// ---------- reading a file, writing a copy (the worker's two jobs; the Node tests call them the same way) ----------
// the bytes of a file to reader.push, piece by piece (an .xml.zip unpacked on the way); onBytes(done, total)
export async function stream(file, reader, onBytes, fflate) {
  const head = new Uint8Array(await file.slice(0, 30).arrayBuffer());
  const zip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
  if (!zip && head[0] === 0x50 && head[1] === 0x4b) throw new SmsError('zip-other');
  let feed = (b) => reader.push(b), finish = () => {};
  if (zip) {
    if (head[6] & 1) throw new SmsError('zip-password'); // general purpose flag bit 0: the entry is encrypted (APPNOTE 4.4.4)
    let first = null, failed = null;
    const un = new fflate.Unzip((f) => {
      if (first) return; // only the first entry: the backup itself
      first = f;
      f.ondata = (err, dat) => { if (err) { failed = err; return; } try { if (dat && dat.length) reader.push(dat); } catch (e) { failed = e; } };
      try { f.start(); } catch (e) { failed = new SmsError('zip-method'); }
    });
    un.register(fflate.UnzipInflate);
    feed = (b, last) => { un.push(b, last); if (failed) throw failed; };
    finish = () => { if (failed) throw failed; if (!first) throw new SmsError('zip-empty'); }; // (a ZIP cut part way: the reader finds its XML cut)
  }
  const total = file.size;
  for (let at = 0; at < total; at += PIECE) {
    const b = new Uint8Array(await file.slice(at, Math.min(total, at + PIECE)).arrayBuffer());
    feed(b, at + PIECE >= total);
    onBytes(Math.min(total, at + PIECE), total);
  }
  if (zip && !total) feed(new Uint8Array(0), true);
  finish();
}

// a growing typed array
class Grow { constructor(T) { this.T = T; this.a = new T(1024); this.n = 0; } push(v) { if (this.n === this.a.length) { const b = new this.T(this.a.length * 2); b.set(this.a); this.a = b; } this.a[this.n++] = v; } done() { return this.a.slice(0, this.n); } }

export async function readFile(f, tell, fflate) {
  if (!f.size) return { error: { code: 'empty' } };
  const date = new Grow(Float64Array), sent = new Grow(Float64Array), conv = new Grow(Int32Array), flags = new Grow(Uint8Array), chars = new Grow(Int32Array);
  const convs = new Conversations(), preview = { messages: [], calls: [] };
  let n = 0;
  const reader = new SmsReader({ onRecord: (r) => {
    const { e } = convs.of(r);
    convs.count(e, r);
    date.push(msOf(r.date)); sent.push(r.k !== 'call' && msOf(r.dateSent) > 0 ? msOf(r.dateSent) : NaN); conv.push(e.id); chars.push(rowChars(r));
    flags.push((r.k === 'sms' ? 0 : r.k === 'mms' ? 1 : 2) | (r.k === 'call' ? 0 : dirClass(r.dir) << 2) | (r.k !== 'call' && msOf(r.dateSent) > 0 ? 16 : 0));
    const list = r.k === 'call' ? preview.calls : preview.messages;
    if (list.length < PREVIEW) list.push(r);
    n++;
  } });
  try {
    await stream(f, reader, (done, total) => tell({ what: 'bytes', done, total, records: n }), fflate);
    const end = reader.end();
    return { root: end.root, counts: end.counts, encoding: end.encoding, n, date: date.done(), sent: sent.done(), conv: conv.done(), flags: flags.done(), chars: chars.done(), entries: convs.list.map(({ id, ...e }) => e), preview };
  } catch (e) {
    if (e instanceof SmsError) return { error: { code: e.code, ...e.info } };
    if (e instanceof RangeError) return { error: { code: 'memory' } };
    if (e && (e.name === 'NotReadableError' || e.name === 'NotFoundError')) return { error: { code: 'unreadable' } };
    if (e && typeof e.code === 'number' && /zip|inflate|deflate|data|compress/i.test(String(e.message))) return { error: { code: 'zip-broken' } }; // (fflate's errors)
    throw e;
  }
}

// the copy: { kind: 'save', out ('xlsx' | 'messages' | 'calls'), tz, files: [{ file, root, name }], keep: [Uint8Array]
// (per file, per record: 1 = in the copy), entries: [{ key, label, numbers, more, name, bot }] (the conversations the
// page put together), sentCol, total (rows to write), summary (src/sms-sheet.js summaryRows without the counts) }
export async function saveCopy(job, tell, fflate) {
  const { out, tz } = job, total = job.total;
  let rows = 0, bytes = 0, unshown = 0;
  const byKey = new Map(job.entries.map((e) => [e.key, { ...e, messages: 0, received: 0, sent: 0, other: 0, calls: 0, first: NaN, last: NaN }]));
  const convs = new Conversations(Infinity);
  convs.byKey = byKey; convs.list = [...byKey.values()];
  const book = out === 'xlsx' ? new Workbook(fflate, tz) : null;
  let csv = null;
  const plan = [];
  for (const kind of ['smses', 'calls']) {
    if ((out === 'messages' && kind !== 'smses') || (out === 'calls' && kind !== 'calls')) continue;
    const files = job.files.map((f, i) => ({ ...f, i })).filter((f) => f.root === kind && job.keep[f.i].some((x) => x));
    if (files.length) plan.push([kind, files]);
  }
  const allBytes = plan.reduce((a, [, files]) => a + files.reduce((x, f) => x + f.file.size, 0), 0);
  const say = () => tell({ what: 'save', bytes, allBytes, rows, total });
  say();
  for (const [kind, files] of plan) {
    const head = kind === 'smses' ? messageHead(job.sentCol) : CALL_HEAD;
    if (book) book.sheet(kind === 'smses' ? 'Messages' : 'Calls', head, { xSplit: 1, pane: 'B2' });
    else csv = new CsvFile(head, tz);
    for (const f of files) {
      const keep = job.keep[f.i], before = bytes;
      let k = 0;
      const reader = new SmsReader({ onRecord: (r) => {
        const at = k++;
        if (at >= keep.length) throw new SmsError('changed');
        if (!keep[at]) return;
        const { e } = convs.of(r);
        convs.count(e, r, tz);
        const cells = r.k === 'call' ? callRow(r, { file: f.name }) : messageRow(r, { label: e.label || labelOf(e), file: f.name, sentCol: job.sentCol });
        for (const v of cells) if (isDate(v) && !showable(v.ms, tz)) unshown++;
        if (book) book.row(cells); else csv.row(cells);
        rows++;
      } });
      await stream(f.file, reader, (done) => { bytes = before + done; say(); }, fflate);
      reader.end();
      if (k !== keep.length) throw new SmsError('changed');
    }
  }
  if (!book) return { blob: csv ? csv.blob() : new Blob([]), rows, formulas: csv ? csv.formulas : 0, unshown };
  const talks = convs.list.filter((e) => e.messages);
  if (talks.length) {
    book.sheet('Conversations', CONVERSATION_HEAD, { xSplit: 1, pane: 'B2' });
    for (const e of talks.sort((a, b) => b.messages - a.messages || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) { const cells = conversationRow(e); for (const v of cells) if (isDate(v) && !showable(v.ms, tz)) unshown++; book.row(cells); }
  }
  const sum = summaryRows({ ...job.summary, tz, unshown });
  book.sheet('Summary', sum[0]);
  for (const r of sum.slice(1)) book.row(r);
  return { blob: book.blob(), rows, formulas: 0, unshown };
}
