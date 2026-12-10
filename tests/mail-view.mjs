// Email File Viewer, in Node: the engine copy is the engine, the values the page shows (src/mail-view.js) on worked
// examples and on inputs built to be slow (each function the page's main thread runs on text from a file, on 100,000
// and 300,000 repeats of an opening token, must take time in step with the input: tests/timing.mjs), and the worker (src/mail-worker.js, run here with a
// stand-in for the worker scope) on the test emails and on bad files. Exit code 0 when every check holds.
// Usage: node tests/mail-view.mjs
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { linear } from './timing.mjs';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = path.join(SITE, '../engines/mail/src');
let pass = 0, fail = 0;
const eq = (got, want, name) => { const g = JSON.stringify(got), w = JSON.stringify(want); if (g === w) pass++; else { fail++; console.log(`FAIL ${name}\n  got:  ${g.slice(0, 400)}\n  want: ${w.slice(0, 400)}`); } };
const ok = (v, name) => eq(!!v, true, name);

// ---- the copy: same files, same bytes
const eng = fs.readdirSync(ENGINE).filter((f) => f.endsWith('.js')).sort(), site = fs.readdirSync(path.join(SITE, 'src/mail')).filter((f) => f.endsWith('.js')).sort();
eq(site, eng, 'src/mail/ holds the files of engines/mail/src');
// safe-html.js and html.js are compared by tests/xslt-read.mjs (XML + XSLT Viewer uses them too); the other files here
const XSLT_CHECKS = ['safe-html.js', 'html.js'];
for (const f of eng.filter((x) => !XSLT_CHECKS.includes(x))) eq(fs.readFileSync(path.join(SITE, 'src/mail', f)).equals(fs.readFileSync(path.join(ENGINE, f))), true, `src/mail/${f} is byte for byte engines/mail/src/${f}`);

const V = await import('../src/mail-view.js');
const { cleanLine, addressText, dateLines, linkOf, safeName, uniqueNames, forFrame, offsetText, textDocument, savedHtml, savedText, headBlock } = V;

// ---- worked examples
eq(cleanLine('a\u202eb\tc\u200bd'), 'ab cd', 'cleanLine: direction and zero-width characters out, tab to space');
eq(cleanLine('abcdef', 3), 'abc…', 'cleanLine: cut with an ellipsis');
eq(cleanLine('abc', 3), 'abc', 'cleanLine: exactly the length');
eq(cleanLine(null), '', 'cleanLine: null');
eq(addressText([{ name: 'A B', address: 'a@example.org' }, { name: '', address: 'c@example.net' }, { group: 'Team', members: [{ name: 'D', address: 'd@example.com' }] }]).text, 'A B <a@example.org>, c@example.net, Team: D <d@example.com>;', 'addressText: names, bare address, group');
eq(addressText([{ name: 'Second, Reader', address: 's@example.com' }, { name: 'a "b"; c', address: 'c@example.com' }]).text, '"Second, Reader" <s@example.com>, "a \\"b\\"; c" <c@example.com>', 'addressText: names with separators quoted');
eq(addressText([{ name: 'x\u202e', address: 'x@example.org' }]).text, 'x <x@example.org>', 'addressText: invisible characters out of names');
eq(addressText([{ name: 'Directory Only', address: '', exchangeDn: '/O=EXAMPLE/CN=DIR' }]).text, 'Directory Only </O=EXAMPLE/CN=DIR>', 'addressText: Exchange directory name');
eq(offsetText(540), 'UTC+09:00', 'offsetText +540'); eq(offsetText(-210), 'UTC-03:30', 'offsetText -210');
eq(dateLines({ iso: '2026-12-01T00:03:00.000Z', offset: 540, text: 'Tue, 1 Dec 2026 09:03:00 +0900' }, 'America/New_York'), { local: 'Mon, Nov 30, 2026, 19:03 EST', original: 'Tue, Dec 1, 2026, 09:03 (UTC+09:00)', written: 'Tue, 1 Dec 2026 09:03:00 +0900' }, 'dateLines: the device zone and the sender\'s clock');
eq(dateLines({ iso: null, offset: null, text: 'someday' }), { local: null, original: null, written: 'someday' }, 'dateLines: unread date');
eq(linkOf(' https://example.com/a\u202e '), { url: 'https://example.com/a', web: true }, 'linkOf: cleaned web link');
eq(linkOf('javascript:alert(1)').web, false, 'linkOf: javascript is not offered'); eq(linkOf('MAILTO:a@example.org').web, true, 'linkOf: mailto in capitals');
eq(linkOf('data:text/html,x').web, false, 'linkOf: data is not offered');
eq(safeName('C:\\x\\..\\evil<>.exe'), 'evil__.exe', 'safeName: last segment, refused characters');
eq(safeName(' .. '), 'attachment', 'safeName: nothing left'); eq(safeName('a\u202egnp.exe'), 'agnp.exe', 'safeName: direction override out');
eq(uniqueNames(['a.pdf', 'A.pdf', 'a.pdf', 'b']), ['a.pdf', 'A (2).pdf', 'a (3).pdf', 'b'], 'uniqueNames');
eq(forFrame('<p style="color:red">x</p><style>p{}</style><b>y</b>'), { html: '<p data-tg-style="color:red">x</p><b>y</b>', css: ['p{}'] }, 'forFrame: styles apart');
eq(forFrame('<style>a{}'), { html: '', css: ['a{}'] }, 'forFrame: unclosed style element');
const L = { from: 'From', to: 'To', cc: 'Cc', date: 'Date', subject: 'Subject' };
const msg = { subject: '<b>Hi</b> $\' $&', fromText: 'A <a@example.org>', toText: 'B', ccText: '', dateText: 'Tue', text: 'body <script>' };
ok(!/<b>Hi|<script>/.test(savedHtml(msg, L, null)) && savedHtml(msg, L, null).includes('&lt;b&gt;Hi&lt;/b&gt; $\' $&amp;'), 'savedHtml: the text escaped, $ patterns kept as written');
ok(savedHtml(msg, L, null).includes("default-src 'none'; img-src data:; style-src 'unsafe-inline'"), 'savedHtml: a policy that loads nothing');
eq(savedText(msg, L), 'From: A <a@example.org>\nTo: B\nDate: Tue\nSubject: <b>Hi</b> $\' $&\n\nbody <script>\n', 'savedText');
ok(textDocument('a<b', headBlock(msg, L, false)).html.includes('<pre class="mail-text-part">a&lt;b</pre>'), 'textDocument escapes');

