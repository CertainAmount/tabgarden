// Browser checks of how pages holding a camera JPEG are drawn by the tools that draw PDF pages with PDF.js (2026-12-20):
// a PDF shows a DCTDecode picture with its samples as stored and gives its Exif orientation no meaning (Poppler's
// pdftoppm draws it so). The browser's ImageDecoder turns a JPEG by that orientation, and PDF.js uses it by default where
// the page has no `chrome` object (this test browser among them): a photo tagged 6 came out a quarter turn off.
// Sample: one page, one 400 x 300 JPEG of four colours (R G / B Y as stored) with Exif orientation 6 (and 3), made with
// Pillow. Before anything else the sample is shown to take that way: its JPEG holds the Exif orientation, pdftoppm draws
// R G / B Y, and PDF.js in this browser with the browser's decoder turned on draws it otherwise. Then:
//   - PDF to Images: the colour at the middle of each quarter of the saved PNG is R G / B Y
//   - Organize PDF Pages: the same of the page's preview canvas (src/pdf-preview.js docOptions)
// 0 requests to other hosts, 0 console errors (collected by e2e.cjs). Called from e2e.cjs (section pdf-jpeg-orientation).
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert/strict');
const { spawnSync } = require('child_process');
const AB = require('./ad-block.cjs'); // (every context: no ad or statistics request leaves it)

// the Exif orientation of the first JPEG in a PDF's bytes (APP1 "Exif\0\0", TIFF IFD0 tag 0x0112), or null
function exifOrientation(pdf) {
  const at = pdf.indexOf(Buffer.from([0xff, 0xd8, 0xff]));
  if (at < 0) return null;
  let o = at + 2;
  while (o + 4 <= pdf.length && pdf[o] === 0xff) {
    const m = pdf[o + 1], len = pdf.readUInt16BE(o + 2);
    if (m === 0xda || m === 0xd9) break;
    if (m === 0xe1 && pdf.toString('latin1', o + 4, o + 10) === 'Exif\0\0') {
      const t = o + 10, le = pdf.toString('latin1', t, t + 2) === 'II';
      const u16 = (i) => (le ? pdf.readUInt16LE(i) : pdf.readUInt16BE(i)), u32 = (i) => (le ? pdf.readUInt32LE(i) : pdf.readUInt32BE(i));
      const ifd = t + u32(t + 4), n = u16(ifd);
      for (let k = 0; k < n; k++) { const e = ifd + 2 + 12 * k; if (u16(e) === 0x0112) return u16(e + 8); }
      return null;
    }
    o += 2 + len;
  }
  return null;
}

// the colour at the middle of each quarter of page 1 drawn by pdftoppm (written to stdout: no file name put together)
function popplerQuarters(f) {
  const b = spawnSync('pdftoppm', ['-r', '24', '-f', '1', '-l', '1', '-singlefile', f], { maxBuffer: 1 << 24 }).stdout;
  const head = b.toString('latin1', 0, 32).split(/\s+/), w = +head[1], h = +head[2], start = b.length - w * h * 3;
  const at = (x, y) => { const i = start + (Math.floor(y) * w + Math.floor(x)) * 3; return b[i] > 128 ? (b[i + 1] > 128 ? 'Y' : 'R') : b[i + 1] > 128 ? 'G' : 'B'; };
  return at(w / 4, h / 4) + at(3 * w / 4, h / 4) + at(w / 4, 3 * h / 4) + at(3 * w / 4, 3 * h / 4);
}

