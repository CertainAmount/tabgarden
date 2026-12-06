// PDF Comments to Excel: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// research/pdf-comments-to-excel/make_samples.py --heavy: 300 pages to read (watched with the tab slowed 10 times, as on
// a slow phone), one highlight of 100,000 areas (its text is placed through pacer(): the frame gap is measured on it),
// a small file for after, and comment text over the 8 MiB read from one file. (A file of its own, apart
// from tests/pdf-comments-e2e.cjs: the e2e table names it outside the tool's section.)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const RES = path.join(__dirname, '..', 'research/pdf-comments-to-excel');

function heavyCase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pc-heavy-')), H = (f) => path.join(dir, 'heavy', f);
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir, '--heavy'], { stdio: 'ignore' });
  return {
    id: 'pdf-comments-to-excel', kind: 'pacer', big: [H('h-300-pages.pdf')], done: '#pc-list .cx-table, #options .cx-err',
    // the frame gap over both inputs that grow, letters on the page and areas of a mark, at their four corners (each file
    // read in turn): many letters x 100,000 areas (read by PDF.js), few x 190,000 and many x 190,000 (read from the file's
    // own objects too), many (1.9 million) x one area, few x few (2026-12-03: 190,000 areas over a page of few letters
    // held a tab slowed 4 times for 1,217 ms, the mark's object read in one go)
    counted: /page ([\d,]+) of ([\d,]+)/, gap: [H('h-quads-100k.pdf'), H('h-quads-190k-few-letters.pdf'), H('h-quads-190k-many-letters.pdf'), H('h-letters-1900k.pdf'), path.join(dir, 's01-kinds.pdf')],
    progress: '#pc-progress', stop: '#pc-stop', stoppedAt: '#options .cx-err', stopped: /Reading stopped/,
    next: [path.join(dir, 's01-kinds.pdf')], ready: '#pc-list .cx-table',
    over: [H('h-text-9mb.pdf')], limit: '8 MiB', overAt: '#options .cx-err',
    // (frame gaps with the tab slowed 4 times: the glyphs a mark looks at are sliced by count across its areas since
    // 2026-12-03; before, 1,024 areas over the whole page ran between two slices: 1,083 and 1,172 ms at 4 times)
    slow: 10, gapSlow: 4, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
