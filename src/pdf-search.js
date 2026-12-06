// Search Text in Multiple PDFs: how the words typed and the text of a page are made comparable, and how every word is
// found in one pass over a page's text. No DOM and no PDF reading here (the reader is src/pdf-search-read.js, which hands
// over each page's text as lines; src/pdf-search-worker.js runs both off the page's thread); the Node tests
// (tests/pdf-search.mjs) call it directly.
//
// The same rules for the words and the text (so a word typed one way finds the text written another way):
//   1. NFKC (Unicode Standard Annex #15): ligatures (U+FB01 -> "fi"), full-width letters, Hangul written as separate
//      jamo (composed to syllables), compatibility characters
//   2. hyphens and dashes U+2010 to U+2015 and the minus sign U+2212 -> "-"
//   3. unless "Match case" is on, lower case, one code point at a time (final sigma folded to sigma)
//   4. invisible characters out: U+200B to U+200F, U+FEFF, the soft hyphen U+00AD
//   5. runs of white space (and line breaks) -> one space
// A line break of the page is read both ways where it may be either (each place counted once):
//   - a line ending in a hyphen after a letter or digit, the next line starting with a letter or digit ("inter-" /
//     "national", "1234-" / "7845"): the word joined without the hyphen ("international") and with it ("inter-national")
//   - a line break between two Korean, Chinese or Japanese letters: joined ("검색도구") and with a space ("검색 도구")
//   - any other line break: one space
// The page's text is read twice at most (once each way, only when the page has such a line break), however many words
// there are: an Aho-Corasick automaton (A. V. Aho and M. J. Corasick, "Efficient string matching", CACM 18(6), 1975)
// holds all the words. No regular expression runs over the words typed; those over the page's text have no nested or
// overlapping repeats (they do not go back over the text).
// Counting: the same word is counted from the left without overlaps ("aa" in "aaaa" is 2); different words are counted
// each on its own, also where they overlap. With "Whole words only" a word must not have a letter, digit or combining
// mark (\p{L}\p{N}\p{M}) next to it, on each side where the word itself ends in one ("C++", "#1" are checked on their
// letter side only).

export const LIMITS = {
  terms: 50,          // words at once (the columns of files.csv grow with them)
  termChars: 200,     // letters of one word once made comparable
  context: 60,        // letters of text kept before and after each find
  pageRows: 10000,    // finds of one page kept with their text for matches.csv (the others of that page are counted)
};
export const BREAK = { plain: 0, hyphen: 1, cjk: 2 };

const DASHES = /[\u2010-\u2015\u2212]/g;
const INVISIBLE = /[\u200b-\u200f\ufeff\u00ad]/g;
const SPACES = /\s+/g;
const LETTER_DIGIT = /[\p{L}\p{N}]/u;
const WORD = /^[\p{L}\p{N}\p{M}]$/u;
const CJK = /^[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]$/u;

// steps 1, 2, 4 and 5 (not the case): the text shown around each find is this, in its own case
export const tidy = (s) => String(s).normalize('NFKC').replace(DASHES, '-').replace(INVISIBLE, '').replace(SPACES, ' ').trim();

// step 3, one code point at a time, with where each letter of the result came from (a letter whose lower case is longer
// or shorter, such as U+0130, keeps the places right). -> { text, from: Int32Array(text.length + 1) | null (same places) }
// toLowerCase looks at the letters around only for the final sigma (ECMA-262 String.prototype.toLowerCase, Unicode
// SpecialCasing Final_Sigma), which is folded to sigma here anyway, so the whole string at once gives the same letters as
// one code point at a time; only a letter whose lower case has another length (U+0130) needs the slow way with places.
export function fold(s) {
  const low = s.toLowerCase();
  if (low.length === s.length) return { text: low.indexOf('ς') >= 0 ? low.replace(/ς/g, 'σ') : low, from: null };
  const out = [], from = [];
  for (let i = 0; i < s.length;) {
    const cp = s.codePointAt(i), w = cp > 0xffff ? 2 : 1;
    const one = cp === 0x3a3 || cp === 0x3c2 ? 'σ' : String.fromCodePoint(cp).toLowerCase();
    out.push(one);
    for (let k = 0; k < one.length; k++) from.push(i);
    i += w;
  }
  from.push(s.length);
  return { text: out.join(''), from: Int32Array.from(from) };
}

