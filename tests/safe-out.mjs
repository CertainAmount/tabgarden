// src/safe-out.js on the inputs the reviews of 2026-12-03 used to get past each tool's own escaping (their values as
// written in the review records), each read back by a reader that is not ours where there is one: XML by Python's
// ElementTree (the _xHHHH_ rule undone by a separate decoder below), links by the WHATWG URL parser of Node, .ics and
// CSV by this site's readers (src/icalendar-read.js, src/csv-excel.js CsvParser), CSS by a tokenizer written here from
// CSS Syntax Level 3 (4.3.5, a string token), names by the Windows rules written out here. Each check is also run on a
// copy of the old, broken escaping, which must fail it (the check catches the hole it is for).
// Exit code 0 when every check holds.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const S = await import(path.join(SITE, 'src/safe-out.js'));
const { scan, parseLine, unText } = await import(path.join(SITE, 'src/icalendar-read.js'));
const { CsvParser } = await import(path.join(SITE, 'src/csv-excel.js'));
const { linkKind: engineLinkKind } = await import(path.join(SITE, 'src/sheet-read/xls-formula.js'));

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const said = [];

// ---------- XML and .xlsx strings, read back by ElementTree ----------
// Python reads each document; text and attribute values come back as JSON (a lone UTF-16 half as \udxxx)
const py = (docs) => JSON.parse(execFileSync('python3', ['-I', '-c', `
import sys, json, re, xml.etree.ElementTree as ET
out = []
for d in json.loads(sys.stdin.read()):
    try:
        r = ET.fromstring(d)
        out.append({'text': r.text or '', 'attr': r.get('v')})
    except ET.ParseError as e:
        out.append({'error': str(e)})
print(json.dumps(out))
`], { input: JSON.stringify(docs), encoding: 'utf8' }));
// the _xHHHH_ rule (ECMA-376 22.9.2.19) undone left to right: _x005F_ is "_", so _x005F_x0041_ reads as _x0041_
const unX = (s) => s.replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
// the cell values of the XLS to XLSX review (first and second reading) and what XML cannot hold
const CELLS = ['a\r\nb', 'a\rb', '\r', 'tab\tand\nline', 'end\r', '_x0041_', '_x005F_x0041_', ']]>', '<&>', 'x\u0001y\u0007z\u001f', '\ufffe\uffff', '😀 한글', 'lone \ud800 half', 'half \udc00 lone', '&#13; and _x000D_ as written', '  spaced  '];
{
  // .xlsx strings: element text and attribute, the value back exactly after _xHHHH_ is undone
  const docs = CELLS.flatMap((v) => [`<t>${S.xlsxText(v)}</t>`, `<a v="${S.xlsxAttr(v)}"/>`]);
  const back = py(docs);
  CELLS.forEach((v, i) => {
    const t = back[2 * i], a = back[2 * i + 1];
    eq([t.error, unX(t.text)], [undefined, v], `xlsxText ${JSON.stringify(v)} read back by ElementTree`);
    eq([a.error, unX(a.attr)], [undefined, v], `xlsxAttr ${JSON.stringify(v)} read back by ElementTree`);
  });
  // the escaping before the fix (XLS to XLSX 0a858983: no CR in its list) loses the CR: this check sees it
  const OLD = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`);
  ok(unX(py([`<t>${OLD('a\r\nb')}</t>`])[0].text) !== 'a\r\nb', 'the old .xlsx escaping fails the same check (CR came back as LF)');
  said.push(`.xlsx text and attributes: ${CELLS.length} values round trip through ElementTree`);
}
{
  // plain XML (no _xHHHH_ rule): what XML holds comes back as it is; what it cannot hold is U+FFFD, and xmlCanHold says so
  const docs = CELLS.flatMap((v) => [`<t>${S.xmlText(v)}</t>`, `<a v="${S.xmlAttr(v)}"/>`]);
  const back = py(docs);
  CELLS.forEach((v, i) => {
    const want = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');
    eq([back[2 * i].error, back[2 * i].text], [undefined, want], `xmlText ${JSON.stringify(v)}`);
    eq([back[2 * i + 1].error, back[2 * i + 1].attr], [undefined, want], `xmlAttr ${JSON.stringify(v)}`);
    eq(S.xmlCanHold(v), want === v, `xmlCanHold ${JSON.stringify(v)}`);
  });
  // an attribute written with only & < > " escaped (a Relationship Target before the fix) turns tab and LF into spaces
  ok(py([`<a v="${'a\tb\nc'.replace(/"/g, '&quot;')}"/>`])[0].attr !== 'a\tb\nc', 'the old attribute escaping fails the same check');
  said.push(`plain XML text and attributes: ${CELLS.length} values, what XML cannot hold as U+FFFD`);
}

