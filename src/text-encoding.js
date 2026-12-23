// Which encoding a text file is in when nothing in it says so. One reading for every tool that asks: Fix CSV for Excel,
// Split CSV for Excel, Excel to VCF and VCF to Excel (through src/csv-read.js or here), and the web pages XLS to XLSX
// reads (src/fake-xls-read.js). Until December 23, 2026 the CSV tools knew UTF-8, Korean and Japanese only and XLS to
// XLSX had the rest in a copy of its own.
//
//   detect(blob, { pieces, lean }) -> { encoding, how, other, doubt }
//     how: 'bom' | 'zeros' | 'ascii' | 'utf-8' | 'guess' | 'unreadable'   (the last: it cannot read every byte)
//     other: another encoding that reads the same bytes as other text, when it was close; doubt: the same, when the file
//     is valid UTF-8 and is read as that. A tool shows both, so that a wrong guess is never without a word
//     pieces(bytes, whole): the texts of the file one by one (cells of a CSV; the text between the tags of a web page)
//     lean: LEAN.csv or LEAN.page, how much the answer keeps to the one the page gave before December 23, 2026
//   decoderFor(label, fatal) -> a decoder like TextDecoder's; Windows-1252 (and its other labels, such as iso-8859-1)
//     through a table of our own: Chromium 128's reads some of its bytes wrong (see decode1252)
//
// Sources: WHATWG Encoding Standard (the labels; "euc-kr" also covers "windows-949", so browsers decode the CP949
// extension; "gb18030" and "gbk" have one decoder). No DOM here.
import { decode1252 } from './bookmarks/guess.js';
import { CsvError } from './csv-excel.js';

// the choices of the lists on the pages (ids are TextDecoder labels): Automatic can answer every one but EUC-JP
export const ENCODINGS = ['utf-8', 'euc-kr', 'shift_jis', 'utf-16le', 'utf-16be'];
export const MORE_ENCODINGS = ['gb18030', 'big5', 'euc-jp', 'windows-1252', 'windows-1250', 'windows-1251'];
export const SAMPLE = 1 << 20; // bytes read to guess
const CHUNK = 4 << 20; // bytes read at a time while looking for the first byte outside ASCII

// Node's ICU decoder for euc-kr does not know the CP949 extension that browsers decode, so the Node tests put in
// their own decoders; the pages use the browser's.
let makeDecoder = (label, fatal) => new TextDecoder(label, { fatal });
export const setDecoderFactory = (f) => { makeDecoder = f; setsMade = null; tables.clear(); letters.clear(); };
const WESTERN = { encoding: 'windows-1252', decode: (b) => (b ? decode1252(b) : '') };
export const decoderFor = (label, fatal = false) => { if (label === 'windows-1252') return WESTERN; const d = makeDecoder(label, fatal); return d.encoding === 'windows-1252' ? WESTERN : d; };

export const readBytes = async (blob, from, to) => new Uint8Array(await blob.slice(from, Math.min(to, blob.size)).arrayBuffer());

// ---------- what kind of file it is ----------
// Byte order marks (WHATWG Encoding, "BOM sniff"): EF BB BF UTF-8, FE FF UTF-16BE, FF FE UTF-16LE.
export function bomOf(b) {
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return 'utf-8';
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return 'utf-16be';
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return 'utf-16le';
  return null;
}
// Files that are not text: an .xlsx (a ZIP), an old .xls (OLE2 compound file), or bytes with zeros where text has none
// (the first 8,192 bytes are looked at). UTF-16 without a BOM is told by its zeros: mostly-ASCII UTF-16 has a zero in
// every other byte. With few ASCII letters (a Korean table) it has fewer: then it is UTF-16 when it reads as text.
export function kindOf(b) {
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5 || b[2] === 7)) return 'zip';
  if (b.length >= 8 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0 && b[4] === 0xa1 && b[5] === 0xb1 && b[6] === 0x1a && b[7] === 0xe1) return 'xls';
  const n = Math.min(b.length & ~1, 8192);
  let even = 0, odd = 0;
  for (let i = 0; i < n; i += 2) { if (b[i] === 0) even++; if (b[i + 1] === 0) odd++; }
  const pairs = n / 2;
  if (pairs >= 2 && odd >= pairs * 0.3 && even <= pairs * 0.05) return 'utf-16le';
  if (pairs >= 2 && even >= pairs * 0.3 && odd <= pairs * 0.05) return 'utf-16be';
  for (let i = 0; i < Math.min(b.length, 8192); i++) if (b[i] === 0) return wideText(b.subarray(0, n)) || 'binary';
  return 'text';
}
// Which UTF-16 reads the bytes as text: no control but tab and line breaks, no code point without a character, and a
// separator or a line break among them (a line feed read the wrong way round is U+0A00, which has no character)
const NOT_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]|\p{Cn}|\p{Co}/u;
function wideText(b) {
  const reads = ['utf-16le', 'utf-16be'].filter((e) => {
    let s; try { s = new TextDecoder(e, { fatal: true }).decode(b, { stream: true }); } catch { return false; }
    return /[\t\n\r,;|]/.test(s) && !NOT_TEXT.test(s);
  });
  return reads.length === 1 ? reads[0] : null;
}

// decodes bytes as a sample: stream mode, so a character cut at the end of the sample is not an error
export function sampleText(b, enc, fatal) {
  try { return decoderFor(enc, fatal).decode(b, { stream: true }); } catch { return null; }
}
const ascii = (b) => { for (let i = 0; i < b.length; i++) if (b[i] > 0x7f) return false; return true; };
export const countFffd = (s) => { let n = 0, i = -1; while ((i = s.indexOf('\ufffd', i + 1)) >= 0) n++; return n; };

