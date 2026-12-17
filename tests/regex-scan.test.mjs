#!/usr/bin/env node
// Every pattern literal (/…/flags) of the site's scripts (src/**/*.js, *.mjs) checked for a time that grows faster than
// the text it runs on (2026-12-09). Patterns of the shapes /\s+$/, /<[^>]*>/g, /(a+)+b/ on text from a user's file had
// to be found one by one, tool after tool (commits 7d391fdb and the one after it); this checks them all, and a new one.
//
// The checker: recheck (MIT, devDependency; its own program for this machine, from the package recheck-<os>-<arch>, run
// once for all the patterns over standard input as its "agent", the way its JavaScript package does). A pattern it does
// not call safe (vulnerable, or unknown when it ran out of time) fails, unless ALLOW names the file and the pattern
// exactly with the reason it may stay: the text it runs on has a small limit, or is not from a file, or the code passes
// it only a part on which the pattern cannot take long. An ALLOW line that no longer matches a pattern the checker
// flags fails too (take it out).
//
// Patterns built with RegExp(…) or new RegExp(…) (2026-12-09): a call whose arguments are strings, template text and
// constants of the file is worked out from its text and checked the same way (callsOf). A call with a value known only
// when the code runs must be in RUNTIME, with why no text from a user's file can make the pattern slow or wrong, and
// sample values to build it with and check it; a new such call not in RUNTIME fails (src/epub-edit.js declaresPrefix
// and src/crop-engine.js noEncodedElements replaced two found this way).
//
// Limits: work that is not a pattern (indexOf or slice in a loop over the text) is not checked here: tests/linear-
// text.test.mjs and tests/hostile.mjs time those (src/photo-dates.js elementTexts replaced such a new RegExp). A
// RUNTIME line's pattern is checked with its sample values only. The reading is a small tokenizer, not a parser: each
// literal it finds must compile, so a misreading shows as a failure.
//
// Also checked: patterns planted in a made-up file are all flagged (the check catches them), a safe one is not; calls
// planted in another are worked out or found not listed; and the processor time of the whole run (this process and the
// checker's) is under 60 s.
// Usage: node tests/regex-scan.test.mjs [--list] [--calls]   (--list: every flagged pattern with its file and line;
// --calls: every RegExp(…) call, what it builds or that it is known only when run)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CPU_LIMIT_MS = 60000;
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };

