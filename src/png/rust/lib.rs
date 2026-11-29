//! PNG compression for tabgarden.com compress-image, built to WebAssembly (wasm32-unknown-unknown, one thread).
//!
//! Two builds of this crate:
//! - default: "same pixels" (lossless): smallest exact colour type, filter choice, deflate.
//! - feature `lossy`: "fewer colours": at most 256 colours (quant.rs), then the same writer.
//!
//! Interface without bindings generators: plain C ABI functions on the module's linear memory.
//! The page's worker calls `tg_alloc(n)`, copies the file there, calls `tg_run(ptr, n, mode)`, reads the result
//! from `tg_out_ptr()` / `tg_out_len()` and details from `tg_info(i)`. Nothing is imported from the host.

extern crate alloc;

pub mod deflate;
pub mod enc;
pub mod png;
#[cfg(feature = "lossy")]
pub mod quant;

use alloc::vec::Vec;

/// Progress of the run, in thousandths, sent to the page's worker through the one imported function
/// (`env.tg_progress`), so a long run on a big image shows its progress. Stages: reading 0-100, fewer colours
/// 100-250 (otherwise 150 while the formats are chosen), comparing filters 250-400, filtering 400-450, compressing
/// 450-1000; each stage starts at or above where the one before ended. Sent only when the value changes.
pub fn progress(lo: u32, hi: u32, done: usize, total: usize) {
    static mut LAST: u32 = u32::MAX;
    let p = lo + ((hi - lo) as u64 * done.min(total) as u64 / total.max(1) as u64) as u32;
    // single-threaded module: LAST is only touched here
    unsafe {
        if *core::ptr::addr_of!(LAST) == p {
            return;
        }
        *core::ptr::addr_of_mut!(LAST) = p;
    }
    #[cfg(target_arch = "wasm32")]
    unsafe {
        host::tg_progress(p)
    }
}
#[cfg(target_arch = "wasm32")]
mod host {
    #[link(wasm_import_module = "env")]
    extern "C" {
        pub fn tg_progress(thousandths: u32);
    }
}

/// Native measurement runs only (TG_TIME set): time since the last call, printed with a label.
#[cfg(not(target_arch = "wasm32"))]
pub fn lap(label: &str) {
    use std::sync::Mutex;
    static LAST: Mutex<Option<std::time::Instant>> = Mutex::new(None);
    if std::env::var_os("TG_TIME").is_none() {
        return;
    }
    let mut l = LAST.lock().unwrap_or_else(|e| e.into_inner());
    let now = std::time::Instant::now();
    if let Some(t) = *l {
        std::eprintln!("{label}: {} ms", (now - t).as_millis());
    }
    *l = Some(now);
}
#[cfg(target_arch = "wasm32")]
#[inline(always)]
pub fn lap(_: &str) {}

/// What happened to the file (`tg_run` return value).
pub mod status {
    pub const SMALLER: i32 = 0; // a new, smaller file is ready
    pub const NOT_SMALLER: i32 = 1; // the new file would not be smaller: give back the original
    pub const ANIMATED: i32 = 2; // APNG: given back unchanged (all frames kept)
    pub const DEEP: i32 = 3; // fewer colours: 16-bit file given back unchanged
    pub const FEW_SMALLER: i32 = 4; // fewer colours: 256 or fewer colours already, same-pixels file is ready
    pub const FEW_NOT_SMALLER: i32 = 5; // fewer colours: 256 or fewer colours already, original given back
    pub const GRAY_PROFILE: i32 = 6; // fewer colours: gray ICC profile, palette not allowed; same-pixels result
    pub const GRAY_PROFILE_NOT_SMALLER: i32 = 7;
    pub const BROKEN: i32 = -1; // not a valid PNG: tg_info(4) has the reason (png::Broken)
    pub const TOO_LARGE: i32 = -2; // more than 40 MP: tg_info(0), tg_info(1) are width and height
}

