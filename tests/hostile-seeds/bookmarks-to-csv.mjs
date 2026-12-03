// Hostile seed of bookmarks-to-csv (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { te, cat, le32 } from './common.mjs';
// (mozLz40\0, the unpacked size, then a token of 15 literals and the rest of the length in bytes of 255: the last step of
// an LZ4 block has literals only)
export function mozlz4(body) {
  const parts = []; for (let i = 0; i < body.length; i += 8192) parts.push(String.fromCharCode(...body.subarray(i, i + 8192)));
  const json = te.encode(JSON.stringify({ type: 'text/x-moz-place-container', root: 'placesRoot', children: [{ type: 'text/x-moz-place-container', root: 'bookmarksMenuFolder', title: 'menu', children: [{ type: 'text/x-moz-place', title: parts.join(''), uri: 'https://example.com/' }] }] }));
  const len = [];
  if (json.length >= 15) { let n = json.length - 15; for (; n >= 255; n -= 255) len.push(255); len.push(n); }
  return cat('mozLz40\0', le32(json.length), [json.length >= 15 ? 0xf0 : json.length << 4], len, json);
}
