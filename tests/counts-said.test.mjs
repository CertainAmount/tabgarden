// What a reader counts as left out, the page says (2026-12-23: the same fault twice, webarchive then email: the engine
// told, the page kept quiet). For every page that shows mail or a web page through src/mail/safe-html.js:
//   - every notice code of its readers (read from their source: notice(…), report(…), notices.push(…)) and
//   - every count safeHtml gives back (`blocked`, `leftOut`), found by running it, not from a list here,
// is put through the page's own function of notes (cut out of src/tools/<id>.js) and must come back as a sentence with
// its values filled in, or be in QUIET below with the reason nothing is said. A new code or count without either fails;
// so does an entry here that no longer exists. Each count is made by a real piece of HTML (CELLS), and the sentence
// must hold its number.
// To put another page under it: a line in PAGES (its readers' files, how its notes are called, what it is quiet about).
// Usage: node tests/counts-said.test.mjs. No browser, no build. Exit code 0 when every check holds.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { blockEnd } from './source-cut.mjs';
import { pageCode } from './hostile-seeds/limits.mjs';
import { safeHtml } from '../src/mail/index.js';
import { SIZE, addNotice } from '../src/mail-view.js';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(SITE, f), 'utf8');

// ---------- the codes in a reader's source ----------
// an expression in place of a code: where the codes it can be are written
const ELSEWHERE = { 'body.notice': ['src/mail/mime.js', /\bnotice: '([a-z-]+)'/g] };
/** { code: fields } of every notice made in the text of a module. fields: the names given with it. */
export function codesOf(text, name = '') {
  const out = new Map();
  for (const m of text.matchAll(/\b(?:notice|report|notices\.push)\(/g)) {
    const open = m.index + m[0].length - 1, end = blockEnd(text, open), call = text.slice(open + 1, end);
    const at = call.search(/\bcode:/);
    if (at === -1) continue; // (the function itself, or a notice passed on: made elsewhere)
    // the value of code: up to the comma or bracket that ends it
    let k = at + 5, depth = 0;
    for (; k < call.length; k++) { const c = call[k]; if ('([{'.includes(c)) depth++; else if (')]}'.includes(c)) { if (!depth) break; depth--; } else if (c === ',' && !depth) break; }
    const value = call.slice(at + 5, k).trim();
    const fields = [...call.slice(k).matchAll(/[,{]\s*(\w+)(?=\s*[:,}])/g)].map((x) => x[1]);
    let codes = [...value.matchAll(/'([a-z][a-z0-9-]*)'/g)].map((x) => x[1]);
    if (!codes.length && ELSEWHERE[value]) codes = [...read(ELSEWHERE[value][0]).matchAll(ELSEWHERE[value][1])].map((x) => x[1]);
    if (!codes.length) throw new Error(`${name}: a notice whose code this check cannot read: ${value} (write it out, or add it to ELSEWHERE)`);
    for (const c of codes) out.set(c, new Set([...(out.get(c) || []), ...fields]));
  }
  return out;
}
const NUMBERS = new Set(['max', 'fields', 'line', 'n', 'dropped', 'size']); // fields that hold a number; the others hold words

// ---------- the counts of safeHtml, each with a piece of HTML that makes it ----------
const PNG = 'data:image/png;base64,' + Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64');
const CELLS = {
  external: '<img src="https://x.example/a.png"><img src="//x.example/b.png">',
  paths: '<img src="image001.png"><img src="C:\\pics\\a.png"><img src="../b.png">',
  undrawn: '<img src="data:image/svg+xml,%3Csvg%3E"><td background="blob:x">',
  trackers: '<img src="https://x.example/o.gif" width="1" height="1">',
  cssImports: '<style>@import url(https://x.example/a.css);</style>',
  scripts: '<script>a()</script><script src="b.js"></script>',
  handlers: '<p onclick="a()" onload="b()">x</p>',
  frames: '<iframe src="https://x.example/"></iframe><object></object>',
  forms: '<form action="/x"><input name="a"></form>',
  links: '<a href="page2.html">x</a><a href="tel:1">y</a><a href="javascript:a()">z</a>',
  cidMissing: '<img src="cid:none@x">',
  cidNotDrawn: '<img src="cid:drawing@x"><img src="cid:drawing@x">',
  picturesOverLimit: '<img src="cid:big@x">',
  refresh: '<meta http-equiv="refresh" content="0;url=https://x.example/">',
  base: '<base href="https://x.example/">',
  positions: '<p style="position:fixed">x</p>',
  styleRules: '<style>*::after{content:"x"} mail-link-url{display:none}</style>',
  other: '<svg><text>x</text></svg><svg></svg>', // (every kind of it: LEFT)
  deep: '<div>'.repeat(203) + 'x',
};
const LEFT = {
  svg: '<svg></svg>', math: '<math></math>', audio: '<audio></audio>', video: '<video></video><video></video>', canvas: '<canvas></canvas>',
  areas: '<map><area href="https://x.example/a"><area href="https://x.example/b"></map>', noscript: '<noscript><img src=x>words</noscript>', bar: '<progress value=1></progress><meter value=1></meter>',
};
const viewOf = (html) => safeHtml(html, { cidMap: { 'drawing@x': false, 'big@x': PNG }, maxPictureBytes: 4 });
/** The kinds of `leftOut` that safe-html.js can write: its LEFT_OUT set and what it gives to leave(). */
export function leftKinds(text) {
  const set = /const LEFT_OUT = new Set\(\[([^\]]*)\]\)/.exec(text);
  if (!set) throw new Error('src/mail/safe-html.js: LEFT_OUT is not where this check reads it');
  return new Set([...set[1].matchAll(/'([a-z]+)'/g), ...text.matchAll(/\bleave\('([a-z]+)'\)/g)].map((m) => m[1]));
}

