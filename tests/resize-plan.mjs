// Resize Image's size rules and halving steps in Node (src/resize-plan.js), run by tests/resize-image-e2e.cjs:
//   - the canvas limits are src/common.js CANVAS_SIDE and CANVAS_AREA (read from its source: that module needs a page)
//   - the halving loop is the one of src/common.js resizeCanvas, which Compress Image and a browser without the worker
//     use (the same two expressions in both sources), and gives the steps below on a table of sizes
//   - sizePlan on the rules the page states: Keep aspect ratio, Do not enlarge, Percent (JavaScript's rounding, half up),
//     a field emptied, the canvas limits, a WebP side, the pixel limit of the picture itself
import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { sizePlan, targetSize, halvings, canvasFits, overSource, noPixel, CANVAS_SIDE, CANVAS_AREA, SOURCE_MP } from '../src/resize-plan.js';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const common = fs.readFileSync(path.join(SRC, 'common.js'), 'utf8'), plan = fs.readFileSync(path.join(SRC, 'resize-plan.js'), 'utf8');
const m = /export const CANVAS_SIDE = (\d+), CANVAS_AREA = (\d+);/.exec(common);
assert.ok(m, 'src/common.js: CANVAS_SIDE and CANVAS_AREA not found');
assert.deepEqual([CANVAS_SIDE, CANVAS_AREA], [Number(m[1]), Number(m[2])], 'the canvas limits = src/common.js');
for (const expr of ['while (sw / 2 >= tw && sh / 2 >= th)', 'Math.max(tw, Math.round(sw / 2))', 'Math.max(th, Math.round(sh / 2))']) {
  assert.ok(common.includes(expr), `src/common.js resizeCanvas: ${expr} not found`);
  assert.ok(plan.includes(expr), `src/resize-plan.js halvings: ${expr} not found`);
}
// the steps: halves while half is still the target or more, then the target
assert.deepEqual(halvings(4000, 3000, 1200, 900), [[2000, 1500], [1200, 900]]);
assert.deepEqual(halvings(10000, 10000, 1200, 1200), [[5000, 5000], [2500, 2500], [1250, 1250], [1200, 1200]]);
assert.deepEqual(halvings(800, 600, 1600, 1200), [[1600, 1200]], 'enlarging: one step');
assert.deepEqual(halvings(12000, 1500, 300, 300), [[6000, 750], [3000, 375], [300, 300]], 'a squeezed side stops the halving');
assert.deepEqual(halvings(1001, 1001, 500, 500), [[501, 501], [500, 500]], 'halves rounded half up');

