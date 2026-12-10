// Hostile seed of webarchive-viewer (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { te, cat, be32 } from './common.mjs';
import { pageCode, workerJob } from './limits.mjs';
import { pageNotes } from '../../src/webarchive/notes.js';
import { READ_LIMITS as R } from '../../src/webarchive/read.js';
import { LIMITS as P } from '../../src/webarchive/plist.js';
// Webarchive (Safari): a binary property list (bplist00) whose page (WebMainResource's WebResourceData) is the body,
// with one picture beside it; objects in order, 2-byte references, 4-byte offsets
export function webarchive(body) {
  const objs = [];
  const add = (b) => objs.push(b instanceof Uint8Array ? b : Uint8Array.from(b)) - 1;
  const str = (t) => { const b = te.encode(t); return add(b.length < 15 ? cat([0x50 | b.length], b) : cat([0x5f, 0x10, b.length], b)); };
  const data = (b) => add(cat([0x4f, 0x12], be32(b.length), b));
  const dict = (pairs) => add(cat([0xd0 | pairs.length], ...pairs.map((p) => [p[0] >> 8, p[0] & 255]), ...pairs.map((p) => [p[1] >> 8, p[1] & 255])));
  const K = { url: str('WebResourceURL'), data: str('WebResourceData'), mime: str('WebResourceMIMEType'), enc: str('WebResourceTextEncodingName') };
  const main = dict([[K.url, str('https://example.test/p.html')], [K.data, data(body)], [K.mime, str('text/html')], [K.enc, str('UTF-8')]]);
  const pic = dict([[K.url, str('https://example.test/a.png')], [K.data, data([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])], [K.mime, str('image/png')]]);
  const subs = add(cat([0xa1], [pic >> 8, pic & 255]));
  const top = dict([[str('WebMainResource'), main], [str('WebSubresources'), subs]]);
  const offs = []; let at = 8;
  for (const o of objs) { offs.push(at); at += o.length; }
  const trailer = new Uint8Array(32); trailer[6] = 4; trailer[7] = 2;
  const dv = new DataView(trailer.buffer); dv.setBigUint64(8, BigInt(objs.length)); dv.setBigUint64(16, BigInt(top)); dv.setBigUint64(24, BigInt(at));
  return cat('bplist00', ...objs, ...offs.map(be32), trailer);
}
// MHTML (RFC 2557): a multipart/related message whose page part (8bit) is the body, with one picture part
export function mht(body) {
  return cat('MIME-Version: 1.0\r\nContent-Type: multipart/related; boundary="b"; type="text/html"\r\n\r\n--b\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\nContent-Location: https://example.test/p.html\r\n\r\n',
    body, '\r\n--b\r\nContent-Type: image/png\r\nContent-Location: https://example.test/a.png\r\n\r\n\x89PNG\r\n--b--\r\n');
}

// ---------- over the limits of src/webarchive (tests/hostile.mjs over) ----------
// an XML property list: a web archive whose page dictionary has the keys given after its page
const xml = (inner) => te.encode(`<?xml version="1.0" encoding="UTF-8"?><plist version="1.0">${inner}</plist>`);
const res = (url) => `<dict><key>WebResourceURL</key><string>${url}</string><key>WebResourceMIMEType</key><string>text/html</string><key>WebResourceData</key><data>PHA+YTwvcD4=</data></dict>`;
const archive = (more = '') => `<dict><key>WebMainResource</key>${res('https://a.test/')}${more}</dict>`;
// frames inside frames, n deep
const frames = (n) => { let s = archive(); for (let i = 0; i < n; i++) s = archive(`<key>WebSubframeArchives</key><array>${s}</array>`); return s; };
// the page's sentence for a refusal (src/tools/webarchive-viewer.js sentence(), run as the page has it) and its note of
// an archive's notice alone (the page's notesOf, with src/webarchive/notes.js pageNotes, on the main page of an archive that counted nothing)
const page = () => pageCode('webarchive-viewer', ['QUIET', 'LIMIT_WHAT', 'limitSize', 'sentence', 'notesOf'], { pageNotes });
const refused = async (o) => { const e = o.value && o.value.error; return e ? (await page()).sentence(e, 'a.webarchive') : null; };
const nothing = new Proxy({}, { get: (_, k) => (k === 'picturesNotShownKinds' ? [] : 0) });
const noted = (code) => async (o) => { const n = o.value && !o.value.error && (o.value.notices || []).find((x) => x.code === code); if (!n) return null; return (await page()).notesOf({ counts: nothing, blocked: nothing, frame: 0 }, [n]).map((x) => x.text).join(' ') || null; };
const limit = { code: 'limit' };
export const over = {
  limits: ['src/webarchive/read.js#READ_LIMITS', 'src/webarchive/plist.js#LIMITS'],
  // the worker's check of the file's size before it reads it (src/webarchive-worker.js open), said by the page (sentence)
  sizeFirst: { 'READ_LIMITS.size': { what: 'this tool reads in a browser tab', name: 'a.webarchive', check: async (file) => { const r = await workerJob('src/webarchive-worker.js', { type: 'open', file, labels: {} }); return r.error ? (await page()).sentence(r.error, 'a.webarchive') : null; } } },
  cases: {
    'READ_LIMITS.size': 'skip: more than 100 MB of input would be needed (1 GiB); the page refuses a file over it from its size before reading it',
    'READ_LIMITS.resources': { ...limit, what: 'more files than', make: () => xml(archive(`<key>WebSubresources</key><array>${Array.from({ length: R.resources }, (_, i) => res('https://a.test/' + i)).join('')}</array>`)), says: refused },
    // the page's note (src/webarchive/notes.js), from the archive's notice
    // (two chains of frames one level too deep, counted; under: one chain as deep as the limit)
    'READ_LIMITS.frameDepth': { cut: true, what: 'Frames inside frames', count: 2, make: () => xml(archive(`<key>WebSubframeArchives</key><array>${frames(R.frameDepth)}${frames(R.frameDepth)}</array>`)), under: () => xml(frames(R.frameDepth)),
      says: noted('frames-too-deep') },
    // a binary property list whose trailer counts one object more than are read
    'LIMITS.objects': { ...limit, what: 'more entries in its property list than', make: () => { const t = new Uint8Array(32); t[6] = 1; t[7] = 1; t.set(be32(P.objects + 1), 12); t[31] = 8; return cat('bplist00', [0x08], t); }, says: refused },
    'LIMITS.depth': { ...limit, what: 'more levels of nesting than', make: () => xml('<array>'.repeat(P.depth + 2) + '</array>'.repeat(P.depth + 2)), says: refused },
    'LIMITS.xmlTokens': { ...limit, what: 'more XML tokens in its property list than', make: () => xml('<array>' + '<true/>'.repeat(P.xmlTokens) + '</array>'), says: refused },
  },
};
