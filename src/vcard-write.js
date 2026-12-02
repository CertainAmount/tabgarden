// Excel to VCF: writes contacts as vCard 3.0 (RFC 2426, the default) or vCard 4.0 (RFC 6350), UTF-8, one card per
// contact, lines ended by CRLF. Written from the two RFCs only, without an outside vCard library; src/vcard.js (VCF to
// Excel's reader) and research/excel-to-vcf/check.py (a separate reader in Python) read the result back in the tests.
// No DOM here: the page (src/tools/excel-to-vcf.js) and the Node tests (tests/excel-to-vcf.mjs) both use it.
//
// What is written, and where each rule comes from:
// - BEGIN:VCARD, then VERSION at once (RFC 6350 6.7.9: "MUST come immediately after the BEGIN"; RFC 2426 keeps the same
//   order in its examples), then N and FN, which vCard 3.0 requires in every card (RFC 2426 3.1.1 and 3.1.2; 4.0 needs
//   only FN, RFC 6350 6.2.1), then the other properties, END:VCARD.
// - Text values are escaped (RFC 6350 3.4; RFC 2426 4, text-value and ESCAPED-CHAR): backslash as \\, comma as \,,
//   semicolon as \;, a line break (CRLF, CR or LF) as \n. In a compound value (N, ADR, ORG) each part is escaped and the
//   parts are joined by unescaped semicolons. Control characters other than tab, which neither grammar allows
//   (RFC 6350 3.3, VALUE-CHAR = WSP / VCHAR / NON-ASCII), are taken out and counted.
// - Long lines are folded (RFC 6350 3.2; RFC 2425 5.8.1): no line is longer than 75 octets without its CRLF; a folded
//   line goes on after CRLF and one space. A UTF-8 letter is never cut ("multi-octet characters MUST remain contiguous"),
//   and neither is a backslash escape.
// - Parameter values come from this module only (TYPE=CELL and so on), never from the file, so nothing from a cell can
//   reach the part of a line before the colon.
// - Dates: vCard 3.0 BDAY is a date with its year (RFC 2426 3.1.5 and its date-value grammar: 1996-04-15); a birthday
//   without a year has no 3.0 form, so it is left out of a 3.0 card and counted. vCard 4.0 uses the basic forms of
//   RFC 6350 4.3.1: 19960415, and --0415 without a year.

export const LINE = 75; // octets of a line, CRLF not counted (RFC 6350 3.2)

// Escapes a text value; counts the control characters taken out in `stats.controls`. Each pattern is a single
// character or line break, so the time grows with the length of the value.
const CTRL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
export function escapeText(s, stats) {
  let t = s.replace(/\\/g, '\\\\').replace(/,/g, '\\,').replace(/;/g, '\\;').replace(/\r\n|\r|\n/g, '\\n');
  if (CTRL.test(t)) { CTRL.lastIndex = 0; const n = t.match(CTRL).length; if (stats) stats.controls += n; t = t.replace(CTRL, ''); }
  CTRL.lastIndex = 0;
  return t;
}

// A URI value (URL): RFC 6350 6.7.8 and RFC 2426 3.6.8 give URL "a single uri value", and the backslash escapes of
// RFC 6350 3.4 are for text values, so commas, semicolons and backslashes stay as written; line breaks and control
// characters, which a URI cannot hold (RFC 3986 2), are taken out and counted.
const URI_DROP = /[\u0000-\u001f\u007f]/g;
export function uriValue(s, stats) {
  const m = s.match(URI_DROP);
  if (!m) return s;
  if (stats) stats.controls += m.length;
  return s.replace(URI_DROP, '');
}

// Folds one content line (without its CRLF) into lines of at most LINE octets; the first character of each line after
// the first is the space that marks it as a continuation and counts in its length. Returns the lines joined by CRLF.
// A fold never falls inside a code point (a surrogate pair stays whole) or between a backslash and the character it escapes.
export function fold(line) {
  if (line.length <= LINE / 4) return line; // at most 4 octets a code unit: short enough as it is
  const parts = [], n = line.length;
  let start = 0, len = 0, max = LINE;
  for (let i = 0; i < n;) {
    let u = line.charCodeAt(i), b, w = 1;
    if (u < 0x80) b = 1; else if (u < 0x800) b = 2; else if (u >= 0xd800 && u <= 0xdbff && i + 1 < n && (line.charCodeAt(i + 1) & 0xfc00) === 0xdc00) { b = 4; w = 2; } else b = 3;
    if (u === 0x5c && i + 1 < n) { // a backslash and the character it escapes stay together
      u = line.charCodeAt(i + 1); w++;
      if (u < 0x80) b += 1; else if (u < 0x800) b += 2; else if (u >= 0xd800 && u <= 0xdbff && i + 2 < n && (line.charCodeAt(i + 2) & 0xfc00) === 0xdc00) { b += 4; w++; } else b += 3;
    }
    if (len + b > max && len > 0) { parts.push(line.slice(start, i)); start = i; len = 0; max = LINE - 1; }
    len += b; i += w;
  }
  parts.push(line.slice(start));
  return parts.join('\r\n ');
}

const compound = (parts, stats) => parts.map((p) => escapeText(p || '', stats)).join(';');
const isHan = (s) => { for (const ch of s) { const u = ch.codePointAt(0); if (!((u >= 0xac00 && u <= 0xd7a3) || (u >= 0x1100 && u <= 0x11ff) || (u >= 0x3130 && u <= 0x318f) || (u >= 0x4e00 && u <= 0x9fff) || (u >= 0x3040 && u <= 0x30ff))) return false; } return s.length > 0; };