// ---- time: the functions the page runs on text from a file, on 100,000 and 300,000 repeats of an opening token
// (tests/timing.mjs: the smallest of 3 runs at each size, taken the same moment; the time may grow about 3 times, not
// 9: ratio under 5, not compared when both are under 20 ms; 500 ms at 300,000 only as a ceiling for a call that hangs)
const TOKENS = ['<', '<a ', '<style>', '<a style="', ' style="', '"', '\u202e', '\u200b', '\t', '/', '\\', '.', ' ', '=?utf-8?B?', '<script>', '<title>', '<!--', '&#', 'http://', 'From ', '>From ', '(', '"<', 'a@', ',', ':', ';'];
let slowest = 0, slowestName = '';
const check = (c, m) => { if (c) pass++; else { fail++; console.log(`FAIL ${m}`); } };
const time = async (name, make, opts = {}) => { const r = await linear(check, { name, make, ratio: 5, cap: 500, ...opts }); if (r.b > slowest) { slowest = r.b; slowestName = name; } return r; };
for (const t of TOKENS) {
  await time(`cleanLine ${JSON.stringify(t)}`, (n) => { const s = t.repeat(n); return () => cleanLine(s, 1000); });
  await time(`linkOf ${JSON.stringify(t)}`, (n) => { const s = t.repeat(n); return () => linkOf(s); });
  await time(`safeName ${JSON.stringify(t)}`, (n) => { const s = t.repeat(n); return () => safeName(s); });
  await time(`forFrame ${JSON.stringify(t)}`, (n) => { const s = t.repeat(n); return () => forFrame(s); });
  await time(`dateLines text ${JSON.stringify(t)}`, (n) => { const s = t.repeat(n); return () => dateLines({ iso: null, offset: null, text: s }); });
}
// lists: an email has at most 5,000 attachments (the engine's limit), and addressText runs in the worker; both are timed
// on 100,000 items and on four times that (under 8 times as long; a cost that grows with the square would be 16 times;
// 2,000 ms at 400,000 only as a ceiling)
for (const [name, f] of [['addressText', (n) => { const many = Array.from({ length: n }, (_, k) => ({ name: '<'.repeat(k % 7), address: `a${k}@example.org` })); return () => addressText(many); }],
  ['addressText group', (n) => { const many = Array.from({ length: n }, (_, k) => ({ name: 'x', address: `a${k}@example.org` })); return () => addressText([{ group: 'g', members: many }]); }],
  ['uniqueNames same', (n) => { const l = Array(n).fill('a.pdf'); return () => uniqueNames(l); }],
  ['uniqueNames numbered', (n) => { const l = Array.from({ length: n }, (_, k) => (k % 2 ? 'a.pdf' : `a (${k}).pdf`)); return () => uniqueNames(l); }]]) {
  // uniqueNames is timed on 75,000 and 300,000: at 400,000 keys V8's Map itself costs more per key (measured 2026-12-10,
  // CPU time, best of 5: 100,000 -> 400,000 gave 6.4 to 8.2 times, on the limit; 75,000 -> 300,000 gave 4.6 to 4.9, and the smaller
  // size stays over the 20 ms floor under which linear() does not compare),
  // so the larger pair failed a deploy on an unchanged function. A square cost is still 16 times.
  await time(name + ' (items)', f, { sizes: name.startsWith('uniqueNames') ? [75000, 300000] : [100000, 400000], ratio: 8, cap: 2000 });
}
console.log(`  slowest main-thread function on a built input: ${slowestName}, ${slowest.toFixed(1)} ms`);

