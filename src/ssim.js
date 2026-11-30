// Mean structural similarity (SSIM) of two gray pictures of w x h (values 0-255, row by row; sums are kept in 64-bit floats).
// Same definition as scikit-image structural_similarity(data_range=255, gaussian_weights=True, sigma=1.5,
// use_sample_covariance=False): Gaussian window sigma 1.5 cut at 3.5 sigma (11 taps), edges mirrored like
// scipy's 'reflect' mode, constants K1 = 0.01 and K2 = 0.03, and the mean taken without the 5 px border.
// tests/ssim.mjs checks it against numbers from scikit-image.
const R = 5, SIGMA = 1.5;
const KERNEL = (() => {
  const k = new Float64Array(2 * R + 1); let sum = 0;
  for (let i = -R; i <= R; i++) { k[i + R] = Math.exp(-(i * i) / (2 * SIGMA * SIGMA)); sum += k[i + R]; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return k;
})();
// scipy 'reflect': d c b a | a b c d | d c b a
const mirror = (i, n) => { for (;;) { if (i < 0) i = -i - 1; else if (i >= n) i = 2 * n - i - 1; else return i; } };

// Gaussian blur of src (w x h) into out, tmp is scratch space of the same size.
function blur(src, w, h, out, tmp) {
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      if (x >= R && x < w - R) for (let k = -R; k <= R; k++) s += KERNEL[k + R] * src[row + x + k];
      else for (let k = -R; k <= R; k++) s += KERNEL[k + R] * src[row + mirror(x + k, w)];
      tmp[row + x] = s;
    }
  }
  for (let y = 0; y < h; y++) {
    const inner = y >= R && y < h - R;
    for (let x = 0; x < w; x++) {
      let s = 0;
      if (inner) for (let k = -R; k <= R; k++) s += KERNEL[k + R] * tmp[(y + k) * w + x];
      else for (let k = -R; k <= R; k++) s += KERNEL[k + R] * tmp[mirror(y + k, h) * w + x];
      out[y * w + x] = s;
    }
  }
}

export function ssim(a, b, w, h) {
  if (a.length !== w * h || b.length !== w * h) throw new Error('ssim: sizes differ');
  if (w <= 2 * R || h <= 2 * R) throw new Error('ssim: picture too small');
  const n = w * h, tmp = new Float64Array(n), prod = new Float64Array(n);
  const ma = new Float64Array(n), mb = new Float64Array(n), saa = new Float64Array(n), sbb = new Float64Array(n), sab = new Float64Array(n);
  blur(a, w, h, ma, tmp); blur(b, w, h, mb, tmp);
  for (let i = 0; i < n; i++) prod[i] = a[i] * a[i]; blur(prod, w, h, saa, tmp);
  for (let i = 0; i < n; i++) prod[i] = b[i] * b[i]; blur(prod, w, h, sbb, tmp);
  for (let i = 0; i < n; i++) prod[i] = a[i] * b[i]; blur(prod, w, h, sab, tmp);
  const C1 = (0.01 * 255) ** 2, C2 = (0.03 * 255) ** 2;
  let sum = 0;
  for (let y = R; y < h - R; y++) for (let x = R; x < w - R; x++) {
    const i = y * w + x, ux = ma[i], uy = mb[i];
    const vx = saa[i] - ux * ux, vy = sbb[i] - uy * uy, vxy = sab[i] - ux * uy;
    sum += ((2 * ux * uy + C1) * (2 * vxy + C2)) / ((ux * ux + uy * uy + C1) * (vx + vy + C2));
  }
  return sum / ((w - 2 * R) * (h - 2 * R));
}
