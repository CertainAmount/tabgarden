// Markdown tables in the form of GitHub Flavored Markdown (the GFM spec, version 0.29-gfm, 2019-04-06): what a cell's
// text becomes so that a renderer shows the same characters, the bold, italic and struck-through parts of a cell, a
// link, and the lines of one table. Also the two kinds of text a spreadsheet puts on the clipboard (tab-separated text
// and an HTML table), read into rows of cells. No DOM here: Excel to Markdown's engine (src/xlsx-markdown.js), its worker
// and the Node tests use it.
//
// Rules taken from the spec (section numbers of that version):
//   4.10 Tables (extension): a header row, a delimiter row of cells holding only hyphens with an optional leading or
//     trailing colon (left, right or center alignment), then data rows; cells are separated by pipes, spaces between
//     pipes and the cell's content are trimmed, a pipe is part of a cell's content when it is backslash-escaped (also
//     inside other inline spans), the header row and the delimiter row have the same number of cells, and the table
//     ends at the first empty line or the start of another block. So every line here starts with a pipe, every cell is
//     written "| content " with a space before the next pipe (a backslash just before a pipe would escape it), and a
//     table is followed by an empty line.
//   2.4 / 6.1 Backslash escapes: any ASCII punctuation character may be escaped and then shows as itself.
//   6.2 / 6.4 Emphasis: the left- and right-flanking delimiter runs (Unicode whitespace and punctuation characters, the
//     start and end of the line counted as whitespace), and _ does not open or close inside a word.
//   6.5 Strikethrough (extension): one or two tildes.
//   6.6 Links: an inline link [text](destination); a destination in <…> may hold spaces but no line break and no
//     unescaped < or >; a bare one holds no space or control character and parentheses only escaped or balanced; entity
//     references and backslash escapes are read in a destination.
//   6.3 Code spans, 6.8 Autolinks, 6.10 Raw HTML, 6.2 Entities: a backtick, < and an & followed by a name or # start
//     them, so those are escaped.
//   6.9 Autolinks (extension): text such as http://…, www.… or a mail address becomes a link with no Markdown around
//     it, read as written (escapes not undone); so a backslash goes where it stops one from starting (noAutolink).
// $ is escaped too: GitHub reads text between dollar signs as math (docs.github.com, Writing mathematical expressions);
// a backslash before any ASCII punctuation is a GFM escape, so \$ shows $ wherever math is not read.
//
//   escapeText(text, { heading, inLink }) -> Markdown that shows text (line ends as <br>)
//   noAutolink(md) -> the same Markdown with no run a reader would make an address link of
//   cellMarkdown(segs, { link }) -> { md, dropped }  segs: [{ t, b, i, s }] (bold, italic, struck through), in order
//   linkDestination(address) -> { dest, changed }
//   textWidth(s) -> columns a monospaced font gives s (wide East Asian characters and most emoji 2, marks 0)
//   tableLines(header, aligns, rows, { pretty, add }) -> lines of one table
//   readTsv(text) -> { rows: [[text]], unclosed }       text/plain from a spreadsheet
//   readHtmlTable(html) -> null | { rows: [[{ t, segs, link, colspan, rowspan, align }]], ... }   text/html

// ---------- characters ----------
const PUNCT_ASCII = /[!-/:-@[-`{-~]/;
const PUNCT_UNI = /\p{P}/u;
// a punctuation character (spec 2.1: ASCII punctuation, or Unicode categories Pc, Pd, Pe, Pf, Pi, Po, Ps); '' is the start
// or end of the line
export const isPunct = (ch) => !!ch && (PUNCT_ASCII.test(ch) || PUNCT_UNI.test(ch));
// Unicode whitespace (spec 2.1: Zs, or tab, line feed, form feed, carriage return); the start or end of the line counts
export const isSpace = (ch) => !ch || /^[\t\n\f\r\p{Zs}]$/u.test(ch);
const isAlnum = (ch) => !!ch && /^[\p{L}\p{N}]$/u.test(ch);
// the code point before index i and the one after it, as strings ('' at the ends)
function before(s, i) {
  if (i <= 0) return '';
  const c = s.charCodeAt(i - 1);
  if (c >= 0xdc00 && c <= 0xdfff && i >= 2) { const h = s.charCodeAt(i - 2); if (h >= 0xd800 && h <= 0xdbff) return s.slice(i - 2, i); }
  return s[i - 1];
}
function after(s, i) {
  if (i + 1 >= s.length) return '';
  const c = s.charCodeAt(i + 1);
  if (c >= 0xd800 && c <= 0xdbff && i + 2 < s.length) return s.slice(i + 1, i + 3);
  return s[i + 1];
}

// ---------- one piece of text ----------
// Every character that could start a Markdown construct inside a table cell gets a backslash; a line end becomes <br>
// (a cell is one line). _ inside a word (a letter or digit on both sides) cannot open or close emphasis and is kept as it
// is; & only when a name or # follows (an entity reference needs one). In a heading # is escaped too (a closing # run).
// One pass over the text: its time is its length.
export function escapeText(text, { heading = false, inLink = false } = {}) {
  const s = String(text);
  const out = [];
  let from = 0;
  const put = (i, rep, skip = 1) => { if (i > from) out.push(s.slice(from, i)); out.push(rep); from = i + skip; };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    switch (ch) {
      case '\\': case '`': case '*': case '[': case ']': case '<': case '~': case '|': case '$': put(i, '\\' + ch); break;
      case '_': if (!(isAlnum(before(s, i)) && isAlnum(after(s, i)))) put(i, '\\_'); break;
      case '&': { const n = s.charCodeAt(i + 1); if (n === 35 || (n >= 65 && n <= 90) || (n >= 97 && n <= 122)) put(i, '\\&'); break; }
      case '#': if (heading) put(i, '\\#'); break;
      case '\r': if (s[i + 1] === '\n') { put(i, '<br>', 2); i++; } else put(i, '<br>'); break;
      case '\n': put(i, '<br>'); break;
      default: break;
    }
  }
  const md = from === 0 ? s : (out.push(s.slice(from)), out.join(''));
  return inLink ? md : noAutolink(md); // (a link's text holds no other link: no reader starts one there)
}