// in the page (written out in each call: the site's CSP has no 'unsafe-eval', so no source is sent as text): the colour
// at the middle of each quarter of a canvas or bitmap, labelled as above
async function pdfJpegOrientationChecks({ browser, base, results, external, errors }) {
  const PY = process.platform === 'darwin' && /Apple/.test((os.cpus()[0] || {}).model || '') ? ['/usr/bin/arch', ['-arm64', 'python3']] : ['python3', []];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pdf-orient-'));
  const made = spawnSync(PY[0], [...PY[1], '-I', '-c', [
    'import sys', 'from io import BytesIO', 'from PIL import Image',
    'W, H = 400, 300; im = Image.new("RGB", (W, H))',
    'for k, c in enumerate([(255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 0)]): im.paste(c, ((k % 2) * W // 2, (k // 2) * H // 2, (k % 2 + 1) * W // 2, (k // 2 + 1) * H // 2))',
    'for o in (6, 3):',
    '  ex = Image.Exif(); ex[0x0112] = o; b = BytesIO(); im.save(b, "JPEG", quality=90, exif=ex.tobytes()); jpg = b.getvalue()',
    '  objs = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>", b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>",',
    '    b"<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length %d >>\\nstream\\n" % (W, H, len(jpg)) + jpg + b"\\nendstream", b"<< /Length 31 >>\\nstream\\nq 400 0 0 300 0 0 cm /Im0 Do Q\\nendstream"]',
    '  out = bytearray(b"%PDF-1.4\\n"); offs = []',
    '  for i, x in enumerate(objs, 1): offs.append(len(out)); out += b"%d 0 obj\\n" % i + x + b"\\nendobj\\n"',
    '  at = len(out); out += b"xref\\n0 6\\n0000000000 65535 f \\n" + b"".join(b"%010d 00000 n \\n" % f for f in offs) + b"trailer\\n<< /Size 6 /Root 1 0 R >>\\nstartxref\\n%d\\n%%%%EOF\\n" % at',
    '  open(f"{sys.argv[1]}/photo-o{o}.pdf", "wb").write(out)'].join('\n'), dir], { encoding: 'utf8' });
  assert.equal(made.status, 0, 'the PDFs with an Exif JPEG: ' + made.stderr);
  const until = WAIT.untilFor('pdf-jpeg-orientation: ', 60000); // tests/wait.cjs
  const open = async (id) => {
    const ctx = await browser.newContext({ acceptDownloads: true }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`pdf-jpeg-orientation ${id}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`pdf-jpeg-orientation ${id}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(`${base}/en/${id}/`, { waitUntil: 'networkidle' });
    return [ctx, pg];
  };
  const out = [];
  // (the two names written out: a test file's reads by a name put together are listed in tests/scope.mjs GLUED_READS)
  for (const [o, f] of [[6, path.join(dir, 'photo-o6.pdf')], [3, path.join(dir, 'photo-o3.pdf')]]) {
    const bytes = fs.readFileSync(f);
    // the sample takes the way of the fault: Exif orientation in its JPEG, R G / B Y by Poppler, turned by the browser's decoder
    assert.equal(exifOrientation(bytes), o, `photo-o${o}.pdf: its JPEG holds Exif orientation ${o}`);
    assert.equal(popplerQuarters(f), 'RGBY', `photo-o${o}.pdf drawn by pdftoppm`);
    const [cctx, cpg] = await open('pdf-to-images');
    const control = await cpg.evaluate(async (b64) => {
      const quarters = (src) => { const W = src.width, H = src.height, k = new OffscreenCanvas(W, H), g = k.getContext('2d'); g.drawImage(src, 0, 0); const at = (x, y) => { const d = g.getImageData(Math.floor(x), Math.floor(y), 1, 1).data; return d[0] > 128 ? (d[1] > 128 ? 'Y' : 'R') : d[1] > 128 ? 'G' : 'B'; }; return at(W / 4, H / 4) + at(3 * W / 4, H / 4) + at(W / 4, 3 * H / 4) + at(3 * W / 4, 3 * H / 4); };
      const pdfjs = await import(new URL('/vendor/pdfjs/pdf.min.mjs', location.href).href);
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('/vendor/pdfjs/pdf.worker.min.mjs', location.href).href;
      const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const doc = await pdfjs.getDocument({ data, isEvalSupported: false, isImageDecoderSupported: true }).promise, page = await doc.getPage(1), vp = page.getViewport({ scale: 1 });
      const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise; const q = quarters(c); await doc.destroy();
      return { q, decoder: typeof ImageDecoder, chrome: typeof globalThis.chrome };
    }, bytes.toString('base64')).catch((e) => ({ q: 'error ' + e.message }));
    await cctx.close();
    assert.ok(control.decoder === 'function' && control.q !== 'RGBY', `photo-o${o}.pdf: PDF.js with the browser's ImageDecoder in this browser draws it turned (${JSON.stringify(control)}); if it no longer does, this check shows nothing and needs another sample`);
    { // PDF to Images: the saved PNG
      const [ctx, pg] = await open('pdf-to-images');
      await pg.setInputFiles('#file', f); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
      const got = await pg.$eval('#output a.dl', async (a) => {
        const quarters = (src) => { const W = src.width, H = src.height, k = new OffscreenCanvas(W, H), g = k.getContext('2d'); g.drawImage(src, 0, 0); const at = (x, y) => { const d = g.getImageData(Math.floor(x), Math.floor(y), 1, 1).data; return d[0] > 128 ? (d[1] > 128 ? 'Y' : 'R') : d[1] > 128 ? 'G' : 'B'; }; return at(W / 4, H / 4) + at(3 * W / 4, H / 4) + at(W / 4, 3 * H / 4) + at(3 * W / 4, 3 * H / 4); };
        return a.getAttribute('download') + ' ' + quarters(await createImageBitmap(await (await fetch(a.href)).blob())); });
      assert.ok(/\.png RGBY$/.test(got), `PDF to Images, Exif orientation ${o}: ${got} (want R G / B Y as stored, as pdftoppm)`);
      await ctx.close();
    }
    { // Organize PDF Pages: the page's preview canvas
      const [ctx, pg] = await open('organize-pdf');
      await pg.setInputFiles('#file', f);
      await until(pg, () => !!document.querySelector('.pages > li .drawn canvas'), 'the preview of page 1');
      const got = await pg.$eval('.pages > li .drawn canvas', (c) => {
        const quarters = (src) => { const W = src.width, H = src.height, k = new OffscreenCanvas(W, H), g = k.getContext('2d'); g.drawImage(src, 0, 0); const at = (x, y) => { const d = g.getImageData(Math.floor(x), Math.floor(y), 1, 1).data; return d[0] > 128 ? (d[1] > 128 ? 'Y' : 'R') : d[1] > 128 ? 'G' : 'B'; }; return at(W / 4, H / 4) + at(3 * W / 4, H / 4) + at(W / 4, 3 * H / 4) + at(3 * W / 4, 3 * H / 4); };
        return quarters(c); });
      assert.equal(got, 'RGBY', `Organize PDF Pages preview, Exif orientation ${o}: ${got} (want R G / B Y as stored, as pdftoppm)`);
      await ctx.close();
    }
    out.push(`${o}: browser decoder ${control.q}, PDF to Images and Organize PDF Pages RGBY`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  results.push(`pdf-jpeg-orientation: a JPEG with Exif orientation in a PDF drawn as stored, as pdftoppm (${out.join('; ')})`);
}
module.exports = { pdfJpegOrientationChecks, exifOrientation };
