//! PNG reading: chunk layout, CRC, IHDR checks, zlib, unfiltering and Adam7, written from the specification
//! "Portable Network Graphics (PNG) Specification (Third Edition)", W3C, 2025 (same structure as
//! ISO/IEC 15948:2004). Section numbers below are from the W3C document.
//!
//! What counts as a valid file follows the strict rule of the test plan
//! (bets/webtools/improve/2026-11-29-png-prereg.md section 1): signature, every chunk CRC, IHDR first and in range,
//! at least one IDAT, IEND last, and the zlib stream inflating to at least the image data. Anything else is refused
//! (no partial images): "same pixels" can only be promised for a file that decodes completely.

use alloc::vec::Vec;

pub const SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]; // section 5.2
pub const MAX_PIXELS: u64 = 40_000_000; // decision 3 of the test plan: up to 40 MP is processed, more is refused

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Broken {
    NotPng = 1,     // no PNG signature (also an empty file)
    Truncated = 2,  // a chunk runs past the end of the file
    Crc = 3,        // a chunk's CRC does not match (section 5.3)
    Structure = 4,  // IHDR not first, no IDAT, IEND not last, data after IEND
    Header = 5,     // IHDR values outside table 11.1 / section 11.2.1
    Zlib = 6,       // the zlib stream is damaged or ends early (RFC 1950/1951)
    Data = 7,       // too little image data, unknown filter type, palette index out of range, no PLTE
}

pub enum Failure {
    Broken(Broken),
    TooLarge { w: u32, h: u32 },
}

/// CRC-32 as in section 5.5 and Annex D (polynomial x^32+x^26+...+1, reflected 0xEDB88320, preset and final xor).
pub struct Crc {
    table: [u32; 256],
}
impl Crc {
    pub fn new() -> Self {
        let mut table = [0u32; 256];
        for (n, t) in table.iter_mut().enumerate() {
            let mut c = n as u32;
            for _ in 0..8 {
                c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
            }
            *t = c;
        }
        Crc { table }
    }
    pub fn of(&self, parts: &[&[u8]]) -> u32 {
        let mut c = 0xFFFF_FFFFu32;
        for p in parts {
            for &b in *p {
                c = self.table[((c ^ b as u32) & 0xff) as usize] ^ (c >> 8);
            }
        }
        c ^ 0xFFFF_FFFF
    }
}

pub struct Chunk<'a> {
    pub ty: [u8; 4],
    pub data: &'a [u8],
}

fn be32(b: &[u8]) -> u32 {
    u32::from_be_bytes([b[0], b[1], b[2], b[3]])
}

/// Section 5.3 chunk layout: length (4), type (4), data, CRC (4) over type and data.
pub fn chunks<'a>(file: &'a [u8], crc: &Crc) -> Result<Vec<Chunk<'a>>, Broken> {
    if file.len() < 8 || file[..8] != SIGNATURE {
        return Err(Broken::NotPng);
    }
    let mut p = 8usize;
    let mut out = Vec::new();
    while p < file.len() {
        if p + 8 > file.len() {
            return Err(Broken::Truncated);
        }
        let n = be32(&file[p..]) as usize;
        if n > 0x7FFF_FFFF {
            return Err(Broken::Structure); // section 5.3: length is at most 2^31-1
        }
        if p + 12 + n > file.len() {
            return Err(Broken::Truncated);
        }
        let ty = [file[p + 4], file[p + 5], file[p + 6], file[p + 7]];
        let data = &file[p + 8..p + 8 + n];
        if crc.of(&[&ty, data]) != be32(&file[p + 8 + n..]) {
            return Err(Broken::Crc);
        }
        out.push(Chunk { ty, data });
        p += 12 + n;
    }
    Ok(out)
}

#[derive(Clone, Copy)]
pub struct Header {
    pub w: u32,
    pub h: u32,
    pub bd: u8,
    pub ct: u8,
    pub il: u8,
}

