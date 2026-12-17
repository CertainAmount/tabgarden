// WhatsApp Chat to Excel: reading a chosen file (a .txt, or the .txt inside a .zip) in pieces, the rows of the table,
// and the .xlsx (sheets Messages and Summary) or CSV written as the rows come. No DOM: the page (its preview), the worker
// (src/wa-chat-worker.js) and the Node tests use the same rows, so the preview shows what the copy holds.
// Dates and times are written as the file shows them: the file holds no time zone, so none is added or taken away. Date
// cells are dates (a number with a date format), Time cells times (a part of a day with a time format); every text is a
// text cell (a message starting with = stays words). No links, no formulas.
import { xlsxText, xlsxAttr, csvFormula } from './safe-out.js';
import { readZip, fileSource, ZipError } from './zip-names.js';
import { LIMITS, ChatError, Lines, FormCount, ChatReader, OrderStats, orderOf, ymdOf, serialOf, dateText, timeText, hasSeconds, decoderFor, MEDIA_OMITTED } from './wa-chat-read.js';

export const PIECE = 4 * 1048576;  // bytes of the file read at a time
const ZPIECE = 65536;              // compressed bytes of a .zip entry unpacked at a time (so one piece unpacks to little)
export const PREVIEW = 50;

// ---------- the text of a file ----------
// The .txt a file is, or the one in it when it is a .zip (the only .txt in it; of several, _chat.txt in any folder and
// any case, which is the name an iPhone export gives it, or else the largest;
// files in __MACOSX/ and names starting ._ are not counted); the other files of a .zip are named, not read.
// Returns { size (bytes to read), zip: null | { entry, txts: [names of the other .txt], others (count), names (the first
// LIMITS.zipNames other names) }, each(onText, onBytes) } where each() reads it once, from the start, as text.
export async function source(file, fflate) {
  if (!file.size) throw new ChatError('empty');
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const zip = head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5) && (head[3] === 4 || head[3] === 6);
  if (!zip) {
    if (file.size > LIMITS.fileBytes) throw new ChatError('too-big', { limit: LIMITS.fileBytes });
    return { size: file.size, zip: null, each: (onText, onBytes) => readText(file, 0, file.size, null, onText, onBytes) };
  }
  if (!fflate) throw new ChatError('engine');
  let z;
  try { z = await readZip(fileSource(file)); } catch (e) { if (e instanceof ZipError) throw new ChatError('zip-broken'); throw e; }
  const dec = new TextDecoder('utf-8');
  const named = z.entries.map((e) => ({ e, name: dec.decode(e.raw) })).filter((x) => !/(^|\/)__MACOSX\//.test(x.name) && !/(^|\/)\._/.test(x.name) && !/\/$/.test(x.name));
  const txts = named.filter((x) => /\.txt$/i.test(x.name)).sort((a, b) => b.e.usize - a.e.usize);
  if (!txts.length) throw new ChatError('zip-no-text', { files: named.length });
  const pick = txts.find((x) => /(^|\/)_chat\.txt$/i.test(x.name)) || txts[0], e = pick.e;
  if (e.flags & 1) throw new ChatError('zip-password');
  if (e.method !== 0 && e.method !== 8) throw new ChatError('zip-method');
  if (e.usize > LIMITS.fileBytes) throw new ChatError('too-big', { limit: LIMITS.fileBytes });
  const others = named.filter((x) => x !== pick);
  return { size: e.csize, zip: { entry: pick.name, txts: txts.filter((x) => x !== pick).map((x) => x.name), others: others.length, names: others.slice(0, LIMITS.zipNames).map((x) => x.name) },
    each: (onText, onBytes) => readText(file, e.dataStart, e.csize, e.method === 8 ? fflate : null, onText, onBytes) };
}
// the bytes from..from+size of the file, unpacked when inflate is given (fflate), decoded, to onText(text) in pieces;
// onBytes(done) after each piece (bytes of the file)
async function readText(file, from, size, inflate, onText, onBytes) {
  let dec = null, out = 0;
  const give = (b, last) => {
    if (!dec && b.length) dec = decoderFor(b).dec;
    if (dec) { const t = dec.decode(b, { stream: !last }); if (t) onText(t); }
  };
  let inf = null, failed = null;
  if (inflate) {
    inf = new inflate.Inflate((dat, final) => {
      out += dat.length;
      if (out > LIMITS.fileBytes) { failed = new ChatError('too-big', { limit: LIMITS.fileBytes }); return; }
      try { give(dat, final); } catch (err) { failed = err; }
    });
  }
  const step = inflate ? ZPIECE * 64 : PIECE;
  for (let at = 0; at < size; at += step) {
    const b = new Uint8Array(await file.slice(from + at, from + Math.min(size, at + step)).arrayBuffer());
    const last = at + step >= size;
    if (inf) {
      try { for (let k = 0; k < b.length; k += ZPIECE) { inf.push(b.subarray(k, Math.min(b.length, k + ZPIECE)), last && k + ZPIECE >= b.length); if (failed) throw failed; } } catch (err) {
        if (err instanceof ChatError) throw err;
        throw new ChatError('zip-broken');
      }
    } else give(b, last);
    onBytes(Math.min(size, at + step));
  }
  if (inf && !size) inf.push(new Uint8Array(0), true);
  if (failed) throw failed;
  if (dec && !inflate && !size) give(new Uint8Array(0), true);
}

