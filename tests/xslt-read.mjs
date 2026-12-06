// XML + XSLT Viewer in Node: the file reading of src/xslt-read.js, the engine (src/xslt-worker.js through
// tests/xslt-node.cjs) on the test set of research/xml-xslt-viewer/make_samples.py and its attack files, and the copy
// of the mail engine's safeHtml (src/mail/ must equal engines/mail/src/). Exit code 0 when every check holds.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
import * as R from '../src/xslt-read.js';
import { linear } from './timing.mjs';
import { safeHtml } from '../src/mail/safe-html.js';
const require = createRequire(import.meta.url);
const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { engine } = require('./xslt-node.cjs');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; }; const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const enc = (s) => new TextEncoder().encode(s);

// the copied safeHtml files are the engine's, byte for byte
for (const f of ['safe-html.js', 'html.js']) eq(fs.readFileSync(path.join(SITE, 'src/mail', f), 'utf8'), fs.readFileSync(path.join(SITE, '../engines/mail/src', f), 'utf8'), `src/mail/${f} differs from engines/mail/src/${f}`);

// decodeXml: marks, declarations, refusals
eq(R.decodeXml(enc('<a/>')).text, '<a/>', 'utf-8 default');
eq(R.decodeXml(new Uint8Array([0xef, 0xbb, 0xbf, ...enc('<a>é</a>')])).text, '<a>é</a>', 'utf-8 BOM dropped');
const u16 = new Uint8Array([0xff, 0xfe, ...[...'<a>中</a>'].flatMap((ch) => [ch.charCodeAt(0) & 255, ch.charCodeAt(0) >> 8])]);
eq(R.decodeXml(u16).text, '<a>中</a>', 'utf-16le BOM');
const be = new Uint8Array([...'<?xml version="1.0"?><a/>'].flatMap((ch) => [0, ch.charCodeAt(0)]));
eq(R.decodeXml(be).text, '<?xml version="1.0"?><a/>', 'utf-16be without BOM');
eq(R.decodeXml(new Uint8Array([...enc('<?xml version="1.0" encoding="windows-1252"?><t>'), 0xe9, 0x80, ...enc('</t>')])).text, '<?xml version="1.0" encoding="windows-1252"?><t>é€</t>', 'declared windows-1252');
eq(R.decodeXml(new Uint8Array([...enc('<?xml version="1.0" encoding="ISO-8859-1"?><t>'), 0xe9, ...enc('</t>')])).text.includes('é'), true, 'declared latin-1');
for (const [bytes, code] of [[new Uint8Array(0), 'empty'], [enc('<?xml version="1.0" encoding="x-nonesuch"?><a/>'), 'encoding'], [new Uint8Array([...enc('<a>'), 0xff, ...enc('</a>')]), 'bytes']]) {
  try { R.decodeXml(bytes, 'f.xml'); ok(false, 'should refuse ' + code); } catch (e) { eq(e.code, code, 'refusal ' + code); }
}
try { R.decodeXml(new Uint8Array([...enc('<a>xx'), 0xc3, 0x28]), 'f.xml'); } catch (e) { eq(e.info.at, 5, 'first bad byte offset'); }

// prolog and kinds
const p1 = R.prolog('<?xml version="1.0"?>\n<!-- c --><?xml-stylesheet href="a.css" type="text/css"?><?xml-stylesheet type="text/xsl" href="x &amp; y.xsl" alternate="no"?>\n<!DOCTYPE r SYSTEM "http://e/r.dtd" [<!ENTITY a "]>"><!ENTITY % b SYSTEM "f"><!ENTITY c SYSTEM "file:///etc/passwd">]>\n<p:r xmlns:p="urn:p" k=\'>\'>text');
eq(p1.pis.map((x) => [x.type, x.href]), [['text/css', 'a.css'], ['text/xsl', 'x & y.xsl']], 'xml-stylesheet instructions');
eq([p1.doctype.system, p1.doctype.entities, p1.doctype.externalEntities], ['http://e/r.dtd', 3, 2], 'doctype with tricky subset');
eq([p1.root.name, p1.root.local, p1.root.ns.p, p1.root.attrs.find(([k]) => k === 'k')[1]], ['p:r', 'r', 'urn:p', '>'], 'root element');
eq(R.askedSheet(p1).pi.href, 'x & y.xsl', 'asked stylesheet: the first XSLT one');
eq(R.askedSheet(R.prolog('<?xml-stylesheet type="text/xsl" href="a.xsl" alternate="yes"?><?xml-stylesheet type="text/xsl" href="b.xsl"?><r/>')).pi.href, 'b.xsl', 'alternates skipped');
eq(R.kindOf(R.prolog('<xsl:stylesheet xmlns:xsl="http://www.w3.org/1999/XSL/Transform" version="2.0"/>')), { kind: 'stylesheet', version: '2.0', simplified: false }, 'stylesheet');
eq(R.kindOf(R.prolog('<t:transform xmlns:t="http://www.w3.org/1999/XSL/Transform" version="1.0"/>')).kind, 'stylesheet', 'other prefix, transform');
eq(R.kindOf(R.prolog('<html xsl:version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"/>')), { kind: 'stylesheet', version: '1.0', simplified: true }, 'simplified stylesheet');
eq(R.kindOf(R.prolog('<xsl:stylesheet xmlns:xsl="urn:not-xslt"/>')).kind, 'xml', 'wrong namespace is a document');
eq(R.kindOf(R.prolog('  ')).kind, 'none', 'no root');
ok(R.isLaterVersion('2.0') && R.isLaterVersion('3.0') && !R.isLaterVersion('1.0') && !R.isLaterVersion('1.1') && !R.isLaterVersion(''), 'later versions');

