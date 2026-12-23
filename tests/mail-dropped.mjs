// Email File Viewer: nothing in a file is dropped without a word (2026-12-23). research/email-file-viewer/dropped.py
// writes emails that hold every kind of element, address, rule, part and field, one kind in each; this script opens them
// (and the engine's .msg samples) with the tool's own worker and the page's own sentences and writes down what a person
// is shown; dropped.py then reads the same files with the Python standard library and looks for each thing it finds.
// Usage: node tests/mail-dropped.mjs [table.csv]. No browser. Exit code 0 when nothing is dropped unsaid.
import './tmp-root.cjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pageCode } from './hostile-seeds/limits.mjs';
import { SIZE, LIMITS, canSave, zipFiles, withNotes, notesBlock, tailText } from '../src/mail-view.js';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PY = path.join(SITE, 'research/email-file-viewer/dropped.py'), MSG = path.join(SITE, '../engines/mail/samples/msg');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-dropped-')), dir = path.join(tmp, 'files');
execFileSync('python3', ['-I', PY, 'make', dir], { stdio: 'ignore' });
for (const f of fs.readdirSync(MSG).filter((f) => f.endsWith('.msg'))) fs.copyFileSync(path.join(MSG, f), path.join(dir, f));

const posted = [];
globalThis.self = { postMessage: (m) => posted.push(m) };
await import('../src/mail-worker.js');
const P = await pageCode('email-file-viewer', ['UNITS', 'unitOf', 'limitSize', 'NOTICE', 'leftList', 'notes', 'attLine', 'noFile', 'tailOf'], { SIZE, canSave });
const labels = { from: 'From', sender: 'Sent by', to: 'To', cc: 'Cc', bcc: 'Bcc', replyTo: 'Reply to', date: 'Date', subject: 'Subject', more: 'and {n} more' };
let id = 0;
const job = async (j) => { posted.length = 0; const n = ++id; await self.onmessage({ data: { id: n, job: j } }); return posted.find((m) => m.id === n); };
const sha = async (blob) => createHash('sha256').update(new Uint8Array(await blob.arrayBuffer())).digest('hex');

