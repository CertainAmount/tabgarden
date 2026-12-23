// Webarchive Viewer: reads the chosen file off the page's main thread. A module worker; the page stops it when a job
// takes longer than its time limit or the worker fails, and starts a new one for the next file
// (src/tools/webarchive-viewer.js).
//
// Everything the page shows comes from here as short text and numbers, the saved page only as safeHtml's output
// prepared for the sandboxed frame (src/webarchive/page.js), and the fonts of the page as bytes for the frame's FontFace.
// Nothing is fetched: the readers have no network code, and what the page names outside the archive is left out.
//
// Jobs ({ id, job }):
//   open  { file }  -> { kind, files: [...], frames: [...], notices, page }    page: the first frame (the saved page)
//   page  { frame } -> { page }                                               another frame of the same archive
//   blobs { list }  -> { blobs: [Blob], names, same }                         files as stored, for saving: a file whose bytes
//                      are those of an earlier file in the list is given once (same: how many were left out so)
// While a job runs the worker posts { progress: { phase, bytes, total, files, objects } } (at most every 200 ms), so the
// page can show how far it is and keeps its time limit from running out on a long but moving job.
import { openArchive, saveList } from './webarchive/read.js';
import { isRisky } from './mail/names.js';
import { makePage, kindOf, indexOf, QUIRKS_CSS } from './webarchive/page.js';
import { nameOf, uniqueNames } from './webarchive/names.js';
import { forFrame, cleanLine } from './mail-view.js';

export const MAX_FILE = 1024 * 1024 * 1024; // bytes of one archive read in a tab
// bytes saved in one ZIP or one go: the same as the largest archive read. A list is also refused when it adds up to more
// than the archive file (read.js saveList: only entries whose stored ranges were made to overlap do that)
export const MAX_SAVE = MAX_FILE;
// bytes of fonts written into one saved HTML copy (as base64, a third more): fonts after this stay out of the copy
export const MAX_SAVED_FONTS = 32 * 1024 * 1024;
let lastTell = 0;
function tell(p, force = false) { const t = Date.now(); if (force || t - lastTell >= 200) { lastTell = t; self.postMessage({ progress: p }); } }
let archive = null, index = null, names = [], archiveSize = 0;

const err = (code, extra = {}) => ({ error: { code, ...extra } });

// the policy of a saved copy: nothing loads, pictures and fonts are written into it
const SAVED_POLICY = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; font-src data:">';
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function base64(b) {
  const parts = [];
  for (let i = 0; i < b.length; i += 3 * 8192) {
    const e = Math.min(b.length, i + 3 * 8192), s = [];
    for (let j = i; j < e; j += 3) {
      const n = (b[j] << 16) | ((j + 1 < e ? b[j + 1] : 0) << 8) | (j + 2 < e ? b[j + 2] : 0);
      s.push(B64[n >> 18] + B64[(n >> 12) & 63] + (j + 1 < e ? B64[(n >> 6) & 63] : '=') + (j + 2 < e ? B64[n & 63] : '='));
    }
    parts.push(s.join(''));
  }
  return parts.join('');
}
// a descriptor of a font, written into the saved copy only when it is made of the characters such values use
const SAFE_DESCRIPTOR = /^[A-Za-z0-9 ,.%+?\-]{0,200}$/;
const CSS_NAME = { weight: 'font-weight', style: 'font-style', stretch: 'font-stretch', unicodeRange: 'unicode-range', display: 'font-display' };
// Every value written into the saved copy's style sheet is checked against a list of the characters it may hold, never
// cleaned of a few known bad ones (review 2026-12-03: a form feed, which CSS counts as a line end, got past such a
// cleaning): family names letters, digits, spaces and - _ . only (page.js FAMILY; a name with anything else is not used
// at all), descriptors SAFE_DESCRIPTOR, the format one of three words. Fonts whose bytes were written already are not
// written again under another name past MAX_SAVED_FONTS.
const FONT_KIND = { wOF2: 'woff2', wOFF: 'woff', OTTO: 'otf' }; // by a font file's first four bytes
const FAMILY_OK = /^[\p{L}\p{N} _.\-]{1,200}$/u;
function fontRules(fonts) {
  let bytes = 0, left = 0;
  const css = [];
  for (const f of fonts) {
    if (!FAMILY_OK.test(f.family)) { left++; continue; }
    if (bytes + f.data.length > MAX_SAVED_FONTS) { left++; continue; }
    bytes += f.data.length;
    let d = '';
    for (const [k, v] of Object.entries(f.descriptors)) if (CSS_NAME[k] && SAFE_DESCRIPTOR.test(v)) d += `;${CSS_NAME[k]}:${v}`;
    css.push(`@font-face{font-family:"${f.family}";src:url(data:font/${FONT_KIND[String.fromCharCode(...f.data.subarray(0, 4))] || 'ttf'};base64,${base64(f.data)})${d}}`);
  }
  return { css: css.join(''), left };
}
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const rootTag = (name, attrs) => `<${name}${Object.entries(attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join('')}>`;

