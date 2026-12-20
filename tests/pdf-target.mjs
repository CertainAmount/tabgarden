// Compress PDF size limit, the parts without a page (src/compress-core.js): reading the typed limit, the steps, and
// the search over the steps; and a picture's JPEG read before it is decoded (jpegCheck, storedJpeg, the limit of
// pixels). Run: node tests/pdf-target.mjs
import assert from 'node:assert/strict';
import { parseLimit, searchSteps, betweenSteps, LIMIT_STEPS, LIMIT_TRIES } from '../src/compress-core.js';

// ---- the typed limit ----
const B = (t, u = 'MB') => { const r = parseLimit(t, u); return r && r.bytes; };
assert.equal(B('4'), 4e6, '4 MB = 4,000,000 bytes');
assert.equal(B('4', 'KB'), 4000);
assert.equal(B('4.5'), 4.5e6);
assert.equal(B('4.1'), 4100000, 'no floating-point loss'); assert.equal(B('123.4', 'KB'), 123400); assert.equal(B('0.3'), 300000); assert.equal(B('1.0000001', 'KB'), 1000);
assert.equal(B('4,5'), 4.5e6, 'a comma before 1 or 2 digits is the decimal point');
assert.equal(B(',5'), 5e5);
assert.equal(B('.5'), 5e5);
assert.equal(B('4.'), 4e6);
assert.equal(B('1,500', 'KB'), 1.5e6, 'a comma before groups of three digits separates thousands');
assert.equal(B('1,500.5', 'KB'), 1500500);
assert.equal(B('12,345,678', 'KB'), 12345678000);
assert.equal(B(' 4 MB ', 'KB'), 4e6, 'a typed unit wins over the select');
assert.equal(B('500kb'), 5e5);
assert.equal(B('500 Kb'), 5e5);
assert.equal(B('2Mb', 'KB'), 2e6);
assert.deepEqual(parseLimit('4 mb', 'KB'), { bytes: 4e6, value: 4, unit: 'MB' });
assert.deepEqual(parseLimit('', 'MB'), { bytes: 0 });
assert.deepEqual(parseLimit('   ', 'MB'), { bytes: 0 });
for (const bad of ['0', '0.0', '-4', '+4', 'abc', '4 GB', '4..5', '4,5,6', '1.500,5', '1e6', 'Infinity', 'NaN', '4 MB MB', '0.0000001', '4,', 'MB', '½']) assert.equal(parseLimit(bad, 'MB'), null, `refused: ${bad}`);
assert.equal(B('0.001', 'KB'), 1, 'one byte is the smallest limit');
assert.equal(parseLimit('0.0009', 'KB'), null);

// ---- the steps ----
assert.equal(LIMIT_STEPS.length, 20);
for (let i = 1; i < LIMIT_STEPS.length; i++) {
  const [d0, q0] = LIMIT_STEPS[i - 1], [d1, q1] = LIMIT_STEPS[i];
  assert.ok(d1 <= d0 && q1 <= q0 && (d1 < d0 || q1 < q0), `step ${i} lower than step ${i - 1} in neither number`);
}
assert.deepEqual(LIMIT_STEPS[0], [300, 95]); assert.deepEqual(LIMIT_STEPS.at(-1), [30, 25]);
assert.ok(Math.ceil(Math.log2(LIMIT_STEPS.length + 1)) + 2 <= LIMIT_TRIES, 'halving plus two steps in between fit in the tries');
// in between: only where both numbers differ, each at least as high as the lower step in both numbers
assert.deepEqual(betweenSteps([[165, 75], [150, 70]], 1), [[165, 70], [150, 75]]);
assert.deepEqual(betweenSteps([[300, 90], [300, 85]], 1), []);
assert.deepEqual(betweenSteps([[220, 85], [165, 85]], 1), []);
assert.deepEqual(betweenSteps(LIMIT_STEPS, 0), []);
assert.deepEqual(betweenSteps(LIMIT_STEPS, -1), []);
for (let k = 1; k < LIMIT_STEPS.length; k++) for (const [d, q] of betweenSteps(LIMIT_STEPS, k)) {
  assert.ok(d >= LIMIT_STEPS[k][0] && q >= LIMIT_STEPS[k][1] && d <= LIMIT_STEPS[k - 1][0] && q <= LIMIT_STEPS[k - 1][1], `between ${k}`);
  assert.ok(!LIMIT_STEPS.some(([a, b]) => a === d && b === q), 'not a step of the list');
}