// ---------- one line, .ics TEXT: read back by this site's ICS reader ----------
{
  // the Merge & Split ICS review (second reading): file names with a lone CR and an LF, a TZID with Hangul, ; , \ U+2028 U+0085
  const VALUES = ['a\rBEGIN:VEVENT\rUID:evil.ics', 'b\nBEGIN:VEVENT.ics', '한글;zone,with\\back\u2028line\u0085next', 'nul\u0000tab\tdel\u007fc1\u009f', 'cr lf\r\nend'];
  const cal = (note) => new TextEncoder().encode(`BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-TABGARDEN-NOTE:${note}\r\nBEGIN:VEVENT\r\nUID:1\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`);
  const readBack = (note) => {
    const r = scan(cal(note));
    const root = r.roots[0];
    const prop = root && root.props.find((p) => p.name === 'X-TABGARDEN-NOTE');
    return { roots: r.roots.length, kids: root ? root.kids.map((k) => k.name) : [], value: prop ? unText(prop.value) : null, unclosed: r.stats.unclosed, noColon: r.stats.noColon };
  };
  for (const v of VALUES) {
    ok(!/[\r\n\u0085\u2028\u2029\u0000-\u001f\u007f-\u009f]/.test(S.oneLine(v)), `oneLine leaves no line end or control: ${JSON.stringify(v)}`);
    eq(readBack(S.icsText(v)), { roots: 1, kids: ['VEVENT'], value: S.oneLine(v), unclosed: 0, noColon: 0 }, `icsText ${JSON.stringify(v)} read back by src/icalendar-read.js`);
  }
  // the escaping of 9b90a5cb (only LF made \n) lets the lone CR start a line: the reader sees another VEVENT
  const OLD = (t) => String(t).replace(/\r?\n/g, '\\n').replace(/[\\;,]/g, (c) => '\\' + c);
  { const r = readBack(OLD(VALUES[0])); ok(r.unclosed > 0 || r.value !== S.oneLine(VALUES[0]), 'the old .ics escaping fails the same check (the lone CR starts a line: ' + JSON.stringify(r) + ')'); }
  eq(parseLine('X:' + S.icsText('a;b,c\\d')).value, 'a\\;b\\,c\\\\d', 'icsText escapes \\ ; , once');
  said.push(`.ics TEXT: ${VALUES.length} values of the review, each one line read back by the ICS reader, one item`);
}