// ---------- the encoding ----------
// A BOM decides; otherwise UTF-16 by its zero bytes; plain ASCII and valid UTF-8 are read as UTF-8; otherwise a guess
// from the bytes (firstGuess, then weigh). The sample is the first 1 MiB, or, when that is all ASCII, 1 MiB from
// the first byte that is not (found by reading on in 4 MiB slices).
export async function detect(blob, { pieces = cells, lean = LEAN.csv } = {}) {
  if (!blob.size) throw new CsvError('empty');
  let b = await readBytes(blob, 0, SAMPLE), from = 0;
  const bom = bomOf(b);
  if (bom) return { encoding: bom, how: 'bom' };
  const kind = kindOf(b);
  if (kind === 'zip' || kind === 'xls' || kind === 'binary') throw new CsvError(kind);
  if (kind === 'utf-16le' || kind === 'utf-16be') return { encoding: kind, how: 'zeros' };
  if (ascii(b)) {
    let at = -1;
    for (let off = b.length; off < blob.size && at < 0; off += CHUNK) {
      const c = await readBytes(blob, off, off + CHUNK);
      for (let i = 0; i < c.length; i++) if (c[i] > 0x7f) { at = off + i; break; }
    }
    if (at < 0) return { encoding: 'utf-8', how: 'ascii' };
    from = Math.max(0, at - 1024);
    b = await readBytes(blob, from, from + SAMPLE);
    if (from > 0) { let i = 0; while (i < b.length && b[i] > 0x7f) i++; b = b.subarray(i); from += i; } // start on an ASCII byte
  }
  const texts = () => samplesOf(pieces(b, from + b.length >= blob.size));
  const u8 = sampleText(b, 'utf-8', true);
  if (u8 !== null) {
    // A short file whose few letters outside ASCII read as UTF-8 only as Latin-1 signs or controls (U+0080-U+00FF), and
    // that CP949 also reads without an error, may be Korean (CP949 징 = C2 A1, which is UTF-8 for ¡). Automatic keeps
    // UTF-8 (changing it would misread real UTF-8 files) and the CSV page says so. The same for letters that hardly any
    // text has: 101호 in CP949 is 101ȣ in UTF-8, 5元 in GBK is 5Ԫ (a web page says only these).
    let high = 0; for (let i = 0; i < b.length; i++) if (b[i] > 0x7f) high++;
    if (high <= lean.short && [...u8].every((c) => c.codePointAt(0) < 0x100) && sampleText(b, 'euc-kr', true) !== null) return { encoding: 'utf-8', how: 'utf-8', doubt: 'euc-kr' };
    const costs = /^[\0-\u07ff]*$/.test(u8) ? weigh(texts(), 'utf-8', lean) : [], own = costs.find((x) => x.encoding === 'utf-8');
    const near = costs.find((x) => x !== own && x.cost - own.cost < lean.doubt && sampleText(b, x.encoding, true) !== null);
    return { encoding: 'utf-8', how: 'utf-8', doubt: near ? near.encoding : null };
  }
  const samples = texts(), first = firstGuess(b);
  if (!samples.length) return first;
  const [best, ...rest] = weigh(samples, first.encoding, lean), text = (e) => samples.map((p) => sampleText(p, e, false)).join('\n'), mine = text(best.encoding);
  const next = rest.find((x) => x.cost - best.cost <= CLOSE && text(x.encoding) !== mine);
  return { encoding: best.encoding, how: samples.every((p) => sampleText(p, best.encoding, true) !== null) ? 'guess' : 'unreadable', ...(next ? { other: next.encoding } : {}) };
}

// ---------- first: Korean, Japanese, or UTF-8 with bytes that are not ----------
// Both CP949 and Shift_JIS accept many of each other's byte pairs without an error (Japanese kana in Shift_JIS read
// as CP949 extension syllables; Korean in CP949 read as Shift_JIS half-width katakana and kanji), so a file that
// decodes in both is scored as Fix ZIP File Names scores names (src/zip-names.js charScore): each character outside
// ASCII counts +1 when it is a common letter of that language (the 2,350 Hangul syllables of KS X 1001; kana, JIS
// level-1 kanji and the signs of Shift_JIS), +0.5 when it is a rarer one (CP949 extension syllables and Hanja; JIS
// level-2 kanji), -1 for half-width katakana, 0 otherwise. The mean wins; a tie goes to Korean. Unlike file names, a CSV
// often has Hangul next to ASCII letters, so the names' "letter next to an ASCII letter" penalty is not used. The signs
// count since December 23, 2026: a file with no Japanese but →, ℃ or ㈱ was read as Korean syllables that no
// Korean word has (they are of the extension; a file of such syllables alone is read as Japanese now).
let setsMade = null;
function sets() {
  if (setsMade) return setsMade;
  const one = (label, a, b) => { try { return makeDecoder(label, true).decode(new Uint8Array([a, b])); } catch { return null; } };
  const ksx = new Set(), jis1 = new Set();
  for (let a = 0xb0; a <= 0xc8; a++) for (let b = 0xa1; b <= 0xfe; b++) { const c = one('euc-kr', a, b); if (c) ksx.add(c); }
  for (let a = 0x88; a <= 0x98; a++) for (let b = 0x40; b <= 0xfc; b++) { if (b === 0x7f || (a << 8 | b) < 0x889f || (a << 8 | b) > 0x9872) continue; const c = one('shift_jis', a, b); if (c && c.length === 1) jis1.add(c); }
  return (setsMade = { ksx, jis1 });
}
const HAN = (u) => u >= 0x4e00 && u <= 0x9fff;
const JA_SIGN = (u) => u !== 0xffe2 && u !== 0xffe4 && u !== 0xff02 && u !== 0xff07 && !(u >= 0x2170 && u <= 0x2179) && ((u >= 0xa0 && u < 0x370) || (u >= 0x2000 && u < 0x2500) || (u >= 0x2580 && u <= 0x33ff) || (u >= 0xff01 && u <= 0xff5e) || (u >= 0xffe0 && u <= 0xffe6)); // (not the signs that have a second place in rows ED-FC: the bytes of Han characters in CP949)
// Half-width katakana alone, as banks write names, against Korean of two syllables or more: the same bytes. The voiced
// ｶﾞ ｺﾞ ｼﾞ ｽﾞ ﾀﾞ ﾃﾞ are then Korean syllables that hardly any word has: none of the six is among the
// 1,501,709 syllables of the Korean interface texts of macOS 26.5.2 (research/fix-csv-for-excel/syllables.py, 2026-12-23).
const NOT_WORDS = /[\ub705\ubdb8\uc1a9\uc328\uc797\ucd88]/;
const VOICED = /[\uff9e\uff9f]/, MISVOICED = /(?:^|[^\uff73\uff76-\uff84\uff8a-\uff8e])\uff9e|(?:^|[^\uff8a-\uff8e])\uff9f/;
const kanaWords = (s) => !MISVOICED.test(s) && !/(?:^|[\x00-\x7f])[\uff67-\uff70]/.test(s) && !/[\uff61\uff64]/.test(s); // (no mark, small letter or long mark first, no comma or full stop inside)
const halfBytes = (b) => b.every((c) => c < 0x80 || between(c, 0xa1, 0xdf));
const halfKana = (b, korean) => { if (!halfBytes(b) || !NOT_WORDS.test(korean)) return false; const s = sampleText(b, 'shift_jis', false); return VOICED.test(s) && kanaWords(s); };
function textScore(enc, s) {
  const { ksx, jis1 } = sets();
  let sum = 0, n = 0;
  for (const ch of s) {
    const u = ch.codePointAt(0);
    if (u < 0x80) continue;
    let v = 0;
    if (u >= 0xff61 && u <= 0xff9f) v = -1; // half-width katakana
    else if (enc === 'euc-kr') v = u >= 0xac00 && u <= 0xd7a3 ? (ksx.has(ch) ? 1 : 0.5) : HAN(u) ? 0.5 : 0;
    else if (enc === 'shift_jis') v = JA_SIGN(u) ? 1 : HAN(u) ? (jis1.has(ch) ? 1 : 0.5) : 0; // (kana are in JA_SIGN's range)
    sum += v; n++;
  }
  return n ? sum / n : 0;
}
// CP949 or Shift_JIS, whichever decodes without an error, scored when both do; when neither does ('unreadable'), the
// one of UTF-8, CP949 and Shift_JIS with the fewest characters it cannot read
function firstGuess(b) {
  const valid = ['euc-kr', 'shift_jis'].filter((e) => sampleText(b, e, true) !== null);
  if (valid.length === 1) return { encoding: valid[0], how: 'guess' };
  if (valid.length === 2) {
    const ko = sampleText(b, 'euc-kr', true), japanese = textScore('shift_jis', sampleText(b, 'shift_jis', true)) > textScore('euc-kr', ko) + 1e-9;
    return { encoding: japanese || halfKana(b, ko) ? 'shift_jis' : 'euc-kr', how: 'guess' };
  }
  let best = 'utf-8', least = Infinity;
  for (const e of ['utf-8', 'euc-kr', 'shift_jis']) { const n = countFffd(sampleText(b, e, false)); if (n < least) { least = n; best = e; } }
  return { encoding: best, how: 'unreadable' };
}

