// Compress PDF, the parts that need no page: picture resampling, the picture quality check and the drawn size of
// every picture on the pages. No DOM here, so the tests run these same functions in Node.
//
// Resampling: Lanczos (a = 3) with the same weights, fixed-point rounding and pass order (rows, then columns) as the
// Pillow image library, so a picture made smaller here equals the "Lanczos reference" the quality check compares with.
// Quality check: SSIM as defined by Wang, Bovik, Sheikh and Simoncelli (IEEE Trans. Image Processing 13(4), 2004):
// 11 x 11 Gaussian weights (sigma 1.5), K1 = 0.01, K2 = 0.03, mean over the map without the 5-pixel border, on the
// grey (luma) channel. Also SSIM over "detailed" pixels only (local standard deviation of the reference >= 8, Gaussian
// sigma 1.5: strokes of letters, edges, texture), PSNR of the grey channel and the mean absolute difference of the two
// colour channels (Cb, Cr).

import { exifParts, withoutParts, jpegFacts } from './crop-engine.js';

// ---- resampling (Pillow Resample.c, 8 bits per channel) ----
const PREC = 22; // Pillow: 32 - 8 - 2
const sinc = (x) => { if (x === 0) return 1; x *= Math.PI; return Math.sin(x) / x; };
const lanczos3 = (x) => (x >= -3 && x < 3 ? sinc(x) * sinc(x / 3) : 0);
const triangle = (x) => { x = Math.abs(x); return x < 1 ? 1 - x : 0; }; // Pillow BILINEAR: a softer filter, support 1
const FILTERS = { lanczos: [lanczos3, 3], triangle: [triangle, 1] };
function coeffs(inSize, outSize, filter = 'lanczos') {
  const [kernel, fsupport] = FILTERS[filter];
  const scale = inSize / outSize, fs = Math.max(scale, 1), support = fsupport * fs, ksize = Math.ceil(support) * 2 + 1;
  const kk = new Int32Array(outSize * ksize), bounds = new Int32Array(outSize * 2), pre = new Float64Array(ksize);
  for (let xx = 0; xx < outSize; xx++) {
    const center = (xx + 0.5) * scale, ss = 1 / fs;
    let xmin = Math.trunc(center - support + 0.5); if (xmin < 0) xmin = 0;
    let xmax = Math.trunc(center + support + 0.5); if (xmax > inSize) xmax = inSize;
    xmax -= xmin;
    let ww = 0;
    for (let x = 0; x < xmax; x++) { const w = kernel((x + xmin - center + 0.5) * ss); pre[x] = w; ww += w; }
    for (let x = 0; x < xmax; x++) {
      const v = ww !== 0 ? pre[x] / ww : pre[x];
      kk[xx * ksize + x] = v < 0 ? Math.trunc(-0.5 + v * (1 << PREC)) : Math.trunc(0.5 + v * (1 << PREC));
    }
    bounds[xx * 2] = xmin; bounds[xx * 2 + 1] = xmax;
  }
  return { kk, bounds, ksize };
}
// one pass along rows (step 1 between taps: horizontal; step = row length: vertical), n channels of ch per pixel.
// Typed arrays are always Uint8Array here so the loops stay monomorphic (fast in every engine).
function pass(src, dst, lines, outLen, inStride, outStride, tapStep, lineStepIn, lineStepOut, ch, n, kk, bounds, ksize) {
  const half = 1 << (PREC - 1);
  for (let l = 0; l < lines; l++) {
    const bi = l * lineStepIn, bo = l * lineStepOut;
    for (let x = 0; x < outLen; x++) {
      const xmin = bounds[x * 2], xmax = bounds[x * 2 + 1], k = x * ksize, o = bo + x * outStride;
      for (let c = 0; c < n; c++) {
        let s = half, p = bi + xmin * inStride + c;
        for (let i = 0; i < xmax; i++, p += tapStep) s += src[p] * kk[k + i];
        s >>= PREC;
        dst[o + c] = s < 0 ? 0 : s > 255 ? 255 : s;
      }
    }
  }
}
const u8 = (a) => (a instanceof Uint8Array ? a : new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
// src: w x h pixels, ch interleaved channels (1 = grey, 4 = RGBA with alpha 255). Returns tw x th, same layout (Uint8Array).
// filter: 'lanczos' (default) or 'triangle'
export function resample(src, w, h, ch, tw, th, filter = 'lanczos') {
  const n = ch === 4 ? 3 : 1;
  let cur = u8(src), cw = w;
  if (tw !== w) {
    const { kk, bounds, ksize } = coeffs(w, tw, filter), out = new Uint8Array(tw * h * ch);
    if (ch === 4) out.fill(255);
    pass(cur, out, h, tw, ch, ch, ch, w * ch, tw * ch, ch, n, kk, bounds, ksize);
    cur = out; cw = tw;
  }
  if (th !== h) {
    const { kk, bounds, ksize } = coeffs(h, th, filter), out = new Uint8Array(cw * th * ch), stride = cw * ch;
    if (ch === 4) out.fill(255);
    // vertical, a whole output row at a time (reads the source rows in order)
    const acc = new Int32Array(stride), half = 1 << (PREC - 1);
    for (let y = 0; y < th; y++) {
      const ymin = bounds[y * 2], ymax = bounds[y * 2 + 1], k = y * ksize, o = y * stride;
      acc.fill(half);
      for (let i = 0; i < ymax; i++) { const kv = kk[k + i], r = (ymin + i) * stride; for (let x = 0; x < stride; x++) acc[x] += cur[r + x] * kv; }
      for (let x = 0; x < stride; x++) { if (ch === 4 && (x & 3) === 3) continue; const v = acc[x] >> PREC; out[o + x] = v < 0 ? 0 : v > 255 ? 255 : v; }
    }
    cur = out;
  }
  return cur;
}

// ---- quality ----
// grey value as Pillow converts RGB to L
export function luma(px, ch, count) {
  const y = new Uint8Array(count);
  if (ch === 1) { y.set(px.subarray(0, count)); return y; }
  for (let i = 0, j = 0; i < count; i++, j += 4) y[i] = (px[j] * 19595 + px[j + 1] * 38470 + px[j + 2] * 7471 + 0x8000) >>> 16;
  return y;
}
// mean absolute difference of Cb and Cr (JPEG/JFIF coefficients in 1/64 steps; within 1 of Pillow's conversion)
const TAB = (k) => Int32Array.from({ length: 256 }, (_, i) => Math.trunc(k * i * 64));
const CB = [TAB(-0.168736), TAB(-0.331264), TAB(0.5)], CR = [TAB(0.5), TAB(-0.418688), TAB(-0.081312)];
export function chromaMae(a, b, count) {
  let s = 0;
  const cb = (r, g, u) => (CB[0][r] + CB[1][g] + CB[2][u]) >> 6, cr = (r, g, u) => (CR[0][r] + CR[1][g] + CR[2][u]) >> 6;
  for (let i = 0, j = 0; i < count; i++, j += 4) {
    s += Math.abs(cb(a[j], a[j + 1], a[j + 2]) - cb(b[j], b[j + 1], b[j + 2])) + Math.abs(cr(a[j], a[j + 1], a[j + 2]) - cr(b[j], b[j + 1], b[j + 2]));
  }
  return s / (2 * count);
}
const gauss = (sigma, r) => { const k = new Float64Array(2 * r + 1); let t = 0; for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-0.5 * i * i / (sigma * sigma)); t += k[i + r]; } for (let i = 0; i < k.length; i++) k[i] /= t; return k; };
const K5 = gauss(1.5, 5), K6 = gauss(1.5, 6); // SciPy radius int(truncate * sigma + 0.5): truncate 3.5 (SSIM), 4.0 (detail mask)
const refl = (i, n) => { for (;;) { if (i < 0) i = -i - 1; else if (i >= n) i = 2 * n - i - 1; else return i; } }; // SciPy "reflect"
// a, b: grey planes (Uint8Array) of w x h. Returns { ssim, detail, psnr } (detail NaN when no pixel is detailed).
export function compareGrey(a, b, w, h) {
  const R = 6, BAND = 64, rows = BAND + 2 * R, C1 = (0.01 * 255) ** 2, C2 = (0.03 * 255) ** 2, W = w + 2 * R;
  const H = Array.from({ length: 7 }, () => new Float64Array(rows * w)); // per row, filtered along x: ua ub aa bb ab (K5), ua6 aa6 (K6)
  const A = Array.from({ length: 7 }, () => new Float64Array(w)); // filtered along y too, one output row
  const pa = new Float64Array(W), pb = new Float64Array(W), qa = new Float64Array(W), qb = new Float64Array(W), qab = new Float64Array(W), xi = new Int32Array(W);
  for (let x = 0; x < W; x++) xi[x] = refl(x - R, w);
  let sumS = 0, nS = 0, sumD = 0, nD = 0, se = 0;
  for (let i = 0; i < w * h; i++) { const d = a[i] - b[i]; se += d * d; }
  const [H0, H1, H2, H3, H4, H5, H6] = H, [A0, A1, A2, A3, A4, A5, A6] = A;
  for (let y0 = 0; y0 < h; y0 += BAND) {
    const y1 = Math.min(h, y0 + BAND), nr = y1 - y0 + 2 * R;
    for (let r = 0; r < nr; r++) {
      const sy = refl(y0 - R + r, h) * w;
      for (let x = 0; x < W; x++) { const va = a[sy + xi[x]], vb = b[sy + xi[x]]; pa[x] = va; pb[x] = vb; qa[x] = va * va; qb[x] = vb * vb; qab[x] = va * vb; }
      const o = r * w;
      for (let x = 0; x < w; x++) {
        const c = x + R;
        let ua = K5[5] * pa[c], ub = K5[5] * pb[c], aa = K5[5] * qa[c], bb = K5[5] * qb[c], ab = K5[5] * qab[c];
        for (let t = 1; t <= 5; t++) { const k = K5[5 + t]; ua += k * (pa[c - t] + pa[c + t]); ub += k * (pb[c - t] + pb[c + t]); aa += k * (qa[c - t] + qa[c + t]); bb += k * (qb[c - t] + qb[c + t]); ab += k * (qab[c - t] + qab[c + t]); }
        let u6 = K6[6] * pa[c], a6 = K6[6] * qa[c];
        for (let t = 1; t <= 6; t++) { const k = K6[6 + t]; u6 += k * (pa[c - t] + pa[c + t]); a6 += k * (qa[c - t] + qa[c + t]); }
        H0[o + x] = ua; H1[o + x] = ub; H2[o + x] = aa; H3[o + x] = bb; H4[o + x] = ab; H5[o + x] = u6; H6[o + x] = a6;
      }
    }
    for (let y = y0; y < y1; y++) {
      const base = (y - y0) * w; // buffer row of the first K6 tap (y - 6); the K5 taps start one row later
      for (let i = 0; i < 7; i++) A[i].fill(0);
      for (let t = 0; t < 11; t++) { const k = K5[t], j = base + (t + 1) * w; for (let x = 0; x < w; x++) { A0[x] += k * H0[j + x]; A1[x] += k * H1[j + x]; A2[x] += k * H2[j + x]; A3[x] += k * H3[j + x]; A4[x] += k * H4[j + x]; } }
      for (let t = 0; t < 13; t++) { const k = K6[t], j = base + t * w; for (let x = 0; x < w; x++) { A5[x] += k * H5[j + x]; A6[x] += k * H6[j + x]; } }
      const inY = y >= 5 && y < h - 5;
      for (let x = 0; x < w; x++) {
        const ux = A0[x], uy = A1[x], vx = A2[x] - ux * ux, vy = A3[x] - uy * uy, vxy = A4[x] - ux * uy;
        const S = ((2 * ux * uy + C1) * (2 * vxy + C2)) / ((ux * ux + uy * uy + C1) * (vx + vy + C2));
        if (inY && x >= 5 && x < w - 5) { sumS += S; nS++; }
        if (A6[x] - A5[x] * A5[x] >= 64) { sumD += S; nD++; } // local standard deviation >= 8
      }
    }
  }
  const mse = se / (w * h);
  // the sums too: a page check adds up the parts of a page that changed (see the page view below)
  return { ssim: nS ? sumS / nS : 1, detail: nD ? sumD / nD : NaN, psnr: mse === 0 ? Infinity : 10 * Math.log10(65025 / mse), sumS, nS, sumD, nD };
}
// The same comparison when one side (a) is compared with many others: its filtered planes (mean, variance and which
// pixels are detailed) are worked out once (prepGrey) and each comparison then filters only the other side and the
// product (compareTo). The numbers agree with compareGrey to within rounding (the planes are kept as 32-bit floats).
// Memory: 9 bytes per pixel kept, 16 more while preparing; callers use it up to PREP_MAX pixels.
export const PREP_MAX = 3e6;
export function prepGrey(a, w, h) {
  const R = 6, W = w + 2 * R, n = w * h;
  const ux = new Float32Array(n), vx = new Float32Array(n), det = new Uint8Array(n);
  const p = new Float64Array(W), q = new Float64Array(W), xi = new Int32Array(W);
  for (let x = 0; x < W; x++) xi[x] = refl(x - R, w);
  const hu = new Float32Array(n), hq = new Float32Array(n), hu6 = new Float32Array(n), hq6 = new Float32Array(n); // filtered along x (transient)
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < W; x++) { const v = a[r + xi[x]]; p[x] = v; q[x] = v * v; }
    for (let x = 0; x < w; x++) {
      const c = x + R;
      let u = K5[5] * p[c], qq = K5[5] * q[c]; for (let t = 1; t <= 5; t++) { const k = K5[5 + t]; u += k * (p[c - t] + p[c + t]); qq += k * (q[c - t] + q[c + t]); }
      let u6 = K6[6] * p[c], q6 = K6[6] * q[c]; for (let t = 1; t <= 6; t++) { const k = K6[6 + t]; u6 += k * (p[c - t] + p[c + t]); q6 += k * (q[c - t] + q[c + t]); }
      hu[r + x] = u; hq[r + x] = qq; hu6[r + x] = u6; hq6[r + x] = q6;
    }
  }
  const su = new Float64Array(w), sq = new Float64Array(w), su6 = new Float64Array(w), sq6 = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    su.fill(0); sq.fill(0); su6.fill(0); sq6.fill(0);
    for (let t = 0; t < 11; t++) { const j = refl(y - 5 + t, h) * w, k = K5[t]; for (let x = 0; x < w; x++) { su[x] += k * hu[j + x]; sq[x] += k * hq[j + x]; } }
    for (let t = 0; t < 13; t++) { const j = refl(y - 6 + t, h) * w, k = K6[t]; for (let x = 0; x < w; x++) { su6[x] += k * hu6[j + x]; sq6[x] += k * hq6[j + x]; } }
    const o = y * w;
    for (let x = 0; x < w; x++) { const u = su[x]; ux[o + x] = u; vx[o + x] = sq[x] - u * u; det[o + x] = sq6[x] - su6[x] * su6[x] >= 64 ? 1 : 0; }
  }
  return { a, w, h, ux, vx, det };
}
// P: prepGrey of the first image; b: the second (grey plane, same size). Returns what compareGrey returns.
export function compareTo(P, b) {
  const { a, w, h, ux: UX, vx: VX, det } = P;
  const R = 6, BAND = 64, rows = BAND + 2 * R, C1 = (0.01 * 255) ** 2, C2 = (0.03 * 255) ** 2, W = w + 2 * R;
  const H0 = new Float64Array(rows * w), H1 = new Float64Array(rows * w), H2 = new Float64Array(rows * w); // ub, bb, ab along x (K5)
  const A0 = new Float64Array(w), A1 = new Float64Array(w), A2 = new Float64Array(w);
  const pb = new Float64Array(W), qb = new Float64Array(W), qab = new Float64Array(W), xi = new Int32Array(W);
  for (let x = 0; x < W; x++) xi[x] = refl(x - R, w);
  let sumS = 0, nS = 0, sumD = 0, nD = 0, se = 0;
  for (let i = 0; i < w * h; i++) { const d = a[i] - b[i]; se += d * d; }
  for (let y0 = 0; y0 < h; y0 += BAND) {
    const y1 = Math.min(h, y0 + BAND), nr = y1 - y0 + 2 * R;
    for (let r = 0; r < nr; r++) {
      const sy = refl(y0 - R + r, h) * w;
      for (let x = 0; x < W; x++) { const va = a[sy + xi[x]], vb = b[sy + xi[x]]; pb[x] = vb; qb[x] = vb * vb; qab[x] = va * vb; }
      const o = r * w;
      for (let x = 0; x < w; x++) {
        const c = x + R;
        let ub = K5[5] * pb[c], bb = K5[5] * qb[c], ab = K5[5] * qab[c];
        for (let t = 1; t <= 5; t++) { const k = K5[5 + t]; ub += k * (pb[c - t] + pb[c + t]); bb += k * (qb[c - t] + qb[c + t]); ab += k * (qab[c - t] + qab[c + t]); }
        H0[o + x] = ub; H1[o + x] = bb; H2[o + x] = ab;
      }
    }
    for (let y = y0; y < y1; y++) {
      const base = (y - y0) * w; // buffer row of tap y - 6; the K5 taps start one row later
      A0.fill(0); A1.fill(0); A2.fill(0);
      for (let t = 0; t < 11; t++) { const k = K5[t], j = base + (t + 1) * w; for (let x = 0; x < w; x++) { A0[x] += k * H0[j + x]; A1[x] += k * H1[j + x]; A2[x] += k * H2[j + x]; } }
      const inY = y >= 5 && y < h - 5, o = y * w;
      for (let x = 0; x < w; x++) {
        const u1 = UX[o + x], u2 = A0[x], v1 = VX[o + x], v2 = A1[x] - u2 * u2, v12 = A2[x] - u1 * u2;
        const S = ((2 * u1 * u2 + C1) * (2 * v12 + C2)) / ((u1 * u1 + u2 * u2 + C1) * (v1 + v2 + C2));
        if (inY && x >= 5 && x < w - 5) { sumS += S; nS++; }
        if (det[o + x]) { sumD += S; nD++; }
      }
    }
  }
  const mse = se / (w * h);
  return { ssim: nS ? sumS / nS : 1, detail: nD ? sumD / nD : NaN, psnr: mse === 0 ? Infinity : 10 * Math.log10(65025 / mse), sumS, nS, sumD, nD };
}
// ref, out: pixels of the same size (ch 1 or 4). Returns { ssim, detail, psnr, chroma }.
export function compare(ref, out, w, h, ch) {
  const n = w * h, g = compareGrey(luma(ref, ch, n), luma(out, ch, n), w, h);
  return { ...g, chroma: ch === 4 ? chromaMae(ref, out, n) : 0 };
}
// ref (ch 1 or 4) against a JPEG read back as RGBA (a grey picture is compared on its grey channel only)
export function measured(ref, outRgba, w, h, ch) {
  return ch === 4 ? compare(ref, outRgba, w, h, 4) : { ...compareGrey(ref, luma(outRgba, 4, w * h), w, h), chroma: 0 };
}
// floor: { ssim, detail, psnr, chroma }; a picture passes when it keeps every one (detail: when it has detailed pixels)
export const passes = (m, f) => m.ssim >= f.ssim && (Number.isNaN(m.detail) || m.detail >= f.detail) && m.psnr >= f.psnr && m.chroma <= f.chroma;

