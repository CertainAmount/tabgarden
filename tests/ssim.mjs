// src/ssim.js against scikit-image 0.26.0 structural_similarity(data_range=255, gaussian_weights=True, sigma=1.5,
// use_sample_covariance=False) on the same made-up pictures (the formulas below, written the same way in numpy;
// expected values computed 2026-11-30). Run: node tests/ssim.mjs
import assert from 'node:assert/strict';
import { ssim } from '../src/ssim.js';

function pics(w, h, kind) {
  const a = new Float64Array(w * h), b = new Float64Array(w * h);
  const clip = (v) => Math.min(255, Math.max(0, v));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (kind === 0) { a[i] = (x * 7 + y * 13 + (x * y) % 17) % 256; b[i] = clip(a[i] + (((x * 31 + y * 17) % 21) - 10)); }
    else if (kind === 1) { const g = (Math.floor(x * 255 / (w - 1)) + y * 3) % 256; a[i] = g; b[i] = g - (g % 32); }
    else { const c = (Math.floor(x / 8) + Math.floor(y / 8)) % 2; a[i] = c * 200 + 20; b[i] = clip(c * 180 + 40 + ((x + y) % 5)); }
  }
  return [a, b];
}
const cases = [[64, 48, 0, 0.979197], [97, 61, 1, 0.652404], [40, 33, 2, 0.971966], [64, 48, 1, 0.698377]];
for (const [w, h, k, want] of cases) {
  const [a, b] = pics(w, h, k); const got = ssim(a, b, w, h);
  assert.ok(Math.abs(got - want) < 1e-5, `${w}x${h} kind ${k}: ${got} vs scikit-image ${want}`);
  assert.ok(Math.abs(ssim(a, a, w, h) - 1) < 1e-12, 'same picture = 1');
}
assert.throws(() => ssim(new Float64Array(4), new Float64Array(4), 2, 2), /too small/);
assert.throws(() => ssim(new Float64Array(12), new Float64Array(16), 4, 3), /sizes differ/);
console.log(`ssim: ${cases.length} pictures match scikit-image within 1e-5`);
