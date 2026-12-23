// Excel to VCF: reads a contact table (.xlsx, .xlsm and .xls through the sheet-read engine, a copy of
// bets/webtools/engines/sheet-read/src in src/sheet-read/; .csv, .tsv and .txt through Fix CSV for Excel's encoding
// guess and CSV reader, src/text-encoding.js and src/csv-read.js), guesses which column holds what, and turns each row into a contact for
// src/vcard-write.js. No DOM here: the page (src/tools/excel-to-vcf.js) and the Node tests (tests/excel-to-vcf.mjs) use it.
//
// Every pattern below runs on a value only after its length has been checked (at most SHORT characters), so the time
// spent on a cell grows with its length at most linearly, whatever it holds (tests/excel-to-vcf.mjs "hostile cells").
// Nothing is invented: a phone number is written as the cell holds it, or as its stored number in full; the one change
// offered (a 0 before a 10-digit number that starts with 10) is made only when chosen on the page.

import { CsvParser, CsvError, guessDelimiter, markupOf } from './csv-read.js';
import { decoderFor, detect, readBytes } from './text-encoding.js';
export { setDecoderFactory } from './text-encoding.js'; // for the Node tests, whose euc-kr decoder does not know the CP949 extension

export class SheetError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; this.info = info; }
}
export const MAX_BYTES = 100 * 1048576; // larger files are refused before they are read
export const MAX_ROWS = 100000; // rows read from one sheet besides a row of column names; more is refused with a sentence
export const MAX_COLS = 256; // columns offered for matching
const CHUNK = 4 << 20;
const SHORT = 64; // the longest value that is tested against a pattern (phone forms, dates, header words)

// ---------- fields ----------
// The choices of the page, in its order. Each column goes to one of them; several columns may go to the same one.
export const FIELDS = ['ignore', 'fn', 'given', 'middle', 'family', 'prefix', 'suffix', 'nickname', 'org', 'dept', 'title',
  'cell', 'home', 'work', 'phone', 'fax', 'email', 'adr', 'adrHome', 'adrWork', 'street', 'city', 'region', 'code', 'country', 'kind', 'bday', 'url', 'note'];
export const PHONE = new Set(['cell', 'home', 'work', 'phone', 'fax']);
const PARTS = new Set(['street', 'city', 'region', 'code', 'country']);
const NAME = new Set(['fn', 'given', 'middle', 'family', 'prefix', 'suffix']);