function present(frameNo, labels) {
  tell({ phase: 'page' }, true);
  const p = makePage(archive, frameNo, { index, labels, onProgress: (tokens) => tell({ phase: 'page', tokens }) });
  if (p.error) return { error: p.error.code === 'limit' && p.error.limit === 'memory' ? { code: 'memory', why: p.error.why || '' } : p.error }; // (a limit with its value: the page's sentence() names it)
  const doc = forFrame(p.html);
  // one copy of each font file however many names use it (the same buffer twice in a message is sent once)
  const buffers = new Map();
  const fonts = p.fonts.map((f) => { if (!buffers.has(f.n)) buffers.set(f.n, f.data.slice().buffer); return { family: f.family, descriptors: f.descriptors, data: buffers.get(f.n) }; });
  const title = cleanLine(p.title, 300);
  const b = p.view.blocked;
  const fr = fontRules(p.fonts);
  // what the frame gets besides the page's own sheets: the same rules, in the same order, go into the saved copy
  const ours = [p.quirks ? QUIRKS_CSS : '', p.css].filter(Boolean);
  // the saved copy in two parts: the page puts its list of what is not shown between them (src/tools/webarchive-viewer.js)
  const saved = [`<!DOCTYPE html>\n${rootTag('html', p.root.html)}<head><meta charset="utf-8">${SAVED_POLICY}<title>${esc(title)}</title><style>${ours.join('')}</style>${fr.css ? `<style>${fr.css}</style>` : ''}</head>${rootTag('body', p.root.body)}\n`,
    // (no line end before or after the two end tags: the parser puts it into whatever the page left open, a <pre> for one)
    `${p.copy || p.html}</body></html>`];
  return {
    page: {
      frame: frameNo, title, quirks: p.quirks, html: doc.html, css: [...ours, ...doc.css], root: p.root, fonts,
      counts: p.counts,
      blocked: { external: b.external, cssImports: b.cssImports, scripts: b.scripts, handlers: b.handlers, frames: b.frames, forms: b.forms, links: b.links, refresh: b.refresh, positions: b.positions, deep: b.deep, picturesOverLimit: b.picturesOverLimit, styleRules: b.styleRules },
      truncated: !!p.view.truncated || p.cut, scriptMade: p.scriptMade,
      charset: p.charset, guessed: p.guessed,
      saved, savedFontsLeft: fr.left,
      uses: [...p.uses],
    },
  };
}

async function open(file, labels) {
  archive = null; index = null; names = [];
  if (!file || !file.size) return err('empty');
  if (file.size > MAX_FILE) return err('big', { max: MAX_FILE });
  // read in pieces, so the page hears how far the reading is
  const bytes = new Uint8Array(file.size);
  const STEP = 8 * 1024 * 1024;
  for (let off = 0; off < file.size; off += STEP) {
    bytes.set(new Uint8Array(await file.slice(off, Math.min(file.size, off + STEP)).arrayBuffer()), off);
    tell({ phase: 'read', bytes: Math.min(file.size, off + STEP), total: file.size }, off === 0);
  }
  const a = openArchive(bytes, {}, (q) => tell({ phase: 'parse', ...q }));
  archiveSize = bytes.length;
  if (a.error) return { error: a.error };
  archive = a; index = indexOf(a);
  names = uniqueNames(a.files.map((r) => nameOf(r.url, r.mime, `file-${r.n + 1}`)));
  const files = a.files.map((r, k) => ({ n: r.n, name: names[k], url: cleanLine(r.url || (r.cid ? 'cid:' + r.cid : ''), 2048), type: cleanLine(r.mime || '', 120), size: r.data.length, kind: kindOf(r), frame: r.frame, role: r.role, same: r.same,
    // a page, an SVG or a script saved as stored runs its scripts when opened on a device (Email File Viewer's rule for attachments)
    risky: kindOf(r) === 'page' || kindOf(r) === 'script' || /svg|xml|html/i.test(r.mime) || isRisky(names[k], null, r.mime) }));
  const frames = a.frames.map((f) => ({ n: f.n, parent: f.parent, depth: f.depth, name: cleanLine(f.name, 200), url: cleanLine(f.main.url, 2048) }));
  const first = present(0, labels);
  if (first.error) return first;
  return { kind: a.kind, files, frames, notices: a.notices, page: first.page };
}

function blobs(list) {
  if (!archive) return err('no-archive');
  const s = saveList(archive.files, list, MAX_SAVE, archiveSize);
  if (s.error) return s;
  return { blobs: s.keep.map((n) => new Blob([archive.files[n].data], { type: 'application/octet-stream' })), names: s.keep.map((n) => names[n]), same: s.same, total: s.total };
}

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  try {
    let out;
    if (job.type === 'open') out = await open(job.file, job.labels);
    else if (job.type === 'page') out = archive ? present(job.frame, job.labels) : err('no-archive');
    else if (job.type === 'blobs') out = blobs(job.list);
    else out = err('bad-job');
    const transfer = out.page ? [...new Set(out.page.fonts.map((f) => f.data))] : [];
    self.postMessage({ id, ...out }, transfer);
  } catch (x) {
    const memory = x instanceof RangeError || /memory|allocation|Array buffer/i.test(String(x && x.message));
    self.postMessage({ id, error: { code: memory ? 'memory' : 'failed', why: String(x && x.message || x).slice(0, 300) } });
  }
};