// ---- drawn size of each picture ----
// Reads the content of every page (and of the form XObjects drawn on it) and follows the transformation matrix to
// every "Do" of an image. Result: Map image ref string -> list of [width, height] in inches as drawn on a page (one
// entry per drawing). A page whose content cannot be read gets, for every image in its resources, one entry of the
// page's longest side in both directions (the image then never gets fewer pixels than the page needs).
const WS = new Uint8Array(256); for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
const DL = new Uint8Array(256); for (const c of '()<>[]{}/%') DL[c.charCodeAt(0)] = 1;
// A number as Poppler reads it: the digits after the point are added one by one (x + 0.1 d1 + 0.01 d2 ...), which
// can differ from the nearest double in the last bits. A picture edge that lands exactly on a pixel border is then
// rounded as Poppler rounds it (see placement).
function lexNumber(t) {
  let i = 0, neg = false;
  if (t[0] === '-') { neg = true; i++; } else if (t[0] === '+') i++;
  let x = 0;
  for (; i < t.length && t[i] !== '.'; i++) x = x * 10 + (t.charCodeAt(i) - 48);
  if (t[i] === '.') { let sc = 0.1; for (i++; i < t.length; i++) { x = x + sc * (t.charCodeAt(i) - 48); sc *= 0.1; } }
  return neg ? -x : x;
}
// calls op(name, operands) for every operator in a content stream; operands: numbers, { name } or null (others)
export function scanContent(s, op) {
  const n = s.length, st = [];
  let i = 0;
  while (i < n) {
    const c = s[i];
    if (WS[c]) { i++; continue; }
    if (c === 37) { while (i < n && s[i] !== 10 && s[i] !== 13) i++; continue; } // % comment
    if (c === 40) { // (string)
      let depth = 0;
      for (; i < n; i++) { const d = s[i]; if (d === 92) { i++; continue; } if (d === 40) depth++; else if (d === 41 && --depth === 0) { i++; break; } }
      st.push(null); continue;
    }
    if (c === 60) { if (s[i + 1] === 60) { i += 2; continue; } while (i < n && s[i] !== 62) i++; i++; st.push(null); continue; } // << or <hex>
    if (c === 62 || c === 91 || c === 93 || c === 123 || c === 125) { i += c === 62 && s[i + 1] === 62 ? 2 : 1; continue; }
    const j0 = c === 47 ? i + 1 : i;
    let j = j0; while (j < n && !WS[s[j]] && !DL[s[j]]) j++;
    if (j === j0 && c !== 47) { i++; continue; } // a lone delimiter we do not use
    let tok = ''; for (let k = j0; k < j; k++) tok += String.fromCharCode(s[k]);
    i = j;
    if (c === 47) { st.push({ name: tok.replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) }); continue; }
    if (/^[+-]?(\d+(?:\.\d*)?|\.\d+)$/.test(tok)) { st.push(lexNumber(tok)); continue; }
    if (tok === 'true' || tok === 'false' || tok === 'null') { st.push(null); continue; }
    if (tok === 'BI') { // inline image: skip to "ID", then its data up to "EI" between white space
      while (i < n && !(s[i] === 73 && s[i + 1] === 68 && WS[s[i - 1]] && (WS[s[i + 2]] || i + 2 >= n))) i++;
      i += 3;
      while (i < n && !(WS[s[i - 1]] && s[i] === 69 && s[i + 1] === 73 && (i + 2 >= n || WS[s[i + 2]] || DL[s[i + 2]]))) i++;
      i += 2; st.length = 0; continue;
    }
    op(tok, st); st.length = 0;
  }
}
const MAX_DRAWS = 20000; // per page
const mul = (m, c) => [m[0] * c[0] + m[1] * c[2], m[0] * c[1] + m[1] * c[3], m[2] * c[0] + m[3] * c[2], m[2] * c[1] + m[3] * c[3], m[4] * c[0] + m[5] * c[2] + c[4], m[4] * c[1] + m[5] * c[3] + c[5]];

