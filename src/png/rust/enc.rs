//! PNG writing with the same pixels: pick the smallest colour type and bit depth that holds every pixel exactly,
//! try the filter types, and compress with deflate.
//!
//! Specification: W3C PNG Third Edition (= ISO/IEC 15948): colour types and bit depths section 11.2.1 table 11.1,
//! PLTE 11.2.3, tRNS 11.3.2.1, scanline layout 7.2, filters 9.2-9.4, "filter selection" heuristics 12.8,
//! zlib 10 with RFC 1950, deflate RFC 1951 (compressed by the zopfli and miniz_oxide crates), chunk order 5.6.
//! Nothing here changes a pixel: fully transparent pixels keep their stored RGB, 16-bit samples stay 16-bit
//! unless every sample has equal high and low bytes (then the 8-bit value is the same number, section 12.4).

use crate::png::{paeth, Crc, Decoded, SIGNATURE};
use alloc::vec::Vec;

/// How the pixels are stored in the new file.
#[derive(Clone)]
struct Format {
    ct: u8,
    bd: u8,
    plte: Vec<[u8; 4]>, // palette (with alpha) when ct == 3
    key: Option<[u16; 3]>, // colour key for tRNS when ct is 0 or 2 (in stored sample values)
}

/// A small open-addressing table from RGBA (packed) to palette index, for at most 256 colours.
pub struct ColourTable {
    keys: Vec<u32>,
    used: Vec<bool>,
    vals: Vec<u16>,
    pub list: Vec<u32>,
    pub counts: Vec<u64>,
}
impl ColourTable {
    const BITS: u32 = 11;
    pub fn new() -> Self {
        let n = 1usize << Self::BITS;
        ColourTable { keys: alloc::vec![0; n], used: alloc::vec![false; n], vals: alloc::vec![0; n], list: Vec::new(), counts: Vec::new() }
    }
    #[inline]
    fn slot(&self, k: u32) -> usize {
        let mut i = (k.wrapping_mul(0x9E37_79B1) >> (32 - Self::BITS)) as usize;
        let mask = (1usize << Self::BITS) - 1;
        while self.used[i] && self.keys[i] != k {
            i = (i + 1) & mask;
        }
        i
    }
    /// Adds a colour; false when that would make more than `cap` colours.
    #[inline]
    pub fn add(&mut self, k: u32, cap: usize) -> bool {
        let i = self.slot(k);
        if self.used[i] {
            self.counts[self.vals[i] as usize] += 1;
            return true;
        }
        if self.list.len() >= cap {
            return false;
        }
        self.used[i] = true;
        self.keys[i] = k;
        self.vals[i] = self.list.len() as u16;
        self.list.push(k);
        self.counts.push(1);
        true
    }
    #[inline]
    pub fn get(&self, k: u32) -> u16 {
        self.vals[self.slot(k)]
    }
    pub fn set(&mut self, k: u32, v: u16) {
        let i = self.slot(k);
        self.vals[i] = v;
    }
}

#[inline]
fn pack(p: &[u8]) -> u32 {
    u32::from_be_bytes([p[0], p[1], p[2], p[3]])
}

/// Smallest gray bit depth (1, 2, 4 or 8) that stores every 8-bit gray value exactly (multiples of 255/(2^d-1)).
fn gray_depth(seen: &[bool; 256]) -> u8 {
    for (d, step) in [(1u8, 255usize), (2, 85), (4, 17)] {
        if (0..256).all(|v| !seen[v] || v % step == 0) {
            return d;
        }
    }
    8
}