// ---------- links: the WHATWG URL parser as the other reader ----------
{
  // XLS to XLSX review, first and second reading, as written there
  const UNSAFE = [' javascript:alert(1)', '\x01javascript:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)', 'javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'vbscript:x', 'data:text/html,x', 'ms-msdt:x', 'search-ms:x',
    'ｊａｖａｓｃｒｉｐｔ:alert(1)', 'JavaScript:alert(1)', 'java%0ascript:alert(1)', '\u200bjavascript:alert(1)', '\u00a0javascript:alert(1)', '\ufeffjavascript:alert(1)', 'x:y', 'tel:1', 'blob:x', 'jar:x', 'about:blank', 'chrome:x', 'ms-excel:x', 'http://a\x07b'];
  const WEB = ['http://example.com/', 'HTTPS://example.com/', 'mailto:a', 'ftp://example.com/', ' http://example.com/'];
  const FILE = ['file:///c:/x', '\\\\host\\share', 'C:\\x', 'c:/x'];
  const RELATIVE = ['#a', 'a/b', '&colon;', '&#x61;'];
  // invisible characters a reader skips, before a UNC path or a scheme: taken out before the kind is read
  const INVIS = [['\u200b\\\\host\\share', 'file'], ['\u00ad\\\\host\\share', 'file'], ['\u200c\\\\h\\s', 'file'], ['\u200d\\\\h\\s', 'file'], ['\u200e\\\\h\\s', 'file'], ['\u200f\\\\h\\s', 'file'], ['\u200bhttp://a/', 'web'], ['ht\u00adtps://a/', 'web'], ['mail\u200fto:a', 'web']];
  for (const [v, want] of INVIS) { eq(S.linkKind(v), want, `linkKind ${JSON.stringify(v)} (invisible characters taken out)`); eq(engineLinkKind(v), want, `the .xls engine's copy: ${JSON.stringify(v)}`); }
  // //host and /\host: a browser reads them as another host, not a place in the file (the .xls engine's copy says the
  // same since 2026-12-03: XLS to XLSX counts such a link with the file links)
  eq([S.linkKind('\u200b//host/x'), engineLinkKind('\u200b//host/x')], ['network-path', 'network-path'], 'a mark of no width before //host is taken out by both');
  for (const v of ['//host/x', '/\\host', '\\/host']) { eq(S.linkKind(v), 'network-path', `linkKind ${JSON.stringify(v)}`); eq(engineLinkKind(v), 'network-path', `the .xls engine's copy: network-path ${JSON.stringify(v)}`); let h = null; try { h = new URL(v, 'https://example.org/a/').host; } catch { /* none */ } ok(h === 'host', `the URL parser reads ${JSON.stringify(v)} as host ${h}`); }
  for (const [list, want] of [[UNSAFE, 'unsafe'], [WEB, 'web'], [FILE, 'file'], [RELATIVE, 'relative']]) for (const v of list) {
    eq(S.linkKind(v), want, `linkKind ${JSON.stringify(v)}`);
    eq(engineLinkKind(v), want, `the same as the .xls engine's linkKind ${JSON.stringify(v)} (src/sheet-read/xls-formula.js)`);
  }
  // the other reader: whatever scheme a browser's URL parser finds, a link judged web has an allowed one
  let parsed = 0;
  for (const v of [...UNSAFE, ...WEB, ...FILE, ...RELATIVE]) {
    let proto = null; try { proto = new URL(v).protocol.replace(/:$/, ''); parsed++; } catch { /* not an absolute URL */ }
    if (S.linkKind(v) === 'web') ok(proto && S.WEB_SCHEMES.includes(proto), `web by linkKind, ${proto} by the URL parser: ${JSON.stringify(v)}`);
    if (proto && !S.WEB_SCHEMES.includes(proto) && proto !== 'file' && !/^[a-z]$/i.test(proto)) ok(S.linkKind(v) === 'unsafe', `${proto} by the URL parser is unsafe: ${JSON.stringify(v)}`);
  }
  // the pattern of 0a858983 (the scheme as written) calls " javascript:" relative
  const OLD = (t) => { const m = /^[a-z][a-z0-9+.-]*:/i.exec(t); return !m ? 'relative' : /^(https?|mailto|ftp):/i.test(t) ? 'web' : 'unsafe'; };
  ok(OLD(' javascript:alert(1)') !== 'unsafe', 'the old scheme pattern fails the same check');
  said.push(`links: ${UNSAFE.length} unsafe forms of the review, ${WEB.length + FILE.length + RELATIVE.length} others; the URL parser read ${parsed} and agrees; the .xls engine's copy gives the same`);
}

// ---------- CSS: a string token read by CSS Syntax 4.3.5 ----------
{
  // the tokenizer of a string token: from the opening quote to the matching one; LF, CR or FF first ends it as a bad
  // string (CSS Syntax 3, 4.3.5 and the newline of 3.3 preprocessing: CR, FF and CR LF are newlines)
  const stringToken = (css, at) => {
    const q = css[at]; let v = '';
    for (let i = at + 1; i < css.length; i++) {
      const c = css[i];
      if (c === q) return { value: v, end: i + 1 };
      if (c === '\n' || c === '\r' || c === '\f') return { bad: true, end: i };
      if (c === '\\') { const d = css[i + 1]; if (d === undefined) return { value: v, end: i + 1 }; if (d === '\n' || d === '\r' || d === '\f') { i++; continue; } v += d; i++; continue; }
      v += c;
    }
    return { value: v, end: css.length };
  };
  const rule = (family) => `@font-face{font-family:${family};src:url(data:font/ttf;base64,AA==)}`;
  // Webarchive Viewer review 2026-12-03, 1: a form feed, and the characters the old cleaning knew
  const HOSTILE = ['a\u000c}body{position:fixed}', 'a"}body{x:y}{"', 'a\\"b', 'a<b', 'a\nb', 'a\rb', 'a;b', 'a}b', "a'b", 'a/*b*/'];
  const GOOD = ['Open Sans', '나눔 고딕', 'Font-1_2.3', 'Ünïcödé Sans'];
  for (const v of HOSTILE) eq(S.cssString(v), null, `cssString refuses ${JSON.stringify(v)}`);
  for (const v of GOOD) {
    const css = rule(S.cssString(v)), at = css.indexOf('font-family:') + 12, t = stringToken(css, at);
    eq([t.bad, t.value, css.slice(t.end, t.end + 5)], [undefined, v, ';src:'], `cssString ${JSON.stringify(v)}: one string token, then the rule goes on`);
  }
  // the cleaning before the fix (\ " < > LF CR taken out) lets the form feed end the string: the token is bad
  const OLD = (s) => `"${String(s).replace(/[\\"<>\n\r]/g, '')}"`;
  ok(stringToken(rule(OLD(HOSTILE[0])), 23).bad === true, 'the old cleaning fails the same check (a form feed ends the string)');
  for (const v of ['400', '400 700', 'U+0-7F, U+100-17F', 'oblique 10deg', 'normal']) eq(S.cssValue(v), v, `cssValue ${v}`);
  for (const v of ['400;}x{', 'url(x)', 'a\u000cb', 'expression(x)', '"x"']) eq(S.cssValue(v), null, `cssValue refuses ${JSON.stringify(v)}`);
  said.push(`CSS: ${HOSTILE.length} hostile names refused, ${GOOD.length} names one string token by a CSS Syntax tokenizer`);
}