// PL: the pdf-lib module; streamBytes(stream) -> Promise<Uint8Array> of the decoded data, or null when it cannot.
// Returns { sizes, pages, walked, unread }: sizes as above; pages, one per page: { box (the media box, as Poppler draws it),
// rotate, unit, draws: [{ ref, m }] (every drawing of an image with its matrix in the page's user space), or draws
// null when the page content could not be read }; walked: the XObject dictionaries of the content that was read (an
// image listed only in those and never drawn is not visible on any page); unread: the images in the resources of
// pages whose content could not be read.
export async function drawnSizes(PL, doc, streamBytes) {
  const { PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFNumber } = PL;
  const N = (s) => PDFName.of(s), ctx = doc.context, sizes = new Map(), pages = [], walked = new Set(), unread = new Set();
  const add = (ref, wi, hi) => { if (!(wi > 1e-6 && hi > 1e-6)) return; const k = ref.toString(); if (!sizes.has(k)) sizes.set(k, []); sizes.get(k).push([wi, hi]); };
  const xobjects = (res) => { res = ctx.lookup(res); const xo = res instanceof PDFDict ? res.lookup(N('XObject')) : null; return xo instanceof PDFDict ? xo : null; };
  const nums = (arr) => (arr instanceof PDFArray && arr.size() === 6 ? arr.asArray().map((v) => ctx.lookup(v)).map((v) => (v instanceof PDFNumber ? v.asNumber() : NaN)) : null);
  async function bytesOf(contents) {
    contents = ctx.lookup(contents);
    const parts = contents instanceof PDFArray ? contents.asArray().map((v) => ctx.lookup(v)) : [contents];
    const out = [];
    for (const p of parts) { if (!(p instanceof PDFStream)) continue; const b = await streamBytes(p); if (!b) return null; out.push(b, new Uint8Array([10])); }
    const all = new Uint8Array(out.reduce((t, b) => t + b.length, 0)); let o = 0; for (const b of out) { all.set(b, o); o += b.length; }
    return all;
  }
  // returns false when some content could not be read
  const formBytes = new Map();
  // budget: drawings (Do) and form expansions counted over the whole page; past MAX_DRAWS the page is given up (a form
  // drawn many times inside a form drawn many times grows exponentially) and gets the page-size fallback below
  async function walk(bytes, res, ctm0, chain0, unit, depth, stack, budget) {
    const xo = xobjects(res), todo = [];
    if (xo) budget.walked.add(xo);
    // chain: the matrices in the order they were set (the drawing of the page multiplies them onto its own matrix one
    // by one, and the rounding of a picture's edges follows that order: see placement)
    let ctm = ctm0, chain = chain0; const saved = [];
    scanContent(bytes, (op, a) => {
      if (op === 'q') saved.push([ctm, chain]);
      else if (op === 'Q') { if (saved.length) [ctm, chain] = saved.pop(); }
      else if (op === 'cm') { if (a.length >= 6 && a.slice(-6).every((v) => typeof v === 'number')) { const m = a.slice(-6); ctm = mul(m, ctm); chain = [...chain, m]; } }
      else if (op === 'Do' && xo && a.length && a[a.length - 1]?.name !== undefined) {
        if (++budget.n > MAX_DRAWS) return;
        const ref = xo.get(N(a[a.length - 1].name));
        if (!(ref instanceof PDFRef)) return;
        const o = ctx.lookup(ref);
        if (!(o instanceof PDFStream)) return;
        const sub = o.dict.lookup(N('Subtype'));
        if (sub === N('Image')) { add(ref, Math.hypot(ctm[0], ctm[1]) * unit / 72, Math.hypot(ctm[2], ctm[3]) * unit / 72); budget.draws.push({ ref: ref.toString(), m: ctm, chain }); }
        else if (sub === N('Form')) todo.push([ref, o, ctm, chain]);
      }
    });
    if (budget.n > MAX_DRAWS) return false;
    let ok = true;
    for (const [ref, form, at, atChain] of todo) {
      if (++budget.n > MAX_DRAWS) return false;
      const key = ref.toString();
      if (depth > 12 || stack.includes(key)) continue;
      const m = nums(form.dict.lookup(N('Matrix'))) || [1, 0, 0, 1, 0, 0];
      if (!formBytes.has(key)) formBytes.set(key, await streamBytes(form)); // a form drawn many times is decoded once
      const b = formBytes.get(key);
      if (!b) { ok = false; continue; }
      const r = form.dict.get(N('Resources'));
      if (!(await walk(b, r ? r : res, mul(m, at), [...atChain, m], unit, depth + 1, [...stack, key], budget))) { ok = false; if (budget.n > MAX_DRAWS) return false; }
    }
    return ok;
  }
  // every image reachable from a resource dictionary (through forms), for the fallback
  const imagesIn = (res, seen = new Set()) => {
    const xo = xobjects(res), out = [];
    if (!xo) return out;
    for (const [, ref] of xo.entries()) {
      if (!(ref instanceof PDFRef) || seen.has(ref.toString())) continue;
      seen.add(ref.toString());
      const o = ctx.lookup(ref);
      if (!(o instanceof PDFStream)) continue;
      const sub = o.dict.lookup(N('Subtype'));
      if (sub === N('Image')) out.push(ref); else if (sub === N('Form')) out.push(...imagesIn(o.dict.get(N('Resources')), seen));
    }
    return out;
  };
  for (const page of doc.getPages()) {
    const res = page.node.Resources();
    const uu = page.node.lookup(N('UserUnit')), unit = uu instanceof PDFNumber && uu.asNumber() > 0 ? uu.asNumber() : 1;
    let ok = false;
    const budget = { n: 0, draws: [], walked: new Set() };
    try {
      const b = await bytesOf(page.node.get(N('Contents')));
      if (b) ok = await walk(b, res, [1, 0, 0, 1, 0, 0], [], unit, 0, [], budget);
    } catch (e) { ok = false; }
    const mb = page.getMediaBox(), r = page.getRotation().angle, rot = r % 90 ? 0 : ((r % 360) + 360) % 360; // turned as PDF.js and Poppler do
    pages.push({ box: [Math.min(mb.x, mb.x + mb.width), Math.min(mb.y, mb.y + mb.height), Math.max(mb.x, mb.x + mb.width), Math.max(mb.y, mb.y + mb.height)], rotate: rot, unit, draws: ok ? budget.draws : null });
    if (ok) for (const d of budget.walked) walked.add(d);
    else {
      const { width, height } = page.getSize(), long = Math.max(Math.abs(width), Math.abs(height)) * unit / 72;
      for (const ref of imagesIn(res)) { add(ref, long, long); unread.add(ref.toString()); }
    }
  }
  return { sizes, pages, walked, unread };
}
// pixels per inch of a w x h image at its largest drawing (the higher of its two directions), or 0 when not drawn
export function drawnPpi(list, w, h) {
  if (!list || !list.length) return 0;
  let best = Infinity;
  for (const [wi, hi] of list) best = Math.min(best, Math.max(w / wi, h / hi));
  return best;
}