// ---------- text that looks like an address ----------
// GFM's autolink extension (6.9) makes a link of text with no Markdown around it: http://, https:// (and ftp:// in some
// readers) followed by a domain, www. followed by a domain, and a mail address (letters, digits, . - _ + before an @,
// a domain after it), also after mailto: or xmpp:. Such a link is read from the text as written, backslashes and all:
// http://x.example/\~me became an address with %5C in it. So the Markdown is written so that no reader starts one: a
// backslash before the : of http:, https:, ftp:, mailto: and xmpp: (any case), before the . of www. (any case), and
// before an @ with a character of a mail address on each side. Each of those is an ASCII punctuation escape (6.1): the
// text shows as it is, without a link. md is Markdown already written (the characters around count as written, so a
// run of text split over pieces is seen whole); running it twice changes nothing more. One pass.
const isLetter = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isMailChar = (c) => isLetter(c) || (c >= 48 && c <= 57) || c === 46 || c === 45 || c === 95 || c === 43; // . - _ +
const isDomainStart = (c) => isLetter(c) || (c >= 48 && c <= 57) || c === 45 || c === 95 || c > 127; // (any non-ASCII: some readers take letters of every script)
const SCHEMES = ['http', 'https', 'ftp', 'mailto', 'xmpp'];
function wordBefore(md, i) { // the ASCII letters just before index i, lower case (at most 6)
  let j = i;
  while (j > 0 && i - j < 7 && isLetter(md.charCodeAt(j - 1))) j--;
  return md.slice(j, i).toLowerCase();
}
export function noAutolink(md) {
  let out = null, from = 0;
  for (let i = 0; i < md.length; i++) {
    const c = md.charCodeAt(i);
    let esc = false;
    if (c === 58) { const w = wordBefore(md, i); esc = SCHEMES.some((x) => w.endsWith(x)); } // :
    else if (c === 46) esc = wordBefore(md, i).endsWith('www'); // .
    else if (c === 64) esc = i > 0 && isMailChar(md.charCodeAt(i - 1)) && i + 1 < md.length && isDomainStart(md.charCodeAt(i + 1)); // @
    if (!esc) continue;
    if (!out) out = [];
    out.push(md.slice(from, i), '\\');
    from = i;
  }
  if (!out) return md;
  out.push(md.slice(from));
  return out.join('');
}

// ---------- a link ----------
// A destination that shows the address as it is: a bare one when it has no space, control character, < or >,
// with \ ( ) | escaped; otherwise in <…> with \ < > | escaped. An & that a name or # follows is written &amp; (an
// entity reference, read in a destination by every reader: \& was read as & by some and as \& by others). Line ends and other control characters cannot be in a
// destination at all: they are written as %0A and so on (changed: true, counted by the caller). The pipe is escaped for
// the table (4.10), the rest for the link (6.6).
export function linkDestination(address) {
  const a = String(address);
  let changed = false;
  let s = '';
  let pointy = false;
  for (let i = 0; i < a.length; i++) {
    const c = a.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) { s += '%' + c.toString(16).toUpperCase().padStart(2, '0'); changed = true; continue; }
    if (c === 0x20) pointy = true;
    s += a[i];
  }
  if (!s.length || s.indexOf('<') >= 0 || s.indexOf('>') >= 0) pointy = true;
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' || ch === '|') out.push('\\' + ch);
    else if (pointy && (ch === '<' || ch === '>')) out.push('\\' + ch);
    else if (!pointy && (ch === '(' || ch === ')')) out.push('\\' + ch);
    else if (ch === '&') { const n = s.charCodeAt(i + 1); out.push(n === 35 || (n >= 65 && n <= 90) || (n >= 97 && n <= 122) ? '&amp;' : '&'); }
    else out.push(ch);
  }
  const body = out.join('');
  return { dest: pointy ? `<${body}>` : body, changed };
}

