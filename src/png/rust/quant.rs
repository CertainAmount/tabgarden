//! Fewer colours: reduce an 8-bit RGBA image to at most 256 colours, without dithering.
//!
//! Method (sources):
//! - Colour distance in Oklab (B. Ottosson, "A perceptual color space for image processing", 2020,
//!   bottosson.github.io/posts/oklab), conversion from the quantette crate (`color_space::srgb8_to_oklab`).
//! - Transparency: colours are compared premultiplied by alpha, with alpha as a fourth axis, so a colour that is
//!   nearly transparent costs little and alpha errors count like lightness errors (premultiplied alpha:
//!   T. Porter and T. Duff, "Compositing Digital Images", SIGGRAPH 1984).
//! - Starting palette: repeated split of the box with the largest squared error at its mean, along its axis of
//!   largest variance (the variance-based splitting of S. J. Wan, P. Prusinkiewicz, S. K. M. Wong, "Variance-based
//!   color image quantization for frame buffer display", Color Research & Application 15(1), 1990).
//! - Refinement: online (MacQueen) k-means from the quantette crate (`kmeans::Kmeans`, which follows Thompson,
//!   Celebi, Buck, "Fast color quantization using MacQueen's k-means algorithm", JRTIP 17, 2020), fixed seed.
//! - Final palette entry = mean of the pixels assigned to it (one Lloyd step), so the result is repeatable.
//! Fully transparent pixels get one entry of their own (alpha 0), so they stay fully transparent.

use alloc::vec::Vec;
use quantette::deps::palette::{self, Oklaba, Srgb};
use quantette::color_map::{IndexedColorMap, NearestNeighborColorMap};
use quantette::kmeans::{Kmeans, KmeansOptions};
use quantette::PaletteBuf;

// Alpha counts 3.5 times as much as premultiplied lightness: with 1.0, our made soft edges (feathered cut-outs, ramps)
// got a mean alpha error of up to 3.95 of 255; 2.0 to 4.0 were measured on the development set and on made soft-alpha
// cases (bets/webtools/improve/data/png-alpha-weight/), 3.5 kept our made cases at or under 1.72, only alpha
// files changing size (-2.9% to +6.7%). Other soft alpha may differ.
const ALPHA_WEIGHT: f32 = 3.5;
const MAX_SAMPLES: usize = 1 << 20;
const SEED: u64 = 0x7462_6764; // fixed: the same file gives the same result

fn feature(lab: palette::Oklab, a8: u8) -> [f32; 4] {
    let a = a8 as f32 / 255.0;
    [lab.l * a, lab.a * a, lab.b * a, a * ALPHA_WEIGHT]
}

/// Starting centroids by variance-based box splitting over the samples.
fn initial(samples: &[[f32; 4]], k: usize) -> Vec<[f32; 4]> {
    let mut idx: Vec<u32> = (0..samples.len() as u32).collect();
    struct Box {
        lo: usize,
        hi: usize,
        sse: f64,
        mean: [f64; 4],
        var: [f64; 4],
    }
    let stats = |idx: &[u32], lo: usize, hi: usize| -> Box {
        let n = (hi - lo) as f64;
        let mut s = [0f64; 4];
        let mut q = [0f64; 4];
        for &i in &idx[lo..hi] {
            for d in 0..4 {
                let v = samples[i as usize][d] as f64;
                s[d] += v;
                q[d] += v * v;
            }
        }
        let mean = s.map(|v| v / n);
        let mut var = [0f64; 4];
        for d in 0..4 {
            var[d] = (q[d] / n - mean[d] * mean[d]).max(0.0);
        }
        Box { lo, hi, sse: var.iter().sum::<f64>() * n, mean, var }
    };
    let mut boxes = alloc::vec![stats(&idx, 0, samples.len())];
    while boxes.len() < k {
        let Some((bi, _)) = boxes.iter().enumerate().filter(|(_, b)| b.hi - b.lo > 1 && b.sse > 0.0).max_by(|a, b| a.1.sse.total_cmp(&b.1.sse)) else {
            break;
        };
        let b = boxes.swap_remove(bi);
        let axis = (0..4).max_by(|&x, &y| b.var[x].total_cmp(&b.var[y])).unwrap_or(0);
        let cut = b.mean[axis] as f32;
        // partition the box's samples: below the mean on that axis, then the rest
        let part = &mut idx[b.lo..b.hi];
        let mut m = 0;
        for j in 0..part.len() {
            if samples[part[j] as usize][axis] < cut {
                part.swap(m, j);
                m += 1;
            }
        }
        if m == 0 || m == part.len() {
            // all samples on one side: cannot split further (identical values on that axis)
            let mut b = b;
            b.sse = 0.0;
            boxes.push(b);
            continue;
        }
        let mid = b.lo + m;
        boxes.push(stats(&idx, b.lo, mid));
        boxes.push(stats(&idx, mid, b.hi));
    }
    boxes.iter().map(|b| b.mean.map(|v| v as f32)).collect()
}