// Header words, compared after taking out everything but letters (Latin and Hangul): "E-mail 2 Address" is
// "emailaddress", "Phone 1 - Value" is "phonevalue", "휴대폰 번호" is "휴대폰번호". Sources of the names: the Outlook
// sample CSV (src/vcard.js OUTLOOK), the columns VCF to Excel writes (src/vcard.js standardTable), and common words.
const WORDS = {
  fn: ['name', 'fullname', 'displayname', 'contactname', 'contact', 'fileas', '이름', '성명', '성함', '이름전체', '표시이름', '고객명', '회원명'],
  given: ['firstname', 'givenname', 'first', 'given', 'forename'],
  middle: ['middlename', 'additionalname', 'middle'],
  family: ['lastname', 'surname', 'familyname', 'last', 'family', '성'],
  prefix: ['prefix', 'nameprefix', 'honorificprefix', '호칭'],
  suffix: ['suffix', 'namesuffix', 'honorificsuffix'],
  nickname: ['nickname', '별명', '닉네임', '애칭'],
  org: ['company', 'organization', 'organisation', 'organizationname', 'org', 'companyname', '회사', '회사명', '소속', '직장', '기관', '기관명', '단체', '업체', '업체명', '상호'],
  dept: ['department', 'organizationdepartment', 'dept', '부서', '부서명', '팀'],
  title: ['jobtitle', 'title', 'position', 'organizationtitle', 'role', '직함', '직책', '직위', '직급'],
  cell: ['mobile', 'mobilephone', 'cell', 'cellphone', 'mobilenumber', 'cellular', 'handphone', 'hp', '휴대폰', '휴대전화', '핸드폰', '휴대폰번호', '휴대전화번호', '핸드폰번호', '휴대번호', '모바일'],
  home: ['homephone', '집전화', '자택전화', '집전화번호', '자택전화번호'],
  work: ['businessphone', 'workphone', 'officephone', 'companymainphone', '회사전화', '직장전화', '사무실전화', '회사전화번호', '직장전화번호', '사무실번호'],
  phone: ['phone', 'phonenumber', 'telephone', 'tel', 'otherphone', 'primaryphone', 'phonevalue', 'telephonenumber', '전화', '전화번호', '연락처', '번호'],
  fax: ['fax', 'businessfax', 'homefax', 'otherfax', 'faxnumber', '팩스', '팩스번호'],
  email: ['email', 'emailaddress', 'mail', 'emailvalue', 'mailaddress', 'emails', '이메일', '메일', '전자우편', '이메일주소', '메일주소'],
  adr: ['address', 'fulladdress', 'postaladdress', 'addressformatted', 'mailingaddress', 'otheraddress', '주소', '우편주소'],
  adrHome: ['homeaddress', '집주소', '자택주소'],
  adrWork: ['businessaddress', 'workaddress', 'officeaddress', '회사주소', '직장주소'],
  street: ['street', 'streetaddress', 'homestreet', 'businessstreet', 'otherstreet', 'addressstreet', 'addressline'],
  city: ['city', 'homecity', 'businesscity', 'othercity', 'addresscity', 'locality', 'town', '도시'],
  region: ['state', 'region', 'province', 'homestate', 'businessstate', 'otherstate', 'addressregion', '시도'],
  code: ['zip', 'zipcode', 'postalcode', 'postcode', 'homepostalcode', 'businesspostalcode', 'otherpostalcode', 'addresspostalcode', '우편번호'],
  country: ['country', 'countryregion', 'homecountryregion', 'businesscountryregion', 'othercountryregion', 'addresscountry', '국가', '나라'],
  kind: ['phonetype', 'emailtype', 'addresstype', 'type', 'phonelabel', 'emaillabel'],
  bday: ['birthday', 'birthdate', 'dateofbirth', 'dob', 'bday', '생일', '생년월일'],
  url: ['website', 'webpage', 'url', 'homepage', 'web', 'websitevalue', '웹사이트', '홈페이지'],
  note: ['notes', 'note', 'memo', 'comments', 'comment', '메모', '비고', '노트', '참고'],
};
const WORD = new Map(); for (const [f, list] of Object.entries(WORDS)) for (const w of list) WORD.set(w, f);
// letters only (Latin, Hangul); a header longer than SHORT is not a header word
export const norm = (s) => (s.length > SHORT ? '' : s.toLowerCase().replace(/[^a-z가-힣]/g, ''));
// letters and digits, for pairing a Type column with its value or an address's parts ("Address 1 street" -> "address1")
const keyOf = (s) => (s.length > SHORT ? '' : s.toLowerCase().replace(/[^a-z0-9가-힣]/g, '').replace(/streetaddress|street|city|state|region|province|postalcode|zipcode|zip|postcode|countryregion|country|locality|town|type|value|label|우편번호|도시|국가|나라/g, ''));
const adrTypeOf = (key) => (/home|집|자택/.test(key) ? 'home' : /business|work|office|회사|직장/.test(key) ? 'work' : '');

// ---------- cells ----------
// A cell as the page uses it: { t, v, w, z?, f? } from sheet-read, or { t: 's', v } from a CSV.
export const cellText = (c) => {
  if (!c) return '';
  if (c.t === 'e') return '';
  if (c.t === 's') return String(c.v ?? '').trim();
  return String(c.w ?? c.v ?? '').trim();
};
const looksEmail = (s) => s.length <= 254 && s.indexOf('@') > 0 && s.indexOf(' ') < 0;
const looksPhone = (c) => {
  if (c && c.t === 'n') return Number.isInteger(c.v) && Math.abs(c.v) >= 1e6 && Math.abs(c.v) < 1e15;
  const s = cellText(c);
  if (s.length < 7 || s.length > 40) return false;
  let digits = 0;
  for (const ch of s) { if (ch >= '0' && ch <= '9') digits++; else if (!' +-(). /'.includes(ch)) return false; }
  return digits >= 7;
};