// ---------- bold, italic, struck through ----------
// A run of delimiters can open when it is left-flanking and close when it is right-flanking (6.4; * and ~ only are
// written here, so the extra rules of _ do not apply). prev and next: the characters around the run ('' = the start or
// end of the cell's content, which count as whitespace).
const leftFlanking = (prev, next) => !isSpace(next) && (!isPunct(next) || isSpace(prev) || isPunct(prev));
const rightFlanking = (prev, next) => !isSpace(prev) && (!isPunct(prev) || isSpace(next) || isPunct(next));
const lastChar = (s) => before(s, s.length);
const firstChar = (s) => (s.length ? (s.charCodeAt(0) >= 0xd800 && s.charCodeAt(0) <= 0xdbff ? s.slice(0, 2) : s[0]) : '');
const LEAD = /^[\t\n\f\r\p{Zs}]+/u;
// the white space at the end of a text, found by stepping back from its end (a pattern anchored at the end would be tried
// from each white space run inside the text: time growing with the square of the length)
const WS1 = /^[\t\n\f\r\p{Zs}]$/u;
function trailOf(s) { let j = s.length; while (j > 0 && WS1.test(s[j - 1])) j--; return s.slice(j); }
function trimSpacesEnd(s) { let j = s.length; while (j > 0 && s.charCodeAt(j - 1) === 32) j--; return s.slice(0, j); }
// The Markdown of a cell's text pieces, each with its own bold / italic / strike: pieces next to each other with the same
// marks are joined; white space at the ends of a marked piece is put outside its delimiters (a delimiter next to a space
// does not open or close). The delimiters of a piece are written only when each of their runs opens and closes by the
// rules above, given the characters around them, and does not touch a delimiter of the piece before it (two runs of
// the same character next to each other are one run). Otherwise the piece is written without its marks and counted in
// dropped (the characters stay).
// link: wrap the whole in [ … ](destination) (the destination already written, linkDestination)
export function cellMarkdown(segs, { link = null } = {}) {
  const joined = [];
  for (const g of segs) {
    if (!g || !g.t) continue;
    const b = !!g.b, i = !!g.i, s = !!g.s;
    const top = joined[joined.length - 1];
    if (top && top.b === b && top.i === i && top.s === s) top.t += g.t; else joined.push({ t: g.t, b, i, s });
  }
  const pieces = joined.map((g) => {
    const e = (t) => escapeText(t, { inLink: !!link });
    if (!(g.b || g.i || g.s)) return { md: e(g.t), g };
    const lead = (LEAD.exec(g.t) || [''])[0];
    const rest = g.t.slice(lead.length);
    const trail = trailOf(rest);
    const core = rest.slice(0, rest.length - trail.length);
    return { lead: e(lead), core: e(core), trail: e(trail), g, empty: !core };
  });
  // written as parts; the last character written is kept apart (reading it from a string grown piece by piece made
  // the time grow with the square of the pieces: 100,000 pieces took 3.8 times the time of 50,000)
  const parts = link ? ['['] : [];
  let last = link ? '[' : '';
  const put = (x) => { if (x) { parts.push(x); last = lastChar(x); } };
  let dropped = 0, styled = 0;
  for (let k = 0; k < pieces.length; k++) {
    const p = pieces[k];
    if (p.md !== undefined) { put(p.md); continue; }
    if (p.empty) { put(p.lead); put(p.trail); continue; }
    const opens = [];
    if (p.g.s) opens.push('~~');
    if (p.g.b && p.g.i) opens.push('***'); else if (p.g.b) opens.push('**'); else if (p.g.i) opens.push('*');
    const closes = opens.slice().reverse();
    put(p.lead);
    // the character after the closing delimiters: the next piece's first character (its own opening delimiter, when it
    // has one, is punctuation, which only makes closing easier)
    const nx = pieces[k + 1];
    const nextFirst = nx ? firstChar(nx.md !== undefined ? nx.md : nx.lead + nx.core + nx.trail) : '';
    const after = p.trail ? p.trail : link && !nextFirst ? ']' : nextFirst;
    let ok = true;
    // opening runs, in order: the character before each is the last one written
    let prev = last;
    if (last && opens[0][0] === last) ok = false; // would join the run before
    for (let j = 0; j < opens.length && ok; j++) {
      const nextCh = j + 1 < opens.length ? opens[j + 1][0] : firstChar(p.core);
      if (!leftFlanking(prev, nextCh)) ok = false;
      prev = opens[j][0];
    }
    prev = lastChar(p.core);
    for (let j = 0; j < closes.length && ok; j++) {
      const nextCh = j + 1 < closes.length ? closes[j + 1][0] : firstChar(after);
      if (!rightFlanking(prev, nextCh)) ok = false;
      prev = closes[j][0];
    }
    if (ok) { put(opens.join('')); put(p.core); put(closes.join('')); put(p.trail); styled++; }
    else { put(p.core); put(p.trail); dropped++; }
  }
  // (the pieces were each written without an address-like run; written next to each other, with or without the marks
  // between them, one can form across them: seen again whole)
  const text = link ? parts.join('') : noAutolink(parts.join(''));
  return { md: link ? `${text}](${link})` : text, dropped, styled };
}

