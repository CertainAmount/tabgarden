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
const { cleanLine, addressText, dateLines, linkOf, safeName, uniqueNames, forFrame, offsetText, textDocument, savedHtml, savedText, headBlock, people, typeKey, shortName } = V;

// ---- worked examples
{ // 2026-12-23: a long list of people folded, the words for a type, a name in a line of names
  const many = (n) => Array.from({ length: n }, (_, k) => ({ name: `Person ${k}`, address: `p${k}@example.org` })), six = people(many(6));
  eq([people(many(5)).first, six.first, people(many(40)).first, people(many(40)).text === addressText(many(40)).text], [undefined, { text: 'Person 0 <p0@example.org>, Person 1 <p1@example.org>, Person 2 <p2@example.org>', more: 3 }, { text: 'Person 0 <p0@example.org>, Person 1 <p1@example.org>, Person 2 <p2@example.org>', more: 37 }, true], 'people: five as they are, six and more by their first three');
  const long = Array.from({ length: 3 }, (_, k) => ({ name: 'N'.repeat(120), address: `n${k}@example.org` }));
  eq([people(long).first.more, people(long.slice(0, 1)).first, people([{ group: 'Team', members: many(40) }]).first.more, people(null)], [2, undefined, 37, { text: '', count: 0 }], 'people: three long ones by the first, a single one as it is, a group, none');
  eq([['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'a.docx'], ['Application/PDF', 'A.PDF'], ['application/pdf', 'a.exe'], ['application/pdf', 'pdf'], ['application/octet-stream', 'a.docx'], ['text/plain', 'a.txt.scr'], ['constructor', 'a.pdf']].map((x) => typeKey(...x)), ['word', 'pdf', '', '', '', '', ''], 'typeKey: words only for a type and an ending that agree');
  const { TOOLS } = await import('../tools.mjs');
  const words = new Set(TOOLS.find((t) => t.id === 'email-file-viewer').strings.en.evTypes.split('|').map((x) => x.split('=')[0]));
  const keys = [...fs.readFileSync(path.join(SITE, 'src/mail-view.js'), 'utf8').split('const KINDS = [')[1].split('\n];')[0].matchAll(/\['([a-z0-9]+)', '[^']*', '([^']+)'\]/g)];
  eq([keys.length === words.size, keys.filter((k) => !words.has(k[1])).map((k) => k[1])], [true, []], 'typeKey: every key has its words in tools.mjs, and no words are left over');
  eq([shortName('a.pdf'), shortName('x'.repeat(41) + '.exe').length, shortName('x'.repeat(41) + '.exe').endsWith('x.exe'), shortName('\u{1f600}'.repeat(50) + '.exe').isWellFormed()], ['a.pdf', 40, true, true], 'shortName: a long name keeps its ending, no character is cut in half');
}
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
  await time(`shortName and typeKey ${JSON.stringify(t)}`, (n) => { const s = t.repeat(n); return () => { shortName(s); typeKey(s, s); }; });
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
// ---- what is shown, saved and counted says the same thing (2026-12-23: a date only on the page, files of 0 bytes, a
// picture filed as shown that is not, a button that counts more than its ZIP holds)
{
  const { pageCode, bigFile } = await import('./hostile-seeds/limits.mjs');
  const { SIZE, LIMITS, canSave, zipFiles, notesBlock, tailText, withNotes, attachmentName, savedAddresses, HEAD_CSS } = V;
  const { TOOLS, FILE_TYPES } = await import('../tools.mjs');
  const P = await pageCode('email-file-viewer', ['QUIET', 'UNITS', 'unitOf', 'limitSize', 'sizeBeside', 'sentence', 'NOTICE', 'leftList', 'notes', 'beforeReading', 'attLine', 'noFile', 'tailOf'], { SIZE, canSave });
  const all = { from: 'From', sender: 'Sent by', to: 'To', cc: 'Cc', bcc: 'Bcc', replyTo: 'Reply to', date: 'Date', subject: 'Subject', more: 'and {n} more' };
  const opened = async (name, bytes) => (await job({ type: 'open', file: file(name, bytes), labels: all })).message;
  const outlook = (f) => fs.readFileSync(path.join(ENGINE, '../samples/msg', f));
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const mail = (head, body) => te.encode('From: A <a@example.org>\r\nTo: b@example.org\r\nDate: Thu, 1 Jan 2026 09:00:00 +0900\r\nSubject: s\r\nMIME-Version: 1.0\r\n' + head + '\r\n\r\n' + body);
  const mixed = (parts, type = 'mixed') => mail(`Content-Type: multipart/${type}; boundary=b`, parts.map((p) => `--b\r\n${p}\r\n`).join('') + '--b--\r\n');
  const as64 = (b) => Buffer.from(b).toString('base64');
  const tail = (m, inText) => P.tailOf(m, P.notes(m), inText);
  // B1: the date of an Outlook item is in every copy
  const om = await opened('u.msg', outlook('unicode-html.msg'));
  eq([om.dateText, /\nDate: Tue, 02 Dec 2025 09:30:00 GMT\n/.test(om.savedText), om.savedHtml.includes('<th>Date</th><td>Tue, 02 Dec 2025 09:30:00 GMT</td>'), om.html.html.includes('<th>Date</th>')], ['Tue, 02 Dec 2025 09:30:00 GMT', true, true, true], 'the date of an Outlook item: in the saved text, the saved HTML and the printed page');
  ok(om.savedText.includes('\nBcc: Hidden Person <hidden@example.com>\n'), 'Bcc in the saved text');
  // B2: an item kept inside an Outlook item is no file
  const em = await opened('e.msg', outlook('ansi-rtf-embedded.msg'));
  eq([em.attachments[0].item, canSave(em.attachments[0]), P.attLine(em.attachments[0])], [true, false, '안의 메일.msg (application/vnd.ms-outlook)'], 'an item inside an item: not offered as a file, no size said');
  const nested = await job({ type: 'nested', path: [0], labels: all });
  ok(/^From: Inner Sender <inner@example\.com>\nTo: .*\nDate: .*2025.*\nSubject: 안의 메일\n/.test(nested.message.savedText), 'the item inside: opened, and its text saved with its date');
  // B12: what the ZIP holds is what the button counts; an empty file is a file
  const km = await opened('k.msg', outlook('attachment-kinds.msg'));
  eq(km.attachments.map((a) => [a.name, a.size > 0, canSave(a)]), [['empty.txt', false, true], ['gone.txt', false, false], ['note.p7m', true, true]], 'files for the ZIP: an empty one is, one the item does not hold is not');
  eq([...km.attachments, em.attachments[0]].map((a) => P.noFile(a).slice(0, 34)), ['', 'Not stored in this email, or damage', '', 'An Outlook item kept inside this on'].map((s) => s.slice(0, 34)), 'a line without a download says why');
  const src = fs.readFileSync(path.join(SITE, 'src/tools/email-file-viewer.js'), 'utf8');
  eq(zipFiles(km).map((f) => [f.name, f.blob.size]), [['empty.txt', 0], ['note.p7m', km.attachments[2].size]], 'the files of the ZIP: the empty one is in it');
  eq([/const files = zipFiles\(m\)\.length;/.test(src), /const files = zipFiles\(m\);[^]{0,120}zipBlob\(files\)/.test(src), (src.match(/zipFiles\(/g) || []).length, (src.match(/zipBlob\(/g) || []).length], [true, true, 2, 1], 'the button counts and the click packs that list, and nothing else makes a ZIP');
  // B3: a picture is "shown in the message" only when it is
  const cidPart = (id, type, bytes, more = '') => `Content-Type: ${type}\r\nContent-Transfer-Encoding: base64\r\nContent-ID: <${id}>\r\n${more}\r\n${as64(bytes)}`;
  const pm = await opened('p.eml', mixed(['Content-Type: text/html\r\n\r\n<p>x</p><img src="cid:s@x"><img src="cid:t@x"><img src="cid:p@x"><img src="http://e.test/l.png">', cidPart('s@x', 'image/svg+xml', te.encode('<svg/>')), cidPart('t@x', 'image/tiff', [1, 2]), cidPart('p@x', 'image/png', PNG), `Content-Type: image/png\r\nContent-Transfer-Encoding: base64\r\nContent-Location: http://e.test/l.png\r\n\r\n${as64(PNG)}`], 'related'));
  eq([pm.attachments.map((a) => a.inBody), pm.html.blocked.cidNotDrawn, pm.html.blocked.external], [[false, false, true, true], 2, 0], 'SVG and TIFF stay attachments, a PNG by Content-ID or Content-Location is in the message');
  eq(P.notes(pm), ['Pictures the message refers to that are in the email, but of a kind not drawn here (such as SVG or TIFF): 2. They are listed under Attachments.'], 'and the page says so');
  eq(pm.attachments.map((a) => a.name), ['attachment-1.svg', 'attachment-2.tif', 'attachment-3.png', 'attachment-4.png'], 'files without a name get an ending by their type');
  // two parts with one Content-ID: only the one that is drawn is "shown in the message", the other stays in the list and in the ZIP
  const named = (n) => `Content-Disposition: inline; filename="${n}"\r\n`, svg = te.encode('<svg/>');
  const twice = await opened('t.eml', mixed(['Content-Type: text/html\r\n\r\n<img src="cid:p@x">', cidPart('p@x', 'image/svg+xml', svg, named('a.svg')), cidPart('p@x', 'image/png', PNG, named('a.png')), cidPart('p@x', 'image/png', PNG, named('b.png')), 'Content-Type: text/plain; name=c.txt\r\nContent-Disposition: attachment\r\n\r\nc'], 'related'));
  eq([twice.attachments.map((a) => [a.name, a.inBody]), zipFiles(twice).map((f) => f.name)], [[['a.svg', false], ['a.png', true], ['b.png', false], ['c.txt', false]], ['a.svg', 'b.png', 'c.txt']], 'the same Content-ID twice');
  const big = Buffer.alloc(13 * 1024 * 1024, 1);
  const bm = await opened('b.eml', mixed(['Content-Type: text/html\r\n\r\n<img src="cid:a@x"><img src="cid:b@x">', cidPart('a@x', 'image/jpeg', big), cidPart('b@x', 'image/jpeg', Buffer.alloc(big.length, 2))], 'related'));
  eq([bm.attachments.map((a) => a.inBody), P.notes(bm)], [[true, false], ['The message has more than 24 MiB of pictures, more than this tab draws in it. Places where a picture is missing: 1. Those pictures are listed under Attachments.']], 'a picture over the limit stays an attachment, and is said');
  // the saved copies: every person, all header lines, the attachments and the notes
  const people = Array.from({ length: 500 }, (_, k) => `Person ${k} <person${k}@example.org>`).join(', ');
  const wm = await opened('w.eml', te.encode(`From: A <a@example.org>\r\nSender: S <s@example.org>\r\nTo: ${people.replace(/, /g, ',\r\n ')}\r\nCc: c@example.org\r\nReply-To: r@example.org\r\nBcc: h@example.org\r\nSubject: s\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/html\r\n\r\n<div><p>hello<script>x()</script>\r\n--b\r\nContent-Type: text/calendar; method=REQUEST\r\n\r\nBEGIN:VCALENDAR\r\n--b--\r\n`));
  eq([wm.to.count, wm.to.shown < 500, wm.to.text.endsWith('…'), wm.toText.split(', ').length], [500, true, false, 500], 'a long list: whole addresses on the page, all of them in the copies');
  eq(wm.savedText.split('\n').slice(0, 9).map((l) => l.slice(0, 14)), ['From: A <a@exa', 'Sent by: S <s@', 'To: Person 0 <', 'Cc: c@example.', 'Bcc: h@example', 'Reply to: r@ex', 'Subject: s', '', 'hello'], 'the header lines of the saved text');
  ok(['Sent by', 'Bcc', 'Reply to'].every((k) => wm.savedHtml.includes(`<th>${k}</th>`)) && wm.savedHtml.includes('person499@example.org'), 'and of the saved HTML');
  eq([wm.attachments[0].name, tailText(tail(wm, true))], ['attachment-1.ics', '\nAttachments, not in this copy (1)\n- attachment-1.ics (text/calendar, 15 B)\n\nNotes of Email File Viewer\n- This text was made from the formatted message: the addresses of its links are left out, and text the sender hid is included.\n- A calendar invitation is attached as an .ics file; ICS to CSV & Excel reads it.\n- Scripts and event attributes in the email, not run: 1.\n'], 'the end of the saved text: the attachments and the notes; an invitation is an .ics file');
  // both blocks stand before the message, where nothing it leaves open or hides can be around them
  const block = (m, inText, seen) => notesBlock(tail(m, inText), seen), HEADS = '<div class="mail-print-head';
  ok(/^[^]*<body>\n<div class="mail-print-head mail-print-shown"><table>(?:(?!<\/table>)[^])*<\/table><\/div><div class="mail-print-head mail-print-notes mail-print-shown">[^]*attachment-1\.ics[^]*not run: 1\.<\/li><\/ul><\/div>\n<div><p>hello<\/p><\/div>\n<\/body><\/html>\n$/.test(withNotes(wm.savedHtml, block(wm, false, true))), 'the saved HTML: header lines, attachments and notes, then the message');
  ok(/^<div class="mail-print-head"><table>.*<\/table><\/div><div class="mail-print-head mail-print-notes">.*<\/ul><\/div><div><p>hello/.test(withNotes(wm.html.html, block(wm, false, false))) && /<body><div class="mail-print-head"><table>.*<\/table><\/div><div class="mail-print-head mail-print-notes">.*<\/ul><\/div><pre class="mail-text-part">hello/.test(withNotes(wm.textDoc.html, block(wm, true, false))), 'the same blocks in the frame, for printing, in both views');
  for (const h of ['<p><b hidden></p>after', '<ul><li><blockquote style="display:none"><li>a', '</div></div></table></body></html><div hidden>', '<table><tr><td hidden>', '<!-- </table></div> -->', '<select><option>', '<svg><g>']) {
    const hm = await opened('hide.eml', mail('Content-Type: text/html', '<script></script>' + h)), at = (s) => { const b = withNotes(s, block(hm, false, false)); return [b.indexOf(HEADS), b.indexOf(HEADS, b.indexOf(HEADS) + 1), /^<div class="mail-print-head"><table>(?:(?!<\/table>).)*<\/table><\/div><div class="mail-print-head mail-print-notes"><p><b>[^<]*<\/b><\/p><ul>(?:<li>[^<]*<\/li>)+<\/ul><\/div>/.test(b)]; };
    ok(at(hm.html.html)[0] === 0 && at(hm.html.html)[2], 'nothing of the message is before or around the blocks: ' + h);
  }
  eq([notesBlock([], true), withNotes('x', ''), withNotes('x', 'y')], ['', 'x', 'yx'], 'nothing to say: no block');
  eq(notesBlock([{ title: '<b>', lines: ['a<script>'] }], true).includes('<script>'), false, 'the block is text');
  { // a subject or a name cannot end the header block early
    const nm = await opened('n.eml', te.encode('From: "</table></div><div hidden>" <a@example.org>\r\nSubject: </table></div>\r\nContent-Type: text/html\r\n\r\n<script></script>x'));
    ok(/<th>Subject<\/th><td>&lt;\/table&gt;&lt;\/div&gt;<\/td><\/tr><\/table><\/div><div class="mail-print-head mail-print-notes">/.test(withNotes(nm.html.html, block(nm, false, false))), 'the header lines are text');
    // printed as "Text only", the text made from the message says so and names the pictures, as the saved text does
    const pics = await opened('pt.eml', mixed(['Content-Type: text/html\r\n\r\n<a href="https://e.test/">go</a><img src="cid:p@x">', cidPart('p@x', 'image/png', PNG, named('logo.png'))], 'related'));
    eq([/text the sender hid is included/, /Pictures in the formatted message, not in this text \(1\)/, /logo\.png/].map((x) => [x.test(withNotes(pics.textDoc.html, block(pics, true, false))), x.test(block(pics, false, false))]), [[true, false], [true, false], [true, false]], 'the text view has its own notes');
    ok(/m\.html\.html = withNotes\(m\.html\.html, notesBlock\(shownTail, false\)\);\n\s*m\.textDoc\.html = withNotes\(m\.textDoc\.html, notesBlock\(textTail, false\)\);/.test(src) && /shownTail = tailOf\(m, ns, false\), textTail = tailOf\(m, ns, true\);/.test(src), 'and the page puts each into its view');
  }
  eq(savedAddresses([{ name: '', address: 'a@example.org' }, { name: '', address: 'b@example.org' }], all), 'a@example.org, b@example.org', 'savedAddresses: all');
  { const many = Array.from({ length: 200000 }, (_, k) => ({ name: 'n'.repeat(20), address: `a${k}@example.org` })); const t = savedAddresses(many, all), m = / and ([\d]+) more$/.exec(t); eq([t.length < LIMITS.saved + 60, !!m && t.split(', ').length + Number(m[1])], [true, 200000], 'savedAddresses: over the limit, how many are missing'); }
  eq([attachmentName('invite', 'text/calendar', 0), attachmentName('meet.ICS', 'text/calendar', 0), attachmentName('', 'application/x-thing', 4), attachmentName('a.pdf', 'application/pdf', 0), attachmentName('', 'constructor', 0)], ['invite.ics', 'meet.ICS', 'attachment-5', 'a.pdf', 'attachment-1'], 'attachmentName');
  // the message's own rules cannot write into the blocks around it (HEAD_CSS, checked in a browser by tests/eml-e2e.cjs)
  ok(HEAD_CSS.startsWith('@layer{') && HEAD_CSS.endsWith('mail-link-url::before,mail-link-url::after{content:none!important}}') && (HEAD_CSS.match(/[;{][a-z-]+:[^;{}]+(?=[;}])/g) || []).filter((d) => !/!important$/.test(d)).length === 0 && (HEAD_CSS.match(/!important/g) || []).length === (HEAD_CSS.match(/[;{][a-z-]+:/g) || []).filter((d) => !/^.(?:mail|before|after)/.test(d)).length, 'HEAD_CSS: one layer without a name, every declaration !important');
  ok(HEAD_CSS.includes('.mail-print-head,.mail-print-head *{direction:ltr!important;unicode-bidi:isolate!important}') && HEAD_CSS.includes('.mail-print-head{all:initial!important;'), 'HEAD_CSS: the direction, which all does not reach, and nothing inherited from the message\'s body rules');
  { // the example of the page: the email written there, opened, gives the text written there
    const md = fs.readFileSync(path.join(SITE, 'content/en/email-file-viewer.md'), 'utf8'), blocks = [...md.matchAll(/^```\n([^]*?)^```$/gm)].map((x) => x[1]);
    const em = await opened('example.eml', te.encode(blocks[0])), en = P.notes(em);
    eq([blocks.length, em.savedText + tailText(P.tailOf(em, en, true))], [2, blocks[1]], 'the example on the page');
    ok(em.html.html.replace(/<[^>]*>/g, '').includes('See it online [https://example.org/pay?id=7]') && md.includes('`See it online [https://example.org/pay?id=7]`') && em.attachments.length === 1 && !em.attachments[0].inBody && canSave(em.attachments[0]), 'the example: the address beside the link, the attachment');
  }
  const lm = await opened('l.eml', mail('Content-Type: text/html', '<style>div:not(#a#b#c){display:none!important}</style><p>x</p>'));
  eq([lm.html.css[0] === HEAD_CSS, lm.textDoc.css.includes(HEAD_CSS), lm.savedHtml.indexOf(HEAD_CSS) > 0 && lm.savedHtml.indexOf(HEAD_CSS) < lm.savedHtml.indexOf('div:not(')], [true, true, true], 'the page\'s sheet comes before every sheet of the mail, in the frame and in the saved HTML');
  // a signed part next to other text: its file stays, its line says what it is, and the whole email is not said to be signed
  const p7 = /\r?\n\r?\n([^]*)$/.exec(fs.readFileSync(path.join(ENGINE, '../samples/made/smime-opaque-signed.eml'), 'latin1'))[1].trim();
  const sm = await opened('list.eml', mixed(['Content-Type: text/plain\r\n\r\nHello', `Content-Type: application/pkcs7-mime; name="smime.p7m"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="smime.p7m"\r\n\r\n${p7}`]));
  eq([/Hello[^]*Opaque signed text\./.test(sm.text), sm.attachments.map((a) => [a.name, a.opened, a.inBody]), zipFiles(sm).length, P.notes(sm).map((s) => s.slice(0, 48))], [true, [['smime.p7m', true, false]], 1, ['A part of this email is signed, not all of it. T']], 'a signed part in a message');
  ok(/a\.signature \? T\.evSigFile : a\.opened \? T\.evSignedOpened :/.test(src), 'its line on the page');
  // a signature written into the text is said; what a rule on input, select or button hides is hidden in the message, the saved HTML and the print
  const cm = await opened('clear.eml', mail('Content-Type: text/plain', '-----BEGIN PGP SIGNED MESSAGE-----\r\nHash: SHA256\r\n\r\nHello\r\n-----BEGIN PGP SIGNATURE-----\r\n\r\niQE\r\n-----END PGP SIGNATURE-----'));
  eq([cm.text.includes('BEGIN PGP SIGNATURE'), P.notes(cm)], [true, ['The text has a PGP signature written into it (BEGIN PGP SIGNED MESSAGE). It is shown as it is written, and this page does not check the signature.']], 'a PGP signature in the text');
  const fm = await opened('field.eml', mail('Content-Type: text/html', '<style>input.h{display:none}</style><input class="h" value="V">x'));
  ok(fm.html.html.includes('<span class="mail-e-input h"> V </span>x') && fm.html.css.includes(':where(.mail-e-input):not(mail-x).h{display:none}') && fm.savedHtml.includes(':where(.mail-e-input):not(mail-x).h{display:none}'), 'a field hidden by a rule on its name');
  // signed, encrypted and other items (B9, B10), notices with their values
  const said = async (f) => { const m = await opened(f, outlook(f)); return [m.text, m.attachments.map((a) => a.name), P.notes(m)]; };
  eq(await said('smime-opaque-signed.msg'), ['The signed text, café.', ['table.csv'], ['This email is signed. This page shows it but does not check the signature.']], 'a signed Outlook item: its text and files');
  eq((await said('smime-encrypted.msg')).slice(0, 2), ['', ['smime.p7m']], 'an encrypted one: the part as a file');
  ok(/encrypted \(S\/MIME\)/.test((await said('smime-encrypted.msg'))[2].join()) && /could not be read here/.test((await said('smime-damaged.msg'))[2].join()), 'encrypted and unreadable are told apart');
  ok(/not an email but another kind of item \(IPM\.Appointment\)/.test((await said('appointment.msg'))[2].join('\n')) && /when the item was created/.test((await said('appointment.msg'))[2].join('\n')), 'an appointment: said');
  const dm = await opened('d.eml', te.encode('From: a@example.org\r\nSubject: s\r\n' + 'X-A: 1\r\n'.repeat(10001) + '\r\nx'));
  ok(P.notes(dm).some((s) => s.includes('those past the first 10,000, or the part of one field past 1,048,576 characters')), 'a sentence with the limits it is about');
  const gm = await opened('g.eml', te.encode('From: a@example.org\r\nSubject: =?us-ascii?Q?caf=C3=A9?=\r\n\r\nx'));
  eq([gm.subject, P.notes(gm)[0].includes('it was read as utf-8')], ['café', true], 'a wrong US-ASCII label: read by guess, and said');
  // B4 to B8, through the worker
  const hm = await opened('h.eml', mail('Content-Type: text/html', '<style>div > p{color:red}*::after{content:"x"}</style><body dir="rtl"><div hidden>GONE</div><p><a href="https://example.com/a?x=1&y=2">go</a> <a href="/rel">rel</a></p><svg><p>after</p>'));
  ok(hm.html.css.some((c) => c.includes('div > p{color:red}')) && hm.html.html.includes('href="https://example.com/a?x=1&amp;y=2"') && hm.html.html.includes('dir="rtl"') && hm.html.html.includes('<div hidden="">GONE</div>') && hm.html.html.includes('<p>after</p>'), 'the sheet, the link, the direction, the hidden part and the text after an unclosed element');
  eq(P.notes(hm).map((s) => s.replace(/:.*$/, '')), ['Left out of the formatted message', 'Links shown as plain text, because they do not go to a web or mail address or are too long', 'Style rules not used'], 'and what was left out, said');
  // B11: an Outlook data file can be chosen and is told what it is, however large
  const accept = TOOLS.find((t) => t.id === 'email-file-viewer').accept;
  ok(['.pst', '.ost', '.olm'].every((x) => accept.split(',').includes(x) && accept.split(',').includes(FILE_TYPES['email-file-viewer'][x.slice(1)])) && src.includes(`accept: '${accept}'`), '.pst, .ost and .olm are taken by the file chooser, on the page as in the registry');
  const giant = bigFile(20 * 1073741824, Uint8Array.from([0x21, 0x42, 0x44, 0x4e]), 'archive.pst');
  const ge = (await job({ type: 'open', file: giant, labels: all })).error;
  eq([P.beforeReading(giant), P.sentence(ge, 'archive.pst').startsWith('archive.pst is an Outlook data file (.pst or .ost)')], [null, true], 'a .pst of 20 GiB is said to be one, not to be too large');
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
