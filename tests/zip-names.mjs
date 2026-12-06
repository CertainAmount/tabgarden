// Fix ZIP File Names engine (src/zip-names.js) in Node, on the development test ZIPs of the 2026-11-30 test plan
// (bets/webtools/improve/2026-11-30-zip-names-prereg.md), made by research/fix-zip-file-names/make-zips.py.
// Each copy is checked by research/fix-zip-file-names/check.py with other readers (Python zipfile, unzip -t,
// bsdtar, ditto on macOS); the broken files must be refused with their reason; plus cases built here.
//   node tests/zip-names.mjs            (BIG=<folder> adds the files of make-zips.py --big found there)
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs'; import path from 'path'; import os from 'os'; import assert from 'assert'; import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { readZip, bytesSource, fileSource, plan, build, verify, guessLegacy, ZipError, crc32, decodeAs, unsafeName, setDecoder, shownName } from '../src/zip-names.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEV = path.join(HERE, '../../improve/data/2026-11-30-zip-names/dev');
const CHECK = path.join(HERE, '../research/fix-zip-file-names/check.py');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'zipnames-'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

// CP949 as Python's codec has it (browsers decode the same CP949 extension through WHATWG euc-kr; Node's ICU does not)
{
  const table = JSON.parse(execFileSync('python3', ['-I', '-c', `import json
t={}
for a in range(0x81,0xff):
  for b in range(0x41,0xff):
    try: t['%02x%02x'%(a,b)]=bytes([a,b]).decode('cp949')
    except UnicodeDecodeError: pass
print(json.dumps(t))`], { encoding: 'utf8', maxBuffer: 1 << 24 }));
  setDecoder('euc-kr', { decode(b) {
    let s = '';
    for (let i = 0; i < b.length; i++) {
      if (b[i] < 0x80) { s += String.fromCharCode(b[i]); continue; }
      const c = table[b[i].toString(16).padStart(2, '0') + (b[i + 1] ?? 0).toString(16).padStart(2, '0')];
      if (!c) throw new TypeError('not CP949'); s += c; i++;
    }
    return s;
  } });
  eq(decodeAs(new Uint8Array([0x8c, 0x63]), 'euc-kr'), '똠', 'test decoder: CP949 extension');
}
const assemble =(orig, built) => Buffer.concat(built.parts.map((x) => (Array.isArray(x) ? orig.subarray(x[0], x[1]) : Buffer.from(x))));
async function fix(buf, opts) {
  const zip = await readZip(bytesSource(new Uint8Array(buf)));
  const p = plan(zip, opts);
  return { zip, p, out: p.nothing || !p.kept || p.tooLong.length || p.unsafe.length || p.undecodable.length ? null : assemble(buf, build(zip, p)) };
}
const check = (orig, copy, expFile) => JSON.parse(execFileSync('python3', [CHECK, orig, copy, expFile], { encoding: 'utf8' }));

