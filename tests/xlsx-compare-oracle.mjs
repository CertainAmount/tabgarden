// Pairs of workbooks with the answer known before any comparing, for lining up rows (tests/xlsx-compare.mjs): nothing
// here reads the page's code. Each pair is one sheet: a header and rows that each start with an id of their own,
// four values and a formula (=B<row>*2 with its saved result). The newer sheet is the older one with rows taken out,
// rows put in (values no other row has: ids n…, numbers over 5,000, the name zz…, the letter w) and cells of kept rows
// changed (one or two of B to E). The answer is counted from those steps: rows added, rows removed, cells changed in
// the rows kept (a changed B changes the result of F too: two cells).
// A row put in at the same place as a row taken out (no kept row between them) is a row typed over in place, which the
// page lists as changed cells; the steps never do that, so each answer has one reading.
// The random numbers come from a fixed seed (mulberry32): the same pairs on every run.
import { zip } from './hostile-seeds/common.mjs';

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
const X = '<?xml version="1.0" encoding="UTF-8"?>';
const PARTS = [
  { name: '[Content_Types].xml', data: `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>` },
  { name: '_rels/.rels', data: `${X}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
  { name: 'xl/workbook.xml', data: `${X}<workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="Rows" sheetId="1" r:id="rId1"/></sheets></workbook>` },
  { name: 'xl/_rels/workbook.xml.rels', data: `${X}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>` },
];
const COLS = ['A', 'B', 'C', 'D', 'E', 'F'];
const str = (ref, v) => `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;
const numc = (ref, v) => `<c r="${ref}"><v>${v}</v></c>`;
function book(rows) {
  const out = [`${X}<worksheet xmlns="${NS}"><sheetData>`, '<row r="1">', ...['ID', 'Qty', 'Name', 'Price', 'Flag', 'Double'].map((h, c) => str(COLS[c] + 1, h)), '</row>'];
  rows.forEach((x, k) => {
    const r = k + 2;
    out.push(`<row r="${r}">`, str('A' + r, x.id), numc('B' + r, x.qty), str('C' + r, x.name), numc('D' + r, x.price), str('E' + r, x.flag), `<c r="F${r}"><f>B${r}*2</f><v>${x.qty * 2}</v></c>`, '</row>');
  });
  out.push('</sheetData></worksheet>');
  return zip([...PARTS, { name: 'xl/worksheets/sheet1.xml', data: out.join('') }]);
}

// count pairs, from seed: [{ name, a, b, truth: { added, removed, cells } }]
export function oraclePairs(count, seed = 20261222) {
  const rand = rng(seed), int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const pairs = [];
  for (let t = 0; t < count; t++) {
    const n = int(8, 40);
    const old = Array.from({ length: n }, (_, k) => ({ id: `id${k}-${int(100, 999)}`, qty: int(1, 50), name: `nm${int(1, 20)}`, price: int(0, 9) * 1.5, flag: 'xyz'[int(0, 2)] }));
    // rows taken out, and cells changed in the rows kept
    const gone = new Set();
    for (let k = int(0, 3); k > 0; k--) gone.add(int(0, n - 1));
    const kept = old.map((x, i) => ({ ...x, i })).filter((x) => !gone.has(x.i));
    let cells = 0;
    const edited = new Set();
    for (let k = int(0, 4); k > 0 && kept.length; k--) {
      const x = kept[int(0, kept.length - 1)];
      if (edited.has(x.i)) continue;
      edited.add(x.i);
      const which = new Set([int(1, 4)]); if (rand() < 0.4) which.add(int(1, 4));
      for (const c of which) {
        if (c === 1) { x.qty += 1000; cells += 2; } // B and the result of F
        else if (c === 2) { x.name += 'b'; cells++; } else if (c === 3) { x.price += 0.25; cells++; } else { x.flag = x.flag.toUpperCase(); cells++; }
      }
    }
    // rows put in: a slot is a place between kept rows (0 = before the first); a slot where a row was taken out is
    // not used (no kept row between the two: a row typed over in place)
    const goneSlots = new Set();
    { let k = 0; for (let i = 0; i < n; i++) { if (gone.has(i)) goneSlots.add(k); else k++; } }
    const free = []; for (let s = 0; s <= kept.length; s++) if (!goneSlots.has(s)) free.push(s);
    const into = new Map();
    let added = 0;
    for (let k = int(0, 3); k > 0 && free.length; k--) {
      const s = free[int(0, free.length - 1)];
      into.set(s, (into.get(s) || 0) + 1); added++;
    }
    const nu = [];
    let made = 0;
    const put = (s) => { for (let k = into.get(s) || 0; k > 0; k--) { made++; nu.push({ id: `n${t}-${made}`, qty: 5000 + int(0, 999), name: `zz${made}`, price: 77.5, flag: 'w' }); } };
    kept.forEach((x, s) => { put(s); nu.push(x); });
    put(kept.length);
    pairs.push({ name: `o${t}`, a: book(old), b: book(nu), truth: { added, removed: gone.size, cells } });
  }
  return pairs;
}