/// Formats that hold these 8-bit pixels exactly, smallest first. `palette_only` (fewer-colours mode) keeps only
/// the palette, `allow_gray`/`allow_colour` keep an ICC profile valid (a gray profile only on gray types and an
/// RGB profile only on colour types, section 11.3.3.3).
fn formats8(px: &[u8], allow_gray: bool, allow_colour: bool, palette_only: bool) -> (Vec<Format>, usize) {
    let mut opaque = true;
    let mut gray = true;
    let mut binary = true;
    let mut trans: Option<[u8; 3]> = None;
    let mut trans_same = true;
    let mut seen = [false; 256];
    let mut table = ColourTable::new();
    let mut few = true;
    for p in px.chunks_exact(4) {
        if p[3] != 255 {
            opaque = false;
            if p[3] != 0 {
                binary = false;
            } else {
                match trans {
                    None => trans = Some([p[0], p[1], p[2]]),
                    Some(t) => trans_same &= t == [p[0], p[1], p[2]],
                }
            }
        }
        if p[0] != p[1] || p[1] != p[2] {
            gray = false;
        }
        seen[p[0] as usize] = true;
        if few {
            few = table.add(pack(p), 256);
        }
    }
    let colours = if few { table.list.len() } else { 257 };
    // a colour key works when every transparent pixel has the same RGB and no opaque pixel has it
    let keyable = binary && trans_same && !opaque && {
        let t = trans.unwrap_or([0; 3]);
        !px.chunks_exact(4).any(|p| p[3] == 255 && p[..3] == t)
    };
    let mut out = Vec::new();
    if few && (allow_colour || palette_only) {
        // palette entries with alpha below 255 first, so tRNS stays short (section 11.3.2.1)
        let mut idx: Vec<usize> = (0..table.list.len()).collect();
        let lum = |k: u32| {
            let b = k.to_be_bytes();
            (b[0] as u32 * 299 + b[1] as u32 * 587 + b[2] as u32 * 114, b[3], k)
        };
        idx.sort_by_key(|&i| (table.list[i] & 0xff == 0xff, lum(table.list[i])));
        let by_lum: Vec<[u8; 4]> = idx.iter().map(|&i| table.list[i].to_be_bytes()).collect();
        idx.sort_by_key(|&i| (table.list[i] & 0xff == 0xff, core::cmp::Reverse(table.counts[i]), table.list[i]));
        let by_count: Vec<[u8; 4]> = idx.iter().map(|&i| table.list[i].to_be_bytes()).collect();
        let n = table.list.len();
        let bd = if n <= 2 { 1 } else if n <= 4 { 2 } else if n <= 16 { 4 } else { 8 };
        out.push(Format { ct: 3, bd, plte: by_lum, key: None });
        out.push(Format { ct: 3, bd, plte: by_count, key: None });
    }
    if palette_only {
        return (out, colours);
    }
    if gray && allow_gray {
        let d = gray_depth(&seen);
        if opaque {
            out.push(Format { ct: 0, bd: d, plte: Vec::new(), key: None });
        } else if keyable {
            let t = trans.unwrap_or([0; 3])[0] as u32 * ((1u32 << d) - 1) / 255;
            out.push(Format { ct: 0, bd: d, plte: Vec::new(), key: Some([t as u16; 3]) });
        } else {
            out.push(Format { ct: 4, bd: 8, plte: Vec::new(), key: None });
        }
    } else if allow_colour {
        if opaque {
            out.push(Format { ct: 2, bd: 8, plte: Vec::new(), key: None });
        } else if keyable {
            let t = trans.unwrap_or([0; 3]);
            out.push(Format { ct: 2, bd: 8, plte: Vec::new(), key: Some([t[0] as u16, t[1] as u16, t[2] as u16]) });
        } else {
            out.push(Format { ct: 6, bd: 8, plte: Vec::new(), key: None });
        }
    } else {
        // gray profile but colour pixels cannot happen (a gray file has gray pixels); keep a safe default
        out.push(Format { ct: 6, bd: 8, plte: Vec::new(), key: None });
    }
    (out, colours)
}

fn formats16(px: &[u16], allow_gray: bool, allow_colour: bool) -> Vec<Format> {
    let mut opaque = true;
    let mut gray = true;
    let mut binary = true;
    let mut trans: Option<[u16; 3]> = None;
    let mut trans_same = true;
    for p in px.chunks_exact(4) {
        if p[3] != 0xffff {
            opaque = false;
            if p[3] != 0 {
                binary = false;
            } else {
                match trans {
                    None => trans = Some([p[0], p[1], p[2]]),
                    Some(t) => trans_same &= t == [p[0], p[1], p[2]],
                }
            }
        }
        if p[0] != p[1] || p[1] != p[2] {
            gray = false;
        }
    }
    let keyable = binary && trans_same && !opaque && {
        let t = trans.unwrap_or([0; 3]);
        !px.chunks_exact(4).any(|p| p[3] == 0xffff && p[..3] == t)
    };
    let f = |ct, key| Format { ct, bd: 16, plte: Vec::new(), key };
    let g = gray && allow_gray;
    let one = if g {
        if opaque { f(0, None) } else if keyable { f(0, trans.map(|t| [t[0]; 3])) } else { f(4, None) }
    } else if allow_colour || !g {
        if opaque { f(2, None) } else if keyable { f(2, trans) } else { f(6, None) }
    } else {
        f(6, None)
    };
    alloc::vec![one]
}