/// Samples per pixel for each colour type (table 11.1).
pub fn channels(ct: u8) -> usize {
    match ct {
        0 | 3 => 1,
        2 => 3,
        4 => 2,
        _ => 4,
    }
}

/// Decoded image: every pixel as RGBA, 8 bits per sample when the file has 8 or fewer bits, else 16.
/// Palette, tRNS and colour-key transparency are expanded (sections 11.2.3, 11.3.2.1), and samples of lower
/// bit depths are scaled to 8 bits exactly (v * 255 / (2^d - 1), section 12.4 "sample depth scaling").
/// The RGB of fully transparent pixels is kept as stored.
pub struct Decoded {
    pub hdr: Header,
    pub px8: Vec<u8>,   // w*h*4 when hdr.bd <= 8
    pub px16: Vec<u16>, // w*h*4 when hdr.bd == 16
    pub apng: bool,
    pub iccp: bool,
    pub had_meta: bool,
    pub keep: Vec<([u8; 4], Vec<u8>)>, // colour and size chunks copied as they are (gAMA cHRM sRGB iCCP cICP pHYs)
    pub filters: Vec<u8>, // filter type of each row in the input (non-interlaced files), a candidate for the output
}

/// Ancillary chunks that change how the pixels are shown or how big they are printed: kept byte for byte.
pub const KEEP: [&[u8; 4]; 6] = [b"gAMA", b"cHRM", b"sRGB", b"iCCP", b"cICP", b"pHYs"];
const CORE: [&[u8; 4]; 5] = [b"IHDR", b"PLTE", b"tRNS", b"IDAT", b"IEND"];

/// Adam7 passes (section 8.2): x0, y0, dx, dy.
pub const ADAM7: [(usize, usize, usize, usize); 7] =
    [(0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)];

fn passes(h: &Header) -> Vec<(usize, usize, usize, usize, usize, usize)> {
    let (w, hh) = (h.w as usize, h.h as usize);
    if h.il == 0 {
        return alloc::vec![(0, 0, 1, 1, w, hh)];
    }
    ADAM7
        .iter()
        .filter_map(|&(x0, y0, dx, dy)| {
            // a pass with no pixels has no scanlines at all (section 8.2)
            if w > x0 && hh > y0 {
                Some((x0, y0, dx, dy, (w - x0 + dx - 1) / dx, (hh - y0 + dy - 1) / dy))
            } else {
                None
            }
        })
        .collect()
}

/// Reads only what is needed to refuse a file early: validity of the chunk structure and the header.
pub fn header(cs: &[Chunk]) -> Result<Header, Broken> {
    if cs.is_empty() || &cs[0].ty != b"IHDR" || cs[0].data.len() != 13 {
        return Err(Broken::Structure);
    }
    if &cs[cs.len() - 1].ty != b"IEND" {
        return Err(Broken::Structure);
    }
    if !cs.iter().any(|c| &c.ty == b"IDAT") {
        return Err(Broken::Structure);
    }
    let d = cs[0].data;
    let (w, h, bd, ct, cm, fm, il) = (be32(d), be32(&d[4..]), d[8], d[9], d[10], d[11], d[12]);
    // section 11.2.1 table 11.1: allowed bit depths per colour type; width and height 1 .. 2^31-1;
    // compression method 0 (section 10), filter method 0 (section 9), interlace 0 or 1 (section 8)
    let ok_bd = match ct {
        0 => matches!(bd, 1 | 2 | 4 | 8 | 16),
        2 | 4 | 6 => matches!(bd, 8 | 16),
        3 => matches!(bd, 1 | 2 | 4 | 8),
        _ => false,
    };
    if !ok_bd || w == 0 || h == 0 || w > 0x7FFF_FFFF || h > 0x7FFF_FFFF || cm != 0 || fm != 0 || il > 1 {
        return Err(Broken::Header);
    }
    Ok(Header { w, h, bd, ct, il })
}