// ---------- reading: the form, then the messages ----------
// flags of a message: 1 no sender, 2 an attachment named, 4 media not included, 8 cut
const growing = (T) => { let a = new T(1024), n = 0; return { push(v) { if (n === a.length) { const b = new T(a.length * 2); b.set(a); a = b; } a[n++] = v; }, done: () => a.slice(0, n) }; };
// readFile(file, tell, fflate): { name, key, forms: [[key, count, first line]], n, f1, f2, f3, secs, sender, flags, line,
// chars, senders: [names], perSender: [counts], counts, stats, order, preview: [message], enc, zip } or { error: { code, … } }.
// tell({ what: 'bytes', done, total, messages }): the file is read twice (the first time for its form), so total is
// twice the bytes read and done goes from 0 to it.
export async function readFile(file, tell = null, fflate = null) {
  const say = tell || (() => {});
  try {
    const src = await source(file, fflate);
    const total = src.size * 2;
    // first: the form
    const fc = new FormCount();
    const lines1 = new Lines((s) => fc.line(s));
    await src.each((t) => lines1.push(t), (done) => say({ what: 'bytes', done, total, messages: 0 }));
    lines1.end();
    const best = fc.form();
    if (!best) return { error: { code: 'not-chat', lines: fc.lines } };
    if (best.n > LIMITS.messages) return { error: { code: 'too-many-messages', limit: LIMITS.messages } }; // (before the messages are read)
    const key = best.key;
    // then: the messages
    const f1 = growing(Uint8Array), f2 = growing(Uint8Array), f3 = growing(Uint16Array), secs = growing(Int32Array), sender = growing(Int32Array), flags = growing(Uint8Array), line = growing(Int32Array), chars = growing(Int32Array);
    const ids = new Map(), names = [], per = [];
    const stats = new OrderStats(key), preview = [];
    const reader = new ChatReader(key, { keep: (i) => i < PREVIEW, onMessage: (m) => {
      let id = -1;
      if (m.sender !== null) {
        id = ids.get(m.sender);
        if (id === undefined) {
          if (names.length >= LIMITS.senders) throw new ChatError('too-many-senders', { limit: LIMITS.senders });
          id = names.length; ids.set(m.sender, id); names.push(m.sender); per.push(0);
        }
        per[id]++;
      }
      f1.push(m.f1); f2.push(m.f2); f3.push(m.f3); secs.push(m.secs); sender.push(id); line.push(m.line); chars.push(m.chars);
      flags.push((m.system ? 1 : 0) | (m.attachment && m.attachment !== MEDIA_OMITTED ? 2 : 0) | (m.attachment === MEDIA_OMITTED ? 4 : 0) | (m.cut ? 8 : 0));
      stats.add(m);
      if (preview.length < PREVIEW) preview.push(m);
    } });
    let n = 0;
    const lines2 = new Lines((s, k, over) => reader.line(s, k, over));
    // U+FFFD (the replacement character) in the decoded text: bytes not valid in the file's encoding, or that character
    // itself in the file (the two are not told apart)
    let replaced = 0;
    const fffd = (t) => { for (let i = t.indexOf('\ufffd'); i >= 0; i = t.indexOf('\ufffd', i + 1)) replaced++; };
    await src.each((t) => { fffd(t); lines2.push(t); }, (done) => say({ what: 'bytes', done: src.size + done, total, messages: (n = reader.counts.messages) }));
    lines2.end();
    const counts = reader.end();
    counts.replaced = replaced;
    return { key, forms: [...fc.forms].map(([k, f]) => [k, f.n, f.line]).sort((a, b) => b[1] - a[1]), n: counts.messages, f1: f1.done(), f2: f2.done(), f3: f3.done(), secs: secs.done(), sender: sender.done(), flags: flags.done(), line: line.done(), chars: chars.done(),
      senders: names, perSender: per, counts, stats: stats.json(), order: orderOf(key, stats.json()), preview, zip: src.zip, lines: fc.lines, readMessages: n };
  } catch (e) {
    if (e instanceof ChatError) return { error: { code: e.code, ...e.info } };
    if (e instanceof RangeError) return { error: { code: 'memory' } };
    if (e && (e.name === 'NotReadableError' || e.name === 'NotFoundError')) return { error: { code: 'unreadable' } };
    throw e;
  }
}