// ---------- then: which language do the bytes look like? ----------
// Every encoding reads the same bytes, and each character has a cost: how rare it is in the texts of its language, as minus
// the natural logarithm of its share (a common Korean syllable 6.5, one of the CP949 extension 17). The encoding with the
// lowest sum is the answer, so that 100 rows of a counter (台, 件, шт) count as much as words do. What is rare as a whole but common
// in the files that have it is paid for once a file: Hanja in Korean, half-width katakana, bytes that are no character.
// What comes back again and again (one value in 100 rows) counts by the byte pairs not seen before, for all encodings alike.
// When it is close, the answer the page gave before December 23, 2026 has a head start (LEAN) and the page names the
// other encoding. Two earlier versions of that day counted words: one read a Korean table with a broken byte as Chinese,
// the next one a Chinese column of numbers with counters as Korean.
// The shares are from the interface texts of macOS 26.5.2, with names, places, goods and units added by hand
// (research/fix-csv-for-excel/letters.py). What it was tried on: make_encodings.py, make_shapes.py, make_units.py there, and
// tests/encoding-answers.test.mjs keeps the answers of the two versions before it.
const COST = { ascii: 3, broken: [6, 10], hanja: 5, half: 3, none: 3, sign: [9, 12.5], row: 6, joined: [1, 3], inside: [3, 4], mixed: 4, foreign: 9, change: 2 };
// how much each page leans: to Korean or Japanese when the first guess says so, and against the others. Valid UTF-8 stays UTF-8
// and another encoding is named when it costs less than that plus doubt; short: see detect
export const LEAN = {
  csv: { first: { 'euc-kr': 8, shift_jis: 4, 'utf-8': 6 }, clean: 35, short: 64, doubt: 5.5, 'utf-8': 2, gb18030: 6, big5: 6, 'windows-1251': 4.4, 'windows-1252': 4.4, 'windows-1250': 5.4 },
  page: { first: { 'euc-kr': 7, shift_jis: 2, 'utf-8': 6 }, own: true, short: 0, doubt: 0, 'utf-8': 2, gb18030: 5, big5: 5, 'windows-1251': 3, 'windows-1252': 3, 'windows-1250': 4 }, // (XLS to XLSX read all of these before)
};
const CLOSE = 25; // the other encoding is named when it costs no more than this above the answer
const between = (x, a, b) => x >= a && x <= b;
const letterByte = (c) => between(c, 65, 90) || between(c, 97, 122);
const digitByte = (c) => between(c, 48, 57);
const at = (p, i) => (i >= 0 && i < p.length ? p[i] : 32);

// one byte past ASCII with ASCII on both sides, as a sign of Windows-1252 where such a sign stands: 1 yes, 0 it may be
function signAt(c, p, i) {
  const at = (k) => (k >= 0 && k < p.length ? p[k] : 32), prev = at(i - 1), next = at(i + 1);
  const before = digitByte(prev) || (prev === 32 && digitByte(at(i - 2))), after = digitByte(next) || (next === 32 && digitByte(at(i + 2)));
  const m = prev === 109 && (!letterByte(at(i - 2)) || ([99, 100, 107, 109].includes(at(i - 2)) && !letterByte(at(i - 3)))); // m, cm, dm, km, mm
  if (c === 0x80 || c === 0xa3 || c === 0xa5) return (before || after) && !letterByte(prev) && !letterByte(next) ? 1 : 0; // euro, pound, yen
  if (c === 0xb0) return before && (next < 0x40 || next === 0x43 || next === 0x46) ? 1 : 0;                       // degree
  if (c >= 0xbc && c <= 0xbe) return before || after || (prev < 0x40 && next === 32 && letterByte(at(i + 2))) ? 1 : 0; // a fraction
  if (c === 0xb1 || c === 0xd7 || c === 0xf7) return before || after ? 1 : 0;                                       // plus-minus, times, divided by
  if (c === 0xb2 || c === 0xb3) return m && next < 0x40 ? 1 : 0;                                                   // square and cubic metres
  if (c === 0xaa || c === 0xba) return (digitByte(prev) || prev === 46 || prev === 78 || prev === 110) && next < 0x40 ? 1 : 0; // 1.a, N.o
  if (c === 0xa7) return after ? 1 : 0;                                                                            // section
  if (c === 0xb5) return before && letterByte(next) ? 1 : 0;                                                       // micro
  if (c === 0xa1 || c === 0xbf) return prev < 0x40 && letterByte(next) && p.subarray(i, i + 300).includes(c === 0xa1 ? 33 : 63) ? 1 : 0; // Spanish marks, with ! or ? after
  if (c === 0x92) return letterByte(prev) && (letterByte(next) || next < 0x40) ? 1 : 0;                            // apostrophe
  if (c === 0x91 || c === 0x93) return prev < 0x40 && letterByte(next) ? 1 : 0;                                    // opening quotes
  if (c === 0x85 || (c >= 0x94 && c <= 0x97) || c === 0x99 || c === 0xa9 || c === 0xae) return next < 0x40 ? 1 : 0; // dots, quotes, dashes, marks
  return 0;
}

