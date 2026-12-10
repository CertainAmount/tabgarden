// Hostile seed of bookmarks-to-csv (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { te, cat, le32 } from './common.mjs';
import { toolString } from './limits.mjs';
import { LIMITS } from '../../src/bookmarks/index.js';
import { FX_LIMITS } from '../../src/bookmarks-firefox.js';
// (mozLz40\0, the unpacked size, then a token of 15 literals and the rest of the length in bytes of 255: the last step of
// an LZ4 block has literals only)
export function mozlz4(body) {
  const parts = []; for (let i = 0; i < body.length; i += 8192) parts.push(String.fromCharCode(...body.subarray(i, i + 8192)));
  const json = te.encode(JSON.stringify({ type: 'text/x-moz-place-container', root: 'placesRoot', children: [{ type: 'text/x-moz-place-container', root: 'bookmarksMenuFolder', title: 'menu', children: [{ type: 'text/x-moz-place', title: parts.join(''), uri: 'https://example.com/' }] }] }));
  const len = [];
  if (json.length >= 15) { let n = json.length - 15; for (; n >= 255; n -= 255) len.push(255); len.push(n); }
  return cat('mozLz40\0', le32(json.length), [json.length >= 15 ? 0xf0 : json.length << 4], len, json);
}
// (2026-12-09) the .html export: the body as the address of a bookmark and as its description (<DD>, which is trimmed),
// < written &lt; and " written &quot; (the rest as it is, its bytes read as Latin-1), so the white space runs and the
// unclosed < of the shared inputs reach the address's and the description's trimming and the reading of the tags
export function html(body) {
  const parts = []; for (let i = 0; i < body.length; i += 8192) parts.push(String.fromCharCode(...body.subarray(i, i + 8192)));
  const t = parts.join('').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  return te.encode(`<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n<DT><A HREF="https://example.com/${t}" ADD_DATE="1700000000">Example</A>\n<DD>${t}\n</DL><p>\n`);
}

// ---------- over the limits of the .html reader (src/bookmarks/index.js) and the Firefox reader (src/bookmarks-firefox.js) ----------
const MiB = 1048576;
// the page's sentence (src/tools/bookmarks-to-csv.js refusal(): the code's string, sizes in MiB rounded up)
const KEY = { 'too-large': 'bmBig', 'too-deep': 'bmDeep', 'too-many-bookmarks': 'bmMany', 'too-many-folders': 'bmMany', 'too-many-tabs': 'bmManyTabs', 'jsonlz4-too-large': 'bmLz4Big' };
const refused = (o) => { if (!o.refused || !o.error || !KEY[o.error.code]) return null; const e = o.error, mib = (n) => Math.ceil(n / MiB); return toolString('bookmarks-to-csv', KEY[e.code], { file: 'a.html', mib: LIMITS.bytes / MiB, limit: e.limit ? mib(e.limit) : '', declared: e.declared ? mib(e.declared) : '' }); };
const page = (inside) => te.encode(`<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n${inside}</DL><p>\n`);
// a Firefox bookmark backup (.json) whose root holds the children given (JSON text)
const backup = (children) => te.encode(`{"type":"text/x-moz-place-container","root":"placesRoot","children":[${children}]}`);
const many = (n, x) => new Array(n).fill(x).join(',');
export const over = {
  limits: ['src/bookmarks/index.js#LIMITS', 'src/bookmarks-firefox.js#FX_LIMITS'],
  cases: {
    'LIMITS.bytes': { what: 'is larger than the', code: 'too-large', make: () => { const b = new Uint8Array(LIMITS.bytes + 1).fill(32); b.set(page('<DT><A HREF="https://example.com/">a</A>\n')); return b; }, says: refused },
    'LIMITS.depth': { what: 'folders nested more than', code: 'too-deep', make: () => page('<DT><H3>f</H3>\n<DL><p>\n'.repeat(LIMITS.depth + 1) + '<DT><A HREF="a">a</A>\n'), says: refused },
    'LIMITS.bookmarks': { what: 'bookmarks or', code: 'too-many-bookmarks', make: () => page('<DT><A HREF="a">a</A>\n'.repeat(LIMITS.bookmarks + 1)), says: refused },
    'LIMITS.folders': { what: `or ${LIMITS.folders.toLocaleString('en-US')} folders`, code: 'too-many-folders', make: () => page('<DT><H3>f</H3>\n<DL><p>\n</DL><p>\n'.repeat(LIMITS.folders + 1)), says: refused },
    // a .jsonlz4 whose header says it unpacks to more than the limit: refused before anything is unpacked
    'FX_LIMITS.unpacked': { what: 'Firefox backup or session data', code: 'jsonlz4-too-large', make: () => cat('mozLz40\0', le32(FX_LIMITS.unpacked + 1), [0x10, 0x7b]), says: refused },
    'FX_LIMITS.depth': { what: 'folders nested more than', code: 'too-deep', make: () => backup('{"typeCode":2,"children":['.repeat(FX_LIMITS.depth + 1) + ']}'.repeat(FX_LIMITS.depth + 1)), says: refused },
    'FX_LIMITS.bookmarks': { what: 'bookmarks or', code: 'too-many-bookmarks', make: () => backup(many(FX_LIMITS.bookmarks + 1, '{"typeCode":1}')), says: refused },
    'FX_LIMITS.folders': { what: `or ${FX_LIMITS.folders.toLocaleString('en-US')} folders`, code: 'too-many-folders', make: () => backup(many(FX_LIMITS.folders + 1, '{"typeCode":2}')), says: refused },
    'FX_LIMITS.tabs': { what: `${FX_LIMITS.tabs.toLocaleString('en-US')} tabs`, code: 'too-many-tabs', make: () => te.encode(`{"windows":[{"tabs":[${many(FX_LIMITS.tabs + 1, '{}')}]}]}`), says: refused },
  },
};