// ---- the search ----
// sizes: bytes per step (falling down the list); real: what saving gives (default the same)
async function search(sizes, limit, { real = sizes, onlyLast = false, maxTries } = {}) {
  const measured = [], confirmed = [];
  const r = await searchSteps({ n: sizes.length, limit, onlyLast, maxTries, measure: async (k) => { measured.push(k); return sizes[k]; }, confirm: async (k) => { confirmed.push(k); return real[k]; } });
  return { ...r, measured, confirmed };
}
const fall = Array.from({ length: 16 }, (_, k) => 1000 - k * 50); // 1000, 950, ... 250 (16 steps of a made-up list)
for (let limit = 200; limit <= 1100; limit += 25) {
  const r = await search(fall, limit);
  const want = fall.findIndex((s) => s <= limit);
  assert.equal(r.fit, want, `limit ${limit}: first fitting step`);
  assert.ok(r.tries <= LIMIT_TRIES, `limit ${limit}: tries ${r.tries}`);
  assert.equal(new Set(r.measured).size, r.measured.length, 'no step measured twice');
  if (want >= 0) { assert.ok(fall[r.fit] <= limit); assert.ok(r.fit === 0 || r.measured.includes(r.fit - 1) || fall[r.fit - 1] > limit); }
  else { assert.equal(r.smallest, 15, 'nothing fits: the lowest step is measured and is the smallest'); }
}
{ // the search halves: 16 steps, at most 5 measured
  for (let limit = 200; limit <= 1100; limit += 10) assert.ok((await search(fall, limit)).tries <= 5, `limit ${limit}`);
}
{ // an estimate within the limit whose saved file is over: that step counts as over, the search goes on lower
  const real = fall.map((s, k) => (k === 7 ? 701 : s)); // step 7 estimated 650, saved 701
  const r = await search(fall, 700, { real });
  assert.equal(r.fit, 8, 'the step below the one whose saved file was over');
  assert.ok(r.confirmed.includes(7) && r.confirmed.includes(8));
  assert.equal(r.sizes.get(7), 701, 'the saved size replaces the estimate');
}
{ // a confirmed fit is never over the limit, whatever the estimates say
  const real = fall.map((s) => s + 120);
  for (let limit = 200; limit <= 1100; limit += 25) {
    const r = await search(fall, limit, { real });
    if (r.fit >= 0) assert.ok(real[r.fit] <= limit, `limit ${limit}: step ${r.fit} saved ${real[r.fit]}`);
  }
}
{ // the floor is over the limit: only the lowest step, and nothing fits
  const r = await search(fall, 100, { onlyLast: true });
  assert.deepEqual(r.measured, [15]); assert.equal(r.fit, -1); assert.equal(r.smallest, 15);
}
{ // sizes that do not fall everywhere: the result is still within the limit, and the smallest is the fewest bytes
  const bumpy = [900, 850, 870, 600, 640, 500, 520, 400, 420, 300, 330, 250, 260, 240, 245, 230];
  for (let limit = 200; limit <= 950; limit += 10) {
    const r = await search(bumpy, limit);
    if (r.fit >= 0) assert.ok(bumpy[r.fit] <= limit);
    else { const m = Math.min(...r.sizes.values()); assert.equal(r.sizes.get(r.smallest), m); }
  }
}
{ // tries run out: the search stops and says which steps it measured
  const r = await search(fall, 260, { maxTries: 2 });
  assert.equal(r.tries, 2); assert.equal(r.fit, -1);
}

