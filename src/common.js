// Shared browser code for every tool page. No network calls: files are read with the File API only.

// fflate (the ZIP writer, 91 KB, 22 KB compressed) is not part of the first page load: only pages that can
// make a ZIP fetch it, when the browser is idle after the page has loaded (preloadZip), so the ZIP still works
// if the connection drops later. If it could not be fetched, the next ZIP tries again.
let zipLib = null, zipTries = 0;
const loadZip = () => (zipLib ||= importAgain('../vendor/fflate.mjs', import.meta, zipTries++).catch((e) => { zipLib = null; throw e; }));
// Browsers remember a module that failed to download and fail every later import() of the same URL at once, so
// a retry asks for the same file with a query added (the site ignores it). The path goes through the page's
// import map first (import.meta.resolve), so the retry still gets the content-hashed file.
export function importAgain(rel, meta, tries) {
  const u = meta.resolve ? meta.resolve(rel) : new URL(rel, meta.url).href;
  return import(tries ? `${u}?retry=${tries}` : u);
}
export const whenIdle = (f) => (window.requestIdleCallback ? requestIdleCallback(f, { timeout: 4000 }) : setTimeout(f, 200));
export function afterLoad(f) {
  if (document.readyState === 'complete') whenIdle(f);
  else addEventListener('load', () => whenIdle(f), { once: true });
}
export const preloadZip = () => afterLoad(() => loadZip().catch(() => {}));

export const T = JSON.parse(document.getElementById('ui-strings').textContent);

export function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const k of kids) e.append(k);
  return e;
}

// One choice of two or three, as round buttons under a legend (style.css fieldset.pick-one): a select there was narrower
// than its longer choices on a 360 px phone and cut their words (tests/e2e.cjs SELECT_CUT_OK, 2026-12-13). choices:
// [[value, label], ...], the first checked unless `on` names another; each button's id is name-value (letters, digits, -)
export function pickOne(name, legend, choices, on = choices[0][0]) {
  return el('fieldset', { class: 'pick-one', id: name + '-box' }, el('legend', {}, legend),
    ...choices.map(([value, label]) => el('label', {}, el('input', { type: 'radio', name, value, id: `${name}-${value.replace(/[^\w-]/g, '')}`, ...(value === on ? { checked: '' } : {}) }), ' ', el('span', {}, label))));
}
// the value of a pickOne (d when it is not on the page)
export const picked = (name, d) => document.querySelector(`input[type=radio][name="${name}"]:checked`)?.value ?? d;

// "{file} is empty" + { file: 'a.pdf' } -> "a.pdf is empty"
export const fmt = (s, v = {}) => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m));

