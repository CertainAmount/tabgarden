// BibTeX to CSV or Excel: a field's value (as src/bib-read.js read it, braces kept) turned into the text of a cell.
// No DOM here. The rules (the page's, and research/bibtex-to-csv/check.py's, written apart):
// - url, doi, eprint, file and pdf stay as written (spaces at the ends taken off).
// - Other fields: accents (\' \` \^ \" \~ \= \. \u \v \H \c \k \r \d \b \t) put on the letter after them (that letter
//   alone, a braced group, or \i \j for i and j), as one character where Unicode has one (NFC); special letters
//   (\o \ss \ae \l \i …) and text commands (\textendash, \ldots …); \& \% \$ \# \_ \{ \} as those characters; \emph{…}
//   and the like taken away with their text kept, \url{…} as written inside, {\em …} and the like switches taken away;
//   braces taken away; "~" a space; each run of spaces one space, none at the ends.
// - Math between $ and $, and a command this page does not know (with the braced groups right after it), are kept as
//   written, and counted (counts.math, counts.commands). "--", "---", `` and '' stay as written.
// - author and editor: the names, split at " and " (any case) outside braces, each turned into text.
// Braces are paired first, in one pass (a brace after a backslash is a character, not a brace), so a group is gone
// through once whatever its depth; the reader has already refused values nested deeper than its limit.

export const AS_WRITTEN = new Set(['url', 'doi', 'eprint', 'file', 'pdf']);
const ACCENT = { "'": 0x301, '`': 0x300, '^': 0x302, '"': 0x308, '~': 0x303, '=': 0x304, '.': 0x307, u: 0x306, v: 0x30c, H: 0x30b, c: 0x327, k: 0x328, r: 0x30a, d: 0x323, b: 0x331, t: 0x361 };
const LETTER = {
  o: 'ø', O: 'Ø', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å', ss: 'ß', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ', dh: 'ð', DH: 'Ð', th: 'þ', TH: 'Þ', dj: 'đ', DJ: 'Đ', ng: 'ŋ', NG: 'Ŋ',
  ldots: '…', dots: '…', textellipsis: '…', textendash: '–', textemdash: '—', S: '§', P: '¶', copyright: '©', textcopyright: '©', textregistered: '®',
  texttrademark: '™', pounds: '£', textsterling: '£', textdollar: '$', textbackslash: '\\', textasciitilde: '~', textasciicircum: '^', textunderscore: '_',
  textbar: '|', textless: '<', textgreater: '>', textquoteleft: '‘', textquoteright: '’', textquotedblleft: '“', textquotedblright: '”',
  guillemotleft: '«', guillemotright: '»', textdegree: '°', dag: '†', ddag: '‡', textbullet: '•', LaTeX: 'LaTeX', TeX: 'TeX', BibTeX: 'BibTeX',
};
const SYMBOL = { '&': '&', '%': '%', $: '$', '#': '#', _: '_', '{': '{', '}': '}', ' ': ' ', '-': '', '/': '', ',': ' ' };
const UNWRAP = new Set(['emph', 'textit', 'textbf', 'textsc', 'textrm', 'texttt', 'textsf', 'textup', 'textsl', 'textmd', 'textnormal', 'mbox']);
const SWITCH = new Set(['em', 'it', 'bf', 'sc', 'rm', 'tt', 'sf', 'up', 'sl', 'md', 'normalfont', 'itshape', 'bfseries', 'scshape', 'upshape', 'rmfamily', 'ttfamily', 'sffamily', 'slshape', 'mdseries']);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isWs = (c) => c === 32 || c === 9 || c === 10 || c === 11 || c === 12;
const eats = (c) => c === 32 || c === 9 || c === 10; // the spaces a control word, an accent or a command's group passes over
const isLetter = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);

// each "{" -> the index of its "}" (a character after a backslash is not a brace); -1: never closed
function pairs(s) {
  const close = new Int32Array(s.length).fill(-1), stack = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 92) { i++; continue; }
    if (c === 123) stack.push(i); else if (c === 125 && stack.length) close[stack.pop()] = i;
  }
  return close;
}