// ---------- names ----------
{
  // what Windows and macOS refuse, written out here (Microsoft, "Naming Files, Paths, and Namespaces")
  const DEV = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/i;
  const fine = (s) => !/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(s) && !/[ .]$/.test(s) && !/^[ .]/.test(s) && !DEV.test(s.split('.')[0].trim()) && new TextEncoder().encode(s).length <= 200 && s.length > 0;
  const NAMES = ['a/b\\c.ics', 'CON.ics', 'con .txt', 'nul. .png', 'CONIN$.txt', 'Lpt1.backup.ics', 'x\u202ey:z.ics', '..', '...', ' . ', 'NUL\u0000.ics', 'line\u2028end\u0085.ics', 'a\rb\nc.ics', '😀'.repeat(80) + '.ics', '가'.repeat(300), 'e\u0301\u200b.txt', 'COM¹.txt', 'tab\there', 'ok name.ics'];
  // cut at 200 bytes right after a dot or space, and halves of UTF-16 pairs alone (the review of the shared parts)
  NAMES.push('😀'.repeat(49) + 'abc. x', '가'.repeat(66) + 'a. b', '😀'.repeat(50) + ' ' + 'z'.repeat(9), 'a\ud800b', 'x\udc00', '\ud83d');
  const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
  for (const v of NAMES) { const s = S.fileStem(v, { ext: /\.ics$/i, fallback: 'calendar' }); ok(fine(s) && !lone.test(s), `fileStem ${JSON.stringify(v)} -> ${JSON.stringify(s)}: a name Windows and macOS take`); }
  eq([S.fileStem('a/b\\c.ics', { ext: /\.ics$/i }), S.fileStem('CON.ics', { ext: /\.ics$/i }), S.fileStem('x\u202ey:z.ics', { ext: /\.ics$/i }), S.fileStem('...', { fallback: 'calendar' }), S.fileStem('lpt1.backup.ics', { ext: /\.ics$/i })], ['c', '_CON', 'xy_z', 'calendar', '_lpt1.backup'], 'fileStem: the stems Merge & Split ICS gave');
  ok(new TextEncoder().encode(S.fileStem('😀'.repeat(80))).length <= 200 && new TextEncoder().encode(S.fileStem('😀'.repeat(80)) + '-parts.zip').length <= 255, '80 emoji: at most 200 bytes, a suffix fits in 255 (Merge & Split ICS review: 320 bytes)');
  // the common baseName of the pages (src/common.js) lets a device name and a direction mark through: this check sees it
  const OLD = (name) => String(name || '').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '');
  ok(!fine(OLD('CON.ics')) && !fine(OLD('x\u202ey.ics')), 'a cleaning without device names and direction marks fails the same check');
  const u = S.uniqueNames(['a.png', 'A.PNG', 'e\u0301.txt', '\u00e9.txt', 'a (2).png', 'b', 'B']);
  eq(new Set(u.map((x) => x.normalize('NFC').toLowerCase())).size, u.length, 'uniqueNames: no two the same to a file system that ignores case, in NFC or NFD');
  eq(u, ['a.png', 'A (2).PNG', 'e\u0301.txt', '\u00e9 (2).txt', 'a (2) (2).png', 'b', 'B (2)'], 'uniqueNames: the later one gets a number');
  said.push(`names: ${NAMES.length} hostile names made safe, uniqueNames over case and NFC/NFD`);
}

