// Hostile seed of webarchive-viewer (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { te, cat, be32 } from './common.mjs';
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