/// Paeth predictor, section 9.4.
#[inline]
pub fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let p = a as i16 + b as i16 - c as i16;
    let pa = (p - a as i16).abs();
    let pb = (p - b as i16).abs();
    let pc = (p - c as i16).abs();
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

/// Reverses the five filter types of section 9.2 for one row (`line` without its filter byte), given the row above
/// (already unfiltered; None for the first row of a pass).
fn unfilter_row(ft: u8, line: &mut [u8], up: Option<&[u8]>, bpp: usize) -> Result<(), Broken> {
    let rb = line.len();
    match ft {
        0 => {}
        1 => {
            for i in bpp..rb {
                line[i] = line[i].wrapping_add(line[i - bpp]);
            }
        }
        2 => {
            if let Some(u) = up {
                for i in 0..rb {
                    line[i] = line[i].wrapping_add(u[i]);
                }
            }
        }
        3 => {
            for i in 0..rb {
                let a = if i >= bpp { line[i - bpp] as u16 } else { 0 };
                let b = up.map_or(0, |u| u[i] as u16);
                line[i] = line[i].wrapping_add(((a + b) >> 1) as u8);
            }
        }
        4 => {
            for i in 0..rb {
                let a = if i >= bpp { line[i - bpp] } else { 0 };
                let b = up.map_or(0, |u| u[i]);
                let c = if i >= bpp { up.map_or(0, |u| u[i - bpp]) } else { 0 };
                line[i] = line[i].wrapping_add(paeth(a, b, c));
            }
        }
        _ => return Err(Broken::Data),
    }
    Ok(())
}

/// The zlib stream (RFC 1950) of the IDAT chunks, inflated (RFC 1951) a piece at a time into a 64 KiB ring, so
/// neither the joined compressed data nor the whole inflated image is ever held in memory.
/// Accepts exactly what a one-shot inflate limited to `need` bytes accepts: a stream that fails or ends only
/// after `need` bytes is fine (those bytes are all that is read), a failure within them is `Zlib`, an early end
/// is `Data` (too little image data).
struct Inflate<'a> {
    parts: Vec<&'a [u8]>,
    part: usize,
    at: usize,
    r: alloc::boxed::Box<miniz_oxide::inflate::core::DecompressorOxide>,
    ring: Vec<u8>,
    wpos: usize,  // where the next inflate call writes in the ring
    start: usize, // unread bytes: ring[start..start + avail]
    avail: usize,
    total: usize, // bytes produced so far
    need: usize,
    end: Option<Broken>, // the stream stopped (Done = None after Data check; failures = Zlib)
    stopped: bool,
}
impl<'a> Inflate<'a> {
    const RING: usize = 1 << 16;
    fn new(parts: Vec<&'a [u8]>, need: usize) -> Self {
        Inflate {
            parts: parts.into_iter().filter(|p| !p.is_empty()).collect(),
            part: 0,
            at: 0,
            r: alloc::boxed::Box::default(),
            ring: alloc::vec![0u8; Self::RING],
            wpos: 0,
            start: 0,
            avail: 0,
            total: 0,
            need,
            end: None,
            stopped: false,
        }
    }
    /// Fills `dst` completely with the next bytes of image data.
    fn read(&mut self, dst: &mut [u8]) -> Result<(), Broken> {
        use miniz_oxide::inflate::core::{decompress, inflate_flags as f};
        use miniz_oxide::inflate::TINFLStatus as St;
        let mut got = 0;
        while got < dst.len() {
            if self.avail > 0 {
                let n = self.avail.min(dst.len() - got);
                dst[got..got + n].copy_from_slice(&self.ring[self.start..self.start + n]);
                self.start += n;
                self.avail -= n;
                got += n;
                continue;
            }
            if self.stopped {
                return Err(self.end.unwrap_or(Broken::Data));
            }
            let last = self.part + 1 >= self.parts.len();
            let input: &[u8] = self.parts.get(self.part).map_or(&[], |p| &p[self.at..]);
            let flags = f::TINFL_FLAG_PARSE_ZLIB_HEADER | if last { 0 } else { f::TINFL_FLAG_HAS_MORE_INPUT };
            let (st, used, made) = decompress(&mut self.r, input, &mut self.ring, self.wpos, flags);
            self.at += used;
            if !last && self.at >= self.parts[self.part].len() {
                self.part += 1;
                self.at = 0;
            }
            self.start = self.wpos;
            self.avail = made;
            self.total += made;
            self.wpos = (self.wpos + made) & (Self::RING - 1);
            match st {
                St::HasMoreOutput | St::NeedsMoreInput => {}
                St::Done => {
                    self.stopped = true;
                    self.end = None;
                }
                _ => {
                    self.stopped = true;
                    // a one-shot inflate limited to `need` bytes stops before reading past them
                    self.end = if self.total > self.need { None } else { Some(Broken::Zlib) };
                    if self.end.is_some() {
                        return Err(Broken::Zlib);
                    }
                }
            }
            if made == 0 && !self.stopped && used == 0 && last {
                self.stopped = true;
                self.end = Some(Broken::Zlib);
            }
        }
        Ok(())
    }
}