// file, pattern as written, why it may stay
export const ALLOW = [
  ['src/bookmarks/index.js', String.raw`/<meta\b[^>]*?charset\s*=\s*["']?\s*([A-Za-z0-9_.:-]+)/i`, 'the first 2,048 bytes of the file only (declaredCharset): 2.1 ms at 1,028 characters built to be slow (2026-12-09)'],
  ['src/car-sheet.js', String.raw`/=+$/`, 'runs on what btoa wrote: = only at its end, at most two'],
  ['src/crop-engine.js', String.raw`/<xmp:Thumbnails\b[^>]*\/>|<xmp:Thumbnails\b[\s\S]*?<\/xmp:Thumbnails>/g`, 'the XMP of one JPEG APP1 segment (at most 65,533 bytes): 24 ms at that size built to be slow'],
  ['src/crop-engine.js', String.raw`/<(GImage|GDepth):Data\b[\s\S]*?<\/\1:Data>/g`, 'the XMP of one JPEG APP1 segment (at most 65,533 bytes): 46 ms at that size built to be slow'],
  ['src/crop-engine.js', String.raw`/<xmpNote:HasExtendedXMP\b[\s\S]*?<\/xmpNote:HasExtendedXMP>/g`, 'the XMP of one JPEG APP1 segment (at most 65,533 bytes): 14 ms at that size built to be slow'],
  ['src/csv-excel.js', String.raw`/^'+|'+$/g`, "the chosen file's own name (file systems: 255 bytes)"],
  ['src/csv-excel.js', String.raw`/'+$/`, 'a sheet name cut to 31 characters before'],
  ['src/fake-xls-read.js', String.raw`/<meta\b[^>]*?charset\s*=\s*["']?\s*([A-Za-z0-9_.:-]{1,40})/i`, 'the first 4,096 bytes of the file only (encodingOf): 0.5 ms built to be slow'],
  ['src/location-meta.js', String.raw`/<[^>]*>/g`, 'textOf gets the body between two tags of XMP that xmlTokens read whole: every < there starts a tag, comment, CDATA or PI that ends with >, so no search goes past the next >'],
  ['src/mail/bytes.js', String.raw`/^begin[ \t]+[0-7]{3,4}[ \t][^\r\n]*\r?\n/m`, 'm flag: tried at the start of each line only, and each line once ([^\\r\\n]* stops at its end; the text is Latin-1, no U+2028); the checker\'s text (begin, tab, 000, tab, space, repeated on one line) 0.46 and 0.91 ms at 20,000 and 40,000 (tests/linear-text.test.mjs times the same line at 200,000)'],
  ['src/mail/header.js', String.raw`/\s+|\([^)]*\)/g`, 'noSpaceOrParen passes it the text up to the last ) only: every ( there has a ) after it'],
  ['src/mail/mime.js', String.raw`/<(?!<)[^>]*>/g`, 'noCommands passes it the text up to the last > only: every < there has a > after it'],
  ['src/mail/msg.js', String.raw`/<meta[^>]+charset=["']?([A-Za-z0-9_\-:.]+)/i`, 'the first 2,048 bytes of the HTML body only: 0.3 ms built to be slow'],
  ['src/mp3-tags.js', String.raw`/^[\s.]+|[\s.]+$/g`, "the chosen files' own names (file systems: 255 bytes)"],
  ['src/page-numbers.js', String.raw`/\.?0+$/`, 'a number written by toFixed(4)'],
  ['src/page-size.js', String.raw`/0+$/`, 'a number written by toFixed(20)'],
  ['src/pdf-append/write.js', String.raw`/0+$/`, 'numbers written by toFixed(4) and toFixed(10)'],
  ['src/pdf-forms-read.js', String.raw`/\d+[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+obj\b/`, 'the end of the file after its last startxref, at most 4,096 bytes and the keyword (intact()): 2.0 ms built to be slow'],
  ['src/pdf-meta.js', String.raw`/<[^>]*>/g`, 'noTags passes it the text up to the last > only: every < there has a > after it'],
  ['src/pdf-stamp.js', String.raw`/\.?0+$/`, 'a number written by toFixed(4)'],
  ['src/pdf-text.js', String.raw`/^(\d{0,9})\s*(-)?\s*(\d{0,9})$/`, "a part of the page range typed into the page's box, not text from a file"],
  ['src/png/licenses.mjs', String.raw`/ \(.*\)$/`, "a build script reading cargo tree's lines, not run on the site"],
  ['src/png/licenses.mjs', String.raw`/"((?:[^"\\]|\\.)*)"/g`, 'a build script reading Cargo.toml, not run on the site'],
  ['src/png/licenses.mjs', String.raw`/^license\s*=\s*(\[[^\]]*\]|"[^"]*")/m`, "a build script reading Cargo.toml, not run on the site (built from RUNTIME's sample k)"],
  ['src/safe-out.js', String.raw`/^[\s.]+|[\s.]+$/g`, 'the name was cut to maxChars characters before (0.2 ms at 502 built to be slow)'],
  ['src/safe-out.js', String.raw`/[\s.]+$/`, 'the name was cut to maxBytes bytes before (0.8 ms at 1,000)'],
  ['src/sheet-read/numfmt.js', String.raw`/0+$/`, 'the digits of one double (toExponential(14), or as many decimals as the format has places): the zeros before its last digit that is not 0 are about 340 at most (5e-324 and 17 digits); the zeros after it end the text and are taken from the first'],
  ['src/sheet-read/numfmt.js', String.raw`/\.?0*$/`, 'a number already cut to 11 characters'],
  ['src/sheet-read/xls-book.js', String.raw`/^'+|'+$/g`, '.xls sheet names: the BIFF record gives their length in one byte (255)'],
  ['src/sheet-read/xls-formula.js', String.raw`/^[Rr]\d*[Cc]?\d*$/`, 'a sheet name in an .xls formula: the BIFF record gives its length in one byte (255)'],
  ['src/tiff-pdf.js', String.raw`/\.?0+$/`, 'a number written by toFixed(6)'],
  ['src/tools/compress-pdf.js', String.raw`/\s*(kb|mb)$/i`, "the size typed into the page's box, not text from a file"],
  ['src/tools/split-pdf.js', String.raw`/\s*[\r\n]+\s*/`, "text pasted into the page's range box, not text from a file"],
  ['src/vcard-write.js', String.raw`/^[\s.]+|[\s.]+$/g`, 'a name cut to 80 characters before'],
  ['src/vcs-read.js', String.raw`/=+$/`, 'the text matched /^[A-Za-z0-9+/]*={0,2}$/ just before: = only at its end, at most two'],
  ['src/webarchive-worker.js', String.raw`/<title[^>]*>([\s\S]{0,2000}?)<\/title/i`, 'the first 65,536 bytes of the page, and at most 2,000 characters of title from each <title: 27 ms at that size built to be slow'],
  ['src/webarchive/names.js', String.raw`/[ .]+$/`, 'a name cut to NAME_MAX (120) characters before'],
  ['src/webarchive/page.js', String.raw`/<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9_.:-]+)/i`, 'the first 1,024 bytes of a resource only: 0.4 ms at 452 characters built to be slow'],
  ['src/xslt-read.js', String.raw`/<[^>]*>/g`, 'at most 1,000 characters of the title'],
  ['src/xslt-read.js', String.raw`/<style\b[^>]*>([\s\S]*?)<\/style>/gi`, "forFrame gets safeHtml's output: each < there starts a tag it wrote and closed (text and attribute values are escaped), each style element closed"],
  ['src/xslt-read.js', String.raw`/(<[a-z][^>]*?\s)style="/gi`, "forFrame gets safeHtml's output: each < there starts a tag it wrote, ended by > (text and attribute values are escaped)"],
];

