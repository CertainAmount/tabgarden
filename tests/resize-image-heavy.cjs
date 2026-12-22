// Resize Image: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), written here
// with Node's zlib (no other program): 1,500 small PNG pictures (120 x 100 px of noise, about 36 KB each), whose sizes the
// page reads from their first bytes when they are chosen (on its own thread through src/heavy.js pacer, counted in
// files, with Stop); one small PNG for after; and a PNG of 10,000 x 10,001 px (white, so it is small on disk), one row
// past the 100 megapixels this page reads in one picture (said in its line before Start). Start then sends the 1,500
// pictures to the worker one by one, with its counted line (file k of n), then writes the ZIP (counted in MiB) (stages).
// No zipStop: Stop while resizing keeps the pictures already done (a result link stays), which (7) of the shared
// measure would count as a fault. (A file of its own, apart from tests/resize-image-e2e.cjs: the e2e table names it
// outside the tool's section.)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');

const chunk = (type, data) => { const t = Buffer.from(type, 'latin1'), len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(data.length); crc.writeUInt32BE(zlib.crc32(Buffer.concat([t, data])) >>> 0); return Buffer.concat([len, t, data, crc]); };
// a PNG of w x h: colour type 2 (RGB) from the rows given (each with its filter byte), or, without rows, 0 (grey), all white
function png(w, h, rgbRows) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = rgbRows ? 2 : 0;
  let rows = rgbRows;
  if (!rows) { rows = Buffer.alloc(h * (w + 1), 255); for (let y = 0; y < h; y++) rows[y * (w + 1)] = 0; }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
// w x h RGB rows of noise (filter byte 0), the same for the same seed
function noise(w, h, seed) {
  const n = h * (1 + w * 3), out = Buffer.alloc(n);
  for (let k = 0, s = crypto.createHash('sha256').update(String(seed)).digest(); k < n; k += 32) { s = crypto.createHash('sha256').update(s).digest(); s.copy(out, k, 0, Math.min(32, n - k)); }
  for (let y = 0; y < h; y++) out[y * (1 + w * 3)] = 0;
  return out;
}

function heavyCase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-resize-heavy-')), P = (f) => path.join(dir, f);
  const one = png(120, 100, noise(120, 100, 'heavy'));
  const big = Array.from({ length: 1500 }, (_, k) => { const p = P(`h${String(k).padStart(4, '0')}.png`); fs.writeFileSync(p, one); return p; });
  fs.writeFileSync(P('h-small.png'), png(120, 100, noise(120, 100, 'small')));
  fs.writeFileSync(P('h-over.png'), png(10000, 10001, null));
  return {
    id: 'resize-image', kind: 'pacer', big, done: '#filelist[data-sizes="read"]',
    counted: /^Reading the sizes · ([\d,]+) of ([\d,]+) files/,
    progress: '#rsz-progress', stop: '#rsz-stop', stoppedAt: '#rsz-read-note', stopped: /^Reading stopped after [\d,]+ of [\d,]+ files\./,
    next: [P('h-small.png')], ready: '#filelist[data-sizes="read"]',
    over: [P('h-over.png')], limit: '100 megapixels', overAt: '#filelist',
    slow: 2, gapSlow: 4,
    stages: [['read', /^Reading the sizes · ([\d,]+) of ([\d,]+) files/], ['resize', /^Resizing .* · file ([\d,]+) of ([\d,]+)$/], ['zip', /^Putting the ZIP together · ([\d.]+) of ([\d.]+) MiB/]],
    run: '#run', runDone: '#status.ok, #status.err',
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase, png };