// ---- a page as a PDF viewer shows it: the pictures drawn at 96 dpi (and 192 dpi), in grey ----
// The scoring the settings were planned against draws every page with Poppler (pdftoppm, grey) and compares the
// original page with the result page by SSIM. This tool builds the same view of the parts that it changes, the
// pictures, so that it can check a page before keeping a picture. The model of the drawing was written for this tool
// and compared with pdftoppm 22.02 (research/compress-pdf): a picture drawn smaller than its pixels gets, for each
// screen pixel, the plain average of the picture pixels that fall on it, with the picture's rows and columns shared out
// over the screen pixels as evenly as whole numbers allow; a picture drawn larger repeats its pixels; grey is
// 0.30 R + 0.59 G + 0.11 B. The picture covers the screen pixels from the floor of its left (top) edge to the floor of
// its right (bottom) edge plus one. Everything that is not a changed picture (text, drawings, other pictures) is the
// same on both sides and left out: the view is white there.
export function viewGrey(px, ch, n) {
  if (ch === 1) return px instanceof Uint8Array ? px.subarray(0, n) : new Uint8Array(px.buffer, px.byteOffset, n);
  const y = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) y[i] = (px[j] * 19661 + px[j + 1] * 38666 + px[j + 2] * 7209 + 32768) >>> 16;
  return y;
}
// for each of nOut screen pixels along one direction, the first picture pixel (start[o]) and how many (count[o])
function spans(nIn, nOut) {
  const start = new Int32Array(nOut), count = new Int32Array(nOut);
  if (nOut <= nIn) { // smaller: each screen pixel averages p or p + 1 picture pixels
    const p = Math.floor(nIn / nOut), q = nIn % nOut;
    for (let o = 0, t = 0, at = 0; o < nOut; o++) { let c = p; t += q; if (t >= nOut) { t -= nOut; c++; } start[o] = at; count[o] = c; at += c; }
  } else { // larger: each picture pixel is repeated p or p + 1 times
    const p = Math.floor(nOut / nIn), q = nOut % nIn;
    for (let i = 0, t = 0, o = 0; i < nIn; i++) { let c = p; t += q; if (t >= nIn) { t -= nIn; c++; } for (let k = 0; k < c; k++, o++) { start[o] = i; count[o] = 1; } }
  }
  return { start, count };
}
// both directions larger (less than 4 times): Poppler interpolates between neighbouring pixels instead of repeating
function bilinear(g, w, h, ow, oh) {
  const at = (n, m) => { const i0 = new Int32Array(m), i1 = new Int32Array(m), f = new Float64Array(m); for (let o = 0; o < m; o++) { const x = o * n / m, a = Math.floor(x); f[o] = x - a; i0[o] = Math.min(n - 1, Math.max(0, a)); i1[o] = Math.min(n - 1, Math.max(0, a + 1)); } return { i0, i1, f }; };
  const X = at(w, ow), Y = at(h, oh), out = new Uint8Array(ow * oh);
  for (let y = 0; y < oh; y++) {
    const r0 = Y.i0[y] * w, r1 = Y.i1[y] * w, fy = Y.f[y], o = y * ow;
    for (let x = 0; x < ow; x++) {
      const a = X.i0[x], b = X.i1[x], fx = X.f[x];
      const top = g[r0 + a] + (g[r0 + b] - g[r0 + a]) * fx, bot = g[r1 + a] + (g[r1 + b] - g[r1 + a]) * fx;
      out[o + x] = Math.floor(top + (bot - top) * fy);
    }
  }
  return out;
}
// g: grey plane w x h. Returns ow x oh.
export function boxScale(g, w, h, ow, oh) {
  if (ow >= w && oh >= h && Math.floor(ow / w) < 4 && Math.floor(oh / h) < 4 && (ow > w || oh > h)) return bilinear(g, w, h, ow, oh);
  // whole-number sums (at most 255 x the picture's width), so 4 bytes a pixel hold them exactly
  const xs = spans(w, ow), ys = spans(h, oh), rows = new Uint32Array(ow * h), out = new Uint8Array(ow * oh);
  for (let y = 0; y < h; y++) {
    const r = y * w, o = y * ow;
    for (let x = 0; x < ow; x++) { let s = 0; const a = r + xs.start[x], b = a + xs.count[x]; for (let i = a; i < b; i++) s += g[i]; rows[o + x] = s; }
  }
  for (let y = 0; y < oh; y++) {
    const a = ys.start[y], c = ys.count[y], o = y * ow;
    for (let x = 0; x < ow; x++) { let s = 0; for (let k = 0; k < c; k++) s += rows[(a + k) * ow + x]; out[o + x] = Math.floor(s / (c * xs.count[x])); }
  }
  return out;
}
// Where a picture lands on the screen. d: a drawing from drawnSizes ({ m, chain }); page: { box, rotate }; dpi.
// The page's matrix comes first and the drawing's matrices are multiplied onto it in their order, as a PDF renderer
// does (Poppler: GfxState), so that an edge that falls exactly on a pixel border is rounded the same way.
// Two ways of drawing, as in Poppler: a picture that is only scaled (or scaled and upside down) is scaled to the
// screen pixels it covers ({ x0, y0, dw, dh, fr: rows run upwards }); any other straight placement (mirrored left to
// right, a quarter turn) is scaled to the size of its box in its own direction and each screen pixel then takes the
// picture pixel under its centre ({ arb: true, x0, y0, dw, dh (the box), tw, th (the scaled size), m4, m5, i (the
// inverse matrix) }). W, H: the page in screen pixels. null for a picture turned by another angle or skewed (not
// modelled).
export function placement(d, page, dpi) {
  const k = dpi / 72, [px1, py1, px2, py2] = page.box, r = page.rotate;
  let c = r === 90 ? [0, k, k, 0, -k * py1, -k * px1] : r === 180 ? [-k, 0, 0, k, k * px2, -k * py1] : r === 270 ? [0, -k, -k, 0, k * py2, k * px2] : [k, 0, 0, -k, -k * px1, k * py2];
  for (const m of d.chain || [d.m]) c = mul(m, c);
  const W = Math.ceil((r % 180 ? py2 - py1 : px2 - px1) * k - 1e-9), H = Math.ceil((r % 180 ? px2 - px1 : py2 - py1) * k - 1e-9);
  // the unit square of the picture on the screen: row 0 at the top of the square
  const mat = [c[0], c[1], -c[2], -c[3], c[2] + c[4], c[3] + c[5]];
  const lo = Math.floor, hi = (x) => Math.floor(x) + 1;
  if (mat[1] === 0 && mat[2] === 0 && mat[0] > 0 && mat[3] !== 0) {
    if (mat[3] > 0) return { W, H, x0: lo(mat[4]), y0: lo(mat[5]), dw: hi(mat[0] + mat[4]) - lo(mat[4]) || 1, dh: hi(mat[3] + mat[5]) - lo(mat[5]) || 1, fr: false };
    return { W, H, x0: lo(mat[4]), y0: lo(mat[3] + mat[5]), dw: hi(mat[0] + mat[4]) - lo(mat[4]) || 1, dh: hi(mat[5]) - lo(mat[3] + mat[5]) || 1, fr: true };
  }
  const eps = 1e-9 * (Math.abs(mat[0]) + Math.abs(mat[1]) + Math.abs(mat[2]) + Math.abs(mat[3]));
  if (!((Math.abs(mat[1]) <= eps && Math.abs(mat[2]) <= eps) || (Math.abs(mat[0]) <= eps && Math.abs(mat[3]) <= eps))) return null;
  const vx = [mat[4], mat[2] + mat[4], mat[0] + mat[2] + mat[4], mat[0] + mat[4]], vy = [mat[5], mat[3] + mat[5], mat[1] + mat[3] + mat[5], mat[1] + mat[5]];
  const x0 = Math.min(...vx.map(lo)), x1 = Math.max(...vx.map(hi)), y0 = Math.min(...vy.map(lo)), y1 = Math.max(...vy.map(hi));
  const wide = Math.abs(mat[0]) > Math.abs(mat[1]);
  const tw = Math.max(1, wide ? x1 - x0 : y1 - y0), th = Math.max(1, wide ? y1 - y0 : x1 - x0);
  const r00 = mat[0] / tw, r01 = mat[1] / tw, r10 = mat[2] / th, r11 = mat[3] / th, det = r00 * r11 - r01 * r10;
  if (!(Math.abs(det) >= 1e-6)) return null;
  return { W, H, arb: true, x0, y0, dw: x1 - x0, dh: y1 - y0, tw, th, m4: mat[4], m5: mat[5], i: [r11 / det, -r01 / det, -r10 / det, r00 / det] };
}
// One view: a part of a page (sx, sy, sw, sh in screen pixels) with the drawings of one picture on it.
// g: the picture in grey, w x h. Returns the part as a grey plane, white where the picture is not.
export function drawView(v, g, w, h) {
  const out = new Uint8Array(v.sw * v.sh).fill(255);
  for (const d of v.draws) {
    const tw = d.arb ? d.tw : d.dw, th = d.arb ? d.th : d.dh;
    const tile = boxScale(g, w, h, tw, th); // scaled in the picture's own direction, then placed
    const X0 = Math.max(d.x0, v.sx), X1 = Math.min(d.x0 + d.dw, v.sx + v.sw), Y0 = Math.max(d.y0, v.sy), Y1 = Math.min(d.y0 + d.dh, v.sy + v.sh);
    for (let Y = Y0; Y < Y1; Y++) {
      const o = (Y - v.sy) * v.sw - v.sx;
      if (!d.arb) { const row = (d.fr ? d.dh - 1 - (Y - d.y0) : Y - d.y0) * tw - d.x0; for (let X = X0; X < X1; X++) out[o + X] = tile[row + X]; continue; }
      const [i00, i01, i10, i11] = d.i, yc = Y + 0.5 - d.m5;
      for (let X = X0; X < X1; X++) {
        const xc = X + 0.5 - d.m4;
        let xx = Math.floor(xc * i00 + yc * i10), yy = Math.floor(xc * i01 + yc * i11);
        xx = xx < 0 ? 0 : xx >= tw ? tw - 1 : xx; yy = yy < 0 ? 0 : yy >= th ? th - 1 : yy;
        out[o + X] = tile[yy * tw + xx];
      }
    }
  }
  return out;
}
const sums = (m) => ({ sumS: m.sumS, nS: m.nS, sumD: m.sumD, nD: m.nD });
// The most screen pixels the views of one picture may cover together (all its pages and view dpis). A picture's job
// keeps its original views and draws one candidate view at a time, a few bytes a screen pixel each, so memory grows
// with the drawn size, not with the picture's own pixels: a 3000 x 3000 photo filling a 200-inch page is 368 million
// screen pixels at 96 dpi. A whole A0 page (33.1 x 46.8 in) at 96 and 192 dpi is 71.5 million and stays under it.
// Compress PDF leaves a picture over this limit as it was and says so.
export const VIEW_MAX = 80e6;

