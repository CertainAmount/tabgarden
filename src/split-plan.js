// Split PDF's plan: which pages go into which new file, what the files are called, and the sentences about what they do not
// hold. No DOM and no words of its own here (T, the page's strings, and fmt, src/common.js, are passed in): the page
// (src/tools/split-pdf.js) and the Node tests (tests/split-pdf-ways.mjs) run the same code.

// ---------- the Pages field ----------
// What a keyboard, a word processor or a pasted list puts in place of 0-9 - , ; is read as those: full-width digits and
// marks (the Japanese and Korean keyboards), the ideographic comma, the wave dashes, hyphens, en and em dash, minus, and the
// long mark a Japanese keyboard gives for "-"
const DASH = /[\u2010-\u2015\u2043\u2212\u301c\u30fc\uff0d\uff5e\ufe58\ufe63~]/g;
export const plainRanges = (text) => String(text).replace(/[\uff10-\uff19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(DASH, '-').replace(/[\uff0c\u3001]/g, ',').replace(/\uff1b/g, ';').replace(/[\u00a0\u3000]/g, ' ');
// A part that is not a page or a range: code 'range' (info.part) or 'out' (past the last page: info.part, info.n)
export class PagesError extends Error { constructor(code, info) { super(code); this.name = 'PagesError'; this.code = code; this.info = info; } }
// "1-3, 5, 8-" -> zero-based indices within [0, n)
export function parseRanges(text, n) {
  const out = [];
  for (const typed of String(text).split(/[,\uff0c\u3001]/).map((s) => s.trim()).filter(Boolean)) {
    const part = plainRanges(typed), m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    let a, b;
    if (m && (m[1] || m[2])) { a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : n; } // ("-" alone says no page)
    else if (/^\d+$/.test(part)) { a = b = +part; }
    else throw new PagesError('range', { part: typed });
    if (m && !m[2] && a > n) throw new PagesError('out', { part: typed, n }); // "20-" of 12 pages: past the end, not upside down
    if (a < 1 || a > b) throw new PagesError('range', { part: typed });
    if (b > n) throw new PagesError('out', { part: typed, n });
    for (let i = a; i <= b; i++) out.push(i - 1);
  }
  return out;
}
// "1-3; 4-10; 11-" -> one list of indices per range group (";" starts the next file). Without ";" this is one group.
// Empty groups ("1-3;" or ";;") are skipped like empty commas
export const parseGroups = (text, n) => String(text).split(/[;\uff1b]/).map((g) => parseRanges(g, n)).filter((g) => g.length);
// "1-3", "5", "8-9, 12" for a sorted or unsorted list of 0-based pages, in the order given
export function rangesText(idx) {
  const out = [];
  for (let k = 0; k < idx.length; k++) { let e = k; while (e + 1 < idx.length && idx[e + 1] === idx[e] + 1) e++; out.push(e > k ? `${idx[k] + 1}-${idx[e] + 1}` : `${idx[k] + 1}`); k = e; }
  return out.join(', ');
}
// the pages that stand more than once in the plan: [[pages in more than one file], [pages twice in the same file]], sorted
export function repeated(files) {
  const seen = new Set(), across = new Set(), inside = new Set();
  for (const f of files) { const own = new Set(); for (const i of f) { if (own.has(i)) inside.add(i); own.add(i); } for (const i of own) { if (seen.has(i)) across.add(i); seen.add(i); } }
  const sorted = (s) => [...s].sort((a, b) => a - b);
  return [sorted(across), sorted(inside)];
}
// What Start makes of the field and the box, as lists of 0-based pages per file ({ files, every: each page its own file }),
// or { error: PagesError } or { none: true } (no page in it: only commas)
export function planOf(text, n, eachOne) {
  const t = text.trim();
  if (!t) return { files: [...Array(n).keys()].map((i) => [i]), every: true };
  let groups;
  try { groups = parseGroups(t, n); } catch (e) { if (!(e instanceof PagesError)) throw e; return { error: e }; }
  const idx = groups.flat();
  if (!idx.length) return { none: true };
  if (eachOne) return { files: idx.map((i) => [i]), every: true };
  return { files: groups.length > 1 ? groups : [idx] };
}
// three parts that fit a file of n pages ("1-4; 5-8; 9-" for 12); before a file is chosen, a general example
export function suggest(n) {
  if (!(n >= 1)) return '1-3; 4-10; 11-';
  if (n <= 3) return Array.from({ length: n }, (_, k) => k + 1).join('; ');
  const a = Math.ceil(n / 3), b = Math.ceil((2 * n) / 3);
  const part = (x, y) => (x === y ? `${x}` : `${x}-${y}`);
  return `${part(1, a)}; ${part(a + 1, b)}; ${b + 1 === n ? n : `${b + 1}-`}`;
}

// ---------- the ✂ marks ----------
// The plan as files of pages in order when the ✂ marks can stand for it: every page at most once, rising from the first
// file to the last (pages may be left out between and inside files: "2-3; 7-"). null when they cannot (a page twice,
// pages out of order, an error): the marks are then off and a line says why, and pressing one changes nothing.
export function groupsOf(plan) {
  if (!plan.files) return null;
  const flat = plan.files.flat();
  for (let k = 1; k < flat.length; k++) if (flat[k] <= flat[k - 1]) return null;
  return plan.files.map((f) => [...f]);
}
// the pages (1-based) after which a file ends, but for the last file: where the marks show as pressed
export const cutsOf = (groups) => groups.slice(0, -1).map((g) => g[g.length - 1] + 1);
// the field's text for cuts after these pages (1-based) of an n-page file, all pages kept
export function cutsText(cuts, n) {
  const ends = [...new Set(cuts)].filter((c) => c >= 1 && c < n).sort((a, b) => a - b).concat(n);
  let a = 1;
  return ends.map((e) => { const t = e > a ? `${a}-${e}` : `${a}`; a = e + 1; return t; }).join('; ');
}
// Pressing ✂ after page p (1-based): the files keep the pages they had (a left-out page stays out); only the split
// between the last kept page up to p and the first kept page after it is added or taken away. Returns the new field
// text, or { why } when nothing can change there. An empty field (every page its own file) becomes two files at p.
export function cutAt(text, n, eachOne, p) {
  if (!text.trim()) return cutsText([p], n);
  const groups = groupsOf(planOf(text, n, eachOne));
  if (!groups) return { why: 'off' };
  const left = groups.flat().filter((i) => i < p), right = groups.flat().filter((i) => i >= p);
  if (!left.length || !right.length) return { why: 'none' };
  const a = left[left.length - 1], b = right[0];
  const gi = groups.findIndex((g) => g.includes(a)), gj = groups.findIndex((g) => g.includes(b));
  if (gi === gj) { const g = groups[gi], k = g.indexOf(b); groups.splice(gi, 1, g.slice(0, k), g.slice(k)); } // split there
  else groups.splice(gi, 2, groups[gi].concat(groups[gj])); // join the two files
  return groups.map(rangesText).join('; ');
}

// ---------- the other ways ----------
// every `size` pages: "3" (or full-width) -> a whole number from 1, null when it is not one
export function pagesPerFile(text) { const t = plainRanges(text).trim(); return /^\d{1,9}$/.test(t) && +t >= 1 ? +t : null; }
export const everyPages = (n, size) => Array.from({ length: Math.ceil(n / size) }, (_, k) => Array.from({ length: Math.min(size, n - k * size) }, (__, i) => k * size + i));
// One file for each bookmark of the list (src/pdf-split.js bookmarksOf), from its page to the page before the next one's.
// Pages before the first bookmark get a file of their own, so no page is lost. -> { files, names: [the bookmark's part of
// the file name, null for the pages before the first], titles, front: how many pages that file has, same: titles of
// bookmarks that start on a page an earlier one in the list starts on, lost: titles that lead to no page, low: [{ title, page }] that
// start lower than the first quarter of their page }; files is empty when no bookmark leads to a page
export function byBookmarks(marks, n) {
  const at = new Map(), same = [], lost = [], low = [];
  for (const m of marks.list) {
    if (m.page === null || !(m.page < n)) lost.push(m.title);
    else if (at.has(m.page)) same.push(m.title);
    else { at.set(m.page, m); if (m.low) low.push({ title: m.title, page: m.page + 1 }); }
  }
  const starts = [...at.keys()].sort((a, b) => a - b), files = [], names = [], titles = [];
  const add = (a, b, m) => { files.push(Array.from({ length: b - a }, (_, i) => a + i)); names.push(m ? m.stem : null); titles.push(m ? m.title : ''); };
  if (starts.length && starts[0] > 0) add(0, starts[0], null);
  starts.forEach((a, k) => add(a, k + 1 < starts.length ? starts[k + 1] : n, at.get(a)));
  return { files, names, titles, front: starts.length ? starts[0] : 0, same, lost, low };
}

// ---------- names ----------
const utf8 = new TextEncoder();
// the chosen file's name (src/common.js baseName) cut so that what is added still fits the 255 bytes a file system allows
const cutTo = (stem, bytes) => { let s = [...stem]; while (utf8.encode(s.join('')).length > bytes) s = s.slice(0, -1); return s.join('').trim() || 'file'; };
// The names of the new files, no two alike: `-p001` for single pages (as many digits as the last page of the file has, at
// least three, so that they sort in page order), `-part1` for the rest, `-01-<bookmark>` by bookmarks. The same page asked
// for twice: `-p001`, `-p001-2`
export function fileNames(stem, plan, n) {
  const s = cutTo(stem, plan.names ? 100 : 200), w = String(plan.files.length).length, digits = Math.max(3, String(n).length), seen = new Map();
  if (!plan.every && !plan.names && plan.files.length === 1) return [`${s}-extract.pdf`];
  return plan.files.map((f, k) => {
    if (plan.names) return `${s}-${String(k + 1).padStart(Math.max(2, w), '0')}-${plan.names[k] === null ? 'before-first-bookmark' : plan.names[k]}.pdf`;
    if (!plan.every) return `${s}-part${String(k + 1).padStart(w, '0')}.pdf`;
    const p = String(f[0] + 1).padStart(digits, '0'), c = (seen.get(p) || 0) + 1;
    seen.set(p, c);
    return `${s}-p${p}${c > 1 ? `-${c}` : ''}.pdf`;
  });
}
export const zipName = (stem, plan) => `${cutTo(stem, plan.names ? 100 : 200)}-${plan.every ? 'pages' : 'parts'}.zip`;

// ---------- what to say about the new files: mostly what they do not hold ----------
// names in a sentence: the first five, then (+ the rest counted)
export const listNames = (names) => names.slice(0, 5).join(', ') + (names.length > 5 ? ` (+${names.length - 5})` : '');
// one line for each thing src/pdf-split.js leftOf counted: [the count, a list or a yes; the string for several (or for a
// yes); the string for one]. tests/split-pdf-ways.mjs puts a value in each of leftOf's counts and wants a line with it
export const LEFT = [
  [(l) => l.unsure, 'spLUnsure'], [(l) => l.layers, 'spLLayers'], [(l) => l.hidden, 'spLHidden'],
  [(l) => l.bookmarks, 'spLMarks', 'spLMarksOne'], [(l) => l.links, 'spLLinks', 'spLLinksOne'], [(l) => l.buttons, 'spLButtons', 'spLButtonsOne'], [(l) => l.labels, 'spLLabels'],
  [(l) => l.places, 'spLPlaces', 'spLPlacesOne'], [(l) => l.view, 'spLView'], [(l) => l.files, 'spLFiles', 'spLFilesOne'], [(l) => l.xfa, 'spLXfa'], [(l) => l.fields, 'spLFields', 'spLFieldsOne'], [(l) => l.bare, 'spLBare', 'spLBareOne'], [(l) => l.cleared, 'formCleared', 'formClearedOne'],
  [(l) => l.signatures, 'spLSigned', 'spLSignedOne'], [(l) => l.tags, 'spLTags'], [(l) => l.actions, 'spLActions', 'spLActionsOne'], [(l) => l.threads, 'spLThreads', 'spLThreadsOne'],
  [(l) => l.xmp, 'spLXmp'], [(l) => l.intents, 'spLIntents'], [(l) => l.other, 'spLOther'],
];
export function leftLines(left, T, fmt, file) {
  const out = [];
  for (const [of, many, one] of LEFT) {
    const v = of(left), n = Array.isArray(v) ? v.length : Number(v);
    if (!n) continue;
    const list = !Array.isArray(v) ? '' : typeof v[0] === 'number' ? rangesText(v.map((p) => p - 1)) : listNames(v.map((x) => x || T.spLNoName)); // (numbers: pages)
    out.push(fmt(T[n === 1 && one ? one : many], { n: n.toLocaleString('en-US'), file, list, fields: list }));
  }
  return out;
}

// ---------- the size per file ----------
// The limit as typed: a number with an optional unit (KB or MB, any case, after the number); a comma is read as the
// decimal point ("4,5" = 4.5) unless it separates groups of three digits ("1,500" = 1500). unit: the select's unit, used
// when none is typed. MB = 1,000,000 bytes and KB = 1,000 bytes, as Compress PDF reads its size limit
// (src/compress-core.js parseLimit, the same rules; tests/split-pdf-size.mjs compares the two): a form that counts a
// megabyte as 1,048,576 bytes takes a file within the smaller reading too. Returns { bytes, value, unit }, { bytes: 0 }
// for empty text, or null when the text is not such a number at least 1 byte.
export function parseSize(text, unit) {
  let t = String(text || '').trim().replace(/\s+/g, '');
  if (t === '') return { bytes: 0 };
  const m = t.match(/^(.*?)(kb|mb)$/i);
  if (m) { t = m[1]; unit = m[2].toUpperCase(); }
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
  else if (/^\d*,\d+$/.test(t)) t = t.replace(',', '.');
  if (!/^(\d+(?:\.\d*)?|\.\d+)$/.test(t)) return null;
  const value = Number(t), bytes = Math.floor(Math.round(value * (unit === 'MB' ? 1e6 : 1e3) * 1000) / 1000); // 4.1 x 1e6 is 4099999.9999999995 in floating point
  if (!Number.isFinite(value) || !(bytes >= 1)) return null;
  return { bytes, value, unit: unit === 'MB' ? 'MB' : 'KB' };
}