async function devSet(dir, expName) {
  const exp = JSON.parse(fs.readFileSync(path.join(dir, expName), 'utf8'));
  const rows = [];
  for (const [f, x] of Object.entries(exp)) {
    const p = path.join(dir, f); if (!fs.existsSync(p)) continue;
    const buf = fs.readFileSync(p);
    if (x.refuse === 'broken') {
      let err = null; try { const r = await fix(buf); if (r.out) err = 'made a copy'; } catch (e) { err = e; }
      ok(err instanceof ZipError, `${f}: refused with a ZipError, got ${err && err.stack || err}`);
      rows.push(`${f} refused (${err.code}${err.info.why ? ': ' + err.info.why : ''})`); continue;
    }
    const r = await fix(buf);
    if (x.refuse === 'unsafe') {
      eq(r.out, null, f + ': no copy'); eq(r.p.unsafe.length, 3, f + ': 3 names outside the folder');
      let e = null; try { build(r.zip, r.p); } catch (err) { e = err; } eq(e && e.code, 'unsafe', f + ': build refuses'); rows.push(`${f} refused (unsafe names ${r.p.unsafe.length})`); continue;
    }
    if (x.refuse === 'nothing-left') {
      eq([r.out, r.p.kept, r.p.nothing], [null, 0, false], f + ': only macOS extras: nothing kept, no copy');
      let e = null; try { build(r.zip, r.p); } catch (err) { e = err; } eq(e && e.code, 'nothing-left', f + ': build refuses an empty copy');
      const keep = await fix(buf, { dropJunk: false }); ok(keep.p.kept === 3, f + ': kept when the box is off'); rows.push(`${f} refused (only macOS extras)`); continue;
    }
    if (x.nothing_to_fix) { eq(r.p.nothing, true, f + ': nothing to fix'); eq(r.out, null, f + ': no copy'); rows.push(`${f} nothing to fix`); continue; }
    if (x.guess_known_wrong) { // a known miss of the guess (said on the page): the encoding chosen by hand gives the right names
      eq(r.p.legacy, x.guess_known_wrong, `${f}: the known wrong guess`);
      const byHand = await fix(buf, { encoding: x.encoding }); eq(byHand.p.rows.map((q) => q.after).sort(), x.out_names, f + ': right names with the encoding chosen');
      rows.push(`${f} guessed ${r.p.legacy} (known miss), right when ${x.encoding} is chosen`); continue;
    }
    if (x.encoding && x.encoding !== 'utf-8') eq(r.p.legacy, x.encoding, `${f}: guessed encoding`);
    ok(r.out, f + ': a copy');
    const out = path.join(TMP, f); fs.writeFileSync(out, r.out);
    eq(await verify(r.zip, r.p, bytesSource(new Uint8Array(r.out))), [], f + ': read back');
    const c = check(p, out, path.join(dir, expName));
    for (const k of ['names_as_expected', 'data_same', 'crc_same', 'unzip_t', 'zipfile_testzip', 'bsdtar']) eq(c[k], true, `${f}: ${k} ${JSON.stringify(c)}`);
    if (c.ditto !== 'not run') { eq(c.ditto, true, f + ': ditto'); eq(c.ditto_names, true, `${f}: ditto names ${JSON.stringify(c)}`); }
    eq(c.junk_out, 0, f + ': no macOS extras left'); eq(c.nfc_flagged_out, c.non_ascii_out, f + ': every non-ASCII name NFC with bit 11');
    eq(c.entries_out, x.out_names.length, f + ': entries');
    rows.push(`${f} ok (${c.entries_in}->${c.entries_out})`);
  }
  return rows;
}

const rows = await devSet(DEV, 'expected.json');
if (process.env.BIG) rows.push(...await devSet(process.env.BIG, 'expected-big.json'));

