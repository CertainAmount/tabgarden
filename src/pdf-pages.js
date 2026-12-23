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
// Not prevented: text inside a kept annotation's own content, such as a JavaScript action (/A /JS) of a kept button
// that names a left-out field (this.getField("…")), stays as written; only references between objects are followed.
// Pages also share lists of pictures, fonts and patterns, and the settings that keep a layer hidden: src/pdf-used.js takes
// what no copied page uses out of the lists, and brings the layer settings along (2026-12-24).
// L: the pdf-lib module (passed in, so pages without PDFs do not load it). dropUnreachable() then removes every
// object that the saved file would not reach from its catalog or document info.
import { dropUnreached } from './pdf-reach.js';
import { trimLists, markLayers, carryLayers } from './pdf-used.js';

// true: the calls nested too deep for the browser (a chain of notes, each an answer to the one listed after it, thousands
// long; the other way round each answer finds the note before it already copied). The walk
// below and pdf-lib's own copying follow such a chain by nested calls. The file is not damaged, so a tool must not say so
// (its sentence: pgTooDeep in tools.mjs). Chrome and Safari say "Maximum call stack size exceeded", Firefox "too much recursion".
export const isTooDeep = (e) => /call stack|too much recursion/i.test(String((e && e.message) || e));

// The array a named destination stands for ([page /Fit …]), or null: destinations(L, doc)(name), name a PDFName (looked up in
// the catalog's /Dests), a text string (in the /Names tree, then in /Dests) or the << /D [page /Fit …] >> such a name stands
// for, written at the link itself; anything else leads nowhere. The tree is read once for a document: a file
// of thousands of links that name their targets was walked from its root for each of them.
const named = new WeakMap();
export function destinations(L, doc) {
  const { PDFDict, PDFArray, PDFName, PDFString, PDFHexString } = L, N = (n) => PDFName.of(n), catalog = doc.catalog;
  let tree = null;
  const read = () => {
    const by = new Map(), seen = new Set(), names = catalog.lookup(N('Names')), todo = [names instanceof PDFDict ? names.lookup(N('Dests')) : null];
    while (todo.length) { // (in the order of the tree: the first of two equal names is the one that counts)
      const node = todo.pop();
      if (!(node instanceof PDFDict) || seen.has(node)) continue;
      seen.add(node);
      const once = (a) => a instanceof PDFArray && !seen.has(a) && !!seen.add(a); // (nodes may name one long list again and again)
      const ns = node.lookup(N('Names')), kids = node.lookup(N('Kids'));
      if (once(ns)) for (let i = 0; i + 1 < ns.size(); i += 2) { const k = ns.lookup(i); if (k instanceof PDFString || k instanceof PDFHexString) { const t = k.decodeText(); if (!by.has(t)) by.set(t, ns.lookup(i + 1)); } }
      if (once(kids)) for (let i = kids.size() - 1; i >= 0; i--) todo.push(kids.lookup(i));
    }
    return by;
  };
  return (name) => {
    const old = catalog.lookup(N('Dests'));
    let v = null;
    if (name instanceof PDFName) { if (old instanceof PDFDict) v = old.lookup(name); }
    else if (name instanceof PDFDict) v = name;
    else if (name instanceof PDFString || name instanceof PDFHexString) {
      if (!tree) { if (!named.has(doc)) named.set(doc, read()); tree = named.get(doc); }
      const key = name.decodeText();
      v = tree.get(key);
      if (!v && old instanceof PDFDict) v = old.lookup(N(key));
    }
    if (v instanceof PDFDict) v = v.lookup(N('D'));
    return v instanceof PDFArray ? v : null;
  };
}

