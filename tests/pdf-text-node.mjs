// PDF to Text in Node: the reader (src/pdf-text.js) with the same PDF.js release this site ships (pdfjs-dist, its legacy
// build for Node), its character maps from node_modules, no standard font files (not needed to read text); the same
// Node set-up as Search Text in Multiple PDFs (tests/pdf-search-node.mjs). Used by tests/pdf-text.mjs, the measures and
// the comparison of research/pdf-to-text/ and the shared hostile check (TOOL_TESTS hostile).
import { pdfjs, nodeOptions, decrypt, asBlob } from './pdf-search-node.mjs';
import { textFile, fileEnd, READ } from '../src/pdf-text.js';

// one file's text file as the page writes it, with the reader's answer and each page's report
// -> { result, text, pages: [onPage reports] }
export async function fileText(file, { ranges = null, sep = true, join = false, limits = READ, cmaps = true, decrypting = true, stopAfter = Infinity } = {}) {
  const lib = await pdfjs();
  const blob = await asBlob(file);
  const pages = [], parts = [];
  let stopped = null;
  try {
    const result = await textFile(lib, blob, { ranges, sep, join, limits, options: nodeOptions(cmaps), decrypt: decrypting ? decrypt : null, onPage: async (p) => {
      pages.push(p); parts.push(p.text);
      if (pages.length >= stopAfter) { stopped = p; const e = new Error('stopped'); e.name = 'StopError'; throw e; }
    } });
    if (!result.error) parts.push(fileEnd({ declared: result.declared, missing: result.missing }));
    return { result, text: parts.join(''), pages };
  } catch (e) {
    if (!stopped) throw e;
    parts.push(fileEnd({ how: 'stopped', page: stopped.page, pages: stopped.pages }));
    return { result: { stopped: true }, text: parts.join(''), pages };
  }
}
// the shared hostile check: bytes in, the reader's answer out (it must not throw nor run away); the text kept as the
// page keeps it
export async function readBytes(bytes) {
  const r = await fileText(bytes);
  // (with the pages each report gave as over the letter limit, as the page lists them)
  return r.result.error ? { error: r.result.error } : { result: r.result, length: r.text.length, over: r.pages.filter((p) => p.over).map((p) => p.page) };
}
