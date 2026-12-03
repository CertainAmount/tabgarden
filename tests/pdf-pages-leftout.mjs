// Node-only check of src/pdf-pages.js (no browser): an annotation that belongs to a page the user left out must not
// end up in the saved file, whatever on a kept page points at it (/IRT, a pop-up's /Parent, a field's /Kids) and
// whatever its own /P says. "Belongs to" = listed in that page's /Annots in the source file.
// Each annotation carries a tag in /Contents naming the source pages whose /Annots list it (TG-<case>-p1p3-x); a
// tag must be in the output (decompressed) exactly when one of those pages was kept. Page text "Secret page N" is
// checked the same way (hex, as pdf-lib writes Helvetica text). A control run with pdf-lib's copyPages alone shows
// that the check can see a leak.
// Run: node tests/pdf-pages-leftout.mjs   (PDF_LIB=<path to pdf-lib.esm.js> when node_modules is elsewhere)
// tests/e2e.cjs imports makeCase, CASES and check to run the same files through the tools in a browser.
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// annotation cases: 4 pages, page n has the text "Secret page n"; most cases are about page 3 being left out
export const CASES = {
  // the note has no /P, the reply on page 1 answers it
  'reply-no-p': ({ pg, annot, S }) => { const n = annot([2], { Subtype: 'Text', Contents: S('note') }); annot([0], { Subtype: 'Text', Contents: S('reply'), IRT: n, RT: 'R' }); },
  // the note's /P names page 1, but it is listed on page 3
  'reply-wrong-p': ({ pg, annot, S }) => { const n = annot([2], { Subtype: 'Text', Contents: S('note'), P: pg[0].ref }); annot([0], { Subtype: 'Text', Contents: S('reply'), IRT: n, RT: 'R' }); },
  // a pop-up on page 1 whose parent is a note on page 3 (no /P anywhere)
  'popup-parent': ({ annot, S }) => { const n = annot([2], { Subtype: 'Text', Contents: S('note') }); annot([0], { Subtype: 'Popup', Parent: n, Rect: [100, 100, 200, 200] }); },
  // two steps: reply on 1 -> reply on 2 -> note on 3
  'irt-chain': ({ annot, S }) => { const n = annot([2], { Subtype: 'Text', Contents: S('note') }); const r1 = annot([1], { Subtype: 'Text', Contents: S('r1'), IRT: n, RT: 'R' }); annot([0], { Subtype: 'Text', Contents: S('r2'), IRT: r1, RT: 'R' }); },
  // two steps through the left-out page: reply on 1 -> reply on 3 -> note on 4
  'irt-through': ({ annot, S }) => { const n = annot([3], { Subtype: 'Text', Contents: S('note') }); const r1 = annot([2], { Subtype: 'Text', Contents: S('r1'), IRT: n, RT: 'R' }); annot([0], { Subtype: 'Text', Contents: S('r2'), IRT: r1, RT: 'R' }); },
  // a field with widgets on pages 1 and 3, neither with /P
  'field-no-p': ({ d, ctx, annot, S, N }) => { const f = ctx.nextRef(); const w = [0, 2].map((i) => annot([i], { Subtype: 'Widget', Parent: f, Contents: S('w') })); ctx.assign(f, ctx.obj({ T: S('f', true), FT: 'Tx', Kids: w })); d.catalog.set(N('AcroForm'), ctx.obj({ Fields: [f] })); },
  // a field tree under one root; a widget on page 1 reaches the root through /Parent
  // and from there every branch through /Kids. What stays and goes with page 3 left out: f2 (widget on 3 only, its
  // /V) goes; f4 -> f5 (two levels, widget on 3) goes; f3 (widgets on 1 and 3) and the radio group g (one button
  // on each) stay with their values, minus the page-3 widget; h1 (no /Kids) and h2 (/Kids empty in the file) are
  // hidden fields no page lists, so nothing says they belong to page 3 and they stay with the tree. The AcroForm
  // (its /CO calculation order naming f2, /DR, XFA) is in the catalog, which is not copied: tag p0 = never in
  // any output. f3 has the name of the field in 'kept', so Merge puts two fields named f in one file.
  'field-tree': ({ d, ctx, annot, S, N, tg }) => {
    const [root, f1, f2, f3, f4, f5, g, h1, h2] = Array.from({ length: 9 }, () => ctx.nextRef());
    const w = (on, parent, extra = {}) => annot(on, { Subtype: 'Widget', Parent: parent, Contents: S('w'), ...extra });
    const w1 = w([0], f1), w2 = w([2], f2), wa = w([0], f3), wb = w([2], f3), w5 = w([2], f5), rA = w([0], g, { AS: N('A') }), rB = w([2], g, { AS: N('Off') });
    const V = (pages, what) => S(tg(pages, what), true);
    ctx.assign(f1, ctx.obj({ T: S('f1', true), FT: 'Tx', V: V('p1', 'v1'), Parent: root, Kids: [w1] }));
    ctx.assign(f2, ctx.obj({ T: S('f2', true), FT: 'Tx', V: V('p3', 'v2'), Parent: root, Kids: [w2] }));
    ctx.assign(f3, ctx.obj({ T: S('f', true), FT: 'Tx', V: V('p1p3', 'v3'), Parent: root, Kids: [wa, wb] }));
    ctx.assign(f4, ctx.obj({ T: S('f4', true), TU: V('p3', 'tu4'), Parent: root, Kids: [f5] }));
    ctx.assign(f5, ctx.obj({ T: S('f5', true), FT: 'Tx', V: V('p3', 'v5'), Parent: f4, Kids: [w5] }));
    ctx.assign(g, ctx.obj({ T: S('g', true), FT: 'Btn', Ff: 49152, V: N('A'), TU: V('p1p3', 'radio'), Parent: root, Kids: [rA, rB] }));
    ctx.assign(h1, ctx.obj({ T: S('h1', true), FT: 'Tx', V: V('p1p3', 'hidden'), Parent: root }));
    ctx.assign(h2, ctx.obj({ T: S('h2', true), FT: 'Tx', V: V('p1p3', 'emptykids'), Parent: root, Kids: [] }));
    ctx.assign(root, ctx.obj({ T: S('root', true), Kids: [f1, f2, f3, f4, g, h1, h2] }));
    const xfa = ctx.register(ctx.stream(`<xdp><f2>${tg('p0', 'xfa')}</f2></xdp>`));
    d.catalog.set(N('AcroForm'), ctx.obj({ Fields: [root], CO: [f2, f1], DR: ctx.obj({ Font: ctx.obj({}), Note: V('p0', 'dr') }), XFA: xfa }));
  },
  // a widget that no page lists but whose /P names page 3, alone in f2 (Kids [w2]): when page 3 is left out it is
  // unhooked from f2, and f2, with no widget left, goes from the tree with its value. f3 (widget on page 3) brings
  // the root along when page 3 is kept, and with it f2.
  'field-unlisted': ({ d, pg, ctx, annot, S, N, tg }) => {
    const [root, f1, f2, f3] = Array.from({ length: 4 }, () => ctx.nextRef());
    const w1 = annot([0], { Subtype: 'Widget', Parent: f1, Contents: S('w') }), w3 = annot([2], { Subtype: 'Widget', Parent: f3, Contents: S('w') });
    const w2 = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', Rect: [10, 10, 100, 50], P: pg[2].ref, Parent: f2, Contents: S(tg('p3', 'unlisted'), true) }));
    ctx.assign(f1, ctx.obj({ T: S('f1', true), FT: 'Tx', V: S(tg('p1', 'v1'), true), Parent: root, Kids: [w1] }));
    ctx.assign(f2, ctx.obj({ T: S('f2', true), V: S(tg('p3', 'v2'), true), Parent: root, Kids: [w2] }));
    ctx.assign(f3, ctx.obj({ T: S('f3', true), FT: 'Tx', Parent: root, Kids: [w3] }));
    ctx.assign(root, ctx.obj({ T: S('root', true), Kids: [f1, f2, f3] }));
    d.catalog.set(N('AcroForm'), ctx.obj({ Fields: [root] }));
  },
  // buttons of one field on pages 1 and 3. The value names the
  // on state of the button that is on; tags in the state names and export values (/Opt) say whose they are.
  // r1: the page-3 button is on -> without page 3 the value is /Off and /Opt has the page-1 entry only.
  // r2: the page-1 button is on -> without page 3 the value stays (no over-deletion); without page 1 it is /Off.
  // c1: a check box group (same name, no radio flag), the page-3 box ticked; also /DV. ch: a list box shown on
  // pages 1 and 3 whose /Opt (the field's choices, as many as its widgets) and value stay whatever is kept.
  'buttons': ({ d, ctx, annot, S, N, tg }) => {
    const [r1, r2, c1, ch] = Array.from({ length: 4 }, () => ctx.nextRef());
    const xo = () => ctx.register(ctx.stream('q Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 10, 10] }));
    const btn = (on, parent, st, as) => annot(on, { Subtype: 'Widget', Parent: parent, Contents: S('w'), AS: N(as ? st : 'Off'), AP: ctx.obj({ N: ctx.obj({ [st]: xo(), Off: xo() }) }) });
    const group = (ref, ff, onPage) => { // onPage: which button (1 or 3) is on
      const s1 = tg('p1', 'on'), s3 = tg('p3', 'on');
      const kids = [btn([0], ref, s1, onPage === 1), btn([2], ref, s3, onPage === 3)];
      ctx.assign(ref, ctx.obj({ T: S(`b${ff}${onPage}`, true), FT: 'Btn', Ff: ff, V: N(onPage === 1 ? s1 : s3), DV: N(onPage === 1 ? s1 : s3), Opt: [S(tg('p1', 'exp'), true), S(tg('p3', 'exp'), true)], Kids: kids }));
    };
    group(r1, 49152, 3); group(r2, 49152, 1); group(c1, 0, 3);
    const lw = [0, 2].map((i) => annot([i], { Subtype: 'Widget', Parent: ch, Contents: S('w') }));
    ctx.assign(ch, ctx.obj({ T: S('ch', true), FT: 'Ch', V: S(tg('p1p3', 'chv'), true), Opt: [S(tg('p1p3', 'cha'), true), S(tg('p1p3', 'chb'), true)], Kids: lw }));
    d.catalog.set(N('AcroForm'), ctx.obj({ Fields: [r1, r2, c1, ch] }));
  },
  // radio buttons on pages 1, 3 and 4 whose state names are positions in /Opt ("0", "1", "2"), the page-4 one on:
  // without page 3 they are renumbered so each kept button's state is still its own /Opt entry, and the value follows
  'buttons-index': ({ d, ctx, annot, S, N, tg }) => {
    const g = ctx.nextRef();
    const xo = () => ctx.register(ctx.stream('q Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 10, 10] }));
    const kids = [0, 2, 3].map((p, i) => annot([p], { Subtype: 'Widget', Parent: g, Contents: S('w'), AS: N(i === 2 ? '2' : 'Off'), AP: ctx.obj({ N: ctx.obj({ [String(i)]: xo(), Off: xo() }), D: ctx.obj({ [String(i)]: xo(), Off: xo() }) }) }));
    ctx.assign(g, ctx.obj({ T: S('gi', true), FT: 'Btn', Ff: 49152, V: N('2'), Opt: ['p1', 'p3', 'p4'].map((p) => S(tg(p, 'exp'), true)), Kids: kids }));
    // gm: /Opt has 3 entries for 2 buttons (pages 1 and 3), so which entry is whose is unknown: with a button cut,
    // /Opt goes (its entries are not tagged, so the tag check does not ask for them)
    const gm = ctx.nextRef();
    const mk = [0, 2].map((p, i) => annot([p], { Subtype: 'Widget', Parent: gm, Contents: S('w'), AS: N('Off'), AP: ctx.obj({ N: ctx.obj({ [String(i)]: xo(), Off: xo() }) }) }));
    ctx.assign(gm, ctx.obj({ T: S('gm', true), FT: 'Btn', Ff: 49152, V: N('Off'), Opt: [S('a', true), S('b', true), S('c', true)], Kids: mk }));
    d.catalog.set(N('AcroForm'), ctx.obj({ Fields: [g, gm] }));
  },
  // radio buttons on pages 1, 3 and 4 whose state names are
  // positions in /Opt, with the page-3 one on. Without page 3 the page-4 button is renumbered 2 -> 1, so a value
  // /1 left as it was would turn the left-out button's choice into the page-4 button's. gd: the same with the page-1
  // button on (its value must stay). gs: pages 1, 3, 4, the kept page-3 and page-4 buttons share one /N dictionary,
  // page 1 is the default (/DV) and page 4 is on. gh: the value is inherited from a parent field and names the
  // page-3 button's state. cb: a check box group whose boxes all use the state name /Yes, the page-3 box ticked.
  'buttons-gap': ({ d, ctx, annot, S, N, tg }) => {
    const xo = () => ctx.register(ctx.stream('q Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 10, 10] }));
    const ap = (st) => ctx.obj({ N: ctx.obj({ [st]: xo(), Off: xo() }), D: ctx.obj({ [st]: xo(), Off: xo() }) });
    const btn = (p, parent, st, on, apd) => annot([p], { Subtype: 'Widget', Parent: parent, Contents: S('w'), AS: N(on ? st : 'Off'), AP: apd || ap(st) });
    const opt = (pages) => pages.map((p) => S(tg(`p${p + 1}`, 'exp'), true));
    const [g, gd, gs, gh, hroot, cb] = Array.from({ length: 6 }, () => ctx.nextRef());
    ctx.assign(g, ctx.obj({ T: S('gp', true), FT: 'Btn', Ff: 49152, V: N('1'), DV: N('1'), Opt: opt([0, 2, 3]), Kids: [0, 2, 3].map((p, i) => btn(p, g, String(i), i === 1)) }));
    ctx.assign(gd, ctx.obj({ T: S('gd', true), FT: 'Btn', Ff: 49152, V: N('0'), Opt: opt([0, 2, 3]), Kids: [0, 2, 3].map((p, i) => btn(p, gd, String(i), i === 0)) }));
    const sh = ctx.obj({ N: ctx.obj({ 1: xo(), 2: xo(), Off: xo() }) });
    ctx.assign(gs, ctx.obj({ T: S('gs', true), FT: 'Btn', Ff: 49152, V: N('2'), DV: N('0'), Opt: [S('a', true), S('b', true), S('c', true)], Kids: [btn(0, gs, '0', false), btn(2, gs, '1', false, sh), btn(3, gs, '2', true, sh)] }));
    const s1 = tg('p1', 'on'), s3 = tg('p3', 'on');
    ctx.assign(gh, ctx.obj({ T: S('gh', true), FT: 'Btn', Ff: 49152, Parent: hroot, Kids: [btn(0, gh, s1, false), btn(2, gh, s3, true)] }));
    ctx.assign(hroot, ctx.obj({ T: S('hroot', true), V: N(s3), Kids: [gh] }));
    ctx.assign(cb, ctx.obj({ T: S('cb', true), FT: 'Btn', V: N('Yes'), Kids: [0, 2].map((p) => btn(p, cb, 'Yes', p === 2)) }));
    d.catalog.set(N('AcroForm'), ctx.obj({ Fields: [g, gd, gs, hroot, cb] }));
  },
  // a broken field tree (w.mjs loop): f1 and f2 are each other's /Parent and /Kids; f1's widget is on page 1, f2's
  // on page 3. Each field goes with its own widget's page.
  'field-loop': ({ d, ctx, annot, S, N, tg }) => {
    const [f1, f2] = [ctx.nextRef(), ctx.nextRef()];
    const w1 = annot([0], { Subtype: 'Widget', Parent: f1, Contents: S('w') }), w2 = annot([2], { Subtype: 'Widget', Parent: f2, Contents: S('w') });
    ctx.assign(f1, ctx.obj({ T: S('f1', true), V: S(tg('p1', 'v1'), true), Parent: f2, Kids: [w1, f2] }));
    ctx.assign(f2, ctx.obj({ T: S('f2', true), V: S(tg('p3', 'v2'), true), Parent: f1, Kids: [w2, f1] }));
    d.catalog.set(N('AcroForm'), ctx.obj({ Fields: [f1] }));
  },
  // what must stay: links between kept pages, a reply to a note on a kept page, a field on two kept pages, an
  // annotation listed on both page 1 and page 3, a note on 1 with a pop-up listed on page 3
  'kept': ({ d, pg, ctx, annot, S, N }) => {
    const n2 = annot([1], { Subtype: 'Text', Contents: S('note') }); annot([0], { Subtype: 'Text', Contents: S('reply'), IRT: n2, RT: 'R' });
    annot([0], { Subtype: 'Link', Contents: S('x-link12-x', true), Dest: [pg[1].ref, N('Fit')] }); annot([1], { Subtype: 'Link', Contents: S('x-link24-x', true), Dest: [pg[3].ref, N('Fit')] });
    const f = ctx.nextRef(); const w = [0, 1].map((i) => annot([i], { Subtype: 'Widget', Parent: f, Contents: S('w') })); ctx.assign(f, ctx.obj({ T: S('f', true), FT: 'Tx', Kids: w })); d.catalog.set(N('AcroForm'), ctx.obj({ Fields: [f] }));
    annot([0, 2], { Subtype: 'Square', Contents: S('shared') });
    const pop = ctx.nextRef(); const n1 = annot([0], { Subtype: 'Text', Contents: S('withpopup'), Popup: pop }); ctx.assign(pop, ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [0, 0, 50, 50], Parent: n1 })); pg[2].node.Annots().push(pop);
  },
};
// build one case; returns the saved bytes (no object streams, as in the file that showed the fault)
export async function makeCase(PL, name) {
  const { PDFDocument, PDFName, PDFString, StandardFonts } = PL;
  const d = await PDFDocument.create(); const font = await d.embedFont(StandardFonts.Helvetica);
  const pg = [0, 1, 2, 3].map((i) => { const p = d.addPage([300 + i * 10, 400]); p.drawText(`Secret page ${i + 1}`, { x: 30, y: 300, size: 24, font }); return p; });
  const ctx = d.context; let k = 0;
  let cur = []; // page indices of the annotation being built, for its tag
  // a tag names the pages of the annotation it is put in, so it is built inside annot() (a function until then)
  const S = (what, plain) => (plain ? PDFString.of(what) : () => PDFString.of(`TG-${name}-${cur.map((i) => 'p' + (i + 1)).join('')}-${what}-${k++}`));
  const annot = (on, o) => {
    cur = on; const r = ctx.register(ctx.obj({ Type: 'Annot', Rect: [10, 10, 100, 50], Border: [0, 0, 0], ...Object.fromEntries(Object.entries(o).map(([key, v]) => [key, typeof v === 'function' ? v() : v])) }));
    for (const i of on) { const an = pg[i].node.Annots(); if (an) an.push(r); else pg[i].node.set(PDFName.of('Annots'), ctx.obj([r])); }
    return r;
  };
  // a tag for a field (not an annotation): its pages written out, 'p1p3'; 'p0' = in no output at all
  const tg = (pages, what) => `TG-${name}-${pages}-${what}-${k++}`;
  CASES[name]({ d, pg, ctx, annot, S, N: (n) => PDFName.of(n), tg });
  return d.save({ useObjectStreams: false });
}

// everything a reader could find in the file: the bytes as they are plus every Flate stream inflated
export function textOf(buf) {
  const raw = Buffer.from(buf).toString('latin1'); let all = raw;
  const re = /stream\r?\n/g; let m;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length, end = raw.indexOf('endstream', start);
    if (end < 0) break;
    try { all += '\n' + zlib.inflateSync(Buffer.from(raw.slice(start, end), 'latin1'), { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString('latin1'); } catch { /* not Flate */ }
  }
  return all;
}
const hex = (s) => Buffer.from(s, 'latin1').toString('hex');
const found = (all, s) => all.includes(s) || all.toUpperCase().includes(hex(s).toUpperCase());
// tags (and page texts) in the output, as { tag: pages[] }
export function tagsIn(all, name) {
  return [...new Set([...all.matchAll(new RegExp(`TG-${name}-((?:p\\d)+)-[a-z0-9]+-\\d+`, 'g'))].map((x) => x[0]))];
}
// which tags of the source must be in an output that kept `kept` (1-based source page numbers)
export function check(srcBuf, outBuf, name, kept) {
  const src = textOf(srcBuf), out = textOf(outBuf), bad = [];
  for (const t of tagsIn(src, name)) {
    const pages = [...t.slice(`TG-${name}-`.length).split('-')[0].matchAll(/p(\d)/g)].map((x) => +x[1]);
    const want = pages.some((p) => kept.includes(p));
    if (found(out, t) !== want) bad.push(`${want ? 'missing' : 'LEFT IN'} ${t}`);
  }
  for (let p = 1; p <= 4; p++) if (found(out, `Secret page ${p}`) !== kept.includes(p)) bad.push(`${kept.includes(p) ? 'missing' : 'LEFT IN'} text of page ${p}`);
  return bad;
}

// which radio buttons / check boxes are on, by the widget's /Contents tag. On = the field's value (own or inherited)
// is not /Off, is one of the widget's state names, and is the widget's /AS, or no button of the field has it as
// /AS (a value written without /AS). Compared between source and output (review 2026-11-29 round 3: a value checked
// only after renumbering is always "a state of a kept button"; the question is whether the same button is on).
const inhOf = (PDFDict, N, o, key) => { for (let x = o, n = 0; x instanceof PDFDict && n < 50; n++, x = x.lookup(N('Parent'))) { const v = x.get(N(key)); if (v) return v; } return undefined; };
export function buttonsOn(PL, doc) {
  const { PDFDict, PDFArray, PDFName } = PL, N = (n) => PDFName.of(n), inh = (o, key) => inhOf(PDFDict, N, o, key);
  const res = new Map();
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFDict) || inh(o, 'FT') !== N('Btn') || !(o.lookup(N('Kids')) instanceof PDFArray)) continue;
    const ff = inh(o, 'Ff'); if (ff && ff.asNumber() & (1 << 16)) continue;
    const ws = o.lookup(N('Kids')).asArray().map((r) => doc.context.lookup(r)).filter((w) => w instanceof PDFDict && !w.get(N('T')));
    if (!ws.length) continue;
    const v = inh(o, 'V'), t = v && v !== N('Off') && typeof v.decodeText === 'function' ? v.decodeText() : null;
    const st = (w) => { const s = new Set(); const ap = w.lookup(N('AP')); if (ap instanceof PDFDict) for (const k of ['N', 'D']) { const sub = ap.lookup(N(k)); if (sub instanceof PDFDict) for (const [n] of sub.entries()) s.add(n.decodeText()); } const as = w.get(N('AS')); if (as) s.add(as.decodeText()); s.delete('Off'); return s; };
    const anyAs = ws.some((w) => w.get(N('AS')) && w.get(N('AS')).decodeText() === t);
    for (const w of ws) { const c = w.lookup(N('Contents')); if (c) res.set(c.decodeText(), !!t && st(w).has(t) && (!anyAs || w.get(N('AS'))?.decodeText() === t)); }
  }
  return res;
}
// buttons of the source file (by /Contents tag) that are in the output but on where they were off, or the other way
export async function buttonsMoved(PL, srcBuf, outBuf) {
  const a = buttonsOn(PL, await PL.PDFDocument.load(srcBuf)), b = buttonsOn(PL, await PL.PDFDocument.load(outBuf));
  return [...b].filter(([c, on]) => a.has(c) && a.get(c) !== on).map(([c, on]) => `button ${c} is ${on ? 'on' : 'off'}, in the source ${on ? 'off' : 'on'}`);
}

// ---- run directly ----
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const assert = (await import('node:assert')).default;
  const libPath = process.env.PDF_LIB || path.join(HERE, '..', 'node_modules/pdf-lib/dist/pdf-lib.esm.js');
  const PL = await import(pathToFileURL(libPath).href);
  const { copyPagesClean, dropUnreachable } = await import(pathToFileURL(path.join(HERE, '..', 'src/pdf-pages.js')).href);
  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef } = PL;
  const N = (n) => PDFName.of(n);
  // the tools' steps: create, copyPagesClean, addPage, dropUnreachable, save() (object streams on, as in the tools)
  const run = async (srcs, plain) => {
    const out = await PDFDocument.create();
    for (const [buf, idx] of srcs) {
      const src = await PDFDocument.load(buf);
      const ps = plain ? await out.copyPages(src, idx ?? src.getPageIndices()) : await copyPagesClean(PL, src, out, idx ?? src.getPageIndices());
      ps.forEach((p) => out.addPage(p));
    }
    if (!plain) dropUnreachable(PL, out);
    return out.save();
  };
  // the modes: Organize without page 3, Split page 1, Split each page, Merge (all pages of the file twice)
  const modes = [['organize', [0, 1, 3]], ['split-1', [0]], ['each-1', [0]], ['each-2', [1]], ['each-3', [2]], ['each-4', [3]]];
  let fails = 0, leaksCtl = 0; const lines = [];
  const annotsOf = (d, i) => { const an = d.getPages()[i].node.Annots(); return an ? an.asArray().map((r) => ({ r, a: d.context.lookup(r) })) : []; };
  const contents = (a) => { const c = a.lookup(N('Contents')); return c ? c.decodeText() : ''; };
  const byTag = (d, i, part) => annotsOf(d, i).find(({ a }) => contents(a).includes(`-${part}-`));
  for (const name of Object.keys(CASES)) {
    const srcBuf = await makeCase(PL, name);
    const onSrc = buttonsOn(PL, await PDFDocument.load(srcBuf));
    for (const [mode, idx] of modes) {
      const kept = idx.map((i) => i + 1);
      const ctl = check(srcBuf, await run([[srcBuf, idx]], true), name, kept);
      const outBuf = await run([[srcBuf, idx]]);
      const bad = check(srcBuf, outBuf, name, kept);
      // structure of what stays
      const d = await PDFDocument.load(outBuf);
      try {
        assert.equal(d.getPageCount(), idx.length);
        let objs = 0; for (const [, o] of d.context.enumerateIndirectObjects()) if (o instanceof PDFDict && o.get(N('Type')) === N('Page')) objs++;
        assert.equal(objs, idx.length, 'page objects');
        const onPages = new Set(); d.getPages().forEach((p, i) => annotsOf(d, i).forEach(({ r }) => onPages.add(r.toString())));
        // every /IRT, /Parent of a pop-up, /Popup, /Kids entry left in the file points at an annotation on a page
        for (const [, o] of d.context.enumerateIndirectObjects()) {
          if (!(o instanceof PDFDict)) continue;
          for (const key of ['IRT', 'Popup']) { const v = o.get(N(key)); if (v) assert.ok(v instanceof PDFRef && onPages.has(v.toString()), `${key} to an annotation on a kept page`); }
          if (o.get(N('Subtype')) === N('Popup')) assert.ok(o.get(N('Parent')) instanceof PDFRef && onPages.has(o.get(N('Parent')).toString()), 'pop-up has its parent');
          if (!o.get(N('IRT'))) assert.ok(!o.get(N('RT')), '/RT only with /IRT');
          const kids = o.lookup(N('Kids'));
          if (kids instanceof PDFArray && o.get(N('FT'))) for (const r of kids.asArray()) assert.ok(onPages.has(r.toString()), 'field widget on a kept page');
        }
        if (name === 'kept' && mode === 'organize') {
          const pr = d.getPages().map((p) => p.ref.toString());
          const note = byTag(d, 1, 'note'), reply = byTag(d, 0, 'reply');
          assert.equal(reply.a.get(N('IRT')).toString(), note.r.toString(), 'reply between kept pages still answers its note');
          assert.equal(byTag(d, 0, 'link12').a.lookup(N('Dest')).get(0).toString(), pr[1], 'link 1->2 points at the new page 2');
          assert.equal(byTag(d, 1, 'link24').a.lookup(N('Dest')).get(0).toString(), pr[2], 'link 2->4 points at the new page 4 (now 3rd)');
          const w = annotsOf(d, 0).find(({ a }) => a.get(N('Subtype')) === N('Widget')).a;
          assert.equal(w.lookup(N('Parent')).lookup(N('Kids')).size(), 2, 'field on kept pages keeps both widgets');
          assert.ok(byTag(d, 0, 'shared'), 'annotation listed on pages 1 and 3 stays on page 1');
          assert.ok(!byTag(d, 0, 'withpopup').a.get(N('Popup')), 'pop-up listed on the left-out page is cut from its note');
        }
        if (['reply-no-p', 'reply-wrong-p'].includes(name) && idx.includes(0)) {
          const r = byTag(d, 0, 'reply'); assert.ok(r, 'the reply stays on page 1'); assert.ok(!r.a.get(N('IRT')) && !r.a.get(N('RT')), 'its cut /IRT and /RT are removed');
        }
        if (name === 'popup-parent' && idx.includes(0)) assert.ok(!annotsOf(d, 0).some(({ a }) => a.get(N('Subtype')) === N('Popup')), 'pop-up of a left-out note is removed');
        if (name === 'field-tree') { // the tree that stays: no field emptied by the cut; with page 1, the root keeps f1 f3 g h1 h2
          const fields = new Map(); for (const [, o] of d.context.enumerateIndirectObjects()) if (o instanceof PDFDict && o.get(N('T')) && o.get(N('Subtype')) !== N('Widget')) fields.set(o.lookup(N('T')).decodeText(), o);
          for (const [t, o] of fields) { const k = o.lookup(N('Kids')); if (k instanceof PDFArray && !k.size()) assert.equal(t, 'h2', `field ${t} left with empty /Kids`); }
          assert.ok(!fields.has('f2') && !fields.has('f4') && !fields.has('f5') || idx.includes(2), 'fields of page 3 go with it');
          if (idx.includes(0)) {
            assert.deepEqual(fields.get('root').lookup(N('Kids')).asArray().map((r) => d.context.lookup(r).lookup(N('T')).decodeText()), idx.includes(2) ? ['f1', 'f2', 'f', 'f4', 'g', 'h1', 'h2'] : ['f1', 'f', 'g', 'h1', 'h2'], 'root keeps its other fields');
            if (!idx.includes(2)) for (const t of ['f', 'g']) assert.equal(fields.get(t).lookup(N('Kids')).size(), 1, `${t} keeps its page-1 widget only`);
          }
          // changed 2026-11-29 (review round 3): the value is the on button's state name, so it stays only with that
          // button (page 1, /AS /A); a file with page 3 and not page 1 gets /Off. Before, this only checked that the
          // value stayed when page 1 was kept, which a leaking value passed too.
          if (fields.has('g')) assert.equal(fields.get('g').get(N('V')), N(idx.includes(0) ? 'A' : 'Off'), 'radio group value: /A with its button on page 1, else /Off');
          assert.ok(!d.catalog.get(N('AcroForm')), 'AcroForm (with /CO, /DR, XFA) is not copied');
        }
        { // every radio button / check box field left in the file: /Opt has one entry per button, each the entry of
          // that button's page; the value is /Off or a state of a button still in the file
          const srcPage = new Map(); d.getPages().forEach((p, i) => annotsOf(d, i).forEach(({ r }) => srcPage.set(r.toString(), idx[i] + 1)));
          const states = (w) => { const s = []; const ap = w.lookup(N('AP')); if (ap) for (const k of ['N', 'D']) { const sub = ap.lookup(N(k)); if (sub instanceof PDFDict) for (const [n] of sub.entries()) if (n.decodeText() !== 'Off') s.push(n.decodeText()); } const as = w.get(N('AS')); if (as && as !== N('Off')) s.push(as.decodeText()); return s; }; // a button with no /AP shows its /AS
          for (const [, o] of d.context.enumerateIndirectObjects()) {
            if (!(o instanceof PDFDict) || o.get(N('FT')) !== N('Btn') || !(o.lookup(N('Kids')) instanceof PDFArray)) continue;
            const kids = o.lookup(N('Kids')).asArray(), ws = kids.map((r) => d.context.lookup(r)), opt = o.lookup(N('Opt'));
            const t = o.lookup(N('T')).decodeText();
            if (t === 'gm') { assert.equal(!!opt, kids.length === 2, 'gm: /Opt that does not match /Kids stays only with every button'); continue; }
            if (opt instanceof PDFArray) {
              assert.equal(opt.size(), kids.length, `${t}: /Opt one entry per button`);
              kids.forEach((r, i) => { const m = /-p(\d)-exp-/.exec(opt.lookup(i).decodeText()); if (m) assert.equal(+m[1], srcPage.get(r.toString()), `${t}: /Opt[${i}] is the entry of that button's page`); });
            }
            for (const key of ['V', 'DV']) { const v = o.get(N(key)); if (v && v !== N('Off')) assert.ok(ws.some((w) => states(w).includes(v.decodeText())), `${t}: /${key} is a state of a button in the file`); }
            if (t === 'gi') { // positions in /Opt: each button's state is its own position, the value follows the page-4 button
              ws.forEach((w, i) => { for (const s of states(w)) assert.equal(s, String(i), `gi: button ${i} state`); assert.ok([String(i), 'Off'].includes(w.get(N('AS')).decodeText()), `gi: button ${i} /AS`); });
              const at4 = kids.findIndex((r) => srcPage.get(r.toString()) === 4);
              assert.equal(o.get(N('V')).decodeText(), at4 < 0 ? 'Off' : String(at4), 'gi: value is the page-4 button');
            }
          }
          if (name === 'buttons') {
            const f = new Map(); for (const [, o] of d.context.enumerateIndirectObjects()) if (o instanceof PDFDict && o.get(N('T'))) f.set(o.lookup(N('T')).decodeText(), o);
            const p1 = idx.includes(0), p3 = idx.includes(2), onOf = (o, key, p) => o.get(N(key)).decodeText().includes(`-p${p}-on-`);
            for (const [t, on] of [['b491523', 3], ['b491521', 1], ['b03', 3]]) {
              if (!f.has(t)) { assert.ok(!p1 && !p3, `${t} is in a file with page 1 or 3`); continue; }
              const want = on === 1 ? p1 : p3;
              for (const key of ['V', 'DV']) assert.ok(want ? onOf(f.get(t), key, on) : f.get(t).get(N(key)) === N('Off'), `${t}: /${key} ${want ? 'stays' : 'is /Off'}`);
            }
            if (p1 || p3) {
              assert.equal(f.get('ch').lookup(N('Opt')).size(), 2, 'list box keeps all its choices');
              assert.ok(f.get('ch').lookup(N('V')), 'list box keeps its value');
            }
          }
        }
        for (const [c, on] of buttonsOn(PL, d)) assert.equal(on, onSrc.get(c), `button ${c} is ${onSrc.get(c) ? 'on' : 'off'} as in the source file, not ${on ? 'on' : 'off'} (the value did not move to another button)`);
        if (name === 'buttons-gap') { // what is on in the source stays on: nothing over-deleted
          for (const [c, on] of onSrc) if (on && idx.includes(+/-p(\d)-w-/.exec(c)[1] - 1)) assert.ok(buttonsOn(PL, d).get(c), `button ${c} stays on`);
        }
        if (name === 'irt-chain' && mode === 'organize') assert.equal(byTag(d, 0, 'r2').a.get(N('IRT')).toString(), byTag(d, 1, 'r1').r.toString(), 'r2 still answers r1');
      } catch (e) { bad.push('structure: ' + e.message); }
      if (ctl.some((x) => x.startsWith('LEFT IN'))) leaksCtl++;
      if (bad.length) fails++;
      lines.push(`${name.padEnd(14)} ${mode.padEnd(9)} control ${ctl.filter((x) => x.startsWith('LEFT IN')).length ? 'LEAK' : 'ok  '} | copyPagesClean ${bad.length ? 'FAIL ' + bad.join('; ') : 'ok'}`);
    }
    { // Merge: every page of this file and of a second one; everything stays, replies keep their notes
      const other = await makeCase(PL, 'kept');
      const outBuf = await run([[srcBuf], [other]]);
      const bad = [...check(srcBuf, outBuf, name, [1, 2, 3, 4]), ...check(other, outBuf, 'kept', [1, 2, 3, 4])];
      bad.push(...await buttonsMoved(PL, srcBuf, outBuf));
      const d = await PDFDocument.load(outBuf);
      if (d.getPageCount() !== 8) bad.push('pages ' + d.getPageCount());
      if (name.startsWith('reply')) { const r = byTag(d, 0, 'reply'), n = byTag(d, 2, 'note'); if (!r || !n || r.a.get(N('IRT'))?.toString() !== n.r.toString()) bad.push('merge: reply lost its note'); }
      if (bad.length) fails++;
      lines.push(`${name.padEnd(14)} merge     control -    | copyPagesClean ${bad.length ? 'FAIL ' + bad.join('; ') : 'ok'}`);
    }
  }
  { // the source is put back as it was, also when something throws part way (review 2026-11-29 round 3, t6.mjs: the
    // k-th context.lookup throws; compared as sorted lines, since restored dictionaries can list keys in another order)
    const save = (doc) => doc.save({ useObjectStreams: false, updateMetadata: false });
    const canon = (b) => Buffer.from(b).toString('latin1').split(/\r?\n/).sort().join('\n');
    let thrown = 0, notRestored = 0;
    for (const name of ['buttons-gap', 'buttons-index', 'field-tree', 'kept']) {
      const src = await PDFDocument.load(await makeCase(PL, name), { updateMetadata: false });
      const before = canon(await save(src));
      const orig = src.context.lookup.bind(src.context);
      for (let k = 0; k < 400; k++) { // k = 0: no throw
        let n = 0;
        if (k) src.context.lookup = (...a) => { if (++n === k) throw new Error('injected'); return orig(...a); };
        try { await copyPagesClean(PL, src, await PDFDocument.create({ updateMetadata: false }), [0, 1, 3]); } catch { thrown++; }
        src.context.lookup = orig;
        if (canon(await save(src)) !== before) { notRestored++; lines.push(`${name.padEnd(14)} restore   source not put back after lookup #${k} threw`); }
      }
    }
    if (notRestored) fails++;
    if (!thrown) { fails++; lines.push('restore: no injected throw reached copyPagesClean'); }
    lines.push(`restore: ${notRestored ? 'source NOT put back in some runs' : 'source put back in every run'} (${thrown} runs threw part way, ${notRestored} not put back)`);
  }
  { // a radio group's (and a check box pair's) value in each form a file may hold it: the name /Small, the text strings (Small) and (/Small)
    // (the slash some writers put in), and (/Small) as UTF-16 hex. Widgets on pages 1 (state Small, on) and 2 (Large).
    // Keeping page 1: the value is unchanged (it was /Off for the text with a slash: review 2026-12-03); keeping page 2:
    // /Off, and copied.cleared names the field. Read back by a second reader too, PDF.js getFieldObjects (an AcroForm
    // that lists the field is put in a copy of the result for it: the tools do not copy /AcroForm).
    const { PDFString, PDFHexString } = PL;
    const pdfjs = await import(pathToFileURL(path.join(HERE, '..', 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href);
    const make = async (V, Ff) => {
      const d = await PDFDocument.create(), ctx = d.context, pg = [d.addPage([200, 200]), d.addPage([200, 200])];
      const xo = () => ctx.register(ctx.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 10, 10] }));
      const g = ctx.nextRef();
      const w = (p, st, on) => { const r = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [10, 10, 20, 20], Parent: g, P: p.ref, AS: N(on ? st : 'Off'), AP: ctx.obj({ N: ctx.obj({ [st]: xo(), Off: xo() }) }) })); p.node.set(N('Annots'), ctx.obj([r])); return r; };
      const kids = [w(pg[0], 'Small', true), w(pg[1], 'Large', false)];
      ctx.assign(g, ctx.obj({ T: PDFString.of('size'), FT: 'Btn', Ff, V, Kids: kids }));
      d.catalog.set(N('AcroForm'), ctx.obj({ Fields: [g] }));
      return d.save({ useObjectStreams: false });
    };
    const fieldOf = (d) => { for (const [r, o] of d.context.enumerateIndirectObjects()) if (o instanceof PDFDict && o.get(N('FT')) === N('Btn')) return [r, o]; return [null, null]; };
    const viaPdfjs = async (bytes) => { // the value PDF.js reads with each button: { Small: …, Large: … }
      const d = await PDFDocument.load(bytes, { updateMetadata: false });
      const [r] = fieldOf(d);
      if (r && !d.catalog.get(N('AcroForm'))) d.catalog.set(N('AcroForm'), d.context.obj({ Fields: [r] }));
      const doc = await pdfjs.getDocument({ data: await d.save({ useObjectStreams: false }), verbosity: 0 }).promise;
      try { const f = await doc.getFieldObjects(); return Object.fromEntries(((f && f.size) || []).filter((x) => x.exportValues !== undefined).map((x) => [x.exportValues, String(x.value)])); } finally { await doc.destroy(); }
    };
    const forms = [['name', N('Small')], ['text', PDFString.of('Small')], ['text-slash', PDFString.of('/Small')], ['hex-slash', PDFHexString.fromText('/Small')]];
    for (const [kind, Ff] of [['radio', 49152], ['check box', 0]]) for (const [form, V] of forms) {
      const srcBuf = await make(V, Ff), bad = [];
      const before = await viaPdfjs(srcBuf);
      for (const idx of [[0], [1]]) {
        const src = await PDFDocument.load(srcBuf, { updateMetadata: false }), out = await PDFDocument.create();
        const ps = await copyPagesClean(PL, src, out, idx);
        ps.forEach((p) => out.addPage(p)); dropUnreachable(PL, out);
        const bytes = await out.save();
        const [, f] = fieldOf(await PDFDocument.load(bytes));
        const v = f && f.get(N('V')), after = await viaPdfjs(bytes);
        if (idx[0] === 0) {
          if (!v || v.toString() !== V.toString()) bad.push(`keep p1: /V ${v} (source ${V})`);
          if (after.Small !== before.Small) bad.push(`keep p1: PDF.js reads ${after.Small}, source ${before.Small}`);
          if ((ps.cleared || []).length) bad.push('keep p1: cleared ' + ps.cleared.join(','));
        } else {
          if (v !== N('Off')) bad.push(`keep p2: /V ${v}, not /Off`);
          if (after.Large !== 'Off') bad.push(`keep p2: PDF.js reads ${after.Large}`);
          if ((ps.cleared || []).join(',') !== 'size') bad.push('keep p2: cleared ' + JSON.stringify(ps.cleared));
        }
      }
      if (bad.length) fails++;
      lines.push(`${kind.padEnd(9)} /V ${form.padEnd(10)} keep p1 stays, keep p2 /Off + said: ${bad.length ? 'FAIL ' + bad.join('; ') : 'ok'} (PDF.js reads the source as ${before.Small})`);
    }
  }
  console.log(lines.join('\n'));
  console.log(`\n${fails} failing, control (pdf-lib copyPages alone) leaked in ${leaksCtl} runs`);
  if (!leaksCtl) { console.log('control leaked nowhere: the check cannot see a leak'); process.exit(2); }
  process.exit(fails ? 1 : 0);
}