// ---------- the pages ----------
const PART = { // counted a second time inside another count, whose sentence gives the number
  cssImports: 'the address of an @import is in external (or paths, undrawn) too, and said there',
  base: '<base> only says what relative addresses start from; the addresses themselves are counted where they stand',
};
const PAGES = [
  {
    id: 'email-file-viewer',
    readers: ['src/mail/header.js', 'src/mail/mime.js', 'src/mail/msg.js', 'src/mail/safe-html.js', 'src/mail-worker.js'],
    code: () => pageCode('email-file-viewer', ['UNITS', 'unitOf', 'limitSize', 'NOTICE', 'leftList', 'notes'], { SIZE }),
    // as the worker gives it to the page: src/mail-worker.js present()
    say(P, { view, notices = [] }) {
      const list = [];
      for (const n of [...notices, ...(view ? view.notices : [])]) addNotice(list, n);
      return P.notes({ notices: list, html: view && { blocked: view.blocked, leftOut: view.leftOut } });
    },
    quiet: { cells: PART, notices: {} },
  },
  {
    id: 'xml-xslt-viewer',
    readers: ['src/mail/safe-html.js'],
    code: () => pageCode('xml-xslt-viewer', ['leftList', 'leftNotes']),
    say: (P, { view, notices = [] }) => P.leftNotes({ ...(view || viewOf('')), notices: [...(view ? view.notices : []), ...notices], truncated: notices.some((n) => n.code === 'output-truncated') }),
    quiet: {
      cells: { ...PART, picturesOverLimit: 'only pictures of a mail (cidMap) have that limit; this page gives safeHtml none' },
      notices: { 'pictures-over-limit': 'only pictures of a mail (cidMap) have that limit; this page gives safeHtml none' },
    },
  },
];

// ---------- the check ----------
const filled = (s) => typeof s === 'string' && s.length > 10 && !/\{\w+\}|undefined|NaN|\bnull\b|\(\?\)|as \?/.test(s);
/** The problems of one page, as sentences. more: codes and cells added to what is found (the cases below that must fail). */
export async function problems(page, { codes = [], cells = {}, left = [] } = {}) {
  const out = [], P = await page.code(), quiet = page.quiet;
  const found = new Map();
  for (const f of page.readers) for (const [c, fields] of codesOf(read(f), f)) found.set(c, new Set([...(found.get(c) || []), ...fields]));
  for (const c of codes) found.set(c, new Set(['n']));
  for (const [code, fields] of found) {
    if (quiet.notices[code]) continue;
    const n = { code, ...Object.fromEntries([...fields].map((k) => [k, NUMBERS.has(k) ? 7 : 'some words'])) };
    const said = page.say(P, { notices: [n] });
    if (!said.length) out.push(`${page.id}: the notice ${code} is made and not said`);
    else if (!said.every(filled)) out.push(`${page.id}: the notice ${code} is said without its value: ${said.find((s) => !filled(s))}`);
  }
  for (const c of Object.keys(quiet.notices)) if (!found.has(c)) out.push(`${page.id}: quiet about ${c}, which no reader makes`);
  const clean = page.say(P, { view: viewOf('<p>x</p>') });
  if (clean.length) out.push(`${page.id}: says something about HTML with nothing in it: ${clean[0]}`);
  const number = (said, n) => said.some((s) => filled(s) && new RegExp(`(^|\\D)${n}(\\D|$)`).test(s));
  const counts = { ...viewOf('').blocked, ...cells };
  for (const key of Object.keys(counts)) {
    if (quiet.cells[key]) continue;
    if (!CELLS[key]) { out.push(`${page.id}: safeHtml counts ${key}; give it a piece of HTML in CELLS and a sentence, or a reason to be quiet`); continue; }
    const v = viewOf(CELLS[key]);
    if (key === 'other' && v.blocked.other !== Object.values(v.leftOut).reduce((a, b) => a + b, 0)) out.push('blocked.other is not the sum of leftOut');
    if (!v.blocked[key]) out.push(`the HTML for ${key} in CELLS does not make it any more`);
    else if (key === 'deep' ? !page.say(P, { view: v }).some(filled) : !number(page.say(P, { view: v }), v.blocked[key])) out.push(`${page.id}: the count ${key} (${v.blocked[key]}) is not said: ${JSON.stringify(page.say(P, { view: v }))}`);
  }
  for (const kind of [...leftKinds(read('src/mail/safe-html.js')), ...left]) {
    if (!LEFT[kind]) { out.push(`${page.id}: safeHtml leaves out ${kind}; give it a piece of HTML in LEFT and a name in the page's list`); continue; }
    const v = viewOf(LEFT[kind]);
    if (!v.leftOut[kind]) out.push(`the HTML for ${kind} in LEFT does not make it any more`);
    else if (!page.say(P, { view: v }).some((s) => filled(s) && new RegExp(`[a-z)]: ${v.leftOut[kind]}\\b`).test(s))) out.push(`${page.id}: ${kind} left out and not named: ${JSON.stringify(page.say(P, { view: v }))}`);
  }
  for (const k of [...Object.keys(quiet.cells), ...Object.keys(CELLS)]) if (!(k in counts)) out.push(`${page.id}: ${k} is listed here and safeHtml does not count it`);
  return out;
}

