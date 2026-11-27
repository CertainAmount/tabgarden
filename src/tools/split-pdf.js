import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, baseName, withFile, progress, UserError } from '../common.js';
import { PDFDocument } from '../../vendor/pdf-lib.esm.min.js';

const opts = document.getElementById('options');
const ranges = el('input', { id: 'ranges', type: 'text', placeholder: '1-3, 5' });
const each = el('input', { id: 'each', type: 'checkbox' });
opts.append(el('label', {}, T.pages + ' ', ranges), el('label', {}, each, ' ' + T.eachPage));

const picker = filePicker({ accept: 'application/pdf', multiple: false, reorder: false, onChange: () => {} });

// "1-3, 5, 8-" -> zero-based indices within [0, n)
export function parseRanges(text, n) {
  const out = [];
  for (const part of text.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    let a, b;
    if (m) { a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : n; }
    else if (/^\d+$/.test(part)) { a = b = +part; }
    else throw new UserError(fmt(T.errRange, { part }));
    if (a < 1 || a > b) throw new UserError(fmt(T.errRange, { part }));
    if (b > n) throw new UserError(fmt(T.errRangeOut, { part, n }));
    for (let i = a; i <= b; i++) out.push(i - 1);
  }
  return out;
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const [file] = picker.files;
  if (!file) throw new UserError(T.needFile);
  const src = await withFile(file, 'pdf', async () => PDFDocument.load(await file.arrayBuffer()));
  const n = src.getPageCount();
  const idx = ranges.value.trim() ? parseRanges(ranges.value, n) : [...Array(n).keys()];
  const stem = baseName(file.name);
  if (each.checked) {
    const out = [];
    for (const [k, i] of idx.entries()) {
      progress(k + 1, idx.length);
      const d = await PDFDocument.create();
      const [p] = await d.copyPages(src, [i]);
      d.addPage(p);
      const name = `${stem}-p${String(i + 1).padStart(3, '0')}.pdf`;
      const blob = new Blob([await d.save()], { type: 'application/pdf' });
      out.push({ name, blob });
      addDownload(blob, name);
    }
    if (out.length > 1) await zipAndDownload(out, `${stem}-pages.zip`, note);
  } else {
    const d = await PDFDocument.create();
    (await d.copyPages(src, idx)).forEach((p) => d.addPage(p));
    addDownload(new Blob([await d.save()], { type: 'application/pdf' }), `${stem}-extract.pdf`);
  }
}));
