// Shared by Organize PDF Pages (grid of pages) and the file lists of Merge PDF and Images to PDF (2026-11-30):
// dragging an item to a new place in a list, and drawing small previews only when they come near the screen.
// Dragging is a convenience: every tool that uses it also has buttons and keys for the same move (WCAG 2.5.7).

// ---------- dragging (Pointer Events, no library) ----------
// list: the <ul> or <ol>; its direct <li> children are the items, in order.
// axis: 'x' when items sit side by side (the drop goes before or after by the left or right half), 'y' for a column.
// touch: also start a drag with a finger, only on `touchHandle` (which has touch-action: none), so the rest of the
//   item still scrolls the page. Without it a finger scrolls as usual and only mouse and pen drag.
// skip: a drag never starts on this part of an item (its buttons).
// bottom(): the lowest visible point (a band kept at the bottom of the screen covers part of it).
// onMove(li, to): drop at position `to` (0-based, in the list without the moved item); onSame(li): dropped where it was.
// The click that ends a drag is swallowed (capture listener on the list): add other click listeners after this one.
export function dragOrder({ list, axis = 'x', touch = false, touchHandle = null, skip = null, bottom = () => innerHeight, onMove, onSame = () => {} }) {
  let drag = null, swallowClick = false;
  const itemOf = (t) => { const li = t && t.closest ? t.closest('li') : null; return li && li.parentElement === list ? li : null; };
  const index = (li) => Array.prototype.indexOf.call(list.children, li);
  const clearMark = () => list.querySelectorAll(':scope > .drop-before, :scope > .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
  function dropTarget(x, y) {
    const li = itemOf(document.elementFromPoint(x, y));
    if (!li) return null;
    const r = li.getBoundingClientRect();
    return { li, after: axis === 'x' ? x > r.left + r.width / 2 : y > r.top + r.height / 2 };
  }
  list.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' && (!touch || (touchHandle && !e.target.closest(touchHandle)))) return;
    if (e.button !== 0 || (skip && e.target.closest(skip))) return;
    const li = itemOf(e.target);
    if (li) drag = { li, x: e.clientX, y: e.clientY, on: false, id: e.pointerId };
  });
  list.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.on) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 8) return;
      drag.on = true; drag.li.classList.add('dragging'); list.setPointerCapture(e.pointerId);
    }
    e.preventDefault();
    clearMark();
    const d = dropTarget(e.clientX, e.clientY);
    if (d && d.li !== drag.li) d.li.classList.add(d.after ? 'drop-after' : 'drop-before');
    if (e.clientY < 48) scrollBy(0, -24); else if (e.clientY > bottom() - 48) scrollBy(0, 24);
  });
  const endDrag = (e, cancel) => {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const { li, on } = drag; drag = null;
    clearMark(); li.classList.remove('dragging');
    if (!on) return;
    swallowClick = true; setTimeout(() => { swallowClick = false; }, 0);
    if (cancel) return;
    const d = dropTarget(e.clientX, e.clientY);
    if (!d || d.li === li) { onSame(li); return; }
    let to = index(d.li) + (d.after ? 1 : 0);
    if (to > index(li)) to--;
    onMove(li, to);
  };
  list.addEventListener('pointerup', (e) => { if (escaped === e.pointerId) { escaped = null; swallowClick = true; setTimeout(() => { swallowClick = false; }, 0); return; } endDrag(e, false); });
  list.addEventListener('pointercancel', (e) => { if (escaped === e.pointerId) escaped = null; endDrag(e, true); });
  list.addEventListener('click', (e) => { if (swallowClick) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  // Esc during a drag puts the item back where it was; the button release and click that follow do nothing
  let escaped = null;
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !drag || !drag.on) return;
    e.preventDefault();
    const id = drag.id;
    try { list.releasePointerCapture(id); } catch {}
    endDrag(null, true); escaped = id;
  });
  return { get dragging() { return !!(drag && drag.on); } };
}

// The file list of a tool (common.js filePicker with reorder): a row is dragged with a mouse or pen anywhere but its
// buttons, or with a finger on its preview; Up and Down do the same with one press each.
export function dragFiles(picker) {
  const list = picker.list;
  return dragOrder({ list, axis: 'y', touch: true, touchHandle: '.fthumb', skip: 'button',
    onMove: (li, to) => picker.move(Array.prototype.indexOf.call(list.children, li), to, 'drag') });
}

// ---------- previews drawn near the screen, one at a time ----------
// observe(el, item): draw `item` once `el` is within `near` of the screen; when it is beyond `far`, item.far is set and
// release(item) called (give the picture back). draw(item, alive) runs one at a time, in `order`; alive() turns false
// once reset() was called (a new file), so a slow draw can stop. need(item): false once it has its picture.
// ready(): no drawing before it is true (the document is not open yet).
export function lazyDraw({ draw, release, need, order, ready = () => true, near = '400px 0px', far = '2400px 0px' }) {
  let gen = 0, queue = new Set(), drawing = false;
  const items = new Map();
  // An element taken out and put back in the same task (a list drawn again, as Merge PDF's file list is on every
  // change) can get two entries in one batch: first "not intersecting" with an empty box (while it was out), then
  // "intersecting". Only the last entry per element counts, and an empty box is not "far": releasing on it took the
  // pictures of the rows already there away for good when files were added (review R1, 2026-11-30).
  const last = (es) => { const m = new Map(); for (const x of es) m.set(x.target, x); return m.values(); };
  const empty = (x) => !x.target.isConnected || (x.boundingClientRect.width === 0 && x.boundingClientRect.height === 0);
  const nearObs = new IntersectionObserver((es) => { for (const x of last(es)) { const it = items.get(x.target); if (!it) continue; if (x.isIntersecting) { if (need(it)) queue.add(it); } else if (!empty(x)) queue.delete(it); } pump(); }, { rootMargin: near });
  const farObs = new IntersectionObserver((es) => { for (const x of last(es)) { const it = items.get(x.target); if (!it || empty(x)) continue; it.far = !x.isIntersecting; if (it.far) release(it); } }, { rootMargin: far });
  async function pump() {
    if (drawing || !ready()) return;
    drawing = true;
    const my = gen, alive = () => my === gen;
    try {
      while (queue.size && alive()) {
        const it = [...queue].sort(order)[0];
        queue.delete(it);
        if (!need(it)) continue;
        await draw(it, alive);
        if (alive() && it.far) release(it); // scrolled far away while it was being drawn: give it back at once
      }
    } finally { drawing = false; }
    if (queue.size) pump(); // a newer file's previews may have queued up while an old one was drawing
  }
  return {
    observe(el, item) { items.set(el, item); nearObs.observe(el); farObs.observe(el); },
    unobserve(el) { const it = items.get(el); if (it) queue.delete(it); items.delete(el); nearObs.unobserve(el); farObs.unobserve(el); },
    reset() { gen++; queue = new Set(); items.clear(); nearObs.disconnect(); farObs.disconnect(); },
    pump,
  };
}
