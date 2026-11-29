//! Deflate compressor (RFC 1951) aimed at small output at a bounded cost, for PNG image data.
//!
//! Written from:
//! - RFC 1951 "DEFLATE Compressed Data Format Specification version 1.3": block format 3.2.3, canonical Huffman
//!   codes 3.2.2, length and distance codes with extra bits 3.2.5, fixed codes 3.2.6, dynamic block header and
//!   code-length alphabet 3.2.7; bit packing order 3.1.1.
//! - Parsing: choosing literals and matches that minimise the coded size, as a shortest path over input
//!   positions (J. A. Storer, T. G. Szymanski, "Data compression via textual substitution", JACM 29(4), 1982),
//!   with bit costs taken from the Huffman code lengths of a first pass and then of the previous pass.
//! - Matches: hash chains over 3-byte prefixes within the 32 KiB window (RFC 1951 section 4 describes this).
//! - Length-limited Huffman code lengths: package-merge (L. L. Larmore, D. S. Hirschberg, "A fast algorithm for
//!   optimal length-limited Huffman codes", JACM 37(3), 1990).
//! - Block boundaries: fixed chunks of input, adjacent chunks joined while one Huffman table for both costs no
//!   more than two (a greedy bottom-up form of block splitting).
//! Memory stays bounded for large images: matches are kept for one segment at a time and coded blocks are
//! written as soon as their end is known.

use alloc::vec::Vec;

const WINDOW: usize = 32768;
const WMASK: usize = WINDOW - 1;
const MIN_MATCH: usize = 3;
const MAX_MATCH: usize = 258;
const HASH_BITS: u32 = 16;

/// Effort settings.
#[derive(Clone, Copy)]
pub struct Effort {
    pub max_chain: usize, // candidates looked at per position
    pub nice: usize,      // a match this long is taken at once and the positions it covers are not searched
    pub passes: usize,    // shortest-path passes per segment (costs from the previous pass)
}

// ---------- RFC 1951 3.2.5 length and distance tables ----------
const LEN_BASE: [u16; 29] = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA: [u8; 29] = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE: [u16; 30] = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA: [u8; 30] = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
/// Order of the code-length code lengths in the dynamic header (3.2.7).
const CL_ORDER: [usize; 19] = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

struct Tables {
    len_code: [u8; 259],    // length -> index into LEN_* (code 257 + index)
    dist_code: Vec<u8>,     // distance -> index into DIST_* (1..=32768)
}
impl Tables {
    fn new() -> Self {
        let mut len_code = [0u8; 259];
        for (i, &b) in LEN_BASE.iter().enumerate() {
            let end = if i == 28 { 259 } else { (b as usize + (1 << LEN_EXTRA[i])).min(259) };
            for l in b as usize..end {
                len_code[l] = i as u8;
            }
        }
        len_code[258] = 28; // 258 has its own code 285 (3.2.5)
        let mut dist_code = alloc::vec![0u8; WINDOW + 1];
        for (i, &b) in DIST_BASE.iter().enumerate() {
            for d in b as usize..(b as usize + (1 << DIST_EXTRA[i])).min(WINDOW + 1) {
                dist_code[d] = i as u8;
            }
        }
        Tables { len_code, dist_code }
    }
}

// ---------- symbols ----------
// a literal byte (< 256), or a match: bit 31 set, length in bits 16..24, distance in bits 0..16 (distance - 1)
#[inline]
fn sym_match(len: usize, dist: usize) -> u32 {
    0x8000_0000 | ((len as u32) << 16) | (dist as u32 - 1)
}

#[derive(Clone)]
struct Hist {
    ll: [u32; 286],
    d: [u32; 30],
}
impl Hist {
    fn new() -> Self {
        Hist { ll: [0; 286], d: [0; 30] }
    }
    fn add(&mut self, s: u32, t: &Tables) {
        if s & 0x8000_0000 == 0 {
            self.ll[s as usize] += 1;
        } else {
            let len = ((s >> 16) & 0x1ff) as usize;
            let dist = (s & 0xffff) as usize + 1;
            self.ll[257 + t.len_code[len] as usize] += 1;
            self.d[t.dist_code[dist] as usize] += 1;
        }
    }
    fn merge(&mut self, o: &Hist) {
        for i in 0..286 {
            self.ll[i] += o.ll[i];
        }
        for i in 0..30 {
            self.d[i] += o.d[i];
        }
    }
}

