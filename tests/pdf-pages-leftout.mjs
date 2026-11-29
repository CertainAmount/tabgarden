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
  // the reviewer's case (2026-11-29): the note has no /P, the reply on page 1 answers it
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
  // the reviewer's case (2026-11-29): a field tree under one root; a widget on page 1 reaches the root through /Parent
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
// build one case; returns the saved bytes (no object streams, as the reviewer's file)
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
            assert.equal(fields.get('g').get(N('V')), N('A'), 'radio group keeps its value');
          }
          assert.ok(!d.catalog.get(N('AcroForm')), 'AcroForm (with /CO, /DR, XFA) is not copied');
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
      const d = await PDFDocument.load(outBuf);
      if (d.getPageCount() !== 8) bad.push('pages ' + d.getPageCount());
      if (name.startsWith('reply')) { const r = byTag(d, 0, 'reply'), n = byTag(d, 2, 'note'); if (!r || !n || r.a.get(N('IRT'))?.toString() !== n.r.toString()) bad.push('merge: reply lost its note'); }
      if (bad.length) fails++;
      lines.push(`${name.padEnd(14)} merge     control -    | copyPagesClean ${bad.length ? 'FAIL ' + bad.join('; ') : 'ok'}`);
    }
  }
  console.log(lines.join('\n'));
  console.log(`\n${fails} failing, control (pdf-lib copyPages alone) leaked in ${leaksCtl} runs`);
  if (!leaksCtl) { console.log('control leaked nowhere: the check cannot see a leak'); process.exit(2); }
  process.exit(fails ? 1 : 0);
}
