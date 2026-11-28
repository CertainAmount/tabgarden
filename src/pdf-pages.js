// Page copying shared by Merge PDF, Split PDF and Organize PDF Pages. No browser APIs here, so the measuring
// scripts under research/ run the same code in Node.
// pdf-lib's copyPages follows every reference from a page, and a reference to another page of the same file (a link
// /Dest, an annotation's /P, a form field whose widgets sit on several pages, a reply's /IRT, an action's /Next, an
// article bead) makes it copy that page too, as a hidden page object outside the page tree. A page the user left
// out would then still be in the file, and a kept page could be stored twice. copyPagesClean() first puts a marker
// name in place of every such reference reachable from the pages being copied (undone afterwards, so the source can
// be copied again), copies, and then points each marker at the new copy of that page. Where the page was not
// copied: a link or GoTo action to it is removed, a /P entry is dropped, and an annotation that belonged to it
// (a widget of a field spanning pages, the comment a reply answers) is unhooked. Links that name their target
// (/Dest (chapter3)) are first resolved through the file's /Dests or /Names tree, which is not copied.
// L: the pdf-lib module (passed in, so pages without PDFs do not load it). dropUnreachable() then removes every
// object that the saved file would not reach from its catalog or document info.
export async function copyPagesClean(L, src, out, indices) {
  const { PDFDict, PDFArray, PDFName, PDFRef, PDFString, PDFHexString, PDFStream, PDFNull } = L;
  const N = (n) => PDFName.of(n);
  const pages = src.getPages();
  const pageIdx = new Map(pages.map((p, i) => [p.ref.toString(), i]));
  const nonce = Math.random().toString(36).slice(2, 10);
  const mark = (i) => N(`TgPage-${nonce}-${i}`); // i = page number in src, or -1 for a node of the page tree
  const undo = [];
  const asDict = (o) => (o instanceof PDFDict ? o : o instanceof PDFStream ? o.dict : null);
  // 1) named destinations of links on the copied pages -> explicit [page /Fit …] arrays
  const catalog = src.catalog;
  const lookupName = (name) => {
    let v = null;
    const old = catalog.lookup(N('Dests'));
    if (name instanceof PDFName) { if (old instanceof PDFDict) v = old.lookup(name); }
    else {
      const key = name.decodeText();
      const tree = catalog.lookup(N('Names')) instanceof PDFDict ? catalog.lookup(N('Names')).lookup(N('Dests')) : null;
      const seen = new Set();
      const find = (node) => {
        if (!(node instanceof PDFDict) || seen.has(node) || seen.size > 10000) return null; seen.add(node);
        const ns = node.lookup(N('Names'));
        if (ns instanceof PDFArray) for (let i = 0; i + 1 < ns.size(); i += 2) { const k = ns.lookup(i); if ((k instanceof PDFString || k instanceof PDFHexString) && k.decodeText() === key) return ns.lookup(i + 1); }
        const kids = node.lookup(N('Kids'));
        if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) { const r = find(kids.lookup(i)); if (r) return r; }
        return null;
      };
      v = find(tree);
      if (!v && old instanceof PDFDict) v = old.lookup(N(key));
    }
    if (v instanceof PDFDict) v = v.lookup(N('D'));
    return v instanceof PDFArray ? v : null;
  };
  const resolve = (holder, key) => {
    const v = holder.lookup(key);
    if (!(v instanceof PDFName || v instanceof PDFString || v instanceof PDFHexString)) return;
    const d = lookupName(v);
    if (!d) return;
    const orig = holder.get(key);
    holder.set(key, src.context.obj(d.asArray()));
    undo.push(() => holder.set(key, orig));
  };
  const resolveAction = (act, depth = 0) => {
    if (!(act instanceof PDFDict) || depth > 20) return;
    if (act.lookup(N('S')) === N('GoTo')) resolve(act, N('D'));
    const next = act.lookup(N('Next'));
    if (next instanceof PDFDict) resolveAction(next, depth + 1);
    else if (next instanceof PDFArray) for (let i = 0; i < next.size(); i++) resolveAction(next.lookup(i), depth + 1);
  };
  for (const i of indices) {
    const annots = pages[i].node.Annots();
    if (annots) for (let j = 0; j < annots.size(); j++) {
      const a = annots.lookup(j);
      if (!(a instanceof PDFDict)) continue;
      resolve(a, N('Dest'));
      resolveAction(a.lookup(N('A')));
    }
  }
  // 2) markers in place of references to pages (and page-tree nodes), everywhere reachable from the copied pages
  const seen = new Set();
  const handle = (v, set) => {
    if (v instanceof PDFRef) {
      const k = v.toString();
      if (pageIdx.has(k)) { set(mark(pageIdx.get(k))); undo.push(() => set(v)); return; }
      const t = src.context.lookup(v);
      if (t instanceof PDFDict && t.get(N('Type')) === N('Pages')) { set(mark(-1)); undo.push(() => set(v)); return; }
      visit(t);
    } else visit(v);
  };
  const visit = (o) => {
    if (!o || seen.has(o)) return;
    seen.add(o);
    const d = asDict(o);
    if (d) {
      const leaf = d.get(N('Type')) === N('Page');
      for (const [k, v] of d.entries()) { if (leaf && k === N('Parent')) continue; handle(v, (nv) => d.set(k, nv)); }
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) handle(o.get(i), (nv) => o.set(i, nv));
    }
  };
  for (const i of indices) visit(pages[i].node);
  let copied;
  try { copied = await out.copyPages(src, indices); } finally { for (const u of undo.reverse()) u(); }
  // 3) point the markers at the copies, or clean up where the page was not copied
  const re = new RegExp(`^/TgPage-${nonce}-(-?\\d+)$`);
  const newRef = new Map(indices.map((i, k) => [i, copied[k].ref]));
  const deadDests = new Set(), orphans = new Set();
  const seen2 = new Set();
  const fix = (o, top) => {
    if (!o || seen2.has(o)) return;
    seen2.add(o);
    const d = asDict(o);
    const check = (v, set, del, pos) => {
      if (v instanceof PDFName) {
        const m = re.exec(v.asString());
        if (!m) return;
        const i = Number(m[1]);
        if (newRef.has(i)) set(newRef.get(i));
        else if (o instanceof PDFArray && pos === 0) { set(PDFNull); deadDests.add(o); }
        else { del(); if (d && top && (d.has(N('Subtype')) || d.get(N('Type')) === N('Bead'))) orphans.add(top.toString()); }
      } else if (v instanceof PDFDict || v instanceof PDFArray || v instanceof PDFStream) fix(v, null);
    };
    if (d) for (const [k, v] of d.entries()) check(v, (nv) => d.set(k, nv), () => d.delete(k));
    else if (o instanceof PDFArray) for (let i = 0; i < o.size(); i++) check(o.get(i), (nv) => o.set(i, nv), () => o.set(i, PDFNull), i);
  };
  for (const [ref, obj] of out.context.enumerateIndirectObjects()) fix(obj, ref);
  for (const pg of copied) fix(pg.node, pg.ref);
  // annotations on the copied pages are never orphans, even when their /P pointed elsewhere
  const onPage = new Set();
  for (const pg of copied) { const an = pg.node.Annots(); if (an) for (let j = 0; j < an.size(); j++) { const r = an.get(j); if (r instanceof PDFRef) onPage.add(r.toString()); } }
  for (const r of onPage) orphans.delete(r);
  const deadDest = (x) => x instanceof PDFArray && deadDests.has(x);
  const deadAction = (act, depth = 0) => { // true: the action itself goes nowhere; dead parts of its /Next chain are cut
    if (!(act instanceof PDFDict) || depth > 20) return false;
    const next = act.lookup(N('Next'));
    if (next instanceof PDFDict && deadAction(next, depth + 1)) act.delete(N('Next'));
    else if (next instanceof PDFArray) { for (let i = next.size() - 1; i >= 0; i--) if (deadAction(next.lookup(i), depth + 1)) next.remove(i); }
    if (act.lookup(N('S')) !== N('GoTo')) return false;
    const dst = act.lookup(N('D'));
    return !dst || deadDest(dst) || (dst instanceof PDFArray && dst.get(0) === PDFNull);
  };
  for (const pg of copied) {
    pg.node.delete(N('B')); // article beads: the article threads themselves are not copied
    const an = pg.node.Annots();
    if (!an) continue;
    for (let j = an.size() - 1; j >= 0; j--) {
      const r = an.get(j), a = an.lookup(j);
      if (!(a instanceof PDFDict)) continue;
      if (r instanceof PDFRef && orphans.has(r.toString())) continue;
      if (deadDest(a.lookup(N('Dest'))) || deadAction(a.lookup(N('A')))) an.remove(j);
    }
  }
  // annotations of pages that were not copied (a widget of a field on several pages, the note a reply answers):
  // unhook them from whatever still points at them, so they are not saved
  if (orphans.size) {
    const seen3 = new Set();
    const unhook = (o) => {
      if (!o || seen3.has(o)) return;
      seen3.add(o);
      const d = asDict(o);
      if (d) for (const [k, v] of d.entries()) { if (v instanceof PDFRef && orphans.has(v.toString())) d.delete(k); else if (!(v instanceof PDFRef)) unhook(v); }
      else if (o instanceof PDFArray) for (let i = o.size() - 1; i >= 0; i--) { const v = o.get(i); if (v instanceof PDFRef && orphans.has(v.toString())) o.remove(i); else if (!(v instanceof PDFRef)) unhook(v); }
    };
    for (const [ref, obj] of out.context.enumerateIndirectObjects()) if (!orphans.has(ref.toString())) unhook(obj);
  }
  return copied;
}
export function dropUnreachable(L, doc) {
  const { PDFDict, PDFArray, PDFRef, PDFStream } = L;
  const ctx = doc.context, keep = new Set();
  const walk = (v) => {
    if (v instanceof PDFRef) { const k = v.toString(); if (keep.has(k)) return; keep.add(k); walk(ctx.lookup(v)); return; }
    const d = v instanceof PDFDict ? v : v instanceof PDFStream ? v.dict : null;
    if (d) for (const [, x] of d.entries()) walk(x);
    else if (v instanceof PDFArray) for (let i = 0; i < v.size(); i++) walk(v.get(i));
  };
  walk(ctx.trailerInfo.Root); walk(ctx.trailerInfo.Info);
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!keep.has(ref.toString())) ctx.delete(ref);
}

