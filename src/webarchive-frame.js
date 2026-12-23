// Webarchive Viewer: the only script inside the frame that shows a saved page. It is src/xslt-frame.js (the frame of
// XML + XSLT Viewer and Email File Viewer) with three things added: the fonts the saved page carries, the class, id and
// language of its <html> and <body>, and the text it shows, sent to the tool for Save text.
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
  // root: { html, body }, the class, id, lang and dir of the saved page's own two elements (src/webarchive/page.js)
  async function show(html, css, fonts, rootAttrs) {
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
    const from = d.body, root = document.importNode(d.documentElement, false), body = document.importNode(from, false);
    root.append(document.importNode(d.head, true), body);
    for (const [to, given] of [[root, rootAttrs.html], [body, rootAttrs.body]]) {
      for (const n of ['class', 'id', 'lang', 'dir']) if (given && typeof given[n] === 'string') to.setAttribute(n, given[n]);
    }
    document.replaceChild(root, document.documentElement);
    document.adoptedStyleSheets = css.map((t) => { const s = new CSSStyleSheet(); s.replaceSync(t); return s; });
    if (!await pour(from, body, () => me === run)) return;
    shown = true;
    window.scrollTo(0, 0);
    tell({ shown: true, fontsFailed: failed, height: Math.ceil(document.documentElement.scrollHeight), width: Math.ceil(document.documentElement.scrollWidth) });
    setTimeout(() => { if (me === run) tell({ text: shownText() }); }); // (after the page has been drawn)
  }
  // Puts the page into the frame in its order, a long one in pieces: laying out a page near the HTML limit takes seconds,
  // and a browser that runs the frame on the tab's own thread would answer nothing meanwhile (Chromium 128, 16 MB of
  // HTML: 3 to 7 s in one go; Chrome 143 runs such a frame in a process of its own). After each piece the frame has it
  // laid out, says how far it is, and lets the tab run. The next piece is sized to take PIECE_MS, but is never less than
  // a twelfth of what is there: a table is laid out again whole for every piece added to it. An element without
  // elements in it goes in whole, so a single text of millions of letters is one piece.
  // still(): false when another page has been asked for; the rest is left out then.
  const PIECE = 2000, PIECE_MS = 200; // PIECE: elements and texts, a long text counting as one more for every 512 letters
  async function pour(from, body, still) {
    const total = from.getElementsByTagName('*').length;
    let at = from.firstChild, into = body, size = PIECE, room = size, put = 0, elements = 0;
    while (at) {
      const open = !!at.firstElementChild, made = document.importNode(at, !open);
      if (made.nodeType === 1) {
        elements++;
        if (made.hasAttribute('data-tg-style')) { made.style.cssText = made.getAttribute('data-tg-style'); made.removeAttribute('data-tg-style'); }
      }
      into.append(made);
      const weight = 1 + (open ? 0 : made.textContent.length / 512);
      room -= weight; put += weight;
      if (room <= 0) {
        const t = performance.now();
        void document.documentElement.scrollHeight; // (has the piece laid out now)
        const ms = Math.max(1, performance.now() - t);
        tell({ drawn: elements, total });
        await new Promise((ok) => setTimeout(ok));
        if (!still()) return false;
        room = size = Math.max(PIECE, put / 12, size * Math.min(2, Math.max(0.5, PIECE_MS / ms)));
      }
      if (open) { into = made; at = at.firstChild; continue; }
      while (at !== from && !at.nextSibling) { at = at.parentNode; into = into.parentNode; }
      at = at === from ? null : at.nextSibling;
    }
    return true;
  }
  // the text as the page shows it: what its styles hide, and the closed parts of <details>, are not in innerText. The
  // boxes that stand where frames were (wa-box) are the tool's words, so they are taken out of the count of lines too
  function shownText() {
    const body = document.body;
    if (!body || getComputedStyle(body).display === 'none') return ''; // (innerText of what is not drawn is all its text)
    const sheets = [...document.adoptedStyleSheets], boxes = body.querySelector('.wa-box');
    if (boxes) { const s = new CSSStyleSheet(); s.replaceSync('.wa-box.wa-box.wa-box{display:none!important}'); document.adoptedStyleSheets = [...sheets, s]; }
    const text = body.innerText;
    if (boxes) document.adoptedStyleSheets = sheets;
    return text;
  }
  window.addEventListener('message', (e) => {
    if (e.source !== parent || !e.data || typeof e.data !== 'object') return;
    const d = e.data;
    if (typeof d.html === 'string' && Array.isArray(d.css)) {
      const fonts = Array.isArray(d.fonts) ? d.fonts.filter((f) => f && typeof f.family === 'string' && f.data instanceof ArrayBuffer) : [];
      show(d.html, d.css.map(String), fonts, d.root && typeof d.root === 'object' ? d.root : {}); // the tool uses the frame again for the next page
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