// ---------- reading the file ----------
// What a file is, from its first bytes: 'book' (ZIP or OLE2 compound file: .xlsx, .xls), else 'text'.
export async function sniff(blob) {
  const b = await readBytes(blob, 0, 8);
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5 || b[2] === 7)) return 'book';
  if (b.length >= 8 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) return 'book';
  return 'text';
}

// Opens a file: { kind: 'book' | 'csv', sheets: [{ name, state }], load(i) -> { rows, merges, notes, error } }.
// sheetRead: the engine module (the page fetches it when a workbook is chosen). Throws SheetError.
export async function openTable(blob, { sheetRead, name = '' } = {}) {
  if (!blob.size) throw new SheetError('empty');
  if (blob.size > MAX_BYTES) throw new SheetError('big', { limit: MAX_BYTES });
  if (await sniff(blob) === 'book') {
    if (!sheetRead) throw new SheetError('engine');
    const doc = await sheetRead.open(blob);
    if (doc.error) throw new SheetError('book', { error: doc.error, detail: doc.detail });
    const sheets = doc.sheets.map((s, i) => ({ name: s.name, state: s.state, kind: s.kind, index: i })).filter((s) => s.kind === 'worksheet');
    if (!sheets.length) throw new SheetError('noSheets');
    return {
      kind: 'book', format: doc.format, sheets, date1904: doc.date1904, notes: doc.notes,
      async load(i) {
        const it = sheetRead.rows(doc, sheets[i].index);
        const rows = [];
        let over = false;
        for await (const r of it) { if (rows.length > MAX_ROWS) { over = true; break; } rows.push(r); }
        if (over) throw new SheetError('rows', { limit: MAX_ROWS });
        return { rows, merges: it.info.merges || [], notes: it.info.notes || [], error: it.info.error };
      },
    };
  }
  if (/\.(xlsx|xlsm|xls)$/i.test(name)) throw new SheetError('notBook'); // an Excel name on bytes that are not a workbook
  let found;
  try { found = await detect(blob); } catch (e) { if (e instanceof CsvError) throw new SheetError(e.code === 'empty' ? 'empty' : 'notTable', { kind: e.code }); throw e; }
  const rows = await readCsv(blob, found.encoding, name);
  return { kind: 'csv', encoding: found.encoding, how: found.how, other: found.other || found.doubt || null, quotes: rows.quotes, sep: rows.sep, delimiter: rows.delimiter, sheets: [{ name: '', state: 'visible', index: 0 }], async load() { return { rows: rows.rows, merges: [], notes: rows.notes, error: null }; } };
}

// The whole CSV in one encoding, as rows of text cells; at most MAX_ROWS rows.
async function readCsv(blob, encoding, name) {
  const dec = decoderFor(encoding);
  const first = dec.decode(await readBytes(blob, 0, Math.min(blob.size, 1 << 20)), { stream: true });
  if (markupOf(first)) throw new SheetError('notTable', { kind: 'markup' }); // a web page or XML under a .csv name
  const sep = guessDelimiter(first, name);
  const rows = []; let over = false;
  const p = new CsvParser(sep.delimiter, (r, n) => {
    if (over) return;
    if (rows.length > MAX_ROWS) { over = true; return; }
    if (r.length === 1 && r[0] === '') return; // an empty line
    rows.push({ row: n, cells: r.map((v) => (v === '' ? null : { t: 's', v })) });
  });
  p.push(sep.sep && sep.sep.ok ? first.slice(sep.sep.chars) : first); // (a first line sep=; is no row)
  for (let off = Math.min(blob.size, 1 << 20); off < blob.size && !over; off += CHUNK) p.push(dec.decode(await readBytes(blob, off, off + CHUNK), { stream: true }));
  if (!over) { p.push(dec.decode(new Uint8Array(0))); p.end(); }
  if (over) throw new SheetError('rows', { limit: MAX_ROWS });
  const notes = [];
  if (p.overflow) notes.push({ code: 'csv-cut', row: p.overflow.row });
  if (p.unclosed) notes.push({ code: 'csv-quote', row: p.unclosed });
  return { rows, delimiter: sep.delimiter, notes, quotes: p.notes, sep: sep.sep && { sep: sep.sep.sep, ok: sep.sep.ok } };
}

