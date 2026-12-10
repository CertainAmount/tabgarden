// Remove Location engine (src/location-meta.js) in Node, on the development test files of the 2026-11-30 test plan
// (bets/webtools/improve/data/round15-strip-location/dev, generated files with made-up positions). Every result is
// read back by programs other than the tool: exiftool (location tags 0, every other tag the same value), Pillow and
// djpeg / sips / ffmpeg (same pixels, same packets of every stream), plus a byte search for the made-up place names
// and ISO 6709 coordinates. Broken inputs must give a refusal and no file. Exit code 0 = all passed.
// Run: node tests/location-meta.mjs   (needs exiftool, ffmpeg, ffprobe, python3 with Pillow, djpeg; sips on macOS)
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs'; import path from 'path'; import os from 'os'; import assert from 'assert/strict';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { linear } from './timing.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const M = await import(path.join(HERE, '../src/location-meta.js'));
const DEV = process.env.LOC_DEV || path.join(HERE, '../../improve/data/round15-strip-location/dev');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'loc-test-'));
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; }; const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

const LOC = /^(GPS\w*|City|State|Province-State|Country|Country-PrimaryLocationName|Country-PrimaryLocationCode|Sub-?location|Location\w*|\w*ISO6709|\w*Coordinates|Latitude|Longitude|\w*LocationShown\w*|\w*LocationCreated\w*|ContentLocation\w*)$/i;
const NOISE = /Offset|FileSize|Directory|FileName|Modify|Access|Change|Permissions|Warning|Error|ExifByteOrder|MIMEType|FileType|MediaDataSize|MovieDataSize|ThumbnailLength|Padding|CurrentIPTCDigest/;
const exif = (f) => { const d = JSON.parse(execFileSync('exiftool', ['-a', '-G1', '-s', '-j', '-api', 'largefilesupport=1', f], { encoding: 'utf8' }))[0];
  return Object.fromEntries(Object.entries(d).filter(([k]) => k.includes(':') && !/^(ExifTool|File|System|Composite):/.test(k)).map(([k, v]) => [k, JSON.stringify(v)])); };
const locTags = (t) => Object.keys(t).filter((k) => LOC.test(k.split(':')[1]) && !/GPSVersionID$/.test(k));
const isVideo = (f) => /\.(mov|mp4)$/i.test(f);
const ffLoc = (f) => { const d = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', f], { encoding: 'utf8' }));
  return [d.format?.tags || {}, ...(d.streams || []).map((s) => s.tags || {})].flatMap((t) => Object.keys(t)).filter((k) => /location|iso6709|xyz|gps|coord/i.test(k)); };