// ---------- package-merge: optimal code lengths with a maximum length ----------
/// Code lengths (0 for unused symbols) of an optimal prefix code with no code longer than `limit`.
/// With one used symbol it gets length 1 (a decoder needs a complete or single-code table, 3.2.7).
pub fn code_lengths(freq: &[u32], limit: u8) -> Vec<u8> {
    let mut lens = alloc::vec![0u8; freq.len()];
    let mut syms: Vec<(u64, usize)> = freq.iter().enumerate().filter(|(_, &f)| f > 0).map(|(i, &f)| (f as u64, i)).collect();
    if syms.is_empty() {
        return lens;
    }
    if syms.len() == 1 {
        lens[syms[0].1] = 1;
        return lens;
    }
    syms.sort();
    let n = syms.len();
    // Each level is a list sorted by weight of leaves (symbols) and packages (pairs of the level before);
    // a package stores where its first child is in the previous level (the second follows it).
    const LEAF: u32 = 1 << 31;
    let leaves: Vec<(u64, u32)> = syms.iter().enumerate().map(|(i, s)| (s.0, LEAF | i as u32)).collect();
    let mut levels: Vec<Vec<(u64, u32)>> = alloc::vec![leaves.clone()];
    for _ in 1..limit {
        let prev = &levels[levels.len() - 1];
        let mut merged = Vec::with_capacity(n + prev.len() / 2);
        let (mut i, mut j) = (0, 0);
        let np = prev.len() / 2;
        while i < n || j < np {
            let pw = if j < np { prev[2 * j].0 + prev[2 * j + 1].0 } else { u64::MAX };
            if i < n && leaves[i].0 <= pw {
                merged.push(leaves[i]);
                i += 1;
            } else {
                merged.push((pw, (2 * j) as u32));
                j += 1;
            }
        }
        levels.push(merged);
    }
    // the first 2n-2 items of the last level: a leaf's code length is how often it occurs below them
    let mut stack: Vec<(usize, usize)> = (0..2 * n - 2).map(|i| (levels.len() - 1, i)).collect();
    while let Some((lv, i)) = stack.pop() {
        let (_, k) = levels[lv][i];
        if k & LEAF != 0 {
            lens[syms[(k & !LEAF) as usize].1] += 1;
        } else {
            stack.push((lv - 1, k as usize));
            stack.push((lv - 1, k as usize + 1));
        }
    }
    lens
}

/// Canonical codes from lengths (3.2.2), bit-reversed for LSB-first output.
fn canonical(lens: &[u8]) -> Vec<u16> {
    let mut bl_count = [0u16; 16];
    for &l in lens {
        if l > 0 {
            bl_count[l as usize] += 1;
        }
    }
    let mut next = [0u16; 16];
    let mut code = 0u16;
    for bits in 1..16 {
        code = (code + bl_count[bits - 1]) << 1;
        next[bits] = code;
    }
    let mut out = alloc::vec![0u16; lens.len()];
    for (i, &l) in lens.iter().enumerate() {
        if l > 0 {
            let c = next[l as usize];
            next[l as usize] += 1;
            out[i] = c.reverse_bits() >> (16 - l);
        }
    }
    out
}

// ---------- bit writer (3.1.1: LSB first) ----------
pub struct Bits {
    pub out: Vec<u8>,
    acc: u64,
    n: u32,
}
impl Bits {
    pub fn new() -> Self {
        Bits { out: Vec::new(), acc: 0, n: 0 }
    }
    #[inline]
    fn put(&mut self, v: u32, bits: u32) {
        self.acc |= (v as u64) << self.n;
        self.n += bits;
        while self.n >= 8 {
            self.out.push(self.acc as u8);
            self.acc >>= 8;
            self.n -= 8;
        }
    }
    pub fn finish(mut self) -> Vec<u8> {
        if self.n > 0 {
            self.out.push(self.acc as u8);
        }
        self.out
    }
}

