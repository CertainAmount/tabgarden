// Convert Excel 1904 Date System to 1900: what the page's sentences for one made-up workbook must hold, used by
// tests/xlsx-date-system.mjs and by research/convert-excel-1904-date-system-to-1900/mutate.mjs (the same rules for
// the page and for each broken copy of it). pageRules(T, P)(file, expected, read) gives the rules not met, as words.
// P: the page's functions (summary, leftLines, chartLine, why). Each count that is not 0 is looked for as its own
// sentence with its number (the words before the number, then the number), so a count said by another sentence with
// the same number does not stand in for it. The file is named 'a.xlsx' in the summary, so a file name that holds
// "1900" or "ignored" cannot stand in for the words.
const SENTENCE = {
  formulaNumbers: 'dsLeftFormulas', generalNear: 'dsLeftGeneral', names: 'dsLeftNames', validationFormulas: 'dsLeftRuleFormulas', formatRules: 'dsLeftFormats',
  filters: 'dsLeftFilters', timeOnly: 'dsLeftTime', elapsed: 'dsLeftElapsed', outOfRange: 'dsLeftRange', badNumbers: 'dsLeftBad', unknownFormat: 'dsLeftUnknown',
  badStyle: 'dsLeftStyle', textDates: 'dsLeftText', isoDates: 'dsLeftIso', pivotCaches: 'dsLeftPivots', sparklineDates: 'dsLeftSparklines', slicers: 'dsLeftSlicers',
  externalLinks: 'dsLeftLinks', connections: 'dsLeftConnections', queryTables: 'dsLeftQueries', overMax1904: 'dsOverMax',
  localeDates: 'dsLocaleDates', conditionFormats: 'dsConditionFormats', localeSplit: 'dsLeftLocale', validationOddNumbers: 'dsLeftRuleNumbers',
};
// counted only for a 1904 workbook (the numbers a 1900 workbook keeps need no word) / only for a 1900 workbook
const ONLY_1904 = new Set(['formulaNumbers', 'generalNear', 'names', 'validationFormulas', 'validationOddNumbers', 'formatRules', 'filters']);
const ONLY_1900 = new Set(['overMax1904']);

export function pageRules(T, P) {
  const head = (key, n) => T[key].slice(0, T[key].indexOf('{n}')) + n.toLocaleString('en-US');
  return (file, e, s) => {
    const out = [];
    if (e.refuse) {
      const t = P.why(file, s.error);
      if (!t.startsWith(file)) out.push(`${file}: the refusal does not name the file: ${t}`);
      if (e.refuse !== 'damaged' && t === T.dsDamaged.replace('{file}', file)) out.push(`${file}: refused as ${e.refuse}, said as damaged`);
      return out;
    }
    const sum = P.summary(s, 'a.xlsx');
    const from = s.ignored ? 'ignored' : `counts its dates from ${s.system}`;
    if (!sum.includes(from)) out.push(`${file}: the summary does not say «${from}»: ${sum}`);
    if (s.counts.dates && !s.ignored && !sum.includes(`Date cells: ${s.counts.dates.toLocaleString('en-US')}`)) out.push(`${file}: the summary does not count the date cells: ${sum}`);
    if (s.ignored) return out;
    const said = P.leftLines(s);
    for (const [k, key] of Object.entries(SENTENCE)) {
      if (!s.counts[k] || (ONLY_1904.has(k) && s.system !== 1904) || (ONLY_1900.has(k) && s.system !== 1900)) continue;
      const h = head(key, s.counts[k]);
      if (!said.some((l) => l.startsWith(h) && !/^,?[0-9]/.test(l.slice(h.length)))) out.push(`${file}: ${k} (${s.counts[k]}) not said as «${h}…»`);
    }
    const charts = P.chartLine(s, null);
    if (s.counts.charts && !(charts && charts.startsWith(`Charts: ${s.counts.charts.toLocaleString('en-US')}.`))) out.push(`${file}: the charts (${s.counts.charts}) not said: ${charts}`);
    if (s.manual && !said.includes(T.dsManual)) out.push(`${file}: manual calculation not said`);
    if (s.macros && !said.includes(T.dsMacros)) out.push(`${file}: macros not said`);
    return out;
  };
}