// ---- a picture's JPEG before it is decoded (2026-12-20: a JPEG with an Exif orientation was saved turned or left
// out with the sentence of the kinds not re-encoded; one of another size than the PDF's, and one over the limit of
// pixels, were said with that sentence too) ----
{
  const fs = await import('node:fs');
  const { storedJpeg, jpegCheck, overPixels, PictureError, PICTURE_MAX_PIXELS } = await import('../src/compress-core.js');
  const { jpegFacts, jpegSegments, segKind } = await import('../src/crop-engine.js');
  // the limit is the canvas area src/common.js holds other tools to
  const common = fs.readFileSync(new URL('../src/common.js', import.meta.url), 'utf8');
  assert.equal(PICTURE_MAX_PIXELS, Number(/CANVAS_AREA = (\d+)/.exec(common)[1]), 'PICTURE_MAX_PIXELS = src/common.js CANVAS_AREA');
  const seg = (m, p) => Buffer.concat([Buffer.from([0xff, m, (p.length + 2) >> 8, (p.length + 2) & 255]), Buffer.from(p)]);
  const exif = (o) => seg(0xe1, Buffer.from(`Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0${String.fromCharCode(o)}\0\0\0\0\0\0`, 'latin1'));
  const xmp = seg(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>', 'latin1'));
  const jpg = (w, h, ...app) => new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xd8]), ...app, seg(0xc0, [8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]), seg(0xda, [1, 1, 0, 0, 0x3f, 0]), Buffer.from([1, 2, 3, 4, 0xff, 0xd9])]));
  const bytes = async (b) => new Uint8Array(await b.arrayBuffer());
  const thrown = (f) => { try { f(); return null; } catch (e) { return e instanceof PictureError ? [e.code, e.w, e.h] : ['other', String(e)]; } };
  for (let o = 1; o <= 8; o++) { // every orientation: the Exif goes, the XMP and the rest stay, the frame is the stored one
    const a = jpg(1600, 1200, exif(o), xmp), b = await bytes(storedJpeg(a, 1600, 1200));
    assert.equal(jpegFacts(a).orient, o, `orientation ${o} in the sample`);
    assert.deepEqual([jpegFacts(b).orient, jpegFacts(b).w, jpegFacts(b).h, jpegSegments(b).map((x) => segKind(b, x)).join(' ')], [1, 1600, 1200, 'xmp other other'], `orientation ${o}: decoded without its Exif, as stored`);
    assert.equal(b.length, a.length - exif(o).length, `orientation ${o}: only the Exif segment left out`);
  }
  { const a = jpg(64, 32, xmp); assert.deepEqual(await bytes(storedJpeg(a, 64, 32)), a, 'no Exif: the bytes as they are'); }
  // another size than the PDF's (sides swapped, as a turned picture would be): left out before it is decoded
  assert.deepEqual(thrown(() => jpegCheck(jpg(1600, 1200, exif(6)), 1200, 1600)), ['size', 1600, 1200], 'frame 1600 x 1200 in a PDF that says 1200 x 1600');
  assert.deepEqual(thrown(() => storedJpeg(jpg(1600, 1200), 1600, 1201)), ['size', 1600, 1200], 'one row more in the PDF');
  // the limit of pixels, from the frame header and from the PDF's numbers (a square of the limit fits)
  const side = Math.sqrt(PICTURE_MAX_PIXELS);
  assert.equal(side, 16384);
  assert.deepEqual([thrown(() => jpegCheck(jpg(side, side), side, side)), thrown(() => jpegCheck(jpg(side + 1, side), side + 1, side))], [null, ['pixels', side + 1, side]], 'a JPEG of 16,384 x 16,384 is read, one column more is left out');
  assert.deepEqual([overPixels(side, side), overPixels(side + 1, side), overPixels(65535, 1)], [false, true, false], 'the PDF\'s Width x Height against the limit');
  // a header that cannot be read is left to the browser: the bytes as they are, no error
  const junk = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1, 2, 3]);
  assert.deepEqual([thrown(() => jpegCheck(junk, 8, 8)), (await bytes(storedJpeg(junk, 8, 8))).length], [null, junk.length], 'a cut header: left to the browser');
}
console.log('pdf-target: ok');