// ---------- the words typed ----------
// One word or phrase a line. -> { terms: [{ typed, key }], empty, merged } or { error: { code, … } }
//   empty: lines with nothing left once made comparable (only spaces or invisible characters); merged: lines that are the
//   same word as one before once made comparable (both counted, said on the page)
export function prepareTerms(text, { matchCase = false } = {}, limits = LIMITS) {
  const lines = String(text || '').split(/\r\n|\r|\n/);
  const terms = [], seen = new Map();
  let empty = 0, merged = 0, blank = 0;
  for (const line of lines) {
    const typed = line.trim();
    if (!typed) { blank++; continue; }
    const t = tidy(typed);
    const key = matchCase ? t : fold(t).text;
    if (!key) { empty++; continue; }
    if (seen.has(key)) { merged++; continue; }
    if (key.length > limits.termChars) return { error: { code: 'term-long', typed, limit: limits.termChars, length: key.length } };
    seen.set(key, terms.length);
    terms.push({ typed, key });
  }
  if (terms.length > limits.terms) return { error: { code: 'terms-many', count: terms.length, limit: limits.terms } };
  return { terms, empty, merged, blank };
}

// ---------- the automaton ----------
// All words in one trie with failure links; a state's out link is the next state down its failure chain that ends a
// word. Transitions: a typed array for the start state (any UTF-16 unit), a Map for the others.
export function compile(terms) {
  const root = new Int32Array(65536).fill(-1);
  const next = new Map();
  const word = [-1], fail = [0], out = [0], depth = [0];
  let n = 1;
  const key = (s, c) => s * 65536 + c;
  terms.forEach((t, id) => {
    let s = 0;
    for (let i = 0; i < t.key.length; i++) {
      const c = t.key.charCodeAt(i);
      let to = s === 0 ? root[c] : next.get(key(s, c));
      if (to === undefined || to < 0) { to = n++; word.push(-1); fail.push(0); out.push(0); depth.push(depth[s] + 1); if (s === 0) root[c] = to; else next.set(key(s, c), to); }
      s = to;
    }
    word[s] = id;
  });
  // failure links, breadth first
  const kids = new Map(); // state -> [[c, to]]
  for (let c = 0; c < 65536; c++) if (root[c] > 0) { if (!kids.has(0)) kids.set(0, []); kids.get(0).push([c, root[c]]); }
  for (const [k, to] of next) { const s = Math.floor(k / 65536); if (!kids.has(s)) kids.set(s, []); kids.get(s).push([k % 65536, to]); }
  const queue = [];
  for (const [, to] of kids.get(0) || []) { fail[to] = 0; queue.push(to); }
  const step = (s, c) => { for (;;) { const to = s === 0 ? root[c] : next.get(key(s, c)); if (to !== undefined && to >= 0) return to; if (s === 0) return 0; s = fail[s]; } };
  for (let q = 0; q < queue.length; q++) {
    const s = queue[q];
    for (const [c, to] of kids.get(s) || []) {
      fail[to] = step(fail[s], c);
      out[to] = word[fail[to]] >= 0 ? fail[to] : out[fail[to]];
      queue.push(to);
    }
  }
  const W = Int32Array.from(word), F = Int32Array.from(fail), O = Int32Array.from(out);
  const edge = terms.map((t) => [isWord(t.key, 0, 1), isWord(t.key, t.key.length - 1, -1)]);
  return { terms, states: n, root, next, word: W, fail: F, out: O, edge,
    // the state after reading unit c in state s
    go(s, c) { for (;;) { const to = s === 0 ? root[c] : next.get(s * 65536 + c); if (to !== undefined && to >= 0) return to; if (s === 0) return 0; s = F[s]; } } };
}