fn channels(ct: u8) -> usize {
    crate::png::channels(ct)
}

/// Unfiltered scanlines (section 7.2) of the image in format `f`.
fn scanlines8(px: &[u8], w: usize, h: usize, f: &Format) -> (Vec<u8>, usize) {
    let bits = channels(f.ct) * f.bd as usize;
    let rb = (w * bits + 7) / 8;
    let mut out = alloc::vec![0u8; rb * h];
    let mut table = ColourTable::new();
    if f.ct == 3 {
        for (i, e) in f.plte.iter().enumerate() {
            table.add(u32::from_be_bytes(*e), 256);
            table.set(u32::from_be_bytes(*e), i as u16);
        }
    }
    for y in 0..h {
        let row = &px[y * w * 4..(y + 1) * w * 4];
        let o = &mut out[y * rb..(y + 1) * rb];
        match (f.ct, f.bd) {
            (6, _) => o.copy_from_slice(row),
            (2, _) => {
                for (d, s) in o.chunks_exact_mut(3).zip(row.chunks_exact(4)) {
                    d.copy_from_slice(&s[..3]);
                }
            }
            (4, _) => {
                for (d, s) in o.chunks_exact_mut(2).zip(row.chunks_exact(4)) {
                    d[0] = s[0];
                    d[1] = s[3];
                }
            }
            (ct, bd) => {
                // one sample per pixel: gray value or palette index, packed from the high bit
                let maxv = (1u32 << bd) - 1;
                for (x, s) in row.chunks_exact(4).enumerate() {
                    let v = if ct == 3 { table.get(pack(s)) as u32 } else { s[0] as u32 * maxv / 255 };
                    if bd == 8 {
                        o[x] = v as u8;
                    } else {
                        let bit = x * bd as usize;
                        o[bit / 8] |= (v as u8) << (8 - bd as usize - bit % 8);
                    }
                }
            }
        }
    }
    (out, rb)
}

fn scanlines16(px: &[u16], w: usize, h: usize, f: &Format) -> (Vec<u8>, usize) {
    let n = channels(f.ct);
    let rb = w * n * 2;
    let mut out = alloc::vec![0u8; rb * h];
    let pick: &[usize] = match f.ct {
        0 => &[0],
        2 => &[0, 1, 2],
        4 => &[0, 3],
        _ => &[0, 1, 2, 3],
    };
    for (i, p) in px.chunks_exact(4).enumerate() {
        for (j, &c) in pick.iter().enumerate() {
            let b = p[c].to_be_bytes();
            out[i * n * 2 + j * 2] = b[0];
            out[i * n * 2 + j * 2 + 1] = b[1];
        }
    }
    (out, rb)
}

/// Filter strategies (section 9.2 filter types; choosing per row, section 12.8):
/// 0-4 = one filter type for every row, 5 = per row the smallest sum of absolute values (bytes as signed, the
/// heuristic section 12.8 suggests), 6 = per row the lowest Shannon entropy of the filtered bytes,
/// 7 = the filter types the input file used, row by row (when it was not interlaced),
/// 8 = per row the type whose bytes compress smallest after the rows already chosen (a fast deflate over the
/// last ~16 KB of chosen rows plus the candidate row; a trial-compression form of the per-row choice).
const STRATEGIES: [u8; 8] = [0, 1, 2, 3, 4, 5, 6, 7]; // 8 is kept for measurement (little gain on the development set)

fn filter_row(cur: &[u8], up: Option<&[u8]>, bpp: usize, t: u8, out: &mut [u8]) {
    for i in 0..cur.len() {
        let a = if i >= bpp { cur[i - bpp] } else { 0 };
        let b = up.map_or(0, |u| u[i]);
        let c = if i >= bpp { up.map_or(0, |u| u[i - bpp]) } else { 0 };
        let pred = match t {
            0 => 0,
            1 => a,
            2 => b,
            3 => ((a as u16 + b as u16) >> 1) as u8,
            _ => paeth(a, b, c),
        };
        out[i] = cur[i].wrapping_sub(pred);
    }
}

