// Remove PDF Metadata: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), written
// here with Node's zlib (no other program). manyObjects(n) is one page and n small objects packed in object streams of
// 5,000 (small on disk): 300,000 of them for the long work (read, looked through, then opened, cleaned, written, read
// back and checked, each step with its counted line), and 500,001, past the 500,000 objects this page reads.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib');

function manyObjects(n) {
  const PER = 5000, out = [Buffer.from('%PDF-1.7\n')];
  const put = (k, b) => out.push(Buffer.from(`${k} 0 obj\n`), b, Buffer.from('\nendobj\n'));
  put(1, Buffer.from('<< /Type /Catalog /Pages 2 0 R >>')); put(2, Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'));
  for (let i = 0, num = 10; i * PER < n; i++) {
    let head = '', body = ''; const m = Math.min(PER, n - i * PER);
    for (let k = 0; k < m; k++, num++) { head += `${num} ${body.length} `; body += `<</N ${num}>> `; }
    const z = zlib.deflateSync(Buffer.from(head + body));
    put(5000000 + i, Buffer.concat([Buffer.from(`<< /Type /ObjStm /N ${m} /First ${head.length} /Filter /FlateDecode /Length ${z.length} >>\nstream\n`), z, Buffer.from('\nendstream')]));
  }
  put(3, Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /All [${Array.from({ length: n }, (_, k) => `${10 + k} 0 R`).join(' ')}] >> >>`));
  put(4, Buffer.from('<< /Author (QZXMANYAUTHOR) >>'));
  out.push(Buffer.from('trailer\n<< /Root 1 0 R /Info 4 0 R >>\nstartxref\n0\n%%EOF\n'));
  return Buffer.concat(out);
}

function heavyCase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pdfmeta-heavy-')), P = (f) => path.join(dir, f);
  fs.writeFileSync(P('h-big.pdf'), manyObjects(300000));
  fs.writeFileSync(P('h-small.pdf'), manyObjects(5));
  fs.writeFileSync(P('h-over.pdf'), manyObjects(500001));
  const step = (words, unit) => new RegExp(`^${words} h-big\\.pdf: ([\\d,]+) of ([\\d,]+) ${unit}$`);
  return {
    id: 'remove-pdf-metadata', kind: 'worker', big: [P('h-big.pdf')], done: '#pm-kept',
    counted: step('Reading', 'bytes'),
    progress: '#pm-progress', stop: '#pm-stop', stoppedAt: '#pm-stopped', stopped: /^Reading stopped\./,
    next: [P('h-small.pdf')], ready: '#pm-preview .pm-table',
    over: [P('h-over.pdf')], limit: '500,000 objects', overAt: '#pm-preview',
    slow: 2, gapSlow: 4,
    stages: [['read', step('Reading', 'bytes')], ['look', step('Looking through', 'objects')], ['open', step('Opening', 'bytes')], ['remove', step('Removing metadata from', 'objects')],
      ['write', step('Writing the copy of', 'objects')], ['reopen', step('Reading back the copy of', 'bytes')], ['check', step('Checking the copy of', 'objects')]],
    run: '#run', runDone: '#status.ok, #status.err',
    engineAt: '#pm-preview', engineSaid: /This browser did not start a background worker, so the work runs on the page itself\./,
    workerScript: /pdf-meta-worker/, quiet: 120000, timeSaid: /gave no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase, manyObjects };