/// Reads the whole file. `pixels(header, apng)` decides whether the pixels are kept; when it says no, the image data is still inflated, unfiltered and checked (so a
/// damaged file is refused the same way) but no pixel buffer is made: for files that are given back unchanged.
pub fn decode(file: &[u8], crc: &Crc, pixels: impl FnOnce(&Header, bool) -> bool) -> Result<Decoded, Failure> {
    let cs = chunks(file, crc).map_err(Failure::Broken)?;
    let hdr = header(&cs).map_err(Failure::Broken)?;
    if hdr.w as u64 * hdr.h as u64 > MAX_PIXELS {
        return Err(Failure::TooLarge { w: hdr.w, h: hdr.h });
    }
    let bad = |b| Failure::Broken(b);
    let apng = cs.iter().any(|c| &c.ty == b"acTL");
    let pixels = pixels(&hdr, apng);
    let iccp = cs.iter().any(|c| &c.ty == b"iCCP");
    let had_meta = cs.iter().any(|c| !CORE.contains(&&c.ty) && !KEEP.contains(&&c.ty));
    let keep = cs.iter().filter(|c| KEEP.contains(&&c.ty)).map(|c| (c.ty, c.data.to_vec())).collect();
    let plte = cs.iter().find(|c| &c.ty == b"PLTE").map(|c| c.data);
    let trns = cs.iter().find(|c| &c.ty == b"tRNS").map(|c| c.data);

    let nch = channels(hdr.ct);
    let bits = nch * hdr.bd as usize;
    let bpp = (bits / 8).max(1);
    let ps = passes(&hdr);
    let need: usize = ps.iter().map(|p| (p.4 * bits + 7) / 8 * p.5 + p.5).sum();

    // palette with its alpha (section 11.2.3 PLTE, 11.3.2.1 tRNS: missing entries are opaque)
    let mut pal: Vec<[u8; 4]> = Vec::new();
    // a missing PLTE is reported after the image data was read (as before: a damaged stream is reported first)
    let mut data_err: Option<Broken> = None;
    if hdr.ct == 3 {
        match plte {
            Some(p) => {
                for (i, e) in p.chunks_exact(3).enumerate() {
                    let a = trns.and_then(|t| t.get(i).copied()).unwrap_or(255);
                    pal.push([e[0], e[1], e[2], a]);
                }
            }
            None => data_err = Some(Broken::Data),
        }
    }
    let key: Option<[u16; 3]> = match (hdr.ct, trns) {
        (0, Some(t)) if t.len() >= 2 => Some([u16::from_be_bytes([t[0], t[1]]); 3]),
        (2, Some(t)) if t.len() >= 6 => Some([
            u16::from_be_bytes([t[0], t[1]]),
            u16::from_be_bytes([t[2], t[3]]),
            u16::from_be_bytes([t[4], t[5]]),
        ]),
        _ => None,
    };

    let (w, h) = (hdr.w as usize, hdr.h as usize);
    let deep = hdr.bd == 16;
    let mut px8 = if deep || !pixels { Vec::new() } else { alloc::vec![0u8; w * h * 4] };
    let mut px16 = if !deep || !pixels { Vec::new() } else { alloc::vec![0u16; w * h * 4] };
    let maxv = (1u32 << hdr.bd) - 1;
    let mut filters = Vec::new();
    let mut z = Inflate::new(cs.iter().filter(|c| &c.ty == b"IDAT").map(|c| c.data).collect(), need);
    let rb_max = ps.iter().map(|p| (p.4 * bits + 7) / 8).max().unwrap_or(0);
    let mut cur = alloc::vec![0u8; rb_max + 1];
    let mut prev = alloc::vec![0u8; rb_max + 1];
    let all_rows: usize = ps.iter().map(|p| p.5).sum();
    let mut rows_read = 0;
    for &(x0, y0, dx, dy, pw, ph) in &ps {
        let rb = (pw * bits + 7) / 8;
        for r in 0..ph {
            z.read(&mut cur[..rb + 1]).map_err(bad)?;
            rows_read += 1;
            crate::progress(0, 100, rows_read, all_rows);
            if data_err.is_some() {
                continue; // keep reading: a damaged stream further on is reported first, as before
            }
            let ft = cur[0];
            if hdr.il == 0 && pixels {
                filters.push(ft);
            }
            let up = if r == 0 { None } else { Some(&prev[1..rb + 1]) };
            if let Err(e) = unfilter_row(ft, &mut cur[1..rb + 1], up, bpp) {
                data_err = Some(e);
                continue;
            }
            let line = &cur[1..rb + 1];
            let y = y0 + r * dy;
            for c in 0..pw {
                let x = x0 + c * dx;
                let o = (y * w + x) * 4;
                // sample s of this pixel, as stored (section 7.2: big-endian, packed from the high bit)
                let sample = |s: usize| -> u16 {
                    match hdr.bd {
                        16 => {
                            let i = (c * nch + s) * 2;
                            u16::from_be_bytes([line[i], line[i + 1]])
                        }
                        8 => line[c * nch + s] as u16,
                        d => {
                            let bit = (c * nch + s) * d as usize;
                            ((line[bit / 8] >> (8 - d as usize - bit % 8)) & ((1u8 << d) - 1)) as u16
                        }
                    }
                };
                if hdr.ct == 3 {
                    match pal.get(sample(0) as usize) {
                        Some(e) => {
                            if pixels {
                                px8[o..o + 4].copy_from_slice(e);
                            }
                        }
                        None => {
                            data_err = Some(Broken::Data);
                            break;
                        }
                    }
                    continue;
                }
                if !pixels {
                    continue;
                }
                let v: [u16; 4] = match hdr.ct {
                    0 => {
                        let g = sample(0);
                        [g, g, g, if key.map_or(false, |k| k[0] == g) { 0 } else { maxv as u16 }]
                    }
                    2 => {
                        let c = [sample(0), sample(1), sample(2)];
                        [c[0], c[1], c[2], if key == Some(c) { 0 } else { maxv as u16 }]
                    }
                    4 => {
                        let g = sample(0);
                        [g, g, g, sample(1)]
                    }
                    _ => [sample(0), sample(1), sample(2), sample(3)],
                };
                if deep {
                    px16[o..o + 4].copy_from_slice(&v);
                } else {
                    for k in 0..4 {
                        px8[o + k] = (v[k] as u32 * 255 / maxv) as u8;
                    }
                }
            }
            core::mem::swap(&mut cur, &mut prev);
        }
    }
    if let Some(e) = data_err {
        return Err(bad(e));
    }
    Ok(Decoded { hdr, px8, px16, apng, iccp, had_meta, keep, filters })
}
