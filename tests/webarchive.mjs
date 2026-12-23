// Node checks of Webarchive Viewer's readers (src/webarchive/), against an independent reading (research/webarchive-viewer/
// judge.py: Python's plistlib and email package) of the test files of research/webarchive-viewer/make_cases.py (written by
// plistlib and the email package, byte-level hostile property lists, and the files WebKit, Chromium and textutil made).
//   every value of every property list, as plistlib reads it; every file of every archive (address, type, frame, role,
//   length, SHA-256) as the judge lists it; each refused file with its own error code
//   the page made for the frame: nothing that runs or loads (no script, handler, javascript:, outside address in a
//   picture or style), the pictures and styles put in, frames, character sets
//   every element, visible word, style rule, title, frame, formula and drawing of each page against the page as saved, by a second
//   reading (research/webarchive-viewer/check_page.py), and that this reading sees each kind of loss put in on purpose
//   the saved copy (Save HTML) as the worker writes it; pages that try each way their own text goes into the frame
//   the tables and limits in the page text (content/en/webarchive-viewer.md) against the tool's own output
//   file names (folders, device names, direction marks, Unicode forms), the sentences for every counted value
//   time: inputs of 100,000 and 300,000 opening tokens (url(, @import, @font-face, <img, <iframe, <svg) grow linearly
// node tests/webarchive.mjs   (exit code 0 when all pass)
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readPlist, plistKind } from '../src/webarchive/plist.js';
import { openArchive, saveList, READ_LIMITS } from '../src/webarchive/read.js';
import { LIMITS as PLIST_LIMITS } from '../src/webarchive/plist.js';
import { makePage, quirks, PAGE_LIMITS, QUIRKS_CSS } from '../src/webarchive/page.js';
import { nameOf, uniqueNames } from '../src/webarchive/names.js';
import { pageNotes } from '../src/webarchive/notes.js';
import { safeHtml } from '../src/mail/safe-html.js';
import { TOOLS } from '../tools.mjs';
import { linear } from './timing.mjs';
import { SAME, UNSEEN, LEFT } from '../src/webarchive/elements.js';
import { workerJob, pageCode } from './hostile-seeds/limits.mjs';
import { doors, doorShapes, webarchive } from './hostile-seeds/webarchive-viewer.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RES = path.join(HERE, '..', 'research', 'webarchive-viewer');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-webarchive-'));
const out = [];
// counts of safeHtml that page.js leaves nothing for (0 in every page of the test files, below)
const NOT_LEFT_TO_IT = { other: 'page.js takes these elements out before and counts them (counts.leftOut)', cidMissing: 'page.js looks the picture up before (counts.picturesMissing)', cidNotDrawn: 'as cidMissing' };
try {
  execFileSync('python3', ['-I', path.join(RES, 'make_cases.py'), DIR], { stdio: 'ignore' });
  const judge = JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'judge.py'), DIR], { encoding: 'utf8', maxBuffer: 1 << 28 }));
  const cases = JSON.parse(fs.readFileSync(path.join(DIR, 'cases.json'), 'utf8'));
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const realHex = (x) => { const d = new DataView(new ArrayBuffer(8)); d.setFloat64(0, x); return [...new Uint8Array(d.buffer)].map((v) => v.toString(16).padStart(2, '0')).join(''); };
  const canon = (v) => {
    if (v instanceof Map) return { dict: [...v].map(([k, x]) => [k, canon(x)]) };
    if (Array.isArray(v)) return { array: v.map(canon) };
    if (v instanceof Uint8Array) return { data: [v.length, sha(v)] };
    if (typeof v === 'boolean' || typeof v === 'string') return v;
    if (typeof v === 'bigint') return { int: v.toString() };
    if (typeof v === 'number') return Number.isInteger(v) && !Object.is(v, -0) ? { int: String(v) } : { real: realHex(v) };
    if (v && 'uid' in v) return { uid: v.uid };
    if (v && 'date' in v) return { date: v.date };
    return v;
  };

  // ---- 1. reading: values, files, refusals ----
  let values = 0, files = 0, refused = 0;
  for (const c of cases) {
    const b = new Uint8Array(fs.readFileSync(path.join(DIR, c.file)));
    const j = judge[c.file];
    const a = openArchive(b);
    if (c.error) {
      assert.ok(a.error, `${c.file}: should be refused`);
      assert.equal(a.error.code, c.error, `${c.file}: error code`);
      if (j.value) { assert.deepEqual(canon(readPlist(b)), j.value, `${c.file}: values`); values++; }
      refused++;
      continue;
    }
    assert.ok(!j.error, `${c.file}: judge ${j.error}`);
    assert.ok(!a.error, `${c.file}: ${JSON.stringify(a.error)}`);
    if (c.kind !== 'mht') { assert.ok(plistKind(b)); assert.deepEqual(canon(readPlist(b)), j.value, `${c.file}: every value as plistlib reads it`); values++; }
    assert.equal(a.frames.length, j.frames, `${c.file}: frames`);
    assert.equal(a.files.length, j.files.length, `${c.file}: files`);
    a.files.forEach((r, k) => {
      const e = j.files[k];
      // text parts of .mht with line ends as LF (judge.py: Python's reading of quoted-printable ends lines with LF)
      const data = e.lf ? Buffer.from(Buffer.from(r.data).toString('latin1').split('\r\n').join('\n'), 'latin1') : r.data;
      const got = { url: r.url, mime: r.mime, role: r.role, len: data.length, sha256: sha(data) };
      const want = { url: e.url, mime: e.mime, role: e.role, len: e.len, sha256: e.sha256 };
      if (c.kind !== 'mht') { got.encoding = r.encoding; got.frameName = r.frameName; got.frame = r.frame; want.encoding = e.encoding; want.frameName = e.frameName; want.frame = e.frame; }
      else { got.cid = r.cid; want.cid = e.cid; }
      assert.deepEqual(got, want, `${c.file}: file ${k}`);
      files++;
    });
  }
  out.push(`read: ${cases.length - refused} archives, ${files} files inside (address, type, frame, length, SHA-256) and ${values} property lists value by value as Python's plistlib and email package read them; ${refused} bad files refused with their own code`);

  // ---- 2. the page for the frame ----
  const open = (f) => openArchive(new Uint8Array(fs.readFileSync(path.join(DIR, f))));
  const bad = (html) => {
    const found = [];
    if (/<script/i.test(html)) found.push('script');
    if (/\son[a-z]+\s*=/i.test(html)) found.push('handler');
    if (/javascript:/i.test(html)) found.push('javascript:');
    if (/<(iframe|frame|object|embed|form|input|button|base|meta|link)\b/i.test(html)) found.push('element');
    for (const m of html.matchAll(/\b(src|background|poster|srcset|action)\s*=\s*"([^"]*)"/gi)) if (!/^(data:image\/(png|gif|jpeg|webp|bmp);base64,|cid:)/i.test(m[2])) found.push(m[1] + '=' + m[2].slice(0, 40));
    for (const m of html.matchAll(/url\(\s*"?([^")]*)/gi)) if (!/^data:image\/(png|gif|jpeg|webp|bmp|svg\+xml|avif);base64,/i.test(m[1])) found.push('url(' + m[1].slice(0, 40));
    return found;
  };
  let pages = 0;
  const made = []; // what check_page.py reads
  for (const c of cases.filter((x) => !x.error)) {
    const a = open(c.file);
    for (let n = 0; n < a.frames.length; n++) {
      const p = makePage(a, n);
      if (p.view) for (const k of Object.keys(NOT_LEFT_TO_IT)) assert.equal(p.view.blocked[k], 0, `${c.file} ${n}: safeHtml counts ${k}, which no sentence gives`);
      assert.ok(!p.error, `${c.file} frame ${n}: ${JSON.stringify(p.error)}`);
      assert.deepEqual(bad(p.html), [], `${c.file} frame ${n}: nothing that runs or loads`);
      made.push({ file: c.file, frame: n, html: p.html, css: p.css, root: p.root, title: p.title, counts: p.counts, forms: p.view.blocked.forms });
      pages++;
    }
  }
  const p1 = makePage(open('p01-basic.webarchive'), 0);
  assert.equal(p1.counts.pictures, 2, 'p01: the picture and the CSS background'); assert.equal(p1.counts.styles, 1, 'p01: the linked sheet');
  assert.ok(p1.html.includes('href="https://example.test/dir/p/other.html"'), 'p01: a relative link made absolute');
  assert.ok(p1.html.includes('href="#mail-x"') && p1.html.includes('id="mail-x"'), 'p01: a link to a place in the page');
  assert.ok(/color:\s*#036/.test(p1.html), 'p01: the sheet is in');
  const pX = makePage(open('p02-basic-xml.webarchive'), 0);
  assert.equal(pX.html, p1.html, 'p02 (XML form) gives the same page as p01 (binary form)');
  const a3 = open('p03-frames.webarchive'), p3 = makePage(a3, 0);
  assert.equal(p3.counts.frames, 2); assert.ok(p3.html.includes('Frame 1: https://example.test/dir/f/inner.html')); assert.ok(p3.html.includes('Frame ?: https://example.test/dir/f/missing.html'));
  assert.ok(makePage(a3, 1).html.includes('inner frame') && makePage(a3, 2).html.includes('deep frame') && makePage(a3, 2).counts.pictures === 1, 'p03: frames of frames with their pictures');
  // (똠, a CP949 letter outside EUC-KR, is checked in the browser: Node's TextDecoder('euc-kr') does not know it, browsers do; tests/webarchive-e2e.cjs)
  assert.ok(makePage(open('p04-euc-kr.webarchive'), 0).text.includes('한글 시험 문장입니다.'), 'p04: EUC-KR as the archive says, not the page\'s own meta');
  assert.ok(makePage(open('p05-meta-charset.webarchive'), 0).text.includes('表示の確認'), 'p05: <meta charset> when the archive names none');
  const s07 = makePage(open('s07-shift-jis.webarchive'), 0);
  assert.ok(s07.text.includes('今週のお知らせ'), 's07: WebKit stores the page as UTF-8 and says so, its own meta says Shift_JIS: the archive wins');
  const p7 = makePage(open('p07-attack.webarchive'), 0);
  assert.ok(p7.view.blocked.scripts >= 1 && p7.view.blocked.handlers >= 3 && p7.view.blocked.forms >= 1 && p7.view.blocked.refresh === 1, 'p07: attacks counted');
  // its <base href> sends "a.svg" to the other site, as a browser would read it: not taken from the archive
  assert.equal(p7.counts.svg, 1); assert.equal(p7.counts.vector, 0, 'p07: <base> points a.svg elsewhere'); assert.ok(p7.counts.picturesMissing >= 2);
  const svgs = [...p7.html.matchAll(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/g)].map((m) => Buffer.from(m[1], 'base64').toString('utf8'));
  assert.equal(svgs.length, 1, 'p07: the SVG written in the page');
  assert.ok(!/onload/i.test(svgs.find((x) => x.includes('<circle'))), 'p07: no handler in the drawing taken from the page');
  const s06 = makePage(open('s06-pictures.webarchive'), 0);
  assert.ok(s06.counts.vector === 1 && s06.counts.svgShown === 1 && s06.counts.picturesMissing === 1, 's06: SVG file, inline icon, the one picture not saved');
  assert.equal(makePage(open('s02-import-font.webarchive'), 0).fonts.length, 1, 's02: the font of the archive');
  assert.ok(makePage(open('s09-canvas.webarchive'), 0).scriptMade, 's09: a page drawn by its script');
  assert.ok(!makePage(open('s05-script-made.webarchive'), 0).scriptMade, 's05: WebKit saved what the script wrote');
  assert.equal(quirks('<html>'), true); assert.equal(quirks('<!DOCTYPE html>'), false);
  assert.equal(makePage(open('s04-table.webarchive'), 0).quirks, true, 's04: no DOCTYPE, quirks mode');
  const m2 = makePage(open('m02-start-param.mht'), 0);
  assert.ok(m2.html.includes('MHT page') && m2.counts.pictures === 2 && m2.counts.styles === 1, 'm02: the start parameter names the page; Content-Location and Content-ID pictures');
  { // an SVG drawing written in the page takes the page's rules that name its classes, not the whole sheet
    const html = '<style>.chart .bar{fill:#c00}.other{color:red}:root{--x:1}</style><svg class="chart"><rect class="bar" width="5" height="5"/></svg>';
    const p = makePage({ kind: 'webarchive', notices: [], files: [], frames: [{ n: 0, parent: -1, name: '', main: { url: 'https://example.test/', encoding: 'utf-8', data: new TextEncoder().encode(html), n: 0, role: 'page' }, resources: [] }] }, 0);
    const d = Buffer.from(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/.exec(p.html)[1], 'base64').toString('utf8');
    assert.ok(d.includes('.chart .bar{fill:#c00}') && d.includes(':root{--x:1}') && !d.includes('.other'), 'inline SVG: its rules only: ' + d);
  }
  { // review 2026-12-03: an @import chain of 8 levels, 14 imports each, is put in once per sheet
    // (each sheet once: 9 sheets put in, not 14^8 copies; the count of the repeats is what shows it)
    const p = makePage(open('p13-import-chain.webarchive'), 0);
    assert.ok(p.counts.importsNotUsed === 8 * 13 && /\.c8\{color:#080\}/.test(p.html), `p13: ${p.counts.importsNotUsed} imports not put in again`);
    assert.deepEqual([p.view.blocked.external, p.view.blocked.cssImports], [0, 0], 'p13: they are in the file, not addresses on the web');
    out.push(`@import chain 14 × 8 levels: ${p.counts.importsNotUsed} repeated imports not put in again, each sheet once`);
  }
  { // review 2026-12-03: one 100 KB picture named by 1,000 resources is saved once
    const a = open('p14-shared-data.webarchive');
    assert.equal(a.files.filter((r) => r.same >= 0).length, 999, 'p14: 999 files share the first one\'s bytes');
    assert.deepEqual(a.notices.find((x) => x.code === 'same-data'), { code: 'same-data', count: 999 });
    const sv = saveList(a.files, a.files.map((r) => r.n), 1024 * 1024 * 1024);
    const size = fs.statSync(path.join(DIR, 'p14-shared-data.webarchive')).size;
    assert.ok(sv.keep.length === 2 && sv.same === 999 && sv.total <= size, `p14: saved ${sv.total} B from a ${size} B file`);
    assert.deepEqual(saveList(a.files, [0, 1], 1000).error, { code: 'save-big', total: a.files[0].data.length + a.files[1].data.length, max: 1000 }, 'a sum over the limit is refused before any Blob');
    const p = makePage(a, 0);
    assert.equal(p.view.pictures.length, 1, 'p14: one picture for the 1,000 names of the same bytes');
    out.push(`same bytes: 1,000 entries of one 100 KB picture in a ${size} B file save ${sv.total} B (999 counted as the same), and draw one picture`);
  }
  { // review 2026-12-03: font family names that try to leave their string are not used
    const p = makePage(open('p15-font-names.webarchive'), 0);
    assert.equal(p.counts.fontsBadName, 5, 'p15: 5 names refused');
    assert.ok(p.fonts.every((f) => /^[\p{L}\p{N} _.\-]+$/u.test(f.family)) && p.fonts.length === 50 && new Set(p.fonts.map((f) => f.n)).size === 1, 'p15: 50 good names of one font file');
    assert.ok(!/position:\s*fixed/.test(p.html), 'p15: no rule from a name in the page');
  }
  { // review 2026-12-03 (2nd): data objects whose offsets point into one region, so their bytes overlap. Made here byte
    // by byte (a few hundred KB; nothing large is made): the sum of the files is refused before any Blob, the overlaps are
    // counted, and the pictures made for the frame stop at their limit
    const overlapArchive = (count, len, html) => {
      const objs = [], enc = new TextEncoder();
      const str = (t) => { const b = enc.encode(t); return b.length < 15 ? [0x50 | b.length, ...b] : [0x5f, 0x11, b.length >> 8, b.length & 255, ...b]; };
      const u16 = (n) => [n >> 8, n & 255];
      const add = (bytes) => objs.push(bytes) - 1;
      const dict = (pairs) => [0xdf, 0x11, ...u16(pairs.length), ...pairs.flatMap((x) => u16(x[0])), ...pairs.flatMap((x) => u16(x[1]))];
      const K = { url: add(str('WebResourceURL')), data: add(str('WebResourceData')), mime: add(str('WebResourceMIMEType')), main: add(str('WebMainResource')), subs: add(str('WebSubresources')) };
      const png = add(str('image/png'));
      const page = enc.encode(html);
      const mainData = add([0x4f, 0x12, 0, (page.length >> 16) & 255, (page.length >> 8) & 255, page.length & 255, ...page]);
      const main = add(dict([[K.url, add(str('https://x.test/p.html'))], [K.data, mainData], [K.mime, add(str('text/html'))]]));
      const region = objs.length; // object numbers region .. region+count-1: the overlapping data objects (placed below)
      for (let i = 0; i < count; i++) objs.push(null);
      const subs = [];
      for (let i = 0; i < count; i++) subs.push(add(dict([[K.url, add(str('https://x.test/i' + i + '.png'))], [K.data, region + i], [K.mime, png]])));
      const arr = add([0xaf, 0x11, ...u16(subs.length), ...subs.flatMap(u16)]);
      const top = add(dict([[K.main, main], [K.subs, arr]]));
      // write: header, every object but the region, then the region: a header every 6 bytes, each claiming len bytes
      const parts = [enc.encode('bplist00')], offs = new Array(objs.length);
      let at = 8;
      objs.forEach((o, i) => { if (o) { offs[i] = at; parts.push(Uint8Array.from(o)); at += o.length; } });
      const regionAt = at, regionBytes = new Uint8Array(6 * count + len);
      for (let i = 0; i < count; i++) { offs[region + i] = regionAt + 6 * i; regionBytes.set([0x4f, 0x12, (len >>> 24) & 255, (len >> 16) & 255, (len >> 8) & 255, len & 255], 6 * i); }
      parts.push(regionBytes); at += regionBytes.length;
      const table = new Uint8Array(offs.length * 4); offs.forEach((o, i) => { table[4 * i] = o >>> 24; table[4 * i + 1] = (o >> 16) & 255; table[4 * i + 2] = (o >> 8) & 255; table[4 * i + 3] = o & 255; });
      const trailer = new Uint8Array(32); trailer[6] = 4; trailer[7] = 2;
      const dv = new DataView(trailer.buffer); dv.setBigUint64(8, BigInt(objs.length)); dv.setBigUint64(16, BigInt(top)); dv.setBigUint64(24, BigInt(at));
      parts.push(table, trailer);
      const total = parts.reduce((n, p) => n + p.length, 0), out = new Uint8Array(total);
      let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
      return out;
    };
    const shapes = [['300 × 300,000 B', 300, 300000], ['3,000 × 350,000 B', 3000, 350000]];
    const said = [];
    for (const [label, count, len] of shapes) {
      const bytes = overlapArchive(count, len, '<p>' + Array.from({ length: 40 }, (_, i) => `<img src="i${i}.png">`).join('') + '</p>');
      const a = openArchive(bytes);
      assert.ok(!a.error, label + ': ' + JSON.stringify(a.error));
      const claimed = a.files.reduce((n, r) => n + r.data.length, 0);
      assert.ok(claimed > bytes.length * 100, `${label}: the entries claim ${claimed} B from a ${bytes.length} B file`);
      assert.deepEqual(a.notices.find((x) => x.code === 'overlap-data'), { code: 'overlap-data', count: count - 1 }, label + ': overlaps counted');
      const sv = saveList(a.files, a.files.map((r) => r.n), 1024 * 1024 * 1024, bytes.length);
      assert.equal(sv.error && sv.error.code, 'save-overlap', label + ': refused before any Blob');
      assert.ok(sv.error.total === claimed && sv.error.size === bytes.length && sv.error.overlapping === count - 1, label + ': ' + JSON.stringify(sv.error));
      // one file alone is within the file
      assert.ok(!saveList(a.files, [1], 1024 * 1024 * 1024, bytes.length).error, label + ': one file can be saved');
      // the frame: 40 pictures referenced; with the picture limit lowered to 1 MB of data: text, the rest is left out and counted
      const keep = PAGE_LIMITS.pictureChars; PAGE_LIMITS.pictureChars = 1024 * 1024;
      try {
        const p = makePage(a, 0);
        assert.ok(p.counts.picturesOverLimit > 0 && p.counts.pictures * len * 4 / 3 <= 1024 * 1024 + len * 4 / 3, `${label}: pictures stop at the limit (${p.counts.pictures} made, ${p.counts.picturesOverLimit} left out)`);
      } finally { PAGE_LIMITS.pictureChars = keep; }
      said.push(`${label}: ${bytes.length} B file, entries claim ${claimed} B, ZIP refused (${count - 1} overlapping)`);
    }
    // the samples written by WebKit, Chromium, textutil and plistlib have no overlapping data
    for (const c of cases.filter((x) => !x.error)) assert.ok(!open(c.file).notices.some((x) => x.code === 'overlap-data'), c.file + ': no overlap');
    out.push('overlapping data: ' + said.join('; ') + '; no overlap in any sample file');
  }
  { // the sentences of the limits say the limits the readers use
    const S0 = TOOLS.find((t) => t.id === 'webarchive-viewer').strings.en;
    const n = (x) => Number(x).toLocaleString('en-US');
    for (const v of [n(READ_LIMITS.resources), n(READ_LIMITS.frameDepth), n(PLIST_LIMITS.objects), n(PLIST_LIMITS.depth)]) assert.ok(S0.waLimit.includes(v), `waLimit names ${v}`);
    const h9 = open('h09-mht-parts.mht');
    assert.equal(h9.error.code, 'limit'); assert.equal(h9.error.limit, 'parts'); assert.ok(h9.error.max >= 20000, 'h09: the MIME part limit with its value');
    // the nesting limit on the binary path (the limit case of the hostile harness is an XML property list): arrays of
    // one element inside each other, one deeper than the limit and at it; 1-byte references and offsets
    const nested = (levels) => {
      const objs = Array.from({ length: levels }, (_, i) => [0xa1, i + 1]).concat([[0x09]]);
      const offs = []; let at = 8; for (const o of objs) { offs.push(at); at += o.length; }
      const trailer = new Uint8Array(32); trailer[6] = 2; trailer[7] = 1;
      const dv = new DataView(trailer.buffer); dv.setBigUint64(8, BigInt(objs.length)); dv.setBigUint64(16, 0n); dv.setBigUint64(24, BigInt(at));
      return Uint8Array.from([...new TextEncoder().encode('bplist00'), ...objs.flat(), ...offs.flatMap((o) => [o >> 8, o & 255]), ...trailer]);
    };
    let deep = null; try { readPlist(nested(PLIST_LIMITS.depth + 2)); } catch (e) { deep = e; }
    assert.ok(deep && deep.code === 'limit' && deep.detail.limit === 'depth' && deep.detail.max === PLIST_LIMITS.depth, `binary property list nested past the limit: refused as the depth limit with its value (${deep && JSON.stringify({ code: deep.code, ...deep.detail, m: deep.message })})`);
    let v = readPlist(nested(PLIST_LIMITS.depth - 2)); for (let i = 0; i < PLIST_LIMITS.depth - 2; i++) v = v[0];
    assert.equal(v, true, 'binary property list nested under the limit: read to its last value');
    out.push(`plist depth: a binary list ${PLIST_LIMITS.depth + 2} deep refused as the depth limit, ${PLIST_LIMITS.depth - 2} deep read`);
  }
  { // the frame script of this tool and of XML + XSLT Viewer / Email File Viewer: the link rules are the same text
    const cut = (f) => { const t = fs.readFileSync(path.join(HERE, '..', 'src', f), 'utf8'); const a = t.indexOf('  const follow = (e) => {'), b = t.indexOf("document.addEventListener('auxclick', follow, true);"); assert.ok(a > 0 && b > a, f); return t.slice(a, b); };
    assert.equal(cut('webarchive-frame.js'), cut('xslt-frame.js'), 'src/webarchive-frame.js and src/xslt-frame.js: the link handling is the same (change both)');
    for (const f of ['webarchive-frame.js', 'xslt-frame.js']) assert.ok(fs.readFileSync(path.join(HERE, '..', 'src', f), 'utf8').includes("if (e.source !== parent || !e.data || typeof e.data !== 'object') return;"), f + ': only the parent\'s messages');
    const tool = fs.readFileSync(path.join(HERE, '..', 'src', 'tools', 'webarchive-viewer.js'), 'utf8'), mail = fs.readFileSync(path.join(HERE, '..', 'src', 'tools', 'email-file-viewer.js'), 'utf8');
    for (const x of ["f.addEventListener('load', () => { if (++loads > 1) renew(st); });", "sandbox: 'allow-scripts allow-modals', referrerpolicy: 'no-referrer'", '}, 10000);']) assert.ok(tool.includes(x) && mail.includes(x), 'the frame is made again as Email File Viewer makes it: ' + x);
    out.push('frame scripts: the link handling of src/webarchive-frame.js is the text of src/xslt-frame.js; the frame is made again on a second load as in Email File Viewer');
  }
  { // a page longer than PAGE_LIMITS.html is cut, and says so
    const big = '<p>' + 'x'.repeat(16 * 1024 * 1024 + 10) + '</p>';
    const p = makePage({ kind: 'webarchive', notices: [], files: [], frames: [{ n: 0, parent: -1, name: '', main: { url: 'https://example.test/', encoding: 'utf-8', data: new TextEncoder().encode(big), n: 0, role: 'page' }, resources: [] }] }, 0);
    assert.equal(p.cut, true, 'a page over 16 M characters is cut and flagged');
  }
  { // review 2026-12-23: what a page is cut at is said, and its end is not lost without a word
    const lone = (html) => makePage({ kind: 'webarchive', notices: [], files: [], frames: [{ n: 0, parent: -1, name: '', main: { url: 'https://example.test/', encoding: 'utf-8', data: new TextEncoder().encode(html), n: 0, role: 'page' }, resources: [] }] }, 0);
    const keep = { ...PAGE_LIMITS };
    try {
      PAGE_LIMITS.tokens = 1000;
      assert.deepEqual([lone('<p>x'.repeat(400)).cut, lone('<p>x'.repeat(600)).cut], [false, true], 'more tags than are read: cut and flagged');
      Object.assign(PAGE_LIMITS, keep, { written: 20000 });
      const p = lone('<input>'.repeat(1000));
      assert.ok(!p.error && p.cut && p.html.includes('wa-e-input'), 'stand-ins longer than the page: cut and flagged, not refused');
      assert.equal(lone('<iframe src="a"></iframe>'.repeat(400)).cut, true, 'a box cut in its words');
      Object.assign(PAGE_LIMITS, keep, { svgTaken: 20000 });
      const d = lone('<svg><defs>' + Array.from({ length: 200 }, (_, i) => `<g id="d${i}">`).join('') + '</defs></svg>' + Array.from({ length: 200 }, (_, i) => `<svg><use href="#d${i}"/><path d="M${i} 0"/></svg>`).join('')).counts;
      assert.ok(d.svg === 201 && d.svgEmpty === 1 && d.svgShown + d.svgMissing > 0 && d.svg - d.svgEmpty - d.svgShown - d.svgMissing > 100, 'shapes taken past the limit: those drawings are counted as not drawn: ' + JSON.stringify(d));
    } finally { Object.assign(PAGE_LIMITS, keep); }
    assert.equal(PAGE_LIMITS.written, Number(/^const LIMIT = (\d+) \* 1024 \* 1024;/m.exec(fs.readFileSync(path.join(HERE, '..', 'src/mail/safe-html.js'), 'utf8'))[1]) * 1024 * 1024, 'a page is cut where safeHtml would refuse it');
  }
  const many = open('p08-many.webarchive');
  assert.equal(makePage(many, 0).counts.pictures, 1, 'p08: 3,000 addresses of one stored picture are one picture');
  out.push(`page: ${pages} pages and frames with no script, handler, javascript:, element that loads, or outside address left; pictures, sheets, fonts, frames, character sets and quirks mode as each file says`);

  // ---- 2b. the pages against the pages as saved, read a second time (check_page.py) ----
  const second = (list) => { fs.writeFileSync(path.join(DIR, 'pages.json'), JSON.stringify(list)); return JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check_page.py'), DIR], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 120000 })); };
  {
    const r = second(made);
    assert.deepEqual(r.errors, [], 'check_page.py: every element is shown, said or of a kind that shows nothing; the words seen and the style rules are the same');
    assert.ok(r.pages === pages && r.elements > 3000 && r.selectors >= 75 && r.drawings >= 10, JSON.stringify({ ...r, errors: 0 }));
    // it sees a loss of each kind: one page changed at a time, the way a mistake here would change it
    const change = (file, f) => { const m = JSON.parse(JSON.stringify(made.find((x) => x.file === file))); const before = JSON.stringify(m); f(m); assert.ok(JSON.stringify(m) !== before, `${file}: changed (${f})`); return m; };
    const broken = {
      'a hidden part in view': [change('p16-hidden.webarchive', (m) => { m.html = m.html.replace('class="wa-hidden wa-a', 'class="wa-a'); }), /words seen|is seen/],
      'the hidden rule before the display of the stand-ins': [change('p16-hidden.webarchive', (m) => { m.css = ':where(.wa-hidden){display:none}' + m.css.replace(':where(.wa-hidden){display:none}', ''); }), /HIDDEN-2 is seen/],
      'the class of <html> lost': [change('p16-hidden.webarchive', (m) => { m.root.html = {}; }), /HIDDEN-8 is seen/],
      'a rule that matches nothing': [change('p16-hidden.webarchive', (m) => { m.html = m.html.replace('body.theme-d > .t2', 'body.theme-d \\3e  .t2'); }), /selector|words seen/],
      'an element gone': [change('p22-elements.webarchive', (m) => { m.html = m.html.replace(/<acronym class="[^"]*wa-e-video"[^>]*><\/acronym>/, ''); }), /elements:/],
      'a tag gone, its words kept': [change('p22-elements.webarchive', (m) => { m.html = m.html.replace('<acronym class="wa-e wa-e-label">W-label</acronym>', 'W-label'); }), /elements:/],
      'a player not counted': [change('p22-elements.webarchive', (m) => { m.counts.leftOut--; m.counts.leftOutKinds.shift(); }), /left out:/],
      'a frame not said to be missing': [change('p18-frames-missing.webarchive', (m) => { m.counts.framesMissing--; }), /frames not in the file/],
      'a title in the wrong characters': [change('p20-title-1252.webarchive', (m) => { m.title = m.title.replace('\u00e9', '\ufffd'); }), /title:/],
      'a drawing without its shapes': [change('p23-sprite.webarchive', (m) => { m.counts.svgMissing = 0; m.counts.svgShown = 5; }), /name shapes that are not in them/],
      'what comes after a player that its <div> ends': [change('p25-ends.webarchive', (m) => { m.html = m.html.replace('<p>SHOWN-2</p>', ''); }), /SHOWN-2 is not seen/],
      'a picture in a drawing': [change('p25-ends.webarchive', (m) => { m.html = m.html.replace(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/g, (x, b) => 'data:image/svg+xml;base64,' + Buffer.from(Buffer.from(b, 'base64').toString('utf8').replace(/<img src="data:[^>]*>/, '')).toString('base64')); }), /pictures in a drawing: 0/],
      'the words of a drawing': [change('p25-ends.webarchive', (m) => { m.html = m.html.replace(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/g, (x, b) => 'data:image/svg+xml;base64,' + Buffer.from(Buffer.from(b, 'base64').toString('utf8').replace('DRAWN-4', '')).toString('base64')); }), /words in a drawing/],
      'a field in a drawing not counted': [change('p25-ends.webarchive', (m) => { m.counts.leftOut--; m.counts.leftOutKinds = m.counts.leftOutKinds.filter((x) => !/form field/.test(x)); }), /left out:/],
      'an option that is not the chosen one': [change('p22-elements.webarchive', (m) => { m.html = m.html.replace('W-chosen', 'NOT-first'); }), /NOT-first is seen/],
    };
    for (const [what, [m, says]] of Object.entries(broken)) { const e = second([m]).errors; assert.ok(e.some((x) => says.test(x)), `check_page.py sees ${what}: ${e.slice(0, 3).join(' | ') || 'no error'}`); }
    out.push(`second reading (Python html.parser and a selector engine): ${r.pages} pages, ${r.elements} elements each shown, said or of a kind that shows nothing; ${r.words} visible words and ${r.selectors} selectors the same as in the page as saved; ${r.drawings} drawings are XML with their shapes; ${Object.keys(broken).length} losses put in on purpose are all seen`);
  }
  { // a limit safeHtml gives has its own sentence with its value, and is not said to be a damaged file (review 2026-12-23)
    const { sentence } = await pageCode('webarchive-viewer', ['QUIET', 'LIMIT_WHAT', 'limitSize', 'sentence'], {});
    const says = sentence({ code: 'limit', limit: 'size', max: PAGE_LIMITS.written }, 'a.webarchive');
    assert.ok(/more data than this tool reads/.test(says) && !/damaged/.test(says), says);
    const S1 = TOOLS.find((t) => t.id === 'webarchive-viewer').strings.en, src = fs.readFileSync(path.join(HERE, '..', 'src/webarchive-worker.js'), 'utf8');
    // every code the worker gives for a page has a branch of its own in sentence(), but those that do mean a damaged file
    const damaged = S1.waDamaged.replace('{file}', 'a.webarchive');
    const codes = [...src.matchAll(/\berr\('([a-z-]+)'/g)].map((m) => m[1]).concat(/code: memory \? '(memory)' : '(failed)'/.exec(src).slice(1)).filter((c) => !['no-archive', 'bad-job'].includes(c)); // (these two are never asked for by the page)
    assert.ok(codes.length >= 4, codes.join(' '));
    for (const c of codes) assert.notEqual(sentence({ code: c, max: 1, total: 1 }, 'a.webarchive'), damaged, `the worker's error "${c}" has a sentence`);
    assert.ok(/a hidden frame has no box/.test(S1.waNoteFrames) && /a hidden frame has no box/.test(S1.waNoteFramesMissing) && /a hidden frame has no box/.test(S1.waNoteFramesCopy), 'a hidden frame is not said to have a box');
  }
  { // the element list is safeHtml's own (src/mail/safe-html.js KEEP): one added or taken away there has to be looked at here
    const t = fs.readFileSync(path.join(HERE, '..', 'src/mail/safe-html.js'), 'utf8'), k = /const KEEP = new Set\(\(([\s\S]*?)\)\.split\(' '\)\)/.exec(t);
    assert.ok(k, 'safeHtml KEEP');
    assert.deepEqual([...SAME].sort(), [...k[1].matchAll(/'([^']*)'/g)].map((m) => m[1]).join('').split(' ').sort(), 'elements.js SAME is the list of safeHtml');
    for (const x of SAME) assert.ok(!UNSEEN.has(x) && !LEFT[x], x + ': in one list only');
  }
  { // what goes into the frame has no <html>, <head> or <body> tag of its own, wherever a page writes them: their styles are
    // rules (page.js hints), and the frame's script puts the style attributes on only what is inside <body>
    const { forFrame } = await import('../src/mail-view.js');
    const S = 'style="color:red"', odd = [`<html ${S}><body ${S}><p>a</p><body style="background:#123" class="z"><html style="margin:9px" lang="ko"><p>b`, `<p>x<head ${S}><title>t</title></head><body ${S}>y`,
      `<HTML ${S}><HEAD ${S}><STYLE ${S}>p{color:red}</STYLE></HEAD><BODY ${S}>z`, `<svg><foreignObject><body ${S}>q</body></foreignObject></svg><math><mi><body ${S}>w`, `<textarea><body ${S}></textarea><title><body ${S}></title>`, `<frameset ${S}><frame src="a"></frameset><noframes><body ${S}>n</noframes>`];
    let pages = 0;
    const look = (what, a) => { if (a.error) return; for (let n = 0; n < a.frames.length; n++) { const p = makePage(a, n); if (p.error) continue; pages++; const m = /<\/?(?:html|head|body|frameset|title|meta|link|base|template|style)[\s/>]/i.exec(forFrame(p.html).html); assert.equal(m && m[0], null, `${what}, frame ${n}: a tag of the page's root in the frame's markup`); } };
    for (const f of fs.readdirSync(DIR).filter((x) => /\.(webarchive|mht)$/.test(x))) look(f, open(f));
    for (const [k, h] of [...Object.entries(doors), ...odd.entries()]) look('page ' + k, openArchive(webarchive(new TextEncoder().encode(h))));
    assert.ok(pages > 60, `${pages} pages looked at`);
  }
  { // pictures, a background and a font written in the page as data: addresses (2026-12-23: dropped, and said to be addresses on the web)
    const p = makePage(open('p17-data-uri.webarchive'), 0);
    assert.deepEqual([p.counts.pictures, p.counts.vector, p.counts.picturesNotShown, p.counts.fonts, p.counts.picturesMissing, p.view.blocked.external], [4, 2, 1, 1, 0, 0], 'p17: 3 pictures and a background shown, one that is no picture said, the font, nothing on the web');
    assert.ok(p.html.includes(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><circle r="4" cx="4" cy="4"/></svg>').toString('base64')), 'p17: the SVG written with %XX');
    assert.ok(p.fonts[0].family === 'Written' && p.fonts[0].data.length > 100000, 'p17: the bytes of the font');
    const rel = ['m03-relative.mht', 'm04-relative-page.mht'].map((f) => makePage(open(f), 0));
    for (const r of rel) assert.deepEqual([r.counts.pictures, r.counts.styles, r.counts.picturesMissing, r.counts.stylesMissing], [1, 1, 0, 0], 'm03, m04: an .mht with relative addresses');
  }
  { // the saved copy (Save HTML) as the worker writes it: what the frame shows, with its rules, and words that are true of the copy
    const words = { frame: 'Frame {n}: {name}. Choose it under Show', missing: 'Not in the file: {name}', nameless: '(none)', saved: 'Frame {n}: {name}. Not in this copy' };
    const job = async (f) => { const r = await workerJob('src/webarchive-worker.js', { type: 'open', file: new Blob([fs.readFileSync(path.join(DIR, f))]), labels: words }); assert.ok(r.page, f + ': ' + JSON.stringify(r.error)); return r.page; };
    const old = await job('p24-old-body.webarchive'), copy = old.saved.join('');
    assert.ok(old.quirks && copy.startsWith('<!DOCTYPE html>\n<html><head>') && copy.includes('table{font-weight:initial') && old.css[0].startsWith('table{font-weight:initial'), 'p24: the rules for a page without a DOCTYPE are in the copy as in the frame');
    assert.ok(copy.includes('<body class="old">') && copy.includes(old.css[1]) && copy.includes(':where(body){background-color:#ffffcc;color:navy;background-image:'), 'p24: the copy has the body\'s class, its colours and the rules of the stand-ins');
    const both = await job('p19-frames-both.webarchive'), c2 = both.saved.join('');
    assert.ok(both.html.includes('Choose it under Show') && !c2.includes('under Show') && c2.includes('Frame 1: https://example.test/dir/n/f.html. Not in this copy') && c2.includes('Not in the file: https://example.test/dir/n/gone.html'), 'p19: no Show in the copy');
    const lone = await job('p18-frames-missing.webarchive');
    assert.ok(!/under Show/.test(lone.html) && lone.html.includes('Not in the file: https://ads.example/x') && lone.html.includes('Not in the file: (none)'), 'p18: a frame that is not in the file is not offered');
    const data = (await job('p17-data-uri.webarchive')).saved.join('');
    assert.ok(/@font-face\{font-family:"Written";src:url\(data:font\/ttf;base64,/.test(data), 'p17: the font written in the page is in the copy');
    assert.equal((await job('p20-title-1252.webarchive')).title, 'Caf\u00e9 \u2014 it\u2019s \u201cok\u201d 2.0', 'p20: the title the page shows');
    out.push('saved copy as the worker writes it: the rules of the frame (no DOCTYPE, stand-ins, <body>), the font written in the page, no word about Show; titles in windows-1252 and EUC-KR with their references');
  }
  { // the page's own tables (content/en/webarchive-viewer.md) are what the tool gives for s01-article.webarchive
    const md = fs.readFileSync(path.join(HERE, '..', 'content/en/webarchive-viewer.md'), 'utf8'), S = TOOLS.find((t) => t.id === 'webarchive-viewer').strings.en;
    const table = (head) => { const l = md.split('\n'), a = l.findIndex((x) => x.startsWith(head)); assert.ok(a > 0, head); const rows = []; for (let i = a + 2; l[i].startsWith('|'); i++) rows.push(l[i].split('|').slice(1, -1).map((x) => x.replace(/[`*]/g, '').replace(/\u00a0/g, ' ').trim())); return rows; };
    // the list of buttons: each item starts with a button's own words, then the file it gives (or, for printing, the print window)
    const buttons = [...md.matchAll(/^- \*\*([^*]+)\*\* (?:gives `([^`]+)`|opens (your browser's print window))/gm)].map((m) => [m[1], m[2] || m[3]]);
    const common = fs.readFileSync(path.join(HERE, '..', 'src/common.js'), 'utf8'), at = common.indexOf('export function humanSize('), size = new Function(common.slice(at + 7, common.indexOf('\n}\n', at) + 2) + '\nreturn humanSize;')();
    const r = await workerJob('src/webarchive-worker.js', { type: 'open', file: new Blob([fs.readFileSync(path.join(RES, 'samples/s01-article.webarchive'))]), labels: {} });
    const KIND = { page: S.waKPage, picture: S.waKPicture, style: S.waKStyle };
    assert.deepEqual(table('| File inside |'), r.files.map((f) => [f.name, KIND[f.kind], f.type, size(f.size)]), 'the table of files is the tool\'s list');
    assert.ok(md.includes(`**${S.waFiles.split(':')[0].replace('{n}', r.files.length)}**`), 'the title of the list');
    const n = r.files.filter((f) => f.kind === 'picture').length, T2 = TOOLS.find((t) => t.id === 'webarchive-viewer');
    assert.ok(md.includes(`**${T2.run.en}** shows the page here.`), 'what Open page gives');
    assert.deepEqual(buttons, [[S.waSaveHtml, `${r.page.title}.html`], [S.waSaveText, `${r.page.title}.txt`], [S.waPrint, 'your browser\'s print window'],
      [S.waPics.replace('{n}', n), 's01-article-pictures.zip'], [S.waZip.replace('{n}', r.files.length), 's01-article-files.zip']], 'the list of buttons: their words and the names of the files');
    assert.equal(READ_LIMITS.resources, 20000); assert.equal(READ_LIMITS.size, 1024 * 1048576); assert.ok(md.includes('up to 1,024 MB with up to 20,000 files'), 'the limits in the text');
    assert.ok(PAGE_LIMITS.vectorBytes === 4 * 1048576 && md.includes('One over 4 MB') && PAGE_LIMITS.html === 16 * 1048576 && md.includes('about 16 million characters') && PAGE_LIMITS.tokens === 2e6 && md.includes('about 2 million tags and pieces of text'), 'the limits of a page in the text');
    assert.ok(/^table\{[^}]*font-size[^}]*text-align[^}]*\}img\[align=left i\]\{margin-right:3px\}img\[align=right i\]\{margin-left:3px\}$/.test(QUIRKS_CSS), 'a page without a DOCTYPE: the two rules the text names: ' + QUIRKS_CSS);
    assert.ok(md.includes(S.waFrameBoxMissing.split(':')[0]), 'the words of the box of a frame that is not in the file');
    out.push(`page text: its table of ${r.files.length} files and its list of ${buttons.length} buttons are what the tool gives for s01-article.webarchive; its limits are the reader's`);
  }
  { // pages that try each way their own text goes into the frame (tests/hostile-seeds/webarchive-viewer.mjs doors)
    const te = new TextEncoder(), lone = (html) => ({ kind: 'webarchive', notices: [], files: [], frames: [{ n: 0, parent: -1, name: '', main: { url: 'https://example.test/', encoding: 'utf-8', data: te.encode(html), n: 0, role: 'page' }, resources: [] }] });
    let drawings = 0;
    for (const [name, html] of Object.entries(doors)) {
      const p = makePage(lone(html), 0);
      assert.ok(!p.error, name);
      const all = p.html + (p.copy || '');
      // (words of the page may say anything: only tags and style sheets are looked at)
      const tags = (all.match(/<[a-z][^>]*>/gi) || []).join('\n'), css = (all.match(/<style>[\s\S]*?<\/style>/g) || []).join('\n');
      const bare = tags.replace(/="[^"]*"/g, '=""'), styles = css + [...tags.matchAll(/ style="([^"]*)"/g)].map((m) => m[1]).join('\n'); // (what an attribute holds is words, but for addresses and styles)
      assert.deepEqual([...bad(bare).filter((x) => !/=$/.test(x)), ...bad(tags).filter((x) => x !== 'handler'), ...bad(css.replace(/<\/?style>/g, '').replace(/"[^"]*"|'[^']*'/g, (s) => (/^.data:/.test(s) ? s : '""')))], [], `door ${name}: nothing that runs or loads`); // (words in the strings of a sheet are words)
      assert.equal((all.match(/<style/g) || []).length, (all.match(/<\/style>/g) || []).length, `door ${name}: each sheet ends where it should`);
      assert.ok(!/outside\.test/.test(css) && !/outside\.test/.test(tags.replace(/ (href|title)="[^"]*"/g, '')), `door ${name}: no address outside: ${/.{60}outside\.test.{20}/.exec(css + tags)}`);
      assert.ok(!/position\s*:\s*(fixed|sticky)/i.test(styles), `door ${name}: nothing over the page`);
      assert.ok(!/[<]|url\(|@import|expression|fixed/.test(p.css), `door ${name}: the tool's own rules are only its own`);
      assert.ok(Object.values(p.root).every((r) => Object.keys(r).every((k) => ['class', 'id', 'lang', 'dir'].includes(k))), `door ${name}: attributes of <html> and <body>`);
      for (const m of p.html.matchAll(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/g)) {
        const d = Buffer.from(m[1], 'base64').toString('utf8');
        if (d.includes('@import url(https://outside.test/i.css)') && d.startsWith('<svg xmlns=') && d.includes('<script>')) continue; // a data: picture as it was given: drawn as a picture, it runs and loads nothing (the browser test sees that)
        const parts = (d.match(/<[^>]*>/g) || []).join('');
        assert.ok(!/<script|\son[a-z]+=|<iframe|<set/i.test(parts.replace(/="[^"]*"/g, '=""')) && !/(href|to|values|from)="\s*(javascript|https?):/i.test(parts), `door ${name}: a drawing written in the page has no script: ${d.slice(0, 300)}`);
        drawings++;
      }
    }
    assert.ok(drawings >= 2, 'drawings looked at');
    out.push(`${Object.keys(doors).length} pages that try each way their own text goes into the frame (data: pictures, sheets and fonts, names, attr(), <html> and <body>, sizes, drawings, fields, what is left out, covering): nothing that runs, loads or covers; ${drawings} drawings without script`);
  }

  // ---- 3. names ----
  const a6 = open('p06-names.webarchive');
  const nm = uniqueNames(a6.files.map((r) => nameOf(r.url, r.mime, `file-${r.n + 1}`)));
  for (const n of nm) {
    assert.ok(!/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/.test(n), `name ${JSON.stringify(n)}`);
    assert.ok(!/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n), `device name ${n}`);
    assert.ok(n.length <= 120 && n.length > 0 && !/^[. ]|[. ]$/.test(n), `name ${n}`);
  }
  assert.equal(new Set(nm.map((n) => n.normalize('NFC').toLowerCase())).size, nm.length, 'names differ case-insensitively in NFC');
  assert.ok(nm.includes('_CON.png') && nm.includes('_nul.png') && nm.includes('_aux.tar.gz.png'), 'device names get _');
  assert.deepEqual(['con%20.txt', 'nul.%20.png', 'console.png'].map((x) => nameOf('https://x.test/' + x, x.endsWith('png') ? 'image/png' : 'text/plain')), ['_con.txt', '_nul.png', 'console.png'], 'device names followed by spaces or dots');
  assert.ok(nm.includes('agnp.exe.png'), 'direction mark taken out, and a picture named .exe gets .png');
  assert.ok(nm.some((n) => n === 'Café.png') && nm.some((n) => n === 'Café (2).png') && nm.some((n) => n === 'CAFÉ (3).PNG'), 'the same name in NFD and in capitals: numbered');
  out.push(`names: ${nm.length} names from hostile addresses with no folder, control, direction or reserved character, no device name, unique case-insensitively in NFC`);

  // ---- 4. a sentence for every counted value ----
  const S = TOOLS.find((t) => t.id === 'webarchive-viewer').strings.en;
  const fmt = (s, v) => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m));
  const zero = { counts: { pictures: 0, picturesMissing: 0, picturesNotShown: 0, picturesNotShownKinds: [], styles: 0, stylesMissing: 0, imports: 0, importsNotUsed: 0, fonts: 0, fontsMissing: 0, fontsOverLimit: 0, fontsBadName: 0, picturesOverLimit: 0, vector: 0, cssMissing: 0, scripts: 0, frames: 0, framesMissing: 0,
    svg: 0, svgShown: 0, svgEmpty: 0, svgMissing: 0, leftOut: 0, leftOutKinds: [], formulas: 0, unmatched: 0 },
    blocked: { external: 0, cssImports: 0, scripts: 0, handlers: 0, frames: 0, forms: 0, links: 0, refresh: 0, positions: 0, deep: 0, picturesOverLimit: 0, styleRules: 0 }, truncated: false, scriptMade: false, guessed: false, fontsFailed: 0 };
  assert.deepEqual(Object.keys(zero.counts).sort(), Object.keys(p1.counts).sort(), 'every count of makePage is in this list');
  // counts that are not a loss or a change (scripts: blocked.scripts says it; svgEmpty: drawings that only keep shapes for others and showed nothing in the page either; leftOutKinds: the words of leftOut)
  { // every count of safeHtml goes to the page (src/webarchive-worker.js) or is here with its reason: a new one in the shared reader fails
    const worker = fs.readFileSync(path.join(HERE, '../src/webarchive-worker.js'), 'utf8'), given = /blocked: \{([^}]*)\}/.exec(worker)[1].match(/\w+(?=:)/g);
    const quiet = { paths: 'in external, which has the sentence', undrawn: 'in external', trackers: 'in external', base: 'the addresses are counted where they stand', ...NOT_LEFT_TO_IT };
    assert.deepEqual([...given, ...Object.keys(quiet)].sort(), Object.keys(safeHtml('').blocked).sort(), 'the counts of safeHtml: given to the page, or quiet with a reason');
    assert.deepEqual(given.sort(), Object.keys(zero.blocked).sort(), 'every count given to the page is in this list');
  }
  const noSentence = new Set(['pictures', 'styles', 'imports', 'scripts', 'svg', 'svgEmpty', 'picturesNotShownKinds', 'leftOutKinds']);
  let said = 0;
  for (const [where, keys] of [['counts', Object.keys(zero.counts)], ['blocked', Object.keys(zero.blocked)], ['page', ['truncated', 'scriptMade', 'guessed', 'fontsFailed', 'savedFontsLeft']]]) {
    for (const k of keys) {
      if (where === 'counts' && noSentence.has(k)) continue;
      const pg = JSON.parse(JSON.stringify(zero));
      if (where === 'page') pg[k] = k === 'fontsFailed' || k === 'savedFontsLeft' ? 1 : true; else pg[where][k] = 1;
      if (k === 'svgShown') pg.counts.svg = 1;
      if (k === 'cssImports') pg.blocked.external = 1; // safeHtml counts the address of an @import in both: one address, said once
      const notes = pageNotes(pg, [], S, fmt);
      assert.equal(notes.length, 1, `${where}.${k}: one sentence`); assert.ok(!/\{\w+\}/.test(notes[0].text), `${where}.${k}: filled in`);
      if (k === 'cssImports') assert.ok(/: 1\./.test(notes[0].text), 'an @import is one address: ' + notes[0].text);
      said++;
    }
  }
  for (const code of ['resource-not-read', 'resource-without-data', 'frame-not-read', 'frames-too-deep', 'resource-repeated', 'frame-repeated', 'same-data', 'overlap-data', 'mime-broken']) { assert.equal(pageNotes(zero, [{ code, count: 1 }], S, fmt).length, 1, code); said++; }
  out.push(`sentences: each of ${said} counted values alone gives its sentence`);

  // ---- 5. time grows linearly ----
  const page = (html) => ({ kind: 'webarchive', notices: [], files: [], frames: [{ n: 0, parent: -1, name: '', main: { url: 'https://example.test/', encoding: 'utf-8', data: new TextEncoder().encode(html), n: 0, role: 'page' }, resources: [] }] });
  { // the note on addresses that are not loaded gives each once, those of @import too (2026-12-23: two for each of them)
    const of = (html) => { const p = makePage(page(html), 0); return [p.view.blocked.cssImports, pageNotes({ counts: p.counts, blocked: p.view.blocked }, [], S, fmt).map((n) => n.text).find((t) => t.startsWith('Addresses on the web'))]; };
    // (an @import without its ; is left for safeHtml; a whole one is a sheet that is missing, and said as that)
    assert.deepEqual([of('<style>@import url(https://outside.test/a.css)</style><img src="https://outside.test/c.png">'), of('<style>@import url(https://outside.test/a.css);</style>'), of('<form action="https://outside.test/f"><input></form>')], [[1, 'Addresses on the web that the page names, not loaded: 2. Nothing is fetched from other sites.'], [0, undefined], [0, undefined]], 'addresses not loaded, each counted once; where a form is sent is said with the form');
  }
  const shapes = {
    'url(': (n) => '<style>' + 'a{b:url('.repeat(n) + '</style>',
    'url("': (n) => '<style>' + 'url("'.repeat(n) + '</style>',
    '@import': (n) => '<style>' + '@import "x" '.repeat(n) + '</style>',
    // (blocks that close: an unclosed '@font-face{' stops the scan at once, and the 3 MB string left for safeHtml timed
    // 20 → 160-200 ms from 100,000 to 300,000 but 2.5 to 3 times from 300,000 to 900,000: a step of the engine, not the scan)
    '@font-face': (n) => '<style>' + '@font-face{font-family:a;src:url(a.woff)}'.repeat(n) + '</style>',
    '<img': (n) => '<img src="a.png" srcset="b.png 1x, c.png 2x">'.repeat(n),
    '<iframe': (n) => '<iframe src="x.html"></iframe>'.repeat(n),
    '<svg': (n) => '<svg class="i"><path d="M0 0"/></svg>'.repeat(n),
    // the shapes the pattern checker gave for four patterns that are read by index now (attribute, setUrls, restore, copyOf)
    '[ spaces': (n) => '<style>[' + ' '.repeat(n) + '=[ ' + ' '.repeat(n) + '  \\"]{}</style>',
    '[ a = ': (n) => '<style>' + '[ a = '.repeat(n) + '{}</style>',
    '[a b]': (n) => '<style>' + '[a b]'.repeat(n) + '{}</style>',
    'image-set URL(U': (n) => '<style>a{b:image-set(' + 'URL(U'.repeat(n) + ')}</style>',
    'a > b * c < d': (n) => '<style>' + 'a > b * c < d{}'.repeat(n) + '</style>',
    ...doorShapes,
    'names': null,
  };
  // timed with tests/timing.mjs linear(): processor time of this process, ratio of the two sizes under 5, measured again
  // when over (not wall time: other programs on the machine do not count)
  const ratios = [];
  for (const [k, make] of Object.entries(shapes)) {
    // names: an archive holds at most 20,000 files (READ_LIMITS.resources); between 100,000 and 300,000 new strings in a
    // Set, V8 itself steps up, so their ratio is taken from 300,000 to 900,000
    const sizes = k === 'names' ? [300000, 900000] : [100000, 300000];
    const t = await linear(assert.ok, { name: k, sizes, cap: 60000, make: make ? (n) => { const pg = page(make(n)); return () => makePage(pg, 0); } : (n) => () => uniqueNames(Array.from({ length: n }, () => nameOf('https://x.test/a.png', 'image/png'))) });
    ratios.push(`${k} ${t.a.toFixed(0)}→${t.b.toFixed(0)} ms`);
  }
  out.push(`time (processor): 100,000 → 300,000 opening tokens grow linearly, names 300,000 → 900,000 (${ratios.join(', ')})`);
  console.log(out.join('\n'));
} catch (e) {
  console.log(out.join('\n'));
  console.error(e);
  process.exitCode = 1;
} finally {
  fs.rmSync(DIR, { recursive: true, force: true });
}
