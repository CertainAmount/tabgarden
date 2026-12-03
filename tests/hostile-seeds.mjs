// Valid small files of each format with a hostile body put inside, for tests/hostile.mjs (TOOL_TESTS hostile.seed).
// A reader that refuses a file at its first bytes never sees the shared hostile inputs; each function here takes the
// body (bytes) and returns a whole file whose reader has to go through the body: a text frame of an MP3 tag, a chunk of
// a WAV file, a description of a TIFF, the names of a ZIP, a comment of a Word file, a cell of a workbook, a paragraph
// of an HWPX document, the XMP and comments of a JPEG, a content stream of a PDF.
const te = new TextEncoder();
const cat = (...parts) => { const bs = parts.map((p) => (typeof p === 'string' ? te.encode(p) : p instanceof Uint8Array ? p : Uint8Array.from(p))); const o = new Uint8Array(bs.reduce((a, b) => a + b.length, 0)); let k = 0; for (const b of bs) { o.set(b, k); k += b.length; } return o; };
const be32 = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le16 = (n) => [n & 255, (n >>> 8) & 255];
const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24];
// the body as text a markup file can hold: bytes read as Latin-1, markup characters escaped, controls (not allowed in
// XML) as spaces
const xmlText = (b) => { let s = ''; for (const c of b) s += c === 38 ? '&amp;' : c === 60 ? '&lt;' : c === 62 ? '&gt;' : c === 34 ? '&quot;' : (c < 32 && c !== 9 && c !== 10) ? ' ' : String.fromCharCode(c); return s; };
const utf8Of = (b) => te.encode(xmlText(b));