// ---------- block coding ----------
/// Run-length coding of the code lengths with symbols 16, 17, 18 (3.2.7). Items: (symbol, extra value).
fn rle_lengths(lens: &[u8]) -> Vec<(u8, u8)> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < lens.len() {
        let l = lens[i];
        let mut run = 1;
        while i + run < lens.len() && lens[i + run] == l {
            run += 1;
        }
        let mut r = run;
        if l == 0 {
            while r >= 11 {
                let k = r.min(138);
                out.push((18, (k - 11) as u8));
                r -= k;
            }
            if r >= 3 {
                out.push((17, (r - 3) as u8));
                r = 0;
            }
        } else {
            out.push((l, 0));
            r -= 1;
            while r >= 3 {
                let k = r.min(6);
                out.push((16, (k - 3) as u8));
                r -= k;
            }
        }
        for _ in 0..r {
            out.push((l, 0));
        }
        i += run;
    }
    out
}

struct Plan {
    ll: Vec<u8>,
    d: Vec<u8>,
    hlit: usize,
    hdist: usize,
    rle: Vec<(u8, u8)>,
    cl: Vec<u8>,
    hclen: usize,
    bits: u64, // total size of this block in bits (header + data), dynamic codes
}

fn plan_dynamic(h: &Hist) -> Plan {
    let mut ll_f = h.ll;
    ll_f[256] = 1; // end of block
    let mut d_f = h.d;
    // a decoder needs at least... give the distance table two codes when fewer are used (3.2.7 allows one, but
    // some decoders reject an incomplete table with one used code longer than 1 bit)
    let used_d = d_f.iter().filter(|&&f| f > 0).count();
    if used_d < 2 {
        if d_f[0] == 0 { d_f[0] = 1; } else { d_f[1] = 1; }
        if d_f.iter().filter(|&&f| f > 0).count() < 2 { d_f[1] = 1; }
    }
    if ll_f.iter().filter(|&&f| f > 0).count() < 2 {
        ll_f[0] = ll_f[0].max(1);
    }
    let ll = code_lengths(&ll_f, 15);
    let d = code_lengths(&d_f, 15);
    let hlit = (257..=286).rev().find(|&n| ll[n - 1] > 0).unwrap_or(257).max(257);
    let hdist = (1..=30).rev().find(|&n| d[n - 1] > 0).unwrap_or(1).max(1);
    let mut all = ll[..hlit].to_vec();
    all.extend_from_slice(&d[..hdist]);
    let rle = rle_lengths(&all);
    let mut cl_f = [0u32; 19];
    for &(s, _) in &rle {
        cl_f[s as usize] += 1;
    }
    let cl = code_lengths(&cl_f, 7);
    let hclen = (4..=19).rev().find(|&n| cl[CL_ORDER[n - 1]] > 0).unwrap_or(4);
    let mut bits = 3 + 5 + 5 + 4 + 3 * hclen as u64;
    for &(s, _) in &rle {
        bits += cl[s as usize] as u64 + match s { 16 => 2, 17 => 3, 18 => 7, _ => 0 };
    }
    bits += data_bits(h, &ll, &d) + ll[256] as u64;
    Plan { ll, d, hlit, hdist, rle, cl, hclen, bits }
}

fn data_bits(h: &Hist, ll: &[u8], d: &[u8]) -> u64 {
    let mut b = 0u64;
    for i in 0..286 {
        if h.ll[i] > 0 {
            b += h.ll[i] as u64 * (ll[i] as u64 + if i >= 257 { LEN_EXTRA[i - 257] as u64 } else { 0 });
        }
    }
    for i in 0..30 {
        if h.d[i] > 0 {
            b += h.d[i] as u64 * (d[i] as u64 + DIST_EXTRA[i] as u64);
        }
    }
    b
}

fn fixed_lengths() -> (Vec<u8>, Vec<u8>) {
    // 3.2.6
    let mut ll = alloc::vec![8u8; 288];
    for l in ll.iter_mut().take(256).skip(144) {
        *l = 9;
    }
    for l in ll.iter_mut().take(280).skip(256) {
        *l = 7;
    }
    (ll, alloc::vec![5u8; 30])
}

