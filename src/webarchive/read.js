// Reading a saved web page: a .webarchive (Safari, WebKit) or an .mht / .mhtml file (MIME HTML, RFC 2557). No DOM and no
// network; the same code runs in browsers and in Node (tests/webarchive.mjs).
//
// .webarchive: a property list (src/webarchive/plist.js) with no published specification. The keys read here are the
// ones WebKit writes, seen in files made by WebKit on macOS 26 (research/webarchive-viewer/): the top dictionary has
//   WebMainResource      the page: a resource dictionary
//   WebSubresources      an array of resource dictionaries (pictures, style sheets, scripts, fonts ...)
//   WebSubframeArchives  an array of archives of the same shape, one per frame of the page (frames of frames nest)
// and a resource dictionary has WebResourceURL, WebResourceData, WebResourceMIMEType, WebResourceTextEncodingName,
// WebResourceFrameName and WebResourceResponse (an archived URL response, not read).
// .mht: a MIME message (RFC 2557 section 4: a multipart/related whose first part, or the one its start parameter names,
// is the page; the other parts carry Content-Location or Content-ID), read with the mail engine of Email File Viewer
// (src/mail/, unchanged).

import { plistKind, readPlist, PlistError } from './plist.js';
import { parseTree, detectFormat, EML_LIMITS, MailError } from '../mail/mime.js';
import { parseIdList } from '../mail/header.js';

export const READ_LIMITS = {
  size: 1024 * 1024 * 1024, // bytes of a file read whole
  resources: 20000, // files inside one archive, frames included
  frameDepth: 16, // frames inside frames
};

export class ArchiveError extends Error {
  constructor(code, detail = {}) { super(code); this.code = code; this.detail = detail; }
}

const str = (v) => (typeof v === 'string' ? v : '');

/** 'webarchive' | 'mht' | null, from the first bytes. */
export function archiveKind(b) {
  const p = plistKind(b);
  if (p) return 'webarchive';
  const f = detectFormat(b.subarray(0, 4096));
  return f === 'eml' ? 'mht' : null;
}

/**
 * Read an archive. Returns
 *   { kind, frames: [{ n, parent, depth, name, main, resources }], files: [resource], notices: [{ code, ... }] }
 * where a resource is { n, url, mime, encoding, frameName, data: Uint8Array, frame, role: 'page' | 'frame' | 'file' },
 * files lists every resource once in the order of the archive (the page first), and frames[0] is the page.
 * Or { error: { code } }: empty, not-archive, plist (a property list that is not a web archive), damaged, limit, loop.
 */
export function openArchive(bytes, limits = {}, onProgress = null) {
  const L = { ...READ_LIMITS, ...limits, onProgress };
  try {
    if (!bytes || !bytes.length) return { error: { code: 'empty' } };
    if (bytes.length > L.size) return { error: { code: 'big', max: L.size } };
    const kind = archiveKind(bytes);
    if (kind === 'webarchive') return readWebarchive(bytes, L);
    if (kind === 'mht') return readMht(bytes, L);
    return { error: { code: 'not-archive' } };
  } catch (e) {
    if (e instanceof ArchiveError) return { error: { code: e.code, ...e.detail } };
    if (e instanceof PlistError) return { error: { code: e.code === 'limit' || e.code === 'loop' ? e.code : 'damaged', why: e.message, ...(e.code === 'limit' ? e.detail : {}) } };
    // the MIME reader's own limits (parts, nesting) are limits here too, with their values
    if (e instanceof MailError) return { error: e.code === 'limit' ? { code: 'limit', limit: e.detail.limit, max: e.detail.max } : { code: 'damaged', why: String(e.code) } };
    if (e instanceof RangeError) return { error: { code: 'memory', why: String(e.message).slice(0, 200) } };
    return { error: { code: 'damaged', why: String(e && e.message || e).slice(0, 200) } };
  }
}

// ---------- .webarchive ----------

