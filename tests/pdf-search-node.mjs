// Search Text in Multiple PDFs in Node: the reader (src/pdf-search-read.js) with the same PDF.js release this site ships
// (pdfjs-dist, its legacy build for Node, which runs PDF.js's worker code on the same thread as the page's worker does),
// its character maps from node_modules, no standard font files (not needed to read text). Used by tests/pdf-search.mjs,
// the measures of research/search-multiple-pdfs/ and the shared hostile check (TOOL_TESTS hostile).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareTerms, compile, LIMITS as MATCH } from '../src/pdf-search.js';
import { searchFile, scanFile, decryptForCount, LIMITS } from '../src/pdf-search-read.js';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let lib = null;
class NoFontData { async fetch() { throw new Error('standard font files are not needed to read text'); } }
export async function pdfjs() {
  if (!lib) {
    const m = await import(pathToFileURL(path.join(SITE, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href);
    m.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(SITE, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
    lib = m;
  }
  return lib;
}
export const nodeOptions = (cmaps = true) => ({ cMapUrl: cmaps ? path.join(SITE, 'node_modules/pdfjs-dist/cmaps') + path.sep : undefined, cMapPacked: true, StandardFontDataFactory: NoFontData, useSystemFonts: false });
// the library the page's worker loads to decrypt an encrypted file for counting its text (@cantoo/pdf-lib, as Unlock PDF)
let PL = null;
export const decrypt = async (bytes) => { PL ||= await import(pathToFileURL(path.join(SITE, 'node_modules/@cantoo/pdf-lib/dist/pdf-lib.esm.min.js')).href); return decryptForCount(PL, bytes); };
export const blobOf = (bytes) => new Blob([bytes]);
export const fileBlob = (p) => fs.openAsBlob(p);
// a path, bytes, a Blob, or a stand-in of a file too large to make (tests/hostile-seeds/limits.mjs bigFile: a size and
// slice, given as it is, as the page gives the reader a chosen File) -> what the reader is given
export const asBlob = async (file) => (typeof file === 'string' ? fileBlob(file) : file instanceof Blob || (file && !ArrayBuffer.isView(file) && typeof file.slice === 'function' && typeof file.size === 'number') ? file : blobOf(file));

// one file searched for the words (one per line in `words`) -> { terms, result, pages: [{ page, counts, across, hits, … }] }
export async function search(file, words, { matchCase = false, wholeWord = false, context, keep = Infinity, pageRows = Infinity, limits = LIMITS, cmaps = true, decrypting = true } = {}) {
  const lib = await pdfjs();
  const t = prepareTerms(words, { matchCase });
  if (t.error) return { terms: t, error: t.error };
  const m = compile(t.terms);
  const pages = [];
  let left = keep;
  const blob = await asBlob(file);
  const result = await searchFile(lib, blob, m, { matchCase, wholeWord, context }, { options: nodeOptions(cmaps), limits, decrypt: decrypting ? decrypt : null, keep: () => Math.min(left, pageRows), onPage: async (p) => { pages.push(p); if (p.hits) left -= p.hits.length; } });
  const totals = new Array(t.terms.length).fill(0), across = new Array(t.terms.length).fill(0);
  for (const p of pages) if (p.counts) p.counts.forEach((n, i) => { totals[i] += n; across[i] += p.across[i]; });
  return { terms: t, result, pages, totals, across };
}
export async function scan(file, { limits = LIMITS } = {}) {
  const lib = await pdfjs();
  const blob = await asBlob(file);
  return scanFile(lib, blob, nodeOptions(), limits);
}
// the shared hostile check: bytes in, the reader's answer out (it must not throw nor run away); the finds kept with their
// text as the page's worker keeps them (matches.csv: up to LIMITS.pageRows a page)
export async function readBytes(bytes) {
  const r = await search(bytes, 'a\nthe', { pageRows: MATCH.pageRows });
  // (a file refused comes back in result.error: a refusal, as the page shows it, not a result)
  const e = r.error || (r.result && r.result.error);
  return e ? { error: e } : { result: r.result, totals: r.totals };
}