const RAW = [/Faketown|Fakeland|Fakestate/g, /[+-]\d{2}\.\d{4}[+-]\d{3}\.\d{4}/g, /Lat=-?\d+\.\d+ Lon=/g];
const rawHits = (buf) => { const s = buf.toString('latin1'); return RAW.reduce((a, r) => a + (s.match(r) || []).length, 0); };
const PY = `import sys,hashlib
from PIL import Image
im=Image.open(sys.argv[1]); im.load(); print(hashlib.sha256(im.mode.encode()+str(im.size).encode()+im.tobytes()).hexdigest()); g=im.getexif().get_ifd(0x8825); print(len([k for k in g if k!=0]))`;
const pil = (f) => execFileSync('python3', ['-c', PY, f], { encoding: 'utf8' }).trim().split('\n');
const decoded = (f) => {
  if (isVideo(f)) { const ids = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=index', '-of', 'csv=p=0', f], { encoding: 'utf8' }).split(/\s+/).filter(Boolean);
    return ids.map((i) => execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-map', `0:${i}`, '-c', 'copy', '-f', 'md5', '-'], { encoding: 'utf8' }).trim()); }
  if (/\.heic$/i.test(f)) { if (process.platform !== 'darwin') return ['no sips']; const o = path.join(TMP, 'd.png'); execFileSync('sips', ['-s', 'format', 'png', f, '--out', o], { stdio: 'ignore' }); return [pil(o)[0]]; }
  const h = [pil(f)[0]];
  if (/\.jpe?g$/i.test(f)) h.push(require256(execFileSync('djpeg', ['-pnm', f], { maxBuffer: 1 << 30 })));
  return h;
};
import crypto from 'crypto';
const require256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

const rows = [];
for (const name of fs.readdirSync(DEV).filter((x) => /^[jphwmv]\d\d/.test(x)).sort()) {
  const src = path.join(DEV, name), buf = fs.readFileSync(src);
  const before = (await M.scanLocation(new Blob([buf]), name)).fields;
  const r = await M.stripLocation(new Blob([buf]), name);
  const out = Buffer.from(await r.blob.arrayBuffer()), dst = path.join(TMP, name);
  fs.writeFileSync(dst, out);
  const t0 = exif(src), t1 = exif(dst);
  const hadLoc = locTags(t0).length > 0;
  eq(before.length > 0, hadLoc, `${name}: the tool finds location exactly when exiftool does`);
  eq(r.removed.length, before.length, `${name}: removed what it found`);
  if (/^(m03|v02)-/.test(name)) eq(r.removed.map((x) => x.field), ['©xyz'], `${name}: the line names the atom ©xyz (it said ?xyz before 2026-11-30)`);
  eq(r.unchanged, !hadLoc, `${name}: unchanged only without location`);
  eq(locTags(t1), [], `${name}: exiftool location tags left`);
  eq(rawHits(out), 0, `${name}: place names or coordinates left in the bytes`);
  if (isVideo(name)) eq(ffLoc(dst), [], `${name}: ffprobe location tags left`); else if (!/\.heic$/i.test(name)) eq(pil(dst)[1], '0', `${name}: Pillow GPS entries left`);
  eq((await M.scanLocation(new Blob([out]), name)).fields, [], `${name}: the tool's own re-read`);
  eq(r.warnings, [], `${name}: no unread parts in the development files`);
  eq(decoded(dst), decoded(src), `${name}: same pixels / same packets`);
  const lost = Object.keys(t0).filter((k) => !LOC.test(k.split(':')[1]) && !/GPSVersionID$/.test(k) && !NOISE.test(k) && t1[k] !== t0[k]);
  eq(lost, [], `${name}: other fields changed or lost`);
  if (t0['IFD0:Orientation']) eq(t1['IFD0:Orientation'], t0['IFD0:Orientation'], `${name}: orientation`);
  if (!hadLoc) ok(out.equals(buf), `${name}: a file without location comes back byte for byte`);
  if (/\.(heic|mov|mp4|webp|png)$/i.test(name) || !t0['IPTC:City']) eq(out.length, buf.length, `${name}: same size (changes in place)`);
  const warn = Object.keys(t1).filter((k) => /Warning|Error/.test(k)); eq(warn, [], `${name}: exiftool warnings on the result`);
  rows.push(`${name} ${r.removed.length}`);
}
// refusals: code, and nothing to download
for (const [name, code] of [['x01-truncated.jpg', 'cut'], ['x02-text-named.jpg', 'unknown'], ['x03-empty.png', 'empty'], ['x04-jpeg-named.heic', 'mismatch'], ['x05-truncated.mov', 'cut']]) {
  const buf = fs.readFileSync(path.join(DEV, name));
  let err = null; try { await M.stripLocation(new Blob([buf]), name); } catch (e) { err = e; }
  ok(err instanceof M.LocError, `${name}: refused`); eq(err.code, code, `${name}: reason`);
}
{ // network cell names, as the tool page says (2026-11-30): elements and attributes named cellid, cellidentity, cgi, lac,
  // mcc or mnc in any namespace and letter case are removed; a property or attribute named coverage is kept and reported
  const x = Buffer.from(`<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:RDF><rdf:Description xmp:Rating="5" foo:MNC="77" bar:lac="4321"><cell:cellid>99887</cell:cellid><net:CellIdentity>12345</net:CellIdentity><CGI>1-2-3-4</CGI><a:Mcc>450</a:Mcc><dc:coverage>Zxqville</dc:coverage><dc:title>Cellar</dc:title></rdf:Description><rdf:Description q:coverage="Zxqshire"/></rdf:RDF></x:xmpmeta>`, 'utf8');
  const b = new Uint8Array(x), r = M.xmpStrip(b), s = Buffer.from(b).toString('latin1');
  eq(r.map((h) => h.field).sort(), ['CGI', 'CellIdentity', 'MNC', 'Mcc', 'cellid', 'lac'], 'XMP cell names removed');
  ok(!/99887|12345|1-2-3-4|>450<|"77"|"4321"/.test(s) && /Zxqville/.test(s) && /Zxqshire/.test(s) && /Cellar/.test(s) && /xmp:Rating="5"/.test(s), 'XMP cell values gone, coverage and the rest kept: ' + s);
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), Buffer.alloc(2), Buffer.from('http://ns.adobe.com/xap/1.0/\0'), x]);
  jpg.writeUInt16BE(jpg.length - 4, 4);
  const full = Buffer.concat([jpg, fs.readFileSync(path.join(HERE, 'location-cases', 'j08-nolocation.jpg')).subarray(2)]);
  const rr = await M.stripLocation(new Blob([full]), 'cells.jpg');
  eq([...rr.placeFields].sort(), ['dc:coverage', 'q:coverage'], 'coverage reported by name, element and attribute');
}
{ // XMP: attribute form, nested structure, and a name that only looks similar (kept)
  const x = Buffer.from(`<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:RDF><rdf:Description exif:GPSLatitude="45,1.5S" photoshop:City='Faketown' xmp:Rating="5" exif:GPSLongitudeRef="W"><dc:title>Citywalk</dc:title><Iptc4xmpExt:LocationCreated><rdf:Bag><rdf:li><Iptc4xmpExt:City>Fakeland</Iptc4xmpExt:City></rdf:li></rdf:Bag></Iptc4xmpExt:LocationCreated></rdf:Description></rdf:RDF></x:xmpmeta>`, 'latin1');
  const b = new Uint8Array(x), len = b.length, r = M.xmpStrip(b), s = Buffer.from(b).toString('latin1');
  eq(r.map((h) => h.field).sort(), ['City', 'GPSLatitude', 'GPSLongitudeRef', 'LocationCreated'], 'XMP removed');
  eq(b.length, len, 'XMP same length'); ok(/xmp:Rating="5"/.test(s) && /Citywalk/.test(s) && !/Fake|GPS/.test(s), 'XMP kept the rest: ' + s);
  eq(M.xmpScan(b), [], 'XMP read back');
}
{ // PNG with compressed XMP (iTXt, deflate): read, rewritten uncompressed
  const zlib = await import('zlib');
  const png = fs.readFileSync(path.join(DEV, 'p02-xmp.png'));
  const xmp = execFileSync('exiftool', ['-b', '-XMP', path.join(DEV, 'p02-xmp.png')]);
  const parts = []; let i = 8; while (i < png.length) { const len = png.readUInt32BE(i), type = png.toString('latin1', i + 4, i + 8); parts.push({ type, b: png.subarray(i, i + 12 + len) }); i += 12 + len; }
  const crcT = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return ~c >>> 0; };
  const data = Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\x01\x00\0\0', 'latin1'), zlib.deflateSync(xmp)]), tb = Buffer.concat([Buffer.from('iTXt'), data]);
  const chunk = Buffer.alloc(12 + data.length); chunk.writeUInt32BE(data.length); tb.copy(chunk, 4); chunk.writeUInt32BE(crcT(tb), 8 + data.length);
  const made = Buffer.concat([png.subarray(0, 8), ...parts.map((p) => (p.type === 'iTXt' ? chunk : p.b))]);
  fs.writeFileSync(path.join(TMP, 'z.png'), made);
  ok(locTags(exif(path.join(TMP, 'z.png'))).length > 0, 'compressed XMP test file has location');
  const r = await M.stripLocation(new Blob([made]), 'z.png'), out = Buffer.from(await r.blob.arrayBuffer());
  fs.writeFileSync(path.join(TMP, 'z2.png'), out);
  eq(locTags(exif(path.join(TMP, 'z2.png'))), [], 'compressed XMP: location gone'); eq(exif(path.join(TMP, 'z2.png'))['XMP-dc:Title'], exif(path.join(TMP, 'z.png'))['XMP-dc:Title'], 'compressed XMP: title kept');
  eq(decoded(path.join(TMP, 'z2.png')), decoded(path.join(TMP, 'z.png')), 'compressed XMP: same pixels');
}
// ---- review cases (tests/location-cases: two code reviews of 2026-11-30, made-up values Zxq…, Seoul, Park) ----
// Files with a location: exiftool finds no location tag in the copy and none of the made-up values is left, unless
// a warning says a part of the file is not read (then the value may sit there). Files without a location field: no
// copy, with the expected warnings. Broken or hostile files: a refusal (LocError), each within 2 seconds.
const CASES = path.join(HERE, 'location-cases');
const NEEDLES = ['Zxqville', 'Zxqland', 'Zxqshire', 'Zxqsub', 'ZXQLOCNAME', '12,34.56789N', '+12.5822+098.7654', '98,45.4321E'];
const W = (...k) => ['warn', k], CW = (...k) => ['clean+warn', k];
const WANT = { // file -> 'clean' (default) | 'unchanged' | ['warn', kinds] (no copy) | ['clean+warn', kinds] | 'refuse'
  'j08-nolocation.jpg': 'unchanged', 'base.mp4': 'unchanged', 'i-pad-between.jpg': 'unchanged',
  'i-ds103.jpg': 'unchanged', 'i-ds110.jpg': 'unchanged', 'i-ds12.jpg': 'unchanged', 'i-ds14.jpg': 'unchanged', 'i-ds16.jpg': 'unchanged', 'i-ds34.jpg': 'unchanged', 'i-ds65.jpg': 'unchanged',
  'j10-trailing-image-gps.jpg': W('attached', 'unread'), 'j11-makernote-only.jpg': W('makernote'), 'j12-comment.jpg': W('comment'), 'v05-texttrack.mp4': W('track'), 'm8-gps-box.mp4': W('gpsbox'),
  'j01-le-gpsend.jpg': CW('makernote'), 'j07-all.jpg': CW('makernote'), 'mp1-mpf-then-iptc.jpg': CW('attached'), 'mp2-iptc-then-mpf.jpg': CW('attached'),
  'f1-iptc-caption-city.jpg': CW('place'), 'f2-xmp-subject-city.jpg': CW('place'), 'f6-city-park.jpg': CW('place'), 'x2-bag-city.jpg': CW('place'),
  'n4-png-bigxmp-zlib.png': CW('placefield'),
  'f5-bytes-in-icc.jpg': 'refuse',
  // third review (r3-…): parts not read are reported; a place name in another field is reported in any script
  ...Object.fromEntries(['jpg2-app0-xmp', 'jpg2-appC-tiff', 'jpg2-appD-nonps-exif', 'jpg2-appD-nonps-xmp', 'jpg2-appF-xmp-utf16be', 'jpg-app2-exif', 'jpg-app4-8bim', 'jpg-app5-xmp', 'jpg-appB-xmp16', 'jpg-appD-tiff',
    'm-freexyz', 'm-xyz-sp', 'm-gps-in-udta', 'mp42-meta-priv-xmp', 'mp42-top-meta-priv-xmp', 'mp42-udta-priv-exif', 'mp42-udta-priv-iso', 'mp4-cdata-text-trak', 'mp4-free-xmp', 'mp4-priv-iso', 'mp4-skip-exif', 'mp4-trak-free-exif', 'mp4-udta-priv-xmp', 'mp4-xmp16-free',
    'n-iso2dec', 'n-iso-alt', 'n-iso-ddmm', 'n-iso-dms', 'n-iso-neg', 'png-after-iend', 'png-exif-in-private', 'png-private-xmp', 'webp-after-riff', 'webp-junk-iso', 'webp-unknown-exif', 'webp-unknown-xmp'].map((n) => [n, W('unread')])),
  ...Object.fromEntries(['jpg-com-iso', 'jpg-com-xmp', 'jpg-iso-ddmm', 'jpg-iso-int'].map((n) => [n, W('comment', 'unread')])),
  ...Object.fromEntries(['jpg-geo-uri', 'jpg-gmaps', 'jpg-gps-plain', 'jpg-iso-lon2d', 'jpg-pluscode'].map((n) => [n, W('comment')])),
  ...Object.fromEntries(['jpg-trailer-exif', 'jpg-trailer-iso', 'jpg-trailer-xmp'].map((n) => [n, W('attached', 'unread')])),
  ...Object.fromEntries(['m-adr', 'm-loc-text', 'm-place-atom', 'png-text-comment-addr'].map((n) => [n, W('placefield')])),
  'png-text-desc-iso': W('unread', 'placefield'), 'm-topgps': W('gpsbox', 'unread'), 't-all': CW('placefield'), 't-x': CW('placefield'),
  ...Object.fromEntries(['ko1', 'ko2', 'ko3', 'ko4', 'ko5', 'en1'].map((n) => [n, CW('place')])),
  ...Object.fromEntries(['fp-png0', 'jpg-xmp-base64', 'jpg-xmp-zlib', 'mp42-free-in-trak-xmp', ...Array.from({ length: 20 }, (x, i) => `pl${String(i).padStart(2, '0')}`)].map((n) => [n, 'unchanged'])),
  'v-dblbom': 'refuse', 'mp4-after-garbage': 'refuse', 'dos-ifd-bomb': 'refuse',
 'h-c-method2.heic': 'refuse',
};
const hostile = /^(hc-|b-|j-seglen|pn-len|i-(gps|ifd)|d-)/;
const caseRows = [];
for (const name of fs.readdirSync(CASES).sort()) {
  const buf = fs.readFileSync(path.join(CASES, name)), t0 = Date.now();
  let r = null, err = null;
  try { r = await M.stripLocation(new Blob([buf]), name); } catch (e) { err = e; }
  const ms = Date.now() - t0;
  ok(ms < 2000, `${name}: took ${ms} ms`);
  const stem = name.replace(/^r3-/, '').replace(/\.[^.]+$/, '').replace(/_/g, '-');
  const want = WANT[name] || (name.startsWith('r3-') && WANT[stem]) || 'clean', kind = Array.isArray(want) ? want[0] : want;
  if (err) { ok(err instanceof M.LocError, `${name}: ${err.stack || err}`); ok(hostile.test(name) || kind === 'refuse', `${name}: refused (${err.code} ${err.message}) but it is not a broken-file case`); caseRows.push(`${name} refused (${err.message})`); continue; }
  ok(kind !== 'refuse', `${name}: should have been refused`);
  if (kind === 'unchanged' || kind === 'warn') {
    eq(r.unchanged, true, name + ': no copy');
    if (kind === 'warn') for (const w of want[1]) ok(r.warnings.includes(w), `${name}: warning ${w} in ${r.warnings}`); else eq(r.warnings, [], name + ': warnings');
    caseRows.push(`${name} no copy${r.warnings.length ? ', note: ' + r.warnings.join(',') : ''}`); continue;
  }
  if (hostile.test(name) && r.unchanged) { caseRows.push(`${name} no location${r.warnings.length ? ', note: ' + r.warnings.join(',') : ''}`); continue; }
  ok(!r.unchanged, name + ': location found and removed');
  if (kind === 'clean+warn') for (const w of want[1]) ok(r.warnings.includes(w), `${name}: warning ${w} in ${r.warnings}`);
  else if (!hostile.test(name)) eq(r.warnings, [], name + ': warnings');
  const out = Buffer.from(await r.blob.arrayBuffer()), dst = path.join(TMP, 'case-' + name); fs.writeFileSync(dst, out);
  eq(locTags(exif(dst)), [], `${name}: exiftool location tags in the copy`);
  if (!r.warnings.length) eq(NEEDLES.filter((x) => out.includes(Buffer.from(x))), [], `${name}: made-up place names or positions left`);
  caseRows.push(`${name} ${r.removed.length} removed${r.warnings.length ? ', note: ' + r.warnings.join(',') : ''}`);
}
const be = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const crcT = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return ~c >>> 0; };
const pchunk = (t, d) => { const tb = Buffer.concat([Buffer.from(t), d]); return Buffer.concat([be(d.length), tb, be(crcT(tb))]); };
const jbase = fs.readFileSync(path.join(DEV, 'j04-nogps.jpg'));
const app = (m, payload) => Buffer.concat([Buffer.from([0xff, m]), Buffer.from([(payload.length + 2) >> 8, (payload.length + 2) & 255]), payload]);
const withSegs = (...segs) => Buffer.concat([jbase.subarray(0, 2), ...segs, jbase.subarray(2)]);
{ // made here: limits that must end in a refusal within 2 seconds, not hang or fill memory
  const zlib = await import('zlib');
  const box = (t, body = Buffer.alloc(0)) => Buffer.concat([be(8 + body.length), Buffer.from(t, 'latin1'), body]);
  const png = fs.readFileSync(path.join(DEV, 'p02-xmp.png'));
  const made = {
    'many-boxes.mp4': Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom')), Buffer.alloc(8 * 300000).map((v, i) => [0, 0, 0, 8, 0x66, 0x72, 0x65, 0x65][i % 8]), box('moov')]),
    'bomb.png': Buffer.concat([png.subarray(0, 33), pchunk('iTXt', Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\x01\x00\0\0', 'latin1'), zlib.deflateSync(Buffer.alloc(64 << 20))])), png.subarray(33)]),
    'bomb-sum.png': Buffer.concat([png.subarray(0, 33), ...Array.from({ length: 20 }, () => pchunk('zTXt', Buffer.concat([Buffer.from('Comment\0\0', 'latin1'), zlib.deflateSync(Buffer.alloc(1 << 20))]))), png.subarray(33)]),
    'fill.jpg': Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(1 << 20, 0xff), Buffer.from([0xd9])]),
    'xmp-unclosed.jpg': withSegs(app(0xe1, Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0'), Buffer.from('<a '.repeat(21000))]))),
    'xmp-10mb.png': Buffer.concat([png.subarray(0, 33), pchunk('iTXt', Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\0\0\0\0'), Buffer.alloc(10 << 20, 0x20)])), png.subarray(33)]),
  };
  for (const [name, buf] of Object.entries(made)) {
    const t0 = Date.now(); let err = null;
    try { await M.stripLocation(new Blob([buf]), name); } catch (e) { err = e; }
    ok(err instanceof M.LocError && err.code === 'unsupported', `${name}: ${err && err.message}`); ok(Date.now() - t0 < 2000, `${name}: ${Date.now() - t0} ms`);
    caseRows.push(`${name} refused (${err.message}) in ${Date.now() - t0} ms`);
  }
  // boxes inside one box (udta) one more than the limit of boxes: refused with that limit in its words, not read as a box that runs
  // past its parent (2026-12-10 review: the limit case of the hostile harness counts boxes at the top of the file only)
  const inner = Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom')), box('moov', box('udta', Buffer.alloc(8 * (M.LIMITS.boxes + 1)).map((v, i) => [0, 0, 0, 8, 0x66, 0x72, 0x65, 0x65][i % 8])))]);
  let err = null; try { await M.stripLocation(new Blob([inner]), 'inner-boxes.mp4'); } catch (e) { err = e; }
  ok(err instanceof M.LocError && err.code === 'unsupported' && String(err.info && err.info.why).includes(`${M.LIMITS.boxes.toLocaleString('en')} boxes inside one box`), `inner-boxes.mp4: ${err && err.code} ${err && JSON.stringify(err.info)}`);
  caseRows.push(`inner-boxes.mp4 refused (${err && err.message})`);
}
{ // value search: a removed coordinate also in a JPG comment stops the copy; a removed place name only warns
  const j = fs.readFileSync(path.join(DEV, 'j05-xmp-only.jpg'));
  const com = (t) => app(0xfe, Buffer.from(t, 'latin1'));
  let err = null; try { await M.stripLocation(new Blob([Buffer.concat([j.subarray(0, 2), com('at 49,49.9794S'), j.subarray(2)])]), 'leak.jpg'); } catch (e) { err = e; }
  ok(err instanceof M.LocError && err.code === 'left2' && err.info.value === '49,49.9794S', 'coordinate left: ' + (err && JSON.stringify(err.info)));
  const r = await M.stripLocation(new Blob([Buffer.concat([j.subarray(0, 2), com('taken in Faketown'), j.subarray(2)])]), 'leak2.jpg');
  ok(!r.unchanged && r.warnings.includes('place') && r.places.includes('Faketown'), 'place left: ' + JSON.stringify(r.warnings) + r.places);
  caseRows.push('value search: coordinate in a comment refused, place name in a comment warned');
}
{ // (A) names, mechanically: every location word in mixed case, under four prefixes (and none), as element and
  // attribute, in UTF-8, UTF-16LE and UTF-16BE; a word that is not location (CreatorTool, HDRCapacityMax) stays
  const NAMES = ['GPSLatitude', 'GpsLongtitude', 'gpsAltitude', 'Latitude', 'longitude', 'shotLocation', 'GeoLocation', 'City', 'CITY', 'ProvinceState', 'CountryName', 'Sublocation', 'LocationCreated', 'Locality', 'Coordinates', 'Lat', 'Lon', 'RelativeAltitude', 'State'];
  const KEEP = ['CreatorTool', 'HDRCapacityMax', 'WebStatement', 'RetouchState', 'ISOSpeedLatitudeyyy'];
  let n = 0;
  for (const enc of ['utf8', 'utf16le', 'utf16be']) for (const prefix of ['exif', 'drone-dji', 'Foo9', 'xmpDM', '']) for (const form of ['el', 'attr']) {
    const q = (nm) => (prefix ? `${prefix}:${nm}` : nm), vals = NAMES.map((nm, i) => `Zq${enc}${prefix}${form}${i}Zq`);
    const xmlns = prefix ? `xmlns:${prefix}="http://example.com/${prefix}/"` : 'xmlns="http://example.com/default/"';
    const body = form === 'el' ? `<rdf:Description rdf:about="" ${xmlns}>${NAMES.map((nm, i) => `<${q(nm)}>${vals[i]}</${q(nm)}>`).join('')}${KEEP.map((k) => `<${q(k)}>keep${k}</${q(k)}>`).join('')}</rdf:Description>`
      : `<rdf:Description rdf:about="" ${xmlns} ${NAMES.map((nm, i) => `${q(nm)}="${vals[i]}"`).join(' ')} ${KEEP.map((k) => `${q(k)}="keep${k}"`).join(' ')}/>`;
    const xml = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">${body}</rdf:RDF></x:xmpmeta>`;
    const bytes = enc === 'utf8' ? Buffer.from(xml) : enc === 'utf16le' ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]) : Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(xml, 'utf16le').swap16()]);
    const file = withSegs(app(0xe1, Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0'), bytes])));
    const r = await M.stripLocation(new Blob([file]), `v-${enc}-${prefix}-${form}.jpg`);
    const out = Buffer.from(await r.blob.arrayBuffer());
    eq(r.removed.length, NAMES.length, `variant ${enc} ${prefix || '(default)'} ${form}: removed ${r.removed.map((x) => x.field)}`);
    const encd = (t) => (enc === 'utf8' ? Buffer.from(t) : enc === 'utf16le' ? Buffer.from(t, 'utf16le') : Buffer.from(t, 'utf16le').swap16());
    eq(vals.filter((v) => out.includes(encd(v))), [], `variant ${enc} ${prefix} ${form}: values left`);
    eq(KEEP.filter((k) => !out.includes(encd('keep' + k))), [], `variant ${enc} ${prefix} ${form}: kept fields lost`);
    if (enc === 'utf8') { const f = path.join(TMP, 'var.jpg'); fs.writeFileSync(f, out); const t = JSON.stringify(exif(f)); eq(vals.filter((v) => t.includes(v)), [], `variant ${prefix} ${form}: exiftool still reads values`); }
    n++;
  }
  caseRows.push(`name rule: ${NAMES.length} location names and ${KEEP.length} kept names in ${n} variants (3 encodings x 5 prefixes x element/attribute)`);
}
{ // (A) names written in one case: the long place words and the city/country/province endings are found; capacity,
  // statement, velocity are not
  const yes = ['shotlocation', 'SHOTLOCATION', 'creatorcity', 'countrycode', 'COUNTRYNAME', 'provincestate', 'absolutealtitude', 'gps_latitude', 'GPS-LONGITUDE', 'homecity', 'LICENSORCOUNTRY', 'geotagged', 'dcgeodeticdatum'];
  const no = ['hdrcapacitymax', 'CAPACITY', 'webstatement', 'syncstate', 'velocity', 'opacity', 'ELECTRICITY', 'creatortool', 'statement'];
  eq(yes.filter((x) => !M.isLocationName(x)), [], 'one-case names missed');
  eq(no.filter((x) => M.isLocationName(x)), [], 'one-case names taken by mistake');
  caseRows.push(`one-case names: ${yes.length} taken, ${no.length} left`);
}
{ // (B) structure, mechanically: the GPS directory reached through IFD0, the Exif IFD, Interop, SubIFDs or IFD1, at depth 1 to 3
  const coordLE = (d, m, s) => { const b = Buffer.alloc(24); [d, 1, m, 1, s, 1000].forEach((v, i) => b.writeUInt32LE(v, i * 4)); return b; };
  let n = 0;
  for (const path_ of [[], [0x8769], [0x8769, 0xa005], [0x014a], [0x014a, 0x8769], [0x8769, 0x014a, 0x8769], ['next']]) {
    // IFDs laid out one after another from offset 8; each has one entry pointing to the next, the last points to GPS
    const lat = coordLE(31, 41, 59265 + n), lon = coordLE(126, 53, 58979 + n);
    const chain = [...path_, 0x8825], ifds = [];
    let off = 8;
    for (let i = 0; i <= chain.length; i++) { ifds.push(off); off += i === chain.length ? 2 + 2 * 12 + 4 : 2 + 12 + 4; }
    const gpsAt = ifds[chain.length], valAt = off, t = Buffer.alloc(valAt + 48);
    t.write('II*\0', 0, 'latin1'); t.writeUInt32LE(8, 4);
    for (let i = 0; i < chain.length; i++) {
      const o = ifds[i], tag = chain[i];
      if (tag === 'next') { t.writeUInt16LE(0, o); t.writeUInt32LE(ifds[i + 1], o + 2); ifds[i] = o; continue; }
      t.writeUInt16LE(1, o); t.writeUInt16LE(tag, o + 2); t.writeUInt16LE(4, o + 4); t.writeUInt32LE(1, o + 6); t.writeUInt32LE(ifds[i + 1], o + 10); t.writeUInt32LE(0, o + 14);
    }
    t.writeUInt16LE(2, gpsAt);
    [[2, valAt], [4, valAt + 24]].forEach(([tag, at], k) => { const e = gpsAt + 2 + k * 12; t.writeUInt16LE(tag, e); t.writeUInt16LE(5, e + 2); t.writeUInt32LE(3, e + 4); t.writeUInt32LE(at, e + 8); });
    lat.copy(t, valAt); lon.copy(t, valAt + 24);
    const file = withSegs(app(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t])));
    const r = await M.stripLocation(new Blob([file]), `s-${n}.jpg`);
    const out = Buffer.from(await r.blob.arrayBuffer());
    eq(r.removed.map((x) => x.field), ['GPSLatitude', 'GPSLongitude'], `structure ${path_.join('>') || 'IFD0'}: removed`);
    ok(!out.includes(lat) && !out.includes(lon), `structure ${path_.join('>') || 'IFD0'}: coordinate bytes left`);
    n++;
  }
  caseRows.push(`structure: GPS directory found through ${n} pointer paths (IFD0, Exif IFD, Interop, SubIFDs, next link; depth 1 to 3)`);
}
{ // (C) the net: metadata the readers do not take (XMP in an APP5 segment, Exif in APP4, ISO 6709 text in a free box)
  const x = Buffer.from('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF/></x:xmpmeta>');
  const cases = {
    'net-app5-xmp.jpg': withSegs(app(0xe5, x)),
    'net-app4-exif.jpg': withSegs(app(0xe4, Buffer.concat([Buffer.from('Exif\0\0II*\0\x08\0\0\0', 'latin1'), Buffer.alloc(6)]))),
    'net-free-iso.mp4': Buffer.concat([fs.readFileSync(path.join(DEV, 'm04-nogps.mp4')), be(4 + 26), Buffer.from('free+12.58220+098.76540/xx', 'latin1')]),
  };
  for (const [name, buf] of Object.entries(cases)) {
    const r = await M.stripLocation(new Blob([buf]), name);
    ok(r.unchanged && r.warnings.includes('unread'), `${name}: net warning, got ${r.warnings}`);
  }
  caseRows.push(`net: ${Object.keys(cases).length} files with metadata the readers do not take get the "not read" note`);
}
{ // F1 (third review): a place name in any script left in another field is reported, in every carrier, with an
  // English control in the same carrier; also from UTF-16 XMP and when the removed value is written as entities
  const XMP_UUID = Buffer.from([0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91, 0xe3, 0xaf, 0xac]);
  const xmpOf = (city, cityRaw) => `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"><photoshop:City>${cityRaw || city}</photoshop:City><dc:description><rdf:Alt><rdf:li xml:lang="x-default">Taken in ${city} at noon</rdf:li></rdf:Alt></dc:description></rdf:Description></rdf:RDF></x:xmpmeta>`;
  const ent = (t) => [...t].map((c) => (c.codePointAt(0) > 127 ? `&#x${c.codePointAt(0).toString(16).toUpperCase()};` : c)).join('');
  const w02 = fs.readFileSync(path.join(DEV, 'w02-xmp.webp')), xi = w02.indexOf('XMP ');
  const webpWith = (x) => { const c = Buffer.concat([Buffer.from('XMP '), Buffer.alloc(4), x, x.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]); c.writeUInt32LE(x.length, 4); const head = w02.subarray(0, xi), tail = w02.subarray(xi + 8 + w02.readUInt32LE(xi + 4) + (w02.readUInt32LE(xi + 4) & 1)); const b = Buffer.concat([head, c, tail]); b.writeUInt32LE(b.length - 8, 4); return b; };
  const uuidBox = (x) => Buffer.concat([be(8 + 16 + x.length), Buffer.from('uuid'), XMP_UUID, x]);
  const png = fs.readFileSync(path.join(DEV, 'p02-xmp.png'));
  const carriers = {
    jpg: (x) => withSegs(app(0xe1, Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0'), x]))),
    png: (x) => Buffer.concat([png.subarray(0, 33), pchunk('iTXt', Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\0\0\0\0'), x])), png.subarray(33)]),
    webp: webpWith,
    mp4: (x) => Buffer.concat([fs.readFileSync(path.join(DEV, 'm04-nogps.mp4')), uuidBox(x)]),
    heic: (x) => Buffer.concat([fs.readFileSync(path.join(DEV, 'h01-basic.heic')), uuidBox(x)]),
  };
  let n = 0;
  for (const city of ['서울특별시', 'Москва', 'Café 🌊 Bay', 'Zxqville']) for (const [ext, make] of Object.entries(carriers)) for (const form of ['utf8', 'utf16', 'entities']) {
    if (form !== 'utf8' && ext !== 'jpg') continue;
    const xml = xmpOf(city, form === 'entities' ? ent(city) : null);
    const x = form === 'utf16' ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]) : Buffer.from(xml);
    const r = await M.stripLocation(new Blob([make(x)]), `place.${ext}`);
    ok(!r.unchanged && r.warnings.includes('place') && r.places.includes(city), `place ${city} ${ext} ${form}: ${JSON.stringify([r.warnings, r.places])}`);
    n++;
  }
  caseRows.push(`place names: Korean, Cyrillic, emoji and an English control x JPG/PNG/WebP/MP4/HEIC, plus UTF-16 and entity forms in JPG: ${n} pairs reported`);
}
{ // ISO 6709 forms the net finds in a JPG comment: decimal degrees, degrees and minutes, with seconds, whole numbers
  for (const t of ['+37.57+126.98/', '+3733.99+12658.68/', '+373359.4+1265841.2/', '+37+127/', '-33.8688+151.2093+58.0/']) {
    const r = await M.stripLocation(new Blob([withSegs(app(0xfe, Buffer.from('at ' + t)))]), 'iso.jpg');
    ok(r.unchanged && r.warnings.includes('unread'), `ISO 6709 ${t}: ${r.warnings}`);
  }
  for (const t of ['version 1.2.3', 'ISO 100 f/2.8 1/125', '2026-11-30 12:00', '+12 345', 'tel +82-2-123-4567']) {
    const r = await M.stripLocation(new Blob([withSegs(app(0xfe, Buffer.from(t)))]), 'noiso.jpg');
    ok(!r.warnings.includes('unread'), `not a position: ${t}`);
  }
  caseRows.push('ISO 6709: 5 position forms found, 5 ordinary number texts not');
}
{ // linear: unclosed tokens of growing size; time must grow about linearly (4x input -> under 8x time, square is 16x;
  // tests/timing.mjs: the smallest of 3 runs, not compared when both are under 20 ms; 250 ms only as a ceiling)
  const t = (k) => { const f = withSegs(app(0xe1, Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0'), Buffer.from('<?x '.repeat(k))]))); return async () => { try { await M.stripLocation(new Blob([f]), 'lin.jpg'); } catch {} }; };
  const { a, b } = await linear(ok, { name: 'scanner: unclosed processing instructions', make: t, sizes: [4000, 16000], ratio: 8, cap: 250 });
  caseRows.push(`scanner: unclosed processing instructions 16 KB ${a.toFixed(1)} ms, 64 KB ${b.toFixed(1)} ms`);
}
fs.rmSync(TMP, { recursive: true, force: true });
console.log(rows.join('\n'));
console.log(caseRows.join('\n'));
console.log(`location-meta: ${n} assertions passed (${rows.length} development files, 5 refusals, 2 built cases, ${caseRows.length} review, limit and variant cases)`);
