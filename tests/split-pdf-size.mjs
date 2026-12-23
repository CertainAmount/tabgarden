// Node checks of Split PDF's split by file size (src/pdf-size-split.js), with generated files and an outside reader:
// - every part, saved to disk, is at most the limit in bytes (the file's length on disk, not the size the code reports);
// - the parts read again with Poppler (pdfinfo, pdftotext; not pdf-lib, which made them) hold all the pages of the file,
//   each once, in order: the text of page k says "Sample page k of N";
// - greedy: one more page on any part within the limit would put it over (saved again to check);
// - a page over the limit on its own is a part by itself, marked, with its bytes; when every page is, the limit is
//   refused with the smallest page's bytes; a file within the limit is not split;
// - the limit equal to a part's saved size keeps that part (at most, not under), one byte less does not;
// - pages that share a large picture: the sum of single-page sizes, and the file's average bytes per page, both
//   misjudge the parts (one gives far more parts than needed, the other a part over the limit), the saved size does not;
// - a part holds what the other ways of splitting keep for the same pages: the same objects (dates aside, sameExceptDates) as the ranges
//   path (copyPagesClean, dropUnreachable, save) on a file with bookmarks, a form, notes, a link and an attached file;
// - refusals: empty, damaged, encrypted, a limit that is no whole number of bytes, a limit as typed (parseSize, the
//   same as Compress PDF's parseLimit on a list of texts);
// - (5) mutants of the module (the limit check loosened, the boundary moved, the save skipped for an estimate, the page
//   over the limit dropped, pages put twice) each fail these checks.
// Run: node tests/split-pdf-size.mjs   (PDF_LIB=<path to pdf-lib.esm.js> when node_modules is elsewhere). Needs Poppler.
// tests/e2e.cjs and research/split-pdf/by-size.mjs import makeSample and SAMPLES.
import './tmp-root.cjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const libPath = () => process.env.PDF_LIB || path.join(HERE, '../node_modules/pdf-lib/dist/pdf-lib.esm.js');

// ---------- samples ----------
// A PDF of pages, each with its line of text "Sample page k of N" (Helvetica, one font object for every page) and, when
// asked, its own grey picture of random bytes (stored without compression, so its size is what it adds) and a picture
// that every page shows (shared: its bytes, one object). rand: a fixed sequence, so the same bytes every time.
function rng(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x; }; }
function grey(L, doc, bytes, r) {
  const w = 1000, h = Math.max(1, Math.ceil(bytes / w)), data = new Uint8Array(w * h);
  for (let i = 0; i < data.length; i += 4) { const v = r(); data[i] = v; data[i + 1] = v >>> 8; data[i + 2] = v >>> 16; data[i + 3] = v >>> 24; }
  const N = (n) => L.PDFName.of(n);
  const s = doc.context.stream(data, { Type: N('XObject'), Subtype: N('Image'), Width: w, Height: h, BitsPerComponent: 8, ColorSpace: N('DeviceGray') });
  return doc.context.register(s);
}
export async function makeSample(L, { pages, shared = 0, seed = 7 }) {
  const doc = await L.PDFDocument.create({ updateMetadata: false });
  const r = rng(seed), font = await doc.embedFont(L.StandardFonts.Helvetica);
  const sharedRef = shared ? grey(L, doc, shared, r) : null;
  const n = pages.length;
  pages.forEach((unique, i) => {
    const pg = doc.addPage([400, 400]);
    if (sharedRef) { const k = pg.node.newXObject('Sh', sharedRef); pg.pushOperators(L.pushGraphicsState(), L.concatTransformationMatrix(400, 0, 0, 400, 0, 0), L.drawObject(k), L.popGraphicsState()); }
    if (unique) { const k = pg.node.newXObject('Im', grey(L, doc, unique, r)); pg.pushOperators(L.pushGraphicsState(), L.concatTransformationMatrix(200, 0, 0, 200, 100, 100), L.drawObject(k), L.popGraphicsState()); }
    pg.drawText(`Sample page ${i + 1} of ${n}`, { x: 20, y: 370, size: 14, font });
  });
  return doc.save();
}
// the samples (page sizes in bytes of their own picture); limits tried on each below
const vary = (n, lo, hi, seed) => { const r = rng(seed); return Array.from({ length: n }, () => lo + (r() % (hi - lo))); };
export const SAMPLES = {
  'text-40': { pages: vary(40, 20000, 120000, 3) },                    // pages of different sizes, about 2.8 MB
  'shared-20': { pages: Array(20).fill(300000), shared: 2000000 },      // one 2 MB picture on every page, 300 KB each of its own
  'one-page': { pages: [400000] },
  'big-page': { pages: [50000, 50000, 50000, 1500000, 50000, 50000, 50000, 50000, 50000, 50000] }, // page 4 alone is 1.5 MB
  'all-over': { pages: [300000, 300000, 250000, 300000, 300000] },
  'text-300': { pages: Array(300).fill(0) },                            // 300 pages of text only
};