fn write_block(bw: &mut Bits, syms: &[u32], h: &Hist, last: bool, t: &Tables) {
    let p = plan_dynamic(h);
    let (fll, fd) = fixed_lengths();
    let fixed_bits = 3 + data_bits(h, &fll, &fd) + 7;
    let (ll, d) = if fixed_bits <= p.bits {
        bw.put(last as u32 | (1 << 1), 3); // BFINAL, BTYPE=01
        (fll, fd)
    } else {
        bw.put(last as u32 | (2 << 1), 3); // BFINAL, BTYPE=10
        bw.put((p.hlit - 257) as u32, 5);
        bw.put((p.hdist - 1) as u32, 5);
        bw.put((p.hclen - 4) as u32, 4);
        for &i in CL_ORDER.iter().take(p.hclen) {
            bw.put(p.cl[i] as u32, 3);
        }
        let clc = canonical(&p.cl);
        for &(s, x) in &p.rle {
            bw.put(clc[s as usize] as u32, p.cl[s as usize] as u32);
            match s {
                16 => bw.put(x as u32, 2),
                17 => bw.put(x as u32, 3),
                18 => bw.put(x as u32, 7),
                _ => {}
            }
        }
        (p.ll, p.d)
    };
    let llc = canonical(&ll);
    let dc = canonical(&d);
    for &s in syms {
        if s & 0x8000_0000 == 0 {
            bw.put(llc[s as usize] as u32, ll[s as usize] as u32);
        } else {
            let len = ((s >> 16) & 0x1ff) as usize;
            let dist = (s & 0xffff) as usize + 1;
            let lc = t.len_code[len] as usize;
            bw.put(llc[257 + lc] as u32, ll[257 + lc] as u32);
            if LEN_EXTRA[lc] > 0 {
                bw.put((len - LEN_BASE[lc] as usize) as u32, LEN_EXTRA[lc] as u32);
            }
            let dcode = t.dist_code[dist] as usize;
            bw.put(dc[dcode] as u32, d[dcode] as u32);
            if DIST_EXTRA[dcode] > 0 {
                bw.put((dist - DIST_BASE[dcode] as usize) as u32, DIST_EXTRA[dcode] as u32);
            }
        }
    }
    bw.put(llc[256] as u32, ll[256] as u32);
}

/// Bit costs per symbol from code lengths; unused symbols get a high cost so new symbols are used sparingly.
struct Costs {
    lit: [u32; 256],
    len: [u32; 259],
    dist_code: [u32; 30],
}
impl Costs {
    /// Costs in 1/16 bit: -log2 of each symbol's share in the last pass (an entropy estimate of its code
    /// length), unused symbols priced as rarer than any used one.
    fn from_hist(h: &Hist) -> Self {
        let price = |f: u32, total: f32| -> u32 {
            let p = if f == 0 { 0.5 / total } else { f as f32 / total };
            (-p.log2() * 16.0 + 0.5) as u32
        };
        let tl = (h.ll.iter().map(|&x| x as u64).sum::<u64>() + 1) as f32;
        let td = (h.d.iter().map(|&x| x as u64).sum::<u64>() + 1) as f32;
        let mut c = Costs { lit: [0; 256], len: [0; 259], dist_code: [0; 30] };
        for i in 0..256 {
            c.lit[i] = price(h.ll[i], tl);
        }
        let t_len = Tables::new().len_code;
        for l in MIN_MATCH..=MAX_MATCH {
            let k = t_len[l] as usize;
            c.len[l] = price(h.ll[257 + k], tl) + 16 * LEN_EXTRA[k] as u32;
        }
        for k in 0..30 {
            c.dist_code[k] = price(h.d[k], td) + 16 * DIST_EXTRA[k] as u32;
        }
        c
    }
    fn initial() -> Self {
        // fixed-code sizes (3.2.6) as a neutral first guess
        let mut c = Costs { lit: [8 * 16; 256], len: [0; 259], dist_code: [0; 30] };
        let t_len = Tables::new().len_code;
        for l in MIN_MATCH..=MAX_MATCH {
            let k = t_len[l] as usize;
            c.len[l] = 16 * ((if k < 23 { 7 } else { 8 }) + LEN_EXTRA[k] as u32);
        }
        for k in 0..30 {
            c.dist_code[k] = 16 * (5 + DIST_EXTRA[k] as u32);
        }
        c
    }
}

