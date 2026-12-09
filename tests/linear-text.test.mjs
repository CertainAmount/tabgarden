#!/usr/bin/env node
// Text from users' files read by index instead of by patterns that took time in the square (or more) of a run in it
// (2026-12-09, the second pass after commit 7d391fdb; tests/regex-scan.test.mjs keeps new ones out). For each function
// that replaced a pattern:
//   same    the new function and the pattern it replaced (written out here, or read from the source where it stays a
//           pattern) give the same result on chosen texts and on 20,000 texts made from pieces that matter to it
//   broken  a copy broken on purpose (a pattern changed the way a mistake would) differs from the pattern on those
//           texts: the comparison would see such a mistake
//   time    on a text that makes the pattern slow (built like the one tests/regex-scan.test.mjs's checker gave), the
//           pattern's processor time at twice the text is over RATIO times its time (square: about 4), and the new
//           function's is under (in step: about 2); tests/timing.mjs linear(), small sizes only (no load on purpose)
//   shapes  the new function alone on texts of other shapes than the pattern's slow one (2026-12-09: the first versionOf
//           took time in the square of major="1"> many times, where the pattern took none; one attack text per
//           function had not shown it): (a) named shapes of a case, through linear(); (b) a sweep over each function's
//           few pieces: one piece over and over, two pieces (ab, aab, abb) over and over, and one piece over and over
//           ended by another (a run its closing mark ends, or the start of a match that then fails), each at 60,000
//           and 120,000 characters; a text over 8 ms at the larger size and over 3 times its time at the smaller
//           (in step: about 2) is timed again (best of 3) and fails when it still is
//   Not seen: a slow shape made of three or more different pieces, or of pieces not in a case's sweep list.
// Usage: node tests/linear-text.test.mjs [--only <name part>] [--table] [--values]   exit 0 when every case holds
//   --values: one line per time check on stdout, "value <json>": the check, the function, the two sizes' processor
//   ms, their ratio, the limit, which side of it must hold, the tries and calls (to find a check that runs close to its
//   limit over many runs). A failure line always says the same (2026-12-09: one failure in 16 runs left no line).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { linear, bestOf, cpu } from './timing.mjs';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RATIO = 3;
const PATTERN_TRIES = 3; // measurements of a pattern at twice the text when the first is under RATIO (the middle one counts)
const argv = process.argv.slice(2), only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : null, table = argv.includes('--table'), values = argv.includes('--values');
// a time check: its numbers in its message, and (--values) as a line. must: '<' (in step: under the limit) or '>='
// (the pattern: at or over it)
const timed = (check, name, a, b, limit, must, extra = {}) => {
  const ratio = b / Math.max(a, extra.floorMs ?? 0.001), held = must === '<' ? ratio < limit : ratio >= limit;
  if (values) console.log('value ' + JSON.stringify({ check, name, a: +a.toFixed(2), b: +b.toFixed(2), ratio: +ratio.toFixed(3), limit, must, held, ...extra }));
  return { ratio, held, said: `${check} ${name}: ${a.toFixed(1)} and ${b.toFixed(1)} ms of processor time, ratio ${ratio.toFixed(2)} (must be ${must} ${limit})${Object.entries(extra).map(([k, v]) => `, ${k} ${v}`).join('')}` };
};
let n = 0;
const failed = [];                                        // every case runs; the failures are listed at the end
const ok = (c, m) => { n++; if (!c) failed.push(m); };
const mod = (f) => import(pathToFileURL(path.join(SITE, f)).href);
const source = (f) => fs.readFileSync(path.join(SITE, f), 'utf8');
// a pattern as written in a source file (the test fails when it is no longer there, so it follows the source)
const literal = (f, text) => { ok(source(f).includes(text), `${f}: the pattern ${text} as written there`); const m = /^\/([\s\S]*)\/([a-z]*)$/.exec(text); return new RegExp(m[1], m[2]); };
// a function of a file that cannot be imported here (src/common.js reads the page at its start), from its text
const fromSource = (f, names) => {
  const s = source(f), body = names.map((nm) => { const a = s.indexOf(`export function ${nm}(`); ok(a >= 0, `${f}: function ${nm}`); return s.slice(a + 7, s.indexOf('\n}\n', a) + 2); }).join('\n');
  return new Function(`${body}\nreturn { ${names.join(', ')} };`)();
};
const outcome = (f, x) => { try { return JSON.stringify({ v: f(x) }); } catch (e) { return JSON.stringify({ error: String(e && e.message) }); } };
let seed = 7;
// (Math.imul: a product past 2^53 loses its low bits, and the low bits of this generator repeat soon; the high ones used)
const rnd = (k) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % k; };
const made = (pieces, count, most = 14) => Array.from({ length: count }, () => { let t = ''; for (let k = rnd(most); k >= 0; k--) t += pieces[rnd(pieces.length)]; return t; });

const L = await mod('src/location-meta.js'), PD = await mod('src/photo-dates.js'), XL = await mod('src/sheet-read/xlsx.js'), HW = await mod('src/hwp-read.js');
const EE = await mod('src/epub-edit.js'), EM = await mod('src/epub-merge.js'), XS = await mod('src/xslt-read.js'), WC = await mod('src/word-changes-read.js');
const WM = await mod('src/word-comments-read.js'), PF = await mod('src/pdf-forms-read.js'), FX = await mod('src/fake-xls-read.js'), ID = await mod('src/id3/tags.js');
const MH = await mod('src/mail/header.js'), MM = await mod('src/mail/mime.js'), MN = await mod('src/mail/names.js'), VC = await mod('src/vcs-read.js');
const WA = await mod('src/webarchive/page.js'), CE = await mod('src/crop-engine.js'), CM = fromSource('src/common.js', ['baseName', 'trimSpaceDots']), PX = await mod('src/pdf-forms-xfa.js');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');