// ---------- checks ----------
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28 });
// the page numbers of a saved part, as Poppler reads them: one "Sample page k of N" per page, in the order of the pages
function pagesOf(file) {
  const count = +/Pages:\s+(\d+)/.exec(sh('pdfinfo', [file]))[1];
  const text = sh('pdftotext', ['-layout', file, '-']).split('\f').slice(0, count);
  return text.map((t) => { const m = /Sample page (\d+) of (\d+)/.exec(t); return m ? +m[1] : null; });
}
// everything that must hold for one run: { parts, saves } of splitBySize with onPart, the parts' bytes in `got`
export function partProblems({ got, res, n, limit, tmp, L }) {
  const p = [];
  let at = 1;
  const seen = [];
  for (const [k, x] of got.entries()) {
    const f = path.join(tmp, `part${k + 1}.pdf`);
    fs.writeFileSync(f, x.bytes);
    const disk = fs.statSync(f).size;
    if (disk !== x.size) p.push(`part ${k + 1}: reported ${x.size} bytes, ${disk} on disk`);
    if (!x.over && disk > limit) p.push(`part ${k + 1}: ${disk} bytes, over the limit of ${limit}`);
    if (x.over && (x.from !== x.to || disk <= limit)) p.push(`part ${k + 1}: marked over but pages ${x.from}-${x.to}, ${disk} bytes`);
    const pages = pagesOf(f);
    seen.push(...pages);
    if (x.from !== at) p.push(`part ${k + 1}: starts at page ${x.from}, expected ${at}`);
    const want = Array.from({ length: x.to - x.from + 1 }, (_, i) => x.from + i);
    if (JSON.stringify(pages) !== JSON.stringify(want)) p.push(`part ${k + 1}: Poppler reads pages ${pages.join(',')}, expected ${x.from}-${x.to}`);
    at = x.to + 1;
  }
  if (JSON.stringify(seen) !== JSON.stringify(Array.from({ length: n }, (_, i) => i + 1))) p.push(`the parts hold pages ${seen.length} (${seen.slice(0, 12).join(',')}…), expected 1-${n} once each in order`);
  if (res && res.parts.length !== got.length) p.push(`${res.parts.length} parts returned, ${got.length} given to onPart`);
  return p;
}
// greedy: each part within the limit that is not the last cannot take its next page (saved again here with the same
// path the module uses, so this is a size the module would have measured)
async function greedyProblems(L, P, bytes, got, limit) {
  const src = await L.PDFDocument.load(bytes), p = [];
  for (const [k, x] of got.entries()) {
    if (x.over || x.to === src.getPageCount() || got[k + 1].over) continue;
    const d = await L.PDFDocument.create();
    for (const pg of await P.copyPagesClean(L, src, d, Array.from({ length: x.to - x.from + 2 }, (_, i) => x.from - 1 + i))) d.addPage(pg);
    P.dropUnreachable(L, d);
    const size = (await d.save()).length;
    if (size <= limit) p.push(`part ${k + 1} (pages ${x.from}-${x.to}) could take page ${x.to + 1}: ${size} bytes within ${limit}`);
  }
  return p;
}
async function run(S, L, bytes, limit) {
  const got = [];
  const t0 = process.cpuUsage();
  try {
    const res = await S.splitBySize(L, bytes, limit, { onPart: (x) => got.push({ ...x }) });
    const t = process.cpuUsage(t0);
    return { res, got, cpuMs: (t.user + t.system) / 1000 };
  } catch (e) { return { error: e, got }; }
}

