// Remove Hyperlinks from Excel in Node: every made-up workbook (research/remove-hyperlinks-from-excel/make_samples.py)
// written through src/xlsx-hyperstrip.js under five choices (all kinds; all with the plain look; cell links only;
// HYPERLINK formulas only; shape links only), and each copy judged by research/remove-hyperlinks-from-excel/check.py
// (Python's zipfile, ElementTree and re, nothing shared with the page) against its original, the counts the engine gave
// and the answers make_samples.py wrote down. The workbooks Excel saved in fixtures/public-samples/xlsx-hyperlinks and
// xlsx-external-links are judged the same way. Then: the samples reach the branches they are made for (each reason a
// formula is left, the keys that repeat, the relationships kept because another element names them), the file given is
// not changed, the refusals and the page's sentences for them, each limit with one input over it, the pieces (one
// HYPERLINK call, the fate of a formula cell), the page's list of links marked removed or left, the planted bugs of
// mutation.csv, the measured numbers on the page (measure.csv), and the time against the number of links, formulas and
// shapes (tests/timing.mjs, twice the size).
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs';
import crypto from 'crypto';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { linear } from './timing.mjs';
import { partsKept } from './zip-parts.mjs';
import { pageCode } from './hostile-seeds/limits.mjs';
import { zip } from './hostile-seeds/common.mjs';
import { pageRules, labelRules } from './xlsx-hyperstrip-rules.mjs';
import { over } from './hostile-seeds/remove-hyperlinks-from-excel.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ID = 'remove-hyperlinks-from-excel';
const RES = path.join(ROOT, 'research', ID);
// (each folder written out whole: tests/scope.mjs ties a change of a public-samples folder to the tests that name it)
const PUB_LINKS = path.join(ROOT, '..', 'fixtures/public-samples/xlsx-hyperlinks'), PUB_EXTERNAL = path.join(ROOT, '..', 'fixtures/public-samples/xlsx-external-links');
const E = await import(path.join(ROOT, 'src/xlsx-hyperstrip.js'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

// the limits are Break Links in Excel's (the same values, said the same way)
{
  const B = await import(path.join(ROOT, 'src/xlsx-break-limits.js'));
  for (const k of Object.keys(E.LIMITS)) eq(E.LIMITS[k], B.LIMITS[k], `LIMITS.${k} is Break Links in Excel's`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-hs-'));
const DEV = path.join(tmp, 'samples');
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV, '--heavy'], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const bytes = (f) => new Uint8Array(fs.readFileSync(f));
const D = (f) => path.join(DEV, f);
const tools = await import(path.join(ROOT, 'tools.mjs'));
const T = { ...tools.UI.en, ...tools.TOOLS.find((t) => t.id === ID).strings.en };
const safe = await import(path.join(ROOT, 'src/safe-out.js'));
const page = await pageCode(ID, ['MB', 'MiB', 'QUIET', 'WHY', 'limitWords', 'why', 'doneLine', 'doneRows', 'leftLines', 'outName', 'listName', 'extOf', 'REASON', 'keyOf', 'marks', 'FROM_WORD', 'csvCell', 'listCsv', 'KINDS', 'kindOf', 'bySheet', 'cellLinks', 'labels', 'leftAll'], { fileStem: safe.fileStem, csvFormula: safe.csvFormula });
// the sentence above the list read before (summary, with what it is made of)
const PS = await pageCode(ID, ['KINDS', 'kindOf', 'bySheet', 'cellLinks', 'labels', 'keptBefore', 'summary'], {});
const filled = (t, what) => ok(!/\{\w+\}|undefined|NaN|\[object|null/.test(t), `${what}: an empty fill: ${t}`);
const CHOICES = { all: {}, plain: { look: 'plain' }, cells: { formulas: false, shapes: false }, formulas: { cells: false, shapes: false }, shapes: { cells: false, formulas: false } };
const kept = (k) => Object.fromEntries(Object.entries(k).filter(([, v]) => typeof v === 'number'));

// ---------- every sample under five choices, judged by check.py ----------
const made = Object.keys(EXP).filter((f) => !f.startsWith('heavy/'));
const runs = {};
async function judgeAll(folder, files, out, { expected = true } = {}) {
  fs.mkdirSync(out, { recursive: true });
  const results = {};
  let copies = 0;
  for (const f of files) {
    const p = path.join(folder, f);
    for (const [ch, o] of Object.entries(CHOICES)) {
      const x = await E.removeHyperlinks(bytes(p), o);
      runs[`${f}|${ch}`] = x;
      if (x.error) continue;
      const ext = path.extname(f);
      const copy = Buffer.from(await x.blob.arrayBuffer());
      fs.writeFileSync(path.join(out, `${f.slice(0, -ext.length)}.${ch}${ext}`), copy);
      const d = partsKept(bytes(p), copy, { removed: x.removed, changed: x.changed }, `${f} ${ch}`); // what is left out or written again is what the engine names
      eq(x.copied, d.before - x.changed.length - x.removed.length, `${f} ${ch}: the parts said to be copied as they were`);
      results[`${f}|${ch}`] = kept(x.counts);
      copies++;
    }
  }
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results));
  const args = [folder, out, '--counts', path.join(out, 'results.json'), ...(expected ? ['--expected', path.join(DEV, 'expected.json')] : [])];
  const j = spawnSync('python3', ['-I', path.join(RES, 'check.py'), ...args], { encoding: 'utf8', timeout: 600000 });
  eq(j.status, 0, 'check.py on every copy:\n' + j.stdout + j.stderr);
  const m = /check\.py: (\d+) copies, (\d+) links taken out/.exec(j.stdout);
  eq(Number(m[1]), copies, 'check.py judged every copy');
  return { copies, removed: Number(m[2]) };
}
{
  const r = await judgeAll(DEV, made.filter((f) => !EXP[f].refuse), path.join(tmp, 'out'));
  for (const f of made) {
    const e = EXP[f], x = runs[`${f}|all`] || await E.removeHyperlinks(bytes(D(f)));
    if (e.refuse) { ok(x.error && x.error.code === e.refuse, `${f}: refused as ${e.refuse}: ${JSON.stringify(x.error || x.counts)}`); runs[`${f}|all`] = x; continue; }
    ok(!x.error, `${f}: ${JSON.stringify(x.error)}`);
    for (const [k, v] of Object.entries(e.counts)) eq(x.counts[k], v, `${f}: ${k}`);
    eq([x.format, x.macros, x.counts.calcChain], [e.format, e.macros, e.calcChain], `${f}: format, macros, calculation chain`);
    const p = runs[`${f}|plain`];
    for (const [k, v] of Object.entries(e.plain || {})) if (k !== 'newXfs') eq(p.counts[k], v, `${f} plain: ${k}`);
  }
  ok(r.copies >= 30 && r.removed >= 150, `${r.copies} copies, ${r.removed} links taken out`);
  lines.push(`${made.length} made-up workbooks (${made.filter((f) => EXP[f].refuse).length} refused): ${r.copies} copies under five choices judged by check.py (parts well-formed, every relationship id still found, content types, each cell's value, formula and style, the formulas turned into values, the drawings without their links and otherwise the same, untouched parts by their stored bytes, the counts): 0 problems, ${r.removed} links taken out`);
}
// the public workbooks (XlsxWriter's and Apache POI's test files), the same five choices: a file in both folders with the
// same bytes (sha256) taken once, and the ones saved by Excel counted from their docProps/app.xml
{
  const pub = path.join(DEV, 'public');
  fs.mkdirSync(pub);
  const names = [];
  // (a name in both folders with other bytes: the second one under external-)
  const seen = new Set();
  let files = 0;
  for (const [PUB, list] of [[PUB_LINKS, fs.readdirSync(PUB_LINKS)], [PUB_EXTERNAL, fs.readdirSync(PUB_EXTERNAL)]]) for (const f of list.filter((f) => f.endsWith('.xlsx')).sort()) {
    files++;
    const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(PUB, f))).digest('hex');
    if (seen.has(sha)) continue;
    seen.add(sha);
    const to = names.includes(f) ? `external-${f}` : f; fs.copyFileSync(path.join(PUB, f), path.join(pub, to)); names.push(to);
  }
  const apps = execFileSync('python3', ['-I', '-c', 'import sys,zipfile,re\nfor f in sys.argv[1:]:\n z=zipfile.ZipFile(f)\n a=z.read("docProps/app.xml").decode("utf-8") if "docProps/app.xml" in z.namelist() else ""\n m=re.search(r"<Application>([^<]*)",a)\n print(m.group(1) if m else "")', ...names.map((f) => path.join(pub, f))], { encoding: 'utf8' }).trim().split('\n');
  const byExcel = apps.filter((a) => a === 'Microsoft Excel').length;
  eq([files - names.length, names.length, byExcel], [4, 64, 62], 'the public workbooks: 4 files in both folders with the same bytes, 64 different, 62 of them saved by Excel');
  const r = await judgeAll(pub, names, path.join(tmp, 'pubout'), { expected: false });
  eq(r.copies, names.length * 5, 'every public workbook written under five choices');
  const all = names.map((f) => runs[`${f}|all`]);
  eq(all.filter((x) => x.counts.leftOver + x.counts.leftElse !== 0).length, 0, 'no public workbook keeps a link in its copy (where the reader looks and where it does not)');
  const sum = (k, ch = 'all') => names.reduce((a, f) => a + runs[`${f}|${ch}`].counts[k], 0);
  ok(sum('cellLinks') >= 60 && sum('shapeLinks') >= 20 && sum('lookChanged', 'plain') >= 10, `public: cell links ${sum('cellLinks')}, shape links ${sum('shapeLinks')}, cells given the Normal look ${sum('lookChanged', 'plain')}`);
  eq(runs['sharedhyperlink.xlsx|plain'].counts.lookChanged, 4, 'the localized Hyperlink style («Hipervínculo», builtinId 8) of a workbook Excel 16 saved: its 4 cells given the Normal look');
  lines.push(`${names.length} different public workbooks (XlsxWriter and Apache POI test files, ${byExcel} saved by Excel; ${files - names.length} more files repeat one in the other folder byte for byte): ${r.copies} copies judged by check.py, 0 problems; ${sum('cellLinks')} cell links and ${sum('shapeLinks')} shape links taken out, none left`);
}