// the date functions as they were: the same function with the pattern and its argument as before
const DATE_OLD = '/^\\s*(\\d{4})-(\\d{2})-(\\d{2})(?:T(\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.\\d+)?)?)?\\s*(Z|[+-]\\d{2}:?\\d{2})?\\s*$/';
const DATE_NEW = '/^(\\d{4})-(\\d{2})-(\\d{2})(?:T(\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.\\d+)?)?)?\\s*(Z|[+-]\\d{2}:?\\d{2})?$/';
const rebuilt = (fn, swaps, args = {}) => {
  let t = fn.toString();
  for (const [a, b] of swaps) { ok(t.includes(a), `${fn.name}: ${a} in its text`); t = t.split(a).join(b); }
  return new Function(...Object.keys(args), `return (${t});`)(...Object.values(args));
};
const changesDateOld = rebuilt(WC.dateOf, [["DATE.exec(String(s || '').trim())", "DATE.exec(s || '')"]], { DATE: eval(DATE_OLD) });
const changesDateBroken = rebuilt(WC.dateOf, [["String(s || '').trim()", "String(s || '').replace(/^ +| +$/g, '')"]], { DATE: literal('src/word-changes-read.js', DATE_NEW) });
const commentsDateOld = rebuilt(WM.dateOf, [[DATE_NEW + ".exec(String(s || '').trim())", DATE_OLD + ".exec(s || '')"]]);
const commentsDateBroken = rebuilt(WM.dateOf, [["String(s || '').trim()", "String(s || '').replace(/^ +| +$/g, '')"]]);

