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
// An annotation belongs to the pages whose /Annots list it in the source file, not to the page its /P names (/P is
// optional and can be wrong). One that only left-out pages list is never copied: every reference to it from what is
// copied (a reply's /IRT, a pop-up's /Parent, a note's /Popup, a field's /Kids) is cut before copying; a reply then
// stays on its page as a plain note (its /RT goes too), and a pop-up whose note is gone is removed. A form field
// whose widgets are all on left-out pages is cut the same way, value and all, from the field tree that a kept
// widget reaches through /Parent.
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
  // 2) markers in place of references to pages (and page-tree nodes), everywhere reachable from the copied pages;
  // a reference to an annotation that only left-out pages list gets the cut marker instead, so it is not copied
  const annotPages = new Map(); // annotation ref -> page numbers in src whose /Annots list it
  pages.forEach((p, i) => { const an = p.node.Annots(); if (an) for (let j = 0; j < an.size(); j++) { const r = an.get(j); if (r instanceof PDFRef) { const k = r.toString(); if (!annotPages.has(k)) annotPages.set(k, new Set()); annotPages.get(k).add(i); } } });
  // a form field belongs to the pages that list its widgets (any depth below it): a widget on a kept page reaches its
  // field through /Parent, and from there the field's other branches through /Kids. A branch whose widgets are all
  // on left-out pages is cut like such an annotation, with its value (/V) and everything below it (review
  // 2026-11-29: root -> f2 /V stayed in the file with an empty /Kids). A field none of whose widgets is listed on
  // any page (a hidden field, or a /Kids that was empty in the file) gives no sign of a page and is kept.
  const fieldPages = new Map(); // field ref -> page numbers in src that list one of its widgets
  pages.forEach((pg, i) => {
    const an = pg.node.Annots(); if (!an) return;
    for (let j = 0; j < an.size(); j++) {
      let p = an.lookup(j);
      if (!(p instanceof PDFDict) || p.get(N('Subtype')) !== N('Widget')) continue;
      for (let depth = 0, at = new Set(); depth < 100; depth++) { // up the field tree, a loop in it stops the walk
        const up = p.get(N('Parent'));
        if (!(up instanceof PDFRef) || at.has(up.toString())) break;
        at.add(up.toString());
        const f = up.toString(); if (!fieldPages.has(f)) fieldPages.set(f, new Set()); fieldPages.get(f).add(i);
        p = src.context.lookup(up);
        if (!(p instanceof PDFDict)) break;
      }
    }
  });
  const kept = new Set(indices);
  const none = (m, k) => m.has(k) && ![...m.get(k)].some((i) => kept.has(i));
  // an annotation goes by the pages that list it; anything else that is a field, by the pages of its widgets
  const leftOut = (k) => (annotPages.has(k) ? none(annotPages, k) : none(fieldPages, k));
  const cut = N(`TgCut-${nonce}`);
  const seen = new Set();
  const handle = (v, set) => {
    if (v instanceof PDFRef) {
      const k = v.toString();
      if (pageIdx.has(k)) { set(mark(pageIdx.get(k))); undo.push(() => set(v)); return; }
      if (leftOut(k)) { set(cut); undo.push(() => set(v)); return; }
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
  const deadDests = new Set(), orphans = new Set(), cutFrom = new Map(); // dict -> keys whose annotation was cut
  const seen2 = new Set();
  const fix = (o, top) => {
    if (!o || seen2.has(o)) return;
    seen2.add(o);
    const d = asDict(o);
    const check = (v, set, del, pos, key) => {
      if (v === cut) { // an annotation of a left-out page: the entry goes (from an array: the element)
        del();
        if (d) { if (!cutFrom.has(d)) cutFrom.set(d, new Set()); cutFrom.get(d).add(key); }
        return;
      }
      if (v instanceof PDFName) {
        const m = re.exec(v.asString());
        if (!m) return;
        const i = Number(m[1]);
        if (newRef.has(i)) set(newRef.get(i));
        else if (o instanceof PDFArray && pos === 0) { set(PDFNull); deadDests.add(o); }
        else { del(); if (d && top && (d.has(N('Subtype')) || d.get(N('Type')) === N('Bead'))) orphans.add(top.toString()); }
      } else if (v instanceof PDFDict || v instanceof PDFArray || v instanceof PDFStream) fix(v, null);
    };
    if (d) for (const [k, v] of d.entries()) check(v, (nv) => d.set(k, nv), () => d.delete(k), undefined, k);
    else if (o instanceof PDFArray) for (let i = o.size() - 1; i >= 0; i--) check(o.get(i), (nv) => o.set(i, nv), () => (o.get(i) === cut ? o.remove(i) : o.set(i, PDFNull)), i);
  };
  for (const [ref, obj] of out.context.enumerateIndirectObjects()) fix(obj, ref);
  for (const pg of copied) fix(pg.node, pg.ref);
  // annotations on the copied pages are never orphans, even when their /P pointed elsewhere
  const onPage = new Set();
  for (const pg of copied) { const an = pg.node.Annots(); if (an) for (let j = 0; j < an.size(); j++) { const r = an.get(j); if (r instanceof PDFRef) onPage.add(r.toString()); } }
  for (const r of onPage) orphans.delete(r);
  // a reply whose note was cut is a plain note now (/RT means nothing without /IRT); a pop-up whose note was cut has
  // nothing to show and is removed from its page below
  for (const [dict, keys] of cutFrom) if (keys.has(N('IRT'))) dict.delete(N('RT'));
  const lostParent = (a) => a.get(N('Subtype')) === N('Popup') && !!cutFrom.get(a)?.has(N('Parent'));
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
      if (deadDest(a.lookup(N('Dest'))) || deadAction(a.lookup(N('A'))) || lostParent(a)) an.remove(j);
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
      else if (o instanceof PDFArray) for (let i = o.size() - 1; i >= 0; i--) { const v = o.get(i); if (v instanceof PDFRef && orphans.has(v.toString())) { o.remove(i); emptied.add(o); } else if (!(v instanceof PDFRef)) unhook(v); }
    };
    const emptied = new Set(); // arrays that lost an element here
    for (const [ref, obj] of out.context.enumerateIndirectObjects()) if (!orphans.has(ref.toString())) unhook(obj);
    // a field left with no widgets this way (its only widget named a left-out page in /P and no page listed it)
    // goes from its parent's /Kids with its value, and so on up the field tree
    let gone = new Set();
    const objs = [...out.context.enumerateIndirectObjects()];
    const kidsOf = (o) => { const d = asDict(o), k = d && d.get(N('Kids')); return k instanceof PDFArray ? k : k instanceof PDFRef && out.context.lookup(k) instanceof PDFArray ? out.context.lookup(k) : null; };
    for (const [ref, obj] of objs) { const k = kidsOf(obj); if (k && emptied.has(k) && k.size() === 0 && asDict(obj).get(N('Type')) !== N('Pages')) gone.add(ref.toString()); }
    for (let round = 0; gone.size && round < 100; round++) {
      const next = new Set();
      for (const [ref, obj] of objs) {
        const k = kidsOf(obj); if (!k || gone.has(ref.toString())) continue;
        const before = k.size();
        for (let i = k.size() - 1; i >= 0; i--) { const v = k.get(i); if (v instanceof PDFRef && gone.has(v.toString())) k.remove(i); }
        if (before && !k.size() && asDict(obj).get(N('Type')) !== N('Pages')) next.add(ref.toString());
      }
      gone = next;
    }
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

// Document info for a new file made with PDFDocument.create(): pdf-lib puts Producer, ModDate, Creator and
// CreationDate into it. Title, Author, Subject and Keywords come from the source; Creator and CreationDate keep the
// source's value or are removed when the source had none, so the only keys the new file can add are Producer and
// ModDate. src must be loaded with { updateMetadata: false } (otherwise pdf-lib has already added Creator and
// CreationDate to the source in memory). Other keys of the source are not copied.
export function copyInfo(L, src, out) {
  const { PDFDict, PDFName, PDFString, PDFHexString } = L;
  try {
    const t = src.getTitle(), a = src.getAuthor(), s = src.getSubject(), kw = src.getKeywords();
    if (t) out.setTitle(t); if (a) out.setAuthor(a); if (s) out.setSubject(s); if (kw) out.setKeywords([kw]);
  } catch { /* unusual info dictionary: leave it out */ }
  let from = null;
  try { const d = src.context.lookup(src.context.trailerInfo.Info); if (d instanceof PDFDict) from = d; } catch { /* no usable info */ }
  const info = out.getInfoDict();
  for (const k of ['Creator', 'CreationDate']) {
    const key = PDFName.of(k);
    let v = null;
    try { v = from && from.lookup(key); } catch { v = null; }
    if (v instanceof PDFString || v instanceof PDFHexString) info.set(key, v.clone());
    else info.delete(key);
  }
}
