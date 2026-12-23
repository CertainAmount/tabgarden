// Node checks (no browser) of the PDF page tools on files whose objects point on and on: thousands of bookmarks, each
// naming the next one, and thousands of pages, each with a link to the next. One check per tool, by the tool's own calls
// in their order (src/tools/<tool>.js): Split PDF (all the pages in one file), Split PDF by file size, Merge PDF,
// Organize PDF Pages, Compress PDF, Split Long PDF Page. Until 2026-12-23 each failed on one of them with "Maximum call
// stack size exceeded". The saved file is read with PDF.js, not with pdf-lib, which wrote it: every link and bookmark has
// to go to the page it went to before. Each page has a width of its own, so a page is known by its size.
// Also: dropUnreachable leaves the same objects as the nested walk it replaced (kept here) on graphs made at random.
// Run: node tests/pdf-chains.mjs
//   node tests/pdf-chains.mjs --one <tool> <bookmarks|links|replies|replies-back|beads> <n> [folder that holds another src/]
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), NM = path.join(HERE, '../node_modules');
const imp = (p) => import(pathToFileURL(p).href);
const L = await imp(process.env.PDF_LIB || path.join(NM, 'pdf-lib/dist/pdf-lib.esm.js'));
const args = process.argv.slice(2), one = args[0] === '--one';
const SRC = path.join(one && args[4] ? args[4] : path.join(HERE, '..'), 'src');
const [P, S, G, O, C] = await Promise.all(['pdf-pages.js', 'pdf-size-split.js', 'long-page.js', 'page-size.js', 'compress-core.js'].map((f) => imp(path.join(SRC, f))));