if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  let pass = 0, fail = 0, codes = 0;
  const ok = (v, name, more = '') => { if (v) pass++; else { fail++; console.log(`FAIL ${name}${more ? '\n  ' + more : ''}`); } };
  for (const page of PAGES) {
    const p = await problems(page);
    ok(!p.length, `${page.id}: every notice and count is said, or has a reason`, p.join('\n  '));
    codes += new Set(page.readers.flatMap((f) => [...codesOf(read(f), f).keys()])).size;
    // the check itself: something new without a sentence is found, and so is a sentence taken out of the page
    const has = (list, re) => list.some((s) => re.test(s));
    ok(has(await problems(page, { codes: ['new-code'] }), /the notice new-code is made and not said/), `${page.id}: a new notice code fails`);
    ok(has(await problems(page, { cells: { newCount: 0 } }), /safeHtml counts newCount/), `${page.id}: a new count fails`);
    ok(has(await problems(page, { left: ['marquee'] }), /leaves out marquee/), `${page.id}: a new kind left out fails`);
    const mute = { ...page, code: page.code, say: (P, x) => page.say(P, x).filter((s) => !/plain text, because/.test(s)) };
    ok(has(await problems(mute), /the count links \(3\) is not said/), `${page.id}: a page without the sentence of a count fails`);
    const wrong = { ...page, quiet: { ...page.quiet, notices: { ...page.quiet.notices, 'gone-code': 'x' } } };
    ok(has(await problems(wrong), /quiet about gone-code/), `${page.id}: a reason for something that is gone fails`);
  }
  {
    const email = PAGES[0], P = await email.code(), NOTICE = { ...P.NOTICE };
    delete P.NOTICE['other-version'];
    const muted = email.say(P, { notices: [{ code: 'other-version', type: 'text/x-amp-html' }] });
    P.NOTICE['other-version'] = NOTICE['other-version'];
    ok(!muted.length && filled(email.say(P, { notices: [{ code: 'other-version', type: 'text/x-amp-html' }] })[0]), 'email-file-viewer: the sentence comes from the page\'s own table');
    ok(!filled(email.say(P, { notices: [{ code: 'headers-truncated', fields: 5 }] })[0]), 'a value that does not reach the page ({line}) is seen as missing');
    let threw = ''; try { codesOf('x.notice({ code: kind })'); } catch (e) { threw = e.message; }
    ok(/cannot read: kind/.test(threw), 'a code that is not written out is refused, not passed over');
    ok([...codesOf("notice({ code: a ? 'one' : 'two', part: id, n: f(1, 2) })")].map(([c, f]) => c + [...f]).join() === 'onepart,n,twopart,n', 'both codes of a choice are read, with their fields');
  }
  console.log(`counts-said: ${PAGES.length} pages, ${codes} notice codes, ${Object.keys(viewOf('').blocked).length} counts and ${Object.keys(LEFT).length} kinds each; ${pass} checks passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