// ---------- CSV: formulas, read back by this site's CSV reader ----------
{
  // PDF Comments to Excel review 2026-12-03, F (and the forms Excel reads as formulas after white space)
  const CASES = [[' =1+1', true], ['\t+A1', true], ['\n=SUM(A1)', true], ['\r\n-A1', true], ['@x', true], ['=1', true], ['plain', false], ['-5', false], [' -5', false], ['+1.5e3', false], ['a=b', false], ['', false]];
  const cell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const rows = []; const p = new CsvParser(',', (r) => rows.push(r));
  p.push(CASES.map(([v]) => cell(v)).join(',') + '\r\n'); p.end();
  eq(rows[0], CASES.map(([v]) => v), 'the cells read back by the CSV reader as written');
  for (const [i, [v, want]] of CASES.entries()) eq(S.csvFormula(rows[0][i]), want, `csvFormula ${JSON.stringify(v)}`);
  // one rule (2026-12-03): csv-excel.js formulaLike, used by Fix CSV for Excel, VCF to Excel, ICS to CSV & Excel,
  // Bookmarks to CSV & Excel, Word Comments to Excel and AT Protocol CAR to CSV, is csvFormula; before, it missed the
  // forms after white space
  const { formulaLike } = await import(path.join(SITE, 'src/csv-excel.js'));
  for (const [v, want] of CASES) eq(formulaLike(v), want, `formulaLike ${JSON.stringify(v)} (the same rule as csvFormula)`);
  // no other copy of the rule in the site's code: a regular expression that tests the first character for = + - @ is
  // in csv-excel.js only, apart from the two named here with why
  const OWN_RULE = {
    'src/csv-excel.js': 'the rule itself',
    'src/hwp-read.js': 'HWP Viewer writes a quote in front of such a cell (it changes the value), by a rule of its own that also takes a leading tab or CR',
    'src/bookmarks/index.js': 'the bookmarks engine copied unchanged (rows[].formulaLike, not said on the page; the page counts the cells with csv-excel.js)',
  };
  const found = [];
  const walk = (d) => { for (const e of fs.readdirSync(path.join(SITE, d), { withFileTypes: true })) { const r = `${d}/${e.name}`; if (e.isDirectory()) walk(r); else if (/\.m?js$/.test(e.name) && /\/\^\[(?:\\[trn])*=\+\\?-@/.test(fs.readFileSync(path.join(SITE, r), 'utf8'))) found.push(r); } };
  walk('src');
  eq(found.sort(), Object.keys(OWN_RULE).sort(), 'the first-character formula rule is written only where OWN_RULE says');
  // and no file takes formulaLike from anywhere but csv-excel.js (2026-12-03: src/bookmarks-firefox.js imported the
  // bookmarks engine's own copy, which the regular expression check above cannot see); the engine itself, which
  // defines and uses its own, is the one exception named in OWN_RULE
  const imports = [];
  const walk2 = (d) => { for (const e of fs.readdirSync(path.join(SITE, d), { withFileTypes: true })) { const r = `${d}/${e.name}`; if (e.isDirectory()) walk2(r); else if (/\.m?js$/.test(e.name)) for (const m of fs.readFileSync(path.join(SITE, r), 'utf8').matchAll(/^\s*(?:import|export)\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/gm)) if (/\bformulaLike\b/.test(m[1])) imports.push([r, m[2]]); } };
  walk2('src');
  const elsewhere = imports.filter(([r, from]) => !from.endsWith('/csv-excel.js') && !OWN_RULE[r]);
  eq(elsewhere, [], 'formulaLike is imported from csv-excel.js only');
  eq(imports.length > 5, true, `formulaLike imports found (${imports.length}): the check reads the imports`);
  said.push(`CSV: ${CASES.length} cells round trip through the CSV reader, formulas after white space counted; formulaLike is the same rule; ${found.length} files hold a copy of the rule, each named with why; ${imports.length} imports of formulaLike, all from csv-excel.js`);
}

console.log(said.join('\n'));
console.log(`safe-out: ${n} checks`);
