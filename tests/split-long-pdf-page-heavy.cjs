// Split Long PDF Page, Cut by height: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big,
// tests/heavy-e2e.cjs), written here byte by byte. longPage(points, unit) is one page of numbered Helvetica lines,
// `points` tall, in units of `unit` points (UserUnit: a page side is at most 14,400 units): 60 m for the refusal (the page
// looks through 56 m at most). words: 10 m of lines written word by word, all in one form, for the long work (its
// rows looked through, then cut): every new page gets its own copy of the form, so the cutting lasts too. (With the plain
// lines, cutting 10 m took 35 ms: over before Stop could be pressed, 2026-12-23.)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');

function longPage(points, unit = 1, words = 0) {
  const h = Math.round(points / unit), parts = ['%PDF-1.7\n'], at = [], w = (595 / unit).toFixed(2);
  let body = ''; for (let y = h - 20 / unit, k = 1; y > 20 / unit; y -= 16 / unit, k++) body += `BT /F1 ${11 / unit} Tf ${50 / unit} ${y.toFixed(2)} Td (Line ${k} of the long page) Tj ET\n`;
  // word by word: each its own group with a clip, as printer drivers write them
  if (words) { body = ''; for (let y = h - 20 / unit; y > 20 / unit; y -= 16 / unit) for (let k = 0; k < words; k++) body += `q 0 0 ${w} ${h} re W n BT /F1 ${9 / unit} Tf ${((30 + k * (540 / words)) / unit).toFixed(3)} ${y.toFixed(2)} Td (w${k}) Tj ET Q\n`; }
  const put = (n, text) => { at[n] = parts.join('').length; parts.push(`${n} 0 obj\n${text}\nendobj\n`); };
  put(1, '<< /Type /Catalog /Pages 2 0 R >>'); put(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  put(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] ${unit === 1 ? '' : `/UserUnit ${unit} `}/Resources << /Font << /F1 4 0 R >> ${words ? '/XObject << /X 6 0 R >> ' : ''}>> /Contents 5 0 R >>`);
  put(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const page = words ? '/X Do\n' : body, last = words ? 6 : 5;
  put(5, `<< /Length ${page.length} >>\nstream\n${page}endstream`);
  if (words) put(6, `<< /Type /XObject /Subtype /Form /BBox [0 0 ${w} ${h}] /Resources << /Font << /F1 4 0 R >> >> /Length ${body.length} >>\nstream\n${body}endstream`);
  const x = parts.join('').length;
  parts.push(`xref\n0 ${last + 1}\n0000000000 65535 f \n${Array.from({ length: last }, (_, i) => i + 1).map((n) => `${String(at[n]).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${last + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`);
  return Buffer.from(parts.join(''), 'latin1');
}

function heavyCase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-longpage-heavy-')), P = (f) => path.join(dir, f), M = 72 / 0.0254;
  fs.writeFileSync(P('h-big.pdf'), longPage(10 * M, 4, 30));
  fs.writeFileSync(P('h-small.pdf'), longPage(2000));
  fs.writeFileSync(P('h-over.pdf'), longPage(60 * M, 20));
  const find = /^Looking for gaps on page 1: ([\d,]+) of ([\d,]+) rows of pixels…$/, cut = /^Cutting page 1: step ([\d,]+) of ([\d,]+)…$/;
  return {
    id: 'split-long-pdf-page', kind: 'pacer', big: [P('h-big.pdf')], done: '#lp-preview figure',
    counted: find, progress: '#lp-progress', stop: '#lp-stop', stoppedAt: '#lp-preview-note', stopped: /^Stopped looking for the gaps\./,
    next: [P('h-small.pdf')], ready: '#lp-preview figure',
    over: [P('h-over.pdf')], limit: '56 m', overAt: '#lp-preview-note',
    slow: 2, gapSlow: 4,
    stages: [['find', find], ['cut', cut]], run: '#run', runDone: '#status.ok, #status.err',
    zipStop: ['#status', /^Stopped before the file was finished, so nothing was saved\./],
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase, longPage };