// all the checks on module S (src/pdf-size-split.js or a mutant); returns the list of problems and the measured rows
export async function checkAll(S, { L, P, tmp, quick = false }) {
  const problems = [], rows = [];
  const bytesOf = {};
  for (const [name, s] of Object.entries(SAMPLES)) if (!quick || name !== 'text-300') bytesOf[name] = await makeSample(L, s);
  const MB = 1000000;
  const plain = [['text-40', 500000], ['text-40', 1000000], ['shared-20', 5000000], ['big-page', 1000000], ['text-40', 130000], ...(quick ? [] : [['text-300', 20000]])];
  for (const [name, limit] of plain) {
    const bytes = bytesOf[name], n = SAMPLES[name].pages.length;
    const r = await run(S, L, bytes, limit);
    if (r.error) { problems.push(`${name} @ ${limit}: threw ${r.error.code || r.error.message}`); continue; }
    const tmp1 = fs.mkdtempSync(path.join(tmp, `${name}-`));
    for (const q of partProblems({ got: r.got, res: r.res, n, limit, tmp: tmp1, L })) problems.push(`${name} @ ${limit}: ${q}`);
    for (const q of await greedyProblems(L, P, bytes, r.got, limit)) problems.push(`${name} @ ${limit}: ${q}`);
    rows.push({ sample: name, file_bytes: bytes.length, pages: n, limit, parts: r.got.length, over_alone: r.got.filter((x) => x.over).length, saves: r.res.saves, cpu_ms: Math.round(r.cpuMs), max_part_bytes: Math.max(...r.got.filter((x) => !x.over).map((x) => x.size)) });
  }
  // a page over the limit on its own: page 4 of big-page, by itself and marked
  { const r = await run(S, L, bytesOf['big-page'], MB); const o = r.got ? r.got.filter((x) => x.over) : [];
    if (!(o.length === 1 && o[0].from === 4 && o[0].to === 4 && o[0].size > MB)) problems.push(`big-page @ 1 MB: page 4 not alone and marked over (${JSON.stringify(o.map(({ bytes, ...x }) => x))})`); }
  // every page over on its own: refused with the smallest page and its bytes (page 3 is the smallest)
  { const r = await run(S, L, bytesOf['all-over'], 200000);
    if (!(r.error && r.error.code === 'all-over' && r.error.info.page === 3 && r.error.info.smallest > 200000 && r.error.info.smallest < 300000 && !r.got.length)) problems.push(`all-over @ 200 KB: not refused with page 3 and its bytes (${r.error ? r.error.code + ' ' + JSON.stringify(r.error.info) : 'no refusal'}, ${r.got.length} parts given)`); }
  // a one-page file: within a limit above it (not split), refused below it
  { const r = await run(S, L, bytesOf['one-page'], MB);
    if (!(r.res && r.res.within && r.res.size === bytesOf['one-page'].length && !r.got.length)) problems.push('one-page @ 1 MB: not "within"');
    const r2 = await run(S, L, bytesOf['one-page'], 100000);
    if (!(r2.error && r2.error.code === 'all-over' && r2.error.info.page === 1)) problems.push(`one-page @ 100 KB: not refused as all-over (${r2.error ? r2.error.code : 'no refusal'})`); }
  // the boundary: a limit equal to the first part's saved size keeps that part; one byte less makes it shorter
  { const r = await run(S, L, bytesOf['text-40'], 500000);
    const first = r.got && r.got[0];
    if (!first) problems.push('boundary: no first part');
    else {
      const a = await run(S, L, bytesOf['text-40'], first.size), b = await run(S, L, bytesOf['text-40'], first.size - 1);
      if (!(a.got && a.got[0] && a.got[0].to === first.to && a.got[0].size === first.size)) problems.push(`boundary: limit = ${first.size} (part 1's bytes) did not keep pages ${first.from}-${first.to} (${a.got && a.got[0] ? `${a.got[0].from}-${a.got[0].to}, ${a.got[0].size}` : a.error && a.error.code})`);
      if (!(b.got && b.got[0] && b.got[0].to < first.to && b.got[0].size <= first.size - 1)) problems.push(`boundary: limit = ${first.size - 1} kept pages ${b.got && b.got[0] ? `${b.got[0].from}-${b.got[0].to} (${b.got[0].size} bytes)` : 'none'}`);
      rows.push({ sample: 'text-40 boundary', file_bytes: bytesOf['text-40'].length, pages: 40, limit: first.size, parts: a.got.length, over_alone: 0, saves: a.res.saves, cpu_ms: Math.round(a.cpuMs), max_part_bytes: Math.max(...a.got.map((x) => x.size)) });
    }
  }
  // shared picture: what the two estimates from page sizes would give, against the saved size
  { const L5 = 5000000, src = await L.PDFDocument.load(bytesOf['shared-20']), n = 20;
    const alone = [];
    for (let i = 0; i < n; i++) { const d = await L.PDFDocument.create(); for (const pg of await P.copyPagesClean(L, src, d, [i])) d.addPage(pg); P.dropUnreachable(L, d); alone.push((await d.save()).length); }
    // (1) sum of single-page sizes: pages added while the sum stays within the limit
    let est1 = 0; for (let i = 0, sum = 0; i < n; i++) { if (sum + alone[i] > L5 || i === 0) { est1++; sum = 0; } sum += alone[i]; }
    // (2) the file's average bytes per page: floor(limit / average) pages per part, the first part saved to see its size
    const per = Math.floor(L5 / (bytesOf['shared-20'].length / n));
    const d = await L.PDFDocument.create(); for (const pg of await P.copyPagesClean(L, src, d, Array.from({ length: per }, (_, i) => i))) d.addPage(pg); P.dropUnreachable(L, d);
    const est2 = (await d.save()).length;
    const r = await run(S, L, bytesOf['shared-20'], L5);
    const ours = r.got ? r.got.length : 0;
    if (!(est1 > ours && est2 > L5 && ours >= 2 && r.got.every((x) => x.size <= L5))) problems.push(`shared-20 @ 5 MB: sum of pages ${est1} parts, average ${per} pages = ${est2} bytes, saved size ${ours} parts`);
    rows.push({ sample: 'shared-20 estimates', file_bytes: bytesOf['shared-20'].length, pages: n, limit: L5, parts: ours, over_alone: 0, saves: r.res ? r.res.saves : 0, cpu_ms: 0, max_part_bytes: Math.max(...(r.got || []).map((x) => x.size)), note: `sum of single pages: ${est1} parts; average bytes per page: ${per} pages in part 1 = ${est2} bytes` });
  }
  return { problems, rows, bytesOf };
}