// ---------- widths ----------
// Columns a monospaced font gives a character: 0 for combining marks and the zero-width characters, 2 for the wide and
// fullwidth ranges of East Asian Width (Unicode UAX #11) and the emoji blocks shown wide, 1 for the rest. Only the
// padding of the aligned form uses it; a character it counts wrong moves a pipe, never the text.
const WIDE = [[0x1100, 0x115f], [0x231a, 0x231b], [0x2329, 0x232a], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3], [0x25fd, 0x25fe], [0x2614, 0x2615], [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1], [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce], [0x26d4, 0x26d4], [0x26ea, 0x26ea], [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd], [0x2705, 0x2705], [0x270a, 0x270b], [0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797], [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x16fe0, 0x16fe4], [0x17000, 0x18aff], [0x1b000, 0x1b2ff], [0x1f004, 0x1f004], [0x1f0cf, 0x1f0cf], [0x1f18e, 0x1f18e], [0x1f191, 0x1f19a], [0x1f200, 0x1f251], [0x1f300, 0x1f320], [0x1f32d, 0x1f335], [0x1f337, 0x1f37c], [0x1f37e, 0x1f393], [0x1f3a0, 0x1f3ca], [0x1f3cf, 0x1f3d3], [0x1f3e0, 0x1f3f0], [0x1f3f4, 0x1f3f4], [0x1f3f8, 0x1f43e], [0x1f440, 0x1f440], [0x1f442, 0x1f4fc], [0x1f4ff, 0x1f53d], [0x1f54b, 0x1f54e], [0x1f550, 0x1f567], [0x1f57a, 0x1f57a], [0x1f595, 0x1f596], [0x1f5a4, 0x1f5a4], [0x1f5fb, 0x1f64f], [0x1f680, 0x1f6c5], [0x1f6cc, 0x1f6cc], [0x1f6d0, 0x1f6d2], [0x1f6d5, 0x1f6d7], [0x1f6eb, 0x1f6ec], [0x1f6f4, 0x1f6fc], [0x1f7e0, 0x1f7eb], [0x1f90c, 0x1f93a], [0x1f93c, 0x1f945], [0x1f947, 0x1f9ff], [0x1fa70, 0x1faff], [0x20000, 0x2fffd], [0x30000, 0x3fffd]];
const ZERO = /^[\p{Mn}\p{Me}​-‏⁠-⁤﻿︀-️]$/u;
function cpWidth(ch) {
  const c = ch.codePointAt(0);
  if (c < 0x300) return c === 9 || !(c < 0x20 || (c >= 0x7f && c < 0xa0)) ? 1 : 0;
  if (ZERO.test(ch)) return 0;
  let lo = 0, hi = WIDE.length - 1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (c < WIDE[m][0]) hi = m - 1; else if (c > WIDE[m][1]) lo = m + 1; else return 2; }
  return 1;
}
export function textWidth(s) {
  let w = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x300) { w += c === 9 || !(c < 0x20 || (c >= 0x7f && c < 0xa0)) ? 1 : 0; continue; } // (a tab: 1, as a renderer shows it, one space)
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { w += cpWidth(s.slice(i, i + 2)); i++; continue; }
    w += cpWidth(s[i]);
  }
  return w;
}