function readWebarchive(bytes, L) {
  const top = readPlist(bytes, L.onProgress ? { onObjects: (n) => L.onProgress({ objects: n }) } : {});
  if (!(top instanceof Map)) throw new ArchiveError('plist', { why: 'the top value is not a dictionary' });
  if (!(top.get('WebMainResource') instanceof Map)) {
    // a property list, but not a web archive: say which keys it has (a few), so the sentence can name the kind
    throw new ArchiveError('plist', { keys: [...top.keys()].slice(0, 5).map((k) => String(k).slice(0, 60)) });
  }
  const out = { kind: 'webarchive', frames: [], files: [], notices: [] };
  const notes = new Map();
  const note = (code) => notes.set(code, (notes.get(code) || 0) + 1);
  const resource = (d, frame, role) => {
    if (!(d instanceof Map)) { note('resource-not-read'); return null; }
    // one resource dictionary named again (shared objects of the property list): read once
    if (seenRes.has(d)) { note('resource-repeated'); return null; }
    seenRes.add(d);
    const data = d.get('WebResourceData');
    if (!(data instanceof Uint8Array)) { note('resource-without-data'); return null; }
    if (out.files.length >= L.resources) throw new ArchiveError('limit', { limit: 'resources', max: L.resources });
    const r = {
      n: out.files.length, url: str(d.get('WebResourceURL')), mime: str(d.get('WebResourceMIMEType')).toLowerCase().trim(),
      encoding: str(d.get('WebResourceTextEncodingName')), frameName: str(d.get('WebResourceFrameName')), data, frame, role,
    };
    out.files.push(r);
    if (L.onProgress && out.files.length % 1000 === 0) L.onProgress({ files: out.files.length });
    return r;
  };
  const seenRes = new Set();
  // frames in document order, depth first; a frame dictionary that appears twice is read once (shared objects)
  const seen = new Set();
  const walk = (a, parent, depth) => {
    if (depth > L.frameDepth) { note('frames-too-deep'); return; }
    if (seen.has(a)) { note('frame-repeated'); return; }
    seen.add(a);
    const n = out.frames.length;
    const main = resource(a.get('WebMainResource'), n, n === 0 ? 'page' : 'frame');
    if (!main) { if (n === 0) throw new ArchiveError('damaged', { why: 'the page has no data' }); return; }
    const f = { n, parent, depth, name: main.frameName, main, resources: [] };
    out.frames.push(f);
    const subs = a.get('WebSubresources');
    if (subs != null && !Array.isArray(subs)) note('resource-not-read');
    for (const s of Array.isArray(subs) ? subs : []) { const r = resource(s, n, 'file'); if (r) f.resources.push(r); }
    const kids = a.get('WebSubframeArchives');
    if (kids != null && !Array.isArray(kids)) note('frame-not-read');
    for (const k of Array.isArray(kids) ? kids : []) {
      if (k instanceof Map && k.get('WebMainResource') instanceof Map) walk(k, n, depth + 1);
      else note('frame-not-read');
    }
  };
  walk(top, -1, 0);
  for (const [code, count] of notes) out.notices.push({ code, count, ...(code === 'frames-too-deep' ? { max: L.frameDepth } : {}) }); // (a limit is said with its value)
  markSame(out);
  return out;
}

// ---------- .mht / .mhtml ----------

function readMht(bytes, L) {
  const { root, notices } = parseTree(bytes, { limits: { size: L.size, parts: Math.min(EML_LIMITS.parts * 2, L.resources + 10) } });
  if (!root.headers.fields.length) return { error: { code: 'not-archive' } };
  const out = { kind: 'mht', frames: [], files: [], notices: [] };
  for (const n of notices) if (['boundary-not-found', 'missing-close-boundary', 'multipart-without-boundary', 'bad-content-type', 'unknown-transfer-encoding'].includes(n.code)) { out.notices.push({ code: 'mime-broken', count: 1 }); break; }
  // the related part: the top node, or the first multipart/related inside a multipart/mixed or alternative
  let rel = root;
  for (let k = 0; k < 4 && rel.children && rel.type !== 'multipart/related'; k++) rel = rel.children.find((c) => c.children) || rel.children[0];
  const leaves = [];
  const collect = (n) => { if (n.children) for (const c of n.children) collect(c); else leaves.push(n); };
  let first;
  if (rel.children) {
    const start = rel.params && rel.params.start ? parseIdList(rel.params.start)[0] : null;
    first = (start && rel.children.find((c) => c.cid === start)) || rel.children[0];
    collect(rel);
    // the page first, the other parts in their order
    leaves.sort((a, b) => (a === first ? -1 : b === first ? 1 : 0));
    if (first && first.children) { first = leaves[0]; }
  } else { first = root; leaves.push(root); }
  if (!first || !/^(text\/html|application\/xhtml\+xml)$/.test(first.type)) return { error: { code: 'not-archive', why: 'the first part is not HTML' } };
  if (leaves.length > L.resources) throw new ArchiveError('limit', { limit: 'resources', max: L.resources });
  // Chromium writes the address of the page in Snapshot-Content-Location as well as in the part's Content-Location
  const snap = root.headers.get('snapshot-content-location');
  for (const n of leaves) {
    const page = n === first;
    const html = /^(text\/html|application\/xhtml\+xml)$/.test(n.type);
    out.files.push({
      n: out.files.length, url: n.location || (page && snap ? snap.replace(/\s+/g, '') : ''), cid: n.cid || '', mime: n.type, encoding: (n.params && n.params.charset) || '',
      frameName: '', data: n.bytes || new Uint8Array(0), frame: 0, role: page ? 'page' : html ? 'frame' : 'file',
    });
  }
  // HTML parts other than the page are the page's frames (Chromium writes each frame of the page as one); they share the parts
  const files = out.files;
  out.frames.push({ n: 0, parent: -1, depth: 0, name: '', main: files[0], resources: files.filter((f) => f.role === 'file') });
  for (const f of files) if (f.role === 'frame') { f.frame = out.frames.length; out.frames.push({ n: out.frames.length, parent: 0, depth: 1, name: '', main: f, resources: out.frames[0].resources }); }
  markSame(out);
  return out;
}