// The name shown for a contact when the table has no full-name column: the name parts joined, Hangul, kana and kanji
// names as family name then given name without a space (홍 + 길동 = 홍길동), others as prefix, given, middle, family,
// suffix with spaces. With no name at all, the company.
export function displayName(c) {
  if (c.fn) return c.fn;
  const n = c.n;
  if (n.family && n.given && isHan(n.family) && isHan(n.given) && !n.middle) return [n.prefix, n.family + n.given, n.suffix].filter(Boolean).join(' ');
  const s = [n.prefix, n.given, n.middle, n.family, n.suffix].filter(Boolean).join(' ');
  return s || c.org.company || '';
}

const TEL_TYPES = { cell: ['CELL'], home: ['HOME'], work: ['WORK'], fax: ['FAX'], homefax: ['HOME', 'FAX'], workfax: ['WORK', 'FAX'], pager: ['PAGER'], other: [] };
const typeParam = (types, v4) => (types.length ? `;TYPE=${types.map((t) => (v4 ? t.toLowerCase() : t)).join(',')}` : '');
const pad = (n, w) => String(n).padStart(w, '0');

// One contact as a vCard. contact: { fn, n: { family, given, middle, prefix, suffix }, nickname, org: { company,
// department }, title, tel: [{ value, type }], email: [{ value, type }], adr: [{ type, street, city, region, code, country }],
// bday: { y, m, d } | null (y may be null), note, url: [] }. stats counts what was left out: { controls, bdayNoYear }.
// Returns the card's text, each line ended by CRLF.
export function card(c, { version = '3.0', stats = { controls: 0, bdayNoYear: 0 } } = {}) {
  const v4 = version === '4.0';
  const lines = ['BEGIN:VCARD', `VERSION:${v4 ? '4.0' : '3.0'}`];
  const t = (s) => escapeText(String(s), stats);
  const n = c.n;
  // N: when only a full name is known, the whole name is the given-name part (not split into family and given names)
  const nParts = n.family || n.given || n.middle || n.prefix || n.suffix ? [n.family, n.given, n.middle, n.prefix, n.suffix] : ['', c.fn || '', '', '', ''];
  lines.push(`N:${compound(nParts, stats)}`);
  lines.push(`FN:${t(displayName(c))}`);
  if (c.nickname) lines.push(`NICKNAME:${t(c.nickname)}`);
  if (c.org.company || c.org.department) lines.push(`ORG:${compound(c.org.department ? [c.org.company, c.org.department] : [c.org.company], stats)}`);
  if (c.title) lines.push(`TITLE:${t(c.title)}`);
  for (const p of c.tel) lines.push(`TEL${typeParam(TEL_TYPES[p.type] || [], v4)}:${t(p.value)}`);
  for (const e of c.email) lines.push(`EMAIL${typeParam(v4 ? (e.type ? [e.type.toUpperCase()] : []) : ['INTERNET', ...(e.type ? [e.type.toUpperCase()] : [])], v4)}:${t(e.value)}`);
  for (const a of c.adr) lines.push(`ADR${typeParam(a.type ? [a.type.toUpperCase()] : [], v4)}:${compound(['', '', a.street, a.city, a.region, a.code, a.country], stats)}`);
  if (c.bday) {
    const { y, m, d } = c.bday;
    if (y != null) lines.push(`BDAY:${v4 ? `${pad(y, 4)}${pad(m, 2)}${pad(d, 2)}` : `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`}`);
    else if (v4) lines.push(`BDAY:--${pad(m, 2)}${pad(d, 2)}`);
    else stats.bdayNoYear++;
  }
  for (const u of c.url) lines.push(`URL:${uriValue(String(u), stats)}`);
  if (c.note) lines.push(`NOTE:${t(c.note)}`);
  lines.push('END:VCARD');
  return lines.map(fold).join('\r\n') + '\r\n';
}

// All contacts in one .vcf (a Blob of UTF-8 text, made in pieces so a long list is not one string).
export function vcfBlob(contacts, opts = {}) {
  const enc = new TextEncoder(), parts = [];
  let buf = '';
  for (const c of contacts) { buf += card(c, opts); if (buf.length > 1 << 20) { parts.push(enc.encode(buf)); buf = ''; } }
  parts.push(enc.encode(buf));
  return new Blob(parts, { type: 'text/vcard;charset=utf-8' });
}

// A file name for one contact's .vcf in the ZIP: the display name without characters that Windows and macOS refuse
// (\ / : * ? " < > |), control characters and invisible direction marks, at most 80 characters; "contact" when nothing
// is left; a name Windows reserves for a device (CON, PRN, AUX, NUL, COM1-9, LPT1-9, before the first dot) gets a "_" in
// front; a name used before gets " (2)", " (3)" … (compared after NFC and without case, as file systems compare them).
// The name is cut to 80 characters before anything else, so no pattern runs over a long cell.
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;
export function fileNames(contacts) {
  const used = new Set(), next = new Map();
  return contacts.map((c) => {
    let s = [...displayName(c).slice(0, 200)].slice(0, 80).join('');
    s = s.replace(/[­؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '') || 'contact';
    if (RESERVED.test(s.split('.')[0].trim())) s = '_' + s;
    const key = (x) => x.normalize('NFC').toLowerCase();
    let name = `${s}.vcf`, n = next.get(key(s)) || 1;
    while (used.has(key(name))) name = `${s} (${++n}).vcf`;
    next.set(key(s), n); used.add(key(name));
    return name;
  });
}