// ---------- files ----------
// width of page k (from 0): 200, 200.01, … (told apart in the saved file). tall: page 0 is 3,000 points high.
const widthOf = (k) => 200 + k / 100;
export function chain(kind, n, tall = false) {
  const objs = new Map(), pages = kind === 'links' ? n : 3, first = 10, next = first + pages;
  const text = 'BT /F1 9 Tf 20 100 Td (x) Tj ET';
  objs.set(1, `<< /Type /Catalog /Pages 2 0 R ${kind === 'bookmarks' ? '/Outlines 4 0 R' : ''} >>`);
  objs.set(2, `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${first + i} 0 R`).join(' ')}] /Count ${pages} >>`);
  objs.set(6, `<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  objs.set(7, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (let i = 0; i < pages; i++) {
    const own = kind === 'links' ? `/Annots [<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /Dest [${first + ((i + 1) % n)} 0 R /Fit] >>]`
      : /^replies/.test(kind) && i === 0 ? `/Annots [${Array.from({ length: n }, (_, k) => `${next + k} 0 R`).join(' ')}]`
        : kind === 'beads' && i === 0 ? `/B [${next} 0 R]` : '';
    objs.set(first + i, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${widthOf(i).toFixed(2)} ${tall && i === 0 ? 3000 : 200}] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R ${own} >>`);
  }
  if (kind === 'bookmarks') { // in turns to the foot of page 1 and to page 2
    objs.set(4, `<< /Type /Outlines /First ${next} 0 R /Last ${next + n - 1} 0 R /Count ${n} >>`);
    for (let k = 0; k < n; k++) objs.set(next + k, `<< /Title (b${k}) /Parent 4 0 R ${k ? `/Prev ${next + k - 1} 0 R` : ''} ${k < n - 1 ? `/Next ${next + k + 1} 0 R` : ''} /Dest ${k % 2 ? `[${first + 1} 0 R /Fit]` : `[${first} 0 R /FitH 50]`} >>`);
  }
  // notes on page 1, each an answer to the one listed after it (replies) or before it (replies-back); beads of one article, each naming the next
  if (kind === 'replies') for (let k = 0; k < n; k++) objs.set(next + k, `<< /Type /Annot /Subtype /Text /Rect [0 0 9 9] /Contents (r${k}) ${k < n - 1 ? `/IRT ${next + k + 1} 0 R` : ''} >>`);
  if (kind === 'replies-back') for (let k = 0; k < n; k++) objs.set(next + k, `<< /Type /Annot /Subtype /Text /Rect [0 0 9 9] /Contents (r${k}) ${k ? `/IRT ${next + k - 1} 0 R` : ''} >>`);
  if (kind === 'beads') for (let k = 0; k < n; k++) objs.set(next + k, `<< /Type /Bead /N ${next + ((k + 1) % n)} 0 R /V ${next + ((k + n - 1) % n)} 0 R /P ${first + (k % 2)} 0 R /R [0 0 9 9] >>`);
  let out = '%PDF-1.7\n'; const at = [];
  for (const [k, v] of objs) { at.push([k, out.length]); out += `${k} 0 obj\n${v}\nendobj\n`; }
  const xref = out.length;
  out += `xref\n0 1\n0000000000 65535 f \n${at.map(([k, o]) => `${k} 1\n${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${next + n} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

// ---------- the tools ----------
const D = L.PDFDocument;
const allTo = async (src, out, idx = src.getPageIndices()) => (await P.copyPagesClean(L, src, out, idx)).forEach((p) => out.addPage(p));
const streamBytes = async (s) => s.contents; // (the content stream of these files is stored as it is)
// each gives the files saved, as [bytes, the pages of the source it holds] with the pages from 0
export const TOOLS = {
  'split-pdf': async (b) => { const src = await D.load(b), d = await D.create(); await allTo(src, d); P.dropUnreachable(L, d); return [[await d.save(), src.getPageIndices()]]; },
  'split-pdf by size': async (b, share = 0.4) => { const r = await S.splitBySize(L, b, Math.round(b.length * share)); return r.parts.map((x) => [x.bytes, Array.from({ length: x.to - x.from + 1 }, (_, k) => x.from - 1 + k)]); },
  'merge-pdf': async (b) => { const out = await D.create(), idx = []; for (let k = 0; k < 2; k++) { const src = await D.load(b, { ignoreEncryption: false }); await allTo(src, out); idx.push(...src.getPageIndices()); } P.dropUnreachable(L, out); return [[await out.save(), idx]]; },
  'organize-pdf': async (b) => { // the pages turned around, so a link that kept its place in the file would be wrong
    const src = await D.load(b, { updateMetadata: false }), out = await D.create(), idx = src.getPageIndices().reverse();
    await allTo(src, out, idx); P.copyInfo(L, src, out); P.dropUnreachable(L, out);
    const bytes = await out.save(), kept = new Set(idx); await O.readBack(L, bytes); O.countOutline(L, src, kept); O.countFields(L, src, kept); O.countSignatures(L, src, kept);
    return [[bytes, idx]];
  },
  'compress-pdf': async (b) => { const d = await D.load(b, { updateMetadata: false }); P.dropUnreachable(L, d); await C.drawnSizes(L, d, streamBytes); return [[await d.save(), d.getPageIndices(), 'bookmarks']]; },
  'split-long-pdf-page': async (b) => {
    const d = await D.load(b, { updateMetadata: false }), n = d.getPageCount();
    const plan = await G.plan(L, d, { width: 200, height: 842, paper: 'a4' }, async (i, s) => { const rows = Math.ceil(s.height); return { diffs: new Uint8Array(rows), rows, rpu: 1 }; });
    const [cut] = G.apply(L, d, plan); assert.ok(cut.pieces > 1, 'the tall page is cut');
    return [[await d.save(), [...Array(cut.pieces).fill(0), ...Array.from({ length: n - 1 }, (_, k) => k + 1)], 'bookmarks', cut.pieces]];
  },
};

// ---------- the saved file, read with PDF.js ----------
const pdfjs = await imp(path.join(NM, 'pdfjs-dist/legacy/build/pdf.mjs'));
// links: page k (of the source) goes to the first place of page k + 1, or has no link when that page is not in the file
export async function check([bytes, idx, marks, pieces = 1], kind, n) {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0, isEvalSupported: false }).promise, said = { links: 0, bookmarks: 0 };
  try {
    assert.equal(doc.numPages, idx.length, 'pages');
    const at = new Map(), run = new Map(); // object of a page -> its place; copy (Merge PDF has two) by the pages before it
    const pages = [];
    for (let k = 0; k < idx.length; k++) { const pg = await doc.getPage(k + 1); at.set(`${pg.ref.num} ${pg.ref.gen}`, k); pages.push(pg); }
    const placeOf = (dest) => at.get(`${dest[0].num} ${dest[0].gen}`);
    if (kind === 'links') {
      const half = idx.length === 2 * n ? n : idx.length;
      for (let base = 0; base < idx.length; base += half) for (let k = base; k < base + half; k++) if (!run.has(`${base} ${idx[k]}`)) run.set(`${base} ${idx[k]}`, k);
      for (let k = 0; k < idx.length; k++) {
        const base = Math.floor(k / half) * half, want = run.get(`${base} ${(idx[k] + 1) % n}`), w = pages[k].view[2] - pages[k].view[0];
        if (pieces === 1 || idx[k] > 0) assert.ok(Math.abs(w - widthOf(idx[k])) < 0.004, `page ${k + 1} is the source's page ${idx[k] + 1}`);
        const links = (await pages[k].getAnnotations()).filter((a) => a.subtype === 'Link');
        if (want === undefined || (pieces > 1 && idx[k] === 0)) { if (want === undefined) assert.equal(links.length, 0, `page ${k + 1}: a link to a page not in the file`); if (!links.length) continue; }
        assert.equal(links.length, 1, `page ${k + 1}: one link`); assert.equal(placeOf(links[0].dest), want, `page ${k + 1}: where its link goes`); said.links++;
      }
    }
    if (kind === 'bookmarks') {
      const list = (await doc.getOutline()) || [];
      assert.equal(list.length, marks ? n : 0, 'bookmarks'); // (a file made of copied pages has none: the page says so)
      list.forEach((x, k) => { assert.equal(x.title, `b${k}`); assert.equal(placeOf(x.dest), k % 2 ? idx.indexOf(1) : pieces - 1, `where b${k} goes`); said.bookmarks++; });
    }
  } finally { await doc.destroy(); }
  return said;
}