// ---------- the column names ----------
// The row that holds the column names: among the first 5 rows with a value, the first in which at least two cells (or
// the only cell) are header words and no cell holds an @; -1 when none (the table has no row of names).
export function headerRow(rows) {
  for (let i = 0; i < Math.min(5, rows.length); i++) {
    const texts = rows[i].cells.map(cellText).filter(Boolean);
    if (!texts.length || texts.some((s) => s.includes('@'))) continue;
    const hits = texts.filter((s) => WORD.has(norm(s))).length;
    if (hits >= 2 || (hits === 1 && texts.length === 1)) return i;
  }
  return -1;
}
export const width = (rows) => Math.min(MAX_COLS, rows.reduce((m, r) => Math.max(m, r.cells.length), 0));

// The first guess for every column: { field, key } (key pairs a Type column with its value column and an address's parts).
// With column names: the header words above, with three readings that depend on the other names: Outlook's "Title"
// is the name prefix when there is also a "Job Title"; "이름" is the given name when there is also a "성" column; a
// second column that would be the full name is left out. Without names, or for a column whose name is not known:
// mostly mail addresses -> Email; mostly phone numbers -> Mobile phone for the first such column, Other phone after it;
// the first column of words -> Full name (without names only).
export function guess(rows, head) {
  const n = width(rows), names = head >= 0 ? rows[head].cells : [];
  const body = rows.slice(head + 1, head + 51);
  const label = (i) => cellText(names[i]);
  const words = Array.from({ length: n }, (_, i) => norm(label(i)));
  const has = (w) => words.includes(w);
  const out = Array.from({ length: n }, (_, i) => {
    const w = words[i];
    let field = WORD.get(w) || 'ignore';
    if (w === 'title' && has('jobtitle')) field = 'prefix';
    if (w === '이름' && has('성')) field = 'given';
    return { field, key: keyOf(label(i)) };
  });
  let phones = out.filter((c) => PHONE.has(c.field)).length;
  let named = out.some((c) => NAME.has(c.field));
  for (let i = 0; i < n; i++) {
    if (out[i].field !== 'ignore' || (head >= 0 && words[i])) continue;
    const vals = body.map((r) => r.cells[i]).filter((c) => cellText(c));
    if (!vals.length) continue;
    const share = (f) => vals.filter(f).length / vals.length;
    if (share((c) => looksEmail(cellText(c))) >= 0.5) out[i].field = 'email';
    else if (share(looksPhone) >= 0.5) { out[i].field = phones ? 'phone' : 'cell'; phones++; }
    else if (head < 0 && !named && share((c) => c.t === 's' && !/\d/.test(cellText(c).slice(0, SHORT))) >= 0.5) { out[i].field = 'fn'; named = true; }
  }
  // one full-name column: a second "Name"-like column is left for the person to choose
  let fn = 0;
  for (const c of out) if (c.field === 'fn' && fn++) { c.field = 'ignore'; c.second = true; } // the page says so (evSecondName)
  return out;
}