class Tex {
  constructor(s, counts) { this.s = s; this.counts = counts; this.close = pairs(s); }
  count(k) { if (this.counts) this.counts[k]++; }
  // the "{" at i, inside a range ending at `to`: [where its text ends, the index after it]
  group(i, to) { const c = this.close[i]; return c >= 0 && c < to ? [c, c + 1] : [to, to]; }
  // a backslash at i: [name, the index after it (and after the spaces a control word passes over), spaces passed]
  command(i, to) {
    const s = this.s;
    if (i + 1 >= to) return ['', i + 1, false];
    if (isLetter(s.charCodeAt(i + 1))) {
      let j = i + 2;
      while (j < to && isLetter(s.charCodeAt(j))) j++;
      let k = j;
      while (k < to && eats(s.charCodeAt(k))) k++;
      return [s.slice(i + 1, j), k, k > j];
    }
    return [s[i + 1], i + 2, false];
  }
  // an accent's letter: [text, next] or [null, i]
  argument(i, to) {
    const s = this.s;
    while (i < to && eats(s.charCodeAt(i))) i++;
    if (i >= to) return [null, i];
    const c = s.charCodeAt(i);
    if (c === 123) { const [ce, e] = this.group(i, to); return [this.text(i + 1, ce), e]; }
    if (c === 92) { const [name, j] = this.command(i, to); return own(LETTER, name) ? [LETTER[name], j] : [null, i]; }
    if (c === 125) return [null, i];
    const cp = s.codePointAt(i), ch = String.fromCodePoint(cp);
    return [ch, i + ch.length];
  }
  text(from, to) {
    const s = this.s, out = [];
    let i = from;
    while (i < to) {
      const c = s.charCodeAt(i);
      if (c === 92) {
        const [name, j, ate] = this.command(i, to), alpha = name !== '' && isLetter(name.charCodeAt(0));
        if (own(ACCENT, name)) {
          const after = alpha ? j : i + 2, [arg, k] = this.argument(after, to);
          if (arg) {
            const cp = arg.codePointAt(0), first = String.fromCodePoint(cp), base = first === 'ı' ? 'i' : first === 'ȷ' ? 'j' : first;
            out.push((base + String.fromCharCode(ACCENT[name])).normalize('NFC') + arg.slice(first.length));
            i = k; continue;
          }
          this.count('commands'); // an accent on nothing: kept as written
          out.push(s.slice(i, after)); i = after; continue;
        }
        if (own(LETTER, name)) { out.push(LETTER[name]); i = j; continue; }
        if (!alpha && own(SYMBOL, name)) { out.push(SYMBOL[name]); i += 2; continue; }
        if (UNWRAP.has(name) || name === 'url') {
          if (j < to && s.charCodeAt(j) === 123) { const [ce, e] = this.group(j, to); out.push(name === 'url' ? s.slice(j + 1, ce) : this.text(j + 1, ce)); i = e; } else i = j;
          continue;
        }
        if (SWITCH.has(name)) { i = j; continue; }
        // a command not known here: it and the braced groups right after it, as written
        this.count('commands');
        const end = i + 1 + name.length;
        let k = end;
        while (k < to && eats(s.charCodeAt(k))) k++;
        if (k < to && s.charCodeAt(k) === 123) {
          while (k < to && s.charCodeAt(k) === 123) k = this.group(k, to)[1];
          out.push(s.slice(i, k)); i = k;
        } else { out.push(s.slice(i, end) + (ate ? ' ' : '')); i = j; }
        continue;
      }
      if (c === 36) { // $: math, to the next $ (a character after a backslash passed over), as written
        let k = i + 1;
        while (k < to && s.charCodeAt(k) !== 36) k += s.charCodeAt(k) === 92 ? 2 : 1;
        k = Math.min(k + 1, to);
        out.push(s.slice(i, k)); this.count('math');
        i = k; continue;
      }
      if (c === 123) { const [ce, e] = this.group(i, to); out.push(this.text(i + 1, ce)); i = e; continue; }
      if (c === 125) { i++; continue; }
      if (c === 126) { out.push(' '); i++; continue; }
      // a run of plain characters at once
      let k = i + 1;
      while (k < to) { const d = s.charCodeAt(k); if (d === 92 || d === 36 || d === 123 || d === 125 || d === 126) break; k++; }
      out.push(s.slice(i, k)); i = k;
    }
    return out.join('');
  }
}

// runs of spaces one space, none at the ends (by one pass: no expression over the user's text)
export function squeeze(s) {
  const out = [];
  let i = 0;
  const n = s.length;
  while (i < n && isWs(s.charCodeAt(i))) i++;
  let start = i, space = false;
  for (; i < n; i++) {
    if (isWs(s.charCodeAt(i))) { if (!space) { out.push(s.slice(start, i)); space = true; } } else if (space) { out.push(' '); start = i; space = false; }
  }
  if (!space) out.push(s.slice(start, n));
  return out.join('');
}
const trim = (s) => { let a = 0, b = s.length; while (a < b && isWs(s.charCodeAt(a))) a++; while (b > a && isWs(s.charCodeAt(b - 1))) b--; return s.slice(a, b); };
export const texText = (raw, counts) => { const t = new Tex(raw, counts); return squeeze(t.text(0, raw.length)); };

// the names of an author or editor value, as written: split at " and " (spaces before and after, any case) outside
// braces (every brace counts, after a backslash too); a name of spaces only is no name
export function splitNames(raw) {
  const out = [], n = raw.length;
  let depth = 0, cur = 0, i = 0;
  while (i < n) {
    const c = raw.charCodeAt(i);
    if (c === 123) depth++;
    else if (c === 125) depth--;
    else if (depth === 0 && isWs(c)) {
      let k = i;
      while (k < n && isWs(raw.charCodeAt(k))) k++;
      // "and" (any case) and at least one space after it
      if (k + 3 < n && (raw.charCodeAt(k) | 32) === 97 && (raw.charCodeAt(k + 1) | 32) === 110 && (raw.charCodeAt(k + 2) | 32) === 100 && isWs(raw.charCodeAt(k + 3))) {
        out.push(raw.slice(cur, i));
        let e = k + 3;
        while (e < n && isWs(raw.charCodeAt(e))) e++;
        cur = i = e;
        continue;
      }
      i = k; continue;
    }
    i++;
  }
  out.push(raw.slice(cur));
  return out.filter((x) => trim(x) !== '');
}
export const namesOf = (raw, counts) => splitNames(raw).map((x) => texText(x, counts));
// the text of a field's cell (author and editor: the names joined with "; ")
export function cellOf(field, raw, counts) {
  if (AS_WRITTEN.has(field)) return trim(raw);
  if (field === 'author' || field === 'editor') return namesOf(raw, counts).join('; ');
  return texText(raw, counts);
}