if (one) {
  const [, tool, kind, count] = args, n = +count, [name, share] = tool.split('@');
  try {
    const files = await TOOLS[name](chain(kind, n, name === 'split-long-pdf-page'), share ? +share : undefined);
    const said = { links: 0, bookmarks: 0 };
    for (const f of files) { const x = await check(f, kind, n); said.links += x.links; said.bookmarks += x.bookmarks; }
    console.log(`${tool}\t${kind} ${n}\tok, ${files.length} file${files.length > 1 ? 's' : ''}, ${said.links} links and ${said.bookmarks} bookmarks go to the right page`);
  } catch (e) { console.log(`${tool}\t${kind} ${n}\tFAILS ${e.name}: ${String(e.message).split('\n')[0].slice(0, 120)}`); }
  process.exit(0);
}

// ---------- which objects stay ----------
// the walk dropUnreachable was until 2026-12-23, by nested calls: the same rule, written apart from src/pdf-reach.js
export function nestedReach(Lib, doc) {
  const { PDFDict, PDFArray, PDFRef, PDFStream } = Lib, ctx = doc.context, keep = new Set();
  const walk = (v) => {
    if (v instanceof PDFRef) { const k = v.toString(); if (keep.has(k)) return; keep.add(k); walk(ctx.lookup(v)); return; }
    const d = v instanceof PDFDict ? v : v instanceof PDFStream ? v.dict : null;
    if (d) for (const [, x] of d.entries()) walk(x);
    else if (v instanceof PDFArray) for (let i = 0; i < v.size(); i++) walk(v.get(i));
  };
  walk(ctx.trailerInfo.Root); walk(ctx.trailerInfo.Info);
  return ctx.enumerateIndirectObjects().map(([r]) => r.toString()).filter((k) => keep.has(k));
}
export const left = (doc) => doc.context.enumerateIndirectObjects().map(([r]) => r.toString());

// a document of n objects at random (dictionaries, arrays and streams, some inside others, with references to any object, to
// themselves, in rings and to objects that are not there), generations 0 and 1
function randomDoc(seed) {
  let x = seed * 2654435761 >>> 0 || 1; const r = (k) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % k; };
  const ctx = L.PDFContext.create(), n = 1 + r(60), refs = Array.from({ length: n }, (_, i) => L.PDFRef.of(i + 1, r(10) ? 0 : 1)), gone = L.PDFRef.of(n + 5, 0);
  const value = (deep) => {
    const k = r(deep > 3 ? 4 : 7);
    if (k < 2) return refs[r(n)]; if (k === 2) return r(5) ? L.PDFNumber.of(r(9)) : gone; if (k === 3) return L.PDFName.of('N' + r(9));
    const d = L.PDFDict.withContext(ctx); for (let i = r(4); i > 0; i--) d.set(L.PDFName.of('K' + r(9)), value(deep + 1));
    if (k === 4) return d; if (k === 5 && !deep) return L.PDFRawStream.of(d, new Uint8Array(3));
    const a = L.PDFArray.withContext(ctx); for (let i = r(4); i > 0; i--) a.push(value(deep + 1)); return a;
  };
  for (const ref of refs) ctx.assign(ref, r(12) ? value(0) : L.PDFNull); // (value(0) can be a reference alone: 5 0 obj 7 0 R endobj)
  if (seed % 3 === 0) for (let i = 2 + r(3); i > 0; i--) ctx.assign(refs[r(n)], refs[r(n)]); // more of those: a reference to a reference to one, and rings of them
  if (r(12)) ctx.trailerInfo.Root = refs[r(n)]; if (r(3)) ctx.trailerInfo.Info = r(4) ? refs[r(n)] : value(3);
  return { context: ctx };
}