// ---------- match finding ----------
// Chains over 4-byte prefixes (fewer false candidates in images with repeated bytes), plus the most recent
// position of each 3-byte prefix for length-3 matches.
struct Finder {
    head: Vec<i32>,
    prev: Vec<i32>,
    head3: Vec<i32>,
}
impl Finder {
    fn new() -> Self {
        Finder { head: alloc::vec![-1; 1 << HASH_BITS], prev: alloc::vec![-1; WINDOW], head3: alloc::vec![-1; 1 << 14] }
    }
    #[inline]
    fn hash4(d: &[u8], p: usize) -> usize {
        let v = u32::from_le_bytes([d[p], d[p + 1], d[p + 2], d[p + 3]]);
        (v.wrapping_mul(0x9E37_79B1) >> (32 - HASH_BITS)) as usize
    }
    #[inline]
    fn hash3(d: &[u8], p: usize) -> usize {
        let v = (d[p] as u32) | (d[p + 1] as u32) << 8 | (d[p + 2] as u32) << 16;
        (v.wrapping_mul(0x9E37_79B1) >> (32 - 14)) as usize
    }
    #[inline]
    fn insert(&mut self, d: &[u8], p: usize) {
        if p + 4 <= d.len() {
            let h = Self::hash4(d, p);
            self.prev[p & WMASK] = self.head[h];
            self.head[h] = p as i32;
        }
        if p + 3 <= d.len() {
            self.head3[Self::hash3(d, p)] = p as i32;
        }
    }
    #[inline]
    fn match_len(d: &[u8], a: usize, b: usize, max: usize) -> usize {
        let mut l = 0;
        while l + 8 <= max {
            let x = u64::from_le_bytes(d[a + l..a + l + 8].try_into().unwrap_or([0; 8]));
            let y = u64::from_le_bytes(d[b + l..b + l + 8].try_into().unwrap_or([0; 8]));
            let z = x ^ y;
            if z != 0 {
                return l + (z.trailing_zeros() / 8) as usize;
            }
            l += 8;
        }
        while l < max && d[a + l] == d[b + l] {
            l += 1;
        }
        l
    }
    /// Matches at p with increasing length (each the nearest found for its length), then inserts p.
    fn find(&mut self, d: &[u8], p: usize, e: &Effort, out: &mut Vec<(u16, u16)>) {
        if p + MIN_MATCH > d.len() {
            return;
        }
        let max_len = (d.len() - p).min(MAX_MATCH);
        let mut best = MIN_MATCH - 1;
        let c3 = self.head3[Self::hash3(d, p)];
        if c3 >= 0 && p - (c3 as usize) <= WINDOW && d[c3 as usize..c3 as usize + 3] == d[p..p + 3] {
            let l = Self::match_len(d, c3 as usize, p, max_len);
            best = l;
            out.push((l as u16, (p - c3 as usize) as u16));
        }
        if best < e.nice && best < max_len && p + 4 <= d.len() {
            let mut cand = self.head[Self::hash4(d, p)];
            let mut chain = 0;
            let limit = e.max_chain;
            while cand >= 0 && chain < limit {
                let c = cand as usize;
                let dist = p - c;
                if dist > WINDOW {
                    break;
                }
                if d[c + best.min(max_len - 1)] == d[p + best.min(max_len - 1)] {
                    let l = Self::match_len(d, c, p, max_len);
                    if l > best {
                        best = l;
                        out.push((l as u16, dist as u16));
                        if l >= e.nice || l == max_len {
                            break;
                        }
                    }
                }
                let nx = self.prev[c & WMASK];
                if nx >= cand {
                    break; // slot reused by a newer position: older entries are gone
                }
                cand = nx;
                chain += 1;
            }
        }
        self.insert(d, p);
    }
}

// ---------- block joining (streaming) ----------
struct Joiner {
    syms: Vec<u32>,
    hist: Hist,
    cost: u64,
    pending: bool,
}
const MAX_BLOCK_SYMS: usize = 1 << 20;

fn block_cost(h: &Hist) -> u64 {
    let p = plan_dynamic(h);
    let (fll, fd) = fixed_lengths();
    p.bits.min(3 + data_bits(h, &fll, &fd) + 7)
}

impl Joiner {
    fn push(&mut self, bw: &mut Bits, syms: &[u32], h: Hist, t: &Tables) {
        let c = block_cost(&h);
        if self.pending {
            let mut m = self.hist.clone();
            m.merge(&h);
            let mc = block_cost(&m);
            if mc <= self.cost + c && self.syms.len() + syms.len() <= MAX_BLOCK_SYMS {
                self.syms.extend_from_slice(syms);
                self.hist = m;
                self.cost = mc;
                return;
            }
            write_block(bw, &self.syms, &self.hist, false, t);
        }
        self.syms.clear();
        self.syms.extend_from_slice(syms);
        self.hist = h;
        self.cost = c;
        self.pending = true;
    }
    fn finish(&mut self, bw: &mut Bits, t: &Tables) {
        write_block(bw, &self.syms, &self.hist, true, t);
    }
}