// ---- one picture from start to end: in a worker, or in the page when workers are not available ----
// job: { w, h, ch (1 grey, 4 RGB), jpeg (the JPEG file bytes) or px (pixels, ch per pixel), stages: [{ tw, th,
// filter }] (the sizes to try and the resampling filter for each: 'lanczos' or the softer 'triangle'; the picture
// check always compares with the Lanczos copy at the same size), qs (JPEG qualities), steps: [[stage, quality]] (the
// order to try them in; default: every quality of the first stage, then of the next), floor, maxBytes (the picture's
// size in the PDF now), from (the first step to try), views: [{ sx, sy, sw, sh, draws, budget }] (parts of pages that show this
// picture, see drawView; budget: how much SSIM the view may lose, summed over its pixels, or null: only measured) }.
// Answer: { jpeg, w, h, step, views } (the new JPEG, the step used, and for each view its SSIM sums), { kept: true }
// (no step kept the floors while getting smaller) or { skip: reason } (the picture could not be read as declared).
const RB = { willReadFrequently: true };
function readBack(src, w, h) {
  const c = new OffscreenCanvas(w, h), x = c.getContext('2d', RB);
  if (!x) throw new Error(`no ${w} x ${h} canvas`);
  x.drawImage(src, 0, 0); const d = x.getImageData(0, 0, w, h).data; c.width = 0; c.height = 0; return d;
}
// ---- a picture before it is decoded ----
// The most pixels of one picture this tool works on: the largest canvas area Chromium draws (src/common.js CANVAS_AREA,
// the same value; the test compares them), held from the PDF's Width x Height and a JPEG's own frame header before
// anything is decoded, since a header can say far more than its bytes hold. Measured 2026-12-20 in Chromium 128 (the
// version of the tests) on one grey JPEG: 64 million pixels peaked at 785 MiB in one browser process, 100 million at
// 960 MiB, 268,435,456 (16,384 x 16,384) at 3,040 MiB; all were saved. Compress PDF leaves a larger picture as it was
// and says so.
export const PICTURE_MAX_PIXELS = 268435456;
export const overPixels = (w, h) => w * h > PICTURE_MAX_PIXELS;
// a picture left as it was before it is read: code 'pixels' (over PICTURE_MAX_PIXELS) or 'size' (a JPEG whose frame
// header gives another size than the PDF), with the size the JPEG gives
export class PictureError extends Error { constructor(code, w, h) { super(`picture ${code}: ${w} x ${h}`); this.code = code; this.w = w; this.h = h; } }
// A JPEG of a PDF (the bytes of a DCTDecode stream) declared w x h: throws PictureError when its frame header gives
// another size or more than PICTURE_MAX_PIXELS; a header that cannot be read is left to the browser (it says whether it
// decodes it)
export function jpegCheck(bytes, w, h) {
  const f = jpegFacts(bytes);
  if (!f || !f.w || !f.h) return;
  if (f.w !== w || f.h !== h) throw new PictureError('size', f.w, f.h);
  if (overPixels(f.w, f.h)) throw new PictureError('pixels', f.w, f.h);
}
// A JPEG of a PDF as a Blob the browser decodes to its samples as stored, which is how a PDF draws them (it applies no
// Exif orientation). Asked with imageOrientation 'none', Chromium 128 and Chrome 143 still turned a JPEG by its Exif
// orientation (2026-12-20): a picture tagged 2, 3 or 4 was saved into the PDF mirrored or upside down, and one tagged
// 5 to 8 came back with its sides swapped and was left as it was. Without its Exif segments (src/crop-engine.js
// exifParts) it comes back as stored. Checked first (jpegCheck).
export function storedJpeg(bytes, w, h) {
  jpegCheck(bytes, w, h);
  const parts = exifParts(bytes);
  return parts && parts.length ? withoutParts(bytes, parts, 'image/jpeg') : new Blob([bytes], { type: 'image/jpeg' });
}
// the stored JPEG of a job decoded (createImageBitmap), or a skip answer when it is left as it was before decoding
async function decodeJpeg(job) {
  let blob;
  try { blob = storedJpeg(job.jpeg, job.w, job.h); } catch (e) { if (e instanceof PictureError) return { skip: e.code }; throw e; }
  return { bmp: await createImageBitmap(blob, { imageOrientation: 'none', colorSpaceConversion: 'none', premultiplyAlpha: 'none' }) };
}
const toRgba = (px, n, ch) => {
  if (ch === 4) return px instanceof Uint8ClampedArray ? px : new Uint8ClampedArray(px.buffer, px.byteOffset, px.byteLength);
  const o = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) { const v = px[i]; o[i * 4] = v; o[i * 4 + 1] = v; o[i * 4 + 2] = v; o[i * 4 + 3] = 255; }
  return o;
};
export async function processPicture(job) {
  // between the long steps, a pause that lets the page draw (when this runs in the page: the progress line stays live)
  const breathe = () => new Promise((r) => setTimeout(r, 0));
  let { w, h } = job, px = job.px;
  const ch = job.ch, views = job.views || [], from = job.from || 0;
  if (job.jpeg) {
    // a PDF shows the JPEG samples as stored: no Exif turn (storedJpeg), no colour profile conversion
    const d = await decodeJpeg(job); if (d.skip) return d;
    const bmp = d.bmp;
    if (bmp.width !== w || bmp.height !== h) { bmp.close(); return { skip: 'size' }; }
    const rgba = readBack(bmp, w, h); bmp.close();
    px = ch === 4 ? rgba : luma(rgba, 4, w * h); // a grey JPEG is read with R = G = B
  }
  await breathe();
  // the original views, once; a candidate's views are compared with them
  const og = views.length ? viewGrey(px, ch, w * h) : null;
  const ov = views.map((v) => drawView(v, og, w, h));
  // each original view is compared with many candidates: its side of the comparison is worked out once (small views)
  const ovp = views.map((v, i) => (v.sw * v.sh <= PREP_MAX ? prepGrey(ov[i], v.sw, v.sh) : null));
  const cmpView = (i, b) => (ovp[i] ? compareTo(ovp[i], b) : compareGrey(ov[i], b, views[i].sw, views[i].sh));
  const score = (g, gw, gh, only) => views.map((v, i) => (only && v.budget == null ? null : cmpView(i, drawView(v, g, gw, gh))));
  const fits = (ms) => ms.every((m, i) => !m || views[i].budget == null || m.nS - m.sumS <= views[i].budget);
  const stages = job.stages || [{ tw: w, th: h, filter: 'lanczos' }];
  const steps = job.steps || stages.flatMap((_, si) => job.qs.map((q) => [si, q]));
  const refs = new Map(), srcs = new Map(), open = new Map(); // per size: the Lanczos copy; per stage: its pixels and canvas
  const refOf = (W, H) => { const k = W + 'x' + H; if (!refs.has(k)) refs.set(k, W === w && H === h ? px : resample(px, w, h, ch, W, H)); return refs.get(k); };
  // the picture check against the Lanczos copy, with the copy's side worked out once per size (when it is not too large)
  const preps = new Map();
  const check = (ref, out, W, H) => {
    const n = W * H, k = W + 'x' + H;
    if (n > PREP_MAX) return measured(ref, out, W, H, ch);
    if (!preps.has(k)) preps.set(k, prepGrey(ch === 4 ? luma(ref, 4, n) : ref, W, H));
    const g = compareTo(preps.get(k), luma(out, 4, n));
    return { ...g, chroma: ch === 4 ? chromaMae(ref, out, n) : 0 };
  };
  const srcOf = (si) => { if (!srcs.has(si)) { const st = stages[si]; srcs.set(si, st.filter === 'lanczos' || (st.tw === w && st.th === h) ? refOf(st.tw, st.th) : resample(px, w, h, ch, st.tw, st.th, st.filter)); } return srcs.get(si); };
  const canvasOf = (si) => {
    if (open.has(si)) return open.get(si);
    const { tw: W, th: H } = stages[si], c = new OffscreenCanvas(W, H), x = c.getContext('2d', RB);
    if (!x) throw new Error(`no ${W} x ${H} canvas`);
    x.putImageData(new ImageData(toRgba(srcOf(si), W * H, ch), W, H), 0, 0);
    open.set(si, c); return c;
  };
  const dead = new Set(); // stages that cannot keep the views (or only grow from here)
  const reachable = new Map(); // whether the views can keep their budget at a stage at all (checked once, when a JPEG misses them)
  try {
    for (const [step, [si, q]] of steps.entries()) {
      if (step < from || dead.has(si)) continue;
      const W = stages[si].tw, H = stages[si].th, ref = refOf(W, H);
      await breathe();
      const blob = await canvasOf(si).convertToBlob({ type: 'image/jpeg', quality: q / 100 });
      if (blob.type !== 'image/jpeg' || blob.size >= job.maxBytes) { dead.add(si); continue; } // not smaller (a higher quality at this size would not be either)
      const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      const out = readBack(bmp, W, H); bmp.close();
      await breathe();
      // the pages first (the cheaper check), then the picture itself
      const og2 = views.length ? viewGrey(out, 4, W * H) : null;
      let ms = score(og2, W, H, true);
      if (!fits(ms)) { // a page would lose too much: the next step, and none at this stage when even no JPEG loss would not do
        if (!reachable.has(si)) reachable.set(si, fits(score(viewGrey(srcOf(si), ch, W * H), W, H, true)));
        if (!reachable.get(si)) dead.add(si);
        continue;
      }
      if (!passes(check(ref, out, W, H), job.floor)) continue; // too much detail lost: the next step
      ms = ms.map((m, i) => m || cmpView(i, drawView(views[i], og2, W, H)));
      return { jpeg: new Uint8Array(await blob.arrayBuffer()), w: W, h: H, step, views: ms.map(sums) };
    }
    return { kept: true };
  } finally { for (const c of open.values()) { c.width = 0; c.height = 0; } refs.clear(); srcs.clear(); preps.clear(); }
}