// ---------- values ----------
// A phone cell: { value, number?, exp?, kr? }. A number stored without a number format (General) is written with every
// digit it holds and no exponent; with a format (such as 000-0000-0000) as the format shows it.
// exp: text in the shape 1.01E+10, whose other digits are gone. kr: ten digits starting 10 and then 2 to 9, the
// shape of a South Korean mobile number 010-ABYY-YYYY (A = 2 to 9; 전기통신번호관리세칙 Article 20(4)1) without its 0.
const EXP = /^[+-]?\d{1,15}(?:\.\d{1,15})?[eE]\+?\d{1,3}$/;
const KR = /^10[2-9]\d{7}$/;
export function phoneOf(c) {
  if (!c || c.t === 'e') return { value: '' };
  if (c.t === 'n') {
    if (!c.z && Number.isInteger(c.v) && Math.abs(c.v) < 1e15) { const value = String(c.v); return { value, number: true, kr: KR.test(value) }; }
    // 15 digits is what a number cell keeps: a General number from 1e15 up is shown as 1.01235E+18 and its other digits
    // are gone, so it goes the way of text written like that (left out unless kept)
    if (!c.z) return { value: cellText(c), number: true, exp: true };
    return { value: cellText(c) };
  }
  const value = cellText(c);
  if (value.length > SHORT) return { value };
  return { value, exp: EXP.test(value), kr: KR.test(value) };
}

// ---------- phone and mail values: clean-up and several in one cell ----------
// Characters that show nothing but change the value: zero-width spaces and joiners, word joiner, invisible operators,
// direction marks and embeddings, and the byte order mark. Taken out of phone numbers and mail addresses only.
const INVISIBLE = /[­᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;
const WIDE = /[　！-～]/; // ideographic space and full-width ASCII forms (０１０－１２３４, ＋, （ ）, ＠)
// A phone or mail value with the invisible characters taken out and, when it holds full-width forms, NFKC applied
// (０１０－１２３４－５６７８ -> 010-1234-5678); changed: whether anything was changed. Other cells are not touched.
export function tidy(s) {
  let t = s.replace(INVISIBLE, '');
  if (WIDE.test(t)) t = t.normalize('NFKC');
  t = t.trim();
  return { value: t, changed: t !== s.trim() };
}
const digitsIn = (s) => { let n = 0; for (let i = 0; i < s.length; i++) { const u = s.charCodeAt(i); if (u >= 48 && u <= 57) n++; } return n; };
// a phone number: at least 7 digits, and otherwise only + - ( ) . space and no-break space
export const phoneLike = (s) => { if (s.length > SHORT || digitsIn(s) < 7) return false; for (const ch of s) if (!((ch >= '0' && ch <= '9') || ' +-(). '.includes(ch))) return false; return true; };
// a mail address: one @ with something before it, a dot inside the part after it, no white space, at most 254 characters
export const mailLike = (s) => {
  if (s.length > 254 || /\s/.test(s)) return false;
  const at = s.indexOf('@');
  if (at < 1 || at !== s.lastIndexOf('@')) return false;
  const dom = s.slice(at + 1), dot = dom.indexOf('.');
  return dot > 0 && dot < dom.length - 1;
};
const LONG = 2000; // a cell longer than this is not split (it is written as one value)
// Several phone numbers in one cell: split at line breaks, / and ;, and at a comma only when the parts on both sides
// are phone numbers (a comma is also the pause sign of a dial string: 010-1111-2222,123). Returns { parts, how }:
// how 'split' (two or more numbers), 'kept' (pieces that are not all numbers: the value stays whole), 'pause' (a comma
// that was not a split), or '' (one value).
export function splitPhones(v) {
  if (v.length > LONG) return { parts: [v], how: '' };
  const pieces = v.split(/[\r\n/;]/).map((x) => x.trim()).filter(Boolean);
  const out = []; let pause = false;
  for (const p of pieces) {
    if (!p.includes(',')) { out.push(p); continue; }
    const q = p.split(',').map((x) => x.trim()).filter(Boolean);
    if (q.length > 1 && q.every(phoneLike)) out.push(...q); else { out.push(p); pause = true; }
  }
  if (out.length < 2) return { parts: [v], how: pause ? 'pause' : '' };
  if (!out.every(phoneLike)) return { parts: [v], how: 'kept' };
  return { parts: out, how: 'split' };
}
// Several mail addresses in one cell: split at line breaks, ; , / and white space; only when every piece is an address.
export function splitMails(v) {
  if (v.length > LONG) return { parts: [v], how: '' };
  const pieces = v.split(/[\s,;/]/).filter(Boolean);
  if (pieces.length < 2) return { parts: [v], how: '' };
  if (!pieces.every(mailLike)) return { parts: [v], how: 'kept' };
  return { parts: pieces, how: 'split' };
}

const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const okDate = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= DAYS[m - 1] && (m !== 2 || d < 29 || y == null || (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)));
// A birthday: { date: { y, m, d } } (y null: no year), or { bad: true } with the text, or { slash: true } for
// 5/1/1990 and 1.5.1990 (month and day can be either way round; the page asks). Forms read: Excel date cells,
// 1990-05-01, 1990/05/01, 1990.5.1 (time after a T or a space left out), 19900501, 1990년 5월 1일, --05-01 and --0501.
export function dateOf(c, { date1904 = false, serialDate, slash = 'skip' } = {}) {
  if (!c || c.t === 'e') return null;
  if (c.t === 'd' && serialDate && c.v >= 1) { const x = serialDate(Math.floor(c.v), date1904); return okDate(x.y, x.m, x.d) && x.y >= 1 && x.y <= 9999 ? { date: { y: x.y, m: x.m, d: x.d } } : { bad: true }; }
  const s = cellText(c);
  if (!s) return null;
  if (c.t !== 's' || s.length > SHORT) return { bad: true };
  let m, y = null, mo, d;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ][\d:.+\-Z ]*)?$/.exec(s))) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = /^(\d{4})(\d{2})(\d{2})$/.exec(s))) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = /^(\d{4})\s?년\s?(\d{1,2})\s?월\s?(\d{1,2})\s?일?$/.exec(s))) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = /^--(\d{2})-?(\d{2})$/.exec(s))) [mo, d] = [+m[1], +m[2]];
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) {
    if (slash === 'skip') return { slash: true };
    [mo, d] = slash === 'mdy' ? [+m[1], +m[2]] : [+m[2], +m[1]]; y = +m[3];
  } else return { bad: true };
  if (y === 0 || !okDate(y, mo, d)) return { bad: true };
  return { date: { y, m: mo, d }, read: slash !== 'skip' && /^\d{1,2}[/.-]/.test(s) ? true : undefined };
}

