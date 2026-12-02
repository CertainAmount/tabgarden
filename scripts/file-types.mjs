// The file types the tools bring (tools.mjs FILE_TYPES), checked and put together for the tool pages (build.mjs puts
// the result into every tool page whose scripts load src/common.js, as <script id="file-types">, read there next to its
// own table EXT_TYPE). Throws, with a sentence, on:
//  - a line of no file tool;
//  - a tool written twice, or an extension written twice in one line (both are legal JavaScript and the later one
//    silently wins, so tools.mjs is read as text too), or a line not in the one-line form;
//  - an extension that is not lower-case letters and digits, or that an Object has by default (constructor, …);
//  - one that src/common.js's table or another line already names (a second value would change how that file is named
//    on every page): the sentence names both;
//  - a value that is not a type, or a type with capitals that the tool's own accept list does not write that way
//    (accept lists compare types exactly).
// fileTypesJson({ FILE_TYPES, TOOLS, toolsSource, commonSource }) -> the JSON text of all extensions -> types
export function fileTypesJson({ FILE_TYPES, TOOLS, toolsSource, commonSource }) {
  const stop = (m) => { throw new Error('tools.mjs FILE_TYPES: ' + m); };
  if (!FILE_TYPES || typeof FILE_TYPES !== 'object') stop('missing (export const FILE_TYPES = { <tool id>: { <extension>: <type> } })');
  // the source: one line per tool, "  '<id>': { <key>: '<type>', … },", each id and each key once
  const src = String(toolsSource || '').split('\n');
  const a = src.indexOf('export const FILE_TYPES = {'), b = a < 0 ? -1 : src.findIndex((l, k) => k > a && l === '};');
  if (a < 0 || b < 0) stop('not found as "export const FILE_TYPES = {" … "};" in tools.mjs');
  const ids = new Set();
  for (const l of src.slice(a + 1, b)) {
    if (!l.trim() || /^\s*\/\//.test(l)) continue;
    const m = /^  '([a-z0-9-]+)': \{([^{}]*)\},$/.exec(l);
    if (!m) stop(`a line not in the form "  '<tool id>': { <extension>: '<type>', … },": ${l.trim()}`);
    if (ids.has(m[1])) stop(`${m[1]} has two lines`);
    ids.add(m[1]);
    const keys = [...m[2].matchAll(/(?:^|,)\s*(?:([A-Za-z0-9_$]+)|'([^'\\]*)'|"([^"\\]*)")\s*:/g)].map((k) => k[1] || k[2] || k[3]);
    const twice = keys.find((k, i) => keys.indexOf(k) !== i);
    if (twice) stop(`${m[1]}: .${twice} written twice in its line`);
  }
  if (ids.size !== Object.keys(FILE_TYPES).length) stop(`the lines of the source (${ids.size}) and the tools of the value (${Object.keys(FILE_TYPES).length}) differ`);
  // src/common.js's own table, read as a value (quoted keys too)
  const core = /^const EXT_TYPE = (\{[^{}]*\});/m.exec(String(commonSource || ''));
  if (!core) stop('src/common.js has no one-line "const EXT_TYPE = { … };" to check against');
  let coreTypes;
  try { coreTypes = Function(`"use strict"; return (${core[1]});`)(); } catch (e) { stop('src/common.js EXT_TYPE could not be read: ' + e.message); }
  if (!coreTypes || typeof coreTypes !== 'object' || Object.values(coreTypes).some((v) => typeof v !== 'string')) stop('src/common.js EXT_TYPE is not a table of strings');
  const seen = new Map(Object.keys(coreTypes).map((k) => [k, 'src/common.js']));
  const all = {};
  for (const [id, types] of Object.entries(FILE_TYPES)) {
    const tool = TOOLS.find((x) => x.id === id);
    if (!tool || tool.kind === 'calc') stop(`'${id}' is not a file tool`);
    if (!types || typeof types !== 'object' || !Object.keys(types).length) stop(`${id}: no types`);
    const accepts = String(tool.accept || '').split(',');
    for (const [ext, type] of Object.entries(types)) {
      if (!/^[a-z0-9]+$/.test(ext) || ext in {}) stop(`${id}: extension '${ext}' (lower-case letters and digits, without the dot)`);
      if (typeof type !== 'string' || !/^[a-z]+\/[a-z0-9][a-z0-9.+-]*$/i.test(type)) stop(`${id}: ${ext}: '${type}' is not a type`);
      if (type !== type.toLowerCase() && !accepts.includes(type)) stop(`${id}: ${ext}: '${type}' has capitals its accept list does not write (types are compared exactly)`);
      if (seen.has(ext)) stop(`.${ext} is named by both ${seen.get(ext)} and ${id}`);
      seen.set(ext, id); all[ext] = type;
    }
  }
  return JSON.stringify(all);
}