// ---------- one table ----------
export const ALIGNS = ['none', 'left', 'center', 'right'];
const DELIM = { none: ['', ''], left: [':', ''], center: [':', ':'], right: ['', ':'] };
// header: the header row's cells (Markdown), aligns: per column, rows: the data rows (each as wide as the header).
// pretty: every column padded to its widest cell (at least 3) of at most PAD_MAX columns, so the pipes line up in a
// monospaced font; a longer cell runs past the pipes on its own line only (one long cell padding every row to its width
// made a 56 KB workbook 60 MB of Markdown). Otherwise one space on each side of a cell and three hyphens in the delimiter
// row. add(length): told the length of each line (with its line end) before the line is made, so a caller's limit stops
// the writing early; it throws to stop.
export const PAD_MAX = 60;
export function tableLines(header, aligns, rows, { pretty = true, add = null } = {}) {
  const n = header.length;
  const lines = [];
  const push = (l) => { if (add) add(l.length + 1); lines.push(l); };
  if (!pretty) {
    const len = (cells) => { let t = 4 + 3 * (cells.length - 1); for (const c of cells) t += c.length; return t; };
    const row = (cells) => { if (add) add(len(cells) + 1); lines.push('| ' + cells.join(' | ') + ' |'); };
    row(header);
    push('| ' + aligns.map((a) => DELIM[a][0] + '---' + DELIM[a][1]).join(' | ') + ' |');
    for (const r of rows) row(r);
    return lines;
  }
  const widths = new Array(n).fill(3), hw = header.map(textWidth), bw = rows.map((r) => r.map(textWidth));
  const fit = (w, j) => { if (w > widths[j] && w <= PAD_MAX) widths[j] = w; };
  for (let j = 0; j < n; j++) { fit(hw[j], j); for (const r of bw) fit(r[j], j); }
  const pad = (s, w, have, a) => {
    const gap = w - have;
    if (gap <= 0) return s;
    if (a === 'right') return ' '.repeat(gap) + s;
    if (a === 'center') { const l = gap >> 1; return ' '.repeat(l) + s + ' '.repeat(gap - l); }
    return s + ' '.repeat(gap);
  };
  // a line's length known before it is made: each cell takes its padded width in characters (a wide character counts
  // 2 in widths and 1 in length, so the length is the cell's own plus the spaces of its padding)
  const len = (cells, ws) => { let t = 4 + 3 * (n - 1); for (let j = 0; j < n; j++) t += cells[j].length + Math.max(0, widths[j] - ws[j]); return t; };
  const row = (cells, ws) => { if (add) add(len(cells, ws) + 1); lines.push('| ' + cells.map((c, j) => pad(c, widths[j], ws[j], aligns[j])).join(' | ') + ' |'); };
  row(header, hw);
  push('| ' + aligns.map((a, j) => DELIM[a][0] + '-'.repeat(widths[j] - DELIM[a][0].length - DELIM[a][1].length) + DELIM[a][1]).join(' | ') + ' |');
  for (let i = 0; i < rows.length; i++) row(rows[i], bw[i]);
  return lines;
}

// ---------- the clipboard: tab-separated text ----------
// Rows end at CR LF, LF or CR; cells are separated by tabs. A cell that starts with a double quote is quoted: it runs to
// a double quote followed by a tab, a line end or the end, and "" inside it is one quote (a cell holding a line end or a
// tab comes this way). A quote with no such end before the end of the text is an ordinary character, and so is every
// quote after it (unclosed: true), so the text is read once. One empty last line (the line end after the last row) is
// not a row.
export function readTsv(text) {
  const s = String(text);
  const rows = [];
  let row = [], i = 0, noQuotes = false, unclosed = false;
  const n = s.length;
  while (i <= n) {
    let cell = '';
    if (!noQuotes && s[i] === '"') {
      let j = i + 1, buf = [], from = j, closed = false;
      while (j < n) {
        const q = s.indexOf('"', j);
        if (q < 0) break;
        if (s[q + 1] === '"') { buf.push(s.slice(from, q + 1)); j = q + 2; from = j; continue; }
        const e = s[q + 1];
        if (q + 1 >= n || e === '\t' || e === '\n' || e === '\r') { buf.push(s.slice(from, q)); i = q + 1; closed = true; break; }
        j = q + 1;
      }
      if (closed) cell = buf.join('');
      else { noQuotes = true; unclosed = true; }
      if (closed) {
        row.push(cell);
        if (i >= n) { rows.push(row); row = null; break; }
        const e = s[i];
        if (e === '\t') { i++; continue; }
        rows.push(row); row = [];
        i += e === '\r' && s[i + 1] === '\n' ? 2 : 1;
        if (i >= n) { row = null; break; }
        continue;
      }
    }
    let j = i;
    while (j < n) { const c = s.charCodeAt(j); if (c === 9 || c === 10 || c === 13) break; j++; }
    row.push(s.slice(i, j));
    if (j >= n) { rows.push(row); row = null; break; }
    if (s[j] === '\t') { i = j + 1; continue; }
    rows.push(row); row = [];
    i = j + (s[j] === '\r' && s[j + 1] === '\n' ? 2 : 1);
    if (i >= n) { row = null; break; }
  }
  if (row && row.length) rows.push(row);
  return { rows, unclosed };
}