// ---- cases built here ----
const z03 = fs.readFileSync(path.join(DEV, 'z03-cp949.zip'));
{ // a chosen encoding that does not fit: names are "cannot be read", no copy
  const r = await fix(z03, { encoding: 'utf-8' });
  ok(r.p.undecodable.length === 6 && r.out === null, 'utf-8 on CP949 names: 6 undecodable, no copy');
  const s = await fix(z03, { encoding: 'shift_jis' }); ok(s.p.undecodable.length > 0, 'shift_jis on CP949: some undecodable');
  const c = await fix(z03, { encoding: 'cp437' }); ok(c.out && c.p.rows.some((x) => x.after.includes('░')), 'cp437 always decodes (garbled but valid)');
}
{ // macOS extras kept when asked
  const f = fs.readFileSync(path.join(DEV, 'z01-mac-ditto-nfd.zip'));
  const keep = await fix(f, { dropJunk: false }), drop = await fix(f);
  ok(keep.p.junk === 0 && drop.p.junk > 0 && keep.p.rows.filter((r) => !r.drop).length === drop.p.rows.filter((r) => !r.drop).length + drop.p.junk, 'dropJunk false keeps the extras');
}
{ // the copy of a copy: nothing left to fix
  const r = await fix(z03); const again = await fix(r.out); eq(again.p.nothing, true, 'a fixed copy has nothing to fix');
}
{ // name collision: the renamed one does not meet another existing name
  const r = await fix(fs.readFileSync(path.join(DEV, 'z14-nfc-collision.zip')));
  eq(r.p.renamed, 1, 'one renamed'); eq(r.p.mergedDirs, 1, 'one folder entry merged');
}
{ // guess on the small sets: each test encoding is guessed from its own names
  for (const [f, enc] of [['z22-shift-jis-katakana.zip', 'shift_jis'], ['z23-cp949-one-letter.zip', 'euc-kr'], ['z24-cp949-extension.zip', 'euc-kr'], ['z26-cp949-flag-set.zip', 'euc-kr'], ['z03-cp949.zip', 'euc-kr'], ['z04-shift-jis.zip', 'shift_jis'], ['z05-gbk.zip', 'gbk'], ['z17-cp437.zip', 'cp437'], ['z18-cp866.zip', 'ibm866'], ['z19-big5.zip', 'big5']]) {
    const zip = await readZip(bytesSource(new Uint8Array(fs.readFileSync(path.join(DEV, f))))); eq(guessLegacy(zip.entries), enc, f + ' guess');
  }
}
{ // unsafe names
  for (const s of ['../a', 'a/../b', '/a', '\\a', 'C:x', 'a\\..\\b', 'a\u0000b']) ok(unsafeName(s), 'unsafe ' + JSON.stringify(s));
  for (const s of ['a/b', '..a', 'a..', '.hidden', 'a/.../b']) ok(!unsafeName(s), 'safe ' + JSON.stringify(s));
}
{ // review cases: 크 stays Korean in a CP949 ZIP; a Mac ZIP (all valid UTF-8) stays UTF-8; bit 11 on CP949 bytes is read as CP949
  const one = await fix(fs.readFileSync(path.join(DEV, 'z23-cp949-one-letter.zip')));
  ok(one.p.legacyFirst && one.p.rows.some((r) => r.after === '크.txt') && !one.p.rows.some((r) => /ũ/.test(r.after)), 'z23: 크.txt, not ũ.txt');
  const mac = await fix(fs.readFileSync(path.join(DEV, 'z01-mac-ditto-nfd.zip')));
  ok(!mac.p.legacy && !mac.p.legacyFirst && mac.p.rows.every((r) => r.read !== 'euc-kr'), 'z01: UTF-8, not CP949');
  const ff = await fix(fs.readFileSync(path.join(DEV, 'z26-cp949-flag-set.zip')));
  ok(ff.p.rows.filter((r) => r.falseFlag).length === 3, 'z26: 3 names marked UTF-8 that are not');
}
{ // the word sets of research/fix-zip-file-names/words.mjs: right guesses per encoding, alone and in groups of 2-4,
  // at least as many as the engine of 8b12060 and of 77823ac had (counted on the same sets, 2026-11-30); and a few mixes
  const { WORDS, groups, CODEC } = await import('../research/fix-zip-file-names/words.mjs');
  const hex = JSON.parse(execFileSync('python3', ['-I', '-c', `import json,sys
W=json.load(sys.stdin); C=W.pop('__c')
print(json.dumps({e:{w:w.encode(C[e]).hex() for w in ws} for e,ws in W.items()}))`], { input: JSON.stringify({ ...WORDS, __c: CODEC }), encoding: 'utf8' }));
  const AT_LEAST = { 'cp437 alone': 13, 'cp437 groups': 14, 'ibm866 alone': 16, 'ibm866 groups': 10, 'shift_jis alone': 15, 'shift_jis groups': 10,
    'euc-kr alone': 14, 'euc-kr groups': 8, 'gbk alone': 7, 'gbk groups': 6, 'big5 alone': 10, 'big5 groups': 6 };
  const got = {};
  for (const [e, ws] of Object.entries(WORDS)) for (const g of groups(ws)) {
    const k = `${e} ${g.length === 1 ? 'alone' : 'groups'}`; got[k] ??= [0, 0]; got[k][1]++;
    if (guessLegacy(g.map((w) => ({ flags: 0, unicodePath: null, raw: Uint8Array.from(Buffer.from(hex[e][w], 'hex')) }))) === e) got[k][0]++;
  }
  for (const [k, n] of Object.entries(AT_LEAST)) ok(got[k][0] >= n, `word sets ${k}: ${got[k].join('/')} right, want at least ${n}`);
  rows.push('word sets: ' + Object.entries(got).map(([k, v]) => `${k} ${v.join('/')}`).join(', '));
  // mixes (review 2026-11-30): Shift_JIS names next to UTF-8 Japanese ones keep the UTF-8 ones; one UTF-8 Hangul name
  // next to two cut-off names stays Hangul; legacy names are read the legacy way
  const mk = (list) => { const p = path.join(TMP, 'mix.zip'); execFileSync('python3', ['-I', '-c', `import zipfile,sys,json
p=sys.argv[1]; L=json.loads(sys.argv[2])
with zipfile.ZipFile(p,'w') as z:
  for i,h in enumerate(L): z.writestr('q%02d'%i+'x'*(len(bytes.fromhex(h))-3), b'x')
d=bytearray(open(p,'rb').read())
for i,h in enumerate(L):
  st=('q%02d'%i+'x'*(len(bytes.fromhex(h))-3)).encode(); d=d.replace(st, bytes.fromhex(h))
open(p,'wb').write(bytes(d))`, p, JSON.stringify(list)]); return fs.readFileSync(p); };
  const sj = (w) => Buffer.from(execFileSync('python3', ['-I', '-c', 'import sys;sys.stdout.write(sys.argv[1].encode("cp932").hex())', w], { encoding: 'utf8' }), 'hex').toString('hex');
  const u8 = (w) => Buffer.from(w).toString('hex');
  const m1 = await fix(mk([sj('資料.pdf'), sj('コピー.txt'), sj('見積書.xlsx'), u8('写真.txt'), u8('東京.jpg')]));
  eq(m1.p.rows.map((r) => r.after).sort(), ['コピー.txt', '写真.txt', '東京.jpg', '見積書.xlsx', '資料.pdf'].sort(), 'Shift_JIS 3 + UTF-8 Japanese 2: all right');
  const m2 = await fix(mk([u8('보고서.txt'), u8('문서').slice(0, -2) + '2e747874', u8('사진').slice(0, -2) + '2e6a7067']));
  ok(m2.p.rows.some((r) => r.after === '보고서.txt'), 'UTF-8 Hangul next to cut-off names stays Hangul: ' + m2.p.rows.map((r) => r.after).join(' | '));
  // live site 2026-11-30 (cases F16, C7, C8 of that check): half-width katakana names were guessed as Russian, and
  // UTF-8 names cut off inside their last letter as Russian next to whole UTF-8 names
  const kana = await fix(mk([sj('ﾃｽﾄ.txt'), sj('ﾌｧｲﾙ.txt')]));
  eq([kana.p.legacy, kana.p.rows.map((r) => r.after)], ['shift_jis', ['ﾃｽﾄ.txt', 'ﾌｧｲﾙ.txt']], 'half-width katakana: Shift_JIS');
  eq((await fix(mk([sj('ﾃｽﾄ.txt')]))).p.legacy, 'shift_jis', 'one half-width katakana name: Shift_JIS');
  const cutHex = (w, k) => u8(w).slice(0, -2 * k); // the UTF-8 bytes of w without its last k bytes
  const c7 = await fix(mk([u8('Müller.txt'), u8('Größe.txt'), u8('café.txt'), cutHex('한글문서', 2), cutHex('보고서파일', 1)]));
  eq([c7.p.legacy, c7.p.rows.map((r) => r.after)], [null, ['Müller.txt', 'Größe.txt', 'café.txt', '한글문', '보고서파']], 'cut-off UTF-8 next to whole UTF-8 (Latin): read as UTF-8 without the broken end');
  eq(c7.p.rows.filter((r) => r.why.includes('cut')).map((r) => r.cut), [1, 2], 'cut-off: the bytes left out are counted');
  ok(c7.out && (await verify(c7.zip, c7.p, bytesSource(new Uint8Array(c7.out)))).length === 0, 'cut-off: the copy reads back');
  const c8 = await fix(mk([u8('한글.txt'), cutHex('보고서파일', 1), cutHex('사진파일', 2)]));
  eq(c8.p.rows.map((r) => r.after), ['한글.txt', '보고서파', '사진파'], 'cut-off UTF-8 next to one whole Hangul name');
  const lone = await fix(mk([cutHex('보고서파일', 1), cutHex('사진파일', 2)]));
  ok(lone.p.rows.every((r) => !r.cut), 'cut-off names with no whole UTF-8 name stay with the guess');
  const sjCp = await fix(mk([sj('資料.pdf'), sj('見積書.xlsx'), cutHex('한글문서', 2)]));
  ok(sjCp.p.rows.every((r) => !r.cut), 'old names and no whole UTF-8 name: no cut-off reading (guess ' + sjCp.p.legacy + ')');
  // review 2026-11-30: the katakana rule and the cut-off rule must not turn names that were right before into wrong ones
  const cp = (w) => Buffer.from(execFileSync('python3', ['-I', '-c', 'import sys;sys.stdout.write(sys.argv[1].encode("cp949").hex())', w], { encoding: 'utf8' }), 'hex').toString('hex');
  for (const w of ['★.txt', '※.txt', '○●◎.txt', '◇◆.txt', '℃.txt', '㈜.txt', '§.txt', '♡♥♠.txt', '☎.txt', '【】.txt', '문서.txt']) {
    const r = await fix(mk([cp(w)])); eq([r.p.legacy, r.p.rows[0].after], ['euc-kr', w], 'CP949 name of A1-DF byte pairs stays Korean: ' + w);
  }
  const ext = await fix(mk([cp('문서'), cp('똠뷁'), cp('뷁똠'), cp('보고서.txt')])); // (mk needs 3 bytes or more per name)
  eq([ext.p.legacy, ext.p.rows.map((r) => r.after)], ['euc-kr', ['문서', '똠뷁', '뷁똠', '보고서.txt']], 'CP949 extension syllables next to A1-DF Hangul: Korean');
  const noext = await fix(mk([u8('テスト'), sj('ﾃｽﾄ'), u8('Müller'), u8('документ')]));
  eq(noext.p.rows.map((r) => r.after), ['テスト', 'ﾃｽﾄ', 'Müller', 'документ'], 'ﾃｽﾄ without an extension next to UTF-8 names is not a cut-off UTF-8 name');
  ok(noext.p.rows.every((r) => !r.cut), 'no cut-off reading for ﾃｽﾄ');
  // a known miss said on the page: full-width dots and slash in Shift_JIS next to a Latin letter read as Western
  const fw = await fix(mk(['81448144815e' + Buffer.from('evil.txt').toString('hex')]));
  eq(fw.p.legacy, 'cp437', 'full-width ．．／ next to a Latin letter: Western (known miss)');
  eq((await fix(mk(['81448144815e' + Buffer.from('evil.txt').toString('hex')]), { encoding: 'shift_jis' })).p.rows[0].after, '．．／evil.txt', 'full-width ．．／: right when Shift_JIS is chosen');
}
{ // C1 controls in a name read as UTF-8 are flagged (likely a wrong reading)
  const zip = { entries: [{ flags: 0, unicodePath: null, raw: Uint8Array.from([0xc2, 0x85, 0x2e, 0x74, 0x78, 0x74]), csize: 1 }] };
  const p0 = plan(zip); ok(p0.c1.length === 1 && p0.rows[0].c1, 'a name with U+0085 is flagged');
}
{ // control and direction characters are shown as marks; a name too long for a ZIP header once in UTF-8 is refused
  eq(shownName('a\nb\u0007c\u202Ed.txt'), 'a␊b␇c[U+202E]d.txt', 'shownName');
  const long = path.join(TMP, 'long.zip');
  execFileSync('python3', ['-I', '-c', `import zipfile,sys
p=sys.argv[1]; raw=('가'*30000+'.txt').encode('cp949'); st=('q'*(len(raw)-4)+'.txt')
with zipfile.ZipFile(p,'w') as z: z.writestr(st,b'x')
d=open(p,'rb').read().replace(st.encode(),raw); open(p,'wb').write(d)`, long]);
  const r = await fix(fs.readFileSync(long));
  ok(r.p && r.p.tooLong.length === 1, 'a 90,004-byte UTF-8 name is flagged');
  let e = null; try { build(r.zip, r.p); } catch (err) { e = err; } ok(e && e.code === 'unsupported' && /65,535/.test(e.info.why), 'build refuses it: ' + (e && e.info.why));
}
{ // CRC-32 check value (APPNOTE uses the standard polynomial; "123456789" -> cbf43926)
  eq(crc32(new TextEncoder().encode('123456789')).toString(16), 'cbf43926', 'crc32');
  eq(decodeAs(new Uint8Array([0x80, 0xff]), 'cp437'), 'Ç ', 'cp437 table ends');
}
{ // an entry comment in CP949 is rewritten as UTF-8 with its name (bit 11 covers both); Python reads it back
  const src = path.join(TMP, 'comment.zip');
  execFileSync('python3', ['-I', '-c', `import zipfile,sys
p=sys.argv[1]
with zipfile.ZipFile(p,'w') as z:
  zi=zipfile.ZipInfo('qqqq.txt',(2026,11,30,12,0,0)); zi.comment='설명 메모'.encode('cp949'); z.writestr(zi,b'x')
d=open(p,'rb').read().replace(b'qqqq.txt','메모.txt'.encode('cp949')); open(p,'wb').write(d)`, src]);
  const r = await fix(fs.readFileSync(src)); const out = path.join(TMP, 'comment-out.zip'); fs.writeFileSync(out, r.out);
  const back = JSON.parse(execFileSync('python3', ['-I', '-c', 'import zipfile,sys,json\ni=zipfile.ZipFile(sys.argv[1]).infolist()[0]\nprint(json.dumps([i.filename,i.comment.decode("utf-8"),i.flag_bits&0x800]))', out], { encoding: 'utf8' }));
  eq(back, ['메모.txt', '설명 메모', 0x800], 'entry comment rewritten as UTF-8');
}
{ // fileSource over a Blob gives the same plan and the same bytes
  const zip = await readZip(fileSource(new Blob([z03]))); const p = plan(zip);
  const viaBuf = (await fix(z03)).out; ok(assemble(z03, build(zip, p)).equals(viaBuf), 'fileSource = bytesSource');
}
{ // damaged copies made here: every one-byte change in the headers of z03 either reads or is refused with a ZipError
  const zip = await readZip(bytesSource(new Uint8Array(z03)));
  const spots = [...zip.entries.flatMap((e) => [e.localOffset, e.localOffset + 26, e.localOffset + 28]), zip.cdOff, zip.cdOff + 28, zip.cdOff + 42, z03.length - 22 + 10, z03.length - 22 + 12, z03.length - 22 + 16];
  let refused = 0, read = 0;
  for (const at of spots) for (const v of [0, 0xff, 0x7f]) {
    const b = Buffer.from(z03); b[at] = v; b[at + 1] = v;
    try { const r = await fix(b); read++; if (r.out) { const back = await readZip(bytesSource(new Uint8Array(r.out))); ok(back.entries.length > 0, 'damaged but read'); } } catch (e) { ok(e instanceof ZipError, `damaged at ${at}=${v}: ${e && e.stack}`); refused++; }
  }
  rows.push(`damaged headers: ${refused} refused, ${read} read`);
}
console.log(rows.join('\n'));
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`zip-names (node): ${n} assertions passed`);
