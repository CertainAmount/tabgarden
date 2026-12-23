#!/usr/bin/env node
// A page that sends the reader to XLS to XLSX first must read something that converter keeps. Two pages that list rules
// (data validation, conditional formatting) did not: the copy has no rules, so they answered "none" (2026-12-24).
//   node tests/convert-first.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TOOLS } from '../tools.mjs';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const writer = read('src/xls-xlsx-write.js');
// what each page needs from the copy, as the text the converter writes for it
const NEEDS = {
  'compare-excel-files': '<sheetData>', 'excel-to-markdown': '<sheetData>', 'fix-csv-for-excel': '<sheetData>', 'xlsx-to-csv': '<sheetData>',
  'unmerge-cells-and-fill': '<mergeCell ', 'extract-hyperlinks-from-excel': '<hyperlink ',
  'find-external-links-in-excel': '<externalReference', 'list-data-validation-rules-in-excel': '<dataValidation',
  'list-conditional-formatting-rules-in-excel': '<conditionalFormatting',
};
const NAMED = /XLS to XLSX|\/en\/xls-to-xlsx\//;
const WARNS = /does not help here|leaves [^.]* out|does not show/;
// sentences, a link's address and ".xls" left whole
const sentences = (t) => t.split(/(?<=[.:;)])\s+(?=[A-Z([`*-])|\n+/);
export function judge(id, text, kept) {
  const named = sentences(text).filter((x) => NAMED.test(x));
  if (!named.length) return null;
  if (!(id in NEEDS)) return `${id} names XLS to XLSX: say in NEEDS what it reads from the copy`;
  if (kept(NEEDS[id])) return null;
  const bad = named.find((x) => !WARNS.test(x));
  return bad ? `${id} sends the reader to XLS to XLSX, which does not write ${NEEDS[id]}: "${bad.trim().slice(0, 160)}"` : null;
}

const kept = (x) => writer.includes(x);
let seen = 0;
const problems = [];
for (const t of TOOLS) {
  if (t.id === 'xls-to-xlsx') continue;
  const strings = [], walk = (v) => { if (typeof v === 'string') strings.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  walk({ ...t, uses: 0, next: 0, id: 0 });
  const page = `content/en/${t.id}.md`;
  const text = strings.join('\n') + '\n' + (fs.existsSync(new URL(`../${page}`, import.meta.url)) ? read(page) : '');
  if (NAMED.test(text)) seen++;
  const p = judge(t.id, text, kept); if (p) problems.push(p);
}
assert.deepEqual(problems, []);
assert.ok(seen >= 8, `${seen} pages name the converter: the search is broken`);
for (const part of ['<sheetData>', '<mergeCell ', '<hyperlink ']) assert.ok(kept(part), `the converter writes ${part}`);
for (const part of ['<dataValidation', '<conditionalFormatting', '<externalReference']) assert.ok(!kept(part), `${part}: the converter writes it now, the pages can say so`);
// the sentences of before this check are caught
const OLD = 'x.xls is an Excel 97–2003 workbook (.xls), which this page does not read. Save it as .xlsx in Excel, or with XLS to XLSX on this site, and choose that copy.';
for (const id of ['list-data-validation-rules-in-excel', 'list-conditional-formatting-rules-in-excel']) assert.match(judge(id, OLD, kept) || '', /sends the reader/);
assert.match(judge('list-data-validation-rules-in-excel', 'To read an `.xls` here, first convert it with [XLS to XLSX](/en/xls-to-xlsx/).', kept) || '', /sends the reader/);
assert.match(judge('another-page', 'Use XLS to XLSX.', kept) || '', /say in NEEDS/);
console.log(`convert-first: ${seen} pages name XLS to XLSX, each reads what it writes or says that it does not help`);