// The bytes in question: what stands between spaces, digits and most signs (no second byte of these encodings is below 0x40)
// and has a byte past ASCII, each once: [the text, from, to, the share of its byte pairs that are new].
function tokensOf(samples) {
  const seen = new Set(), pairs = new Set(), out = [];
  const near = (p, i) => (digitByte(at(p, i)) ? 48 : at(p, i));
  for (const p of samples) for (let i = 0; i < p.length;) {
    if (p[i] < 0x40) { i++; continue; }
    let to = i, high = false;
    while (to < p.length && p[to] >= 0x40) { if (p[to] > 0x7f) high = true; to++; }
    if (high) {
      const key = String.fromCharCode(near(p, i - 1), near(p, to)) + String.fromCharCode.apply(null, p.subarray(i, Math.min(to, i + 200)));
      if (!seen.has(key)) {
        seen.add(key);
        let all = 0, fresh = 0;
        for (let k = i; k < to; k++) if (p[k] > 0x7f) { const q = p[k] << 8 | at(p, ++k); all++; if (!pairs.has(q)) { pairs.add(q); fresh++; } }
        out.push([p, i, to, Math.max(0.1, fresh / all)]);
      }
    }
    i = to;
  }
  return out;
}

// --- two bytes for a character ---
// The commonest characters of each language: from those interface texts, and by hand names, places, goods, units, column heads
const COMMON = '가각간갈감갑값강같개객거건걷걸검것게겠겨격견결겹경계고곡곧골곱곳공과곽관괄광교구국군굴권귀규균그극근글금급기긴길김깃까깨꺼께꽃끄끔끝나난날남납낮내낸낼냅냉너널넓넘넣네넷녀년노녹논농높놓누눈뉴느는늘능니닌님닙닛다닥단닫달닭담답당대더덕던덮데덱델도독돈돌동돼되된될됨됩두둔둘둥뒤드득든듣들듬등디딩따딸때떠떡떤떨또뛰라락란람래랙랜램략량러럭런럼럽레렉렌려력련렬령로록롤롬롯뢰료루룰룸룹류률륨르른를름릅리릭린릴림립릿링마막만많말맞매맥맨맷맹머먼멀메멘며면명몇모목몬못무문묻물뮤미민밀밍및밑바박반받발밝밤밥방배백버번벌범법베벤벨벽변별병보복볶본볼봄봅봇봉부북분불붙뷔뷰브블비빈빌빛빠빨빵사삭산살삼삽상새색샐샘생샵샷서석선설섭성세섹센셀셋션소속손솔송쇼수숙순술숫숭쉬스슬습승시식신실심십싱싶쌀쓰쓸씨아악안않알암압았앙앞애액앨앱야약양어억언얼엄업없엇었에엔여역연열염엽였영옆예오옥온올옵옷와완왕왜외왼요욕용우운울움웃워원월웨웹위윈유육윤율으은을음읍응의이익인일읽임입있잉자작잔잘잠장재쟁저적전절점접정제젝젠젯져조족존좁종좋좌죄주준줄줍중즈즉즌즐즘증지직진질짐집짓짜째쪽찌찍찜차착찬찰참찼창찾채책챕챗처척천철첨첫청체초촉촌총촬최추축출춤충취츠측층치칙친칠침칭카칸칼캐캔캘캡커컨컬컴케켓켜켬코콘콜콩쿠크큰클큼키킬타탁탄탈탐탑탕태택탤탭터턴털테텍텐템토톤통퇴투튀트특튼티틸팀팅파판팔팟패팩퍼펀펌페펙펜펫편평폐포폭폰폴표풀품풍퓨프플피픽핀필핑하학한할함합항해핸했행향허헌험헤혀혁현혈형혜호혼홈홍화확환활황회획횟효후훈휴흐흡희히됐켤쌍톳쾌쌈죽홉맛'; // 660 Korean syllables
const HANJA = '男女上中下甲乙丙丁戊己庚月火水木金土日年時分東西南北大小高低前後左右內外新舊長短本支店社會學校父母子兄弟妹夫妻韓美英獨佛李朴崔鄭姜趙尹張林申吳徐權黃安宋柳洪全文孫梁裵白曺許沈盧河兪車成具郭禹丘住所姓名性別電話額合計株式有限責任代表理事民國漢字京畿道釜山邱仁川光州忠淸羅慶尙江原濟首爾特市區洞面里邑郡無要不可是非正副兼印入出收價'; // Han characters of Korean tables, by hand
const HANJA_SEX = '男女';
const KANJI = '用定使動除表示中開設再加削生保続日追存自新名有番最入選要択信変書場接可時前間認報作通成合目行的更組必情能共明分一話数画取検了項効力確上送出文証置在付済内度所機字像人録真対現写号解支起今読払後知限物索不消性利直期次止移無完元理大別以込集位類予先見終応者編連問記部停許含個手方空受電聴規正制始月高回換状未去域下発金切詳非領視参値拡残近気同音経語指化実他件地題製関転求細子識添管提頼車復適全量替張形調署容小線構告面過週操法体引着閉収戻持曜秒本年額況造結順外絡登右速配複約常依準装果向整何左計返失注路得座割当水低態色意強点囲説長住口温到暗供心標事降権鍵照種進特称言探由食承安案環断曲修補重国達多護平試影境縮算初運属古封式押素品範基増交単列購留図声紙備揃価感想立処質両円角並会充答業光料象公源均学筒横請少減代待致反歴超履警測周息毎決義景挿歩活早背印枚診段離家乗幅互改雨圧既店血天撮否異評条酸般端覧旧満響拍任掃映版雪器屋道倍敗査拒楕相訪優御社紛白描差障足半央銀刻帯折矢違午繰丸呼来第各章仕宅候眠距隔申台格箱務頭惑推旅風身勤序睡総害絵継防覚症縦誰例原教迷星痛符局昨錠率落諾余因楽際十杯役放暦舗遅観摂仮従負赤区妹姉木火房破階塗清簡薬鎖乳善専快西顔兄弟径末側土健様閲湿球資員飾太密辞途齢市穴妊康析椎脊昇賃友吸誕便医型急程北夜微聞都振比育炭透露織及与南命固病輝飛主担概精統載三広議辺然荷著黒冷句東緒蔵世習親系頻郵奨暖波等佐藤鈴橋田伊渡山村林吉井松斎池阿森石川岡谷坂遠青福浦野千葉岩崎桜宮河武翔輔誠隆浩和雄洋郎美恵裕香紀智奈愛咲花京府県町丁海秋城茨栃群馬埼玉神潟富梨静滋賀阪兵庫良歌鳥島根徳媛熊鹿児沖縄札幌仙堺戸冊匹男女氏考商顧客課係給税抜株茶米麺油塩醤酢肉魚卵菜糖酒飯布服靴帽筆灯床机椅棚鍋碗院校甲乙丙'; // 741 Japanese
const HANZI = '的用在此你可设件下已不单集置无时开中文新播将要动个为除载打有到使以目请放上能加保更选自图备法一接或入录定移关正标名示未通取最数添存户和显所间节网后电器信记本体查前码出过日位片于重人账发项内分作证建密音息行地式共线机像期容享是会试频改连大制程点问字客卡删手包小消从度需其看这与配并书全天称来联表色留续照成邮输收确视量部每系款号停对空提按进符生安务知仅持多找物理他据始近服签络列创支错应若吗认访果完了注闭还复换限序方写择编当附类继启听送被面题次再许装操高家它钥库现台效盘格误快控辑页转子隐值相如因指至没版允检解好忘话失步同导调锁储藏描第者性结些口模止月车稿形预索订付额印址登清周型活求权资读含该交原工助实受状夹组路供钟板声任键述统退我向搜速尝告验回别化语替阅即败测等何识互默获业流匙切域离管态带源整磁头端处身光外稍义主达展屏计道命边样窗合议充基缩条料产报然排历纸且扩区变修站今功恢运右暂幕览费才公心智准年由钱括级常销轻商左撤具少窝蜂低秒链颜长必英触去影之情代气贝待乐率邀传两贴插细软卷脑平映串往拷给庭断利令企局立须星余份帮意感想温宗拼水满品箱较参明菜束栏员封张景里算素经略详先媒钮强质金米属亮及么事均响私适醒风直象蓝降足曲反让压围跳但剪旧否摄刻总特引终白隔都捷升护灯门粘比也喜词队什元起太尚购返段焦超偏圆填言绘簿种占凭仍掉得健径易策扫场另范布推群非们镜三构只增滤章介牙划执抹克寸匹而角随几跟例国则况学精激王李刘陈杨赵黄吴徐孙胡朱林郭马罗梁宋郑谢韩唐冯董萧曹袁邓傅沈曾彭吕苏卢蒋蔡贾丁魏薛叶阎潘杜戴夏汪田姜石姚谭廖邹熊陆郝孔崔康毛邱秦江史顾侯邵孟龙万雷汤尹黎武乔贺赖龚伟芳娜敏静丽磊军洋勇艳杰娟涛秀兰霞刚桂华玉萍红鹏飞梅鑫波斌宇浩凯俊帆雪晨欣怡轩梓涵思雨佳琪燕玲志春琳婷莉倩慧德福荣贵祥辉峰海京沪津渝冀豫云辽湘皖鲁浙赣鄂甘晋蒙陕吉闽黔粤青川宁琼州省市县乡镇村街巷弄楼层室栋城南北东西山河湖港岛亚欧美俄双套瓶袋盒册辆把块根桶斤吨尺男女姓龄价货职税票茶油盐酱醋肉鱼蛋糖酒奶饭饼衣裤鞋帽笔床桌椅柜锅碗杯药医院校银司厂店科技责股团'; // 858 Chinese, simplified
const HANZI_T = '的用你在此目下定已無要入動使集法單中開有上新一設個來除可取時不將載為置加項示會件選式請放更片自或播連到行號移裝以字檔資能存顯名最作影體網和碼後分打正訊間所電線未路案位錄器前數儲機節接過人標文程期是輸保像日帳重密啟關音卡稱列大享者證其內製地若度出表試小從於圖通並發色部刪結方這次點包續天視容與嗎消成照料留再生每確他預檢限需共改全停沒尋多服含物支安款本只送好知空郵轉指完應閉找訂查量回擇制備相近值記權按別錯理傳始附繼類誤對效第型編家得提透條庫鑰原題子因援面頁同清識付輯許至隱格忘進工公鎖車描聽額性月書追聯蹤系解允版整配代收還失模統登碟狀測話區止組憑印讀務建址步序形信速板功看控台寫即果藏些絡由白調驗搜快問事助必現換閱增聲求稍符夾復縮述暫須合供任商品籤離束鐘匙才光執態金之計流切誌磁立何息邊高我身然伺簽際化源具手窗等嘗管鍵認修排受週樣封則了明先外語元活處心較議交讓聆實向達替範庭報細如幕道主延圍星串低覽基敗錢今變命平業螢年告喜感段端輔說造參被頻右媒餘費級貝頭直也邀想腦顏據卷曆拷秒充算長往樂兩圈左水徑利特意準令伸少持規群斷欄率溫詳套經氣運強貼宗插屬軟給且箱智尚常產畫慧繳麼什待情風偵導景域紙協曲註拼鈕當稿藍滿都壓張站遠攝護住偏跳複總操遺太例舊起降佇側否私購但燈英層引員筆永圓寄簿剪濾季盤易比食票籍滑見角焦足學裡鏡尺章三素背逐升授牙訪障適去司言里維份抵階非該辨健它醒環場映超做克齊力專距仍汽退亮填觀況千精質隨王李劉陳楊趙黃周吳徐孫胡朱林郭馬羅梁宋鄭謝韓唐馮于董蕭曹袁鄧傅沈曾彭呂蘇盧蔣蔡賈丁魏薛葉閻余潘杜戴夏鍾汪田姜范石姚譚廖鄒熊陸郝孔崔康毛邱秦江史顧侯邵孟龍萬賴游詹簡涂柯歐偉芳娜敏靜麗磊軍洋勇艷傑娟濤秀蘭霞剛桂華玉萍紅鵬飛梅鑫波斌宇浩凱俊帆雪晨欣怡軒涵思雨佳琪燕玲志國春琳婷莉德福榮貴祥輝峰海淑惠美珍雅翰豪臺北南東西竹苗栗彰雲嘉義屏宜花蓮隆桃園市縣鄉鎮村鄰街巷弄樓室棟山河湖港島亞隻雙瓶袋盒冊輛把塊斤噸男女姓齡遞價客戶貨門職稅茶米麵油鹽醬醋肉魚蛋菜糖酒奶飯餅布衣褲鞋帽床桌椅櫃鍋碗杯藥醫院校銀廠店科技責股團'; // 851 Chinese, traditional
let commonMade = null;
const commonOf = () => (commonMade ||= { ko: new Set(COMMON), hanja: new Set(HANJA), ja: new Set(KANJI), zh: new Set(HANZI), zt: new Set(HANZI_T) });
// Each pair of bytes -> [cost, kind]: g Hangul, k kana, c a Han character, s a sign. COMMON..: the characters that most of a
// language's text is made of; the rest by where the encoding has it (its first level, its second level, its extension).
const COMMON_SIGNS = '€®©Ωαβγμ²³½¼¾￦™·…‥―∼～→←↑↓⇒※○●◎★☆■□◆◇▲△▼▽▶◀㎡㎥㎏㎎㎜㎝㎞ℓ㏄℃℉㈜㈱№℡§×÷±≤≥≠∞√°′″‘’“”「」『』【】〈〉《》、。\u3000♥♡♪々〆〇〒ー㊤㊥㊦';
const isCommonSign = (u, c) => between(u, 0xff01, 0xff5e) || between(u, 0xffe0, 0xffe6) || between(u, 0x2460, 0x246e) || between(u, 0x2160, 0x2169) || between(u, 0x3131, 0x314e) || between(u, 0x3260, 0x3262) || between(u, 0x24d0, 0x24d2) || COMMON_SIGNS.includes(c);
const isHan = (u) => between(u, 0x3400, 0x9fff) || between(u, 0xf900, 0xfaff);
const EAST_ASIAN = {
  'euc-kr': (c, u, a, b) => (between(u, 0xac00, 0xd7a3) ? [commonOf().ko.has(c) ? 6.5 : a >= 0xb0 && b >= 0xa1 ? 11 : 17, 'g'] : isHan(u) ? [HANJA_SEX.includes(c) ? 5 : commonOf().hanja.has(c) ? 7.5 : 10.5, 'c'] : null),
  shift_jis: (c, u, a, b) => (between(u, 0x3041, 0x30ff) ? [6, 'k'] : isHan(u) ? [commonOf().ja.has(c) ? 7.3 : (a << 8 | b) <= 0x9872 ? 10 : 13.5, 'c'] : null),
  gb18030: (c, u, a, b) => (isHan(u) ? [commonOf().zh.has(c) ? 6.6 : between(a, 0xb0, 0xd7) && b >= 0xa1 ? 10 : between(a, 0xd8, 0xf7) && b >= 0xa1 ? 13.5 : 19, 'c'] : null),
  big5: (c, u, a) => (isHan(u) ? [commonOf().zt.has(c) ? 6.6 : a <= 0xc6 ? 10.3 : 14.5, 'c'] : null),
};
const tables = new Map();
function tableOf(enc) {
  if (tables.has(enc)) return tables.get(enc);
  const grid = [], t = new Map();
  for (let a = 0x81; a < 0xff; a++) for (let b = 0x40; b < 0xff; b++) grid.push(a, b, 10);
  makeDecoder(enc, false).decode(new Uint8Array(grid)).split('\n').forEach((c, i) => {
    const a = grid[3 * i], b = grid[3 * i + 1], u = c.codePointAt(0);
    if (!c || c.length !== 1 || u < 0x80 || u === 0xfffd || (enc === 'shift_jis' && between(a, 0xa1, 0xdf))) return;
    // (the rows C6 to C8 of Big5 hold signs that Node's decoder has no character for)
    if (between(u, 0xe000, 0xf8ff)) { if (enc === 'big5' && between(a, 0xc6, 0xc8)) t.set(a << 8 | b, [COST.sign[1], 's']); return; }
    t.set(a << 8 | b, EAST_ASIAN[enc](c, u, a, b) || [COST.sign[isCommonSign(u, c) ? 0 : 1], 's']);
  });
  tables.set(enc, t);
  return t;
}
// half-width katakana (one byte): a voiced mark follows ka to to, ha to ho or u, no word starts with a small letter or the long
// mark, one alone is hardly a word, and brackets and stops stand where they do in text
const voices = (mark, c) => (mark === 0xdf ? between(c, 0xca, 0xce) : between(c, 0xb6, 0xc4) || between(c, 0xca, 0xce) || c === 0xb3);
function halfWidth(p, i, from, prev, open) {
  const c = p[i], before = prev === 'h', next = at(p, i + 1), after = between(next, 0xa6, 0xdf);
  if (c < 0xa6) return 7 + ((c === 0xa1 || c === 0xa4) && !prev) * 7 + (c === 0xa3 && !open) * 7 + (c === 0xa5 && !before && !after) * 7;
  let cost = c >= 0xde ? 3 : 4.1;
  if (c >= 0xde ? !(before && voices(c, p[i - 1])) : between(c, 0xa7, 0xb0) && !before) cost += 7;
  if (!before && !after) cost += from === 0 && p.length === 1 ? 4 : 7;
  if (!before && after && !between(at(p, i + 2), 0xa6, 0xdf)) cost += 3;
  if (prev === 'a' || letterByte(next)) cost += COST.mixed;
  if (prev === 'g' || prev === 'k' || prev === 'c') cost += COST.mixed;
  return cost;
}
const eastAsian = (enc) => (p, from, to, once) => {
  const t = tableOf(enc);
  let cost = 0, prev = '', lead = 0, open = false, clean = 0; // clean: common characters, until something else comes
  for (let i = from; i < to;) {
    const a = p[i], b = at(p, i + 1);
    if (a < 0x80) { cost += COST.ascii; prev = letterByte(a) ? 'a' : ''; i++; continue; }
    if (enc === 'shift_jis' && between(a, 0xa1, 0xdf)) { if (a === 0xa2) open = true; cost += halfWidth(p, i, from, prev, open); once.any = true; once.half = COST.half; if (prev !== 'a' && !letterByte(b)) once.apart = true; clean = NaN; prev = 'h'; i++; continue; }
    const v = t.get(a << 8 | b);
    if (!v) { cost += COST.broken[1]; once.broken = COST.broken[0]; if (clean >= 2) once.clean = true; clean = NaN; prev = ''; i += i + 1 < to && b > 0x7f ? 2 : 1; continue; }
    once.any = true;
    const [c, kind] = v, next = at(p, i + 2), ext = c === 17;
    cost += kind === 's' && prev === 's' && lead === a ? COST.row : c;
    if (kind === 'c' && enc === 'euc-kr') { once.hanja = COST.hanja; if (c > 8 && (digitByte(at(p, i - 1)) || (at(p, i - 1) === 32 && digitByte(at(p, i - 2))))) cost += 4; } // (100憩: rather 100台 in Chinese)
    else if (kind === 'g' || kind === 'k') once.own = true;
    if (kind !== 's') cost += ((prev === 'a') + letterByte(next)) * (ext ? 5 : kind === 'g' ? COST.joined[0] : COST.joined[1]);
    else if (letterByte(next) && b < 0x80) cost += 2;
    // its second byte is a letter and so is the next one, or it has letters on both sides: the middle of a Western word?
    if (kind !== 's' && letterByte(next) && (letterByte(b) || prev === 'a')) { cost += (letterByte(b) ? COST.inside[0] : 0) + (prev === 'a' ? COST.inside[1] : 0); clean = NaN; }
    else if (letterByte(next) && a === 0xa3) cost += 3;
    // \xB0C, \xB0F and \xB5m after a number
    if (ext && !letterByte(next) && (a === 0xb5 || (a === 0xb0 && (b === 67 || b === 70))) && (digitByte(at(p, i - 1)) || (at(p, i - 1) === 32 && digitByte(at(p, i - 2))))) cost += 8;
    if ((kind === 'c' && prev === 'g') || (kind === 'g' && prev === 'c') || (prev === 'h' && kind !== 's')) cost += COST.mixed;
    clean += kind !== 's' && c < 7.4 ? 1 : NaN;
    if (prev !== 'a' && !letterByte(next)) once.apart = true;
    prev = kind; lead = a; i += 2;
  }
  if (clean >= 1) once.clean = true;
  return cost;
};