/**
 * Files whose bytes are the very bytes of an earlier file (the property list names one data object from several
 * resources): same = the earlier file's number, else -1. Kept in the list (each address is looked up), saved once.
 * A property list stores a data object once however often it is named, so without this a small file could ask for its
 * bytes thousands of times over (review 2026-12-03: 103,700 B made a ZIP of 102,525,920 B).
 */
const bufferIds = new WeakMap();
let nextBuffer = 0;
export function dataKey(b) {
  let id = bufferIds.get(b.buffer);
  if (id === undefined) bufferIds.set(b.buffer, (id = ++nextBuffer));
  return id + ':' + b.byteOffset + ':' + b.length;
}
function markSame(out) {
  const first = new Map();
  let same = 0;
  for (const r of out.files) {
    const k = dataKey(r.data);
    if (first.has(k) && r.data.length) { r.same = first.get(k); same++; } else { r.same = -1; first.set(k, r.n); }
  }
  if (same && !out.notices.some((x) => x.code === 'same-data')) out.notices.push({ code: 'same-data', count: same });
  const over = overlapping(out.files.filter((r) => r.same === -1).map((r) => r.data));
  if (over) out.notices.push({ code: 'overlap-data', count: over });
}
/**
 * How many of these byte ranges start inside an earlier one of the same buffer without being it: data objects of a
 * property list whose offsets point into each other. WebKit, plistlib and plutil write each object once, after the
 * last (the files of research/webarchive-viewer/samples and make_cases.py have none), so only a made file does this,
 * and then its entries can name far more bytes than the file holds (review 2026-12-03: 300 objects of 300,000 B in a
 * 306,750 B file). Sorted once: n log n.
 */
export function overlapping(ranges) {
  const rs = ranges.filter((b) => b.length).map((b) => [bufferIds.get(b.buffer) || 0, b.byteOffset, b.byteOffset + b.length]).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  let n = 0, buf = -1, end = -1;
  for (const [id, a, z] of rs) {
    if (id !== buf) { buf = id; end = z; continue; }
    if (a < end) n++;
    if (z > end) end = z;
  }
  return n;
}

// The files to save: each stored byte run once (a file with the bytes of an earlier one in the list is left out and
// counted), their sum checked before any Blob is made. In a file written by WebKit, plistlib or a MIME writer the data
// of the entries do not overlap, so they add up to no more than the archive itself (size); entries whose ranges were
// made to overlap can add up to far more, and a list over size (or over max) is refused with both numbers.
export function saveList(files, list, max, size = Infinity) {
  const seen = new Set(), keep = [];
  let total = 0, same = 0;
  for (const n of list) {
    const r = files[n];
    if (!r) continue;
    const k = dataKey(r.data);
    if (seen.has(k) && r.data.length) { same++; continue; }
    seen.add(k); keep.push(n); total += r.data.length;
  }
  if (total > size) return { error: { code: 'save-overlap', total, size, overlapping: overlapping(keep.map((n) => files[n].data)) } };
  return total > max ? { error: { code: 'save-big', total, max } } : { keep, same, total };
}
