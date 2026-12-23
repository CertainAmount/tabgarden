// What a saved PDF would still reach: every indirect object that can be come to from the trailer's /Root and /Info by
// following references. Used by dropUnreachable in src/pdf-pages.js (the page tools) and by src/pdf-meta.js.
//   - The places still to visit are kept in a list, not in nested calls. A chain of references (each bookmark's /Next, a
//     link from each page to the next one) is as long as the file makes it, and nested calls ended with "Maximum call
//     stack size exceeded" from about 2,600 bookmarks on (Node 24, 2026-12-23).
//   - With { raw: true } the references written inside a damaged object (PDFInvalidObject: pdf-lib keeps its bytes and
//     does not read them) are followed too. A damaged comment is saved again as it was, so what it draws with must stay.
// No browser APIs. L is the pdf-lib module (passed in). The functions named …Steps are generators that give the number of
// objects visited now and then, so a caller can count and let the page draw; the others run them to the end at once.

const EVERY = 2000; // objects between two counts

const digit = (c) => c >= 0x30 && c <= 0x39;
const white = (c) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0;
// the references "12 0 R" written in the bytes, as [object number, generation]: read backwards from each R (at most ten
// digits and twenty white-space characters a step), so the time is in step with the length
export function rawRefs(bytes) {
  const out = [];
  const back = (i, test, most) => { let k = i; while (k >= 0 && i - k < most && test(bytes[k])) k--; return k; };
  const num = (a, b) => { let n = 0; for (let i = a; i < b; i++) n = n * 10 + bytes[i] - 0x30; return n; };
  for (let i = 4; i < bytes.length; i++) {
    if (bytes[i] !== 0x52) continue; // R
    const next = bytes[i + 1];
    if (next !== undefined && !white(next) && !(next === 0x2f || next === 0x5b || next === 0x5d || next === 0x3c || next === 0x3e || next === 0x28 || next === 0x29 || next === 0x25)) continue; // a letter after it: a longer word
    const g1 = back(i - 1, white, 20), g0 = back(g1, digit, 10), n1 = back(g0, white, 20), n0 = back(n1, digit, 10);
    if (g1 === i - 1 || g0 === g1 || n1 === g0 || n0 === n1) continue;
    out.push([num(n0 + 1, n1 + 1), num(g0 + 1, g1 + 1)]);
  }
  return out;
}

// -> Set of the PDFRef objects reached (pdf-lib keeps one PDFRef per number and generation, so they can be compared)
export function* reachedSteps(L, doc, { raw = false } = {}) {
  const { PDFDict, PDFArray, PDFRef, PDFStream, PDFInvalidObject } = L;
  const ctx = doc.context, keep = new Set(), todo = [ctx.trailerInfo.Info, ctx.trailerInfo.Root];
  let n = 0;
  while (todo.length) {
    let v = todo.pop();
    if (v instanceof PDFRef) {
      if (keep.has(v)) continue;
      keep.add(v);
      if (++n % EVERY === 0) yield n;
      v = ctx.lookup(v);
      if (v instanceof PDFRef) { todo.push(v); continue; } // an object that is only a reference to another one (5 0 obj 7 0 R endobj)
    }
    const d = v instanceof PDFDict ? v : v instanceof PDFStream ? v.dict : null;
    if (d) { for (const [, x] of d.entries()) if (x instanceof PDFRef || x instanceof PDFDict || x instanceof PDFArray || x instanceof PDFStream) todo.push(x); }
    else if (v instanceof PDFArray) { for (let i = 0; i < v.size(); i++) { const x = v.get(i); if (x instanceof PDFRef || x instanceof PDFDict || x instanceof PDFArray || x instanceof PDFStream) todo.push(x); } }
    else if (raw && v instanceof PDFInvalidObject) for (const [num, gen] of rawRefs(v.data)) todo.push(PDFRef.of(num, gen));
  }
  return keep;
}

// takes every object out of the document that is not reached -> the Set of those that stay
export function* dropUnreachedSteps(L, doc, options) {
  const keep = yield* reachedSteps(L, doc, options);
  for (const [ref] of doc.context.enumerateIndirectObjects()) if (!keep.has(ref)) doc.context.delete(ref);
  return keep;
}

export function drain(steps) { for (;;) { const s = steps.next(); if (s.done) return s.value; } }
export const reached = (L, doc, options) => drain(reachedSteps(L, doc, options));
export const dropUnreached = (L, doc, options) => drain(dropUnreachedSteps(L, doc, options));