export function humanSize(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
  return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

// msg: a string, or a list of lines (run(): "Done. Please note:", each note, "(+N more…)", the saving sentence), each
// drawn on its own line (span.ln, style.css) with one space between them as text: the line's text (textContent) is the
// same as the list joined with spaces, as it was when it was one string (e2e reads it so), and it is put in at once,
// so the live region reads it once. Text only (notes can hold file names).
export function setStatus(msg, kind = '') {
  const s = document.getElementById('status');
  if (Array.isArray(msg)) s.replaceChildren(...msg.flatMap((m, i) => (i ? [' ', el('span', { class: 'ln' }, m)] : [el('span', { class: 'ln' }, m)])));
  else s.textContent = msg;
  s.className = 'status ' + kind;
}

// Result links hold Blob URLs; the Blob stays in memory until its URL is revoked. Clearing the results
// (a new run) revokes the old ones, so running a tool again on a phone does not keep piling up memory.
const liveUrls = [];
export function clearOutput() {
  for (const u of liveUrls.splice(0)) URL.revokeObjectURL(u);
  document.getElementById('output').replaceChildren();
}

// first: put the link at the top of the results (the ZIP of everything, so it is the first thing seen)
export function addDownload(blob, filename, label, first = false) {
  const url = URL.createObjectURL(blob);
  liveUrls.push(url);
  const a = el('a', { href: url, download: filename, class: first ? 'dl btn primary' : 'dl btn' }, `${label || T.download}: ${filename} (${humanSize(blob.size)})`);
  if (first) a.dataset.all = '1'; // the ZIP of every result: run() saves this one at once when there are several
  const row = el('div', { class: 'dl-row' }, a);
  const out = document.getElementById('output');
  if (first) out.prepend(row); else out.append(row);
  return a;
}

// ---------- ZIP (stored, no compression) ----------
// fflate's streaming Zip writes the headers and CRC-32. The file data in the ZIP is not a second copy:
// each data chunk fflate passes through is swapped for a slice of the result Blob it was read from,
// so "Download all" costs little extra memory even for hundreds of large pages.
const ZIP_STEP = 8 << 20;
// A name of its own for every file of the ZIP. Photos of two cameras, or files of two folders, often have the same name,
// and their copies too: until 2026-12-24 both went in under that name, and unpacking left only the last one. The second
// becomes "name (2).jpg". Names that differ only in capitals or in how an accent is stored are one file on Windows and macOS.
export function zipNames(names) {
  const key = (n) => n.normalize('NFC').toLowerCase(), given = new Set(names.map(key)), used = new Set(), next = new Map();
  return names.map((name) => {
    const k = key(name);
    if (!used.has(k)) { used.add(k); return name; }
    const dot = name.lastIndexOf('.'), at = dot > name.lastIndexOf('/') + 1 ? dot : name.length;
    for (let i = next.get(k) || 2; ; i++) {
      const own = `${name.slice(0, at)} (${i})${name.slice(at)}`, o = key(own);
      if (used.has(o) || given.has(o)) continue;
      next.set(k, i + 1); used.add(o); return own;
    }
  });
}
export async function zipBlob(files) {
  if (files.reduce((n, f) => n + f.blob.size + 100 + f.name.length * 2, 0) >= 0xffffffff || files.length > 0xffff) return null; // would need ZIP64
  const { Zip, ZipPassThrough } = await loadZip();
  const parts = [], refs = new Map();
  let failed = null;
  const names = zipNames(files.map((f) => f.name));
  const zip = new Zip((err, dat) => {
    if (err) { failed = err; return; }
    const ref = refs.get(dat);
    if (ref) { refs.delete(dat); parts.push(ref); } else parts.push(new Blob([dat]));
  });
  for (const [i, f] of files.entries()) {
    const entry = new ZipPassThrough(names[i]);
    if (f.mtime) entry.mtime = f.mtime; // the entry's date (local time); Shift Photo Dates gives each copy its new date taken
    zip.add(entry);
    const size = f.blob.size;
    if (!size) entry.push(new Uint8Array(0), true);
    for (let off = 0; off < size; off += ZIP_STEP) {
      const end = Math.min(size, off + ZIP_STEP);
      const chunk = new Uint8Array(await f.blob.slice(off, end).arrayBuffer());
      refs.set(chunk, f.blob.slice(off, end));
      entry.push(chunk, end === size);
    }
  }
  zip.end();
  if (failed) throw failed;
  return new Blob(parts, { type: 'application/zip' });
}

// When no ZIP can be made, the single files stay and the note says why; nothing is then saved automatically
// (run() saves the ZIP only), so the note also says to save the files one by one.
export async function zipAndDownload(files, zipName, note) {
  let z;
  try { z = await zipBlob(files); } catch (e) {
    // ZIP writer not fetched (offline), or it failed while writing (for example out of memory)
    if (!zipLib) { if (note) note(T.zipNotLoaded); return null; }
    console.warn(e); if (note) note(T.zipFailed); return null;
  }
  if (!z) { if (note) note(T.zipTooBig); return null; }
  const own = zipNames(files.map((f) => f.name)), at = own.findIndex((n, i) => n !== files[i].name);
  if (at >= 0 && note) note(fmt(T.zipSameNames, { file: files[at].name, own: own[at] }));
  return addDownload(z, zipName, T.downloadAll, true);
}

// The stem of an output file name: the input name without its extension, with characters that Windows and
// macOS refuse in file names (\ / : * ? " < > |) and control characters replaced by _, cut to 100 characters
// (with the suffix, ZIP entries and downloads stay well under the usual 255-byte limit); "file" if nothing is left.
export function baseName(name) {
  const s = trimSpaceDots(String(name || '').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_'));
  return [...s].slice(0, 100).join('').trim() || 'file';
}
// white space and dots taken off both ends, by index (what s.replace(/^[\s.]+|[\s.]+$/g, '') gives; the pattern looked
// from each place of such a run inside the name to its end: time in the square of it, and a message's subject can be
// long). Single characters tested with \s, the characters trim takes off.
export function trimSpaceDots(s) {
  const off = (c) => c === '.' || /\s/.test(c);
  let a = 0, b = s.length;
  while (a < b && off(s[a])) a++;
  while (b > a && off(s[b - 1])) b--;
  return s.slice(a, b);
}

// ---------- file types ----------
const EXT_TYPE = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif', heic: 'image/heic', heif: 'image/heif', hif: 'image/heif', mov: 'video/quicktime', qt: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/mp4', wav: 'audio/wav', wave: 'audio/wav', bwf: 'audio/wav', zip: 'application/zip', csv: 'text/csv', tsv: 'text/tab-separated-values', txt: 'text/plain' }; // zip: Fix ZIP File Names only; csv, tsv, txt: Fix CSV for Excel only; heic to m4v: Remove Location only; wav, wave, bwf: Repair WAV only (other tools do not accept them); a tool's own types: tools.mjs FILE_TYPES, added below
// the types the tools bring for their own files (tools.mjs FILE_TYPES): all tools' lines together, put into every tool
// page by the build, so a file is named the same way on every page. If that list cannot be read, the page goes on with
// the table above (a file of those kinds is then named by what the browser says) instead of stopping every tool script.
{
  const own = document.getElementById('file-types');
  if (own) { try { const t = JSON.parse(own.textContent); for (const k of Object.keys(t)) if (typeof t[k] === 'string') EXT_TYPE[k] = t[k]; } catch (e) { console.warn('file types not read', e); } }
}
// MIME type from the browser, or from the file name when the browser gives none
export function mimeOf(f) {
  // Some systems report unusual types for ordinary files (application/x-pdf, application/octet-stream),
  // so a known extension wins when the reported type is not one we recognise.
  const m = /\.([a-z0-9]+)$/i.exec(f.name || '');
  const ext = m && m[1].toLowerCase();
  const byExt = (ext && Object.prototype.hasOwnProperty.call(EXT_TYPE, ext) && EXT_TYPE[ext]) || ''; // own keys only: a file named x.constructor is an unknown kind
  if (f.type && (FORMAT_LABEL[f.type] || !byExt)) return f.type;
  return byExt;
}
export const FORMAT_LABEL = { 'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WebP', 'image/gif': 'GIF', 'image/bmp': 'BMP', 'image/avif': 'AVIF', 'application/pdf': 'PDF' };

// What the first bytes say the file is (names can lie: a PNG saved as .jpg still opens in browsers).
export async function sniff(file) {
  const b = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const s = String.fromCharCode(...b);
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (s.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return 'image/webp';
  if (s.startsWith('GIF8')) return 'image/gif';
  if (s.startsWith('BM')) return 'image/bmp';
  if (s.slice(4, 8) === 'ftyp' && /avi[fs]/.test(s.slice(8, 12))) return 'image/avif';
  if (s.includes('%PDF-')) return 'application/pdf';
  return '';
}

// Is the image file cut off before its end marker? true = cut off, false = complete or unknown.
// JPEG: walk the markers and scan data to the EOI marker (FFD9); trailing data after EOI (for example a
// "motion photo" video) is fine. PNG: walk the chunks to IEND. WebP: the RIFF size must fit in the file.
export async function isCutOff(file) {
  const type = await sniff(file);
  const n = file.size;
  if (type === 'image/webp') {
    const h = new DataView(await file.slice(0, 8).arrayBuffer());
    return h.getUint32(4, true) + 8 > n;
  }
  if (type !== 'image/jpeg' && type !== 'image/png') return false;
  const tail = new Uint8Array(await file.slice(Math.max(0, n - 12)).arrayBuffer());
  if (type === 'image/jpeg' && tail[tail.length - 2] === 0xff && tail[tail.length - 1] === 0xd9) return false;
  if (type === 'image/png' && String.fromCharCode(...tail.subarray(4, 8)) === 'IEND') return false;
  const u = new Uint8Array(await file.arrayBuffer());
  if (type === 'image/png') {
    for (let i = 8; i + 8 <= u.length;) {
      const len = ((u[i] << 24) | (u[i + 1] << 16) | (u[i + 2] << 8) | u[i + 3]) >>> 0;
      if (u[i + 4] === 0x49 && u[i + 5] === 0x45 && u[i + 6] === 0x4e && u[i + 7] === 0x44) return false; // IEND
      i += 12 + len;
    }
    return true;
  }
  let i = 2;
  while (i + 1 < u.length) {
    if (u[i] !== 0xff) return false; // structure not understood: do not guess
    const m = u[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xd9) return false;
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { i += 2; continue; }
    if (i + 3 >= u.length) return true;
    i += 2 + ((u[i + 2] << 8) | u[i + 3]);
    if (m === 0xda) { // entropy-coded data: FF is followed by 00 (stuffing) or a restart marker until the next marker
      while (i + 1 < u.length && !(u[i] === 0xff && u[i + 1] !== 0 && !(u[i + 1] >= 0xd0 && u[i + 1] <= 0xd7))) i++;
    }
  }
  return true;
}

// Is the image animated (more than one frame)? Canvas-based tools keep only the first frame, so they say so.
// GIF: count image descriptors. PNG: an acTL chunk before the image data (APNG). WebP: the VP8X animation flag.
export async function isAnimated(file) {
  const type = await sniff(file);
  if (type === 'image/webp') {
    const h = new Uint8Array(await file.slice(0, 21).arrayBuffer());
    return String.fromCharCode(...h.subarray(12, 16)) === 'VP8X' && !!(h[20] & 0x02);
  }
  if (type === 'image/png') {
    const u = new Uint8Array(await file.slice(0, Math.min(file.size, 1 << 20)).arrayBuffer());
    for (let i = 8; i + 8 <= u.length;) {
      const len = ((u[i] << 24) | (u[i + 1] << 16) | (u[i + 2] << 8) | u[i + 3]) >>> 0;
      const name = String.fromCharCode(u[i + 4], u[i + 5], u[i + 6], u[i + 7]);
      if (name === 'acTL') return true;
      if (name === 'IDAT' || name === 'IEND') return false;
      i += 12 + len;
    }
    return false;
  }
  if (type !== 'image/gif') return false;
  const u = new Uint8Array(await file.arrayBuffer());
  let i = 13, frames = 0;
  if (u[10] & 0x80) i += 3 << ((u[10] & 7) + 1); // global color table
  const skipBlocks = () => { while (i < u.length && u[i] !== 0) i += u[i] + 1; i++; };
  while (i < u.length) {
    const b = u[i];
    if (b === 0x21) { i += 2; skipBlocks(); }
    else if (b === 0x2c) {
      if (++frames > 1) return true;
      const packed = u[i + 9]; i += 10;
      if (packed & 0x80) i += 3 << ((packed & 7) + 1); // local color table
      i++; skipBlocks(); // LZW minimum code size, then the image data
    } else break; // 0x3B trailer or something not understood
  }
  return false;
}

// ---------- errors written for people ----------
// UserError messages are shown as they are. Anything else is turned into one of the prepared sentences,
// with the file name, and the original text goes into a "Technical details" box.
export class UserError extends Error {
  constructor(message, detail, link) { super(message); this.detail = detail; this.link = link; }
}
// the link a message about an encrypted PDF ends with, on pages that carry its words (PDF tools: jsKeys unlockLink)
export const unlockLink = () => (T.unlockLink ? { href: `/${document.documentElement.lang || 'en'}/unlock-pdf/`, text: T.unlockLink } : undefined);

// Largest canvas Chromium draws: 32,767 px on a side and 268,435,456 px in area (other browsers may be lower;
// a null result from toBlob is caught as well).
export const CANVAS_SIDE = 32767, CANVAS_AREA = 268435456;
export const canvasFits = (w, h) => w >= 1 && h >= 1 && w <= CANVAS_SIDE && h <= CANVAS_SIDE && w * h <= CANVAS_AREA;
export class CanvasLimitError extends Error {
  constructor(w, h) { super(`canvas ${w}x${h} not available`); this.w = w; this.h = h; }
}
export function checkCanvas(w, h) { if (!canvasFits(w, h)) throw new CanvasLimitError(w, h); }

// kind: 'pdf' or 'image' (what the tool expected the file to be); hint: extra sentence for canvas limits
export function explain(e, file, kind, hint = '') {
  if (e instanceof UserError) return e;
  const raw = String((e && e.message) || e);
  const name = (e && e.name) || '';
  const v = { file: file ? file.name : '', w: e && e.w, h: e && e.h };
  let key;
  if (e instanceof CanvasLimitError) return new UserError(fmt(T.errCanvas, v) + (hint ? ' ' + hint : ''), raw);
  if (file && file.size === 0) key = 'errEmpty';
  else if (name === 'PasswordException') key = 'errPassword';
  else if (name === 'EncryptedPDFError' || /is encrypted/i.test(raw)) key = 'errEncrypted';
  else if (/allocation failed|Invalid array length|out of memory|Invalid typed array length|Array buffer allocation/i.test(raw)) key = file ? 'errMemory' : 'errMemoryAll';
  else if (file && (kind === 'pdfRead' || (kind === 'pdf' && !(e instanceof TypeError)))) key = 'errBadPdf';
  else if (file && kind === 'image' && !(e instanceof TypeError)) key = 'errBadImage';
  else key = file ? 'errUnknownFile' : 'errUnknown';
  return new UserError(fmt(T[key], v), raw, key === 'errEncrypted' || key === 'errPassword' ? unlockLink() : undefined);
}

// Runs one file's work so any failure names the file in a sentence.
export async function withFile(file, kind, fn, hint) {
  try { return await fn(); } catch (e) { throw explain(e, file, kind, hint); }
}

// Opens a PDF with pdf-lib (passed in, so pages without PDFs do not load it) and reads its page tree at once.
// pdf-lib accepts some broken files (a "%PDF-" header followed by garbage) and only fails later with a
// TypeError when the page list is read ("Cannot read properties of undefined (reading 'Pages')"). Any failure
// here is about the file, so it becomes "could not be read as a PDF" with the file name (kind 'pdfRead').
// A PDF without pages is refused here too, instead of giving an empty result.
export async function readPdf(PDFDocument, file, options) {
  const doc = await withFile(file, 'pdfRead', async () => { const d = await PDFDocument.load(await file.arrayBuffer(), options); d.getPageIndices(); return d; });
  if (!doc.getPageCount()) throw new UserError(fmt(T.errNoPagesInPdf, { file: file.name }));
  return doc;
}

// ---------- file list ----------
// File list with optional reordering. Calls onChange(files) whenever the list changes.
// Files of a type the tool does not take are not added; their names are listed in the status line.
// Until a file is chosen, Start is aria-disabled (not disabled): it stays in the Tab order, a screen reader
// reads it as unavailable together with the hint under it (its description), and pressing it only repeats
// the hint. Once a file is chosen the hint and the description go away. It is truly disabled only while a
// task runs. While no file is chosen the "Choose" button is the main (filled) button; afterwards Start is.
let ready = false, running = false, hasResults = false, runs = 0, runLabel = null;
let pickNote = ''; // why the last picked files were left out, repeated if Start is pressed with nothing chosen
// What is under the tool box (made-by line, measured line, article) is not moved in view, step by step, while the box
// grows after a file is chosen (its row, the options or preview a tool draws once it has read the file) or after Start
// (old results cleared, then the new ones): with reading held 700 ms, up to 0.66 at 360 px (Crop Image), 0.30 (Remove
// PDF Metadata); review of 2026-12-11, improve/data/2026-12-12-cls-after-file. At the choice (after Start is scrolled
// into view) and at Start (before the old results go, and again once the status line has been focused, which can scroll
// the page), in the same task, the box is made at least as tall as it is and as the room down to the bottom of the
// screen (--hold, style.css): what is under it leaves the view in that one step, and what the tool draws later grows
// the box out of view. It gets shorter only right after the person's own input, where a move is theirs (Layout
// Instability hadRecentInput): a new choice of files takes it again from what the box now holds (fresh), and after a
// task a press or a key inside the box lets it go back to what it holds (review 2026-12-11: an empty band was left, Crop
// PDF at 1440 px 1403 px for 1004, Add Page Numbers at 360 px 1956 for 1750, kept after the next file).
function holdBelow(fresh = false) {
  const box = document.querySelector('main > .tool'); if (!box) return;
  if (fresh) box.style.removeProperty('--hold');
  const r = box.getBoundingClientRect(), want = Math.ceil(Math.max(r.height, innerHeight - r.top));
  if (want > (parseFloat(box.style.getPropertyValue('--hold')) || 0)) box.style.setProperty('--hold', want + 'px');
}
let letGo = null;
function releaseHoldOnInput() {
  const box = document.querySelector('main > .tool'); if (!box || letGo) return;
  letGo = (e) => {
    if (running || !box.contains(e.target)) return;
    removeEventListener('pointerdown', letGo, true); removeEventListener('keydown', letGo, true); letGo = null;
    box.style.removeProperty('--hold');
  };
  addEventListener('pointerdown', letGo, true); addEventListener('keydown', letGo, true);
}
function setReady(v) {
  ready = v;
  const btn = document.getElementById('run'), hint = document.getElementById('run-hint'), pick = document.querySelector('.picker');
  if (btn) {
    btn.disabled = running;
    // after a run with downloads, the downloads are the main action and Start (run again) is a plain button
    btn.classList.toggle('primary', !hasResults);
    // ...and says so ("Start again"), so it still reads as the way to run the task once more
    runLabel ??= btn.textContent;
    btn.textContent = hasResults && T.runAgain ? T.runAgain : runLabel;
    if (ready) { btn.removeAttribute('aria-disabled'); btn.removeAttribute('aria-describedby'); }
    else { btn.setAttribute('aria-disabled', 'true'); if (hint) btn.setAttribute('aria-describedby', 'run-hint'); }
  }
  if (hint) hint.hidden = ready;
  if (pick) pick.classList.toggle('primary', !ready);
}
// skipped: the sentence for files of other types (default: the PDF or the image one)
// decorate(file): optional, for lists with a small preview per file (Merge PDF, Images to PDF): returns
// { thumb, meta }, two elements the tool keeps for that file and fills in later (a picture, "3 pages"). They are put
// into the file's row on every redraw, so a picture drawn once stays; the row keeps their space from the start.
export function filePicker({ accept, multiple, reorder, onChange, skipped: skippedText, decorate }) {
  setReady(false);
  const input = document.getElementById('file');
  const zone = document.getElementById('drop');
  const list = document.getElementById('filelist');
  if (decorate) list.classList.add('thumbs');
  let files = [];
  // Row buttons carry the file name in their accessible name ("Remove: two.pdf"). After a move or removal,
  // focus goes back to the matching button so keyboard users do not lose their place.
  // The list is not drawn again as a whole on each change (2026-12-03: with 5,000 files chosen, each Remove held a tab
  // slowed 4 times for up to 3 s): each file keeps its row, a change takes out the rows of files gone, puts rows in the
  // new order where they moved, and adds or takes away Up and Down where the count crosses one. New rows are made
  // ROWS_AT_ONCE at a time, the rest after the page has drawn (a choice of 5,000 files: a first part of the list at
  // once, then the rest in steps). A row's buttons act on the row's place in the list when pressed. The name is shown
  // in <bdi> (its own direction): a name with a right-to-left mark (U+202E) is not shown backwards with the size.
  const ROWS_AT_ONCE = 200;
  const rowsOf = new Map(); // File -> its rows, in list order (a File chosen twice has two)
  let later = 0;
  const at = (li) => Array.prototype.indexOf.call(list.children, li);
  const makeRow = (f) => {
    const name = el('span', { class: 'fname' }, el('bdi', {}, f.name), ` · ${humanSize(f.size)}`);
    const d = decorate && decorate(f);
    const li = d ? el('li', {}, d.thumb, el('span', { class: 'ftext' }, name, d.meta)) : el('li', {}, name);
    const btns = d ? el('span', { class: 'fbtns' }) : li;
    if (d) li.append(btns);
    const remove = rowButton(f, T.remove, 'remove', () => { const i = at(li); if (i < 0) return; files.splice(i, 1); changed({ index: Math.min(i, files.length - 1), action: 'remove' }); });
    btns.append(remove);
    return { li, remove, moves: null };
  };
  const rowButton = (f, label, action, fn) => el('button', { type: 'button', class: 'btn small', 'data-action': action, 'aria-label': `${label}: ${f.name}`, onclick: fn }, label);
  const setMoves = (r, f, on) => {
    if (!!r.moves === on) return;
    if (!on) { for (const b of r.moves) b.remove(); r.moves = null; return; }
    r.moves = [rowButton(f, T.moveUp, 'up', () => { const i = at(r.li); move(i, i - 1, 'up'); }), rowButton(f, T.moveDown, 'down', () => { const i = at(r.li); move(i, i + 1, 'down'); })];
    r.remove.before(...r.moves);
  };
  const render = (focus) => {
    clearTimeout(later); later = 0;
    const count = new Map();
    for (const f of files) count.set(f, (count.get(f) || 0) + 1);
    for (const [f, rs] of rowsOf) { const keep = count.get(f) || 0; while (rs.length > keep) rs.pop().li.remove(); if (!rs.length) rowsOf.delete(f); }
    const moves = !!reorder && files.length > 1, seen = new Map();
    let next = list.firstChild, made = 0;
    for (const f of files) {
      const k = seen.get(f) || 0; seen.set(f, k + 1);
      let rs = rowsOf.get(f);
      if (!rs) rowsOf.set(f, (rs = []));
      if (k >= rs.length) {
        if (made >= ROWS_AT_ONCE) { later = setTimeout(() => render(null), 0); break; }
        rs.push(makeRow(f)); made++;
      }
      const r = rs[k];
      setMoves(r, f, moves);
      if (r.li !== next) list.insertBefore(r.li, next); else next = next.nextSibling;
    }
    if (focus) {
      const rows = list.children;
      const target = focus.index >= 0 && rows[focus.index] && (rows[focus.index].querySelector(`[data-action="${focus.action}"]`) || rows[focus.index].querySelector('[data-action="remove"]'));
      (target || input).focus();
    }
  };
  let skipped = [];
  // Moves file i to position `to` (Up, Down, or a drag: how). The status line, which screen readers announce, says
  // where it went ("two.pdf moved to position 3 of 5."). After a drag no button is focused (the pointer did the move).
  const move = (i, to, how) => {
    if (i < 0 || i >= files.length || to < 0 || to >= files.length || to === i) return;
    const [f] = files.splice(i, 1); files.splice(to, 0, f);
    changed(how === 'drag' ? null : { index: to, action: how }, T.fileMoved ? fmt(T.fileMoved, { file: f.name, pos: to + 1, n: files.length }) : '');
  };
  const changed = (focus, said) => {
    hasResults = false; // the list changed: the next step is Start again
    render(focus); onChange(files);
    setReady(files.length > 0);
    if (said) { pickNote = ''; skipped = []; setStatus(said); return; }
    let msg = `${T.selected} ${files.length}`;
    pickNote = '';
    if (skipped.length) {
      const names = skipped.slice(0, 5).join(', ') + (skipped.length > 5 ? ` (+${skipped.length - 5})` : '');
      const why = fmt(skippedText || (accepts.includes('application/pdf') ? T.skippedPdf : T.skippedImage), { files: names });
      msg += '\n' + why; // on its own line (the status keeps line breaks)
      if (!files.length) pickNote = why;
    }
    setStatus(msg);
    skipped = [];
  };
  const accepts = accept.split(',');
  const add = (fl) => {
    const ok = [];
    for (const f of fl) { if (accepts.includes(mimeOf(f))) ok.push(f); else skipped.push(f.name || '?'); }
    // a single-file tool keeps its current file when nothing usable was added (the status line names what was skipped)
    files = multiple ? files.concat(ok) : (ok.length ? ok.slice(0, 1) : files);
    changed();
  };
  // After files are added (not after a move or removal, which keep focus on the row), Start is scrolled
  // into view if it is below the fold, as it was on a 360 px phone with two or more files in the list.
  // A 16 px gap is kept below it (scrollIntoView 'nearest' left it a fraction of a pixel under the edge).
  const showStart = () => {
    const r = document.getElementById('run'); if (!r || !files.length) return;
    const b = r.getBoundingClientRect();
    if (b.bottom > innerHeight - 16) scrollBy(0, Math.ceil(b.bottom - innerHeight) + 16); else if (b.top < 0) r.scrollIntoView({ block: 'nearest' });
    holdBelow(true); // (after the scroll: the room is measured where the box now is)
  };
  input.addEventListener('change', () => { add(input.files); input.value = ''; showStart(); });
  // a file chosen while this script was still downloading (slow connection) is already in the input, and its
  // change event has passed: take it now instead of dropping it
  if (input.files && input.files.length) { add(input.files); input.value = ''; showStart(); }
  // a changed option also makes Start the main button again (the shown results are from the old settings)
  const opts = document.getElementById('options');
  if (opts) for (const ev of ['input', 'change']) opts.addEventListener(ev, () => { if (hasResults && !running) { hasResults = false; setReady(ready); } });
  // Ctrl+V / Cmd+V anywhere on the page adds files from the clipboard (a screenshot, or files copied in
  // a file manager). Plain text pastes are left alone, so typing in the option fields still works.
  let pasted = 0;
  document.addEventListener('paste', (e) => {
    const fl = [...((e.clipboardData && e.clipboardData.files) || [])];
    if (!fl.length) return;
    e.preventDefault();
    // clipboard images often all arrive as "image.png"; give each one its own name
    add(fl.map((f) => (!f.name || /^image\.(png|jpe?g|gif|webp|bmp)$/i.test(f.name)) ? new File([f], `pasted-${++pasted}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type }) : f));
    showStart();
  });
  // Files dropped anywhere on the page are taken, not only on the dashed box: otherwise the browser opens a
  // file dropped next to the box and the tool page is gone. Drags of text (into the Pages field) are left alone.
  const hasFiles = (e) => !!e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
  document.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); zone.classList.add('over'); });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) zone.classList.remove('over'); });
  document.addEventListener('drop', (e) => {
    zone.classList.remove('over');
    if (!hasFiles(e) && !(e.dataTransfer && e.dataTransfer.files.length)) return;
    e.preventDefault();
    add(e.dataTransfer.files); showStart();
  });
  return { get files() { return files; }, list, move };
}

// ---------- images and canvases ----------
export function loadImage(file) {
  return new Promise((resolve, reject) => {
    if (file.size === 0) { reject(new UserError(fmt(T.errEmpty, { file: file.name }))); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new UserError(fmt(T.errBadImage, { file: file.name }), 'image decode failed')); };
    img.src = url;
  });
}

// A canvas of w x h with a 2D context, or CanvasLimitError if the browser cannot make one that big.
// ctxOptions go to getContext (Compress PDF reads pixels back: willReadFrequently).
export function makeCanvas(w, h, ctxOptions) {
  checkCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', ctxOptions);
  if (!ctx || c.width !== w || c.height !== h) throw new CanvasLimitError(w, h);
  return [c, ctx];
}
export function freeCanvas(c) { if (c) { c.width = 0; c.height = 0; } }
// Lets go of a decoded picture when a tool is done with it, so its pixels (200 MB for a 50 MP photo) do not wait
// for the page's own clean-up of the element.
export function freeImage(img) { if (img) { img.onload = img.onerror = null; img.removeAttribute('src'); } }

// Resize Image's way of scaling a picture to tw x th, shared with Compress Image (target size): large reductions
// are done in halving steps, because a single big downscale in some browsers skips detail instead of averaging it
// (measured, research/resize-images-without-losing-quality). white: fill the final canvas white first (JPG has no
// transparency). ctxOptions go to getContext for every canvas made here. Returns the final canvas; the caller frees it.
export function resizeCanvas(img, tw, th, white, ctxOptions) {
  let src = img, sw = img.naturalWidth || img.width, sh = img.naturalHeight || img.height;
  while (sw / 2 >= tw && sh / 2 >= th) {
    const [step, sctx] = makeCanvas(Math.max(tw, Math.round(sw / 2)), Math.max(th, Math.round(sh / 2)), ctxOptions);
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(src, 0, 0, step.width, step.height);
    if (src !== img) freeCanvas(src);
    src = step; sw = step.width; sh = step.height;
  }
  try {
    const [c, ctx] = makeCanvas(tw, th, ctxOptions);
    ctx.imageSmoothingQuality = 'high';
    if (white) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, tw, th); }
    ctx.drawImage(src, 0, 0, tw, th);
    return c;
  } finally { if (src !== img) freeCanvas(src); }
}

// toBlob gives null when the canvas is over the browser's size or memory limit
export function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new CanvasLimitError(canvas.width, canvas.height))), type, quality));
}

// ---------- run ----------
// Progress is shown in two places: a bar with "12/300" that updates often but is hidden from screen readers
// (aria-hidden), and the status line (a live region) that only announces the start, about every 10 %, and the end.
let lastShown = 0, lastStep = 0;
export function progress(i, n) {
  if (n < 2) return;
  const now = performance.now();
  const box = document.getElementById('progress');
  if (box && (now - lastShown > 100 || i === n)) {
    lastShown = now;
    box.hidden = false;
    box.querySelector('progress').value = (i - 1) / n;
    box.querySelector('span').textContent = `${i}/${n}`;
  }
  const step = Math.floor(((i - 1) / n) * 10);
  if (step > lastStep) { lastStep = step; setStatus(`${T.working} ${step * 10}%`); }
}

// Focus moves to the status line before the Start button is disabled (otherwise focus falls to <body>),
// so keyboard and screen-reader users hear "Working…" then "Done." and the next Tab reaches the downloads.
// When the run ends, the results are scrolled into view (on a phone they are otherwise below the fold).
// fn gets note(text): things the user should know about a finished result (shown after "Done").
// autoSave: false for a tool whose result is shown on the page (HWP Viewer): its links are offered, none saved at once.
// next: off unless given; T.next of a page whose tools.mjs entry has `next` (build.mjs jsStrings): { label, links:
// [{ href, text }] }. After a run that made files (not after an error, or a run that ends with its own words and no
// file), one line under the results: "Next:" and plain links to those tools. A new run clears it with the results.
export async function run(fn, { autoSave = true, next = null } = {}) {
  const btn = document.getElementById('run');
  const status = document.getElementById('status');
  const output = document.getElementById('output');
  const box = document.getElementById('progress');
  if (!ready) { setStatus(pickNote ? `${T.startDisabled}\n${pickNote}` : T.startDisabled); return; } // Start pressed before choosing a file (or after every file was left out)
  holdBelow();
  clearOutput();
  hasResults = false;
  setStatus(T.working);
  lastShown = 0; lastStep = 0;
  status.focus();
  holdBelow();
  // What the task puts into the results while it runs (links made one by one, a ZIP link put in first) is shown with
  // the final status line, in the same task: drawn earlier, it was moved in view when the status line above it took its
  // longer text and the progress bar went (Split PDF 0.29, Fix MP3 Tag Encoding 0.32 at 360 px with reading held 700 ms;
  // improve/data/2026-12-12-cls-after-file). The progress bar and the status line say how far it has got meanwhile.
  output.classList.add('in-run');
  running = true;
  btn.disabled = true;
  const notes = [];
  const note = (m) => notes.push(m);
  try {
    const res = await fn(note);
    // from the second finished run on the page, "Done" says which run it is, so a run that gives the same result
    // still visibly ends with a new sentence (runs that ended in an error are not counted). A tool that gives the
    // original file back as it was returns { notChanged: true }: its line starts with "Not changed" instead.
    const same = !!(res && res.notChanged && T.notChanged);
    const nth = ++runs, done = same ? (nth > 1 ? fmt(T.notChangedAgain, { n: nth }) : T.notChanged) : nth > 1 ? fmt(T.doneAgain, { n: nth }) : T.done;
    const doneNotes = same ? (nth > 1 ? fmt(T.notChangedNotesAgain, { n: nth }) : T.notChangedNotes) : nth > 1 ? fmt(T.doneNotesAgain, { n: nth }) : T.doneNotes;
    // One result: the browser starts saving it at once (one click less); its link stays for saving it again.
    // Several results: only their ZIP is saved at once (one file, so browsers do not ask about a page saving
    // many files); every single file keeps its own link. No ZIP (too big, or its writer could not be loaded):
    // nothing is saved automatically and the note from zipAndDownload says to save the files one by one.
    const links = output.querySelectorAll('a.dl');
    const auto = !autoSave ? null : links.length === 1 ? links[0] : output.querySelector('a.dl[data-all]');
    hasResults = links.length > 0; // after an error Start stays the main button (try again)
    if (auto) auto.click();
    const saving = !auto ? '' : ' ' + (links.length === 1 ? fmt(T.autoSaved, { file: auto.getAttribute('download') }) : fmt(T.autoSavedZip, { file: auto.getAttribute('download'), n: links.length - 1 }));
    // a tool can end without a result and say so in its own words ({ say, kind }): set here, in the same frame as
    // everything else, not after run() (which now ends a frame later, see finally)
    if (res && res.say) setStatus(typeof res.say === 'function' ? res.say(nth) : res.say, res.kind || 'ok'); // say(n): its own words with the run number
    else if (!notes.length) setStatus(done + saving, 'ok');
    else {
      // Each note once in the results: the first three in the status line (a live region, so they are read out with
      // "Done"), the rest, and only the rest, in the list under the results that "(+N more, listed below)" points to.
      // Until 2026-12-16 the list held every note, so the first three were on the page twice (WhatsApp Chat to Excel,
      // four notes: most of a 360 px screen). The same sentence given twice is said once.
      const said = [...new Set(notes)];
      // Two notes or more: one line each (setStatus); until 2026-12-16 they ran on as one paragraph, more than ten lines at
      // 360 px. One note: "Done. Please note:" and one sentence, nothing to split; the line stays text only (no element in
      // it, as tests/e2e.cjs asserts for Compress Image's target notes).
      const parts = [doneNotes, ...said.slice(0, 3), ...(said.length > 3 ? [fmt(T.moreNotes, { n: said.length - 3 })] : []), ...(saving ? [saving.slice(1)] : [])];
      setStatus(said.length > 1 ? parts : parts.join(' '), 'ok notes');
      if (said.length > 3) output.append(el('ul', { class: 'notes' }, ...said.slice(3).map((m) => el('li', {}, m))));
    }
    // last in the results, so the Tab order is the downloads, then these links; a plain list of links (no live region)
    if (next && next.links && next.links.length && hasResults) output.append(el('div', { class: 'nx-line' }, el('span', {}, next.label), el('ul', { role: 'list' }, ...next.links.map((l) => el('li', {}, el('a', { href: l.href }, l.text))))));
  } catch (e) {
    const u = explain(e);
    if (u.detail || !(e instanceof UserError)) console.warn(e);
    // a task that stopped part way may have left a ZIP of what was finished (PDF to Images over its memory
    // budget): it is saved at once like a finished one, and the status says so after the reason it stopped
    const zip = output.querySelector('a.dl[data-all]');
    if (zip) zip.click();
    const saving = zip ? ' ' + fmt(T.autoSavedZip, { file: zip.getAttribute('download'), n: output.querySelectorAll('a.dl').length - 1 }) : '';
    const msg = `${T.error} ${u.message}`;
    setStatus((notes.length ? `${msg} ${[...new Set(notes)].join(' ')}` : msg) + saving, 'err');
    if (u.link) output.append(el('p', { class: 'err-link' }, el('a', { href: u.link.href }, u.link.text)));
    if (u.detail) output.append(el('details', { class: 'tech' }, el('summary', {}, T.details), el('code', {}, u.detail)));
  } finally {
    running = false;
    output.classList.remove('in-run');
    releaseHoldOnInput();
    if (box) box.hidden = true;
    setReady(ready);
    status.focus({ preventScroll: true });
    // The longer line and the results are drawn first, then scrolled into view in a later frame: done in the same
    // frame, the text below the tool, which was out of view, counted as moved within the view (layout shift 0.10 on
    // a 360 px phone when Compress Image added a note after a run of a few seconds, 2026-11-30). A hidden tab draws
    // no frames, so a timer goes on without one.
    await new Promise((go) => { requestAnimationFrame(() => setTimeout(go)); setTimeout(go, 100); });
    (output.firstElementChild ? output : status).scrollIntoView({ block: 'nearest' });
  }
}