// is the code point at i (dir 1: starting at i; dir -1: ending at i) a letter, digit or mark
function isWord(s, i, dir) {
  if (i < 0 || i >= s.length) return false;
  let cp = s.charCodeAt(i);
  if (dir < 0 && cp >= 0xdc00 && cp <= 0xdfff && i > 0) { const hi = s.charCodeAt(i - 1); if (hi >= 0xd800 && hi <= 0xdbff) cp = s.codePointAt(i - 1); }
  else if (dir > 0 && cp >= 0xd800 && cp <= 0xdbff) cp = s.codePointAt(i);
  return WORD.test(String.fromCodePoint(cp));
}
const isCjk = (s, i, dir) => {
  if (i < 0 || i >= s.length) return false;
  let cp = s.charCodeAt(i);
  if (dir < 0 && cp >= 0xdc00 && cp <= 0xdfff && i > 0) cp = s.codePointAt(i - 1);
  else if (dir > 0 && cp >= 0xd800 && cp <= 0xdbff) cp = s.codePointAt(i);
  return CJK.test(String.fromCodePoint(cp));
};

// ---------- one page ----------
// lines: the page's lines as read (each a string). -> { text, breaks: Int32Array (places of the line breaks in text),
// kinds: Uint8Array (BREAK of each), hasText }: text is the page made comparable but for the case, lines joined by "\n"
export function pageText(lines) {
  const kept = [];
  for (const l of lines) { const t = tidy(l); if (t) kept.push(t); }
  const text = kept.join('\n');
  const breaks = new Int32Array(Math.max(0, kept.length - 1)), kinds = new Uint8Array(breaks.length);
  let at = 0;
  for (let k = 0; k + 1 < kept.length; k++) {
    at += kept[k].length;
    breaks[k] = at;
    const a = kept[k], b = kept[k + 1];
    if (a.length >= 2 && a.charCodeAt(a.length - 1) === 45 && isLetterDigit(a, a.length - 2, -1) && isLetterDigit(b, 0, 1)) kinds[k] = BREAK.hyphen;
    else if (isCjk(a, a.length - 1, -1) && isCjk(b, 0, 1)) kinds[k] = BREAK.cjk;
    at += 1;
  }
  return { text, breaks, kinds, hasText: LETTER_DIGIT.test(text) };
}
function isLetterDigit(s, i, dir) {
  let cp = s.charCodeAt(i);
  if (dir < 0 && cp >= 0xdc00 && cp <= 0xdfff && i > 0) cp = s.codePointAt(i - 1);
  else if (dir > 0 && cp >= 0xd800 && cp <= 0xdbff) cp = s.codePointAt(i);
  return LETTER_DIGIT.test(String.fromCodePoint(cp));
}

// One way of reading the page (way 1: special breaks joined; way 2: hyphen kept, CJK break a space; plain breaks a
// space both ways), from the folded text, with the place in the folded text of each unit (Int32Array, one more at the end)
function readWay(t, breaks, kinds, way) {
  const parts = [], from = new Int32Array(t.length + 1);
  let n = 0, last = 0;
  for (let k = 0; k < breaks.length; k++) {
    const b = breaks[k], kind = kinds[k];
    let end = b;
    if (way === 1 && kind === BREAK.hyphen) end = b - 1; // the hyphen goes
    parts.push(t.slice(last, end));
    for (let i = last; i < end; i++) from[n++] = i;
    if (kind === BREAK.plain || (way === 2 && kind === BREAK.cjk)) { parts.push(' '); from[n++] = b; }
    if (way === 2 && kind === BREAK.hyphen) { /* the hyphen stays (in the slice above), the break goes */ }
    last = b + 1;
  }
  parts.push(t.slice(last));
  for (let i = last; i < t.length; i++) from[n++] = i;
  from[n] = t.length;
  return { s: parts.join(''), from: from.subarray(0, n + 1) };
}