/// Input bytes per unit of block joining.
const CHUNK: usize = 1 << 14;

/// Raw deflate stream (no zlib wrapper) of `data`.
pub fn deflate(data: &[u8], e: Effort) -> Vec<u8> {
    let mut out = Vec::new();
    deflate_into(data, e, &mut out);
    out
}

/// Appends the raw deflate stream of `data` to `out`.
pub fn deflate_into(data: &[u8], e: Effort, out: &mut Vec<u8>) {
    let t = Tables::new();
    let mut bw = Bits { out: core::mem::take(out), acc: 0, n: 0 };
    if data.is_empty() {
        let h = Hist::new();
        write_block(&mut bw, &[], &h, true, &t);
        *out = bw.finish();
        return;
    }
    const SEGMENT: usize = 1 << 18; // positions whose matches are kept at once
    let chunk = CHUNK;
    let mut f = Finder::new();
    let mut joiner = Joiner { syms: Vec::new(), hist: Hist::new(), cost: 0, pending: false };
    let mut costs = Costs::initial();
    let mut starts: Vec<u32> = Vec::with_capacity(SEGMENT + 1);
    let mut matches: Vec<(u16, u16)> = Vec::new();
    let mut price: Vec<u32> = Vec::with_capacity(SEGMENT + 1);
    let mut choice: Vec<(u16, u16)> = Vec::with_capacity(SEGMENT + 1);
    let mut seg = 0;
    while seg < data.len() {
        crate::progress(450, 1000, seg, data.len());
        let end = (seg + SEGMENT).min(data.len());
        // matches for every position of the segment; positions inside a long match are only inserted
        starts.clear();
        matches.clear();
        let mut p = seg;
        let mut skip_to = seg;
        while p < end {
            starts.push(matches.len() as u32);
            if p < skip_to {
                f.insert(data, p);
            } else {
                let before = matches.len();
                f.find(data, p, &e, &mut matches);
                if let Some(&(l, _)) = matches[before..].last() {
                    if l as usize >= e.nice {
                        skip_to = p + l as usize;
                    }
                }
            }
            p += 1;
        }
        starts.push(matches.len() as u32);
        let n = end - seg;
        let mut syms: Vec<u32> = Vec::new();
        for pass in 0..e.passes.max(1) {
            // shortest path from each position to the segment end, in bits
            price.clear();
            price.resize(n + 1, 0);
            choice.clear();
            choice.resize(n + 1, (0, 0));
            for i in (0..n).rev() {
                let mut best = costs.lit[data[seg + i] as usize] + price[i + 1];
                let mut ch = (1u16, 0u16);
                let ms = &matches[starts[i] as usize..starts[i + 1] as usize];
                let mut from = MIN_MATCH;
                for &(ml, md) in ms {
                    let ml = (ml as usize).min(n - i);
                    let dcost = costs.dist_code[t.dist_code[md as usize] as usize];
                    for l in from..=ml {
                        let c = costs.len[l] + dcost + price[i + l];
                        if c < best {
                            best = c;
                            ch = (l as u16, md);
                        }
                    }
                    from = from.max(ml + 1);
                }
                price[i] = best;
                choice[i] = ch;
            }
            syms.clear();
            let mut h = Hist::new();
            let mut i = 0;
            while i < n {
                let (l, d) = choice[i];
                let s = if d == 0 { data[seg + i] as u32 } else { sym_match(l as usize, d as usize) };
                h.add(s, &t);
                syms.push(s);
                i += l.max(1) as usize;
            }
            costs = Costs::from_hist(&h);
            let _ = pass;
        }
        // hand the segment to the block joiner in chunks of input
        let mut i = 0;
        let mut pos = 0;
        let mut chunk_end = chunk;
        let mut part_start = 0;
        let mut h = Hist::new();
        while i < syms.len() {
            let s = syms[i];
            let l = if s & 0x8000_0000 == 0 { 1 } else { ((s >> 16) & 0x1ff) as usize };
            h.add(s, &t);
            pos += l;
            i += 1;
            if pos >= chunk_end || i == syms.len() {
                joiner.push(&mut bw, &syms[part_start..i], core::mem::replace(&mut h, Hist::new()), &t);
                part_start = i;
                chunk_end = pos + chunk;
            }
        }
        seg = end;
    }
    joiner.finish(&mut bw, &t);
    *out = bw.finish();
}