// ---------- the pattern literals and the RegExp(…) calls of a script ----------
// after these words a / starts a pattern (after a name, a number, ) or ] it divides)
const BEFORE = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);
// literals: { source, flags, text, line }; calls: { line, args: [each argument as written] } of each RegExp( and
// new RegExp(; spans: [start, end) of each string, pattern literal and piece of template text (from its ` or } to its
// ` or ${)
export function scan(src) {
  const out = [], calls = [], spans = [], n = src.length, stack = []; // stack: ( [ { and ${; a ( of RegExp keeps its commas
  let i = 0, prev = 'op', afterRegExp = false;
  const lineOf = (k) => { let c = 1; for (let j = src.indexOf('\n'); j >= 0 && j < k; j = src.indexOf('\n', j + 1)) c++; return c; };
  const template = (from) => { // from after ` (or the } of ${…}) to the closing ` or the next ${
    for (; i < n; i++) {
      if (src[i] === '\\') { i++; continue; }
      if (src[i] === '`') { i++; spans.push([from, i]); prev = 'value'; return; }
      if (src[i] === '$' && src[i + 1] === '{') { i += 2; spans.push([from, i]); stack.push({ ch: '${' }); prev = 'op'; return; }
    }
    spans.push([from, n]);
  };
  while (i < n) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); i = e < 0 ? n : e; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    const call = afterRegExp; // the word just before this was RegExp
    afterRegExp = false;
    if (c === '"' || c === "'") { const s = i; for (i++; i < n && src[i] !== c; i++) if (src[i] === '\\') i++; i++; spans.push([s, i]); prev = 'value'; continue; }
    if (c === '`') { i++; template(i - 1); continue; }
    if (c === '/') {
      if (prev === 'value') { i++; prev = 'op'; continue; }
      const start = i;
      let cls = false;
      for (i++; i < n; i++) {
        const d = src[i];
        if (d === '\\') { i++; continue; }
        if (d === '\n') throw new Error(`a pattern that runs past its line at line ${lineOf(start)}`);
        if (cls) { if (d === ']') cls = false; } else if (d === '[') cls = true; else if (d === '/') break;
      }
      const body = src.slice(start + 1, i);
      let flags = '';
      for (i++; i < n && /[a-z]/.test(src[i]); i++) flags += src[i];
      out.push({ source: body, flags, text: `/${body}/${flags}`, line: lineOf(start) });
      spans.push([start, i]);
      prev = 'value';
      continue;
    }
    if (/[A-Za-z_$\\]/.test(c) || c.charCodeAt(0) > 127) {
      const s = i;
      while (i < n && (/[\w$\\]/.test(src[i]) || src.charCodeAt(i) > 127)) i++;
      const word = src.slice(s, i);
      prev = BEFORE.has(word) ? 'op' : 'value';
      afterRegExp = word === 'RegExp' && src[s - 1] !== '.';
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1]))) { while (i < n && /[\w.]/.test(src[i])) i++; prev = 'value'; continue; }
    if (c === '(' || c === '[' || c === '{') { stack.push(c === '(' && call ? { ch: c, at: i, commas: [] } : { ch: c }); i++; prev = 'op'; continue; }
    if (c === ',' && stack.length && stack[stack.length - 1].commas) { stack[stack.length - 1].commas.push(i); i++; prev = 'op'; continue; }
    if (c === ')' || c === ']') {
      const top = stack.pop();
      if (top && top.commas) {
        const cuts = [top.at, ...top.commas, i];
        calls.push({ line: lineOf(top.at), args: cuts.slice(1).map((e, k) => src.slice(cuts[k] + 1, e).trim()).filter((a) => a) });
      }
      i++; prev = 'value'; continue;
    }
    if (c === '}') {
      const top = stack.pop();
      i++;
      if (top && top.ch === '${') { template(i - 1); continue; }
      prev = 'op'; continue;
    }
    if ((c === '+' || c === '-') && src[i + 1] === c) { i += 2; continue; } // x++ / x-- leave what came before
    i++; prev = 'op';
  }
  return { literals: out, calls, spans };
}
export const literals = (src) => scan(src).literals;
const scripts = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? scripts(p) : /\.m?js$/.test(e.name) ? [p] : [];
}).sort();