// references and their rewriting
const sheetText = '<x:stylesheet version="1.0" xmlns:x="http://www.w3.org/1999/XSL/Transform"><!-- <x:import href="commented.xsl"/> --><x:import href="lib/base.xsl"/><x:include href=\'https://example.com/i.xsl\'/><x:template match="/"><x:value-of select="document(\'data.xml\')"/><x:value-of select="document(&quot;q.xml&quot;)"/><x:value-of select="document(\'\')"/></x:template></x:stylesheet>';
eq(R.refsOf(sheetText).map((r) => [r.how, r.href]), [['import', 'lib/base.xsl'], ['include', 'https://example.com/i.xsl'], ['document', 'data.xml'], ['document', 'q.xml']], 'references found, comment skipped');
for (const r of R.refsOf(sheetText)) eq(sheetText.slice(r.at, r.at + r.len).replace(/&quot;/g, '"'), r.href, 'offsets of ' + r.href);
eq(R.refName('https://example.com/a/b%20c.xsl?x=1'), { self: '', name: 'b c.xsl', remote: 'https://example.com/a/b%20c.xsl?x=1' }, 'remote name');
eq(R.refName('file:///C:/x/y.xsl').remote, '', 'file: is not remote'); eq(R.refName('..\\x\\Y.XSL').name, 'Y.XSL', 'backslashes');
eq(R.matchFile('a/Y.xsl', ['y.xsl', 'Y.xsl']), 'Y.xsl', 'exact case first'); eq(R.matchFile('Y.XSL', ['y.xsl']), 'y.xsl', 'other case');
const F = (name, text) => { const info = R.prolog(text); return { name, text, info, kind: R.kindOf(info) }; };
const docT = '<?xml-stylesheet type="text/xsl" href="https://example.com/s/main.xsl"?><r/>';
const pl = R.plan([F('d.xml', docT), F('main.xsl', sheetText), F('base.xsl', '<x:stylesheet version="1.0" xmlns:x="http://www.w3.org/1999/XSL/Transform"/>'), F('data.xml', '<d/>')], 'd.xml');
eq([pl.sheet, pl.why, pl.asked], ['main.xsl', 'asked', 'https://example.com/s/main.xsl'], 'remote href matched by name');
eq(pl.missing.map((x) => x.href), ['q.xml'], 'missing document()'); eq(pl.remote.map((x) => x.href), ['https://example.com/i.xsl'], 'remote include');
ok(pl.texts['main.xsl'].includes('href="base.xsl"') && pl.texts['main.xsl'].includes("document('data.xml')"), 'references rewritten to chosen names');
eq(R.plan([F('d.xml', '<r/>'), F('s.xsl', sheetText)], 'd.xml').why, 'only', 'one stylesheet, none named');
eq(R.plan([F('d.xml', docT)], 'd.xml').why, 'remote', 'remote stylesheet not chosen');
eq(R.plan([F('d.xml', '<?xml-stylesheet type="text/xsl" href="gone.xsl"?><r/>')], 'd.xml').why, 'missing', 'stylesheet not chosen');
eq(R.plan([F('d.xml', '<?xml-stylesheet type="text/css" href="a.css"?><r/>')], 'd.xml').why, 'css', 'only CSS');
eq(R.plan([F('d.xml', '<?xml-stylesheet type="text/xsl" href="#s"?><r/>')], 'd.xml').sheet, '#s', 'embedded');
eq(R.plan([F('d.xml', docT), F('main.xsl', sheetText)], 'd.xml', '').sheet, null, 'tree chosen');
eq(R.plan([F('d.xml', '<?xml-stylesheet type="text/xsl" href="s2.xsl"?><r/>'), F('s2.xsl', '<x:stylesheet version="2.0" xmlns:x="http://www.w3.org/1999/XSL/Transform"/>')], 'd.xml').later, true, 'later version noticed');
const loop = R.plan([F('d.xml', '<?xml-stylesheet type="text/xsl" href="a.xsl"?><r/>'), F('a.xsl', '<x:stylesheet version="1.0" xmlns:x="http://www.w3.org/1999/XSL/Transform"><x:import href="b.xsl"/></x:stylesheet>'), F('b.xsl', '<x:stylesheet version="1.0" xmlns:x="http://www.w3.org/1999/XSL/Transform"><x:import href="a.xsl"/></x:stylesheet>')], 'd.xml');
eq(loop.sheet, 'a.xsl', 'import loop does not hang the reading');

