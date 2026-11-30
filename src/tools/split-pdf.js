import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, baseName, withFile, readPdf, progress, UserError } from '../common.js';
import { copyPagesClean, dropUnreachable } from '../pdf-pages.js';
import * as PL from '../../vendor/pdf-lib.esm.min.js';
const { PDFDocument } = PL;
preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"

const opts = document.getElementById('options');
const ranges = el('input', { id: 'ranges', type: 'text', placeholder: '1-3, 5' });
const each = el('input', { id: 'each', type: 'checkbox' });
ranges.setAttribute('aria-describedby', 'pages-hint');
// "One file per range": fills the field with three parts that fit the chosen file (1-4; 5-8; 9- for 12 pages), so the
// ";" form can be seen and edited instead of guessed; before a file is chosen, a general example
const perRange = el('button', { id: 'per-range', type: 'button', class: 'btn small', 'aria-describedby': 'pages-hint' }, T.spPerRange);
opts.append(el('label', {}, T.pages + ' ', ranges), perRange, el('label', {}, each, ' ' + T.eachPage), el('p', { id: 'pages-hint', class: 'hint' }, T.pagesHint));

const picker = filePicker({ accept: 'application/pdf', multiple: false, reorder: false, onChange: () => {} });

export function suggest(n) {
  if (!(n >= 1)) return '1-3; 4-10; 11-';
  if (n <= 3) return Array.from({ length: n }, (_, k) => k + 1).join('; ');
  const a = Math.ceil(n / 3), b = Math.ceil((2 * n) / 3);
  const part = (x, y) => (x === y ? `${x}` : `${x}-${y}`);
  return `${part(1, a)}; ${part(a + 1, b)}; ${b + 1 === n ? n : `${b + 1}-`}`;
}
const counts = new WeakMap(); // file -> page count, read once
perRange.addEventListener('click', async () => {
  const [file] = picker.files;
  let n = 0;
  if (file) {
    n = counts.get(file) || 0;
    if (!n) { try { n = (await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false })).getPageCount(); counts.set(file, n); } catch { n = 0; } }
  }
  ranges.value = suggest(n);
  each.checked = false; // with the box ticked every page would be its own file again
  ranges.focus();
  ranges.setSelectionRange(ranges.value.length, ranges.value.length);
});

// Korean and Japanese keyboards type a full-width semicolon (；); pasted lines would be joined by the text field
// (it drops line breaks), so a pasted list of one range per line becomes ranges divided by ";"
ranges.addEventListener('paste', (e) => {
  const t = e.clipboardData && e.clipboardData.getData('text/plain');
  if (!t || !/[\r\n]/.test(t.trim())) return;
  e.preventDefault();
  const v = t.trim().split(/\s*[\r\n]+\s*/).filter(Boolean).join('; ');
  ranges.setRangeText(v, ranges.selectionStart, ranges.selectionEnd, 'end');
  ranges.dispatchEvent(new Event('input', { bubbles: true }));
});

// "1-3, 5, 8-" -> zero-based indices within [0, n)
export function parseRanges(text, n) {
  const out = [];
  for (const part of text.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    let a, b;
    if (m) { a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : n; }
    else if (/^\d+$/.test(part)) { a = b = +part; }
    else throw new UserError(fmt(T.spErrRange, { part }));
    if (a < 1 || a > b) throw new UserError(fmt(T.spErrRange, { part }));
    if (b > n) throw new UserError(fmt(T.errRangeOut, { part, n }));
    for (let i = a; i <= b; i++) out.push(i - 1);
  }
  return out;
}

// "1-3; 4-10; 11-" -> one list of indices per range group (";" starts the next file). Without ";" this is one group,
// read exactly as before. Empty groups ("1-3;" or ";;") are skipped like empty commas. A full-width ；counts as ;.
export function parseGroups(text, n) {
  return text.replace(/\uFF1B/g, ';').split(';').map((g) => parseRanges(g, n)).filter((g) => g.length);
}

// [2, 3, 4, 8] -> "3-5, 9": pages that more than one group asks for, for the note
function overlap(groups) {
  const seen = new Set(), twice = new Set();
  for (const g of groups) { for (const i of new Set(g)) { if (seen.has(i)) twice.add(i); seen.add(i); } }
  const l = [...twice].sort((a, b) => a - b), out = [];
  for (let k = 0; k < l.length; k++) { let e = k; while (e + 1 < l.length && l[e + 1] === l[e] + 1) e++; out.push(e > k ? `${l[k] + 1}-${l[e] + 1}` : `${l[k] + 1}`); k = e; }
  return out.join(', ');
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const [file] = picker.files;
  if (!file) throw new UserError(T.needFile);
  const src = await readPdf(PDFDocument, file);
  const n = src.getPageCount();
  // Empty Pages field: every page as its own PDF (plus a ZIP). A copy of the whole file is never the result.
  // Pages listed: one PDF with those pages, or one PDF per listed page when the box is ticked.
  // With the box ticked, ";" counts like ",": every listed page is still its own file.
  // Ranges separated by ";": one PDF per group (plus a ZIP), made and saved one at a time.
  const all = !ranges.value.trim();
  const groups = all ? [[...Array(n).keys()]] : parseGroups(ranges.value, n);
  const idx = groups.flat();
  if (!idx.length) throw new UserError(fmt(T.errNoPages, { text: ranges.value.trim() })); // e.g. only commas: no empty PDF
  const stem = baseName(file.name);
  if (groups.length > 1 && !each.checked) {
    const out = [], w = String(groups.length).length;
    for (const [k, g] of groups.entries()) {
      progress(k + 1, groups.length);
      // one new PDF at a time: it is saved to a Blob and dropped before the next one is made
      const d = await PDFDocument.create();
      (await withFile(file, 'pdfRead', () => copyPagesClean(PL, src, d, g))).forEach((p) => d.addPage(p));
      dropUnreachable(PL, d);
      const blob = new Blob([await d.save()], { type: 'application/pdf' });
      const name = `${stem}-part${String(k + 1).padStart(w, '0')}.pdf`;
      out.push({ name, blob });
      addDownload(blob, name);
    }
    const twice = overlap(groups);
    if (twice) note(fmt(T.spOverlap, { pages: twice }));
    await zipAndDownload(out, `${stem}-parts.zip`, note);
  } else if (all || each.checked) {
    const out = [];
    for (const [k, i] of idx.entries()) {
      progress(k + 1, idx.length);
      // copying a page reads the objects it uses, which can fail on a damaged file: only that step is put down to
      // the file ('pdfRead'); creating and saving the new PDF are ours, so their failures are not called a bad file
      const d = await PDFDocument.create();
      // copyPagesClean: no other page of the file comes along through links, notes or form fields (pdf-pages.js)
      const [p] = await withFile(file, 'pdfRead', () => copyPagesClean(PL, src, d, [i]));
      d.addPage(p);
      dropUnreachable(PL, d);
      const blob = new Blob([await d.save()], { type: 'application/pdf' });
      const name = `${stem}-p${String(i + 1).padStart(3, '0')}.pdf`;
      out.push({ name, blob });
      addDownload(blob, name);
    }
    if (out.length > 1) await zipAndDownload(out, `${stem}-pages.zip`, note);
  } else {
    const d = await PDFDocument.create();
    (await withFile(file, 'pdfRead', () => copyPagesClean(PL, src, d, idx))).forEach((p) => d.addPage(p));
    dropUnreachable(PL, d);
    const blob = new Blob([await d.save()], { type: 'application/pdf' });
    addDownload(blob, `${stem}-extract.pdf`);
  }
}));