// Which pages list an annotation, and which list a widget of a form field: read once for a list of pages (doc.getPages()
// gives the same array until a page is added or taken out). Read again for each new file, saving every page of a long file
// by itself took time in the square of its pages (2026-12-24).
const belongs = new WeakMap();
function ownersOf(L, src, pages) {
  if (belongs.has(pages)) return belongs.get(pages);
  const { PDFDict, PDFName, PDFRef } = L, N = (n) => PDFName.of(n);
  const pageIdx = new Map(pages.map((p, i) => [p.ref.toString(), i]));
  const annotPages = new Map(); // annotation ref -> page numbers in src whose /Annots list it
  pages.forEach((p, i) => { const an = p.node.Annots(); if (an) for (let j = 0; j < an.size(); j++) { const r = an.get(j); if (r instanceof PDFRef) { const k = r.toString(); if (!annotPages.has(k)) annotPages.set(k, new Set()); annotPages.get(k).add(i); } } });
  // a form field belongs to the pages that list its widgets (any depth below it): a widget on a kept page reaches its
  // field through /Parent, and from there the field's other branches through /Kids. A branch whose widgets are all
  // on left-out pages is cut like such an annotation, with its value (/V) and everything below it (review
  // 2026-11-29: root -> f2 /V stayed in the file with an empty /Kids). A field none of whose widgets is listed on
  // any page (a hidden field, or a /Kids that was empty in the file) gives no sign of a page and is kept.
  // A /Parent loop (f1 -> f2 -> f1, a broken file) makes every field in it an ancestor of every other one's widgets,
  // so each would belong to all their pages and none could go (review 2026-11-29, w.mjs loop): when the walk up
  // from a widget meets a loop, only the widget's own field gets its page.
  const fieldPages = new Map(); // field ref -> page numbers in src that list one of its widgets
  const fieldRef = new Map(); // field ref string -> the ref
  pages.forEach((pg, i) => {
    const an = pg.node.Annots(); if (!an) return;
    for (let j = 0; j < an.size(); j++) {
      let p = an.lookup(j);
      if (!(p instanceof PDFDict) || p.get(N('Subtype')) !== N('Widget')) continue;
      const chain = [];
      let loop = false;
      for (let depth = 0, at = new Set(); depth < 100; depth++) { // up the field tree
        const up = p.get(N('Parent'));
        if (!(up instanceof PDFRef)) break;
        if (at.has(up.toString())) { loop = true; break; }
        at.add(up.toString()); chain.push(up);
        p = src.context.lookup(up);
        if (!(p instanceof PDFDict)) break;
      }
      for (const up of loop ? chain.slice(0, 1) : chain) {
        const f = up.toString(); fieldRef.set(f, up);
        if (!fieldPages.has(f)) fieldPages.set(f, new Set()); fieldPages.get(f).add(i);
      }
    }
  });
  const facts = { pageIdx, annotPages, fieldPages, fieldRef };
  belongs.set(pages, facts);
  return facts;
}