const LINKS_OLD = /\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')|\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"')]*))\s*\)/gi;
const linksBy = (re) => (s) => [...s.matchAll(re)].map((m) => ({ index: m.index, end: m.index + m[0].length, value: m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '' }));
const COORD = /[+-]?\d{1,3}(?:[.,]\d+)*[.,]\d{3,}[NSEW]?(?:[+-]\d{1,3}[.,]\d{3,}(?:[+-][\d.]+)?\/?)?/g;
const elementsBy = (lit, body = '(?:\\s[^>]*)?', q = esc) => (s) => [...s.matchAll(new RegExp(`<${q(lit)}${body}>([^<]*)</${q(lit)}\\s*>`, 'g'))].map((m) => [m.index + m[0].indexOf('>') + 1, m[1]]);
const nameRefOld = (ref, single = false) => {
  const external = /\[[^\]]*\]/.test(ref) || /'(?:[^']|'')*[\\/:](?:[^']|'')*'!/.test(ref);
  const refShown = ref.replace(single ? /'([^']*)'!/g : /'((?:[^']|'')*)'!/g, (m, inner) => `'${inner.replace(/^.*[\\/]/, '')}'!`);
  return { ref, external, refShown };
};
const enrichedOld = (s, cmd = /<(?!<)[^>]*>/g) => s.replace(/<param>[\s\S]*?<\/param>/gi, '').replace(cmd, '').replace(/<</g, '<').replace(/\n(?!\n)/g, ' ').replace(/\n\n/g, '\n');
const execAt = (re) => (s) => { re.lastIndex = 0; const m = re.exec(s); return m ? [m.index, m[0]] : null; };
const testBy = (re) => (s) => { re.lastIndex = 0; return re.test(s); };
const groups = (re) => (s) => { const m = re.exec(s); return m ? [...m] : null; };
const ws = [' ', '\t', '\n', '\r', '\u00a0', '\u3000', '\u2028', '\ufeff', '\v', '\f'];
// src/crop-engine.js cleanXmp's pattern for an element holding 1,024 or more base64 characters, as it was there
const XMP_B64_EL = new RegExp(String.raw`<([\w.-]+:[\w.-]+)\b[^>]*>(?:[A-Za-z0-9+/=\s]|&#(?:x[0-9A-Fa-f]{1,2}|\d{1,3});){1024,}<\/\1>`, 'g'), B64_RUN = 'QUJD'.repeat(260);

// name, new, old, broken, pieces (made texts; most: pieces in one), chosen texts, attack(k): a text of about k characters
// (sameK: the k of the attack texts compared too, 300 and 1,000 when not given); sizes [old, new]: the smaller of the two
// sizes for the pattern and for the new function
const NUMBER_FILES = [
  ['src/compress-core.js', '/^[+-]?(\\d+\\.?\\d*|\\.\\d+)$/', '/^[+-]?(\\d+(?:\\.\\d*)?|\\.\\d+)$/'],
  ['src/compress-core.js', '/^(\\d+\\.?\\d*|\\.\\d+)$/', '/^(\\d+(?:\\.\\d*)?|\\.\\d+)$/'],
  ['src/long-page.js', '/^[+-]?(\\d+\\.?\\d*|\\.\\d+)$/', '/^[+-]?(\\d+(?:\\.\\d*)?|\\.\\d+)$/'],
  ['src/pdf-append/content.js', '/^[+-]?(\\d+\\.?\\d*|\\.\\d+)$/', '/^[+-]?(\\d+(?:\\.\\d*)?|\\.\\d+)$/'],
  ['src/pdf-append/parse.js', '/^[+-]?(\\d+\\.?\\d*|\\.\\d+)$/', '/^[+-]?(\\d+(?:\\.\\d*)?|\\.\\d+)$/'],
  ['src/xml-table-read.js', '/^[+-]?(?:[0-9]+\\.?[0-9]*|\\.[0-9]+)[eE][+-]?[0-9]+$/', '/^[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)[eE][+-]?[0-9]+$/'],
  ['src/xml-table-read.js', '/^[+-]?(?:[0-9]+\\.?[0-9]*|\\.[0-9]+)$/', '/^[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)$/'],
  ['src/sheet-read/numfmt.js', '/^(<=|>=|<>|<|>|=)\\s*(-?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?)$/', '/^(<=|>=|<>|<|>|=)\\s*(-?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][-+]?\\d+)?)$/'],
];
const CASES = [
  { name: 'location-meta coordsIn', now: L.coordsIn, old: (s) => [...s.matchAll(COORD)].map((m) => m[0]),
    broken: (s) => [...s.matchAll(/[+-]?\d{1,3}(?:[.,]\d+)*?[.,]\d{3,}[NSEW]?(?:[+-]\d{1,3}[.,]\d{3,}(?:[+-][\d.]+)?\/?)?/g)].map((m) => m[0]),
    pieces: ['1', '2', '12', '123', '1234', '0', '.', ',', '+', '-', 'N', 'S', 'E', 'W', '/', 'x', ' ', '.123', '37.5665', '126.978', '+37.5665+126.9780+050.1/'],
    chosen: ['', '37.56650,126.97800', '+37.5665+126.9780/', '1.2.3.4567.89', '1234.5678', '12.345N+012.3456-1.2.3/', '0,0,0,000'],
    attack: (k) => '0,0'.repeat(k / 3) + '0', sizes: [6000, 100000] },
  { name: 'photo-dates elementTexts', worst: (k) => '<xmp:CreateDate>2020</xmp:CreateDate>'.repeat(k / 37), now: (s) => PD.elementTexts(s, 'xmp:CreateDate'), old: elementsBy('xmp:CreateDate'), broken: elementsBy('xmp:CreateDate', '[^>]*'),
    pieces: ['<xmp:CreateDate', '</xmp:CreateDate', '<xmp:CreateDateX', '>', ' ', '\t', '\n', 'a="1"', 'a=">"', '2020-01-01', '<', '/', 'x', '\u3000'],
    chosen: ['<xmp:CreateDate>2020</xmp:CreateDate>', '<xmp:CreateDate a="1">2020</xmp:CreateDate >', '<xmp:CreateDate <xmp:CreateDate >x</xmp:CreateDate>', '<xmp:CreateDateX>1</xmp:CreateDate>'],
    attack: (k) => '<xmp:CreateDate '.repeat(k / 16), sizes: [40000, 100000] },
  { name: 'photo-dates elementTexts (a name with . and -)', now: (s) => PD.elementTexts(s, 'a.b:c-d'), old: elementsBy('a.b:c-d'), broken: elementsBy('a.b:c-d', undefined, (x) => x),
    pieces: ['<a.b:c-d', '</a.b:c-d', '<aXb:c-d', '>', ' ', 'v', '<', '\n'], chosen: ['<a.b:c-d>v</a.b:c-d>', '<aXb:c-d>v</aXb:c-d>'] },
  { name: 'sheet-read nameRef', now: XL.nameRef, old: nameRefOld, broken: (s) => nameRefOld(s, true),
    pieces: ["'", "''", "'!", '!', '[', ']', '\\', '/', ':', 'a', 'Sheet1', '\n', ' ', 'C:\\d\\', '[B.xlsx]', '\u2028', "'''"],
    chosen: ["'C:\\dir\\[Book.xlsx]Sheet1'!A1", "Sheet1!A1", "'a''b'!A1", "'x/y'!A1+'p\\q'!B2", "[1]Sheet1!A1", "''''!", "'''!"],
    attack: (k) => "''".repeat(k / 5) + "'/'".repeat(k / 5) + "/'/'!", sizes: [300, 100000], reps: 4, cube: true },
  { name: 'sheet-read nameRef (shown)', now: XL.nameRef, old: nameRefOld, attack: (k) => "!''\u0000".repeat(k / 4) + "!''!", sizes: [4000, 100000] },
  { name: 'hwp-read cellLine', now: HW.cellLine, old: (c) => c.replace(/\s*\n\s*/g, ' '), broken: (c) => c.replace(/[ \t]*\n[ \t]*/g, ' '),
    pieces: [...ws, 'a', '\r\n', 'bc'], chosen: ['a\n b', 'a \t\n\n c', 'no line end   here', ' \n '], attack: (k) => '\t'.repeat(k) + '\u0000\n', sizes: [6000, 200000] },
  { name: 'hwp-read versionOf', now: HW.versionOf, old: (s) => s.match(/\bmajor="(\d+)"[^>]*\bminor="(\d+)"/)?.slice(1) ?? null, broken: (s) => s.match(/\bmajor="(\d+)"[^>]*?\bminor="(\d+)"/)?.slice(1) ?? null,
    pieces: ['major="1"', 'minor="2"', 'major="', 'minor="', '12', '3', '"', '>', ' ', 'x', 'a', '_', '<v ', '/>', 'r="0"'],
    chosen: ['<hv:HCFVersion major="5" minor="1" micro="0"/>', 'xmajor="1" minor="2"', 'major="1">minor="2"', 'major="1" minor="2" minor="3"'],
    attack: (k) => 'r="0"major="0"'.repeat(k / 14) + 'r="0"', sizes: [24000, 100000],
    shapes: { 'major="1"> over and over': (k) => 'major="1">'.repeat(k / 10), '>major="1" over and over': (k) => '>major="1"'.repeat(k / 10), 'major="1"major="1"> over and over': (k) => 'major="1"major="1">'.repeat(k / 19) } },
  { name: 'epub-edit openTag', worst: (k) => '<a' + ' '.repeat(k) + '/>', now: EE.openTag, old: (t) => t.replace(/\s*\/>$/, '>'), broken: (t) => t.replace(/ *\/>$/, '>'),
    pieces: ['<a', ...ws, '/>', '/', '>', 'b="1"'], chosen: ['<a/>', '<a b="1" />', '<a\t\n/>', '<a>', '<a/>x'], attack: (k) => '\t'.repeat(k) + '>/>', sizes: [6000, 200000] },
  { name: 'epub-edit linksIn', now: EE.linksIn, old: linksBy(LINKS_OLD), broken: linksBy(/\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')|\burl\((?:"([^"]*)"|'([^']*)'|([^\s"')]*))\s*\)/gi),
    pieces: ['src', 'href', 'SRC', 'Href', 'url(', 'URL(', '=', ' ', '\t', '\n', '"', "'", ')', '(', 'a.png', 'x', '&amp;', 'xsrc', '_href', 'srcset', '\u00a0'],
    chosen: ['<img src="a.png">', "<a href = 'b.xhtml'>", 'background: url( "c.jpg" )', 'url(d.png)', 'url()', 'url( e.png x)', 'src=x', 'url("a)', "url('a' )"],
    attack: (k) => 'URL(='.repeat(k / 5) + '"', sizes: [8000, 100000] },
  { name: 'epub-edit linksIn (white space)', now: EE.linksIn, old: linksBy(LINKS_OLD), attack: (k) => 'url(' + ' '.repeat(k) + 'x', sizes: [6000, 100000] },
  { name: 'epub-merge beforeHash', now: EM.beforeHash, old: (s) => s.replace(/#.*$/, ''), broken: (s) => s.replace(/#[\s\S]*$/, ''),
    pieces: ['#', 'a', '\n', '\r', '\u2028', '\u2029', '/', '?', 'b.xhtml'], chosen: ['a.xhtml#x', 'a#b#c', '#\n', 'a#b\nc#d'], attack: (k) => '#'.repeat(k) + '\n', sizes: [6000, 200000] },
  { name: 'xslt-read beforeQuery', now: XS.beforeQuery, old: (s) => s.replace(/[?#].*$/, ''), broken: (s) => s.replace(/[?#][\s\S]*$/, ''),
    pieces: ['#', '?', 'a', '\n', '\r', '\u2028', '/', 'x.xsl'], chosen: ['a.xsl?x=1#y', 'a#b?c', '?\n', 'a?b\nc#d'], attack: (k) => '?'.repeat(k) + '\n', sizes: [6000, 200000] },
  { name: 'word-changes dateOf', now: WC.dateOf, old: changesDateOld, broken: changesDateBroken, dates: true, attack: (k) => '0000-00-00\t' + '\t'.repeat(k) + '0000-00-00', sizes: [6000, 200000] },
  { name: 'word-comments dateOf', now: WM.dateOf, old: commentsDateOld, broken: commentsDateBroken, dates: true, attack: (k) => '0000-00-00\t' + '\t'.repeat(k) + '0000-00-00', sizes: [6000, 200000] },
  { name: 'word-changes noEndLines', worst: (k) => '\n'.repeat(k), now: WC.noEndLines, old: (s) => s.replace(/\n+$/, ''), broken: (s) => s.replace(/[\n\r]+$/, ''),
    pieces: ['\n', '\r', 'a', ' '], chosen: ['a\n\n', '\n', 'a\r\n'], attack: (k) => '\n'.repeat(k) + '\u0000\n', sizes: [6000, 200000] },
  { name: 'word-comments trimLines', worst: (k) => '\n'.repeat(k), now: WM.trimLines, old: (s) => s.replace(/^\n+|\n+$/g, ''), broken: (s) => s.replace(/^[\r\n]+|[\r\n]+$/g, ''),
    pieces: ['\n', '\r', 'a', ' '], chosen: ['\n\na\n', '\n\n', 'a'], attack: (k) => '\u0000' + '\n'.repeat(k) + '\n\u0000', sizes: [6000, 200000] },
  { name: 'pdf-forms-read trimLines', worst: (k) => '\n'.repeat(k), now: PF.trimLines, old: (s) => s.replace(/^\n+|\n+$/g, ''), broken: (s) => s.replace(/^[\r\n]+|[\r\n]+$/g, ''),
    pieces: ['\n', '\r', 'a', ' '], chosen: ['\n\na\n', '\n\n', 'a'], attack: (k) => '\u0000' + '\n'.repeat(k) + '\n\u0000', sizes: [6000, 200000] },
  // (written by index from the start, 2026-12-09: the pattern is what it stands for)
  { name: 'pdf-forms-xfa trimXml', worst: (k) => ' '.repeat(k), now: PX.trimXml, old: (s) => s.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, ''), broken: (s) => s.trim(),
    pieces: [' ', '\t', '\n', '\r', 'a', '\u00a0', '\u2028'], chosen: ['  a  ', '\u00a0a\u00a0', '\r\n', '', 'a b'], attack: (k) => '\u0000' + ' '.repeat(k) + ' \u0000', sizes: [6000, 200000] },
  { name: 'fake-xls-read quoteEnds', worst: (k) => "'".repeat(k), now: FX.quoteEnds, old: (s) => s.replace(/^'+|'+$/g, (m) => '_'.repeat(m.length)), broken: (s) => s.replace(/^'+/g, (m) => '_'.repeat(m.length)),
    pieces: ["'", 'a', ' ', '_'], chosen: ["'a'", "'''", "a''b", ''], attack: (k) => "a" + "'".repeat(k) + "a", sizes: [6000, 200000] },
  { name: 'id3 noEndNul', worst: (k) => '\u0000'.repeat(k), now: ID.noEndNul, old: (s) => s.replace(/\0+$/, ''), broken: (s) => s.replace(/[\0 ]+$/, ''),
    pieces: ['\u0000', 'a', ' ', 'http://x/'], chosen: ['http://x/\u0000\u0000', '\u0000', 'a\u0000b'], attack: (k) => '\u0000'.repeat(k) + 'a\u0000', sizes: [6000, 200000] },
  { name: 'mail noSpaceOrParen', now: MH.noSpaceOrParen, old: (x) => x.replace(/\s+|\([^)]*\)/g, ''), broken: (x) => { const k = x.lastIndexOf(')'); return k < 0 ? x : x.slice(0, k + 1).replace(/\s+|\([^)]*\)/g, '') + x.slice(k + 1); },
    pieces: ['(', ')', ' ', '\t', '\n', 'a', '@', 'x.y'], chosen: ['a@b (c) d', '(((', 'a ( b', ' x)y ( z'], attack: (k) => '('.repeat(k) + '\t', sizes: [6000, 200000] },
  { name: 'mail commentsAsSpace', now: MH.commentsAsSpace, old: (x) => x.replace(/\((?:[^()\\]|\\.)*\)/g, ' '), broken: (x) => x.replace(/\((?:[^()\\]|\\[\s\S])*\)/g, ' '),
    pieces: ['(', ')', '\\', 'a', ' ', '\n', '\r', '\u2028', 'x(y)', '\\(', '\\)', '\\\\'], chosen: ['Mon, 1 Jan 2024 (UTC) 10:00', 'a (b \\) c) d', '(\\', '((a)'],
    attack: (k) => '(\\'.repeat(k / 2), sizes: [6000, 200000] },
  { name: 'mail tightColons', now: MH.tightColons, old: (x) => x.replace(/\s*:\s*/g, ':'), broken: (x) => x.split(':').map((t) => t.trim()).join(':'),
    pieces: [':', ...ws, 'a', '1'], chosen: ['10 : 20 :30', ' a: ', ':', 'a : : b'], attack: (k) => '\t'.repeat(k) + '\u0000:', sizes: [6000, 200000] },
  { name: 'mail noParens', now: MH.noParens, old: (x) => x.replace(/\(.*?\)/g, ''), broken: (x) => x.replace(/\([\s\S]*?\)/g, ''),
    pieces: ['(', ')', 'a', ' ', '\n', '\r', '\u2028', '\u2029', 'base64'], chosen: ['base64 (comment)', 'a (b\nc) d', '((x)', '(('], attack: (k) => '('.repeat(k) + '\n()', sizes: [6000, 200000] },
  { name: 'mail enrichedToText', now: MM.enrichedToText, old: enrichedOld, broken: (s) => enrichedOld(s, /<[^>]*>/g),
    pieces: ['<param>', '</param>', '<PARAM>', '</Param>', '<', '<<', '>', 'a', '\n', '\n\n', '<bold>', '</bold>', 'x'], chosen: ['<bold>a</bold>', '<<x>', '<param>p</param>t', 'a\nb\n\nc'],
    attack: (k) => 'PARAM><PARAM>'.repeat(k / 13) + 'PARAM>', sizes: [30000, 100000] },
  { name: 'mail enrichedToText (unclosed <)', now: MM.enrichedToText, old: enrichedOld, attack: (k) => '<\u0000'.repeat(k / 2), sizes: [6000, 200000] },
  { name: 'mail noDotsAtEnd', worst: (k) => '. '.repeat(k / 2), now: MN.noDotsAtEnd, old: (s) => s.replace(/[. ]+$/, ''), broken: (s) => s.replace(/\.+$/, ''),
    pieces: ['.', ' ', 'a', 'exe', '\t'], chosen: ['a.exe. .', '...', 'a b'], attack: (k) => '. '.repeat(k / 2) + 'x ', sizes: [6000, 200000] },
  { name: 'vcs-read splitSemi', now: VC.splitSemi, old: (v) => v.split(/\s*;\s*/), broken: (v) => v.split(';').map((x) => x.trim()),
    pieces: [';', ...ws, 'a', '20240101T100000'], chosen: ['a ; b;c', ' a;b ', ';;', 'a; ;b', ''], attack: (k) => '\t'.repeat(k) + '\u0000;', sizes: [6000, 200000] },
  { name: 'vcs-read nameAndAddress', worst: (k) => 'a'.repeat(k) + '\t<b>', now: VC.nameAndAddress, old: groups(/^(.*?)\s*<([^<>]+)>\s*$/), broken: groups(/^([\s\S]*?)\s*<([^<>]+)>\s*$/),
    pieces: ['<', '>', ...ws, 'a', '@', '"', 'Name'], chosen: ['"A B" <a@b.c>', 'a@b.c', '<a@b> ', 'x\n<a@b>', 'x\ny <a@b>', '<>', 'a <b <c>'], attack: (k) => 'a' + '\t'.repeat(k) + '<', sizes: [6000, 200000] },
  { name: 'webarchive fontUrls', now: WA.fontUrls, old: (v) => [...v.matchAll(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi)].map((x) => x[2]), broken: (v) => [...v.matchAll(/url\((["']?)([^"')]*)\1\s*\)/gi)].map((x) => x[2]),
    pieces: ['url(', 'URL(', '"', "'", ')', '(', ' ', '\t', '\n', 'a.woff2', 'x', ','], chosen: ['url("a.woff2") format("woff2"), url(b.ttf)', "url( 'c' )", 'url("d)', 'url()'],
    attack: (k) => 'URL('.repeat(k / 4), sizes: [4000, 100000] },
  { name: 'webarchive fontUrls (white space)', now: WA.fontUrls, old: (v) => [...v.matchAll(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi)].map((x) => x[2]), attack: (k) => 'url(' + ' '.repeat(k) + '"', sizes: [300, 100000] },
  { name: 'crop-engine noEncodedElements', now: CE.noEncodedElements, old: (s) => s.replace(XMP_B64_EL, ''), broken: (s) => s.replace(new RegExp(XMP_B64_EL.source.replace('\\b', ''), 'g'), ''),
    pieces: ['<a:b', '<a:b>', '</a:b>', '<a:b-', '</a:b->', '<a:bc', '</a:bc>', '<x.y:z.', '>', ' ', '<', 'a="1"', B64_RUN, '&#xA;'.repeat(1030), 'QUJD'.repeat(200), '&#10;', '&#1234;', '&#x0AB;',
      '　', '-', '.', ':', 'x', '</a:', '<a:b.c d="e">', '</a:b.c>', '<a:b>' + B64_RUN, '<a:b.c>' + B64_RUN + '</a:b', '<a:b-c d>' + '&#xA;'.repeat(1030) + '</a:b', '>' + B64_RUN + '</a:b.', '<a:b_c>' + B64_RUN],
    most: 8, chosen: ['<a:b>' + B64_RUN + '</a:b>', '<a:b->' + B64_RUN + '</a:b>', '<a:b-c d="1">' + B64_RUN + '</a:b-c>', '<a:b>' + B64_RUN.slice(4) + '</a:b>', 'x<p:q r="s">' + B64_RUN + '</p:q>y<p:q>z</p:q>'],
    attack: (k) => '0' + '<x:-A'.repeat(k / 5), sizes: [12000, 100000] },
  { name: 'epub-edit declaresPrefix', now: (t) => EE.declaresPrefix(t, 'opf'), old: (t) => new RegExp(`\\sxmlns:${'opf'}\\s*=`).test(t), broken: (t) => /xmlns:opf\s*=/.test(t),
    pieces: ['xmlns:opf', 'xmlns:op', 'xmlns:opfx', 'xmlns:', '=', '"', ...ws, 'a', '<dc:title', ' xmlns:opf="x"'], chosen: ['<dc:title xmlns:opf="x">', '<opf:title\txmlns:opf =\n"x">', '<a xmlns:opfx="x">', 'xmlns:opf="x"'] },
  { name: 'common trimSpaceDots', worst: (k) => ' '.repeat(k), now: CM.trimSpaceDots, old: (s) => s.replace(/^[\s.]+|[\s.]+$/g, ''), broken: (s) => s.replace(/^[ .]+|[ .]+$/g, ''),
    pieces: ['.', ...ws, 'a', 'b'], chosen: [' .a. ', '...', 'a b'], attack: (k) => 'x' + ' '.repeat(k) + 'x ', sizes: [6000, 200000] },
  { name: 'common baseName', now: CM.baseName, old: (name) => { const s = String(name || '').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/^[\s.]+|[\s.]+$/g, ''); return [...s].slice(0, 100).join('').trim() || 'file'; },
    broken: (name) => { const s = String(name || '').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/^[ .]+|[ .]+$/g, ''); return [...s].slice(0, 100).join('').trim() || 'file'; },
    pieces: ['.', ' ', '\t', 'a', 'b', ':', '/', '\u3000', '.txt', 'é'], chosen: ['report.pdf', ' . a .pdf', '...', ''] },
];
for (const [f, was, now] of NUMBER_FILES) {
  const a = literal(f, now), b = eval(was);
  CASES.push({ name: `number ${f} ${now}`, now: groups(a), old: groups(b), broken: groups(new RegExp(b.source.replace('\\.?', '\\.'), b.flags)),
    pieces: ['0', '1', '9', '12', '.', '+', '-', 'e', 'E', 'x', ' ', '<=', '>=', '<>', '<', '>', '='], chosen: ['1', '1.', '.5', '-1.5e3', '<=10', '1.2.3', '+.', '>= 2.5E-3'],
    attack: (k) => (/^\/\^\(</.test(now) ? '<' : '') + '1'.repeat(k) + 'x', sizes: [6000, 200000] });
}
{
  const UU_OLD = /^begin[ \t]+[0-7]{3,4}[ \t]+[^\r\n]*\r?\n/m, UU = literal('src/mail/bytes.js', '/^begin[ \\t]+[0-7]{3,4}[ \\t][^\\r\\n]*\\r?\\n/m');
  CASES.push({ name: 'mail decodeUu begin line', now: execAt(UU), old: execAt(UU_OLD), broken: execAt(/^begin[ \t]+[0-7]{3,4}[ \t]+[^\r\n]*\r?\n/),
    pieces: ['begin', ' ', '\t', '644', '0777', '12345', 'x', '\n', '\r', '\r\n', 'end', 'a', 'begin 644 '], chosen: ['begin 644 a.txt\n', 'x\nbegin 0777  b\r\n', 'begin 12345 c\n', 'begin 644\n'],
    attack: (k) => 'begin 644' + ' '.repeat(k) + 'x', sizes: [3000, 200000] });
  const SVG_OLD = /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i, SVG = literal('src/webarchive/page.js', '/^\\s*(<\\?xml[^>]*>\\s*)?(<!--[\\s\\S]*-->\\s*)?<svg[\\s>]/i');
  CASES.push({ name: 'webarchive SVG start', now: testBy(SVG), old: testBy(SVG_OLD), broken: testBy(/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*-->)?<svg[\s>]/i),
    pieces: ['<?xml version="1.0"?>', '<!--', '-->', '<!-- a -->', '<svg', '<svg>', '<svg ', '<SVG\n', ' ', '\n', '-', '>', 'x', '<', '<?xml', '<!---->'],
    chosen: ['<svg>', ' <?xml?>\n<!-- a --> <!-- b -->\n<svg xmlns="x">', '<!-- <svg> -->x', '<!--->-->< svg>', '<!---->'.repeat(8) + '<svg '],
    // the old pattern: 2 to the power of the comments (no <svg after them); 18 and 20 comments, not twice the text (14
    // and 16 took 0.1 and 0.5 ms, once in 10 whole runs under the ratio)
    attack: (k) => '<!---->'.repeat(k), oldK: [18, 20], sizes: [0, 100000], most: 8, sameK: [4, 10] });
}

// calls of fn for about TARGET ms of processor time: counted from whole runs of calls of at least 15 ms each (the
// smaller of two), not from one call, then one run of that many timed and the count raised until it takes at least
// LEAST ms, twice timing.mjs's floor of 20 (2026-12-09: the best of 3 single calls was under a call's share in a run,
// and the smaller size came to 14 to 20 ms, under the floor, in 6 of 7 whole runs; a call measured early in a run of
// the whole test could also be slower than later, 25 ms at the smaller size where 50 alone)
const TARGET = 50, LEAST = 40, MOST_CALLS = 1000000;
const callsFor = (fn) => {
  fn();
  let per = Infinity;
  for (let round = 0; round < 2; round++) {
    let calls = 0;
    const t = cpu();
    do { fn(); calls++; } while (cpu() - t < 15 && calls < MOST_CALLS);
    per = Math.min(per, (cpu() - t) / calls);
  }
  let reps = Math.min(MOST_CALLS, Math.ceil(TARGET / Math.max(per, 0.00005)));
  for (let round = 0; round < 3 && reps < MOST_CALLS; round++) {
    const t = cpu();
    for (let i = 0; i < reps; i++) fn();
    const took = cpu() - t;
    if (took >= LEAST) break;
    reps = Math.min(MOST_CALLS, Math.ceil(reps * TARGET / Math.max(took, 1)));
  }
  return reps;
};
// the new function's time at k1 and 2 k1 (texts tx), through linear() with callsFor's count; when the smaller size still
// came under LEAST ms (a count from a slow moment), timed again with the count scaled from that run (up to 3 times);
// only the last timing's checks count, and none is left out
const timeNew = async (name, fn, tx, k1) => {
  let reps = callsFor(() => fn(tx[0])), r = null, said = [];
  for (let round = 0; round < 3; round++) {
    said = [];
    r = await linear((c, m) => said.push([c, m]), { name, sizes: [k1, 2 * k1], ratio: RATIO, cap: 10000, make: (k) => { const t = tx[k === k1 ? 0 : 1]; return () => { for (let i = 0; i < reps; i++) fn(t); }; } });
    if (r.a >= LEAST || reps >= MOST_CALLS) break;
    reps = Math.min(MOST_CALLS, Math.ceil(reps * TARGET / Math.max(r.a, 1)));
  }
  const t = timed('new function in step', name, r.a, r.b, RATIO, '<', { sizes: `${k1}/${2 * k1}`, tries: r.tries, calls: reps, compared: r.compared });
  for (const [c, m] of said) ok(c, c ? m : `${m} — ${t.said}`);
  ok(r.compared, `${name}: the new function's time compared (${r.a.toFixed(1)} ms at the smaller size, ${reps} calls)`);
  return r;
};
const rows = [];
for (const c of CASES) {
  if (only && !c.name.includes(only)) continue;
  // same results
  const texts = [...(c.chosen || []), ...(c.dates
    ? made(['2020-01-02', '1999-12-31', 'T10:20', 'T23:59:59', ':30', '.5', 'Z', '+09:00', '-0500', ...ws, 'x', '0000-00-00', '2024-02-30T25:00'], 20000, 6).map((t, i) => (i % 2 ? ws[i % ws.length].repeat(i % 3) : '') + (i % 3 ? '2024-05-06' : '') + t)
    : c.pieces ? made(c.pieces, 20000, c.most) : []), ...(c.attack ? (c.sameK || [300, 1000]).map((k) => c.attack(k)) : [])];
  let same = 0, differ = 0, shown = 0;
  for (const t of texts) {
    const a = outcome(c.now, t), b = outcome(c.old, t);
    if (a === b) same++; else if (shown++ < 3) failed.push(`${c.name}: ${JSON.stringify(t).slice(0, 200)} new ${a.slice(0, 200)} pattern ${b.slice(0, 200)}`);
    if (c.broken && outcome(c.broken, t) !== b) differ++;
  }
  ok(same === texts.length, `${c.name}: the same as the pattern on ${texts.length} texts`);
  if (c.pieces || c.dates) ok(c.broken && differ > 0, `${c.name}: a copy broken on purpose differs on ${differ} of the ${texts.length} texts`);
  const row = { name: c.name, texts: texts.length, differ };
  // time: the pattern over RATIO at twice the text (square), the new function under
  if (c.attack) {
    const k0 = c.sizes[0];
    if (c.oldK) {
      const [x, y] = c.oldK.map((k) => c.attack(k)), ta = await bestOf(() => c.old(x)), tb = await bestOf(() => c.old(y));
      row.before = [ta, tb, tb / Math.max(ta, 0.001)];
      const t = timed('pattern grows faster than the text', c.name, ta, tb, RATIO, '>=', { sizes: c.oldK.join('/'), tries: 1, best: 3 });
      ok(t.held, t.said);
    } else {
      const fx = [k0, 2 * k0].map((k) => c.attack(k));
      // a ratio under the limit on the first measurement: PATTERN_TRIES measurements in all, and the middle one of them
      // is the one compared (2026-12-09: measured once, mail enrichedToText (unclosed <) came to 2.93 at 11.4/33.5 ms in
      // one of 20 whole runs, and its other runs 3.47 or more; 2026-12-10 review: passing on any one of three measurements
      // let a pattern that is not square pass on one lucky one; the middle of three must be over the limit)
      const once = () => linear(() => {}, { name: c.name + ' (pattern)', sizes: [k0, 2 * k0], ratio: RATIO, runs: 1, attempts: 1, floor: 2, make: (k) => { const t = fx[k === k0 ? 0 : 1]; return () => c.old(t); } });
      const runs = [await once()];
      if (runs[0].ratio < RATIO) while (runs.length < PATTERN_TRIES) runs.push(await once());
      const tries = runs.length, r = runs.slice().sort((x, y) => x.ratio - y.ratio)[(tries - 1) >> 1];
      row.before = [r.a, r.b, r.ratio];
      const t = timed('pattern at twice the text', c.name, r.a, r.b, RATIO, '>=', { sizes: `${k0}/${2 * k0}`, tries, square: c.cube ? 'cube: about 8' : 'about 4' });
      ok(t.held, t.said);
    }
    // calls in each timed run: timeNew (at least LEAST ms of processor time at the smaller size; timing.mjs compares from 20)
    // (worst: a text that makes the new function go through all of it, when the pattern's text does not)
    const k1 = c.sizes[1], r = await timeNew(c.name, c.now, [k1, 2 * k1].map((k) => (c.worst || c.attack)(k)), k1);
    row.after = [r.a, r.b, r.ratio, r.compared];
  }
  // (the shapes' results are compared after the pattern's time: run on them first, the pattern was no longer slow on the
  // attack text in this process, about 2 times at twice the text where it is 4 alone; why is not known here)
  for (const [shape, sh] of Object.entries(c.shapes || {})) {
    for (const t of [300, 1000].map((k) => sh(k))) ok(outcome(c.now, t) === outcome(c.old, t), `${c.name}, ${shape}: the same as the pattern at ${t.length} characters`);
    const k1 = 100000, r = await timeNew(`${c.name}, ${shape}`, c.now, [k1, 2 * k1].map((k) => sh(k)), k1);
    if (table) console.error(`${c.name}, ${shape}: ${r.a.toFixed(2)}/${r.b.toFixed(2)} ms x${r.ratio.toFixed(2)}`);
  }
  rows.push(row);
  if (table) console.error(`${c.name}: before ${row.before ? row.before.map((x) => x.toFixed?.(2)).join(' ') : '-'} after ${row.after ? row.after.map((x) => x.toFixed?.(2)).join(' ') : '-'}`);
}
// ---------- the sweep: every new function on texts of one or two of its pieces over and over (see the head) ----------
// The pieces: the marks the function looks for (opening and closing), a letter, white space, and a start of a match
const SWEEP = {
  'location-meta coordsIn': ['1', '123', '1234', '.', ',', 'N', '+', '/'],
  'photo-dates elementTexts': ['<xmp:CreateDate', '</xmp:CreateDate', '>', ' ', '<', 'a'],
  'sheet-read nameRef': ["'", "''", '!', '\\', '[', ']', 'a'],
  'hwp-read cellLine': ['a', ' ', '\n', '\t'],
  'hwp-read versionOf': ['major="1"', 'minor="2"', 'major="', 'minor="', '>', ' ', 'a'],
  'epub-edit openTag': ['<a', ' ', '/>', '/', '>'],
  'epub-edit linksIn': ['src', 'href=', 'url(', '=', '"', "'", ')', ' '],
  'epub-merge beforeHash': ['#', '\n', 'a'],
  'xslt-read beforeQuery': ['?', '#', '\n', 'a'],
  'word-changes dateOf': ['0000-00-00', ' ', '\t', 'T10:20', 'Z'],
  'word-comments dateOf': ['0000-00-00', ' ', '\t', 'T10:20', 'Z'],
  'word-changes noEndLines': ['\n', 'a'],
  'word-comments trimLines': ['\n', 'a'],
  'pdf-forms-read trimLines': ['\n', 'a'],
  'pdf-forms-xfa trimXml': [' ', '\t', 'a'],
  'fake-xls-read quoteEnds': ["'", 'a'],
  'id3 noEndNul': ['\u0000', 'a'],
  'mail noSpaceOrParen': ['(', ')', ' ', 'a', '\\'],
  'mail commentsAsSpace': ['(', ')', '\\', '\n', ' ', 'a'],
  'mail tightColons': [':', ' ', 'a'],
  'mail noParens': ['(', ')', '\n', 'a'],
  'mail enrichedToText': ['<param>', '</param>', '<', '>', '<<', '\n', 'a'],
  'mail noDotsAtEnd': ['.', ' ', 'a'],
  'vcs-read splitSemi': [';', ' ', 'a'],
  'vcs-read nameAndAddress': ['<', '>', ' ', '\n', 'a'],
  'webarchive fontUrls': ['url(', ')', '"', "'", ' ', 'a'],
  'crop-engine noEncodedElements': ['<a:b', '</a:b>', '>', 'QUJD', '&#10;', ' ', '<', 'a'],
  'epub-edit declaresPrefix': ['xmlns:opf', ' ', '=', 'a'],
  'common trimSpaceDots': ['.', ' ', 'a'],
  'common baseName': ['.', ' ', 'a', ':'],
  'mail decodeUu begin line': ['begin 644', ' ', '\t', '\n', 'x'],
  'webarchive SVG start': ['<!--', '-->', '<svg', ' ', '<?xml', '>'],
};
for (const c of CASES) if (c.name.startsWith('number ')) SWEEP[c.name] = ['1', '.', 'e', '<=', ' ', 'x'];
const swept = new Set();
let shapes = 0, slow = 0;
const cpuOf = (fn) => { const a = process.cpuUsage(); fn(); const b = process.cpuUsage(a); return (b.user + b.system) / 1000; };
for (const c of CASES) {
  if (only && !c.name.includes(only)) continue;
  const list = SWEEP[c.name];
  if (!list) { ok(swept.has(c.now) || /\(/.test(c.name), `${c.name}: no sweep list in SWEEP`); continue; }
  swept.add(c.now);
  const texts = [];
  for (const a of list) { texts.push(a); for (const b of list) if (b !== a) texts.push(a + b, a + a + b, a + b + b, [a, b]); }
  for (const t of texts) {
    const mk = (n) => (Array.isArray(t) ? t[0].repeat(Math.ceil((n - t[1].length) / t[0].length)) + t[1] : t.repeat(Math.ceil(n / t.length)).slice(0, n));
    const x = mk(60000), y = mk(120000);
    shapes++;
    let a = cpuOf(() => c.now(x)), b = cpuOf(() => c.now(y)), tries = 1;
    if (b > 8 && b / Math.max(a, 0.5) > 3) {
      a = Math.min(a, cpuOf(() => c.now(x)), cpuOf(() => c.now(x))); b = Math.min(b, cpuOf(() => c.now(y)), cpuOf(() => c.now(y))); tries = 2;
    }
    const bad = b > 8 && b / Math.max(a, 0.5) > 3;
    if (values && b > 8 && tries === 1) timed('sweep', `${c.name} ${JSON.stringify(t).slice(0, 40)}`, a, b, 3, '<', { floorMs: 0.5, tries });
    if (bad) slow++;
    if (tries > 1) ok(!bad, timed('sweep', `${c.name}: ${JSON.stringify(t).slice(0, 80)} over and over`, a, b, 3, '<', { floorMs: 0.5, sizes: '60000/120000', tries, best: 3, over: '8 ms at the larger size' }).said);
  }
}
// declaresPrefix reads the book's prefix as plain text, where the pattern read it as a pattern (2026-12-09): [ did not
// compile (the edit stopped), a.b matched xmlns:aXb, (a+)+ took time
if (!only || 'epub-edit declaresPrefix'.includes(only)) {
  let threw = false;
  try { new RegExp(`\\sxmlns:${'['}\\s*=`); } catch { threw = true; }
  ok(threw && EE.declaresPrefix('<x:title xmlns:[="u">', '[') === true, 'declaresPrefix: a prefix [ (the pattern did not compile) is found');
  ok(new RegExp(`\\sxmlns:${'a.b'}\\s*=`).test(' xmlns:aXb="u"') && EE.declaresPrefix(' xmlns:aXb="u"', 'a.b') === false && EE.declaresPrefix(' xmlns:a.b="u"', 'a.b') === true, 'declaresPrefix: the prefix a.b is not xmlns:aXb');
  const t = ' xmlns:' + 'a'.repeat(28) + '!', c0 = cpu(), r = EE.declaresPrefix(t, '(a+)+'), took = cpu() - c0;
  if (values) console.log('value ' + JSON.stringify({ check: 'answers at once', name: 'epub-edit declaresPrefix (a+)+', a: +took.toFixed(2), limit: 50, must: '<', held: took < 50 }));
  ok(r === false && took < 50, `declaresPrefix: the prefix (a+)+ on xmlns:aaa…! answers at once (${took.toFixed(1)} ms of processor time, must be < 50)`);
}
// the sweep catches the first versionOf (kept here as it was): its slow shape is one of the sweep's
{
  const versionOfFirst = (s) => {
    const word = (k) => k >= 0 && /\w/.test(s[k]);
    const digitsTo = (k) => { let j = k; while (j < s.length && s.charCodeAt(j) >= 48 && s.charCodeAt(j) <= 57) j++; return j > k && s[j] === '"' ? j : -1; };
    let pos = 0;
    for (;;) {
      const p = s.indexOf('major="', pos);
      if (p < 0) return null;
      const e = word(p - 1) ? -1 : digitsTo(p + 7);
      if (e < 0) { pos = p + 1; continue; }
      let g = s.indexOf('>', e + 1);
      if (g < 0) g = s.length;
      for (let k = s.lastIndexOf('minor="', g - 7); k > e; k = k ? s.lastIndexOf('minor="', k - 1) : -1) {
        const f = word(k - 1) ? -1 : digitsTo(k + 7);
        if (f >= 0) return [s.slice(p + 7, e), s.slice(k + 7, f)];
      }
      if (g >= s.length) return null;
      pos = g + 1;
    }
  };
  const t = 'major="1">', x = t.repeat(6000), y = t.repeat(12000), a = cpuOf(() => versionOfFirst(x)), b = cpuOf(() => versionOfFirst(y));
  const v = timed('sweep rule catches a square function', 'the first versionOf, "major=\\"1\\">" over and over', a, b, 3, '>=', { floorMs: 0.5, sizes: '60000/120000', tries: 1, over: '8 ms at the larger size' });
  ok(b > 8 && b / Math.max(a, 0.5) > 3, v.said);
}
if (table) console.error(`sweep: ${shapes} texts of one or two pieces, ${slow} slow`);
const f = (x) => (x ? `${x[0].toFixed(1)}/${x[1].toFixed(1)} ms x${x[2].toFixed(2)}${x[3] === false ? ' (not compared)' : ''}` : '-');
if (table) for (const r of rows) console.log(`${r.name}\t${r.texts}\tbroken differs on ${r.differ}\tbefore ${f(r.before)}\tafter ${f(r.after)}`);
for (const m of failed) console.log('FAIL ' + m);
// the failures in the error itself too: whatever keeps only the end of the output keeps them (2026-12-09: a run whose
// output was not kept left no trace of which check failed)
assert.equal(failed.length, 0, `${failed.length} of ${n} checks failed:\n${failed.map((m) => 'FAIL ' + m).join('\n')}`);
console.log(`linear-text.test: ${n} checks, ${rows.length} replaced patterns, the same results on ${rows.reduce((a, r) => a + r.texts, 0).toLocaleString('en-US')} texts, in time in step with the text (and on ${shapes.toLocaleString('en-US')} texts of one or two pieces over and over)`);
