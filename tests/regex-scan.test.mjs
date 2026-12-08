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
// Limits: only literals are read. A pattern built with new RegExp(…) and work that is not a pattern (indexOf or slice in
// a loop over the text) are not checked here: tests/linear-text.test.mjs and tests/hostile.mjs time those (src/photo-
// dates.js elementTexts replaced such a new RegExp). The reading of literals is a small tokenizer, not a parser: each
// literal it finds must compile, so a misreading shows as a failure.
//
// Also checked: patterns planted in a made-up file are all flagged (the check catches them), a safe one is not, and the
// processor time of the whole run (this process and the checker's) is under 60 s.
// Usage: node tests/regex-scan.test.mjs [--list]   (--list: every flagged pattern with its file and line)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

// ---------- the pattern literals of a script ----------
// after these words a / starts a pattern (after a name, a number, ) or ] it divides)
const BEFORE = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);
export function literals(src) {
  const out = [], n = src.length, opens = [];
  let i = 0, prev = 'op', depth = 0;
  const lineOf = (k) => { let c = 1; for (let j = src.indexOf('\n'); j >= 0 && j < k; j = src.indexOf('\n', j + 1)) c++; return c; };
  const template = () => { // from after ` (or the } of ${…}) to the closing ` or the next ${
    for (; i < n; i++) {
      if (src[i] === '\\') { i++; continue; }
      if (src[i] === '`') { i++; prev = 'value'; return; }
      if (src[i] === '$' && src[i + 1] === '{') { i += 2; opens.push(depth++); prev = 'op'; return; }
    }
  };
  while (i < n) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); i = e < 0 ? n : e; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c === '"' || c === "'") { for (i++; i < n && src[i] !== c; i++) if (src[i] === '\\') i++; i++; prev = 'value'; continue; }
    if (c === '`') { i++; template(); continue; }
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
      prev = 'value';
      continue;
    }
    if (/[A-Za-z_$\\]/.test(c) || c.charCodeAt(0) > 127) {
      const s = i;
      while (i < n && (/[\w$\\]/.test(src[i]) || src.charCodeAt(i) > 127)) i++;
      prev = BEFORE.has(src.slice(s, i)) ? 'op' : 'value';
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1]))) { while (i < n && /[\w.]/.test(src[i])) i++; prev = 'value'; continue; }
    if (c === ')' || c === ']') { i++; prev = 'value'; continue; }
    if (c === '{') { depth++; i++; prev = 'op'; continue; }
    if (c === '}') {
      i++;
      if (opens.length && opens[opens.length - 1] === depth - 1) { opens.pop(); depth--; template(); continue; }
      depth--; prev = 'op'; continue;
    }
    if ((c === '+' || c === '-') && src[i + 1] === c) { i += 2; continue; } // x++ / x-- leave what came before
    i++; prev = 'op';
  }
  return out;
}
const scripts = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? scripts(p) : /\.m?js$/.test(e.name) ? [p] : [];
}).sort();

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
const found = [];
for (const f of scripts(path.join(SITE, 'src'))) {
  const rel = path.relative(SITE, f).split(path.sep).join('/');
  for (const l of literals(fs.readFileSync(f, 'utf8'))) {
    let compiles = true; try { new RegExp(l.source, l.flags); } catch { compiles = false; }
    ok(compiles, `${rel}:${l.line}: ${l.text} read as a pattern does not compile (the tokenizer misread the file)`);
    found.push({ file: rel, ...l });
  }
}
ok(found.length > 1000, `pattern literals found in src/: ${found.length}`);
// planted: a made-up script with patterns of the shapes that were slow, and one that is not
const PLANTED = 'const a = /\\s+$/;\nconst b = (s) => s.replace(/<[^>]*>/g, "");\nconst c = /^(a+)+$/;\nconst d = (s) => s.split(/\\s*,\\s*/);\nconst e = /^abc$/;\n';
const planted = literals(PLANTED).map((l) => ({ file: 'planted.js', ...l }));
ok(planted.length === 5, `the made-up script's 5 patterns read (${planted.length})`);
const { results, ms: checkerMs } = await checkAll([...found, ...planted]);
const flagged = (l) => { const r = results.get(l.text); return r && r.status !== 'safe' ? r : null; };
const allowed = (l) => ALLOW.some(([f, t]) => f === l.file && t === l.text);
for (const l of planted.slice(0, 4)) ok(flagged(l) && !allowed(l), `planted ${l.text}: flagged`);
ok(!flagged(planted[4]), `planted ${planted[4].text}: safe`);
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
console.log(`regex-scan.test: ${n} checks, ${found.length} pattern literals in src/ (${results.size - planted.length} different), ${list.length} flagged, all ${ALLOW.length} in ALLOW with a reason, 4 planted ones flagged; processor time ${(total / 1000).toFixed(1)} s (checker ${(checkerMs / 1000).toFixed(1)} s)`);