// -> the copied pages (an array), with what a tool can say about them:
//   cleared: the form fields whose chosen option was on a page left out (their full names)
//   links: how many links went because their page is not among the copied ones; actions: how many buttons and other items
//     stay without their "go to page" action for that reason
//   unsure: the pages (from 0) on which something could not be read, so what they share with pages left out came along
//   layers: { hidden, lost } of carryLayers (src/pdf-used.js), null when the file has no layers
//   reached: the objects of the source that came along (a Set: an attached file that a note on the page holds, for example)
export async function copyPagesClean(L, src, out, indices) {
  const { PDFDict, PDFArray, PDFName, PDFRef, PDFString, PDFHexString, PDFStream, PDFNull } = L;
  const N = (n) => PDFName.of(n);
  const pages = src.getPages();
  // a page tree whose /Parent comes back to itself is damage: found here, or pdf-lib would follow it until the calls are too
  // deep and the page would speak of a long chain (isTooDeep)
  const sound = new Set();
  for (const i of indices) {
    const way = new Set(); let d = pages[i] && pages[i].node;
    while (d instanceof PDFDict && !sound.has(d)) { if (way.has(d)) throw new Error('the page tree comes back to itself through /Parent'); way.add(d); d = d.lookup(N('Parent')); }
    for (const x of way) sound.add(x);
  }
  const { pageIdx, annotPages, fieldPages, fieldRef } = ownersOf(L, src, pages);
  const nonce = Math.random().toString(36).slice(2, 10);
  const mark = (i) => N(`TgPage-${nonce}-${i}`); // i = page number in src, or -1 for a node of the page tree
  const undo = []; // changes to the source, undone after copying (also when something throws on the way)
  const cleared = new Set(); // radio button / check box fields whose chosen button was on a left-out page (value now /Off)
  const cut = N(`TgCut-${nonce}`);
  const asDict = (o) => (o instanceof PDFDict ? o : o instanceof PDFStream ? o.dict : null);
  let copied, layers;
  try {
    const trimmed = trimLists(L, src, indices, undo); // (first: it reads the source as it is)
    layers = markLayers(L, src, undo);
    // 1) named destinations of links on the copied pages -> explicit [page /Fit …] arrays
    const lookupName = destinations(L, src);
    const resolve = (holder, key) => {
      const v = holder.lookup(key);
      if (!(v instanceof PDFName || v instanceof PDFString || v instanceof PDFHexString)) return;
      const d = lookupName(v);
      if (!d) return;
      const orig = holder.get(key);
      holder.set(key, src.context.obj(d.asArray()));
      undo.push(() => holder.set(key, orig));
    };
    const acts = new Set(); // each action once: one whose /Next names itself twice has two ways on at every step
    const resolveAction = (first) => {
      const todo = [first];
      while (todo.length) {
        const act = todo.pop();
        if (!(act instanceof PDFDict) || acts.has(act)) continue;
        acts.add(act);
        if (act.lookup(N('S')) === N('GoTo')) resolve(act, N('D'));
        const next = act.lookup(N('Next'));
        if (next instanceof PDFDict) todo.push(next);
        else if (next instanceof PDFArray && !acts.has(next)) { acts.add(next); for (let i = 0; i < next.size(); i++) todo.push(next.lookup(i)); }
      }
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
    const kept = new Set(indices);
    const none = (m, k) => m.has(k) && ![...m.get(k)].some((i) => kept.has(i));
    // an annotation goes by the pages that list it; anything else that is a field, by the pages of its widgets
    const leftOut = (k) => (annotPages.has(k) ? none(annotPages, k) : none(fieldPages, k));
    // Radio buttons and check boxes (a /Btn field that is not a push button) whose buttons are on kept and left-out
    // pages: the field's value /V (and default /DV) is the appearance-state name of the button that is on, and /Opt
    // has one export value per button, in /Kids order. A button is on when the value is one of its state names and is
    // its /AS, or no button of the field has the value as /AS. With the left-out buttons cut, the value stays only when
    // a kept button was on; otherwise it becomes /Off (review 2026-11-29: /V /LEAK_RADIOST and its /Opt entry stayed).
    // /Off rather than removing the key: /V is inherited, so without it a reader would take a parent field's value,
    // and /Off is the value the PDF format gives "no button on". /Opt keeps the kept buttons' entries in the same
    // order. When /Opt is there, state names "0", "1", … are positions in it, so they are renumbered in the kept
    // buttons' /AP, /AS and the field's /V and /DV. Which button is on is decided from the names as they were before
    // renumbering (review 2026-11-29 round 3: /V /1 of a left-out middle button became the renumbered page-4 button's
    // value). If renumbering cannot be done cleanly (/Opt and /Kids differ in length, or a kept button's state names
    // the position of a left-out button), /Opt is removed: the kept buttons keep their state names and a reader uses
    // those as export values. A choice field's /Opt (/Ch) is the field's list of choices, not one per widget, and is
    // not touched. A value inherited from a parent field: the field gets its own /V (/DV) when its value changes, and
    // the parent's goes to /Off when no kept button under it, inheriting it, shows that state.
    // A value written as a text string, (Small) or (/Small) with the slash some writers put in, is read as the state
    // name Small; a value that has to change is written as a name. A value that becomes /Off this way is listed in
    // copied.cleared, so the tool can say that the saved file has no choice there.
    // Not covered: a state name that a left-out button shares with a kept one (one /AP dictionary for both, or the
    // same name such as /Yes) stays, as the kept button needs it; a parent value inherited by fields that are not
    // buttons is not changed.
    const stateNames = (w) => {
      const s = new Set();
      const ap = w.lookup(N('AP'));
      if (ap instanceof PDFDict) for (const k of ['N', 'D']) { const sub = asDict(ap.lookup(N(k))); if (sub) for (const [n] of sub.entries()) s.add(n.decodeText()); }
      const as = w.lookup(N('AS')); if (as instanceof PDFName) s.add(as.decodeText());
      s.delete('Off');
      return s;
    };
    const holderOf = (d, key) => { // the field dictionary whose own /V (/DV) d uses
      for (let x = d, n = 0, at = new Set(); x instanceof PDFDict && n < 100 && !at.has(x); n++) { at.add(x); if (x.get(key) !== undefined) return x; x = x.lookup(N('Parent')); }
      return null;
    };
    const inherited = (d, key) => holderOf(d, N(key))?.lookup(N(key));
    // a button field's value as a state name: a name as it is; a text string with the "/" some writers put before it
    // taken off (/V (/Small) means the state /Small: review 2026-12-03, a kept button that was on came out /Off)
    const nameText = (v) => (v instanceof PDFName ? v.decodeText() : v instanceof PDFString || v instanceof PDFHexString ? v.decodeText().replace(/^\//, '') : null);
    const asText = (w) => { const as = w.lookup(N('AS')); return as instanceof PDFName ? as.decodeText() : null; };
    const isGone = (r) => {
      if (!(r instanceof PDFRef)) return false;
      const k = r.toString();
      if (leftOut(k)) return true;
      const p = asDict(src.context.lookup(r))?.get(N('P')); // listed on no page, /P names a left-out page: unhooked below
      return !annotPages.has(k) && p instanceof PDFRef && pageIdx.has(p.toString()) && !kept.has(pageIdx.get(p.toString()));
    };
    const setU = (d, k, v) => { const o = d.get(k); if (v === undefined) d.delete(k); else d.set(k, v); undo.push(() => (o === undefined ? d.delete(k) : d.set(k, o))); };
    const plans = [];
    const parents = new Map(); // parent field whose value a changed field inherited -> keys
    // the full name of a field (its /T and its parents', joined by "."), for the sentence about cleared choices
    const fullName = (d) => { const parts = []; for (let x = d, n = 0, at = new Set(); x instanceof PDFDict && n < 100 && !at.has(x); n++) { at.add(x); const t = x.lookup(N('T')); if (t instanceof PDFString || t instanceof PDFHexString) parts.unshift(t.decodeText()); x = x.lookup(N('Parent')); } return parts.join('.'); };
    // 1: decide everything from the file as it is (no change yet)
    for (const [fk, fr] of fieldRef) {
      if (none(fieldPages, fk)) continue; // (first: a long form split page by page asks this of every field for each page)
      const f = src.context.lookup(fr);
      const kidsArr = f instanceof PDFDict ? f.lookup(N('Kids')) : null;
      if (!(kidsArr instanceof PDFArray) || inherited(f, 'FT') !== N('Btn')) continue;
      const ff = inherited(f, 'Ff');
      if (ff && typeof ff.asNumber === 'function' && ff.asNumber() & (1 << 16)) continue; // push button: no value
      const kids = kidsArr.asArray(), ws = kids.map((r) => asDict(src.context.lookup(r)));
      if (ws.some((w) => !w || w.get(N('T')))) continue; // not the field that holds the buttons
      const keep = kids.map((r) => !isGone(r));
      if (keep.every(Boolean) || !keep.some(Boolean)) continue;
      const keptAt = keep.flatMap((x, i) => (x ? [i] : []));
      const states = ws.map(stateNames);
      let rename = null, optTo; // old state name -> new; new /Opt (null: remove)
      const opt = f.lookup(N('Opt'));
      if (opt instanceof PDFArray) {
        const idx = /^(0|[1-9]\d*)$/;
        const used = keptAt.flatMap((i) => [...states[i]]).filter((s) => idx.test(s) && +s < kids.length);
        if (opt.size() !== kids.length || used.some((s) => !keep[+s])) optTo = null;
        else {
          optTo = src.context.obj(keptAt.map((i) => opt.get(i)));
          rename = new Map(keptAt.map((i, j) => [String(i), String(j)]).filter(([a, b]) => a !== b));
          if (!rename.size) rename = null;
        }
      }
      const values = [];
      for (const key of [N('V'), N('DV')]) {
        const h = holderOf(f, key), t = h && nameText(h.lookup(key));
        if (t === null || t === undefined || t === 'Off') continue;
        // /V: a kept button that was on; /DV (no /AS goes with it): a kept button that has the state
        const anyAs = key === N('V') && ws.some((w) => asText(w) === t);
        const on = keptAt.some((i) => states[i].has(t) && (!anyAs || asText(ws[i]) === t));
        const t2 = on ? rename?.get(t) ?? t : 'Off';
        if (t2 === t) continue;
        // written as a name, as the format has a button's value (a value only read as text is not written back as text)
        values.push([key, N(t2)]);
        if (key === N('V') && t2 === 'Off') cleared.add(fullName(f));
        if (h !== f) { if (!parents.has(h)) parents.set(h, new Set()); parents.get(h).add(key); }
      }
      plans.push({ f, ws, keptAt, rename, optTo, values });
    }
    // a parent's value: still shown by a kept button under it that inherits it (fields changed here get their own)?
    const parentTo = [];
    for (const [h, keys] of parents) for (const key of keys) {
      const t = nameText(h.lookup(key));
      let shown = false, other = false;
      const walk = (x, depth) => { // x: a field under h (or h) with no value of its own for key
        for (const r of x.lookup(N('Kids')).asArray()) {
          const w = asDict(src.context.lookup(r));
          if (!w || isGone(r) || at.has(w) || depth > 50) continue;
          at.add(w);
          if (w.get(key) !== undefined || plans.some((p) => p.f === w && p.values.some(([k]) => k === key))) continue; // its own value
          if (inherited(w, 'FT') !== N('Btn')) { other = true; continue; }
          if (w.lookup(N('Kids')) instanceof PDFArray) walk(w, depth + 1);
          else if (stateNames(w).has(t)) shown = true;
        }
      };
      const at = new Set([h]);
      if (h.lookup(N('Kids')) instanceof PDFArray) walk(h, 0);
      if (!shown && !other) parentTo.push([h, key]);
    }
    // 2: change the copy's source (undone after copying)
    for (const { f, ws, keptAt, rename, optTo, values } of plans) {
      if (optTo !== undefined) setU(f, N('Opt'), optTo ?? undefined);
      if (rename) {
        const done = new Set();
        for (const i of keptAt) {
          const w = ws[i], ap = w.lookup(N('AP'));
          if (ap instanceof PDFDict) for (const k of ['N', 'D']) {
            const sub = asDict(ap.lookup(N(k)));
            if (!sub || done.has(sub)) continue;
            done.add(sub);
            const snap = sub.entries();
            if (!snap.some(([n]) => rename.has(n.decodeText()))) continue;
            undo.push(() => { for (const [n] of sub.entries()) sub.delete(n); for (const [n, v] of snap) sub.set(n, v); });
            for (const [n] of snap) if (rename.has(n.decodeText())) sub.delete(n);
            for (const [n, v] of snap) if (rename.has(n.decodeText())) sub.set(N(rename.get(n.decodeText())), v);
          }
          const as = w.lookup(N('AS'));
          if (as instanceof PDFName && rename.has(as.decodeText())) setU(w, N('AS'), N(rename.get(as.decodeText())));
        }
      }
      for (const [key, v] of values) setU(f, key, v);
    }
    for (const [h, key] of parentTo) { setU(h, key, N('Off')); if (key === N('V')) cleared.add(fullName(h)); }
    // article beads: a page's /B is taken off its copy below, so it is taken off before copying; each bead names the next
    // one, and following thousands of them would nest as many calls
    for (const i of indices) { const node = pages[i].node, b = node.get(N('B')); if (b !== undefined) { node.delete(N('B')); undo.push(() => node.set(N('B'), b)); } }
    const seen = new Set();
    const handle = (v, set) => {
      if (v instanceof PDFRef) {
        const k = v.toString();
        if (pageIdx.has(k)) { set(mark(pageIdx.get(k))); undo.push(() => set(v)); return; }
        if (leftOut(k)) { set(cut); undo.push(() => set(v)); return; }
        const t = src.context.lookup(v);
        // (also a page that is no longer in the file's list of pages, taken out by a program that left links to it: until
        // 2026-12-24 such a link brought the whole page into the new file)
        if (t instanceof PDFDict && (t.get(N('Type')) === N('Pages') || t.get(N('Type')) === N('Page'))) { set(mark(-1)); undo.push(() => set(v)); return; }
        visit(t);
      } else visit(v);
    };
    const visit = (o) => {
      if (!o || seen.has(o)) return;
      seen.add(o);
      const d = asDict(o);
      if (d) {
        for (const full of trimmed.meets(d, from)) visit(full); // (a list put back for a stream nothing here had read)
        const leaf = d.get(N('Type')) === N('Page');
        for (const [k, v] of d.entries()) { if (leaf && k === N('Parent')) continue; handle(v, (nv) => d.set(k, nv)); }
      } else if (o instanceof PDFArray) {
        for (let i = 0; i < o.size(); i++) handle(o.get(i), (nv) => o.set(i, nv));
      }
    };
    let from = 0; // the page the walk started from
    for (const i of [...trimmed.first, ...indices]) {
      from = i; visit(pages[i].node);
      // the list a page has from the page tree: the copy gets it too (pdf-lib copyPages), so what it leads to is walked as well
      const res = pages[i].node.getInheritableAttribute(N('Resources'));
      if (pages[i].node.get(N('Resources')) === undefined && res) visit(res instanceof PDFRef ? src.context.lookup(res) : res);
    }
    copied = await out.copyPages(src, indices);
    copied.unsure = trimmed.unsure();
    copied.reached = seen;
  } finally { for (const u of undo.reverse()) u(); }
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
  const deadDest = (x) => (x instanceof PDFArray && deadDests.has(x)) || (x instanceof PDFDict && deadDests.has(x.lookup(N('D'))));
  const judged = new Map(); // action -> what deadAction said (each once, as above; false while it is being looked at)
  const deadAction = (act, depth = 0) => { // true: the action itself goes nowhere; dead parts of its /Next chain are cut
    if (!(act instanceof PDFDict) || depth > 20) return false;
    if (!judged.has(act)) { judged.set(act, false); judged.set(act, deadOne(act, depth)); }
    return judged.get(act);
  };
  const deadOne = (act, depth) => {
    const next = act.lookup(N('Next'));
    if (next instanceof PDFDict && deadAction(next, depth + 1)) act.delete(N('Next'));
    else if (next instanceof PDFArray) { for (let i = next.size() - 1; i >= 0; i--) if (deadAction(next.lookup(i), depth + 1)) next.remove(i); }
    if (act.lookup(N('S')) !== N('GoTo')) return false;
    const dst = act.lookup(N('D'));
    return !dst || deadDest(dst) || (dst instanceof PDFArray && dst.get(0) === PDFNull);
  };
  copied.links = copied.actions = 0;
  for (const pg of copied) {
    pg.node.delete(N('B')); // article beads: the article threads themselves are not copied
    const an = pg.node.Annots();
    if (!an) continue;
    for (let j = an.size() - 1; j >= 0; j--) {
      const r = an.get(j), a = an.lookup(j);
      if (!(a instanceof PDFDict)) continue;
      if (r instanceof PDFRef && orphans.has(r.toString())) continue;
      const link = a.get(N('Subtype')) === N('Link');
      if (lostParent(a)) an.remove(j);
      else if (deadDest(a.lookup(N('Dest'))) || deadAction(a.lookup(N('A')))) {
        // a link has nothing else to it; a button or another item is still to be seen on its page (until 2026-12-24 it went too)
        if (link) { an.remove(j); copied.links++; } else { a.delete(N('Dest')); a.delete(N('A')); copied.actions++; }
      }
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
  // the fields whose choice was cleared, for the tool to say so (copied.cleared: their full names, [] when none)
  copied.cleared = [...cleared];
  copied.layers = layers ? carryLayers(L, src, out, copied, layers) : null;
  return copied;
}
// Takes out every object the saved file would not reach. src/pdf-reach.js keeps the places still to visit in a list: with
// nested calls (until 2026-12-23) a file whose pages each link to the next one failed from about 2,000 pages on.
export function dropUnreachable(L, doc) { dropUnreached(L, doc); }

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