// Finds every word on one page.
//   m: compile() of the words; page: pageText(); opts: { matchCase, wholeWord, context }; keep: how many finds of this page
//   to return with their text (the rest are counted only)
// -> { counts: Int32Array (finds of each word), across: Int32Array (of them, over a line break), hits: [{ term, at, end,
//    across, before, match, after, more: [text before cut, text after cut] }] (the first `keep` finds as they end on the
//    page, in page order), units: units read (for the time measures) }
// Memory: the page's text and its readings, the finds over a line break read both ways, and `keep` finds; the other finds
// are counted as they come and not kept (2026-12-06: a page of 3,000,000 letters with millions of finds grew a Node
// process by 673 MiB when every find was kept; tests/hostile.mjs).
export function searchPage(m, page, { matchCase = false, wholeWord = false, context = LIMITS.context } = {}, keep = Infinity) {
  const T = m.terms.length;
  const counts = new Int32Array(T), across = new Int32Array(T);
  const D = page.text;
  if (!T || !D) return { counts, across, hits: [], units: 0 };
  const f = matchCase ? { text: D, from: null } : fold(D);
  const specialAt = [];
  for (let k = 0; k < page.breaks.length; k++) if (page.kinds[k] !== BREAK.plain) specialAt.push(page.breaks[k]);
  let units = 0;
  // one reading of the page: each find (whole words checked in that reading) as take(word, start, end) in places of D
  const pass = (way, take) => {
    const r = readWay(f.text, page.breaks, page.kinds, way);
    const s = r.s, toF = r.from, toD = f.from;
    const dOf = (i) => { const x = toF[i]; return toD ? toD[x] : x; };
    units += s.length;
    let st = 0;
    for (let i = 0; i < s.length; i++) {
      st = m.go(st, s.charCodeAt(i));
      for (let o = m.word[st] >= 0 ? st : m.out[st]; o > 0; o = m.out[o]) {
        const id = m.word[o], a = i + 1 - m.terms[id].key.length, e = i + 1;
        if (wholeWord) {
          const [first, lastW] = m.edge[id];
          if (first && isWord(s, a - 1, -1)) continue;
          if (lastW && isWord(s, e, 1)) continue;
        }
        take(id, dOf(a), endOf(D, dOf(e - 1)));
      }
    }
  };
  // reading 1 (special line breaks joined) gives only the finds that run over such a break: the others are the same in
  // reading 2. They are put in among the finds of reading 2 where they end.
  const extra = [];
  if (specialAt.length) pass(1, (id, a, e) => { if (crosses(specialAt, a, e)) extra.push([e, a, id]); });
  extra.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  // each word from the left without overlaps (a find of the same word starts at or after the end of the one before)
  const lastEnd = new Float64Array(T).fill(-1);
  const kept = [];
  const accept = (id, a, e) => {
    if (a < lastEnd[id]) return;
    lastEnd[id] = e;
    counts[id]++;
    const over = crosses(page.breaks, a, e);
    if (over) across[id]++;
    if (kept.length < keep) kept.push([a, e, id, over]);
  };
  let x = 0;
  const flush = (upto) => { for (; x < extra.length && extra[x][0] <= upto; x++) accept(extra[x][2], extra[x][1], extra[x][0]); };
  pass(2, (id, a, e) => { flush(e); accept(id, a, e); });
  flush(Infinity);
  kept.sort((p, q) => p[0] - q[0] || p[2] - q[2]);
  const hits = kept.map(([a, e, id, over]) => ({ term: id, at: a, end: e, across: over, before: shown(D, Math.max(0, a - context), a, -1), match: shown(D, a, e, 0), after: shown(D, e, Math.min(D.length, e + context), 1), more: [a > context, e + context < D.length] }));
  return { counts, across, hits, units };
}
// the end (exclusive) in D of the unit at place i: after a UTF-16 pair, both halves
function endOf(D, i) { const c = D.charCodeAt(i); return c >= 0xd800 && c <= 0xdbff && i + 1 < D.length ? i + 2 : i + 1; }
// a line break inside [a, e) (binary search in the sorted places)
function crosses(breaks, a, e) {
  let lo = 0, hi = breaks.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (breaks[mid] < a) lo = mid + 1; else hi = mid; }
  return lo < breaks.length && breaks[lo] < e;
}
// the text of D from a to b as shown: line breaks as spaces, not starting or ending inside a UTF-16 pair (side -1: the
// text before a find, cut at its start; 1: after, cut at its end)
function shown(D, a, b, side) {
  if (side < 0 && a > 0) { const c = D.charCodeAt(a); if (c >= 0xdc00 && c <= 0xdfff) a++; }
  if (side > 0 && b < D.length) { const c = D.charCodeAt(b - 1); if (c >= 0xd800 && c <= 0xdbff) b--; }
  return D.slice(a, b).replace(/\n/g, ' ');
}