// ---------- the clipboard: an HTML table ----------
// The HTML a spreadsheet puts on the clipboard (browsers give text/html; on Windows the CF_HTML format of Microsoft's
// «HTML Clipboard Format» has a "Version:" header before the HTML, which holds no table and so is passed over). Read with a tokenizer of its own (no DOM, no
// script runs, nothing is put on the page): the first <table>; its rows (<tr>) and cells (<td>, <th>) with colspan and
// rowspan; in a cell its text (white space runs become one space and the ends are trimmed, as a browser shows it),
// <br> as a line end, the first <a href> as the cell's link; <b> <strong> <i> <em> <s> <strike> <del> and the styles
// font-weight, font-style, text-decoration and text-align, from a style attribute or a class whose rule is in a <style>
// element (.name { … }), on the cell and on elements inside it. Everything else in the HTML is passed over.
// Limits: spans are cut to SPAN; the caller limits the text's length.
export const SPAN = 1000;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', euro: '€', pound: '£', yen: '¥', cent: '¢', deg: '°', middot: '·', hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', times: '×', divide: '÷', plusmn: '±', laquo: '«', raquo: '»', shy: '­', ensp: ' ', emsp: ' ', thinsp: ' ', zwnj: '‌', zwj: '‍' };
// &name; &#n; &#xh; (a & that starts none of them stays); one pass
export function htmlEntities(s) {
  if (s.indexOf('&') < 0) return s;
  const out = [];
  let from = 0;
  for (let i = s.indexOf('&'); i >= 0; i = s.indexOf('&', i + 1)) {
    let j = i + 1;
    let rep = null;
    if (s[j] === '#') {
      j++;
      const hex = s[j] === 'x' || s[j] === 'X';
      if (hex) j++;
      const st = j;
      while (j < s.length && j - st < 8 && (hex ? /[0-9a-fA-F]/.test(s[j]) : s[j] >= '0' && s[j] <= '9')) j++;
      if (j > st) {
        let n = parseInt(s.slice(st, j), hex ? 16 : 10);
        if (!(n > 0 && n <= 0x10ffff) || (n >= 0xd800 && n <= 0xdfff)) n = 0xfffd;
        rep = String.fromCodePoint(n);
        if (s[j] === ';') j++;
      }
    } else {
      const st = j;
      while (j < s.length && j - st < 10 && /[A-Za-z0-9]/.test(s[j])) j++;
      const name = s.slice(st, j);
      if (NAMED[name] !== undefined && s[j] === ';') { rep = NAMED[name]; j++; }
      else if (NAMED[name.toLowerCase()] !== undefined && s[j] === ';') { rep = NAMED[name.toLowerCase()]; j++; }
    }
    if (rep === null) continue;
    out.push(s.slice(from, i), rep);
    from = j; i = j - 1;
  }
  out.push(s.slice(from));
  return out.join('');
}
// the attributes of a tag's text after its name: name="v", name='v', name=v, name (each name lowercased)
function attrsOf(body) {
  const a = {};
  let i = 0;
  const n = body.length;
  while (i < n) {
    while (i < n && /[\s/]/.test(body[i])) i++;
    const st = i;
    while (i < n && !/[\s=/>]/.test(body[i])) i++;
    if (i === st) { i++; continue; }
    const name = body.slice(st, i).toLowerCase();
    while (i < n && /\s/.test(body[i])) i++;
    let v = '';
    if (body[i] === '=') {
      i++;
      while (i < n && /\s/.test(body[i])) i++;
      const q = body[i];
      if (q === '"' || q === "'") { const e = body.indexOf(q, i + 1); v = body.slice(i + 1, e < 0 ? n : e); i = e < 0 ? n : e + 1; }
      else { const s2 = i; while (i < n && !/[\s>]/.test(body[i])) i++; v = body.slice(s2, i); }
    }
    if (!(name in a)) a[name] = htmlEntities(v);
  }
  return a;
}
// the declarations of a style text that this reader uses: { b, i, s, align } (undefined: not said)
function decls(text) {
  const out = {};
  for (const part of String(text).split(';')) {
    const k = part.indexOf(':');
    if (k < 0) continue;
    const p = part.slice(0, k).trim().toLowerCase(), raw = part.slice(k + 1).trim().toLowerCase();
    const imp = raw.lastIndexOf('!important'); // (a value ending in !important: the value before it)
    const v = imp >= 0 && imp + 10 === raw.length ? raw.slice(0, imp).trim() : raw;
    if (p === 'font-weight') out.b = v === 'bold' || v === 'bolder' || (/^\d+$/.test(v) && Number(v) >= 600);
    else if (p === 'font-style') out.i = v === 'italic' || v === 'oblique';
    else if (p === 'text-decoration' || p === 'text-decoration-line') out.s = /line-through/.test(v);
    else if (p === 'text-align') { if (v === 'left' || v === 'right' || v === 'center') out.align = v; else if (v === 'justify' || v === 'start') out.align = 'left'; else if (v === 'end') out.align = 'right'; }
    else if (p === 'font') { if (/\b(bold|[6-9]00)\b/.test(v)) out.b = true; if (/\bitalic\b/.test(v)) out.i = true; }
  }
  return out;
}
// the class rules of a <style> text: Map(class -> decls); comments (/* */ and <!-- -->) left out
function classRules(css) {
  const rules = new Map();
  // comments taken out by position (a pattern for them looked from each /* to the end when one was not closed)
  const src = String(css), keep = [];
  for (let k = 0; k < src.length;) {
    const o = src.indexOf('/*', k);
    if (o < 0) { keep.push(src.slice(k)); break; }
    keep.push(src.slice(k, o), ' ');
    const e = src.indexOf('*/', o + 2);
    if (e < 0) break;
    k = e + 2;
  }
  const text = keep.join('').replace(/<!--|-->/g, ' ');
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i);
    if (open < 0) break;
    const close = text.indexOf('}', open + 1);
    if (close < 0) break;
    const d = decls(text.slice(open + 1, close));
    for (const sel of text.slice(i, open).split(',')) {
      const m = /^\s*(?:[a-z]+)?\.([A-Za-z0-9_-]+)\s*$/.exec(sel);
      if (m) rules.set(m[1], { ...(rules.get(m[1]) || {}), ...d });
    }
    i = close + 1;
  }
  return rules;
}
// the > that ends a tag whose text starts at k: a > inside a quoted attribute value (name="a>b") does not end it.
// -1: no >; -2: a quote opened after = and never closed. Each character is looked at once.
function tagEnd(s, k) {
  const n = s.length;
  let j = k;
  while (j < n) {
    const c = s.charCodeAt(j);
    if (c === 62) return j; // >
    if (c === 61) { // =: a value follows, maybe quoted
      j++;
      while (j < n && (s[j] === ' ' || s[j] === '\t' || s[j] === '\n' || s[j] === '\r' || s[j] === '\f')) j++;
      if (s[j] === '"' || s[j] === "'") { const e = s.indexOf(s[j], j + 1); if (e < 0) return -2; j = e + 1; }
      continue;
    }
    j++;
  }
  return -1;
}
const BLOCK_TEXT = new Set(['script', 'style', 'title', 'xml', 'template', 'textarea']); // (the same names in the end tag pattern below)
export function readHtmlTable(html) {
  const s = String(html);
  const n = s.length;
  let css = '';
  const rowsOut = [];
  let depth = 0;           // <table> nesting (only the first, outermost table is read)
  let done = false;
  let row = null, cell = null;
  const fmt = [];          // inline formatting stack inside a cell: { tag, b, i, s }
  let i = 0;
  let rules = null;
  const ruleOf = (cls) => { if (!cls) return {}; if (!rules) rules = classRules(css); const o = {}; for (const c of cls.split(/\s+/)) Object.assign(o, rules.get(c) || {}); return o; };
  const styleOf = (a) => ({ ...ruleOf(a.class), ...(a.style ? decls(a.style) : {}) });
  const cur = () => { let b = cell.base.b, it = cell.base.i, st = cell.base.s; for (const f of fmt) { if (f.b !== undefined) b = f.b; if (f.i !== undefined) it = f.i; if (f.s !== undefined) st = f.s; } return { b: !!b, i: !!it, s: !!st }; };
  // text of the HTML: its white space runs (space, tab, line ends) are one space here; a line end comes only from <br>
  const addText = (t, br = false) => {
    if (!cell || !t) return;
    if (!br) t = t.replace(/[ \t\r\n\f]+/g, ' ');
    const st = cur();
    const top = cell.segs[cell.segs.length - 1];
    if (top && top.b === st.b && top.i === st.i && top.s === st.s) top.t += t; else cell.segs.push({ t, ...st });
  };
  const endCell = () => {
    if (!cell) return;
    // white space: two spaces where two text pieces meet are one (no-break spaces stay), a space next to a line end goes,
    // the ends are trimmed
    let segs = cell.segs.map((g) => ({ ...g }));
    for (let k = 1; k < segs.length; k++) if (segs[k].t[0] === ' ' && segs[k - 1].t.endsWith(' ')) segs[k].t = segs[k].t.slice(1);
    for (let k = 0; k < segs.length; k++) { segs[k].t = segs[k].t.replace(/ {2,}/g, ' ').replace(/ ?\n ?/g, '\n'); if (k && segs[k].t[0] === ' ' && segs[k - 1].t.endsWith('\n')) segs[k].t = segs[k].t.slice(1); if (k + 1 < segs.length && segs[k].t.endsWith(' ') && segs[k + 1].t[0] === '\n') segs[k].t = segs[k].t.slice(0, -1); }
    while (segs.length && !segs[0].t.replace(/^ +/, '')) segs.shift();
    if (segs.length) segs[0].t = segs[0].t.replace(/^ +/, '');
    while (segs.length && !trimSpacesEnd(segs[segs.length - 1].t)) segs.pop();
    if (segs.length) segs[segs.length - 1].t = trimSpacesEnd(segs[segs.length - 1].t);
    segs = segs.filter((g) => g.t);
    const t = segs.map((g) => g.t).join('');
    row.push({ t, segs, link: cell.link, colspan: cell.colspan, rowspan: cell.rowspan, align: cell.align, th: cell.th });
    cell = null; fmt.length = 0;
  };
  const endRow = () => { endCell(); if (row) rowsOut.push(row); row = null; };
  while (i < n && !done) {
    const lt = s.indexOf('<', i);
    const textEnd = lt < 0 ? n : lt;
    if (textEnd > i && cell) addText(htmlEntities(s.slice(i, textEnd)));
    if (lt < 0) break;
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
    if (s[lt + 1] === '!' || s[lt + 1] === '?') { const e = s.indexOf('>', lt); i = e < 0 ? n : e + 1; continue; }
    const gt = tagEnd(s, lt + 1);
    if (gt === -2) break; // (an attribute value never closed: a browser takes the rest as that value)
    if (gt < 0) { if (cell) addText(htmlEntities(s.slice(lt))); break; }
    const body = s.slice(lt + 1, gt);
    i = gt + 1;
    const close = body[0] === '/';
    const m = /^\/?\s*([A-Za-z][A-Za-z0-9:-]*)/.exec(body);
    if (!m) { if (cell) addText(htmlEntities('<' + body + '>')); continue; }
    const tag = m[1].toLowerCase().replace(/^.*:/, '');
    if (!close && BLOCK_TEXT.has(tag) && !/\/\s*$/.test(body)) {
      // its text runs to its own end tag; a <style>'s text is kept for the class rules
      // (one written-out pattern for the end tags of every such element; the first of this element's own is taken)
      const re = /<\/\s*(?:[A-Za-z0-9-]+:)?(script|style|title|xml|template|textarea)\s*>/gi;
      re.lastIndex = i;
      let e = re.exec(s);
      while (e && e[1].toLowerCase() !== tag) e = re.exec(s);
      const inner = e ? s.slice(i, e.index) : s.slice(i);
      if (tag === 'style') { css += inner + '\n'; rules = null; }
      i = e ? e.index + e[0].length : n;
      continue;
    }
    const a = close ? {} : attrsOf(body.slice(m[0].length));
    if (tag === 'table') {
      if (close) { depth--; if (depth === 0) { endRow(); done = rowsOut.length > 0; } }
      else { depth++; }
      continue;
    }
    if (depth !== 1) { if (depth > 1 && cell && tag === 'br') addText('\n', true); continue; }
    if (tag === 'tr') { if (close) endRow(); else { endRow(); row = []; } continue; }
    if (tag === 'td' || tag === 'th') {
      if (close) { endCell(); continue; }
      if (!row) row = [];
      endCell();
      const span = (v) => { const x = parseInt(v, 10); return Number.isFinite(x) && x >= 1 ? Math.min(x, SPAN) : 1; };
      const st = styleOf(a);
      const al = (a.align || '').toLowerCase();
      cell = { segs: [], link: null, colspan: span(a.colspan), rowspan: span(a.rowspan), th: tag === 'th', base: { b: st.b, i: st.i, s: st.s }, align: st.align || (al === 'left' || al === 'right' || al === 'center' ? al : null) };
      continue;
    }
    if (!cell) continue;
    if (tag === 'br') { addText('\n', true); continue; }
    if (tag === 'a') { if (!close && a.href !== undefined && cell.link === null) cell.link = a.href; continue; }
    if (tag === 'p' || tag === 'div') { if (close) addText('\n', true); continue; }
    const kind = tag === 'b' || tag === 'strong' ? { b: true } : tag === 'i' || tag === 'em' ? { i: true } : tag === 's' || tag === 'strike' || tag === 'del' ? { s: true } : tag === 'span' || tag === 'font' || tag === 'u' || tag === 'sup' || tag === 'sub' ? {} : null;
    if (!kind) continue;
    if (close) { for (let k = fmt.length - 1; k >= 0; k--) if (fmt[k].tag === tag) { fmt.splice(k); break; } continue; }
    if (/\/\s*$/.test(body)) continue;
    if (fmt.length >= 64) continue; // (deeper nesting keeps the marks it has: a long chain of tags costs its length once)
    const st = styleOf(a);
    fmt.push({ tag, b: kind.b !== undefined ? kind.b : st.b, i: kind.i !== undefined ? kind.i : st.i, s: kind.s !== undefined ? kind.s : st.s });
  }
  if (!done && rowsOut.length === 0 && row) endRow();
  else if (!done) endRow();
  if (!rowsOut.length) return null;
  return { rows: rowsOut };
}