fn entropy(v: &[u8]) -> f32 {
    let mut hist = [0u32; 256];
    for &x in v {
        hist[x as usize] += 1;
    }
    let n = v.len() as f32;
    hist.iter().filter(|&&c| c > 0).map(|&c| { let c = c as f32; -c * (c / n).log2() }).sum()
}

/// Rows `y0..y1` filtered with `strategy`, each starting with its filter-type byte (the row above `y0` is read from
/// `raw`, so a band gives the same bytes as the same rows of the whole filtered image).
fn filter_rows(raw: &[u8], y0: usize, y1: usize, rb: usize, bpp: usize, strategy: u8, given: &[u8], out: &mut Vec<u8>) {
    out.clear();
    out.resize((rb + 1) * (y1 - y0), 0);
    let mut cand = alloc::vec![0u8; rb];
    for y in y0..y1 {
        let cur = &raw[y * rb..(y + 1) * rb];
        let up = if y == 0 { None } else { Some(&raw[(y - 1) * rb..y * rb]) };
        let (done, rest) = out.split_at_mut((y - y0) * (rb + 1));
        let dst = &mut rest[..rb + 1];
        if strategy <= 4 || strategy == 7 {
            let t = if strategy == 7 { given.get(y).copied().filter(|&t| t <= 4).unwrap_or(0) } else { strategy };
            dst[0] = t;
            filter_row(cur, up, bpp, t, &mut dst[1..]);
            continue;
        }
        let mut best = f32::MAX;
        // context for strategy 8: previously chosen filtered rows, up to about 16 KB
        let ctx_rows = if strategy == 8 { ((16 << 10) / (rb + 1)).max(1).min(y - y0) } else { 0 };
        let mut trial: Vec<u8> = Vec::new();
        for t in 0..5u8 {
            filter_row(cur, up, bpp, t, &mut cand);
            let score = if strategy == 8 {
                trial.clear();
                trial.extend_from_slice(&done[(y - y0 - ctx_rows) * (rb + 1)..]);
                trial.push(t);
                trial.extend_from_slice(&cand);
                miniz_oxide::deflate::compress_to_vec(&trial, 1).len() as f32
            } else if strategy == 5 { cand.iter().map(|&v| (v as i8).unsigned_abs() as u32).sum::<u32>() as f32 } else { entropy(&cand) };
            if score < best {
                best = score;
                dst[0] = t;
                dst[1..].copy_from_slice(&cand);
            }
        }
    }
}

/// Filtered streams up to this size are compressed whole to compare filter choices; larger ones by bands of rows.
const WHOLE: usize = 4 << 20;
const BANDS: usize = 16;
const BAND_BYTES: usize = 256 << 10;

/// Estimated deflate size of the image filtered with `strategy`: the whole filtered stream at level 6 when it is
/// small (then `whole` keeps it), else 16 evenly spaced bands of rows (about 256 KiB each) at level 6, so only the
/// chosen filtering is ever done for the whole of a large image.
fn estimate(raw: &[u8], h: usize, rb: usize, bpp: usize, strategy: u8, given: &[u8], whole: &mut Vec<u8>) -> usize {
    if (rb + 1) * h <= WHOLE {
        filter_rows(raw, 0, h, rb, bpp, strategy, given, whole);
        return miniz_oxide::deflate::compress_to_vec(whole, 6).len();
    }
    let rows = (BAND_BYTES / (rb + 1)).max(1).min(h);
    let step = (h - rows) / (BANDS - 1);
    let mut band = Vec::new();
    (0..BANDS)
        .map(|i| {
            filter_rows(raw, i * step, i * step + rows, rb, bpp, strategy, given, &mut band);
            miniz_oxide::deflate::compress_to_vec(&band, 6).len()
        })
        .sum()
}

/// zopfli for streams up to this many bytes (slow per byte: only where it costs little time), with an iteration
/// count from a work budget of bytes x iterations (set from timing on the development set).
const ZOPFLI_MAX: usize = 64 << 10;
const ZOPFLI_BUDGET: usize = 2 << 20;
fn zopfli_iterations(len: usize) -> u64 {
    if len > ZOPFLI_MAX {
        return 0;
    }
    (ZOPFLI_BUDGET / len.max(1)).clamp(1, 15) as u64
}