// the same objects as the ranges path (Split PDF's way with ";"), dates aside, on a file with what a part can keep or lose
export async function makeRich(L) {
  const doc = await L.PDFDocument.create({ updateMetadata: false });
  const font = await doc.embedFont(L.StandardFonts.Helvetica), N = (n) => L.PDFName.of(n), ctx = doc.context;
  const pages = Array.from({ length: 6 }, (_, i) => { const pg = doc.addPage([300, 300]); pg.drawText(`Sample page ${i + 1} of 6`, { x: 20, y: 270, size: 12, font }); return pg; });
  const form = doc.getForm();
  const tf = form.createTextField('name'); tf.setText('A value'); tf.addToPage(pages[0], { x: 20, y: 200, width: 120, height: 20, font });
  const cb = form.createCheckBox('agree'); cb.check(); cb.addToPage(pages[3], { x: 20, y: 150, width: 20, height: 20 });
  // a note on page 2, a link on page 1 to page 5, an attached file
  const note = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [50, 50, 70, 70], Contents: L.PDFString.of('A note') }));
  pages[1].node.addAnnot(note);
  const link = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [20, 20, 120, 40], Border: [0, 0, 0], Dest: [pages[4].ref, N('Fit')] }));
  pages[0].node.addAnnot(link);
  await doc.attach(new TextEncoder().encode('attached text'), 'note.txt', { mimeType: 'text/plain' });
  // bookmarks: one to page 1, one to page 4
  const outlines = ctx.nextRef(), b1 = ctx.nextRef(), b2 = ctx.nextRef();
  ctx.assign(b1, ctx.obj({ Title: L.PDFString.of('One'), Parent: outlines, Next: b2, Dest: [pages[0].ref, N('Fit')] }));
  ctx.assign(b2, ctx.obj({ Title: L.PDFString.of('Four'), Parent: outlines, Prev: b1, Dest: [pages[3].ref, N('Fit')] }));
  ctx.assign(outlines, ctx.obj({ Type: 'Outlines', First: b1, Last: b2, Count: 2 }));
  doc.catalog.set(N('Outlines'), outlines);
  return doc.save();
}
// Two saved PDFs the same apart from their dates: every object, read back with pdf-lib (object streams opened), written as
// text with the date strings (D:YYYYMMDDHHmmSSZ, as pdf-lib writes them) blanked, and stream data compared byte by byte.
// Not the raw bytes: pdf-lib puts the document info into a compressed object stream, so another second changes bytes
// that hold no date in plain sight. Object streams and cross-reference streams themselves are left out (their objects
// are compared one by one).
export async function sameExceptDates(L, a, b) {
  const objs = async (u) => {
    const d = await L.PDFDocument.load(u, { updateMetadata: false }), m = new Map();
    for (const [ref, o] of d.context.enumerateIndirectObjects()) {
      const dict = o instanceof L.PDFRawStream ? o.dict : o instanceof L.PDFDict ? o : null;
      const type = dict && dict.get(L.PDFName.of('Type'));
      if (type === L.PDFName.of('ObjStm') || type === L.PDFName.of('XRef')) continue;
      const text = (o instanceof L.PDFRawStream ? o.dict.toString() + ' stream ' + Buffer.from(o.contents).toString('hex') : o.toString()).replace(/D:\d{14}Z/g, 'D:date');
      m.set(ref.toString(), text);
    }
    return m;
  };
  const [x, y] = [await objs(a), await objs(b)];
  if (x.size !== y.size) return false;
  for (const [k, v] of x) if (y.get(k) !== v) return false;
  return true;
}
export async function sameAsRanges(S, L, P, bytes, limit) {
  const got = [];
  await S.splitBySize(L, bytes, limit, { onPart: (x) => got.push({ ...x }) });
  const src = await L.PDFDocument.load(bytes), out = [];
  for (const x of got) {
    const d = await L.PDFDocument.create();
    (await P.copyPagesClean(L, src, d, Array.from({ length: x.to - x.from + 1 }, (_, i) => x.from - 1 + i))).forEach((p) => d.addPage(p));
    P.dropUnreachable(L, d);
    out.push(await sameExceptDates(L, await d.save(), x.bytes));
  }
  return { parts: got.map((x) => `${x.from}-${x.to}`), same: out };
}