// The type of a phone, mail address or address from a Type column's text (Google's "Mobile", VCF to Excel's
// "work, fax", "직장"); '' when it names none of these.
export function kindOf(s) {
  const t = s.slice(0, SHORT).toLowerCase();
  const fax = t.includes('fax') || t.includes('팩스');
  const home = /home|집|자택/.test(t), work = /work|business|office|직장|회사/.test(t);
  if (fax) return home ? 'homefax' : work ? 'workfax' : 'fax';
  if (/cell|mobile|iphone|휴대|핸드폰/.test(t)) return 'cell';
  if (t.includes('pager')) return 'pager';
  return home ? 'home' : work ? 'work' : '';
}

// ---------- rows to contacts ----------
// map: [{ field, key }] per column. options: { head (row index of the names, or -1), fixKr, exp: 'drop' | 'keep',
// slash: 'skip' | 'mdy' | 'dmy', repeats: 'keep' | 'drop', fillMerged }, and for workbooks { date1904, serialDate }.
// Returns { contacts: [{ row, c }], skipped: { empty, noName: [rows], repeats: [rows] }, notes }.
export function build(sheet, map, o = {}) {
  const rows = sheet.rows, head = o.head ?? -1;
  const n = map.length;
  // a Type column goes with the phone, mail or address column that has its key (Phone 1 type -> Phone 1), else the
  // nearest such column on its left, else on its right
  const pairs = new Map(); // value column -> Type column
  map.forEach((m, i) => {
    if (m.field !== 'kind') return;
    const ok = (j) => j >= 0 && j < n && (PHONE.has(map[j].field) || map[j].field === 'email' || map[j].field.startsWith('adr') || PARTS.has(map[j].field));
    let t = -1;
    for (let j = 0; j < n; j++) if (ok(j) && m.key && map[j].key === m.key) { t = j; break; }
    if (t < 0) t = ok(i - 1) ? i - 1 : ok(i + 1) ? i + 1 : -1;
    if (t >= 0) { if (PARTS.has(map[t].field)) { for (let j = 0; j < n; j++) if (PARTS.has(map[j].field) && map[j].key === map[t].key && !pairs.has(j)) pairs.set(j, i); } else pairs.set(t, i); }
  });
  // merged cells: the value of the first cell of a merged range is copied to the rows below when asked
  const fill = new Map(); // "row,col" (0-based) -> the first cell's position
  let mergedRows = 0;
  if (sheet.merges && sheet.merges.length) for (const m of sheet.merges) {
    if (m.e.r === m.s.r) continue;
    for (let c = m.s.c; c <= Math.min(m.e.c, n - 1); c++) if (map[c] && map[c].field !== 'ignore') { mergedRows += m.e.r - m.s.r; if (o.fillMerged) for (let r = m.s.r + 1; r <= m.e.r && r - m.s.r <= MAX_ROWS; r++) fill.set(`${r},${c}`, m.s); }
  }
  const byRow = o.fillMerged && fill.size ? new Map(rows.map((r) => [r.row - 1, r])) : null;
  const cellAt = (r, i) => {
    const c = r.cells[i];
    if (c || !byRow) return c;
    const f = fill.get(`${r.row - 1},${i}`);
    return f ? (byRow.get(f.r)?.cells[f.c] ?? null) : null;
  };
  const notes = { numbers: [], kr: [], exp: [], split: [], kept: [], pause: [], tidied: [], notMail: [], badDates: [], slashDates: [], noYear: 0, formulas: 0, errors: 0, hidden: 0, mergedRows, above: Math.max(0, head) };
  const contacts = [], skipped = { empty: 0, noName: [], repeats: [] };
  const seenExact = new Set();
  for (let ri = head + 1; ri < rows.length; ri++) {
    const r = rows[ri];
    const c = { fn: '', n: { family: '', given: '', middle: '', prefix: '', suffix: '' }, nickname: '', org: { company: '', department: '' }, title: '', tel: [], email: [], adr: [], bday: null, note: '', url: [] };
    const join = (a, b, sep = ' ') => (a && b ? a + sep + b : a || b);
    const parts = new Map(); // address key -> { type, street, … }
    let any = false;
    const exact = [];
    for (let i = 0; i < n; i++) {
      const f = map[i].field;
      if (f === 'ignore' || f === 'kind') continue;
      const cell = cellAt(r, i);
      if (cell && cell.f) notes.formulas++;
      if (cell && cell.t === 'e') notes.errors++;
      const kindCol = pairs.get(i), kind = kindCol != null ? kindOf(cellText(cellAt(r, kindCol))) : '';
      if (PHONE.has(f)) {
        const p = phoneOf(cell);
        if (!p.value) continue;
        exact.push(i, p.value);
        any = true;
        let raw = p.value;
        if (!p.number) { const t = tidy(raw); if (t.changed) { notes.tidied.push(r.row); raw = t.value; } }
        const sp = p.number ? { parts: [raw], how: '' } : splitPhones(raw);
        if (sp.how) notes[sp.how].push(r.row);
        const type = f === 'phone' ? (kind || 'other') : f === 'fax' ? (kind === 'home' || kind === 'homefax' ? 'homefax' : kind === 'work' || kind === 'workfax' ? 'workfax' : 'fax') : f;
        for (const part of sp.parts) {
          let value = part;
          const exp = p.number ? p.exp : part.length <= SHORT && EXP.test(part), kr = p.number ? p.kr : part.length <= SHORT && KR.test(part);
          if (exp) { notes.exp.push(r.row); if (o.exp !== 'keep') continue; }
          if (p.number && !exp) notes.numbers.push(r.row);
          if (kr) { notes.kr.push(r.row); if (o.fixKr) value = '0' + value; }
          if (!c.tel.some((t) => t.value === value)) c.tel.push({ value, type });
        }
        continue;
      }
      if (f === 'bday') {
        const d = dateOf(cell, { date1904: o.date1904, serialDate: o.serialDate, slash: o.slash });
        if (!d) continue;
        any = true; exact.push(i, cellText(cell) || String(cell.v));
        if (d.date) { if (!c.bday) c.bday = d.date; if (d.date.y == null) notes.noYear++; if (d.read) notes.slashDates.push(r.row); } else if (d.slash) notes.slashDates.push(r.row); else notes.badDates.push(r.row);
        continue;
      }
      const v = cellText(cell);
      if (!v) continue;
      any = true; exact.push(i, v);
      switch (f) {
        case 'fn': c.fn = join(c.fn, v); break;
        case 'given': case 'middle': case 'family': case 'prefix': case 'suffix': c.n[f] = join(c.n[f], v); break;
        case 'nickname': c.nickname = join(c.nickname, v, ', '); break;
        case 'org': c.org.company = join(c.org.company, v); break;
        case 'dept': c.org.department = join(c.org.department, v); break;
        case 'title': c.title = join(c.title, v); break;
        case 'email': {
          const t = tidy(v);
          if (t.changed) notes.tidied.push(r.row);
          const sp = splitMails(t.value);
          if (sp.how === 'split') notes.split.push(r.row);
          if (sp.parts.length === 1 && !mailLike(sp.parts[0])) notes.notMail.push(r.row);
          for (const m of sp.parts) if (!c.email.some((e) => e.value === m)) c.email.push({ value: m, type: kind === 'home' || kind === 'work' ? kind : '' });
          break;
        }
        case 'url': if (!c.url.includes(v)) c.url.push(v); break;
        case 'note': c.note = join(c.note, v, '\n'); break;
        case 'adr': case 'adrHome': case 'adrWork': c.adr.push({ type: f === 'adrHome' ? 'home' : f === 'adrWork' ? 'work' : (kind === 'home' || kind === 'work' ? kind : ''), street: v, city: '', region: '', code: '', country: '' }); break;
        default: if (PARTS.has(f)) {
          const k = map[i].key;
          if (!parts.has(k)) parts.set(k, { type: kind === 'home' || kind === 'work' ? kind : adrTypeOf(k), street: '', city: '', region: '', code: '', country: '' });
          const a = parts.get(k); a[f] = join(a[f], v, f === 'street' ? ', ' : ' ');
        }
      }
    }
    for (const a of parts.values()) c.adr.push(a);
    if (r.hidden && any) notes.hidden++;
    if (!any) { skipped.empty++; continue; }
    if (!c.fn && !c.n.family && !c.n.given && !c.n.middle && !c.org.company) { skipped.noName.push(r.row); continue; }
    const ek = exact.join('\u0000');
    if (seenExact.has(ek)) { skipped.repeats.push(r.row); if (o.repeats === 'drop') continue; } else seenExact.add(ek);
    contacts.push({ row: r.row, c });
  }
  return { contacts, skipped, notes, dups: sameNameGroups(contacts) };
}

