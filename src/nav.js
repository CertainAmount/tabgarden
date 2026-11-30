// Header menu: Tools (every tool by group) is a <details name="site-nav">, so it opens and closes with no script at all
// (Enter or Space on its button, a tap). This adds what <details> does not do by itself: Esc closes the open group and, if focus
// was in it, puts focus back on its button; a tap or click elsewhere, or focus leaving the group, closes it (the
// open list lies over the page, so it must not stay over what the user moved to); one group open at a time where
// the browser does not know name= on <details>.
const groups = [...document.querySelectorAll('.tools-nav details')];
document.querySelector('.tools-nav')?.classList.add('js'); // style.css: the no-script rule below no longer applies
const close = (d, refocus) => { d.open = false; if (refocus) d.querySelector('summary').focus(); };
addEventListener('keydown', (e) => {
  const d = e.key === 'Escape' && groups.find((g) => g.open);
  if (d) { close(d, d.contains(document.activeElement)); e.preventDefault(); }
});
addEventListener('pointerdown', (e) => { for (const d of groups) if (d.open && !d.contains(e.target)) close(d, false); });
for (const d of groups) {
  d.addEventListener('focusout', (e) => { if (d.open && e.relatedTarget && !d.contains(e.relatedTarget)) close(d, false); });
  d.addEventListener('toggle', () => { if (d.open) for (const o of groups) if (o !== d && o.open) o.open = false; });
}