// --- one byte for a character ---
// The cost of each letter as it stands in a string, then a digit: minus the natural logarithm of its share among the letters of
// Russian and Ukrainian, or among the letters past ASCII of one language (letters.py; it prints the few set a step apart).
const costs = (s) => new Map([...s.matchAll(/(\D)(\d)/g)].map((m) => [m[1], Number(m[2])]));
const CYRILLIC = costs('о2е2а2и3т3н3с3р3в3к3п3л3д3у4м4ь4ы4з4я4б4й4ч4г4ж5х5ю5ш5ф5ц5э5щ5ъ7ё7і3є5ї5ґ8');
const VOWEL = 'аеиоуыэюяёіїє';
const ODD_START = /^[ьъы]|[аеиоуыэюяёьъ][ьъ]|[жшчщгкх]ы|[чщ][яю]|[^аеиоуыэюяё]э|э[аеиоуыэюя]/;
const LATIN = {
  'windows-1252': ['ü1ä1ö2ß3', 'é0à2è3ê3ô5î5ç5â5œ6û6ï7ù7ë9', 'ó1á1í2ñ2ú3é3ü9', 'è1à1ù2ò3é3ì4', 'ã1ç2á2í2ó2ê3é3õ3ú3à4ô5â5', 'ë1é1ï2ó3è3ö4ü5', 'ä1ö1å1é8', 'æ1å1ø1é7', 'á2ð3é2í2ó2ú2ý3þ3æ2ö3'],
  'windows-1250': ['ł2ą2ę2ć2ż2ó2ś2ń3ź4', 'í1á2ř2ž2é3ě3č3š3ý3ů3ú4ň6ť6ó6ď6', 'á2ť2í2ž2é2č3ú3ý3š3ľ3ó4ô4ň4ď5ä6ĺ6', 'á1é1ó2ö2í2ő3ü4ú4ű4', 'č1ž1š1ć2đ3', 'ă1ţ1î2ş2â3'],
}; // German, French, Spanish, Italian, Portuguese, Dutch, Swedish and Finnish, Danish and Norwegian, Icelandic (by hand); Polish, Czech, Slovak, Hungarian, Croatian and Slovenian, Romanian
const letters = new Map();
const lettersOf = (enc) => { // byte -> { c: the small letter, big } or null; the sign otherwise
  if (letters.has(enc)) return letters.get(enc);
  const d = decoderFor(enc), t = Array.from({ length: 256 }, (_, b) => {
    const c = d.decode(new Uint8Array([b])), low = c.toLowerCase(), up = c.toUpperCase();
    return { c: low, sign: c, letter: b < 128 ? letterByte(b) : low !== up && b !== 0xb5 && b !== 0xaa && b !== 0xba, big: c !== low, none: !c || between(c.codePointAt(0), 0x80, 0x9f) || c === '\ufffd' };
  });
  letters.set(enc, t);
  return t;
};
function cyrillic(p, from, to, once) {
  const T = lettersOf('windows-1251');
  let cost = 0;
  for (let i = from; i < to;) {
    if (p[i] < 0x80) { cost += COST.ascii; i++; continue; }
    if (!T[p[i]].letter) { const s = T[p[i]]; if (s.none) once.broken = COST.broken[0]; else once.any = true; cost += s.none ? COST.broken[1] : '№«»–—…°“”„'.includes(s.sign) && !letterByte(at(p, i - 1)) ? 6 : 10; i++; continue; }
    once.any = true;
    let w = '', caps = 0, turned = 0, j = i;
    for (; j < to && p[j] > 0x7f && T[p[j]].letter; j++) { const { c, big } = T[p[j]]; w += c; if (big) { caps++; if (j > i) turned++; } cost += CYRILLIC.get(c) ?? 8; }
    const n = w.length;
    cost += n > 1 && caps === n ? 2 : 8 * turned + 1.5 * (caps - turned); // capitals alone, or a capital inside a word
    if (letterByte(at(p, i - 1)) || letterByte(at(p, j))) cost += 6;
    if (n === 1) cost += 'ивскоуя'.includes(w) ? 5 : 7; else if (n === 2) cost += 2;
    if (n > 3 && ![...w].some((c) => VOWEL.includes(c))) cost += 3;
    if (n > 1 && ODD_START.test(w)) cost += 6;
    let run = 0, vowels = false; // four or more consonants, or three or more vowels, side by side
    for (const c of w) { const v = VOWEL.includes(c); run = v === vowels ? run + 1 : 1; vowels = v; if (run === (v ? 3 : 5)) cost += 3; }
    i = j;
  }
  return cost;
}
// Where a letter does not stand: [the letter before] the letter [the letter after]. In Windows-1252 ñ but before a vowel, œ but
// before u, õ but before e, è and ê before a vowel, ì, ò and ù inside a word, ï and ë but after a vowel, ø and æ before
// most vowels or after a, o, u; these are the bytes of ń, ś, ő, č, ę, ě, ň, ů, ď, ř and ć in Windows-1250
const ODD = {
  'windows-1252': /^.(?:ñ[^aeiouáéíóú]|œ[^u]|õ[^e]|[èê][aeiouyáéíóúý]|[ìòù][^ ]|[øæ][aiouáéíóúý])|^[kpt]øe|^[aou][øæ]|^[^aeiouy][ïë]/,
  'windows-1250': /^[aeiou][őű]|^.śu/,
};
// Windows-1252 and 1250: a list with the cost in each language of the encoding
const latin = (enc) => (p, from, to, once) => {
  const T = lettersOf(enc), past = [];
  let cost = 0;
  for (let i = from; i < to; i++) {
    const b = p[i], x = T[b], l = i > 0 && T[p[i - 1]].letter, n = i + 1 < p.length && T[p[i + 1]].letter;
    if (b < 0x80) { cost += COST.ascii; continue; }
    if (!x.none) once.any = true;
    if (!x.letter) {
      if (x.none) once.broken = COST.broken[0];
      cost += x.none ? COST.broken[1] : at(p, i - 1) < 0x80 && at(p, i + 1) < 0x80 && signAt(b, p, i) ? 6 : l || n ? 13 : 11;
      continue;
    }
    if (x.big) cost += 1.5 + (l && !T[p[i - 1]].big ? 8 : 0); else if (!l && n && T[p[i + 1]].big) cost += 6;
    if (l && p[i - 1] > 0x7f && b !== 0xdf && enc === 'windows-1252') cost += 1.5; // (side by side as in größe and żółć, else hardly ever)
    if (!l && !n) cost += 3;
    past.push(ODD[enc].test((l ? T[p[i - 1]].c : ' ') + x.c + (n ? T[p[i + 1]].c : ' ')) ? '' : x.c);
  }
  return LANGUAGES[enc].map((m) => past.reduce((s, c) => s + 3.5 + (m.get(c) ?? COST.foreign), cost));
};
const LANGUAGES = Object.fromEntries(Object.entries(LATIN).map(([e, l]) => [e, l.map(costs)]));
// UTF-8 with bytes that are not: a whole character of it is hardly ever chance
const usualPair = (c) => between(c, 0xc3, 0xc5) || between(c, 0xce, 0xd1) || between(c, 0xd7, 0xdb); // Latin; Greek and Cyrillic; Hebrew and Arabic
// one of two bytes alone: a sign next to a number, a word of one letter (é, à, è, ò, ó), or hardly text
function aloneInUtf8(p, i) {
  const c = p[i], b = p[i + 1], by = (k) => digitByte(at(p, k)) || (at(p, k) === 32 && digitByte(at(p, k < i ? k - 1 : k + 1)));
  if (c === 0xc2) return by(i - 1) || by(i + 2) ? 0 : 4;
  return c !== 0xc3 ? (c < 0xc6 ? 4 : 9) : b === 0xa9 ? -1 : [0xa0, 0xa8, 0xb2, 0xb3].includes(b) ? 0 : 4;
}
function utf8(p, from, to, once) {
  let cost = 0;
  for (let i = from; i < to;) {
    const c = p[i], n = c < 0x80 ? 0 : between(c, 0xc2, 0xdf) ? 2 : between(c, 0xe0, 0xef) ? 3 : between(c, 0xf0, 0xf4) ? 4 : 1;
    if (!n) { cost += COST.ascii; i++; continue; }
    let k = 1; while (k < n && between(at(p, i + k), 0x80, 0xbf)) k++;
    if (n > 1 && k === n) once.any = once.own = true;
    if (n === 1 || k < n) { cost += COST.broken[1]; once.broken = COST.broken[0]; } else cost += n > 2 ? 7 : (usualPair(c) ? 5.5 : c === 0xc2 ? 7 : 13) + (to - from === 2 ? aloneInUtf8(p, i) : 0);
    i += k;
  }
  return cost;
}
const READERS = { 'utf-8': utf8, 'euc-kr': eastAsian('euc-kr'), shift_jis: eastAsian('shift_jis'), gb18030: eastAsian('gb18030'), big5: eastAsian('big5'), 'windows-1252': latin('windows-1252'), 'windows-1250': latin('windows-1250'), 'windows-1251': cyrillic }; // (a tie goes to the first)
// the encodings by cost, the best first: [{ encoding, cost, sum }] (sum: with the head start of a damaged file)
export function weigh(samples, first, lean) {
  const tokens = tokensOf(samples);
  return Object.entries(READERS).map(([encoding, read]) => {
    const once = {}, each = tokens.map(([p, from, to, share]) => [read(p, from, to, once), share]);
    let cost;
    if (LANGUAGES[encoding]) { // the language that costs least; a word of another one of the encoding's languages costs 2 more
      const best = each.map(([l]) => Math.min(...l) + COST.change);
      cost = Math.min(...LANGUAGES[encoding].map((_, k) => each.reduce((s, [l, share], i) => s + share * Math.min(l[k], best[i]), 0)));
    } else cost = each.reduce((s, [c, share]) => s + share * c, 0);
    cost += (once.broken || 0) + (once.broken && !once.any ? COST.none : 0) + (once.hanja || 0) + (once.half || 0) + (lean[encoding] || 0);
    // the head start: of a whole file, when a character stands apart from Latin letters; of a damaged one, on a web page, when it has Hangul or kana
    if (encoding === first && (once.broken ? once.own || (!lean.own && (once.hanja || once.half || !once.any)) : once.apart)) cost -= lean.first[encoding] || 0;
    // bytes that are no character do not outweigh a value the first guess reads whole, in common characters only
    return { encoding, cost, sum: encoding === first && once.broken && once.clean ? cost - (lean.clean || 0) : cost };
  }).sort((a, b) => a.sum - b.sum);
}

