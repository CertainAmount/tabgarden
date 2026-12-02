// Webarchive Viewer: the only script inside the frame that shows a saved page. It is src/xslt-frame.js (the frame of
// XML + XSLT Viewer and Email File Viewer) with one thing added: the fonts the saved page carries.
// The frame is <iframe sandbox="allow-scripts allow-modals"> (no allow-same-origin: its origin is opaque, so nothing in
// it can reach the page, its storage or its cookies) with a srcdoc whose policy allows this one file and nothing else:
//   default-src 'none'; script-src <this file's address>; style-src 'unsafe-inline'; img-src data:
// A srcdoc frame also keeps the page's own policy (style-src 'self', no inline scripts), and that policy refuses the
// page's <style> elements and style attributes. So the page is not written into the frame as markup: this script parses
// it (DOMParser, inert: nothing in it runs or loads), puts the elements in, and applies the styles, which the tool hands
// over apart from the markup, through CSSOM (constructed style sheets and element.style), which a policy does not block.
// Fonts: a policy refuses data: fonts (font-src falls back to default-src 'none'), so the fonts of the archive come as
// bytes and are made into FontFace objects here (a font made from bytes is not fetched; the browser's font sanitizer
// checks it as it checks any web font). A font the browser refuses is counted and the text keeps the next font named.
// The page has already been through safeHtml (src/mail/safe-html.js): no scripts, handlers, frames, forms or outside
// addresses, CSS url() replaced; the policy above is the second wall, the sandbox the third.
// Links do not navigate the frame: a click on a link to another address is cancelled and the address is passed to the
// page, which shows it as text with its own link. Links to #ids in the page scroll to that element.
'use strict';
(function () {
  let shown = false, run = 0;
  let faces = [];
  const tell = (m) => parent.postMessage(m, '*');
  // html: safeHtml's output with its <style> elements taken out (css) and its style attributes renamed to
  // data-tg-style by the tool, so the parser below meets no inline style (Chromium checks the policy already while
  // parsing, even in a DOMParser document, and reports every refusal)
  async function show(html, css, fonts) {
    const me = ++run;
    for (const f of faces) document.fonts.delete(f);
    faces = [];
    let failed = 0;
    const loading = [];
    for (const f of fonts) {
      try {
        const face = new FontFace(String(f.family), f.data, f.descriptors && typeof f.descriptors === 'object' ? f.descriptors : {});
        document.fonts.add(face);
        faces.push(face);
        loading.push(face.loaded.catch(() => { failed++; document.fonts.delete(face); }));
      } catch { failed++; }
    }
    // a font made from bytes is ready at once or refused at once; the wait is a bound, not a delay
    if (loading.length) await Promise.race([Promise.all(loading), new Promise((ok) => setTimeout(ok, 3000))]);
    if (me !== run) return;
    const d = new DOMParser().parseFromString(html, 'text/html');
    const root = document.importNode(d.documentElement, true);
    document.replaceChild(root, document.documentElement);
    for (const el of root.querySelectorAll('[data-tg-style]')) { el.style.cssText = el.getAttribute('data-tg-style'); el.removeAttribute('data-tg-style'); }
    document.adoptedStyleSheets = css.map((t) => { const s = new CSSStyleSheet(); s.replaceSync(t); return s; });
    shown = true;
    window.scrollTo(0, 0);
    tell({ shown: true, fontsFailed: failed, height: Math.ceil(document.documentElement.scrollHeight), width: Math.ceil(document.documentElement.scrollWidth) });
  }
  window.addEventListener('message', (e) => {
    if (e.source !== parent || !e.data || typeof e.data !== 'object') return;
    const d = e.data;
    if (typeof d.html === 'string' && Array.isArray(d.css)) {
      const fonts = Array.isArray(d.fonts) ? d.fonts.filter((f) => f && typeof f.family === 'string' && f.data instanceof ArrayBuffer) : [];
      show(d.html, d.css.map(String), fonts); // the tool uses the frame again for the next page
    } else if (d.print === true && shown) window.print();
  });
  // A link never moves the frame. A link to #id scrolls to that element here: the frame's address is about:srcdoc but its
  // base is the tool page's address, so following "#id" would load the tool page itself into the frame, which the site's
  // X-Frame-Options refuses (the frame becomes an error page). Other links pass their address up.
  // The middle button (auxclick) is stopped too, or the browser opens the link in a new tab.
  const follow = (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[href], area[href]') : null;
    if (!a) return;
    e.preventDefault();
    if (e.type === 'auxclick' && e.button !== 1) return;
    const href = a.getAttribute('href') || '';
    if (href.startsWith('#')) {
      let id = href.slice(1);
      try { id = decodeURIComponent(id); } catch { /* as written */ }
      const to = id ? document.getElementById(id) || document.getElementsByName(id)[0] : null;
      if (to) to.scrollIntoView();
      else if (!id || id.toLowerCase() === 'top') window.scrollTo(0, 0);
      return;
    }
    tell({ link: href.slice(0, 2048) });
  };
  document.addEventListener('click', follow, true);
  document.addEventListener('auxclick', follow, true);
  // a form left in the page cannot be sent (safeHtml takes forms out; the sandbox has no allow-forms either)
  tell({ ready: true });
})();