/// Features of packed RGBA colours (conversion in batches, as quantette converts slices).
fn features(cols: &[u32], out: &mut Vec<[f32; 4]>) {
    let rgb: Vec<Srgb<u8>> = cols.iter().map(|&k| { let b = k.to_be_bytes(); Srgb::new(b[0], b[1], b[2]) }).collect();
    let lab = quantette::color_space::srgb8_to_oklab(&rgb);
    out.clear();
    out.extend(cols.iter().zip(&lab).map(|(&k, &l)| feature(l, (k & 0xff) as u8)));
}

/// Colour cache of the assignment pass: 2^CACHE_BITS entries of 24 bytes (24 MiB). On a 40-megapixel photo the
/// pass took 10.2 s with 2^16 entries, 4.5 s with 2^18 and 2.1 s with 2^20 (native).
const CACHE_BITS: u32 = 20;

/// Palette entries whose mean alpha is at least this are made fully opaque: a cluster of opaque pixels with a few
/// nearly opaque ones would otherwise make every one of them slightly see-through.
const OPAQUE_FROM: u8 = 250;

/// Replaces the pixels with at most 256 colours. Returns false if nothing needed doing (no pixel to quantize).
/// Memory: besides the pixels, about 50 MB at most (samples, a colour cache), whatever the number of colours.
pub fn quantize(px: &mut [u8]) -> bool {
    let visible = px.chunks_exact(4).filter(|p| p[3] != 0).count();
    let has_clear = visible < px.len() / 4;
    if visible == 0 {
        return false;
    }
    // samples in pixel order (every n-th visible pixel), so frequent colours weigh more
    let step = ((visible + MAX_SAMPLES - 1) / MAX_SAMPLES).max(1);
    let mut picked: Vec<u32> = Vec::with_capacity(visible / step + 1);
    let mut seen = 0usize;
    for p in px.chunks_exact(4) {
        if p[3] == 0 {
            continue;
        }
        if seen % step == 0 {
            picked.push(u32::from_be_bytes([p[0], p[1], p[2], p[3]]));
        }
        seen += 1;
    }
    crate::progress(100, 100, 0, 1);
    let mut samples = Vec::new();
    features(&picked, &mut samples);
    crate::progress(110, 110, 0, 1);
    drop(picked);

    let k = if has_clear { 255 } else { 256 };
    let init: Vec<Oklaba> = initial(&samples, k).iter().map(|f| Oklaba::new(f[0], f[1], f[2], f[3])).collect();
    let Ok(init) = PaletteBuf::new(init) else { return false };
    let as_colour: Vec<Oklaba> = samples.iter().map(|f| Oklaba::new(f[0], f[1], f[2], f[3])).collect();
    drop(samples);
    let opts = KmeansOptions::new().seed(SEED).max_samples(MAX_SAMPLES as u32);
    let Ok(km) = Kmeans::run_slice(&as_colour, init, opts) else { return false };
    drop(as_colour);
    let cmap: NearestNeighborColorMap<Oklaba, f32, 4> = km.into_color_map();
    crate::lap("k-means");
    crate::progress(130, 130, 0, 1);

    // Assign every visible pixel to its nearest entry (through a cache of recent colours) and sum the features
    // of each entry's pixels; the entry index is kept in the pixel's first byte until the entries are known.
    let n = cmap.palette().len();
    let mut sum = alloc::vec![[0f64; 4]; n];
    let mut wsum = alloc::vec![0f64; n];
    #[cfg(not(target_arch = "wasm32"))]
    let cache_bits: u32 = std::env::var("TG_CBITS").ok().and_then(|v| v.parse().ok()).unwrap_or(CACHE_BITS); // measurement only
    #[cfg(target_arch = "wasm32")]
    let cache_bits = CACHE_BITS;
    let mut ckey = alloc::vec![0u32; 1 << cache_bits]; // 0 = empty (RGBA 0,0,0,0 is never looked up: alpha 0)
    let mut cval: Vec<(u8, [f32; 4])> = alloc::vec![(0, [0.0; 4]); 1 << cache_bits];
    let slot = |k: u32| (k.wrapping_mul(0x9E37_79B1) >> (32 - cache_bits)) as usize;
    const BLOCK: usize = 4096;
    let mut miss: Vec<usize> = Vec::with_capacity(BLOCK);
    let mut miss_key: Vec<u32> = Vec::with_capacity(BLOCK);
    let mut feats = Vec::with_capacity(BLOCK);
    let mut res: Vec<(u8, [f32; 4])> = alloc::vec![(0, [0.0; 4]); BLOCK];
    let blocks = (px.len() / 4 + BLOCK - 1) / BLOCK;
    for (bi, block) in px.chunks_mut(4 * BLOCK).enumerate() {
        crate::progress(130, 250, bi, blocks);
        miss.clear();
        miss_key.clear();
        for (j, p) in block.chunks_exact(4).enumerate() {
            if p[3] == 0 {
                continue;
            }
            let k = u32::from_be_bytes([p[0], p[1], p[2], p[3]]);
            let s = slot(k);
            if ckey[s] == k {
                res[j] = cval[s];
            } else {
                miss.push(j);
                miss_key.push(k);
            }
        }
        features(&miss_key, &mut feats);
        for ((&j, &k), f) in miss.iter().zip(&miss_key).zip(&feats) {
            let v = (cmap.palette_index(&Oklaba::new(f[0], f[1], f[2], f[3])), *f);
            res[j] = v;
            let s = slot(k);
            ckey[s] = k;
            cval[s] = v;
        }
        for (j, p) in block.chunks_exact_mut(4).enumerate() {
            if p[3] == 0 {
                continue;
            }
            let (a, f) = res[j];
            for d in 0..4 {
                sum[a as usize][d] += f[d] as f64;
            }
            wsum[a as usize] += 1.0;
            p[0] = a;
        }
    }

    // each entry = the mean of its pixels (one Lloyd step)
    #[cfg(not(target_arch = "wasm32"))]
    let snap = std::env::var_os("TG_NOSNAP").is_none(); // measurement only (native runs)
    #[cfg(target_arch = "wasm32")]
    let snap = true;
    let mut out_lab = Vec::with_capacity(n);
    let mut out_a = Vec::with_capacity(n);
    for i in 0..n {
        let w = wsum[i].max(1.0);
        let m = sum[i].map(|v| (v / w) as f32);
        let a = (m[3] / ALPHA_WEIGHT).clamp(0.0, 1.0);
        let inv = if a > 0.0 { 1.0 / a } else { 0.0 };
        out_lab.push(palette::Oklab::new(m[0] * inv, m[1] * inv, m[2] * inv));
        let a8 = (a * 255.0 + 0.5) as u8;
        out_a.push(if snap && a8 >= OPAQUE_FROM { 255 } else { a8 });
    }
    let out_rgb = quantette::color_space::oklab_to_srgb8(&out_lab);
    let entry: Vec<[u8; 4]> = out_rgb
        .iter()
        .zip(&out_a)
        .map(|(c, &a)| if a == 0 { [0, 0, 0, 0] } else { [c.red, c.green, c.blue, a] })
        .collect();
    for p in px.chunks_exact_mut(4) {
        if p[3] == 0 {
            p.copy_from_slice(&[0, 0, 0, 0]);
            continue;
        }
        p.copy_from_slice(&entry[p[0] as usize]);
    }
    true
}