// ---- size limit (Compress PDF with a limit typed in): one picture at one step, and the search over the steps ----
// The steps a limit is searched over, from the highest picture quality to the lowest: [dpi, JPEG quality]. Each picture
// gets at most dpi pixels per inch for the size it is drawn on its page (as the settings do) and is saved as JPEG at
// that quality. Down the list neither number goes up, so no picture can get larger from one step to the next (JPEG
// bytes grow with pixels and with quality), which is what lets the search halve the list. The top is the Better quality
// setting's own resolution; 165 and 150 dpi are Balanced's, 133 and 120 dpi Smaller file's; below
// 96 dpi (what a PDF viewer shows at 100% zoom) a picture has fewer pixels than the screen at 100%.
export const LIMIT_STEPS = [[300, 95], [300, 90], [300, 85], [250, 85], [220, 85], [190, 85], [165, 85], [165, 75], [150, 70], [133, 65], [120, 60], [120, 55], [110, 50], [96, 50], [85, 45], [72, 40], [60, 35], [50, 30], [40, 30], [30, 25]];
// The most steps one run encodes the pictures at: halving 20 steps needs at most 5, then up to 2 in between (see
// betweenSteps); the rest is room for a step whose saved file came out above its estimate (see searchSteps).
export const LIMIT_TRIES = 8;
// Between a step that is over the limit (k - 1) and the next one, which is within (k), when both numbers differ: the
// higher resolution with the lower quality, then the lower resolution with the higher quality. Each is at least as
// high as step k in both numbers, so either one, when it fits too, keeps more of the pictures than step k. The first
// is tried first: for the same bytes, more pixels at a lower JPEG quality looked closer to the original than fewer
// pixels at a higher one on Compress Image's development pictures (src/tools/compress-image.js, "wider").
export function betweenSteps(steps, k) {
  if (!(k > 0)) return [];
  const [d0, q0] = steps[k - 1], [d1, q1] = steps[k];
  return d0 > d1 && q0 > q1 ? [[d0, q1], [d1, q0]] : [];
}
// The limit as typed: a number with an optional unit (KB or MB, any case, after the number); a comma is read as the
// decimal point ("4,5" = 4.5) unless it separates groups of three digits ("1,500" = 1500). unit: the select's unit,
// used when none is typed. MB is read as 1,000,000 bytes and KB as 1,000 bytes: upload forms count a megabyte either as
// that or as 1,048,576 bytes, and a file within the smaller reading is within both. Returns { bytes, value, unit } or
// null when the text is not such a number above 0 (empty text: { bytes: 0 }).
export function parseLimit(text, unit) {
  let t = String(text || '').trim().replace(/\s+/g, '');
  if (t === '') return { bytes: 0 };
  const m = t.match(/^(.*?)(kb|mb)$/i);
  if (m) { t = m[1]; unit = m[2].toUpperCase(); }
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
  else if (/^\d*,\d+$/.test(t)) t = t.replace(',', '.');
  if (!/^(\d+(?:\.\d*)?|\.\d+)$/.test(t)) return null;
  const value = Number(t), bytes = Math.floor(Math.round(value * (unit === 'MB' ? 1e6 : 1e3) * 1000) / 1000); // 4.1 x 1e6 is 4099999.9999999995 in floating point: rounded to 1/1000 byte first
  if (!Number.isFinite(value) || !(bytes >= 1)) return null;
  return { bytes, value, unit: unit === 'MB' ? 'MB' : 'KB' };
}
// The search: the first step (lowest index, highest quality) whose file is within limit, on the assumption that sizes
// only fall down the list. measure(k) -> Promise<bytes> (an estimate is fine); confirm(k) -> Promise<bytes> of the
// file as it will be saved (only for the step that would be returned; a step whose saved file is above the limit
// counts as over and the search goes on below it). maxTries: the most steps measured. Returns { fit, smallest, tries,
// sizes }: fit, the index of the step returned within the limit (confirmed), or -1; smallest, the step measured
// with the fewest bytes (the one to give back when nothing fits); sizes: index -> bytes measured (confirmed where confirmed).
export async function searchSteps({ n, limit, measure, confirm, maxTries = LIMIT_TRIES, onlyLast = false }) {
  const sizes = new Map(); let tries = 0, lo = -1, hi = n, fit = -1; // lo: over the limit (-1: the file as it is); hi: within (n: not seen)
  const at = async (k) => { if (!sizes.has(k)) { tries++; sizes.set(k, await measure(k)); } return sizes.get(k); };
  if (!onlyLast) {
    while (hi - lo > 1 && tries < maxTries) {
      const k = (lo + hi) >> 1;
      if (await at(k) > limit) { lo = k; continue; }
      const real = await confirm(k); sizes.set(k, real);
      if (real <= limit) { hi = k; fit = k; } else lo = k;
    }
  }
  if (fit < 0 && !sizes.has(n - 1) && (tries < maxTries || onlyLast)) { // nothing fits yet: the lowest step, the smallest file
    const s = await at(n - 1);
    if (s <= limit) { const real = await confirm(n - 1); sizes.set(n - 1, real); if (real <= limit) fit = n - 1; }
  }
  let smallest = -1; for (const [k, s] of sizes) if (smallest < 0 || s < sizes.get(smallest) || (s === sizes.get(smallest) && k < smallest)) smallest = k;
  return { fit, smallest, tries, sizes };
}
// One picture at one step. job: { w, h, ch, jpeg or px (as for processPicture), tw, th (the size to save it at), q }.
// Answer: { jpeg, w, h } or { skip: reason }. Resampled with Lanczos (as the settings' first step).
export async function encodePicture(job) {
  let { w, h } = job, px = job.px;
  const ch = job.ch;
  if (job.jpeg) {
    const d = await decodeJpeg(job); if (d.skip) return d;
    const bmp = d.bmp;
    if (bmp.width !== w || bmp.height !== h) { bmp.close(); return { skip: 'size' }; }
    const rgba = readBack(bmp, w, h); bmp.close();
    px = ch === 4 ? rgba : luma(rgba, 4, w * h);
  }
  const W = job.tw, H = job.th, src = W === w && H === h ? px : resample(px, w, h, ch, W, H);
  const c = new OffscreenCanvas(W, H), x = c.getContext('2d', RB);
  if (!x) throw new Error(`no ${W} x ${H} canvas`);
  try {
    x.putImageData(new ImageData(toRgba(src, W * H, ch), W, H), 0, 0);
    const blob = await c.convertToBlob({ type: 'image/jpeg', quality: job.q / 100 });
    if (blob.type !== 'image/jpeg') return { skip: 'encoder' };
    return { jpeg: new Uint8Array(await blob.arrayBuffer()), w: W, h: H };
  } finally { c.width = 0; c.height = 0; }
}

// ---- as a module worker: Compress PDF starts a few of these so that several pictures are worked on at once ----
// messages { id, op: 'picture' or 'encode', a: job }; answers { id, r } or { id, err }; the first message is { ready: true }.
if (typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope) {
  globalThis.onmessage = async (e) => {
    const { id, op, a } = e.data;
    try {
      if (op !== 'picture' && op !== 'encode') throw new Error('unknown op ' + op);
      const r = op === 'encode' ? await encodePicture(a) : await processPicture(a);
      globalThis.postMessage({ id, r }, r.jpeg ? [r.jpeg.buffer] : []);
    } catch (err) { globalThis.postMessage({ id, err: String((err && err.message) || err) }); }
  };
  globalThis.postMessage({ ready: true });
}