// ---------- what a RegExp(…) call builds ----------
// A call is worked out when its arguments are made only of strings, template text, pattern literals, String.raw,
// .source, .flags, + and names of constants. A constant: a name in capitals declared once in the file, with const on
// one line, made the same way, and not also the name of a parameter, a loop's value or a part taken out of an array or
// object (then which one a call means is not known from the text). Anything else is known only when the code runs: it
// is looked up in RUNTIME, and with that line's sample values (try) built and checked like the rest.
const KNOWN = new Set(['String', 'raw', 'source', 'flags', 'RegExp', 'new']);
const blanked = (text) => { let s = '', at = 0; for (const [a, b] of scan(text).spans) { s += text.slice(at, a) + ' 0 '; at = b; } return s + text.slice(at); };
const onlyOf = (text, names) => {
  const r = blanked(text);
  return /^[\s\w$+.(),=;]*$/.test(r) && (r.match(/[A-Za-z_$][\w$]*/g) || []).every((w) => KNOWN.has(w) || names.has(w));
};
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function declaredOnce(src, name) {
  const w = reEsc(name), b = `(?<![\\w$])${w}(?![\\w$])`;
  // given a value once (const NAME = or , NAME = ), never declared with let, var, function or class
  if ((src.match(new RegExp(`${b}\\s*=(?![=>])`, 'g')) || []).length !== 1 || new RegExp(`\\b(?:let|var|function|class)\\s+${w}(?![\\w$])`).test(src)) return false;
  // a parameter, a loop's value or a part taken out: not one constant
  for (const m of src.matchAll(/function\s*[\w$]*\s*\(([^)]*)\)|\(([^()]*)\)\s*=>|catch\s*\(([^)]*)\)|\b(?:const|let|var)\s*([[{][^=;]*)/g)) if (new RegExp(b).test(m[1] ?? m[2] ?? m[3] ?? m[4])) return false;
  return !new RegExp(`${b}\\s*=>`).test(src);
}
// the constants of a file: name -> value (a string or a pattern)
function constantsOf(src) {
  const vals = {};
  for (const line of src.split('\n')) {
    const m = /^\s*(?:export\s+)?const\s+(?=[A-Z][A-Z0-9_]*\s*=)/.exec(line);
    if (!m) continue;
    const rest = line.slice(m[0].length), end = rest.lastIndexOf(';');
    if (end < 0) continue;
    const decl = rest.slice(0, end), lhs = [...blanked(decl).matchAll(/(?:^|,)\s*([A-Za-z_$][\w$]*)\s*=(?![=>])/g)].map((x) => x[1]);
    if (!lhs.length || !lhs.every((x) => /^[A-Z][A-Z0-9_]*$/.test(x) && declaredOnce(src, x))) continue;
    if (!onlyOf(decl, new Set([...Object.keys(vals), ...lhs]))) continue;
    const ctx = vm.createContext({ ...vals });
    try { vm.runInContext(`var ${decl};`, ctx, { timeout: 1000 }); } catch { continue; }
    for (const x of lhs) if (typeof ctx[x] === 'string' || (ctx[x] && typeof ctx[x].source === 'string')) vals[x] = ctx[x];
  }
  return vals;
}
// file, the arguments as written (joined with ", "), why the value that comes when the code runs is no danger, sample
// values of its names (try) to build the pattern with and check it like the others (null: not built here)
export const RUNTIME = [
  ['src/crop-engine.js', "`(${k}\\\\s*=\\\\s*[\"'])\\\\d+([\"'])`, 'g'", "k is one of the two names of the loop's own list (exif:PixelXDimension, exif:PixelYDimension), not from the file", { k: 'exif:PixelXDimension' }],
  ['src/crop-engine.js', "`(<${k}>)\\\\d+(</${k}>)`, 'g'", "k is one of the two names of the loop's own list (exif:PixelXDimension, exif:PixelYDimension), not from the file", { k: 'exif:PixelYDimension' }],
  ['src/csv-excel.js', "`[${delimiter === '\\t' ? '\\\\t' : delimiter}\\\\r\\\\n\"]`, 'g'", 'the delimiter is one of DELIMITERS (, tab ;), from the page\'s list or guessDelimiter, which picks from the same three', { delimiter: ';' }],
  ['src/mail/html.js', "'</' + name + '(?=[\\\\t\\\\n\\\\f\\\\r />])', 'ig'", 'name is one of the RAWTEXT element names (RAWTEXT.has(name) just before): script, style, title and six more', { name: 'textarea' }],
  ['src/pdf-meta.js', "`(?:^|[\\\\s<])${q}\\\\s*=\\\\s*(?:\"([^\"]*)\"|'([^']*)')`, 'g'", 'q is esc() of one of XMP_PROPS or its OLD_PREFIX form, names in the code, not from the file', { q: 'xmpMM:DocumentID' }],
  ['src/pdf-pages.js', '`^/TgPage-${nonce}-(-?\\\\d+)$`', "nonce: Math.random().toString(36), letters and digits made here; the pattern is tried on PDF names, ^…$ whole", { nonce: 'k3j9x0aa' }],
  ['src/photo-dates.js', "`(?<![\\\\w:.-])${q}\\\\s*=\\\\s*([\"'])([^\"'<>]*)\\\\1`, 'g'", "q is reEsc() of a prefix the file declares (matched [A-Za-z_][\\w.-]*) and a property name of XMP_PROPS: written as plain text in the pattern", { q: 'xmp:CreateDate' }],
  ['src/png/licenses.mjs', "`^${k}\\\\s*=\\\\s*(\\\\[[^\\\\]]*\\\\]|\"[^\"]*\")`, 'm'", "a build script; k is a field name the script passes (license, authors…), not run on the site", { k: 'license' }],
  ['src/unmerge-cells.js', "`\\\\s${name}\\\\s*=\\\\s*([\"'])(.*?)\\\\1`", "name is an attribute name the code passes (r, s, t, ref, spans, Id, Type, Target, TargetMode), not from the file; the pattern is tried on one tag, which [^<>] bounds where the tag was matched", {name: 'ref'}],
  ['src/unmerge-cells.js', "`<${P}mergeCells\\\\b[^<>]*?(/?)>`, 'g'", "P is '' or the worksheet's own prefix and a colon, matched by /<(?:(\\w+):)?worksheet\\b/ (letters, digits and _): plain text in the pattern; every repeat inside a tag is [^<>], which stops at the next tag", {P: 'x:'}],
  ['src/unmerge-cells.js', "`<${P}mergeCell\\\\b[^<>]*>`, 'g'", "P is '' or the worksheet's own prefix and a colon, matched by /<(?:(\\w+):)?worksheet\\b/ (letters, digits and _): plain text in the pattern; every repeat inside a tag is [^<>], which stops at the next tag", {P: 'x:'}],
  ['src/unmerge-cells.js', "`<${P}dimension\\\\b[^<>]*>`", "P is '' or the worksheet's own prefix and a colon, matched by /<(?:(\\w+):)?worksheet\\b/ (letters, digits and _): plain text in the pattern; every repeat inside a tag is [^<>], which stops at the next tag", {P: 'x:'}],
  ['src/unmerge-cells.js', "`<${P}c\\\\b([^<>]*?)(/?)>`, 'g'", "P is '' or the worksheet's own prefix and a colon, matched by /<(?:(\\w+):)?worksheet\\b/ (letters, digits and _): plain text in the pattern; every repeat inside a tag is [^<>], which stops at the next tag", {P: 'x:'}],
  ['src/unmerge-cells.js', "`<${P}${name}(?:\\\\s[^<>]*)?>`", "name is 'v' or 'is', from the code; P is '' or the worksheet's own prefix and a colon, matched by /<(?:(\\w+):)?worksheet\\b/ (letters, digits and _): plain text in the pattern; the repeat inside the tag is [^<>], and the closing tag is found by indexOf", {P: 'x:',name: 'v'}],
  ['src/unmerge-cells.js', "`<${P}is\\\\b[^<>]*/>`", "P is '' or the worksheet's own prefix and a colon, matched by /<(?:(\\w+):)?worksheet\\b/ (letters, digits and _): plain text in the pattern; every repeat inside a tag is [^<>], which stops at the next tag", {P: 'x:'}],
  ['src/unmerge-cells.js', "`<${P}(f|is)\\\\b`", "P is '' or the worksheet's own prefix and a colon, matched by /<(?:(\\w+):)?worksheet\\b/ (letters, digits and _): plain text in the pattern; every repeat inside a tag is [^<>], which stops at the next tag", {P: 'x:'}],
  ['src/unmerge-cells.js', "`<${P}f\\\\b`", "P is '' or the worksheet's own prefix and a colon, matched by /<(?:(\\w+):)?worksheet\\b/ (letters, digits and _): plain text in the pattern; every repeat inside a tag is [^<>], which stops at the next tag", {P: 'x:'}],
  ['src/unmerge-cells.js', "`<${P}mergeCell\\\\b`, 'g'", "P is '' or the worksheet's own prefix and a colon, matched by /<(?:(\\w+):)?worksheet\\b/ (letters, digits and _): plain text in the pattern, no repeat", {P: 'x:'}],
  ['src/unmerge-cells.js', "`^<${P}mergeCells\\\\b[^<>]*>`", "P is '' or the worksheet's own prefix and a colon, matched by /<(?:(\\w+):)?worksheet\\b/ (letters, digits and _): plain text in the pattern; anchored at the start of the list, the repeat is [^<>], which stops at the end of the tag", {P: 'x:'}],
  ['src/unmerge-cells.js', "`<${P}sheetProtection\\\\b`", "P is '' or the worksheet's own prefix and a colon, matched by /<(?:(\\w+):)?worksheet\\b/ (letters, digits and _): plain text in the pattern; every repeat inside a tag is [^<>], which stops at the next tag", {P: 'x:'}],
  ['src/unmerge-cells.js', "`<${P}sheetData\\\\b[^<>]*?(/?)>`", "P is '' or the worksheet's own prefix and a colon, matched by /<(?:(\\w+):)?worksheet\\b/ (letters, digits and _): plain text in the pattern; every repeat inside a tag is [^<>], which stops at the next tag", {P: 'x:'}],
  ['src/unmerge-cells.js', "`<${P}row\\\\b([^<>]*?)(/?)>`, 'g'", "P is '' or the worksheet's own prefix and a colon, matched by /<(?:(\\w+):)?worksheet\\b/ (letters, digits and _): plain text in the pattern; every repeat inside a tag is [^<>], which stops at the next tag", {P: 'x:'}],
  ['src/xlsx-csv.js', "`[\"\\\\r\\\\n${delim.replace(/[\\\\\\]^-]/g, '\\\\$&')}]`", "the delimiter of the page's list, its \\ ] ^ - escaped: one class of single characters", { delim: '|' }],
  ['src/xml-table-read.js', "`[${sep === '\\t' ? '\\\\t' : sep}\"\\\\r\\\\n]`", "sep is , ; or tab: the worker passes job.sep only as one of those three", { sep: ';' }],
];
// the patterns a file's RegExp(…) calls build: built (worked out, or from RUNTIME's samples) and runtime (not known)
export function callsOf(rel, src, runtime = RUNTIME) {
  const vals = constantsOf(src), names = new Set(Object.keys(vals)), built = [], open = [];
  const make = (args, extra) => {
    const ctx = vm.createContext({ ...vals, ...extra });
    const v = vm.runInContext(`(${args[0] ?? "''"})`, ctx, { timeout: 1000 });
    const source = typeof v === 'string' ? v : v && typeof v.source === 'string' ? v.source : null;
    if (source === null) throw new Error('not a string or a pattern');
    const flags = args[1] !== undefined ? vm.runInContext(`(${args[1]})`, ctx, { timeout: 1000 }) : typeof v === 'string' ? '' : v.flags;
    return { source, flags, text: `/${source}/${flags}` };
  };
  for (const c of scan(src).calls) {
    const as = c.args.join(', ');
    if (c.args.length <= 2 && c.args.every((a) => onlyOf(a, names))) { built.push({ file: rel, line: c.line, via: 'RegExp(…)', ...make(c.args, {}) }); continue; }
    const r = runtime.find(([f, t]) => f === rel && t === as);
    open.push({ file: rel, line: c.line, args: as, listed: r || null });
    if (r && r[3]) built.push({ file: rel, line: c.line, via: 'RegExp(…) with ' + JSON.stringify(r[3]), ...make(c.args, r[3]) });
  }
  return { built, open };
}

