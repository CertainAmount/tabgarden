// Remove Hyperlinks from Excel: what the page's sentences for one made-up workbook must hold, used by
// tests/xlsx-hyperstrip.mjs and by research/remove-hyperlinks-from-excel/mutate.mjs (the same rules for the page and for
// each broken copy of it). pageRules(T, P)(file, expected, result) gives the rules not met, as words. P: the page's
// functions (why, doneLine, doneRows, leftLines). Each count that is not 0 is looked for as its own sentence or table row
// with its number (the words before the number, then the number), so a count said by another sentence with the same
// number does not stand in for it.
const SENTENCE = {
  leftInside: 'hsLeftInside', leftNoValue: 'hsLeftNoValue', leftShared: 'hsLeftShared', leftArray: 'hsLeftArray', leftMetadata: 'hsLeftMetadata', leftOdd: 'hsLeftOdd',
  cellsOff: 'hsLeftCellsOff', formulasOff: 'hsLeftFormulasOff', shapesOff: 'hsLeftShapesOff', missingTarget: 'hsMissing', orphanRels: 'hsOrphans',
  lookOwnFont: 'hsLookOwn', lookNoStyle: 'hsLookNone', lookCap: 'hsLookCap', names: 'hsNames', vml: 'hsVml',
  diagramLinks: 'hsDiagrams', tableFormulas: 'hsTableFormulas', tableFormulasInCells: 'hsTableFormulasInCells', shapesUnlisted: 'hsLeftUnlisted',
};
const ROW = { cellLinks: 'hsDidCells', formulas: 'hsDidFormulas', shapeLinks: 'hsDidShapes', hoverLinks: 'hsDidHover', lookChanged: 'hsDidLook', leftOver: 'hsDidLeft', leftElse: 'hsDidLeftElse' };
const LEFT_FORMULAS = ['formulas', 'leftInside', 'leftNoValue', 'leftShared', 'leftArray', 'leftMetadata', 'leftOdd'];

// the numbers on the three kinds before Remove hyperlinks (P.labels, from the list read and the copy's worker's counts)
// against what the copy with every kind chosen then says: cell links taken out; HYPERLINK formulas turned into values
// and left, by reason; click and pointing links taken off shapes, pictures and charts. labelRules(P)(file, rows, pre, x)
export function labelRules(P) {
  return (file, rows, pre, x) => {
    const n = P.labels({ rows, pre }), k = x.counts, out = [];
    const want = { cells: k.cellLinks, formulas: LEFT_FORMULAS.reduce((a, c) => a + k[c], 0), shapes: k.shapeLinks + k.hoverLinks };
    for (const c of ['cells', 'formulas', 'shapes']) if (n[c] !== want[c]) out.push(`${file}: the ${c} kind says ${n[c]} before, the copy ${want[c]}`);
    return out;
  };
}

export function pageRules(T, P) {
  const head = (key, n) => T[key].slice(0, T[key].indexOf('{n}')) + n.toLocaleString('en-US');
  return (file, e, x) => {
    const out = [];
    if (e.refuse) {
      const t = P.why(file, x.error);
      if (!t.startsWith(file)) out.push(`${file}: the refusal does not name the file: ${t}`);
      if (e.refuse !== 'damaged' && t === T.hsDamaged.replace('{file}', file)) out.push(`${file}: refused as ${e.refuse}, said as damaged`);
      return out;
    }
    const k = x.counts;
    const line = P.doneLine(x, 'c.xlsx');
    const n = k.cellLinks + k.formulas + k.shapeLinks + k.hoverLinks;
    const left = k.leftOver + k.leftElse;
    // nothing changed: the sentence of nothing taken out, and (2026-12-21) when links are left, the same «still has N»
    // as after a copy, not a sentence that reads as if the file had none
    if (!x.changed.length) {
      const want = left ? T.hsDoneNothingLeft.replace('{out}', 'c.xlsx').replace('{left}', left.toLocaleString('en-US')) : T.hsDoneNothing.replace('{out}', 'c.xlsx');
      if (line !== want) out.push(`${file}: nothing changed, ${left} left, said as: ${line}`);
    } else {
      if (!line.includes(`links taken out: ${n.toLocaleString('en-US')}.`)) out.push(`${file}: the line does not count the links taken out (${n}): ${line}`);
      if (left ? !line.includes(`still has ${left.toLocaleString('en-US')}`) : !line.includes('no hyperlinks left')) out.push(`${file}: the line does not say the links left (${left}): ${line}`);
      // (the copy's name: outName(name, leftAll(counts)), some-hyperlinks-left when it is not 0)
      if (P.leftAll(k) !== left) out.push(`${file}: the links left the copy's name goes by: ${P.leftAll(k)}, not ${left}`);
    }
    const rows = P.doneRows(x).map((r) => r.join(' = '));
    for (const [c, key] of Object.entries(ROW)) {
      if (!k[c] && c !== 'leftOver') continue;
      const want = `${T[key]} = ${k[c].toLocaleString('en-US')}`;
      if (!rows.includes(want)) out.push(`${file}: ${c} not in the table as «${want}»`);
    }
    const said = P.leftLines(x);
    for (const [c, key] of Object.entries(SENTENCE)) {
      if (!k[c]) continue;
      const h = head(key, k[c]);
      if (!said.some((l) => l.startsWith(h) && !/^,?[0-9]/.test(l.slice(h.length)))) out.push(`${file}: ${c} (${k[c]}) not said as «${h}…»`);
    }
    if (k.calcChain && !said.includes(T.hsCalc)) out.push(`${file}: the calculation chain not said`);
    if (x.macros && !said.includes(T.hsMacros)) out.push(`${file}: macros not said`);
    return out;
  };
}