// ---------- the run ----------
async function main() {
  // the clock held at one time for this process: pdf-lib writes the time of each save into the document info, which
  // sits in a compressed object stream, so two saves of the same pages a second apart can differ by a few bytes (474,496
  // and 474,499 bytes for pages 1-7 of text-40); the boundary and greedy checks save the same pages again and compare
  const RealDate = Date, FIXED = RealDate.UTC(2026, 11, 10, 3, 0, 0);
  globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(FIXED); } static now() { return FIXED; } };
  const L = await import(pathToFileURL(libPath()).href);
  const root = process.env.SIZE_SPLIT_ROOT || path.join(HERE, '..'); // another copy of src/ (the mutants below)
  const S = await import(pathToFileURL(path.join(root, 'src/pdf-size-split.js')).href);
  const P = await import(pathToFileURL(path.join(HERE, '../src/pdf-pages.js')).href);
  const C = await import(pathToFileURL(path.join(HERE, '../src/compress-core.js')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-size-split-'));
  let count = 0; const fails = [];
  const ok = (c, what) => { count++; if (!c) fails.push(what); };
  const { problems, rows } = await checkAll(S, { L, P, tmp, quick: !!process.env.SIZE_SPLIT_QUICK });
  for (const p of problems) ok(false, p);
  count += 20;
  if (process.env.SIZE_SPLIT_QUICK) { console.log(JSON.stringify({ problems: problems.length })); process.exit(problems.length ? 1 : 0); }
  // what a part keeps: the same objects as the ranges path, dates aside, on a file with a form, a note, a link, bookmarks
  // and an attached file (limit: the file in about three parts)
  { const rich = await makeRich(L), r = await sameAsRanges(S, L, P, rich, Math.floor(rich.length / 2.5));
    ok(r.same.length >= 2 && r.same.every(Boolean), `rich: parts ${r.parts.join('; ')} the same objects as the ranges path: ${r.same.join(',')}`);
    // the comparison itself: a file is the same as itself saved again later, not as a file with one page more or a
    // changed text
    const dated = async (u, y) => { const d = await L.PDFDocument.load(u, { updateMetadata: false }); d.setModificationDate(new Date(Date.UTC(y, 0, 1))); return d.save(); };
    const one = await makeSample(L, { pages: [1000, 1000] }), two = await makeSample(L, { pages: [1000, 1000, 1000] }), other = await makeSample(L, { pages: [1000, 1000], seed: 8 });
    const [a, b] = [await dated(one, 2001), await dated(one, 2002)];
    ok(Buffer.compare(Buffer.from(a), Buffer.from(b)) !== 0 && await sameExceptDates(L, a, b) && !(await sameExceptDates(L, a, await dated(two, 2001))) && !(await sameExceptDates(L, a, await dated(other, 2001))), 'sameExceptDates: other dates the same, not a page more or other picture bytes'); }
  // refusals
  const refused = async (bytes, limit, code, what) => { try { await S.splitBySize(L, bytes, limit); ok(false, `${what}: not refused`); } catch (e) { ok(e instanceof S.SizeSplitError && e.code === code, `${what}: ${e.code || e.message}, expected ${code}`); } };
  await refused(new Uint8Array(0), 1000, 'empty', 'empty file');
  await refused(new TextEncoder().encode('%PDF-1.7\n' + 'garbage '.repeat(1000)), 1000, 'damaged', 'garbage after the header');
  await refused(new TextEncoder().encode('not a pdf at all'), 1000, 'damaged', 'not a PDF');
  { const d = await L.PDFDocument.create(); d.addPage(); d.context.trailerInfo.Encrypt = d.context.obj({ Filter: 'Standard', V: 1, R: 2, O: L.PDFString.of('x'), U: L.PDFString.of('y'), P: -4 }); await refused(await d.save(), 1000, 'encrypted', 'encrypted (an /Encrypt in the trailer)'); }
  for (const bad of [0, -1, 1.5, NaN, 2 ** 60]) await refused(await makeSample(L, { pages: [1000, 1000] }), bad, 'limit', `limit ${bad}`);
  { const half = await makeSample(L, SAMPLES['text-40']); const cut = half.slice(0, Math.floor(half.length / 2));
    try { const r = await S.splitBySize(L, cut, 100000); ok(r && (r.within || r.parts.length >= 1), 'a file cut in half: a result'); } catch (e) { ok(e instanceof S.SizeSplitError && e.code === 'damaged', `a file cut in half: ${e.code || e.message}`); } }
  // the limit as typed: the same as Compress PDF's parseLimit
  const texts = ['', ' ', '4', '4.5', '4,5', '1,500', '1,500.5', '0', '0.0001', '.5', '5.', '4 MB', '4mb', '500 KB', '500kb', '1e3', '-1', 'abc', '4 MB 5', '12,34,567', '0,5', '25', '10'];
  for (const t of texts) for (const u of ['MB', 'KB']) ok(JSON.stringify(S.parseSize(t, u)) === JSON.stringify(C.parseLimit(t, u)), `parseSize(${JSON.stringify(t)}, ${u}) = ${JSON.stringify(S.parseSize(t, u))}, parseLimit ${JSON.stringify(C.parseLimit(t, u))}`);
  ok(S.parseSize('25', 'MB').bytes === 25000000 && S.parseSize('10 MB', 'KB').bytes === 10000000 && S.parseSize('500', 'KB').bytes === 500000, 'MB = 1,000,000 bytes, KB = 1,000');
  // the page limit (tests/hostile-seeds/split-pdf.mjs over runs the same through the hostile harness)
  { const many = await makeSample(L, { pages: Array(S.LIMITS.pages + 1).fill(0) }); await refused(many, 1000, 'too-many-pages', `${S.LIMITS.pages + 1} pages`); }
  // (5) mutants: each change below to the module must fail the checks above (checkAll, quick: without the 300 pages)
  if (!process.env.SIZE_SPLIT_ROOT) {
    const text = fs.readFileSync(path.join(HERE, '../src/pdf-size-split.js'), 'utf8');
    const MUTANTS = [
      ['the limit check loosened by 5 %', "if (r.size <= limit) { lo = e; best = r; }", "if (r.size <= limit * 1.05) { lo = e; best = r; }"],
      ['the boundary: under, not at most', "if (r.size <= limit) { lo = e; best = r; }", "if (r.size < limit) { lo = e; best = r; }"],
      ['an estimate (pages times average) instead of the saved size', "      return { bytes: out, size: out.length, cleared: ps.cleared || [] };", "      return { bytes: out, size: Math.round((to - from + 1) * bytes.length / n), cleared: ps.cleared || [] };"],
      ['a page over the limit dropped', "      placed = s + 1;\n      settle(", "      placed = s + 1;\n      if (false) settle("],
      ['the next part starts on the last page again', "    placed = lo + 1;\n    guess", "    placed = lo + (lo > s ? 0 : 1);\n    guess"],
      ['every page over: parts given anyway', "  if (!anyFits) {", "  if (onPart) for (const x of pending) onPart(x);\n  if (false) {"],
      ['the search stops at the first part within the limit', "      if (lo === n - 1 || hi === lo + 1) break;", "      if (lo === n - 1 || hi === lo + 1 || lo >= s) break;"],
    ];
    const table = [];
    for (const [what, from, to] of MUTANTS) {
      if (!text.includes(from)) { ok(false, `mutant "${what}": its text is not in the module`); continue; }
      const dir = fs.mkdtempSync(path.join(tmp, 'mut-'));
      fs.mkdirSync(path.join(dir, 'src'));
      fs.writeFileSync(path.join(dir, 'src/pdf-size-split.js'), text.replace(from, to));
      for (const f of ['pdf-pages.js', 'pdf-reach.js']) fs.copyFileSync(path.join(HERE, '../src', f), path.join(dir, 'src', f));
      const M = await import(pathToFileURL(path.join(dir, 'src/pdf-size-split.js')).href);
      const r = await checkAll(M, { L, P, tmp: dir, quick: true });
      table.push(`${r.problems.length ? 'caught' : 'MISSED'}  ${what}: ${r.problems.length} problems${r.problems[0] ? ' — ' + r.problems[0].slice(0, 140) : ''}`);
      ok(r.problems.length > 0, `mutant "${what}" passed the checks`);
    }
    console.log('mutants:\n  ' + table.join('\n  '));
  }
  for (const r of rows) console.log(`  ${r.sample} @ ${r.limit.toLocaleString('en-US')} B: ${r.parts} parts (${r.over_alone} over alone), ${r.saves} saves, ${r.cpu_ms} ms CPU, largest part within the limit ${r.max_part_bytes.toLocaleString('en-US')} B${r.note ? ' — ' + r.note : ''}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  if (fails.length) { console.log(`split-pdf-size: ${fails.length} of ${count} failed:\n  ` + fails.join('\n  ')); process.exit(1); }
  console.log(`split-pdf-size: ${count} checks passed`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