// ---------- the checker ----------
// recheck's program for this machine (its package names: recheck-linux-x64, recheck-macos-x64, recheck-macos-arm64,
// recheck-windows-x64), found from the recheck package of package.json
function checkerPath() {
  const os = { darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform], req = createRequire(path.join(SITE, 'package.json'));
  const name = `recheck-${os}-${process.arch}`;
  let dir;
  try { dir = path.dirname(req.resolve(`${name}/package.json`, { paths: [path.dirname(req.resolve('recheck/package.json'))] })); }
  catch { throw new Error(`the pattern checker is not installed (${name}, from the devDependency recheck): npm ci in bets/webtools/site`); }
  return path.join(dir, process.platform === 'win32' ? 'recheck.exe' : 'recheck');
}
// each pattern once, in turn; the checker's processor time from the shell that waits for it (bash's times)
async function checkAll(list) {
  const bin = checkerPath();
  const p = spawn('bash', ['-c', '"$0" agent; times >&2', bin], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '', err = '', waiting = null;
  p.stdout.on('data', (d) => {
    buf += d;
    for (let k; (k = buf.indexOf('\n')) >= 0;) {
      const line = buf.slice(0, k); buf = buf.slice(k + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (waiting && m.id === waiting.id && m.result) { const w = waiting; waiting = null; w.done(m.result); }
    }
  });
  p.stderr.on('data', (d) => (err += d));
  const ended = new Promise((r) => p.on('close', r));
  const out = new Map();
  let id = 0;
  for (const { source, flags } of list) {
    const key = `/${source}/${flags}`;
    if (out.has(key)) continue;
    const res = await new Promise((done) => { waiting = { id: ++id, done }; p.stdin.write(JSON.stringify({ jsonrpc: '2.0+push', id, method: 'check', params: { source, flags, params: { timeout: 10000 } } }) + '\n'); });
    out.set(key, res);
  }
  p.stdin.end();
  await ended;
  // times: the shell's user and system time, then its children's ("0m1.234s 0m0.056s")
  const t = (err.trim().split('\n').pop() || '').match(/(\d+)m([\d.]+)s\s+(\d+)m([\d.]+)s/);
  const ms = t ? (Number(t[1]) * 60 + Number(t[2]) + Number(t[3]) * 60 + Number(t[4])) * 1000 : NaN;
  return { results: out, ms };
}

const cpu = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };
const t0 = cpu();
const found = [], opens = [];
let literalCount = 0, worked = 0, sampled = 0;
for (const f of scripts(path.join(SITE, 'src'))) {
  const rel = path.relative(SITE, f).split(path.sep).join('/'), src = fs.readFileSync(f, 'utf8');
  for (const l of literals(src)) {
    let compiles = true; try { new RegExp(l.source, l.flags); } catch { compiles = false; }
    ok(compiles, `${rel}:${l.line}: ${l.text} read as a pattern does not compile (the tokenizer misread the file)`);
    found.push({ file: rel, ...l });
    literalCount++;
  }
  let c;
  try { c = callsOf(rel, src); } catch (e) { ok(false, `${rel}: a RegExp(…) call could not be built (${e.message})`); continue; }
  for (const l of c.built) {
    let compiles = true; try { new RegExp(l.source, l.flags); } catch { compiles = false; }
    ok(compiles, `${rel}:${l.line}: RegExp(…) builds ${l.text}, which does not compile`);
    found.push(l);
    if (l.via === 'RegExp(…)') worked++; else sampled++;
  }
  opens.push(...c.open);
}
ok(literalCount > 1000, `pattern literals found in src/: ${literalCount}`);
if (process.argv.includes('--calls')) {
  for (const l of found.filter((x) => x.via)) console.log(`${l.file}:${l.line} ${l.via} ${l.text.slice(0, 160)}`);
  for (const o of opens) console.log(`${o.file}:${o.line} known when it runs: ${o.args}${o.listed ? '' : '   NOT IN RUNTIME'}`);
}
ok(worked > 20, `RegExp(…) calls worked out from their text: ${worked}`);
// RegExp(…) calls with a value known only when the code runs: each in RUNTIME with a reason, and no line there unused
const unlisted = opens.filter((o) => !o.listed);
ok(!unlisted.length, `RegExp(…) calls built from values known only when the code runs, not in RUNTIME (read what reaches them: if text from a user's file can reach the pattern, make it plain text or do the work by index, tests/linear-text.test.mjs; else add [file, arguments, why, sample values]):\n${unlisted.map((o) => `${o.file}:${o.line} ${o.args}`).join('\n')}`);
const unused = RUNTIME.filter((r) => !opens.some((o) => o.listed === r));
ok(!unused.length, `RUNTIME lines that match no call now (take them out):\n${unused.map((r) => r.slice(0, 2).join(' ')).join('\n')}`);
// planted: a made-up script with patterns of the shapes that were slow, and one that is not
const PLANTED = 'const a = /\\s+$/;\nconst b = (s) => s.replace(/<[^>]*>/g, "");\nconst c = /^(a+)+$/;\nconst d = (s) => s.split(/\\s*,\\s*/);\nconst e = /^abc$/;\n';
const planted = literals(PLANTED).map((l) => ({ file: 'planted.js', ...l }));
ok(planted.length === 5, `the made-up script's 5 patterns read (${planted.length})`);
// planted calls: two built from constants that are slow, one safe, and two known only when run (one through a name that
// is a constant and also a parameter): the slow two are flagged and the other two found not listed
const PLANTED_CALLS = [
  "const SPACE = '\\\\s+';", "const TAG = 'b', END = '$';", 'const SHADOW = "x";',
  'const a = new RegExp(SPACE + END);', 'const b = (s) => s.replace(new RegExp(`<${TAG}[^>]*>`, "g"), "");',
  "const c = (word) => new RegExp(word + '+$', 'i');", 'const d = RegExp(String.raw`^abc$`);',
  'function e(SHADOW) { return new RegExp(SHADOW); }', '',
].join('\n');
const pc = callsOf('planted-calls.js', PLANTED_CALLS, []);
ok(JSON.stringify(pc.built.map((l) => l.text)) === JSON.stringify(['/\\s+$/', '/<b[^>]*>/g', '/^abc$/']), `the made-up calls worked out from their text: ${pc.built.map((l) => l.text).join(' ')}`);
ok(JSON.stringify(pc.open.map((o) => o.args)) === JSON.stringify(["word + '+$', 'i'", 'SHADOW']) && pc.open.every((o) => !o.listed), `the made-up calls known only when run, found and not listed: ${pc.open.map((o) => o.args).join(' | ')}`);
const plantedCalls = pc.built;
const { results, ms: checkerMs } = await checkAll([...found, ...planted, ...plantedCalls]);
const flagged = (l) => { const r = results.get(l.text); return r && r.status !== 'safe' ? r : null; };
const allowed = (l) => ALLOW.some(([f, t]) => f === l.file && t === l.text);
for (const l of planted.slice(0, 4)) ok(flagged(l) && !allowed(l), `planted ${l.text}: flagged`);
ok(!flagged(planted[4]), `planted ${planted[4].text}: safe`);
for (const l of plantedCalls.slice(0, 2)) ok(flagged(l) && !allowed(l), `planted call ${l.text}: flagged`);
ok(!flagged(plantedCalls[2]), `planted call ${plantedCalls[2].text}: safe`);
const bad = [], list = [];
for (const l of found) {
  const r = flagged(l);
  if (!r) continue;
  const what = `${l.file}:${l.line} ${l.text} ${r.status}${r.complexity ? ' ' + r.complexity.type + (r.complexity.degree || '') : ''}`;
  list.push(what);
  if (!allowed(l)) bad.push(`${what}${r.attack ? ` (slow text: ${String(r.attack.pattern).slice(0, 120)})` : ''}`);
}
const stale = ALLOW.filter(([f, t]) => !found.some((l) => l.file === f && l.text === t && flagged(l)));
for (const w of list) if (process.argv.includes('--list')) console.log(w);
ok(!bad.length, `patterns the checker does not call safe, not in ALLOW (make the work linear, or add [file, pattern, why] when the text it gets has a small limit):\n${bad.join('\n')}`);
ok(!stale.length, `ALLOW lines that match no flagged pattern now (take them out):\n${stale.map((x) => x.slice(0, 2).join(' ')).join('\n')}`);
const own = cpu() - t0, total = own + checkerMs;
ok(Number.isFinite(checkerMs), "the checker's processor time read from bash's times");
ok(total < CPU_LIMIT_MS, `processor time ${(total / 1000).toFixed(1)} s (this process ${(own / 1000).toFixed(1)} s, the checker ${(checkerMs / 1000).toFixed(1)} s), limit ${CPU_LIMIT_MS / 1000} s`);
console.log(`regex-scan.test: ${n} checks, ${literalCount} pattern literals and ${worked} RegExp(…) calls worked out in src/, ${opens.length} calls known only when run (all in RUNTIME, ${sampled} built from samples), ${results.size} different patterns, ${list.length} flagged, all ${ALLOW.length} in ALLOW with a reason, 4 planted literals and 2 planted calls flagged; processor time ${(total / 1000).toFixed(1)} s (checker ${(checkerMs / 1000).toFixed(1)} s)`);