// result helpers
eq(R.resultKind('text/html', '<p/>'), 'html', 'html'); eq(R.resultKind('text/plain', 'x'), 'text', 'text');
eq(R.resultKind('application/xml', '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>'), 'xhtml', 'xhtml'); eq(R.resultKind('application/xml', '<r/>'), 'xml', 'xml');
eq(R.leadingDoctype('\n<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN">\n<html>'), '<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN">', 'doctype'); eq(R.leadingDoctype('<html>'), '', 'no doctype');
eq(R.titleOf('<head><title>A &amp; <b>B</b>\n C</title>'), 'A & B C', 'title');
const ff = R.forFrame(safeHtml('<style>p{color:red}</style><p style="color:blue" title=\'x style="y"\'>t &lt;style&gt;</p>', { showLinkUrls: false, linkTarget: null }).html);
eq(ff.css.length, 1, 'css taken out'); ok(!/<style|\sstyle="/i.test(ff.html) && ff.html.includes('data-tg-style="color:blue"') && ff.html.includes('title="x style=&quot;y&quot;"'), 'style attributes renamed only where safeHtml wrote them: ' + ff.html);

// hostile inputs on the main thread: every function of src/xslt-read.js that a file's text (or a result) goes through,
// and safeHtml and forFrame on results, with a start token repeated 100,000 and 300,000 times. Each must stay under
// 100 ms (the time grows with the length, not its square). Regression: an unclosed <title> repeated 100,000 times
// (about 700 KB, from disable-output-escaping) held the tab 15 s in the old titleOf (review 2026-12-02).
{
  const XS = 'xmlns:xsl="http://www.w3.org/1999/XSL/Transform"';
  const cases = [
    ['titleOf: unclosed <title>', (n) => '<title>'.repeat(n), (x) => R.titleOf(x)],
    ['titleOf: <title> then no end', (n) => '<html><head><title>' + 'a<b>'.repeat(n), (x) => R.titleOf(x)],
    ['resultKind/leadingDoctype: <!DOCTYPE', (n) => '<!DOCTYPE '.repeat(n), (x) => (R.resultKind('application/xml', x), R.leadingDoctype(x))],
    ['prolog: <?xml-stylesheet without end', (n) => '<?xml-stylesheet href="a.xsl" type="text/xsl" '.repeat(n), (x) => R.prolog(x)],
    ['prolog: many PIs', (n) => '<?xml-stylesheet type="text/xsl" href="a.xsl"?>'.repeat(n) + '<r/>', (x) => R.prolog(x)],
    ['prolog: root tag of names without =', (n) => '<r ' + 'a'.repeat(n), (x) => R.prolog(x)],
    ['prolog: root tag a= without quotes', (n) => '<r ' + 'a='.repeat(n) + '>', (x) => R.prolog(x)],
    ['prolog: unclosed attribute values', (n) => '<r ' + 'a="'.repeat(n) + '>', (x) => R.prolog(x)],
    ['prolog: <!ENTITY names', (n) => '<!DOCTYPE r [' + '<!ENTITY a'.repeat(n) + ']><r/>', (x) => R.prolog(x)],
    ['prolog: doctype quotes', (n) => '<!DOCTYPE r SYSTEM ' + '"'.repeat(n) + '><r/>', (x) => R.prolog(x)],
    ['prolog: unclosed comments', (n) => '<!--'.repeat(n), (x) => R.prolog(x)],
    ['refsOf: unclosed comments', (n) => `<xsl:stylesheet ${XS}>` + '<!--'.repeat(n), (x) => R.refsOf(x)],
    ['refsOf: unclosed CDATA', (n) => `<xsl:stylesheet ${XS}>` + '<![CDATA['.repeat(n), (x) => R.refsOf(x)],
    ['refsOf: < without >', (n) => `<xsl:stylesheet ${XS}>` + '<a '.repeat(n), (x) => R.refsOf(x)],
    ['refsOf: many < then one >', (n) => `<xsl:stylesheet ${XS}>` + '<'.repeat(n) + '>', (x) => R.refsOf(x)],
    ['refsOf: document( unclosed', (n) => `<xsl:stylesheet ${XS}>` + "document('".repeat(n), (x) => R.refsOf(x)],
    ['refsOf: xmlns without =', (n) => '<r' + ' xmlns:aaaa'.repeat(n), (x) => R.refsOf(x)],
    ['refsOf: many imports', (n) => `<xsl:stylesheet ${XS}>` + '<xsl:import href="b.xsl"/>'.repeat(n), (x) => R.refsOf(x)],
    ['unescapeXml: &#x runs', (n) => '&#x'.repeat(n) + '&#' + '1'.repeat(n), (x) => R.unescapeXml(x)],
    // (the bytes are made outside the timing: spreading 1,500,000 numbers into a list took longer than the reading,
    // and under load 7 times as long at 3 times the size)
    ['decodeXml: bad UTF-8 at the end', (n) => { const b = new Uint8Array(n * 5 + 1).fill(0x61); b[n * 5] = 0xff; return b; }, (b) => { try { R.decodeXml(b); } catch {} }],
    ['forFrame: many style attributes', (n) => '<p style="a:b">x</p>'.repeat(n), (x) => R.forFrame(x)],
    ['forFrame: tags with spaces', (n) => '<p ' + ' '.repeat(n) + '>', (x) => R.forFrame(x)],
  ];
  // tests/timing.mjs: the smallest of 3 runs at 100,000 and 300,000, taken the same moment; the time may grow about 3
  // times, not 9 (ratio under 5, not compared when both are under 20 ms); 500 ms at 300,000 only as a ceiling
  const worst = [];
  for (const [name, make, fn] of cases) {
    const r = await linear(ok, { name, make: (n) => { const x = make(n); return () => fn(x); }, ratio: 5, cap: 500 });
    worst.push([name, 100000, r.a], [name, 300000, r.b]);
  }
  // plan() with 100,000 and 300,000 imports in one stylesheet: the rewritten text is built once (1,500 ms ceiling)
  const bigOf = (n) => `<xsl:stylesheet version="1.0" ${XS}>` + '<xsl:import href="b.xsl"/>'.repeat(n) + '</xsl:stylesheet>';
  const planOf = (big) => R.plan([F('d.xml', '<?xml-stylesheet type="text/xsl" href="a.xsl"?><r/>'), F('a.xsl', big), F('b.xsl', `<xsl:stylesheet version="1.0" ${XS}/>`)], 'd.xml');
  { const big = bigOf(100000); eq(planOf(big).texts['a.xsl'].length, big.length, 'plan with 100,000 imports: the text whole'); }
  await linear(ok, { name: 'plan: many imports', make: (n) => { const big = bigOf(n); return () => planOf(big); }, ratio: 5, cap: 1500 });
  // safeHtml (the mail engine's copy, not changed here) on the same kinds of hostile results
  for (const [name, make] of [['<title>', (n) => '<title>'.repeat(n)], ['<!--', (n) => '<!--'.repeat(n)], ['<a ', (n) => '<a '.repeat(n)], ['<style>', (n) => '<style>'.repeat(n)], ['style="', (n) => '<p style="'.repeat(n)]]) {
    const x = make(100000); const t1 = performance.now(); safeHtml(x, { showLinkUrls: false, linkTarget: null }); const ms = performance.now() - t1;
    worst.push(['safeHtml ' + name, 100000, ms]);
  }
  console.log('hostile inputs (ms): ' + worst.map(([a, n, ms]) => `${a} x${n / 1000}k ${ms.toFixed(1)}`).join('; '));
}

// the engine on the test set: every compare case gives a result; the attacks end as they must
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xslt-read-'));
execFileSync('python3', ['-I', path.join(SITE, 'research/xml-xslt-viewer/make_samples.py'), DIR], { stdio: 'ignore' });
const cases = JSON.parse(fs.readFileSync(path.join(DIR, 'cases.json'), 'utf8'));
const eng = engine();
const runCase = async (c) => {
  const found = c.files.map((name) => { const d = R.decodeXml(fs.readFileSync(path.join(DIR, c.case, name)), name); const info = R.prolog(d.text); return { name, text: d.text, info, kind: R.kindOf(info) }; });
  const p = R.plan(found, c.xml, 'auto');
  if (!p.sheet) return { p, m: await eng.run({ xml: p.texts[c.xml], sheet: R.TREE_SHEET, sheetName: 'tree.xsl' }) };
  let sheet = p.texts[p.sheet], sheetName = p.sheet;
  if (p.sheet.startsWith('#')) { const e = await eng.run({ xml: p.texts[c.xml], sheet: R.EMBEDDED_SHEET, sheetName: 'e.xsl', params: { id: p.sheet.slice(1) } }); sheet = e.result.content; sheetName = c.xml; }
  return { p, m: await eng.run({ xml: p.texts[c.xml], sheet, sheetName, files: p.texts }) };
};
let compared = 0;
const res = {};
for (const c of cases) {
  if (c.case === 'a07-exponential') continue; // stopped by the page's time limit (tests/xslt-e2e.cjs); here it would only run long
  const { p, m } = await runCase(c);
  res[c.case] = { p, m };
  if (c.kind === 'compare') { ok(m.result && m.result.ok && m.result.content.trim().length > 0, `${c.case}: ${JSON.stringify(m).slice(0, 300)}`); compared++; }
}
const C = (k) => res[k].m;
eq(C('c16-output-text').result.mime, 'text/plain', 'text output'); eq(C('c15-output-xml').result.mime, 'application/xml', 'xml output');
ok(C('c19-document').result.content.includes('Apples'), 'document() reads a chosen file');
ok(C('c17-import').result.content.includes('<b><span>'), 'xsl:import with apply-imports');
ok(C('c18-include').result.content.includes('<td>o0</td>'), 'include from parts/ found by name');
ok(C('c24-utf16').result.content.includes('中文') && C('c25-windows-1252').result.content.includes('Café “quotes” – 5 €'), 'encodings');
ok(C('c38-embedded').result.content.includes('<h1>Embedded stylesheet</h1>'), 'embedded stylesheet');
ok(res['c39-version2'].p.later && C('c39-version2').result.ok, '2.0 stylesheet run forward-compatibly, flagged');
eq(C('a02-xxe-file').result.content, '<p id="v">[]</p>', 'XXE file entity: empty');
eq(C('a03-xxe-remote-dtd').result.content, '<p id="v">[ok]</p>', 'remote DTD not read, document still shown');
ok(!/root:|nobody/.test(C('a04-xxe-in-stylesheet').result?.content || '') , 'XXE in the stylesheet: nothing read');
ok(C('a05-entity-bomb').result && !C('a05-entity-bomb').result.ok && R.readableLog(C('a05-entity-bomb').result.log).some((l) => /amplification/.test(l)), 'entity bomb refused by libxml2');
eq(C('a06-endless-recursion').error?.code, 'stack', 'endless recursion stopped as stack');
ok(C('a08-deep-nesting').result && !C('a08-deep-nesting').result.ok || /20000/.test(C('a08-deep-nesting').result?.content || ''), 'deep nesting: refused or counted');
eq(res['a09-remote-import'].p.remote.map((x) => x.how), ['import', 'document'], 'remote import and document() reported, not fetched');
ok(C('a09-remote-import').result && !C('a09-remote-import').result.ok, 'remote import: stylesheet not compiled');
eq(C('a10-document-file').result.content, '<p id="v">[][]</p>', 'document() of local paths: nothing');
eq([...C('a10-document-file').result.asked], ['etc/hosts'], 'a path asked for is reported as not chosen (file: refused by the module)');
const tree = C('a11-no-sheet').result.content;
ok(tree.startsWith('<t><e n="catalog">') && tree.includes('<a n="lang" v="en"/>') && tree.includes('<c> a comment </c>') && tree.includes('<p n="note">keep</p>') && tree.includes('<x>&lt;script&gt;alert(1)&lt;/script&gt;</x>'), 'tree vocabulary: ' + tree.slice(0, 200));
// after a run that ended in an exception the next one works (a fresh worker)
ok((await eng.run({ xml: '<a>1</a>', sheet: R.TREE_SHEET, sheetName: 't.xsl' })).result.ok, 'fresh engine after an exception');
fs.rmSync(DIR, { recursive: true, force: true });
console.log(`xslt-read: ${n} checks; ${compared} test documents transformed; attacks: XXE (file, remote DTD, in stylesheet), entity bomb, endless recursion, deep nesting, remote import, local document() all ended without reading anything outside the chosen files`);