// The texts of a CSV or another plain text: what stands between line breaks, separators and quotes (none of these bytes
// is part of a character in the encodings tried), only those with a byte past ASCII. whole: the sample ends with the file;
// otherwise its last text may be cut and is left out.
const EDGE = new Set([0x0a, 0x0d, 0x09, 0x2c, 0x3b, 0x22]);
export function* cells(b, whole) {
  for (let i = 0; i < b.length;) {
    if (b[i] < 0x80) { i++; continue; }
    let from = i, to = i;
    while (from > 0 && i - from < 512 && !EDGE.has(b[from - 1])) from--;
    while (to < b.length && !EDGE.has(b[to])) to++;
    if (to < b.length || whole) yield b.subarray(from, to);
    i = to;
  }
}
// The texts with a byte past ASCII: at most 64 KiB of them
function samplesOf(texts) {
  const samples = [];
  let total = 0;
  for (let p of texts) {
    if (total >= 65536) break;
    if (p.length > 65536 - total) { // (one long text is cut after a byte of ASCII, so that no character is cut in two)
      let q = 65536 - total;
      while (q > 0 && p[q - 1] > 0x7f) q--;
      p = p.subarray(0, q || (65536 - total) & ~1);
    }
    if (p.some((c) => c > 0x7f)) { samples.push(p); total += p.length; }
  }
  return samples;
}