// ---- the worker, with a stand-in for the worker scope
const posted = [];
globalThis.self = { postMessage: (m) => posted.push(m) };
await import('../src/mail-worker.js');
let id = 0;
const job = async (j) => { posted.length = 0; const n = ++id; await self.onmessage({ data: { id: n, job: j } }); return posted.find((m) => m.id === n); };
const file = (name, bytes) => new File([bytes], name);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ev-node-'));
execFileSync('python3', ['-I', path.join(SITE, 'research/email-file-viewer/make_samples.py'), tmp], { stdio: 'ignore' });
const te = new TextEncoder();
{
  const r = await job({ type: 'open', file: file('g.eml', fs.readFileSync(path.join(tmp, 'grid/g014-utf-8-8bit-related.eml'))), labels: L });
  const m = r.message;
  eq([r.kind, m.subject, m.from.text, m.attachments.map((a) => [a.name, a.inBody, a.blob.type, a.blob.size])], ['message', '회의 자료와 日本語・中 (14)', '보낸이 14 <sender14@example.org>', [['pic.png', true, 'application/octet-stream', 73], ['보고서 14 첨부.pdf', false, 'application/octet-stream', 127]]], 'worker: an email with a picture and an attachment');
  ok(m.html.html.includes('mail-print-head') && m.html.css.some((c) => c.includes('--mail-cid-1:url("data:image/png;base64,')) && !m.html.html.includes(' style="'), 'worker: body for the frame, the picture as data:, styles apart');
}
{
  const r = await job({ type: 'open', file: file('box.mbox', fs.readFileSync(path.join(tmp, 'box.mbox'))), labels: L });
  eq([r.kind, r.count], ['mbox', 166], 'worker: mbox indexed');
  const l = await job({ type: 'list', start: 160, count: 100 });
  eq([l.rows.length, l.rows[0].i, l.rows[5].subject], [6, 160, 'quoting'], 'worker: a page of the list');
  const s = await job({ type: 'show', index: 165, labels: L });
  eq(s.message.text, 'First line\nFrom the start of a line.\n', 'worker: an mbox email, ">From" unquoted');
  const raw = await job({ type: 'raw', index: 165 });
  ok((await raw.blob.text()).includes('\nFrom the start') && !(await raw.blob.text()).includes('>From'), 'worker: the email bytes for saving, unquoted');
  const f = await job({ type: 'show', index: 4, labels: L });
  const n = await job({ type: 'nested', path: [0], labels: L });
  eq([f.message.attachments[0].message, n.message.subject.startsWith('Inner '), n.message.where], [true, true, [0]], 'worker: an attached email opened');
}
for (const a of fs.readdirSync(path.join(tmp, 'attack'))) {
  const r = await job({ type: 'open', file: file(a, fs.readFileSync(path.join(tmp, 'attack', a))), labels: L });
  const m = r.message, tags = (m.html.html.match(/<[^>]*>/g) || []).join('\n'), css = m.html.css.join('\n') + (m.html.html.match(/data-tg-style="[^"]*"/g) || []).join('\n');
  // in the markup (text is escaped, so only tags count): no element that runs or loads, no handler, no loading attribute, links only to web addresses
  const badTag = /<(script|iframe|object|embed|form|svg|math|base|meta|link|frame|frameset|applet|video|audio|input|button|img[^>]*\ssrc=)\b|\son[a-z]+\s*=|\s(src|srcset|lowsrc|background|poster|action|formaction|data|code|srcdoc)\s*=|href="(?!https?:|mailto:|#)|target="_(top|parent)"/i;
  ok(!badTag.test(tags), `worker: ${a}: nothing that runs or loads in the frame markup ${(tags.match(badTag) || [''])[0]}`);
  // in the styles: url() only with data:, no @import, no fixed or sticky position
  ok(!/@import|url\(\s*["']?(?!data:image\/)|position\s*:\s*(fixed|sticky)|expression\(/i.test(css), `worker: ${a}: nothing loads from the styles ${(css.match(/@import|url\(\s*["']?(?!data:image\/)[^)]{0,40}|position\s*:\s*(fixed|sticky)/i) || [''])[0]}`);
  ok(m.attachments.every((x) => !/[\/\\<>"\u202e]/.test(x.name)) && m.attachments.some((x) => x.risky), `worker: ${a}: attachment name cleaned, marked risky`);
}
// bad files
const bad = async (name, bytes, code) => { const t0 = performance.now(); const r = await job({ type: 'open', file: file(name, bytes), labels: L }); eq(r.error && r.error.code, code, `worker: ${name} -> ${code} (${Math.round(performance.now() - t0)} ms)`); return r; };
await bad('empty.eml', new Uint8Array(0), 'empty');
await bad('deep.eml', te.encode('From: a@example.org\r\n' + Array.from({ length: 10000 }, (_, k) => `Content-Type: multipart/mixed; boundary=b${k}\r\n\r\n--b${k}\r\n`).join('') + 'x\r\n'), 'limit');
await bad('fake.msg', Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array(600).fill(7)]), 'damaged');
await bad('box.pst', Uint8Array.from([0x21, 0x42, 0x44, 0x4e, 0, 0, 0, 0]), 'not-read');
await bad('mac.olm', Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]), 'not-read');
await bad('note.txt', te.encode('just some text\nwithout headers'), 'not-email');
{
  const r = await job({ type: 'open', file: file('nob.eml', te.encode('From: a@example.org\r\nSubject: s\r\nContent-Type: multipart/mixed\r\n\r\nbody\r\n')), labels: L });
  eq([r.message.text, r.message.notices.map((n) => n.code)], ['body\n', ['multipart-without-boundary']], 'worker: multipart without a boundary shown as text');
  const big = new Uint8Array(50 * 1024 * 1024 + 200); big.set(te.encode('From: a@example.org\r\nSubject: long\r\n\r\n')); big.fill(97, 40);
  const t0 = performance.now();
  const l = await job({ type: 'open', file: file('line.eml', big), labels: L });
  eq([l.message.subject, l.message.text.length > 50e6], ['long', true], `worker: one 50 MB line (${Math.round(performance.now() - t0)} ms)`);
  const d = await job({ type: 'open', file: file('size.eml', te.encode('From: a@example.org\r\nSubject: s\r\nContent-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: application/pdf; name=a.pdf\r\nContent-Length: 1073741824\r\nContent-Disposition: attachment; filename=a.pdf; size=1073741824\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0=\r\n--x--\r\n')), labels: L });
  eq(d.message.attachments.map((a) => a.size), [5], 'worker: a declared size of 1 GiB is not believed (the bytes are counted)');
  const enc = await job({ type: 'open', file: file('sealed.eml', fs.readFileSync(path.join(ENGINE, '../samples/made/smime-encrypted.eml'))), labels: L });
  eq([enc.message.encrypted, enc.message.attachments.length, enc.message.attachments[0].smime], ['smime', 1, true], 'worker: an encrypted email: header fields and the encrypted part as a file');
  const tnef = await job({ type: 'open', file: file('t.eml', fs.readFileSync(path.join(ENGINE, '../samples/made/tnef-calendar.eml'))), labels: L });
  ok(tnef.message.attachments.some((a) => a.tnef), 'worker: winmail.dat listed as a file');
}
fs.rmSync(tmp, { recursive: true, force: true });

// ---- the page's sizes beside their limits (src/tools/email-file-viewer.js sentence, run as the page has it): one
// unit in a sentence, the limit's (2026-12-10: "600.00 MB, larger than the 512 MiB"), a size just over the limit rounded
// up, and a limit of whole GiB written in GiB (8,192 MiB was)
{
  const { pageCode } = await import('./hostile-seeds/limits.mjs');
  const { SIZE } = await import('../src/mail-view.js');
  const P = await pageCode('email-file-viewer', ['QUIET', 'UNITS', 'unitOf', 'limitSize', 'sizeBeside', 'sentence'], { SIZE });
  const MiB = 1048576, GiB = 1024 * MiB;
  eq(P.sentence({ code: 'limit', limit: 'messageSize', size: 600 * MiB, max: 512 * MiB }, 'a.mbox'), 'a.mbox: an email in it is 600 MiB, larger than the 512 MiB this tool reads for one email in a browser tab, so it was not opened.', 'page: an email over its size, in MiB like the limit');
  eq(P.sentence({ code: 'limit', limit: 'messageSize', size: 512 * MiB + 1, max: 512 * MiB }, 'a.mbox').match(/is ([\d,.]+ MiB)/)[1], '512.01 MiB', 'page: one byte over the limit does not read as the limit');
  eq(P.sentence({ code: 'big', mbox: true, max: 8 * GiB }, 'a.mbox').includes('the 8 GiB this tool reads'), true, 'page: a limit of whole GiB in GiB');
  eq(P.sentence({ code: 'limit', limit: 'stream', max: GiB }, 'a.msg').includes('(1 GiB)'), true, 'page: a byte limit of a part in GiB');
}
console.log(`mail-view tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