const PX = { mode: 'px', w: 1200, h: 0, pct: 50, keep: true };
let GRID = 0;
assert.deepEqual(targetSize(4000, 3000, PX), [1200, 900]);
assert.deepEqual(targetSize(3, 1, { ...PX, w: 2 }), [2, 1], '0.667 rounds to 1');
assert.deepEqual(targetSize(4, 1, { ...PX, w: 2 }), [2, 1], '0.5 rounds up, as Math.round does');
assert.deepEqual(targetSize(800, 600, { ...PX, noUp: true }), [800, 600], 'Do not enlarge keeps a smaller picture');
assert.deepEqual(targetSize(800, 600, PX), [1200, 900], 'enlarged when allowed');
assert.deepEqual(targetSize(4000, 3000, { ...PX, w: 1000, h: 1000, keep: false }), [1000, 1000], 'ratio off: both typed');
assert.deepEqual(targetSize(4000, 3000, { ...PX, w: 1000, h: 1000, keep: true }), [1000, 750], 'ratio on: the height follows');
assert.deepEqual(targetSize(400, 301, { ...PX, w: 200 }), [200, 151], '150.5 rounds up to 151, not down');
assert.deepEqual(targetSize(800, 600, { ...PX, w: 1000, h: 500, keep: false, noUp: true }), [800, 600], 'Do not enlarge: one side larger is enough to keep the size');
assert.deepEqual(targetSize(800, 600, { ...PX, w: 500, h: 700, keep: false, noUp: true }), [800, 600], 'Do not enlarge: the height larger is enough too');
assert.deepEqual(targetSize(800, 600, { ...PX, w: 500, h: 400, keep: false, noUp: true }), [500, 400], 'Do not enlarge: both smaller is resized');
assert.deepEqual(targetSize(6, 27, { ...PX, w: 13 }), [13, 59], '27 x 13 / 6 = 58.5 rounds up to 59 (ih * (w / iw) gave 58.4999...)');
{ // the height with Keep aspect ratio on a grid of whole numbers = the exact rounding half up in integers
  let n = 0;
  for (let iw = 1; iw <= 120; iw++) for (let ih = 1; ih <= 120; ih++) for (const w of [1, 2, 3, 7, 13, 64, 99, 1200]) {
    const want = Math.max(1, Math.floor((2 * ih * w + iw) / (2 * iw)));
    assert.equal(targetSize(iw, ih, { ...PX, w })[1], want, `${iw} x ${ih} at width ${w}`); n++;
  }
  for (let iw = 1; iw <= 300; iw++) for (const pct of [1, 7, 25, 33, 50, 99, 150, 400]) { // percent: iw * pct / 100, half up
    assert.equal(targetSize(iw, iw, { mode: 'pct', pct })[0], Math.max(1, Math.floor((2 * iw * pct + 100) / 200)), `${iw} at ${pct} %`); n++;
  }
  GRID = n;
}
assert.deepEqual(targetSize(400, 300, { mode: 'pct', pct: 37 }), [148, 111]);
assert.deepEqual(targetSize(1, 1, { mode: 'pct', pct: 1 }), [1, 1], 'never under 1 pixel');
assert.deepEqual(sizePlan(10, 10, { ...PX, w: 0 }, true, 'image/png'), { bad: 'width' });
assert.deepEqual(sizePlan(10, 10, { mode: 'pct', pct: 0 }, true, 'image/png'), { bad: 'pct' });
assert.deepEqual(sizePlan(800, 600, { ...PX, w: 40000 }, false, 'image/png'), { tw: 40000, th: 30000, kept: false, over: false, fits: false, webp: null });
assert.equal(sizePlan(10000, 100, { mode: 'pct', pct: 200 }, false, 'image/webp').webp.limit, 16383, 'a WebP wider than 16,383 px');
assert.equal(sizePlan(10000, 100, { mode: 'pct', pct: 200 }, false, 'image/jpeg').webp, null, 'a JPG may be that wide');
assert.equal(SOURCE_MP, 100);
assert.equal(overSource(10000, 10000), false, '100,000,000 pixels: taken');
assert.equal(overSource(10000, 10001), true, 'one row more: over');
assert.equal(sizePlan(10000, 10001, PX, true, 'image/png').over, true);
assert.equal(canvasFits(32767, 8192), true); assert.equal(canvasFits(32768, 1), false); assert.equal(canvasFits(16384, 16385), false);
{ // noPixel: a context of w x h whose only visible pixel is at row y (none: null), and the rows it was asked for
  const ctx = (w, h, y) => ({ asked: 0, getImageData(x0, y0, dw, dh) { assert.ok(y0 + dh <= h && dw === w, 'inside the canvas'); this.asked += dh; const d = new Uint8ClampedArray(dw * dh * 4); if (y != null && y >= y0 && y < y0 + dh) d[((y - y0) * dw + dw - 1) * 4 + 3] = 1; return { data: d }; } });
  for (const [w, h, y] of [[5, 3, 0], [5, 3, 2], [40000, 700, 699], [40000, 700, 256]]) assert.equal(noPixel(ctx(w, h, y), w, h), false, `a pixel in row ${y} of ${w} x ${h} is seen`);
  const none = ctx(40000, 700, null); assert.equal(noPixel(none, 40000, 700), true, 'no pixel'); assert.equal(none.asked, 700, 'every row looked at');
}
console.log(`resize-plan (tests/resize-plan.mjs): canvas limits = src/common.js, the halving loop = resizeCanvas, steps on 5 sizes, the size rules on 20 cases and ${GRID.toLocaleString('en-US')} sizes of a grid against integer rounding, the 100-megapixel limit at and one row past it`);