// ---------- ZIP, entries stored ----------
const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = (b) => { let c = -1; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
export function zip(entries) {
  const local = [], central = []; let off = 0;
  for (const { name, data } of entries) {
    const n = typeof name === 'string' ? te.encode(name) : name, d = typeof data === 'string' ? te.encode(data) : data, crc = crc32(d);
    const head = cat([0x50, 0x4b, 3, 4], le16(20), le16(0x800), le16(0), le16(0), le16(0x21), le32(crc), le32(d.length), le32(d.length), le16(n.length), le16(0), n);
    central.push(cat([0x50, 0x4b, 1, 2], le16(20), le16(20), le16(0x800), le16(0), le16(0), le16(0x21), le32(crc), le32(d.length), le32(d.length), le16(n.length), le16(0), le16(0), le16(0), le16(0), le32(0), le32(off), n));
    local.push(head, d); off += head.length + d.length;
  }
  const cd = cat(...central);
  return cat(...local, cd, [0x50, 0x4b, 5, 6], le16(0), le16(0), le16(entries.length), le16(entries.length), le32(cd.length), le32(off), le16(0));
}

// ---------- the formats ----------
// MP3: an ID3v2.3 tag whose title frame (ISO-8859-1) is the body, then ten MPEG audio frames
export function mp3(body) {
  const frame = cat('TIT2', be32(body.length + 1), [0, 0, 0], body);
  const size = frame.length + 16, ss = [(size >> 21) & 127, (size >> 14) & 127, (size >> 7) & 127, size & 127];
  const audio = new Uint8Array(4170); for (let i = 0; i < 10; i++) audio.set([0xff, 0xfb, 0x90, 0], i * 417);
  return cat('ID3', [3, 0, 0], ss, frame, new Uint8Array(16), audio);
}
// WAV: 16-bit mono PCM, a LIST chunk holding the body before the audio
export function wav(body) {
  const pad = body.length & 1 ? [0] : [];
  const fmt = cat('fmt ', le32(16), le16(1), le16(1), le32(8000), le32(16000), le16(2), le16(16));
  const list = cat('LIST', le32(body.length), body, pad), data = cat('data', le32(400), new Uint8Array(400));
  return cat('RIFF', le32(4 + fmt.length + list.length + data.length), 'WAVE', fmt, list, data);
}
// TIFF: one 8 x 8 grey page whose ImageDescription (ASCII) is the body
export function tiff(body) {
  const desc = cat(body, [0]), n = 10, ifd = 8, after = ifd + 2 + n * 12 + 4, pix = after + desc.length;
  const e = (tag, type, count, value) => cat(le16(tag), le16(type), le32(count), le32(value));
  return cat('II', le16(42), le32(ifd), le16(n), e(256, 4, 1, 8), e(257, 4, 1, 8), e(258, 3, 1, 8), e(259, 3, 1, 1), e(262, 3, 1, 1), e(270, 2, desc.length, after), e(273, 4, 1, pix), e(277, 3, 1, 1), e(278, 4, 1, 8), e(279, 4, 1, 64), le32(0), desc, new Uint8Array(64));
}
// ZIP: one entry per 200 bytes of the body, the bytes as its name
export function zipNames(body) {
  const entries = [];
  for (let i = 0; i < Math.max(1, body.length); i += 200) entries.push({ name: body.subarray(i, i + 200), data: 'x' });
  return zip(entries);
}
// Word: a document with one comment whose text is the body
export function docx(body) {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return zip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>' },
    { name: 'word/_rels/document.xml.rels', data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>' },
    { name: 'word/document.xml', data: `<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body><w:p><w:commentRangeStart w:id="0"/><w:r><w:t>a</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p></w:body></w:document>` },
    { name: 'word/comments.xml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><w:comments ${W}><w:comment w:id="0" w:author="a"><w:p><w:r><w:t>`, utf8Of(body), '</w:t></w:r></w:p></w:comment></w:comments>') },
  ]);
}
// Excel: a workbook with one sheet, the body as a text cell under a Name heading
export function xlsx(body) {
  return zip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>' },
    { name: 'xl/worksheets/sheet1.xml', data: cat('<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>', utf8Of(body), '</t></is></c></row></sheetData></worksheet>') },
  ]);
}
// HWPX: one section whose paragraph is the body
export function hwpx(body) {
  return zip([
    { name: 'mimetype', data: 'application/hwp+zip' },
    { name: 'META-INF/container.xml', data: '<?xml version="1.0" encoding="UTF-8"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>' },
    { name: 'Contents/content.hpf', data: '<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>' },
    { name: 'Contents/section0.xml', data: cat('<?xml version="1.0" encoding="UTF-8"?><hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"><hp:p><hp:run><hp:t>', utf8Of(body), '</hp:t></hp:run></hp:p></hs:sec>') },
  ]);
}
// JPEG: the body in an XMP packet (as text) and in comment segments, then a minimal frame
export function jpeg(body) {
  const seg = (m, payload) => cat([0xff, m], [(payload.length + 2) >> 8, (payload.length + 2) & 255], payload);
  const parts = [[0xff, 0xd8]];
  const xmp = cat('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="10,0N"><exif:UserComment>', utf8Of(body.subarray(0, 20000)), '</exif:UserComment></rdf:Description></rdf:RDF></x:xmpmeta>');
  parts.push(seg(0xe1, xmp));
  for (let i = 0; i < body.length; i += 60000) parts.push(seg(0xfe, body.subarray(i, i + 60000)));
  parts.push(seg(0xdb, cat([0], new Uint8Array(64).fill(1))), seg(0xc0, [8, 0, 8, 0, 8, 1, 1, 0x11, 0]), seg(0xc4, cat([0], [0, 1], new Uint8Array(14), [0])), seg(0xda, [1, 1, 0, 0, 0x3f, 0]), [0, 0, 0xff, 0xd9]);
  return cat(...parts);
}
// JPEG as above with an EXIF block first whose Orientation (0x0112) says 3 SHORTs at an offset outside the block (Crop
// Image: such a file threw a RangeError on choosing, 2026-12-03); its reader must read on to the body
export function jpegBadOrientation(body) {
  const tiffIfd = cat('II', le16(42), le32(8), le16(1), le16(0x0112), le16(3), le32(3), le32(0xffffff00), le32(0));
  const exif = cat('Exif\0\0', tiffIfd);
  const rest = jpeg(body);
  return cat([0xff, 0xd8, 0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 255], exif, rest.subarray(2));
}
// PDF: one page whose content stream is the body, with a right cross-reference table
export function pdf(body) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>'];
  const parts = [te.encode('%PDF-1.7\n')], offs = []; let at = parts[0].length;
  const push = (b) => { parts.push(b); at += b.length; };
  objs.forEach((o, i) => { offs.push(at); push(te.encode(`${i + 1} 0 obj\n${o}\nendobj\n`)); });
  offs.push(at); push(cat(`4 0 obj\n<< /Length ${body.length} >>\nstream\n`, body, '\nendstream\nendobj\n'));
  const xref = at;
  push(te.encode(`xref\n0 5\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return cat(...parts);
}

// PDF with a highlight: one page whose content stream is the body and a highlight over the whole page, so a reader of
// marked text goes through the body's text (PDF Comments to Excel)
export function pdfMarked(body) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Annots [5 0 R] >>'];
  const parts = [te.encode('%PDF-1.7\n')], offs = []; let at = parts[0].length;
  const push = (b) => { parts.push(b); at += b.length; };
  objs.forEach((o, i) => { offs.push(at); push(te.encode(`${i + 1} 0 obj\n${o}\nendobj\n`)); });
  offs.push(at); push(cat(`4 0 obj\n<< /Length ${body.length} >>\nstream\n`, body, '\nendstream\nendobj\n'));
  offs.push(at); push(te.encode('5 0 obj\n<< /Type /Annot /Subtype /Highlight /Rect [0 0 200 200] /QuadPoints [0 200 200 200 0 0 200 0] /Contents (a) >>\nendobj\n'));
  const xref = at;
  push(te.encode(`xref\n0 6\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return cat(...parts);
}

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

// Old Excel (.xls, BIFF8): a compound file ([MS-CFB], 512-byte sectors, one Workbook stream) with one sheet whose
// cells A1, A2, … hold the body 8,000 bytes at a time as shared strings (one-byte characters), one string per record
const rec = (type, data) => cat(le16(type), le16(data.length), data);
export function xls(body) {
  const chunks = [];
  for (let k = 0; k < body.length; k += 8000) chunks.push(body.subarray(k, k + 8000));
  if (!chunks.length) chunks.push(new Uint8Array(0));
  const bof = (dt) => rec(0x0809, cat(le16(0x0600), le16(dt), le16(0x0dbb), le16(0x07cc), le32(0x000100c1), le32(6)));
  const eof = rec(0x000a, new Uint8Array(0));
  const sst = [rec(0x00fc, cat(le32(chunks.length), le32(chunks.length), le16(chunks[0].length), [0], chunks[0]))];
  for (const c of chunks.slice(1)) sst.push(rec(0x003c, cat(le16(c.length), [0], c)));
  const xf = rec(0x00e0, cat(le16(0), le16(0), le16(0xfff5), new Uint8Array(14)));
  const pad = rec(0x0fff, new Uint8Array(4096)); // a record of no meaning: the stream stays out of the mini stream
  const sheet = cat(bof(0x10), ...chunks.map((c, i) => rec(0x00fd, cat(le16(i), le16(0), le16(0), le32(i)))), eof);
  const globalsWith = (pos) => cat(bof(5), xf, rec(0x0085, cat(le32(pos), [0, 0], [1, 0], 'S')), pad, ...sst, eof);
  const stream = cat(globalsWith(globalsWith(0).length), sheet);
  // the compound file: FAT sectors, one directory sector, the stream
  const ns = Math.ceil(stream.length / 512);
  let nfat = 1;
  while (Math.ceil((ns + 1 + nfat) / 128) > nfat) nfat++;
  if (nfat > 109) throw new Error('xls seed: body too large for a compound file without DIFAT sectors');
  const fat = new Uint32Array(nfat * 128).fill(0xffffffff);
  for (let i = 0; i < nfat; i++) fat[i] = 0xfffffffd;
  fat[nfat] = 0xfffffffe;
  for (let i = 0; i < ns; i++) fat[nfat + 1 + i] = i === ns - 1 ? 0xfffffffe : nfat + 2 + i;
  const head = new Uint8Array(512), hv = new DataView(head.buffer);
  head.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  hv.setUint16(24, 0x3e, true); hv.setUint16(26, 3, true); hv.setUint16(28, 0xfffe, true); hv.setUint16(30, 9, true); hv.setUint16(32, 6, true);
  hv.setUint32(44, nfat, true); hv.setUint32(48, nfat, true); hv.setUint32(56, 4096, true); hv.setUint32(60, 0xfffffffe, true); hv.setUint32(68, 0xfffffffe, true);
  for (let i = 0; i < 109; i++) hv.setUint32(76 + 4 * i, i < nfat ? i : 0xffffffff, true);
  const dir = new Uint8Array(512), dv = new DataView(dir.buffer);
  const entry = (i, name, type, child, start, size) => {
    const o = i * 128;
    for (let j = 0; j < name.length; j++) dv.setUint16(o + 2 * j, name.charCodeAt(j), true);
    dv.setUint16(o + 64, 2 * (name.length + 1), true); dir[o + 66] = type; dir[o + 67] = 1;
    dv.setUint32(o + 68, 0xffffffff, true); dv.setUint32(o + 72, 0xffffffff, true); dv.setUint32(o + 76, child, true);
    dv.setUint32(o + 116, start, true); dv.setUint32(o + 120, size, true);
  };
  entry(0, 'Root Entry', 5, 1, 0xfffffffe, 0);
  entry(1, 'Workbook', 2, 0xffffffff, nfat + 1, stream.length);
  for (const i of [2, 3]) { dv.setUint32(i * 128 + 68, 0xffffffff, true); dv.setUint32(i * 128 + 72, 0xffffffff, true); dv.setUint32(i * 128 + 76, 0xffffffff, true); }
  const data = new Uint8Array(ns * 512); data.set(stream);
  return cat(head, new Uint8Array(fat.buffer), dir, data);
}
// iCalendar: one event of a calendar with the body as its lines (Merge & Split ICS reads each item's lines)
export function ics(body) {
  const te = new TextEncoder(), head = te.encode('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:seed\r\n'), tail = te.encode('\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
  const out = new Uint8Array(head.length + body.length + tail.length);
  out.set(head, 0); out.set(body, head.length); out.set(tail, head.length + body.length);
  return out;
}

// ---------- Firefox .jsonlz4: the body as a bookmark title in a backup, packed as one LZ4 block of literals only ----------
// (mozLz40\0, the unpacked size, then a token of 15 literals and the rest of the length in bytes of 255: the last step of
// an LZ4 block has literals only)
export function mozlz4(body) {
  const parts = []; for (let i = 0; i < body.length; i += 8192) parts.push(String.fromCharCode(...body.subarray(i, i + 8192)));
  const json = te.encode(JSON.stringify({ type: 'text/x-moz-place-container', root: 'placesRoot', children: [{ type: 'text/x-moz-place-container', root: 'bookmarksMenuFolder', title: 'menu', children: [{ type: 'text/x-moz-place', title: parts.join(''), uri: 'https://example.com/' }] }] }));
  const len = [];
  if (json.length >= 15) { let n = json.length - 15; for (; n >= 255; n -= 255) len.push(255); len.push(n); }
  return cat('mozLz40\0', le32(json.length), [json.length >= 15 ? 0xf0 : json.length << 4], len, json);
}