// ---------- rows ----------
export const HEAD = ['Date', 'Time', 'Sender', 'Message', 'Kind', 'Attachment', 'Line'];
// a message's row in the order chosen: the Date a date cell ({ day }) or empty when the numbers are no calendar date in
// that order (or no order is chosen yet), the Time a time cell ({ secs })
export function rowOf(m, key, order) {
  const ymd = order ? ymdOf(m.f1, m.f2, m.f3, order, key) : null;
  return [ymd ? { day: serialOf(...ymd), ymd } : '', { secs: m.secs, sec: hasSeconds(key) }, m.sender === null ? '' : m.sender, m.text, m.system ? 'no sender' : 'message', m.attachment, m.line];
}
export function cellText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object' && 'day' in v) return dateText(v.ymd);
  if (typeof v === 'object' && 'secs' in v) return timeText(v.secs, v.sec);
  return String(v);
}

// ---------- .xlsx, written as the rows come ----------
// Styles: 0 General, 1 text (49), 2 text with wrapping, 3 bold text, 4 date (yyyy-mm-dd), 5 time with seconds, 6 time
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><numFmts count="3"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="hh:mm:ss"/><numFmt numFmtId="166" formatCode="hh:mm"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const WIDE = { Date: 12, Time: 10, Sender: 22, Message: 70, Kind: 11, Attachment: 30, Line: 9 };
function cellXml(ref, v, head) {
  if (v === '' || v === null || v === undefined) return '';
  if (!head && typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"><v>${v}</v></c>`;
  if (!head && typeof v === 'object' && 'day' in v) return `<c r="${ref}" s="4"><v>${v.day}</v></c>`;
  if (!head && typeof v === 'object' && 'secs' in v) return `<c r="${ref}" s="${v.sec ? 5 : 6}"><v>${v.secs / 86400}</v></c>`;
  const s = String(v);
  return `<c r="${ref}" t="inlineStr" s="${head ? 3 : s.includes('\n') ? 2 : 1}"><is><t${/^\s|\s$/.test(s) ? ' xml:space="preserve"' : ''}>${xlsxText(s)}</t></is></c>`;
}
// new Book(fflate): sheet(name, header) … row(cells) … then blob(). One sheet is open at a time, each a part of the ZIP
// compressed as it is written, in pieces of about 1 MiB of XML.
export class Book {
  constructor(fflate) {
    this.f = fflate; this.enc = new TextEncoder(); this.chunks = []; this.failed = null; this.names = []; this.part = null;
    this.zip = new fflate.Zip((err, dat) => { if (err) this.failed = err; else this.chunks.push(dat); });
  }
  sheet(name, header, frozen = true) {
    this.close();
    const k = this.names.push(name);
    this.part = new this.f.ZipDeflate(`xl/worksheets/sheet${k}.xml`, { level: 6 }); this.zip.add(this.part);
    this.n = 0;
    // (own keys only: a header may be a file's text, such as a .bib field named __proto__)
    const cols = header.map((h, i) => `<col min="${i + 1}" max="${i + 1}" width="${(Object.prototype.hasOwnProperty.call(WIDE, h) && WIDE[h]) || 18}" customWidth="1"/>`).join('');
    const view = frozen ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : '';
    this.xml = `${XML_HEAD}<worksheet xmlns="${NS}">${view}<cols>${cols}</cols><sheetData>`;
    this.row(header, true);
  }
  row(cells, head = false) {
    const n = ++this.n;
    let s = `<row r="${n}">`;
    for (let i = 0; i < cells.length; i++) s += cellXml(colName(i) + n, cells[i], head);
    this.xml += s + '</row>';
    if (this.xml.length >= 1 << 20) { this.part.push(this.enc.encode(this.xml), false); this.xml = ''; if (this.failed) throw this.failed; }
  }
  close() { if (!this.part) return; this.part.push(this.enc.encode(this.xml + '</sheetData></worksheet>'), true); this.part = null; this.xml = ''; }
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
// UTF-8 with a byte order mark, CRLF after each row, dates yyyy-mm-dd, times hh:mm(:ss); formulas: the cells a
// spreadsheet may take as formulas (src/safe-out.js csvFormula), counted for the sentence after saving
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export class Csv {
  constructor(header) { this.enc = new TextEncoder(); this.parts = [new Uint8Array([0xef, 0xbb, 0xbf])]; this.buf = ''; this.formulas = 0; this.row(header, true); }
  row(cells, head = false) {
    const s = cells.map(cellText);
    if (!head) for (const v of s) if (v && csvFormula(v)) this.formulas++;
    this.buf += s.map(csvCell).join(',') + '\r\n';
    if (this.buf.length > 1 << 20) { this.parts.push(this.enc.encode(this.buf)); this.buf = ''; }
  }
  blob() { this.parts.push(this.enc.encode(this.buf)); this.buf = ''; return new Blob(this.parts, { type: 'text/csv;charset=utf-8' }); }
}

// ---------- what is said about a file (the page and the Summary sheet) ----------
// [count, sentence with {n}, said first (the copy leaves it out or shows it otherwise)]
export const FILE_NOTES = [
  ['replaced', 'Characters shown as “\ufffd” because the bytes are not valid UTF-8 (or UTF-16), or because the file holds that character itself: {n}. A chat saved in another encoding, such as Windows-1252, gives these', true],
  ['loose', 'Lines with text before the first message, which belong to no message and are not rows of the table: {n}', true],
  ['cut', 'Messages longer than the 32,767 characters of an Excel cell, cut there: {n}', true],
  ['longLines', 'Lines longer than 65,536 characters, of which the rest was not read: {n}', true],
  ['otherForm', 'Lines that start with a date and time in another form, read as part of the message before them (such as a message pasted into another): {n}', false],
  ['longNames', 'Lines whose text before “: ” is longer than 100 characters, read as lines without a sender: {n}', false],
  ['attachments', 'Messages that name an attached file, its name put in the Attachment column: {n}', false],
  ['omitted', 'Messages that say the media was not included in the export (“<Media omitted>”), marked in the Attachment column: {n}', false],
];
export const NOTE_COUNT = { replaced: (c) => c.replaced, loose: (c) => c.loose, cut: (c) => c.cut, longLines: (c) => c.longLines, otherForm: (c) => c.otherForm, longNames: (c) => c.longNames, attachments: (c) => c.attachments, omitted: (c) => c.omitted };
export function fileNotes(counts) {
  const out = [];
  for (const [k, w, first] of FILE_NOTES) { const n = NOTE_COUNT[k](counts); if (n) out.push({ text: w.replace('{n}', n.toLocaleString('en-US')), first }); }
  return out;
}
export const ORDER_WORDS = { dmy: 'day first, then month (31/12)', mdy: 'month first, then day (12/31)', ymd: 'year, month, day' };
export const WHY_WORDS = {
  'year-first': 'the year comes first, so the date reads year, month, day',
  'day-over-12': 'some first numbers are over 12, so the first number is the day',
  'month-day': 'some second numbers are over 12, so the second number is the day',
  both: 'every date in this file reads either way, so the order was chosen on the page',
  neither: 'neither order gives a calendar date for every message, so the order was chosen on the page',
};
// what every copy says (the Summary sheet), and the page after saving
export const COPY_SAYS = [
  'Dates and times are as the file writes them; the file holds no time zone.',
  'The Sender column is the name or number the file writes before “: ”; a line pasted inside a message in the same form as the file’s own lines becomes a message of its own.',
  'This copy holds other people’s names and messages: share it with care.',
];
// s: { file, key, formWords, order, why, read (readFile's answer without the arrays), first, last, invalid }
export function summaryRows(s) {
  const r = s.read, rows = [['File', s.file]];
  if (r.zip) rows.push(['Read from the .zip', r.zip.entry]);
  rows.push(['Form of the lines', s.formWords], ['Day and month', `${ORDER_WORDS[s.order]}: ${s.why}`],
    ['Messages', r.n], ['Lines without a sender', r.counts.system], ['Senders', r.senders.length],
    ['First date', s.first || ''], ['Last date', s.last || '']);
  if (s.invalid) rows.push([`Messages whose date is no calendar date in this order, with an empty Date cell: ${s.invalid.toLocaleString('en-US')}`]);
  for (const x of fileNotes(r.counts)) rows.push([x.text]);
  for (const x of COPY_SAYS) rows.push([x]);
  rows.push([''], ['Sender', 'Messages']);
  r.senders.map((name, i) => [name, r.perSender[i]]).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).forEach((x) => rows.push(x));
  if (r.counts.loose) {
    rows.push([''], ['Line', `Lines before the first message (the first ${Math.min(r.counts.loose, LIMITS.loose)} of ${r.counts.loose.toLocaleString('en-US')})`]);
    for (const [k, t] of r.counts.looseLines) rows.push([k, t]);
  }
  if (r.zip && (r.zip.others || r.zip.txts.length)) {
    rows.push([''], [`Other files in the .zip, not read (${r.zip.others.toLocaleString('en-US')}${r.zip.others > r.zip.names.length ? `, the first ${r.zip.names.length.toLocaleString('en-US')} named` : ''})`]);
    for (const n of r.zip.names) rows.push([n]);
  }
  return rows;
}

// ---------- the copy ----------
// { kind: 'save', file, key, order, out ('xlsx' | 'csv'), n (the messages read before), summary (summaryRows' s
// without the arrays) }: reads the file again and writes each message as it comes; tell({ what: 'save', done, total,
// rows }). Answers { blob, rows, formulas, invalid } or { error: { code } } ('changed': the file is not what it was).
export async function saveCopy(job, tell = null, fflate = null) {
  const say = tell || (() => {});
  const { key, order, out, n } = job;
  const src = await source(job.file, fflate);
  const book = out === 'xlsx' ? new Book(fflate) : null, csv = out === 'xlsx' ? null : new Csv(HEAD);
  if (book) book.sheet('Messages', HEAD);
  let rows = 0, invalid = 0;
  const reader = new ChatReader(key, { onMessage: (m) => {
    if (rows >= n) throw new ChatError('changed');
    const cells = rowOf(m, key, order);
    if (cells[0] === '') invalid++;
    if (book) book.row(cells); else csv.row(cells);
    rows++;
  } });
  const lines = new Lines((s, k, over) => reader.line(s, k, over));
  say({ what: 'save', done: 0, total: src.size, rows: 0 });
  await src.each((t) => lines.push(t), (done) => say({ what: 'save', done, total: src.size, rows }));
  lines.end(); reader.end();
  if (rows !== n) throw new ChatError('changed');
  if (!book) return { blob: csv.blob(), rows, formulas: csv.formulas, invalid };
  const sum = summaryRows({ ...job.summary, invalid });
  book.sheet('Summary', ['What', 'Value'], false);
  for (const r of sum) book.row(r);
  return { blob: book.blob(), rows, formulas: 0, invalid };
}