// ---------- the samples reach the branches they are made for ----------
{
  const x = runs['k01-kinds.xlsx|all'];
  const at = (why) => x.left.filter((l) => l.why === why).map((l) => `${l.sheet}!${l.cell}`).sort();
  eq(at('inside'), ['Formulas!B13', 'Formulas!B5'], 'k01: HYPERLINK inside a longer formula (IF(…), …&"")');
  eq(at('noValue'), ['Formulas!B6'], 'k01: saved without its value');
  eq(at('shared'), ['Formulas!D1', 'Formulas!D2', 'Formulas!D3'], 'k01: a shared group with a cell without its value, every cell of it');
  eq([at('array'), at('metadata'), at('odd')], [['Formulas!E1'], ['Formulas!F1'], ['Formulas!G1']], 'k01: array formula, cm metadata, a value stored as shared text');
  eq(x.counts.leftOver, x.left.length, 'k01: the links the copy keeps are the formulas left, read again');
  eq(x.copy.rows.map((r) => `${r.sheet}!${r.cell}`).sort(), x.left.map((l) => `${l.sheet}!${l.cell}`).sort(), 'k01: the copy, read again, holds those formula cells and nothing else');
  eq(x.removed, ['xl/calcChain.xml'], 'k01: the calculation chain left out');
  eq(x.changed.sort(), ['[Content_Types].xml', 'xl/_rels/workbook.xml.rels', 'xl/charts/_rels/chart1.xml.rels', 'xl/charts/chart1.xml', 'xl/drawings/_rels/drawing1.xml.rels', 'xl/drawings/drawing1.xml', 'xl/worksheets/_rels/sheet1.xml.rels', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml'].sort(), 'k01: the parts written again');
  const sheet2 = await partOf(x.blob, 'xl/worksheets/sheet2.xml');
  { // every part not written again is copied as it was stored: the same method, CRC, sizes and compressed bytes
    const entries = (buf) => { const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); let e = buf.length - 22; while (dv.getUint32(e, true) !== 0x06054b50) e--;
      const out = new Map(); for (let p = dv.getUint32(e + 16, true), k = dv.getUint16(e + 10, true); k > 0; k--) { const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true), size = dv.getUint32(p + 20, true);
        const name = buf.subarray(p + 46, p + 46 + nl).toString('utf8'), at = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
        out.set(name, [dv.getUint16(p + 10, true), dv.getUint32(p + 16, true), size, dv.getUint32(p + 24, true), buf.subarray(at, at + size).toString('base64')]); p += 46 + nl + xl + cl; } return out; };
    const a = entries(fs.readFileSync(path.join(DEV, 'k01-kinds.xlsx'))), b = entries(Buffer.from(await x.blob.arrayBuffer()));
    const kept = [...a.keys()].filter((k) => !x.changed.includes(k) && !x.removed.includes(k));
    ok(kept.length >= 5, 'k01: parts not written again: ' + kept.join(' '));
    eq(kept.filter((k) => JSON.stringify(a.get(k)) !== JSON.stringify(b.get(k))), [], 'k01: every part not written again keeps its stored bytes (method, CRC, sizes, compressed data)');
  }
  ok(sheet2.includes('<c r="B1" s="1" t="inlineStr"><is><t xml:space="preserve">Example</t></is></c>'), 'k01: a text result kept as text typed in the cell: ' + sheet2.slice(0, 400));
  ok(sheet2.includes('<c r="B2" s="1"><v>5</v></c>') && sheet2.includes('<c r="B9" s="1" t="e"><v>#DIV/0!</v></c>'), 'k01: a number and an error value kept with their type');
  ok(sheet2.includes('<t xml:space="preserve">ten &amp; more</t>'), 'k01: a value written as CDATA kept, escaped');
  ok(sheet2.includes('<c r="C2" s="1" t="inlineStr">') && sheet2.includes('<f t="shared" ref="H1:H2" si="2">A16+1</f>'), 'k01: a shared group turned into values, another shared group left');
  const drawRels = await partOf(x.blob, 'xl/drawings/_rels/drawing1.xml.rels');
  ok(/Id="rIdImg"/.test(drawRels) && /Id="rIdC"/.test(drawRels), 'k01: the picture and chart relationships kept');
  eq((drawRels.match(/<Relationship [^>]*\/hyperlink"/g) || []).map((r) => r.match(/Id="([^"]+)"/)[1]), ['rIdLinked'], 'k01: of the hyperlink relationships of the drawing, only the one a picture\'s r:link names is kept');
  const chartRels = await partOf(x.blob, 'xl/charts/_rels/chart1.xml.rels');
  ok(!/<Relationship /.test(chartRels) && /<Relationships /.test(chartRels), 'k01: a relationships part left with none is kept');
  const two = await partOf(runs['k02-keys.xlsx|all'].blob, 'xl/worksheets/_rels/sheet2.xml.rels');
  ok(/Id="rIdShared"/.test(two) && !/Id="rId1"/.test(two), 'k02: an id also named by <picture> stays; the same rId1 as sheet One gone in each sheet on its own');
  const k02 = runs['k02-keys.xlsx|all'];
  eq([k02.counts.cellLinks, k02.counts.relsRemoved], [8, 5], 'k02: links of three sheets with the same cells and ids, each taken out once');
  const look = await partOf(runs['k04-look.xlsx|plain'].blob, 'xl/styles.xml');
  ok(/<cellXfs count="11">/.test(look), 'k04: four new cell formats, the count written: ' + look.match(/<cellXfs[^>]*>/));
  eq(runs['k03-none.xlsx|all'].changed, [], 'k03: no link: nothing written again');
  lines.push('the samples reach their branches: each reason a formula is left named by its cell, the copy read again holds those cells only, ids kept because another element names them, the parts written again');
}

// ---------- the file given is not changed; a Blob gives the same copy ----------
{
  const b = bytes(D('k01-kinds.xlsx')), before = Buffer.from(b);
  const x = await E.removeHyperlinks(b);
  ok(Buffer.from(b).equals(before), 'the bytes given are not changed');
  const xb = await E.removeHyperlinks(new Blob([b]));
  ok(Buffer.from(await xb.blob.arrayBuffer()).equals(Buffer.from(await x.blob.arrayBuffer())), 'a Blob gives the same copy as bytes');
  eq((await E.removeHyperlinks(b, { cells: false, formulas: false, shapes: false })).error.code, 'bad-input', 'nothing chosen is refused');
}

// ---------- the page's sentences: after Remove hyperlinks, and for each refusal ----------
{
  const rules = pageRules(T, page);
  for (const f of made) {
    const e = EXP[f];
    for (const ch of e.refuse ? ['all'] : Object.keys(CHOICES)) {
      const x = runs[`${f}|${ch}`];
      eq(rules(f, e, x), [], `${f} ${ch}: the page's sentences`);
      if (e.refuse) { filled(page.why(f, x.error), f); continue; }
      filled([page.doneLine(x, 'c.xlsx'), ...page.leftLines(x), ...page.doneRows(x).flat()].join('\n'), `${f} ${ch} sentences`);
    }
  }
  eq(page.outName('k01-kinds.xlsx', 9), 'k01-kinds-some-hyperlinks-left.xlsx', 'the copy\'s name when links are left');
  eq(page.outName('k05-macros.xlsm', 0), 'k05-macros-no-hyperlinks.xlsm', 'the copy\'s name keeps .xlsm');
  eq(page.listName('k01-kinds.xlsx'), 'k01-kinds-hyperlinks-removed.csv', 'the list\'s name');
  ok(page.leftLines(runs['k01-kinds.xlsx|all']).some((l) => l.includes('Formulas!B5') && l.includes('Formulas!B13')), 'the cells of a reason named');
  // the numbers on the three kinds before the copy are the copy's (k01: formulas 21 = 12 values + 9 left, shapes 8 =
  // 6 click + 2 pointing, where the table per sheet holds 5; k08: a chart title its only shape link)
  const X = await import(path.join(ROOT, 'src/xlsx-hyperlinks.js'));
  const labelled = labelRules(page);
  for (const f of made.filter((f) => !EXP[f].refuse)) {
    const read = await X.readHyperlinks(bytes(D(f))), pre = await E.previewLinks(bytes(D(f)));
    eq(pre.error, undefined, `${f}: the counts before the copy`);
    eq(labelled(f, read.rows, pre, runs[`${f}|all`]), [], `${f}: the kinds' numbers before = the copy's`);
    eq([pre.diagramLinks, pre.tableFormulas], [runs[`${f}|all`].counts.diagramLinks, runs[`${f}|all`].counts.tableFormulas], `${f}: SmartArt links and table formulas counted before as after`);
  }
  eq(page.labels({ rows: (await X.readHyperlinks(bytes(D('k01-kinds.xlsx')))).rows, pre: await E.previewLinks(bytes(D('k01-kinds.xlsx'))) }), { cells: 13, formulas: 21, shapes: 8, listed: 5 }, 'k01: the kinds\' numbers');
  // k08: links where the reader of the copy does not look are left, counted, and in the copy's name
  {
    const k = runs['k08-unlisted.xlsx|all'].counts;
    eq([k.leftOver, k.diagramLinks, k.tableFormulas, k.leftElse], [0, 1, 1, 2], 'k08 all: nothing the reader finds, a SmartArt link and a table formula left');
    const off = runs['k08-unlisted.xlsx|cells'].counts;
    // (2026-12-21: formulas not chosen either, so B2 keeps its HYPERLINK and the table's column formula is the same
    // link: counted once, with B2 in leftOver; was 3 here, the column counted twice)
    eq([off.shapesOff, off.shapesUnlisted, off.tableFormulas, off.tableFormulasInCells, off.leftOver, off.leftElse, page.leftAll(off)], [1, 1, 1, 1, 1, 2, 3], 'k08 cell links only: the chart title link left, not in the list; B2 and its column formula one link: 3 links left (B2, the chart title, SmartArt)');
    eq(page.outName('k08-unlisted.xlsx', page.leftAll(k)), 'k08-unlisted-some-hyperlinks-left.xlsx', 'k08: the copy\'s name says links are left');
    ok(page.leftLines(runs['k08-unlisted.xlsx|cells']).some((l) => l.startsWith('Of those, links in chart text')), 'k08 shapes not chosen: the chart link said');
    // nothing of the kinds chosen found, links left: «still has 3», not a sentence that reads as if there were none
    eq([runs['k08-unlisted.xlsx|cells'].changed, page.doneLine(runs['k08-unlisted.xlsx|cells'], 'c.xlsx')], [[], 'c.xlsx was not written: nothing of the kinds chosen was found to take out. The file still has 3; the notes below say which and why.'], 'k08 cell links only: nothing taken out, the links left counted');
    eq(page.leftLines(runs['k08-unlisted.xlsx|cells']).filter((l) => l.startsWith('Of those, columns whose cells')), ['Of those, columns whose cells keep their HYPERLINK formulas too, each counted once with those cells: 1.'], 'k08 cell links only: the column counted once said');
  }
  // k09: links only in SmartArt and a table column formula with no formula in its cells: the sentence before and the
  // line after say the file still has 2 (the same count as the notes)
  {
    const x = runs['k09-left-only.xlsx|all'], pre = await E.previewLinks(bytes(D('k09-left-only.xlsx')));
    eq([x.changed, x.counts.diagramLinks, x.counts.tableFormulas, x.counts.tableFormulasInCells, x.counts.leftOver, page.leftAll(x.counts)], [[], 1, 1, 0, 0, 2], 'k09: nothing to take out, 2 links left');
    eq(page.doneLine(x, 'c.xlsx'), 'c.xlsx was not written: nothing of the kinds chosen was found to take out. The file still has 2; the notes below say which and why.', 'k09: the line after says what is left');
    eq(page.leftLines(x).filter((l) => /SmartArt|Calculated column/.test(l)), ['Links in SmartArt graphics, left as they are: 1.', 'Calculated column formulas of tables with HYPERLINK in them, left in the table: 1.'], 'k09: the notes under it, 1 + 1');
    eq(PS.summary({ file: { name: 'k09-left-only.xlsx' }, rows: (await X.readHyperlinks(bytes(D('k09-left-only.xlsx')))).rows, pre }), 'k09-left-only.xlsx has no hyperlinks in its cells, HYPERLINK formulas, shapes, pictures or charts to take out. It still has 2 in places this page leaves as they are; the notes below say which.', 'k09: the sentence before says the file still has 2');
    eq(PS.summary({ file: { name: 'k03-none.xlsx' }, rows: [], pre: await E.previewLinks(bytes(D('k03-none.xlsx'))) }), 'k03-none.xlsx has no hyperlinks in its cells, HYPERLINK formulas, shapes, pictures or charts.', 'k03: no link anywhere: the sentence of none');
  }
  // k10: a link in an mc:Fallback with no mc:Choice counted (it was cut and not counted), a shape in two mc:Choice
  // branches and an mc:Fallback counted once; the column formula and its cells one link when formulas are not chosen
  {
    const a = runs['k10-alternate.xlsx|all'].counts, sh = runs['k10-alternate.xlsx|cells'].counts, fo = runs['k10-alternate.xlsx|shapes'].counts;
    const pre = await E.previewLinks(bytes(D('k10-alternate.xlsx'))), read = await X.readHyperlinks(bytes(D('k10-alternate.xlsx')));
    eq([a.shapeLinks, pre.shapeLinks, read.rows.filter((r) => r.from === 'shape').length], [3, 3, 3], 'k10: three shape links (two in an mc:Fallback alone, one in two mc:Choice branches and an mc:Fallback), counted as the list of links reads them (the copy, the count before it, the list)');
    eq([sh.shapesOff, sh.shapesUnlisted, sh.leftOver, sh.tableFormulasInCells, sh.leftElse, page.leftAll(sh)], [3, 0, 5, 1, 0, 5], 'k10 cell links only: the three shapes and B2, B3 left, the column formula with them: 5');
    eq([fo.shapeLinks, fo.formulasOff, fo.leftOver, fo.tableFormulasInCells, fo.leftElse, page.leftAll(fo)], [3, 2, 2, 1, 0, 2], 'k10 shapes only: B2 and B3 left with their column formula: 2');
    eq([a.formulas, a.leftOver, a.tableFormulasInCells, a.leftElse], [2, 0, 0, 1], 'k10 all: B2 and B3 values, the column formula left alone: 1');
  }
  const refused = made.filter((f) => EXP[f].refuse), said = new Set(refused.map((f) => page.why(f, runs[`${f}|all`].error).replace(f, '{file}')));
  eq([refused.length, said.size], [12, 10], 'the refused files: 12, in 10 different sentences (a cut-off file, a DOCTYPE and a bare compound-file header are all damaged)');
  lines.push(`the page's sentences for each made-up workbook under each choice: the links taken out and left, every count not 0 said with its number; ${refused.length} refused files, each named in its sentence, ${said.size} different sentences`);
}

// ---------- the list of links: each marked removed, or left with its reason ----------
{
  const X = await import(path.join(ROOT, 'src/xlsx-hyperlinks.js'));
  const f = 'k01-kinds.xlsx', read = await X.readHyperlinks(bytes(D(f)));
  const x = runs[`${f}|all`];
  const marks = page.marks(read.rows, x.copy.rows, x.left, { cells: true, formulas: true, shapes: true });
  eq(marks.filter((m) => m === T.hsMarkRemoved).length, read.rows.length - x.left.length, 'k01: removed = the links read but the formulas left');
  eq(marks.filter((m) => m.startsWith('Left: ')).length, x.left.length, 'k01: each formula left marked with its reason');
  const i5 = read.rows.findIndex((r) => r.cell === 'B5' && r.sheet === 'Formulas');
  eq(marks[i5], 'Left: part of a longer formula', 'k01: B5 marked with its reason');
  // a HYPERLINK whose address is worked out from other cells (B4) is counted by the list and turned into its value all the same
  ok(read.counts.computed >= 1 && !x.left.some((l) => l.sheet === 'Formulas' && l.cell === 'B4') && !x.copy.rows.some((r) => r.sheet === 'Formulas' && r.cell === 'B4'), 'k01: a HYPERLINK with its address from other cells counted by the list and turned into its value');
  // the list keeps its first rows only; the copy takes out every link all the same (the engine does not use the list)
  const few = await X.readHyperlinks(bytes(D(f)), { rowsLeft: 5 });
  ok(few.counts.over === read.rows.length - 5 && few.rows.length === 5, 'k01: a list of 5 rows counts the rest as over');
  eq(x.counts.leftOver, x.left.length, 'k01: every link is taken out whatever the list holds (only the formulas left by rule stay)');
  const xo = runs[`${f}|cells`];
  const mo = page.marks(read.rows, xo.copy.rows, xo.left, { cells: true, formulas: false, shapes: false });
  eq(mo.filter((m) => m === T.hsMarkOff).length, read.rows.filter((r) => r.from !== 'link').length, 'k01 cell links only: formulas and shapes marked as not chosen');
  const csv = page.listCsv(read.rows, marks);
  const text = Buffer.from(await csv.blob.arrayBuffer()).toString('utf8');
  ok(text.startsWith('﻿Sheet,Cell,Kind,Type,Text shown,Address,Place in this workbook,In the copy\r\n'), 'the list: its head, with a byte order mark for Excel');
  eq(text.trim().split('\r\n').length, read.rows.length + 1, 'the list: one line per link');
  // a link whose text starts with = is counted (the page notes it)
  const odd = page.listCsv([{ sheet: 'S', cell: 'A1', from: 'link', type: 'web', text: '=1+1', address: 'https://example.com/', location: '' }], ['Removed']);
  eq(odd.formulas, 1, 'a cell of the list that looks like a formula is counted');
}

// ---------- each limit: one input over it, refused with the limit in the page's sentence, quickly ----------
{
  const n = (x) => x.toLocaleString('en-US');
  const limitForms = (v) => [n(v), ...[[1e6, 'MB'], [1048576, 'MiB'], [1024, 'KiB']].filter(([u]) => v % u === 0).map(([u, w]) => `${n(v / u)} ${w}`)];
  eq(Object.keys(over.cases).map((k) => k.slice(7)).sort(), Object.keys(E.LIMITS).sort(), 'a case for every limit');
  for (const [k, c] of Object.entries(over.cases)) {
    const input = c.make();
    const t0 = process.cpuUsage();
    const x = await E.removeHyperlinks(input);
    const u = process.cpuUsage(t0), ms = (u.user + u.system) / 1000;
    ok(x.error && x.error.code === c.code, `${k}: refused as ${c.code}: ${JSON.stringify(x.error || x.counts)}`);
    const t = page.why('a.xlsx', x.error);
    const value = E.LIMITS[k.slice(7)];
    ok((c.shows && t.includes(c.shows)) || limitForms(value).some((f) => t.includes(f)), `${k}: the sentence holds the limit: ${t}`);
    ok(t.includes(c.what), `${k}: the sentence names what is over: ${t}`);
    ok(ms < 20000, `${k}: refused in ${ms.toFixed(0)} ms of processor time`);
  }
  lines.push(`each of the ${Object.keys(E.LIMITS).length} limits: one input over it, refused with the limit in the page's sentence`);
}

// ---------- heavy inputs: the big sheet written to its end, the bomb refused before it is read ----------
{
  const big = await E.removeHyperlinks(new Blob([bytes(D('heavy/h-big.xlsx'))]));
  eq([big.counts.cellLinks, big.counts.formulas, big.counts.leftOver], [EXP['heavy/h-big.xlsx'].cellLinks, EXP['heavy/h-big.xlsx'].formulas, 0], 'h-big: every link and formula taken out, none left');
  const bomb = await E.removeHyperlinks(bytes(D('heavy/h-bomb.xlsx')));
  eq(bomb.error, { code: 'too-big', detail: EXP['heavy/h-bomb.xlsx'].detail }, 'h-bomb: refused from the size it states');
  ok(page.why('h-bomb.xlsx', bomb.error).includes('2,048 MiB'), 'h-bomb: the sentence says 2,048 MiB');
}

// ---------- the pieces ----------
{
  const whole = ['HYPERLINK("a")', ' HYPERLINK("a","b") ', 'hyperlink(A1)', 'HYPERLINK("a)","b(")', "HYPERLINK('S )'!A1,1)", 'HYPERLINK(T[[#This Row],[a)]],1)', 'HYPERLINK(IF(A1,"x","y"),{1,2})'];
  const part = ['HYPERLINK("a")&""', 'IF(1,HYPERLINK("a"))', 'HYPERLINK("a")+HYPERLINK("b")', 'HYPERLINK("a"', 'SUM(1)', '"HYPERLINK(1)"', 'XHYPERLINK(1)'];
  eq(whole.map(E.wholeCall), whole.map(() => true), 'one HYPERLINK call and nothing else');
  eq(part.map(E.wholeCall), part.map(() => false), 'a longer formula, two calls, a call cut short, text in quotes');
  const cell = (o) => ({ t: '', cm: false, vm: false, hasV: true, ft: '', shared: null, text: 'HYPERLINK("a")', ...o });
  eq([cell({}), cell({ hasV: false }), cell({ ft: 'array' }), cell({ vm: true }), cell({ t: 's' }), cell({ text: 'A1&HYPERLINK("a")' }), cell({ text: 'SUM(1)' })].map((c) => E.fateOf(c, null, true)),
    ['freeze', 'noValue', 'array', 'metadata', 'odd', 'inside', null], 'the fate of a formula cell');
  eq(E.fateOf(cell({}), null, false), 'off', 'formulas not chosen');
  eq([E.fateOf(cell({ shared: '0' }), { text: 'HYPERLINK("a")', ok: true }, true), E.fateOf(cell({ shared: '0' }), { text: 'HYPERLINK("a")', ok: false }, true), E.fateOf(cell({ shared: '0' }), { text: 'A1+1', ok: true }, true)], ['freeze', 'shared', null], 'a shared formula by its group');
}

// ---------- planted bugs (mutation.csv, written by mutate.mjs): each caught ----------
{
  const [head, ...rows] = parseCsv(fs.readFileSync(path.join(RES, 'mutation.csv'), 'utf8'));
  const caught = rows.filter((r) => r[head.indexOf('caught')] === 'yes').length, all = rows.filter((r) => r[head.indexOf('file')]).length;
  eq(caught, all, 'mutation.csv: every planted bug caught');
  ok(all >= 20, `mutation.csv: ${all} planted bugs`);
  ok(rows.some((r) => /^src\/tools\//.test(r[0])), 'mutation.csv: the page\'s code broken too');
  lines.push(`mutation.csv: ${caught} of ${all} planted bugs caught (engine and page)`);
}

// ---------- the measured numbers on the page (measure.csv) ----------
{
  const [head, ...recs] = fs.readFileSync(path.join(RES, 'measure.csv'), 'utf8').trim().split('\n').map((l) => l.split(','));
  const c = (r, k) => r[head.indexOf(k)];
  const md = fs.readFileSync(path.join(ROOT, 'content/en/remove-hyperlinks-from-excel.md'), 'utf8');
  for (const r of recs) {
    const links = Number(c(r, 'links')).toLocaleString('en-US');
    const want = `${links} cell links and ${links} HYPERLINK formulas (a ${c(r, 'file_mb')} MB file) took ${Number(c(r, 'cpu_s')).toFixed(2)} s`;
    ok(md.includes(want), `the page: ${want}`);
  }
  const most = Math.max(...recs.map((r) => Number(c(r, 'peak_rss_mib'))));
  ok(md.includes(`${most.toLocaleString('en-US')} MiB`), `the page: the largest peak memory, ${most} MiB`);
  ok(md.includes(`Node ${c(recs[0], 'node').slice(1)}`) && md.includes(c(recs[0], 'date').replace(/^2026-12-(\d+)$/, 'December $1, 2026')), 'the page: the Node version and the date of the measure');
}

// ---------- the time against the input (twice the size) ----------
{
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const P = 'http://schemas.openxmlformats.org/package/2006/relationships', X = '<?xml version="1.0" encoding="UTF-8"?>';
  const A = 'http://schemas.openxmlformats.org/drawingml/2006/main', XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
  const bookOf = (rows, { links = '', rels = '', drawing = null, tail = '' } = {}) => zip([
    { name: '[Content_Types].xml', data: `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${drawing ? '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' : ''}</Types>` },
    { name: '_rels/.rels', data: `${X}<Relationships xmlns="${P}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `${X}<workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `${X}<Relationships xmlns="${P}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', data: `${X}<worksheet xmlns="${NS}" xmlns:r="${R}"><sheetData>${rows}</sheetData>${links ? `<hyperlinks>${links}</hyperlinks>` : ''}${tail}</worksheet>` },
    ...(rels ? [{ name: 'xl/worksheets/_rels/sheet1.xml.rels', data: `${X}<Relationships xmlns="${P}">${rels}</Relationships>` }] : []),
    ...(drawing ? [{ name: 'xl/drawings/drawing1.xml', data: drawing.xml }, { name: 'xl/drawings/_rels/drawing1.xml.rels', data: `${X}<Relationships xmlns="${P}">${drawing.rels}</Relationships>` }] : []),
  ]);
  const linked = (k) => { const r = [], l = [], s = []; for (let i = 1; i <= k; i++) { r.push(`<row r="${i}"><c r="A${i}" t="inlineStr"><is><t>Item ${i}</t></is></c></row>`); l.push(`<hyperlink ref="A${i}" r:id="rId${i}"/>`); s.push(`<Relationship Id="rId${i}" Type="${R}/hyperlink" Target="https://example.com/${i}" TargetMode="External"/>`); } return bookOf(r.join(''), { links: l.join(''), rels: s.join('') }); };
  await linear(ok, { name: 'cell links, each with its relationship', make: (k) => { const b = linked(k); return async () => { const x = await E.removeHyperlinks(b); if (x.error || x.counts.cellLinks !== k || x.counts.relsRemoved !== k) throw new Error(JSON.stringify(x.error || x.counts)); }; }, sizes: [10000, 20000], ratio: 3.2, cap: 120000 });
  const formulas = (k) => { const r = []; for (let i = 1; i <= k; i++) r.push(`<row r="${i}"><c r="A${i}" t="str"><f>HYPERLINK("https://example.com/${i}","Open ${i}")</f><v>Open ${i}</v></c></row>`); return bookOf(r.join('')); };
  await linear(ok, { name: 'HYPERLINK formulas turned into values', make: (k) => { const b = formulas(k); return async () => { const x = await E.removeHyperlinks(b); if (x.error || x.counts.formulas !== k) throw new Error(JSON.stringify(x.error || x.counts)); }; }, sizes: [10000, 20000], ratio: 3.2, cap: 120000 });
  const shared = (k) => { const r = [`<row r="1"><c r="A1" t="str"><f t="shared" ref="A1:A${k}" si="0">HYPERLINK("https://example.com/"&amp;ROW())</f><v>1</v></c></row>`]; for (let i = 2; i <= k; i++) r.push(`<row r="${i}"><c r="A${i}" t="str"><f t="shared" si="0"/><v>${i}</v></c></row>`); return bookOf(r.join('')); };
  await linear(ok, { name: 'one shared HYPERLINK formula over many cells', make: (k) => { const b = shared(k); return async () => { const x = await E.removeHyperlinks(b); if (x.error || x.counts.formulas !== k) throw new Error(JSON.stringify(x.error || x.counts)); }; }, sizes: [10000, 20000], ratio: 3.2, cap: 120000 });
  const shapes = (k) => { const o = [], s = []; for (let i = 1; i <= k; i++) { o.push(`<xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${i}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="1" cy="1"/><xdr:sp><xdr:nvSpPr><xdr:cNvPr id="${i + 1}" name="S${i}"><a:hlinkClick r:id="rId${i}"/></xdr:cNvPr><xdr:cNvSpPr/></xdr:nvSpPr><xdr:spPr/></xdr:sp><xdr:clientData/></xdr:oneCellAnchor>`); s.push(`<Relationship Id="rId${i}" Type="${R}/hyperlink" Target="https://example.com/${i}" TargetMode="External"/>`); } return bookOf('<row r="1"><c r="A1"><v>1</v></c></row>', { tail: '<drawing r:id="rIdD"/>', rels: `<Relationship Id="rIdD" Type="${R}/drawing" Target="../drawings/drawing1.xml"/>`, drawing: { xml: `${X}<xdr:wsDr xmlns:xdr="${XDR}" xmlns:a="${A}" xmlns:r="${R}">${o.join('')}</xdr:wsDr>`, rels: s.join('') } }); };
  await linear(ok, { name: 'links on shapes, each with its relationship', make: (k) => { const b = shapes(k); return async () => { const x = await E.removeHyperlinks(b); if (x.error || x.counts.shapeLinks !== k || x.counts.relsRemoved !== k) throw new Error(JSON.stringify(x.error || x.counts)); }; }, sizes: [5000, 10000], ratio: 3.2, cap: 120000 });
  const ranges = (k) => { const r = [], l = []; for (let i = 1; i <= k; i++) { r.push(`<row r="${i}"><c r="A${i}" s="0"><v>${i}</v></c></row>`); l.push(`<hyperlink ref="B${i}:C${i}" location="S!A1"/>`); } return bookOf(r.join(''), { links: l.join('') }); };
  await linear(ok, { name: 'links over ranges (each cell looked up in them, plain look)', make: (k) => { const b = ranges(k); return async () => { const x = await E.removeHyperlinks(b, { look: 'plain' }); if (x.error || x.counts.cellLinks !== k) throw new Error(JSON.stringify(x.error || x.counts)); }; }, sizes: [5000, 10000], ratio: 3.2, cap: 120000 });
  lines.push('time in step with cell links, HYPERLINK formulas, one shared formula, shape links and links over ranges (twice the size: under 3.2 times the processor time)');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`tests/xlsx-hyperstrip.mjs: ${n} checks`);

// ---------- helpers ----------
function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; continue; }
    if (ch === '"') q = true; else if (ch === ',') { row.push(f); f = ''; } else if (ch === '\n') { row.push(f); rows.push(row); row = []; f = ''; } else if (ch !== '\r') f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
// a part of a copy, read with Python's zipfile (another reader than the page's)
async function partOf(blob, name) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tg-hs-p-')), 'c.xlsx');
  fs.writeFileSync(f, Buffer.from(await blob.arrayBuffer()));
  return execFileSync('python3', ['-I', '-c', 'import sys,zipfile;sys.stdout.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]).decode("utf-8"))', f, name], { encoding: 'utf8' });
}