/// Adler-32 checksum of RFC 1950 section 2.2 (sums modulo 65521).
fn adler32(data: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for block in data.chunks(5552) {
        for &x in block {
            a += x as u32;
            b += a;
        }
        a %= 65521;
        b %= 65521;
    }
    (b << 16) | a
}

/// Search effort of the own deflate by stream size (set on the development set): up to 6 MiB (about 2 megapixels
/// of RGB) a wide search, up to 8 MiB a narrower one, above that a short one; two parsing passes.
fn effort_for(len: usize) -> crate::deflate::Effort {
    const WIDE: usize = 6 << 20;
    const LARGE: usize = 8 << 20;
    #[allow(unused_mut)]
    let (mut max_chain, mut passes) = if len <= WIDE { (1023, 2) } else if len <= LARGE { (256, 2) } else { (64, 2) };
    #[cfg(not(target_arch = "wasm32"))]
    {
        // measurement on the development set only (native runs)
        if let Some(v) = std::env::var("TG_CHAIN").ok().and_then(|v| v.parse::<usize>().ok()) {
            max_chain = v;
        }
        if let Some(v) = std::env::var("TG_PASSES").ok().and_then(|v| v.parse::<usize>().ok()) {
            passes = v;
        }
    }
    crate::deflate::Effort { max_chain, nice: 258, passes }
}

/// Streams up to this size are also compressed by miniz_oxide at level 10 (the smaller result is kept).
const MINIZ10_MAX: usize = 2 << 20;

/// Appends the zlib stream of `data` to `out`: deflate (RFC 1951) inside a zlib wrapper (RFC 1950 section 2.2:
/// CMF 0x78 = method 8, 32K window; FLG 0xDA = level "maximum", check bits so that CMF*256+FLG is a multiple of
/// 31). `guess` is the expected compressed size (room is reserved for it, so a large output is not copied while
/// it grows).
fn zlib_into(data: &[u8], out: &mut Vec<u8>, guess: usize) {
    out.extend_from_slice(&[0x78, 0xDA]);
    let start = out.len();
    out.reserve(guess + guess / 8 + (64 << 10));
    crate::deflate::deflate_into(data, effort_for(data.len()), out);
    // miniz_oxide at its highest level is sometimes smaller on small streams (development set: a transparent chart
    // after fewer colours, 2.8%); it never was on larger ones, where it costs the most time
    #[cfg(not(target_arch = "wasm32"))]
    let m10 = std::env::var("TG_M10").ok().and_then(|v| v.parse::<usize>().ok()).unwrap_or(MINIZ10_MAX); // measurement only
    #[cfg(target_arch = "wasm32")]
    let m10 = MINIZ10_MAX;
    if data.len() <= m10 {
        let m = miniz_oxide::deflate::compress_to_vec(data, 10);
        if m.len() < out.len() - start {
            out.truncate(start);
            out.extend_from_slice(&m);
        }
    }
    // small streams: zopfli as well, keep the smaller
    let iters = zopfli_iterations(data.len());
    if iters > 0 {
        let mut z = Vec::new();
        let opts = zopfli::Options {
            iteration_count: core::num::NonZeroU64::new(iters).unwrap_or(core::num::NonZeroU64::MIN),
            iterations_without_improvement: core::num::NonZeroU64::new(5).unwrap_or(core::num::NonZeroU64::MIN),
            maximum_block_splits: 15,
        };
        if zopfli::compress(opts, zopfli::Format::Deflate, data, &mut z).is_ok() && z.len() < out.len() - start {
            out.truncate(start);
            out.extend_from_slice(&z);
        }
    }
    out.extend_from_slice(&adler32(data).to_be_bytes());
}

fn put_chunk(out: &mut Vec<u8>, crc: &Crc, ty: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(ty);
    out.extend_from_slice(data);
    out.extend_from_slice(&crc.of(&[ty, data]).to_be_bytes());
}