pub const MODE_LOSSLESS: u32 = 0;
pub const MODE_LOSSY: u32 = 1;

pub struct Outcome {
    pub status: i32,
    pub file: Vec<u8>,
    pub info: [u32; 5], // width, height, distinct colours (257 = more than 256), had metadata, broken reason
}

/// The whole job, callable from Rust tests as well as through the C ABI below.
pub fn run(input: &[u8], mode: u32) -> Outcome {
    // SAFETY: `input` stays borrowed for the whole call and is not freed (free = false)
    unsafe { run_at(input.as_ptr(), input.len(), mode, false) }
}

/// `free`: the input was allocated by `tg_alloc(n)` and is released once it has been read, so a large file does
/// not stay in memory while it is being compressed.
///
/// # Safety
/// `p` must point to `n` initialised bytes; with `free`, they must come from `tg_alloc(n)` and not be used again.
unsafe fn run_at(p: *const u8, n: usize, mode: u32, free: bool) -> Outcome {
    lap("start");
    let crc = png::Crc::new();
    let mut info = [0u32; 5];
    let lossy = mode == MODE_LOSSY && cfg!(feature = "lossy");
    // Animated PNGs (both formats) and 16-bit PNGs (fewer colours) are given back unchanged: their image data is
    // still read and checked (a damaged file is refused) but no pixels are kept in memory.
    let mut keep_as_is = None;
    let decoded = {
        let input = core::slice::from_raw_parts(p, n);
        png::decode(input, &crc, |hdr, apng| {
            keep_as_is = if apng { Some(status::ANIMATED) } else if lossy && hdr.bd == 16 { Some(status::DEEP) } else { None };
            keep_as_is.is_none()
        })
    };
    if free {
        drop(Vec::from_raw_parts(p as *mut u8, 0, n));
    }
    lap("decode");
    let mut d = match decoded {
        Ok(d) => d,
        Err(png::Failure::Broken(b)) => {
            info[4] = b as u32;
            return Outcome { status: status::BROKEN, file: Vec::new(), info };
        }
        Err(png::Failure::TooLarge { w, h }) => {
            info[0] = w;
            info[1] = h;
            return Outcome { status: status::TOO_LARGE, file: Vec::new(), info };
        }
    };
    info[0] = d.hdr.w;
    info[1] = d.hdr.h;
    info[3] = d.had_meta as u32;
    if let Some(st) = keep_as_is {
        // APNG: frames after the first live in fdAT chunks; keeping every frame means keeping the file as it is
        return Outcome { status: st, file: Vec::new(), info };
    }
    let mut few = false;
    let mut gray_profile = false;
    if lossy {
        let mut t = enc::ColourTable::new();
        few = d.px8.chunks_exact(4).all(|p| t.add(u32::from_be_bytes([p[0], p[1], p[2], p[3]]), 256));
        info[2] = if few { t.list.len() as u32 } else { 257 };
        gray_profile = !few && d.iccp && matches!(d.hdr.ct, 0 | 4);
        #[cfg(feature = "lossy")]
        if !few && !gray_profile {
            quant::quantize(&mut d.px8);
        }
        lap("colours");
    }
    let e = enc::encode(&mut d, &crc, lossy && !few && !gray_profile);
    if !lossy {
        info[2] = e.colours as u32;
    }
    let smaller = !e.file.is_empty() && e.file.len() < n;
    let st = match (lossy, few, gray_profile, smaller) {
        (true, true, _, true) => status::FEW_SMALLER,
        (true, true, _, false) => status::FEW_NOT_SMALLER,
        (true, _, true, true) => status::GRAY_PROFILE,
        (true, _, true, false) => status::GRAY_PROFILE_NOT_SMALLER,
        (_, _, _, true) => status::SMALLER,
        _ => status::NOT_SMALLER,
    };
    Outcome { status: st, file: if smaller { e.file } else { Vec::new() }, info }
}

