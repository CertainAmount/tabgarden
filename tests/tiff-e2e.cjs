// Browser checks for TIFF to PDF, on the files of research/tiff-to-pdf/make_samples.py (made into a temporary folder by
// e2e.cjs). The engine itself is checked in Node by tests/tiff.mjs (every file, judged by Poppler and Pillow); here the
// page: what it says, what it saves in each output, that fax strips arrive in the browser's PDF unchanged, that JPEG
// pages saved as JPG are the file's own JPEG data, orientation in PNG, refusals, and the links from the image tools.
// Called from e2e.cjs (tiffChecks).
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), crypto = require('crypto');
const { execFileSync } = require('child_process');

async function tiffChecks({ browser, base, results, external, errors, dir }) {
  const URL_ = `${base}/en/tiff-to-pdf/`, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-tiff-out-'));
  const F = (n) => path.join(dir, n);
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const open = async () => { const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`tiff-to-pdf: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`tiff-to-pdf: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const convert = async (pg, out, files) => {
    await pg.selectOption('#tt-out', out); await pg.setInputFiles('#file', files.map(F));
    await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    const [cls, st] = await pg.$eval('#status', (e) => [e.className, e.textContent]);
    const links = await pg.$$eval('#output a.dl:not([data-all])', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
    const saved = {}; for (const [n, h] of links) saved[n] = await blobOf(pg, h);
    return { ok: /\bok\b/.test(cls), st, saved, text: await pg.$eval('#output', (e) => e.textContent) };
  };
  // the raw strips of each page, read by Pillow (not by this site's reader)
  const strips = (file) => JSON.parse(execFileSync('python3', ['-c', `
import sys, json, hashlib
from PIL import Image
im = Image.open(sys.argv[1]); raw = open(sys.argv[1], 'rb').read(); out = []; k = 0
while True:
    try: im.seek(k)
    except EOFError: break
    o, c = im.tag_v2[273], im.tag_v2[279]; o = [o] if isinstance(o, int) else list(o); c = [c] if isinstance(c, int) else list(c)
    out.append([hashlib.sha256(raw[a:a + b]).hexdigest() for a, b in zip(o, c)]); k += 1
print(json.dumps(out))`, file], { encoding: 'utf8' }));
  const ccittOf = (pdf) => { const d = fs.mkdtempSync(path.join(tmp, 'c-')); const p = path.join(d, 'x.pdf'); fs.writeFileSync(p, pdf); execFileSync('pdfimages', ['-ccitt', p, path.join(d, 'i')]); return fs.readdirSync(d).filter((f) => f.endsWith('.ccitt')).sort().map((f) => sha(fs.readFileSync(path.join(d, f)))); };
  const pdfPages = (pdf) => { const p = path.join(tmp, 'n.pdf'); fs.writeFileSync(p, pdf); return +/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [p], { encoding: 'utf8' }))[1]; };
  const said = [];

  { // one PDF of three files: fax, JPEG and LZW pages; the fax strips in the PDF are the TIFF's own
    const [ctx, pg] = await open();
    const r = await convert(pg, 'pdf', ['f01-g4-2pages.tif', 'j02-jpeg-ycbcr.tif', 'p01-rgb-lzw.tif']);
    assert.ok(r.ok, r.st);
    assert.deepEqual(Object.keys(r.saved), ['f01-g4-2pages-combined.pdf'], 'one PDF');
    const pdf = r.saved['f01-g4-2pages-combined.pdf'];
    assert.equal(pdfPages(pdf), 4, '4 pages');
    assert.deepEqual(ccittOf(pdf), strips(F('f01-g4-2pages.tif')).flat(), 'fax strips unchanged in the browser\'s PDF');
    for (const s of ['f01-g4-2pages.tif: 2 pages in the PDF (2 with fax or JPEG data copied in unchanged).', 'j02-jpeg-ycbcr.tif: 1 page in the PDF (1 with fax or JPEG data copied in unchanged).', 'p01-rgb-lzw.tif: 1 page in the PDF (1 unpacked and stored again without loss).'])
      assert.ok(r.text.includes(s), 'says: ' + s + ' — got ' + r.text);
    said.push('PDF of fax + JPEG + LZW: 4 pages, fax strips unchanged');
    await ctx.close();
  }
  { // a PDF per file, with a refused page, a file that is not TIFF, a page turned by its Orientation field and a fax file larger as PDF
    const [ctx, pg] = await open();
    const r = await convert(pg, 'pdfEach', ['r07-middle-page-float.tif', 'r09-not-tiff.tif', 'p28-orient6.tif', 'f04-g4-whiteiszero.tif']);
    assert.ok(r.ok, r.st);
    assert.deepEqual(Object.keys(r.saved).sort(), ['f04-g4-whiteiszero.pdf', 'p28-orient6.pdf', 'r07-middle-page-float.pdf'], 'a PDF per readable file');
    assert.equal(pdfPages(r.saved['r07-middle-page-float.pdf']), 2, 'the float page left out');
    const all = r.st + ' ' + r.text;
    for (const s of ['Page 2 of r07-middle-page-float.tif was left out: it stores floating-point samples, which a PDF picture cannot hold.', 'r09-not-tiff.tif is not a TIFF file', 'p28-orient6.tif: turned as its Orientation field says: page 1.'])
      assert.ok(all.includes(s), 'says: ' + s + ' — got ' + all);
    const pp = path.join(tmp, 'o6.pdf'); fs.writeFileSync(pp, r.saved['p28-orient6.pdf']);
    const info = execFileSync('pdfinfo', [pp], { encoding: 'utf8' });
    assert.ok(/Page size:\s+172\.8 x 129\.6 pts/.test(info), 'orientation 6 at 100 x 50 dpi: 172.8 x 129.6 pt — ' + info);
    said.push('a PDF per file: refused page, not-TIFF file and turned page said');
    await ctx.close();
  }
  { // nothing convertible: an error naming why
    const [ctx, pg] = await open();
    const r = await convert(pg, 'pdf', ['r02-zstd.tif']);
    assert.ok(!r.ok && /Page 1 of r02-zstd\.tif was left out: it uses Zstandard compression, which this tool does not read\./.test(r.st), r.st);
    assert.deepEqual(Object.keys(r.saved), [], 'no file');
    // a PNG is not taken
    await pg.setInputFiles('#file', path.join(__dirname, '../fixtures/b.png'));
    assert.ok(/Skipped, not a TIFF file by its name or type: b\.png/.test(await pg.$eval('#status', (e) => e.textContent)), 'PNG skipped');
    said.push('refusals: Zstandard page, PNG file');
    await ctx.close();
  }
  { // PNG: three pages of the mixed file, one turned page (sizes after turning), and the ZIP
    const [ctx, pg] = await open();
    const r = await convert(pg, 'png', ['m01-mixed-3pages.tif', 'p28-orient6.tif']);
    assert.ok(r.ok, r.st);
    assert.deepEqual(Object.keys(r.saved), ['m01-mixed-3pages-p1.png', 'm01-mixed-3pages-p2.png', 'm01-mixed-3pages-p3.png', 'p28-orient6.png']);
    const size = (b) => [b.readUInt32BE(16), b.readUInt32BE(20)];
    assert.deepEqual(size(r.saved['m01-mixed-3pages-p1.png']), [800, 1000]);
    assert.deepEqual(size(r.saved['p28-orient6.png']), [120, 180], 'orientation 6: 180 x 120 stored, 120 x 180 shown');
    assert.ok(await pg.$('#output a.dl[data-all]'), 'ZIP of all');
    // the fax page as PNG: every pixel as Pillow reads it
    const p = path.join(tmp, 'm1.png'); fs.writeFileSync(p, r.saved['m01-mixed-3pages-p1.png']);
    const d = execFileSync('python3', ['-c', 'import sys\nfrom PIL import Image\na=Image.open(sys.argv[1]).convert("L");b=Image.open(sys.argv[2]).convert("L")\nprint(sum(1 for x,y in zip(a.tobytes(),b.tobytes()) if x!=y))', p, F('m01-mixed-3pages.tif')], { encoding: 'utf8' }).trim();
    assert.equal(d, '0', 'fax page as PNG: differing pixels');
    said.push('PNG: 4 pages, fax page 0 differing pixels, orientation applied');
    await ctx.close();
  }
  { // JPG: a JPEG page comes back as the file's own JPEG data (tables put in); a fax page is encoded
    const [ctx, pg] = await open();
    const r = await convert(pg, 'jpg', ['j02-jpeg-ycbcr.tif']);
    assert.ok(r.ok, r.st);
    const j = r.saved['j02-jpeg-ycbcr.jpg'];
    const seg = Buffer.from(execFileSync('python3', ['-c', 'import sys\nfrom PIL import Image\nim=Image.open(sys.argv[1]);raw=open(sys.argv[1],"rb").read();o=im.tag_v2[273];c=im.tag_v2[279];o=o if isinstance(o,int) else o[0];c=c if isinstance(c,int) else c[0];t=bytes(im.tag_v2[347]);s=raw[o:o+c];sys.stdout.buffer.write(s[:2]+t[2:-2]+s[2:])', F('j02-jpeg-ycbcr.tif')]));
    assert.equal(sha(j), sha(seg), 'JPG = the TIFF\'s JPEG segment with its tables');
    assert.ok(r.st.includes('j02-jpeg-ycbcr.tif: JPEG data saved as it was, not encoded again: page 1.'), r.st);
    said.push('JPG: JPEG page saved as its own data (SHA-256 equal)');
    await ctx.close();
  }
  { // the image tools that refuse TIFF link this page
    for (const id of ['compress-image', 'resize-image', 'crop-image', 'images-to-pdf']) assert.ok((await (await fetch(`${base}/en/${id}/`)).text()).match(/<article class="article">[\s\S]*href="\/en\/tiff-to-pdf\/"[\s\S]*<\/article>/), id + ': its TIFF sentence links TIFF to PDF');
    said.push('4 image tool pages link it');
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  results.push('tiff-to-pdf: ' + said.join('; '));
}
module.exports = { tiffChecks };