async function shown(m) {
  const notes = P.notes(m), tail = P.tailOf(m, notes, true);
  const out = {
    head: { subject: m.subject, from: m.from, sender: m.sender, to: m.to, cc: m.cc, bcc: m.bcc, 'reply-to': m.replyTo }, headers: m.headers, notes,
    cutSaid: m.headers.some((h) => h.value.length > LIMITS.header) ? [P.fmt(P.T.evHeaderCut, { max: LIMITS.header })] : [],
    text: m.text, html: m.html ? m.html.html : '', css: m.html ? m.html.css : [],
    savedText: m.savedText + tailText(tail), savedHtml: withNotes(m.savedHtml, notesBlock(P.tailOf(m, notes, false), true)), attachments: [],
    zip: await Promise.all(zipFiles(m).map((f) => sha(f.blob))),
  };
  for (const a of m.attachments) {
    const x = { name: a.name, rawName: a.rawName, type: a.type, size: a.size, sha256: await sha(a.blob), inBody: a.inBody, canSave: canSave(a), why: P.noFile(a), listed: true, nested: null };
    // in the copies' list of attachments, too (a picture drawn in the message is in the message there)
    if (!tail.some((t) => t.lines.includes(P.attLine(a)))) x.listed = false;
    if (a.message) { const r = await job({ type: 'nested', path: [...m.where, a.n], labels }); x.nested = r.error ? null : await shown(r.message); }
    out.attachments.push(x);
  }
  return out;
}
const list = [];
for (const f of fs.readdirSync(dir).sort()) {
  const r = await job({ type: 'open', file: new File([fs.readFileSync(path.join(dir, f))], f), labels });
  list.push(r.error ? { file: f, error: JSON.stringify(r.error) } : { file: f, ...(await shown(r.message)) });
}
const table = process.argv[2] ? [path.resolve(process.argv[2])] : [];
let k = 0;
const judge = (shownNow, more = []) => {
  const json = path.join(tmp, `shown-${k++}.json`);
  fs.writeFileSync(json, JSON.stringify(shownNow));
  return spawnSync('python3', ['-I', PY, 'judge', dir, json, path.join(SITE, 'content/en/email-file-viewer.md'), ...more], { encoding: 'utf8', maxBuffer: 1 << 26 });
};
const j = judge(list, table);
if (process.env.MAIL_DROPPED_JSON) fs.writeFileSync(process.env.MAIL_DROPPED_JSON, JSON.stringify(list));
process.stdout.write(j.stdout.replace(/(\d+ files, [^\n]*)\n$/, 'mail-dropped: $1\n') + j.stderr);
// the numbers the page gives are the ones of this run
const said = /(\d+) files, (\d+) things in them: shown (\d+), said (\d+), page (\d+), none (\d+), DROPPED 0/.exec(j.stdout), md = fs.readFileSync(path.join(SITE, 'content/en/email-file-viewer.md'), 'utf8');
const nums = said ? said.slice(1).map((x) => Number(x).toLocaleString('en-US')) : [];
const onPage = !!said && md.includes(`We made ${nums[0]} test files`) && md.includes(`found ${nums[1]} things in them: ${nums[2]} are shown, ${nums[3]} are counted or named in a note, ${nums[4]} is named on this page, and ${nums[5]} say nothing`);
if (!onPage) console.log('the page does not give the numbers of this run: ' + nums.join(', '));
// the judge itself: a page that said or listed less must fail, each time in the files where that thing is
const LESS = {
  'no notes': (m) => { m.notes = []; }, 'the last attachment not listed': (m) => { m.attachments.pop(); }, 'an attachment changed by a byte': (m) => { if (m.attachments[0]) m.attachments[0].sha256 = '0'.repeat(64); },
  'no Bcc in the copies': (m) => { m.savedText = m.savedText.replace(/^Bcc: .*\n/m, ''); }, 'the words after an element gone': (m) => { m.html = m.html.replace('AFTER', ''); }, 'links shown without their address': (m) => { m.html = m.html.replace(/ href="[^"]*"/g, ''); },
  'words of a hidden element shown': (m) => { m.html = m.html.replace(/ (?:data-tg-)?style="[^"]*"/g, ''); }, 'one header field left out': (m) => { m.headers = m.headers.slice(0, -1); },
  'the choices of a list gone, the form counted': (m) => { m.html = m.html.replace(/[\u25cb\u25cf] CHOICE-\w+/g, ''); }, 'another choice marked as the chosen one': (m) => { m.html = m.html.replace('\u25cb CHOICE', '\u25cf CHOICE').replace('\u25cf CHOICE-B', '\u25cb CHOICE-B'); }, 'the label of a button gone': (m) => { m.html = m.html.replace(/LABEL-\w+/g, ''); },
  'an attachment not in the ZIP': (m) => { m.zip.pop(); }, 'a picture said to be in the message that is not': (m) => { m.css = []; m.html = m.html.replace(/data:image[^"]*/g, ''); }, 'an attachment without a file and without a reason': (m) => { for (const a of m.attachments) a.why = ''; }, 'a person of an item without a name': (m) => { m.savedText = m.savedText.replace(/^From: .*\n/m, 'From: \n'); },
};
let missed = 0;
for (const [name, less] of Object.entries(LESS)) {
  const copy = structuredClone(list);
  for (const m of copy) if (!m.error) less(m);
  const r = judge(copy), n = (r.stdout.match(/^DROPPED /gm) || []).length;
  if (r.status !== 1 || !n) { missed++; console.log('NOT SEEN by the judge: ' + name + '\n' + r.stderr.slice(-500)); } else if (process.argv[3] === 'list') console.log(`${name}: ${n} seen`);
}
console.log(`mail-dropped: the judge sees ${Object.keys(LESS).length - missed} of ${Object.keys(LESS).length} kinds of loss made on purpose`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(j.status === 0 && !missed && onPage ? 0 : 1);