/// Writes the file: IHDR, the kept colour and size chunks in their original order (all allowed before PLTE and
/// IDAT, section 5.6), PLTE, tRNS, one IDAT, IEND. Interlacing is not used (section 8: it only changes order).
/// The zlib stream is compressed straight into the IDAT chunk of the file (no second copy of a large stream).
fn write(d: &Decoded, crc: &Crc, f: &Format, filtered: &[u8], guess: usize) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&SIGNATURE);
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&d.hdr.w.to_be_bytes());
    ihdr.extend_from_slice(&d.hdr.h.to_be_bytes());
    ihdr.extend_from_slice(&[f.bd, f.ct, 0, 0, 0]);
    put_chunk(&mut out, crc, b"IHDR", &ihdr);
    for (ty, body) in &d.keep {
        put_chunk(&mut out, crc, ty, body);
    }
    if f.ct == 3 {
        let p: Vec<u8> = f.plte.iter().flat_map(|e| [e[0], e[1], e[2]]).collect();
        put_chunk(&mut out, crc, b"PLTE", &p);
        let n = f.plte.iter().rposition(|e| e[3] != 255).map_or(0, |i| i + 1);
        if n > 0 {
            let t: Vec<u8> = f.plte[..n].iter().map(|e| e[3]).collect();
            put_chunk(&mut out, crc, b"tRNS", &t);
        }
    } else if let Some(k) = f.key {
        let t: Vec<u8> = if f.ct == 0 { k[0].to_be_bytes().to_vec() } else { k.iter().flat_map(|v| v.to_be_bytes()).collect() };
        put_chunk(&mut out, crc, b"tRNS", &t);
    }
    let at = out.len();
    out.extend_from_slice(&[0, 0, 0, 0]);
    out.extend_from_slice(b"IDAT");
    zlib_into(filtered, &mut out, guess);
    let n = (out.len() - at - 8) as u32;
    out[at..at + 4].copy_from_slice(&n.to_be_bytes());
    let c = crc.of(&[&out[at + 4..]]);
    out.extend_from_slice(&c.to_be_bytes());
    put_chunk(&mut out, crc, b"IEND", &[]);
    out
}

pub struct Encoded {
    pub file: Vec<u8>,
    pub colours: usize, // distinct RGBA values (257 = more than 256), 8-bit images only
}