// Contacts with the same name and a phone number (by its digits, at least 4) or mail address (without case) in common:
// [[row, row, …]] in file order, one list per group.
export function sameNameGroups(contacts) {
  const byName = new Map();
  for (const x of contacts) {
    const nm = (x.c.fn || [x.c.n.family, x.c.n.given, x.c.n.middle].filter(Boolean).join(' ') || x.c.org.company).toLowerCase();
    if (!byName.has(nm)) byName.set(nm, []);
    byName.get(nm).push(x);
  }
  const groups = [];
  for (const list of byName.values()) {
    if (list.length < 2) continue;
    const owner = new Map(), sets = new Map();
    for (const x of list) {
      const keys = [...x.c.tel.map((t) => 't' + t.value.replace(/\D/g, '')).filter((k) => k.length >= 5), ...x.c.email.map((e) => 'e' + e.value.toLowerCase())];
      const first = keys.map((k) => owner.get(k)).find((v) => v);
      const root = first || x;
      for (const k of keys) if (!owner.has(k)) owner.set(k, root);
      if (first) sets.get(root).push(x.row); else sets.set(x, [x.row]);
    }
    for (const rowsOf of sets.values()) if (rowsOf.length > 1) groups.push(rowsOf);
  }
  return groups.sort((a, b) => a[0] - b[0]);
}
