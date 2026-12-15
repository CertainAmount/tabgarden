// The page estimate of a WordprocessingML document, shared by Word Comments to Excel (src/word-comments-read.js) and
// Word Tracked Changes to Excel (src/word-changes-read.js). No DOM here. A .docx stores no page numbers; when Word saves
// it leaves w:lastRenderedPageBreak where a page began in its last layout (ECMA-376 Part 1, 17.3.3.13) and the page
// count of that layout in docProps/app.xml (Pages, 22.2.2.18). The count here is the one of
// research/word-comments-to-excel/pages.py: a page starts at such a mark or at an explicit page start (w:br
// type="page", 17.3.3.1; pageBreakBefore, 17.3.1.23; a section that starts on a new page, 17.6.22), a mark right after
// an explicit start (nothing shown between them) is the same start, and nothing starts a page before the first shown
// text. A table row (one not inside another table's cell) counts once, at its start, however many cells hold a mark.
// Text boxes, headers, footers and notes are not counted.
import { kid, attr } from './docx/xml.js';

export const PAGE_HEAD = 'Page (as last saved, estimated)';

// what counts as shown (beside w:t text that is not all white space)
export const PAGE_SHOWN = new Set(['w:drawing', 'w:pict', 'w:sym', 'w:object', 'w:tab']);
// a mark anywhere inside x, text boxes left out (for a table row)
export const hasMark = (x) => { for (const y of x.k) if (typeof y !== 'string' && y.n !== 'w:txbxContent' && (y.n === 'w:lastRenderedPageBreak' || hasMark(y))) return true; return false; };

// the running count: mark() at a page mark, hard() at an explicit page start, shown() at anything shown
export function pageCounter() {
  const pg = { page: 1, content: false, afterHard: false, marks: 0 };
  return {
    get page() { return pg.page; },
    get marks() { return pg.marks; },
    mark() { pg.marks++; if (pg.content && !pg.afterHard) { pg.page++; pg.content = false; } },
    hard() { if (pg.content) pg.page++; pg.content = false; pg.afterHard = true; },
    shown() { pg.content = true; pg.afterHard = false; },
  };
}

// Pages Word stored when it last saved (docProps/app.xml, parsed), or null
export function storedPages(app) {
  if (!app) return null;
  const p = kid(app, 'ep:Pages'); const t = p ? p.k.join('').trim() : '';
  return /^\d{1,7}$/.test(t) ? Number(t) : null;
}

// Page is given only when the count can be checked against Word's: page marks and the count they give = the count
// Word stored, or a stored count of 1 and a count of 1 (with or without marks). Otherwise the column stays empty and
// the reason is said: 'mismatch' (the count differs from Word's), 'no-count' (marks, but no stored count to check
// them against), 'no-marks' (no marks, and Word stored no count or more than one page).
export const pageMode = (marks, stored, counted) => ((marks > 0 && stored != null && counted === stored) || (stored === 1 && counted === 1) ? 'estimated'
  : stored != null && counted !== stored && (marks > 0 || stored === 1) ? 'mismatch' : marks > 0 ? 'no-count' : 'no-marks');

// what each file's page state says ({counted pages}, {stored pages}: "1 page" or "N pages"; {stored}: the number). A file
// Word stored as 1 page with no page marks is 'estimated' too (pageMode), but nothing was estimated from marks there:
// it gets its own words ('one-page'), so the sentence never names marks the file does not hold.
export const PAGE_TEXT = {
  estimated: 'Page estimated from the page marks; the count agrees with the {stored pages} Word stored',
  'one-page': 'Page is 1 throughout the main text: Word stored 1 page when it last saved the file, and the file holds no page marks',
  mismatch: 'Page left empty: the page marks and breaks give {counted pages}, Word stored {stored}; the estimate cannot be trusted',
  'no-count': 'Page left empty: the file does not say how many pages Word counted, so the page marks ({counted pages}) cannot be checked',
  'no-marks': 'Page left empty: the file holds no page marks from Word\'s last layout',
};
// "1 page" / "N pages" (shown: the number as written, e.g. the page's 1,234); the screen notes of both pages use it too
export const pagesWord = (n, shown = String(n)) => (n === 1 ? `${shown} page` : `${shown} pages`);
export const pageKey = (pages) => (pages.mode === 'estimated' && pages.marks === 0 ? 'one-page' : pages.mode);
export const pageText = (pages) => PAGE_TEXT[pageKey(pages)].replace('{counted pages}', pagesWord(pages.counted)).replace('{stored pages}', pagesWord(pages.stored))
  .replace('{stored}', pages.stored);

// The page events inside one run of the body, in document order, as the walk of src/word-comments-read.js meets them:
// 'm' a page mark (not inside a table row that counted its marks at its start: rowDone), 'h' an explicit page break,
// 's' something shown. 'c' marks where the run's first character of text (as src/word-changes-read.js runText gives it)
// comes, so a change starts on the page it is on there. Text boxes are left out.
const TEXT_ITEM = new Set(['w:tab', 'w:ptab', 'w:br', 'w:cr', 'w:noBreakHyphen', 'w:drawing', 'w:pict', 'w:object', 'w:sym', 'w:footnoteReference', 'w:endnoteReference']);
const NOT_WALKED = new Set(['w:pPr', 'w:rPr', 'w:instrText', 'w:delInstrText', 'w:txbxContent']);
const NO_TEXT = new Set(['w:rPr', 'w:instrText', 'w:delInstrText', 'w:fldChar', 'w:annotationRef', 'w:commentReference', 'w:lastRenderedPageBreak', 'w:softHyphen', 'w:txbxContent']);
export function runPageEvents(r, rowDone) {
  const ev = [];
  let seen = false;
  const content = () => { if (!seen) { seen = true; ev.push('c'); } };
  const walk = (x, text) => { // text: still inside what runText reads
    for (const c of x.k) {
      if (typeof c === 'string') {
        if (text && c && (x.n === 'w:t' || x.n === 'w:delText' || x.n === 'm:t')) content();
        if (x.n === 'w:t' && c.trim()) ev.push('s');
        continue;
      }
      const n = c.n, t = text && !NO_TEXT.has(n);
      if (t && TEXT_ITEM.has(n)) content();
      if (NOT_WALKED.has(n)) continue;
      if (n === 'w:lastRenderedPageBreak') { if (!rowDone) ev.push('m'); continue; }
      if (n === 'w:br') { if (attr(c, 'w:type') === 'page') ev.push('h'); continue; }
      if (n === 'w:tab') { ev.push('s'); continue; }
      if (n === 'w:cr' || n === 'w:noBreakHyphen') continue;
      if (PAGE_SHOWN.has(n)) ev.push('s');
      walk(c, t && !TEXT_ITEM.has(n));
    }
  };
  walk(r, true);
  return ev;
}