if (!one && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const fails = []; let done = 0;
  const named = async (name, f) => { try { await f(); done++; } catch (e) { fails.push(`${name}: ${String((e && e.message) || e).split('\n')[0]}`); } };

  await named('dropUnreachable leaves what the nested walk leaves, on 3,000 graphs made at random', async () => {
    let all = 0, out = 0, deep = 0, rings = 0;
    for (let s = 1; s <= 3000; s++) {
      const d = randomDoc(s), ctx = d.context;
      for (const [ref] of ctx.enumerateIndirectObjects()) { const seen = new Set(); let v = ref; while (v instanceof L.PDFRef && !seen.has(v)) { seen.add(v); v = ctx.lookup(v); } if (v instanceof L.PDFRef) rings++; else if (seen.size > 2) deep++; }
      const want = nestedReach(L, d), n = left(d).length; P.dropUnreachable(L, d); assert.deepEqual(left(d), want, `graph ${s}`); all += n; out += n - want.length;
    }
    assert.ok(deep > 100 && rings > 100, `${deep} references to references, ${rings} in rings`);
    assert.ok(out > all / 10 && out < all * 0.9, `${out} of ${all} objects taken out: graphs of both kinds`);
  });
  await named('an object that is only a reference (4 0 obj 5 0 R endobj): what it names stays', async () => {
    const objs = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] /Contents 4 0 R >>', 4: '5 0 R', 5: '<< /Length 3 >>\nstream\nq Q\nendstream', 6: '(nothing names this)' };
    const d = await L.PDFDocument.load(Buffer.from(`%PDF-1.7\n${Object.entries(objs).map(([k, v]) => `${k} 0 obj\n${v}\nendobj\n`).join('')}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n`, 'latin1'), { updateMetadata: false });
    P.dropUnreachable(L, d); assert.deepEqual(left(d), ['1 0 R', '2 0 R', '3 0 R', '4 0 R', '5 0 R']);
  });
  // one per tool, on a file its walk failed on until 2026-12-23
  for (const [tool, kind, n, files, share] of [
    ['split-pdf', 'links', 2000, 1], ['split-pdf by size', 'links', 3000, 2, 0.05], ['merge-pdf', 'links', 2000, 1], ['organize-pdf', 'links', 2000, 1],
    ['compress-pdf', 'bookmarks', 20000, 1], ['split-long-pdf-page', 'bookmarks', 20000, 1],
  ]) await named(`${tool}, ${n.toLocaleString('en-US')} ${kind}`, async () => {
    const got = await TOOLS[tool](chain(kind, n, tool === 'split-long-pdf-page'), share), said = { links: 0, bookmarks: 0 };
    assert.equal(got.length, files, 'files');
    for (const f of got) { const x = await check(f, kind, n); said.links += x.links; said.bookmarks += x.bookmarks; }
    // (cut by size: the last page of each part linked to a page of another part, so that link is not there)
    assert.equal(said[kind], (tool === 'merge-pdf' ? 2 * n : n) - (files > 1 ? files : 0), `${kind} that go to the right page`);
  });
  await named('an article of 20,000 beads: pages are copied without it, and the file read is as it was', async () => {
    const src = await L.PDFDocument.load(chain('beads', 20000)), d = await L.PDFDocument.create(), before = String(src.getPage(0).node);
    await allTo(src, d); P.dropUnreachable(L, d);
    assert.equal(String(src.getPage(0).node), before, 'the source page'); assert.ok(/\/B \[/.test(before), 'it has beads');
    assert.ok(!d.context.enumerateIndirectObjects().some(([, o]) => /\/Bead/.test(String(o))), 'no bead in the copy');
  });
  // a chain the copying itself cannot follow: not called damage, by the engine and by each page that copies
  await named('20,000 comments, each an answer to the one listed after it: refused as too deep, not as damaged', async () => {
    const b = chain('replies', 20000), src = await L.PDFDocument.load(b), before = String(src.getPage(0).node);
    await assert.rejects(async () => allTo(src, await L.PDFDocument.create()), (e) => P.isTooDeep(e));
    assert.equal(String(src.getPage(0).node), before, 'the source page is as it was');
    await assert.rejects(() => S.splitBySize(L, b, Math.round(b.length / 100)), (e) => e.code === 'deep');
    assert.ok(P.isTooDeep(new Error('too much recursion')) && !P.isTooDeep(new RangeError('Invalid array length')) && !P.isTooDeep(new TypeError('x is undefined')));
    const { TOOLS: LIST } = await imp(path.join(HERE, '../tools.mjs')), fs = await import('node:fs');
    // (whole file names, so that tests/scope.mjs sees which files this test reads)
    const text = { 'merge-pdf': fs.readFileSync(path.join(SRC, 'tools/merge-pdf.js'), 'utf8'), 'split-pdf': fs.readFileSync(path.join(SRC, 'tools/split-pdf.js'), 'utf8'), 'organize-pdf': fs.readFileSync(path.join(SRC, 'tools/organize-pdf.js'), 'utf8') };
    for (const id of ['merge-pdf', 'split-pdf', 'organize-pdf']) {
      const code = text[id], says = LIST.find((t) => t.id === id).strings.en.pgTooDeep;
      assert.match(says, /does not mean the file is damaged/, id); assert.match(says, /thousands of comments, each an answer to the one listed after it\)/, `${id}: the example is the chain refused here`);
      if (id === 'split-pdf') { // (its worker gives the code, for every way of splitting; the page has the sentence)
        const W = await imp(path.join(SRC, 'pdf-split.js')), doc = await W.openPdf(L, b);
        await assert.rejects(() => W.splitFiles(L, doc, [[0]], { onFile: () => {} }), (e) => e.code === 'deep');
        assert.match(code, /'deep': 'pgTooDeep'/, 'split-pdf says so'); continue;
      }
      const calls = code.split('\n').filter((l) => /copyPagesClean\(/.test(l)); assert.ok(calls.length && calls.every((l) => /isTooDeep\(e\) \? new UserError\(fmt\(T\.pgTooDeep/.test(l)), `${id}: each copy says so`);
    }
  });
  await named('20,000 comments, each an answer to the one listed before it: copied, all of them', async () => {
    const src = await L.PDFDocument.load(chain('replies-back', 20000)), d = await L.PDFDocument.create(); await allTo(src, d); P.dropUnreachable(L, d);
    const notes = d.context.enumerateIndirectObjects().map(([, o]) => o).filter((o) => o instanceof L.PDFDict && o.has(L.PDFName.of('Contents')) && !o.has(L.PDFName.of('MediaBox')));
    assert.equal(notes.length, 20000); assert.equal(notes.filter((o) => o.lookup(L.PDFName.of('IRT')) instanceof L.PDFDict).length, 19999);
  });
  await named('a page tree whose /Parent comes back to itself: damage, not a long chain', async () => {
    for (const [what, page, more] of [['itself', '/Parent 3 0 R', ''], ['a ring of two', '/Parent 2 0 R', '/Parent 4 0 R']]) {
      const objs = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: `<< /Type /Pages /Kids [3 0 R] /Count 1 ${more} >>`, 3: `<< /Type /Page ${page} >>`, 4: '<< /Type /Pages /Parent 2 0 R /Kids [] >>' };
      const src = await L.PDFDocument.load(Buffer.from(`%PDF-1.7\n${Object.entries(objs).map(([k, v]) => `${k} 0 obj\n${v}\nendobj\n`).join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n`, 'latin1'), { updateMetadata: false }), out = await L.PDFDocument.create();
      await assert.rejects(async () => allTo(src, out), (e) => !P.isTooDeep(e) && /page tree/.test(e.message), what);
    }
  });
  if (fails.length) { console.log(`pdf-chains: ${fails.length} of ${fails.length + done} failing\n- ` + fails.join('\n- ')); process.exit(1); }
  console.log(`pdf-chains: ${done} checks passed`);
  process.exit(0);
}
