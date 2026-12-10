// The shared spreadsheet reader's reason for stopping at a limit (src/sheet-read: the words of its too-big detail), as
// the key of the sentence that names that limit and the limit's value. The pages that read workbooks with it say the
// reason in their own strings (<prefix><key>, with {limit} or {minutes}): Excel to CSV (xcLimit…), Excel to vCard
// (evSheetLimit…). L: the reader's limits, { sheet: src/sheet-read/xlsx.js LIMITS, zip: zip.js ZIP_LIMITS, xml: xml.js
// XML_LIMITS }, given by the page (this file imports nothing, so a page that fetches the reader only when a workbook
// is chosen still does).

// -> { key, limit, unit: 'n' | 'mib' } or { key: 'Time', minutes } or { key: 'Other' }
export function sheetLimit(detail, L = {}) {
  const d = String(detail || ''), S = L.sheet, Z = L.zip, X = L.xml;
  let m;
  if ((m = /more than (\d+) cells/.exec(d))) return { key: 'Cells', limit: +m[1], unit: 'n' };
  if ((m = /took more than (\d+) ms/.exec(d))) return { key: 'Time', minutes: +m[1] / 60000 };
  if ((m = /more than (\d+) characters/.exec(d))) return { key: 'Chars', limit: +m[1], unit: 'n' };
  if ((m = /expands to \d+ bytes \(limit (\d+)\)/.exec(d))) return { key: 'Part', limit: +m[1], unit: 'mib' };
  if ((m = /more than (\d+) entries in the ZIP/.exec(d))) return { key: 'Entries', limit: +m[1], unit: 'n' };
  const of = (key, v) => (typeof v === 'number' ? { key, limit: v, unit: 'n' } : { key: 'Other' });
  if (/claims a compression ratio/.test(d)) return of('Ratio', Z && Z.ratio);
  if (/too many merged/.test(d)) return of('Merges', S && S.merges);
  if (/too many sheets/.test(d)) return of('Sheets', S && S.sheets);
  if (/too many shared strings/.test(d)) return of('Strings', S && S.strings);
  if (/(a shared string|a cell value) is too long/.test(d)) return of('Text', S && S.text * 4);
  if (/^XML: too many attributes/.test(d)) return of('Attrs', X && X.attrs);
  if (/^XML: (text|comment|CDATA) too long/.test(d)) return of('XmlText', X && X.text);
  if (/^XML: nested too deep/.test(d)) return of('Depth', X && X.depth);
  if (/^XML: tag too long/.test(d)) return of('Tag', X && X.tag);
  return { key: 'Other' };
}
// a refusal for a limit: the reader's too-big, and a tag over the XML reader's limit (the reader calls that damaged)
export const overLimit = (code, detail) => code === 'too-big' || (code === 'damaged' && /^XML: tag too long/.test(String(detail || '')));