// ---- memory: an allocation the module's memory could not grow for ends the run with a trap; this flag lets the
// page tell that case ("out of memory") from any other failure ----
#[cfg(target_arch = "wasm32")]
struct Track;
static mut OUT_OF_MEMORY: bool = false;
#[cfg(target_arch = "wasm32")]
unsafe impl core::alloc::GlobalAlloc for Track {
    unsafe fn alloc(&self, l: core::alloc::Layout) -> *mut u8 {
        let p = std::alloc::System.alloc(l);
        if p.is_null() {
            *core::ptr::addr_of_mut!(OUT_OF_MEMORY) = true;
        }
        p
    }
    unsafe fn alloc_zeroed(&self, l: core::alloc::Layout) -> *mut u8 {
        let p = std::alloc::System.alloc_zeroed(l);
        if p.is_null() {
            *core::ptr::addr_of_mut!(OUT_OF_MEMORY) = true;
        }
        p
    }
    unsafe fn dealloc(&self, p: *mut u8, l: core::alloc::Layout) {
        std::alloc::System.dealloc(p, l)
    }
    unsafe fn realloc(&self, p: *mut u8, l: core::alloc::Layout, n: usize) -> *mut u8 {
        let q = std::alloc::System.realloc(p, l, n);
        if q.is_null() {
            *core::ptr::addr_of_mut!(OUT_OF_MEMORY) = true;
        }
        q
    }
}
#[cfg(target_arch = "wasm32")]
#[global_allocator]
static ALLOC: Track = Track;

// ---- C ABI for the browser worker ----
static mut OUT: Vec<u8> = Vec::new();
static mut INFO: [u32; 5] = [0; 5];

#[no_mangle]
pub extern "C" fn tg_alloc(n: usize) -> *mut u8 {
    let mut v: Vec<u8> = Vec::with_capacity(n);
    let p = v.as_mut_ptr();
    core::mem::forget(v);
    p
}

/// # Safety
/// `p` and `n` must come from `tg_alloc`.
#[no_mangle]
pub unsafe extern "C" fn tg_free(p: *mut u8, n: usize) {
    drop(Vec::from_raw_parts(p, 0, n));
}

/// Runs the job on the file at `p` (from `tg_alloc(n)`). The file's memory is released during the run: the
/// caller must not use or free `p` afterwards.
///
/// # Safety
/// `p` must point to `n` initialised bytes from `tg_alloc(n)`.
#[no_mangle]
pub unsafe extern "C" fn tg_run(p: *const u8, n: usize, mode: u32) -> i32 {
    let o = run_at(p, n, mode, true);
    // single-threaded module: these statics are only touched here and by the readers below
    *core::ptr::addr_of_mut!(OUT) = o.file;
    *core::ptr::addr_of_mut!(INFO) = o.info;
    o.status
}

#[no_mangle]
pub extern "C" fn tg_out_ptr() -> *const u8 {
    unsafe { (*core::ptr::addr_of!(OUT)).as_ptr() }
}
#[no_mangle]
pub extern "C" fn tg_out_len() -> usize {
    unsafe { (*core::ptr::addr_of!(OUT)).len() }
}
/// Frees the last result (the worker calls this after copying it out).
#[no_mangle]
pub extern "C" fn tg_out_free() {
    unsafe { *core::ptr::addr_of_mut!(OUT) = Vec::new() }
}
#[no_mangle]
pub extern "C" fn tg_info(i: u32) -> u32 {
    unsafe { (*core::ptr::addr_of!(INFO)).get(i as usize).copied().unwrap_or(0) }
}
/// 1 when an allocation failed (memory could not grow): read after a trap to tell "out of memory" from a fault.
#[no_mangle]
pub extern "C" fn tg_oom() -> u32 {
    unsafe { *core::ptr::addr_of!(OUT_OF_MEMORY) as u32 }
}