/// Encodes the decoded image with the same pixels. `palette_only` is used after colour reduction.
/// Above 4 megapixels the pixel buffers of `d` are released as soon as they are no longer needed.
pub fn encode(d: &mut Decoded, crc: &Crc, palette_only: bool) -> Encoded {
    let (w, h) = (d.hdr.w as usize, d.hdr.h as usize);
    // 16-bit samples whose two bytes are equal are exact 8-bit values (v * 257): store them as 8-bit
    if d.hdr.bd == 16 && d.px16.iter().all(|&v| v >> 8 == v & 0xff) {
        d.px8 = d.px16.iter().map(|&v| (v >> 8) as u8).collect();
        d.px16 = Vec::new();
    }
    let in_gray = matches!(d.hdr.ct, 0 | 4);
    let (allow_gray, allow_colour) = if d.iccp { (in_gray, !in_gray) } else { (true, true) };
    let deep = d.px8.is_empty();
    // fewer colours has used 100-250 already (quant.rs): it goes on from there, so the percent never goes back
    crate::progress(if palette_only { 250 } else { 150 }, 250, 0, 1);
    let (fmts, colours) = if deep {
        (formats16(&d.px16, allow_gray, allow_colour), 257)
    } else {
        formats8(&d.px8, allow_gray, allow_colour, palette_only)
    };
    let rows = |d: &Decoded, f: &Format| if deep { scanlines16(&d.px16, w, h, f) } else { scanlines8(&d.px8, w, h, f) };
    // Every format x strategy is estimated (estimate()); sizes compare whole files (a palette costs its PLTE and
    // tRNS bytes too). A small stream's estimate is its real level-6 size. Up to 4 megapixels the best three
    // estimates are compared by their real level-6 size; above, the best estimate is taken (one filtered copy).
    let extra = |f: &Format| if f.ct == 3 { 12 + 3 * f.plte.len() + if f.plte.iter().any(|e| e[3] != 255) { 12 + f.plte.len() } else { 0 } } else if f.key.is_some() { 18 } else { 0 };
    let big = w * h > (4 << 20);
    let keep_n = if big { 1 } else { 3 };
    // (size estimate, format index, strategy, the whole filtered stream when it was small enough to estimate whole)
    let mut top: Vec<(usize, usize, u8, Vec<u8>)> = Vec::new();
    let mut big_raw: Option<(Vec<u8>, usize)> = None; // big images: unfiltered rows of the best format so far
    let mut whole = Vec::new();
    let nf = fmts.len();
    let mut tried = 0;
    for (fi, f) in fmts.iter().enumerate() {
        let (raw, rb) = if big && fi + 1 == nf {
            // the last format of a big image: the pixels are not needed after this, release them (or reuse them)
            if deep {
                let r = rows(d, f);
                d.px16 = Vec::new();
                r
            } else if f.ct == 6 && f.bd == 8 {
                (core::mem::take(&mut d.px8), w * 4)
            } else {
                let r = rows(d, f);
                d.px8 = Vec::new();
                r
            }
        } else {
            rows(d, f)
        };
        let bpp = ((channels(f.ct) * f.bd as usize) / 8).max(1);
        let small = (rb + 1) * h <= WHOLE;
        crate::progress(250, 400, tried, nf * STRATEGIES.len());
        for &s in STRATEGIES.iter() {
            if s == 7 && d.filters.len() != h {
                continue;
            }
            let e = estimate(&raw, h, rb, bpp, s, &d.filters, &mut whole) + extra(f);
            tried += 1;
            crate::progress(250, 400, tried, nf * STRATEGIES.len());
            #[cfg(not(target_arch = "wasm32"))]
            if std::env::var_os("TG_DEBUG").is_some() {
                std::eprintln!("ct {} bd {} pal {} strategy {} estimate {}", f.ct, f.bd, f.plte.len(), s, e);
            }
            if top.len() < keep_n || e < top[top.len() - 1].0 {
                top.push((e, fi, s, if small { core::mem::take(&mut whole) } else { Vec::new() }));
                top.sort_by_key(|t| t.0);
                top.truncate(keep_n);
            }
        }
        if big && top.first().map_or(false, |t| t.1 == fi) {
            big_raw = Some((raw, rb));
        }
    }
    crate::lap("estimates");
    // the real level-6 size of each remaining candidate (a small stream's estimate already is that size)
    let mut best: Option<(usize, usize, u8, Vec<u8>)> = None;
    let several = top.len() > 1;
    for (e, fi, s, mut filtered) in top {
        let f = &fmts[fi];
        if filtered.is_empty() && (several || !big) {
            let (raw, rb) = rows(d, f);
            let bpp = ((channels(f.ct) * f.bd as usize) / 8).max(1);
            filter_rows(&raw, 0, h, rb, bpp, s, &d.filters, &mut filtered);
        }
        let z = if several && (filtered.len() > 0 && (rb_of(f, w) + 1) * h > WHOLE) { miniz_oxide::deflate::compress_to_vec(&filtered, 6).len() + extra(f) } else { e };
        if best.as_ref().map_or(true, |b| z < b.0) {
            best = Some((z, fi, s, filtered));
        }
    }
    let Some((e, fi, s, mut filtered)) = best else { return Encoded { file: Vec::new(), colours } };
    let f = &fmts[fi];
    // expected compressed size, for reserving room: an estimate from bands is scaled to the whole stream
    let total = (rb_of(f, w) + 1) * h;
    let guess = (e as u64 * total as u64 / sampled_bytes(h, rb_of(f, w)).max(1) as u64) as usize;
    if filtered.is_empty() {
        // big image, large stream: filter the kept rows whole now
        let Some((raw, rb)) = big_raw.take() else { return Encoded { file: Vec::new(), colours } };
        let bpp = ((channels(f.ct) * f.bd as usize) / 8).max(1);
        filter_rows(&raw, 0, h, rb, bpp, s, &d.filters, &mut filtered);
    }
    drop(big_raw);
    crate::lap("filter");
    crate::progress(450, 450, 0, 1);
    let file = write(d, crc, f, &filtered, guess);
    crate::lap("deflate");
    Encoded { file, colours }
}

/// How many bytes of the filtered stream estimate() compresses.
fn sampled_bytes(h: usize, rb: usize) -> usize {
    if (rb + 1) * h <= WHOLE {
        return (rb + 1) * h;
    }
    (BAND_BYTES / (rb + 1)).max(1).min(h) * (rb + 1) * BANDS
}

/// Bytes per row of the image stored in format `f`.
fn rb_of(f: &Format, w: usize) -> usize {
    (w * channels(f.ct) * f.bd as usize + 7) / 8
}
