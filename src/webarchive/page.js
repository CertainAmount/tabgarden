// A page of a saved web page archive (src/webarchive/read.js) made ready for the sandboxed frame: the addresses its
// HTML and style sheets name are looked up among the files of the archive, pictures found there are put in as data:
// pictures, style sheets found there are put in as <style>, and the result goes through safeHtml (the allow-list rebuild
// of Email File Viewer, src/mail/safe-html.js, unchanged): no script, handler, frame, form or outside address survives.
// What is not in the archive is not fetched. No DOM; the same code runs in the worker and in Node (tests/webarchive.mjs).
//
// Every pass here goes over its text once: the HTML through the mail engine's tokenizer, CSS with one regular
// expression that cannot go back (url( and @import), names and addresses with loops (tests/webarchive.mjs times them).

import { tokenize, decodeEntities, escapeHtml, htmlToText } from '../mail/html.js';
import { safeHtml, pictureDataUrl } from '../mail/safe-html.js';
import { decodeText } from '../mail/charset.js';

export const PAGE_LIMITS = {
  pictureChars: 96 * 1024 * 1024, // characters of data: pictures in one page (each picture once)
  cssChars: 16 * 1024 * 1024, // characters of style sheets put into one page
  importDepth: 8, // @import inside @import
  fontBytes: 64 * 1024 * 1024, // bytes of fonts handed to one page
  vectorBytes: 4 * 1024 * 1024, // bytes of one SVG picture
  svgCss: 64 * 1024, // characters of the page's style sheets copied into each SVG drawing written in the page
  svgTotal: 32 * 1024 * 1024, // characters of all SVG drawings written in one page
  // characters of a page's HTML read: the rest is cut (and said). The page is laid out in the frame on the tab's own
  // thread, so this bounds how long the tab is busy with one page
  html: 16 * 1024 * 1024,
};

// A frame made from srcdoc is never in quirks mode (HTML, 13.2.6.4.1: "an iframe srcdoc document" is left in no-quirks
// mode), so a page saved without a DOCTYPE gets the style rules the HTML standard gives quirks mode instead (15.3.1:
// tables do not inherit the font, white space and alignment around them; 15.4.3: the gap beside align=left/right
// pictures). The rest of quirks mode (how line heights are counted) cannot be set from a style sheet.
export const QUIRKS_CSS = 'table{font-weight:initial;font-style:initial;font-variant:initial;font-size:initial;line-height:initial;white-space:initial;text-align:initial}img[align=left i]{margin-right:3px}img[align=right i]{margin-left:3px}';

// what a picture's first bytes say it is; the type the archive gives is a server's word and is sometimes wrong
export function sniffPicture(b) {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  if (b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
  if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70 && b[8] === 0x61 && b[9] === 0x76 && b[10] === 0x69 && (b[11] === 0x66 || b[11] === 0x73)) return 'image/avif';
  return null;
}
const SHOWN_PICTURES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp']);
const FAMILY = /^[\p{L}\p{N} _.\-]+$/u;
const FONT_EXT = /\.(woff2?|ttf|otf|eot)([?#]|$)/i;
const FONT = /^(font\/|application\/(x-)?font|application\/vnd\.ms-fontobject)/;

/** What kind of file a resource is, for the list and for what the page does with it. */
export function kindOf(r) {
  const m = r.mime || '';
  if (r.role === 'page' || r.role === 'frame') return 'page';
  const pic = sniffPicture(r.data);
  if (pic || m.startsWith('image/')) return 'picture';
  if (m === 'text/css') return 'style';
  if (/(java|ecma)script|^text\/(x-)?js/.test(m) || m === 'application/json') return 'script';
  if (FONT.test(m) || FONT_EXT.test(r.url)) return 'font';
  if (m.startsWith('text/html') || m === 'application/xhtml+xml') return 'page';
  if (m.startsWith('video/') || m.startsWith('audio/')) return 'media';
  return 'other';
}

// an address without its fragment, as a key ("" when it cannot be read)
function keyOf(u) {
  const h = u.indexOf('#');
  return h === -1 ? u : u.slice(0, h);
}
function resolve(ref, base) {
  if (!ref) return '';
  try { return new URL(ref, base || undefined).href; } catch { return ''; }
}

/** The text of a resource: its declared character set, else a guess (UTF-8 first). */
export function textOf(r, fallback) {
  let declared = r.encoding || fallback || null;
  if (!declared && r.data.length) {
    // <meta charset> in the first 1024 bytes (WHATWG HTML 13.2.3.2 looks that far)
    const head = String.fromCharCode.apply(null, r.data.subarray(0, 1024));
    const m = /<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9_.:-]+)/i.exec(head) || /@charset\s+"([a-z0-9_.:-]+)"/i.exec(head);
    if (m) declared = m[1];
  }
  const d = decodeText(r.data, declared);
  let t = d.text;
  if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
  return { text: t, charset: d.charset, guessed: !!d.guessed && !!declared };
}

/** Index of the files of an archive by address (and by Content-ID for .mht); the first file with an address wins. */
export function indexOf(archive) {
  const byUrl = new Map();
  for (const r of archive.files) {
    const k = keyOf(r.url);
    if (k && !byUrl.has(k)) byUrl.set(k, r);
    if (r.cid && !byUrl.has('cid:' + r.cid)) byUrl.set('cid:' + r.cid, r);
  }
  return byUrl;
}

// one regular expression over a style sheet: url(, @import and @font-face, each found once, never going back
const CSS_REF = /url\(|@import\b|@font-face\b/gi;
// the descriptors of an @font-face rule that FontFace takes (CSS Fonts 4, section 4)
const FACE_DESCRIPTORS = { 'font-weight': 'weight', 'font-style': 'style', 'font-stretch': 'stretch', 'unicode-range': 'unicodeRange', 'font-display': 'display', 'font-feature-settings': 'featureSettings' };
// the end of a block that starts after '{' at i (quotes skipped; no nesting in the rules read here)
function blockEnd(css, i) {
  let q = null;
  for (; i < css.length; i++) {
    const c = css[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c; else if (c === '}') return i;
  }
  return -1;
}
// what [...v.matchAll(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi)].map((x) => x[2]) gives, read once from the start
// (2026-12-09; the pattern looked from each url( of a run of url(url(… to the end of the run, and over a run of spaces
// in every way, time in its square): after url( and white space, a quote, characters other than quotes and ), the same
// quote, white space and ); or, with no quote, characters other than quotes and ) up to ). The end of such a run is the
// same for every url( before it, found once.
const URL_AT = /url\(/gi;
export function fontUrls(v) {
  const out = [], n = v.length, ws = (k) => k < n && /\s/.test(v[k]);
  let stop = -1;
  const stopAt = (k) => { if (stop < k) { stop = k; while (stop < n && v[stop] !== '"' && v[stop] !== "'" && v[stop] !== ')') stop++; } return stop; };
  URL_AT.lastIndex = 0;
  for (let m; (m = URL_AT.exec(v));) {
    let a = m.index + 4;
    while (ws(a)) a++;
    const q = v[a];
    let end = -1, from = a, to = -1;
    if (q === '"' || q === "'") {
      const r = stopAt(a + 1);
      if (v[r] === q) { let k = r + 1; while (ws(k)) k++; if (v[k] === ')') { end = k + 1; from = a + 1; to = r; } }
    } else {
      const r = stopAt(a);
      if (v[r] === ')') { end = r + 1; to = r; }
    }
    if (end < 0) { URL_AT.lastIndex = m.index + 1; continue; }
    out.push(v.slice(from, to));
    URL_AT.lastIndex = end;
  }
  return out;
}
const unquote = (v) => v.trim().replace(/^(["'])([\s\S]*)\1$/, '$2').trim();

/**
 * Rewrite a style sheet: url() of a picture in the archive becomes url(cid:wa-<n>); @import of a sheet in the archive
 * becomes that sheet's text (rewritten the same way, at most PAGE_LIMITS.importDepth deep). Everything else is left as
 * written, for safeHtml to take out and count.
 */
function rewriteCss(css, base, st, depth) {
  const out = [];
  let last = 0;
  const re = new RegExp(CSS_REF.source, 'gi');
  let m;
  while ((m = re.exec(css))) {
    const at = m.index;
    if (m[0].length === 10) { // @font-face { ... }: a font in the archive goes to the frame on its own (FontFace)
      const open = css.indexOf('{', at), end = open === -1 ? -1 : blockEnd(css, open + 1);
      if (end === -1) break; // no block closes after this one, so none after it either (each search would go to the end)
      re.lastIndex = end + 1;
      const body = css.slice(open + 1, end);
      const decl = new Map();
      for (const part of body.split(';')) { const c = part.indexOf(':'); if (c > 0) decl.set(part.slice(0, c).trim().toLowerCase(), part.slice(c + 1).trim()); }
      const family = unquote(decl.get('font-family') || '');
      const urls = fontUrls(decl.get('src') || '').map((x) => x.trim());
      let font = null;
      for (const u of urls) { const r = st.find(resolve(u, base)); if (r && kindOf(r) === 'font') { font = r; break; } }
      if (!font || !family) { if (urls.length) st.counts.fontsMissing++; continue; } // left for safeHtml, which takes its addresses out
      // a family name is used only when made of letters, digits, spaces and - _ . (it is written into the saved copy's
      // style sheet; review 2026-12-03: a form feed in a name ended its string there and let new rules in)
      if (family.length > 200 || !FAMILY.test(family)) { st.counts.fontsBadName++; re.lastIndex = end + 1; out.push(css.slice(last, at)); last = end + 1; continue; }
      st.use(font);
      const descriptors = {};
      for (const [k, v] of Object.entries(FACE_DESCRIPTORS)) if (decl.has(k)) descriptors[v] = decl.get(k).slice(0, 2000);
      const fontN = font.same >= 0 ? font.same : font.n; // the same bytes under another address are one font file
      const key = fontN + ' ' + family + ' ' + JSON.stringify(descriptors);
      const newBytes = st.fontFiles.has(fontN) ? 0 : font.data.length;
      if (!st.fontKeys.has(key) && st.fontBytes + newBytes <= PAGE_LIMITS.fontBytes) {
        st.fontKeys.add(key); st.fontBytes += newBytes; st.fontFiles.add(fontN);
        st.fonts.push({ family, n: fontN, descriptors });
        st.counts.fonts++;
      } else if (!st.fontKeys.has(key)) st.counts.fontsOverLimit++;
      out.push(css.slice(last, at));
      last = end + 1;
      continue;
    }
    if (m[0][0] === '@') {
      // @import <string or url()> [media] ;
      let i = at + 7;
      while (i < css.length && /\s/.test(css[i])) i++;
      let ref = null, end = i;
      if (css[i] === '"' || css[i] === "'") { const q = css.indexOf(css[i], i + 1); if (q !== -1) { ref = css.slice(i + 1, q); end = q + 1; } }
      else if (css.slice(i, i + 4).toLowerCase() === 'url(') { const p = css.indexOf(')', i + 4); if (p !== -1) { ref = css.slice(i + 4, p).trim().replace(/^(["'])([\s\S]*)\1$/, '$2'); end = p + 1; } }
      const semi = css.indexOf(';', end);
      if (semi === -1) break;
      if (ref == null) continue;
      const media = css.slice(end, semi).trim();
      const r = st.find(resolve(ref.trim(), base));
      // each sheet is put in once per page: a sheet imported again (k times at each of 8 levels is k^8 copies) adds nothing
      // a browser would show differently, as later rules repeat earlier ones
      const sheetN = r ? (r.same >= 0 ? r.same : r.n) : -1;
      if (r && kindOf(r) === 'style' && depth < PAGE_LIMITS.importDepth && st.cssChars < PAGE_LIMITS.cssChars && !st.sheets.has(sheetN)) {
        st.sheets.add(sheetN);
        const inner = rewriteCss(textOf(r, 'utf-8').text, r.url, st, depth + 1);
        st.cssChars += inner.length;
        st.use(r);
        out.push(css.slice(last, at), media && media.toLowerCase() !== 'all' ? `@media ${media}{${inner}}` : inner);
        last = semi + 1;
        re.lastIndex = semi + 1;
        st.imports++;
      } else if (r) st.counts.importsNotUsed++;
      continue;
    }
    // url( ... )
    let i = at + 4;
    while (i < css.length && /\s/.test(css[i])) i++;
    let ref, end;
    if (css[i] === '"' || css[i] === "'") {
      const q = css.indexOf(css[i], i + 1);
      if (q === -1) break; // an open quote that never closes: the rest is left as written
      ref = css.slice(i + 1, q);
      end = css.indexOf(')', q);
      if (end === -1) break;
    } else {
      end = css.indexOf(')', i);
      if (end === -1) break;
      ref = css.slice(i, end).trim();
    }
    re.lastIndex = end + 1;
    const rewritten = st.picture(ref.trim(), base, 'css');
    if (rewritten) { out.push(css.slice(last, at), `url(${rewritten})`); last = end + 1; }
  }
  out.push(css.slice(last));
  return out.join('');
}

// an attribute written back as it was given (the value as written, with " escaped)
const attr = (n, v) => ` ${n}="${String(v).replace(/"/g, '&quot;')}"`;
const attrText = (n, v) => ` ${n}="${escapeHtml(v)}"`;
const get = (attrs, n) => { const a = attrs.find((x) => x[0] === n); return a ? decodeEntities(a[1]).text.trim() : null; };

// an SVG file's start: white space, an XML declaration, comments, <svg. Comments one after another are the same as one
// comment from the first <!-- to the last --> (what is between them can be anything), so one comment is looked for: with
// a repeated lazy comment, /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i tried every way to split the
// comments of a start with no <svg after them (2026-12-09: 2 to the power of their count, in 512 bytes)
const SVG_START = /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*-->\s*)?<svg[\s>]/i;
/**
 * The page of one frame, ready for the frame: { html, links, counts, text, blocked, uses: Set of resource numbers, notices }.
 * html is safeHtml's output (with its picture style first); counts say what was found, put in and left out.
 * labels: { frame: 'Frame {n}: {name}' } for the box that stands where a frame was.
 */
export function makePage(archive, frameNo, options = {}) {
  const frame = archive.frames[frameNo];
  const byUrl = options.index || indexOf(archive);
  const counts = {
    pictures: 0, picturesMissing: 0, picturesNotShown: 0, picturesNotShownKinds: new Set(), styles: 0, stylesMissing: 0, imports: 0, importsNotUsed: 0,
    fonts: 0, fontsMissing: 0, fontsOverLimit: 0, fontsBadName: 0, picturesOverLimit: 0, vector: 0, cssMissing: 0, scripts: 0, frames: 0, svg: 0, svgShown: 0,
  };
  const cidMap = new Map();
  const vectors = new Map(); // stand-in data: address -> the SVG or AVIF picture
  const uses = new Set();
  const st = {
    counts, picBytes: 0, cssChars: 0, svgChars: 0, imports: 0, fonts: [], fontKeys: new Set(), fontFiles: new Set(), fontBytes: 0, sheets: new Set(),
    find: (u) => (u ? byUrl.get(keyOf(u)) || null : null),
    use: (r) => uses.add(r.n),
    // a picture reference: the cid: address to write, or null (left as written)
    picture(ref, base, where) {
      if (!ref || /^data:/i.test(ref)) return null;
      const r = this.find(ref.startsWith('cid:') ? ref : resolve(ref, base));
      if (!r) {
        if (where === 'img' || where === 'attr') counts.picturesMissing++;
        else if (where === 'css') { if (FONT_EXT.test(ref)) counts.fontsMissing++; else counts.cssMissing++; }
        return null;
      }
      const k = kindOf(r);
      if (k !== 'picture') return null;
      uses.add(r.n);
      const id = 'wa-' + (r.same >= 0 ? r.same : r.n); // the same bytes under another address are one picture
      if (!cidMap.has(id)) {
        const t = sniffPicture(r.data) || (r.mime === 'image/svg+xml' || SVG_START.test(String.fromCharCode.apply(null, r.data.subarray(0, 512))) ? 'image/svg+xml' : r.mime);
        // every picture of the page is made into data: text here, so their bytes are counted before (entries whose
        // ranges overlap could name far more bytes than the file holds): past PAGE_LIMITS.pictureChars, left out and said
        if (st.picBytes + r.data.length * 4 / 3 > PAGE_LIMITS.pictureChars) { counts.picturesOverLimit++; cidMap.set(id, null); return null; }
        st.picBytes += r.data.length * 4 / 3;
        let url = SHOWN_PICTURES.has(t) ? pictureDataUrl(r.data, t) : null;
        if (!url && (t === 'image/svg+xml' || t === 'image/avif') && r.data.length <= PAGE_LIMITS.vectorBytes) {
          // safeHtml takes data: pictures of five raster kinds only. An SVG or AVIF picture is drawn as an image (an SVG
          // shown as a picture runs no script and loads nothing, HTML 4.8.4.1 and SVG 2 "secure static mode"), so it
          // goes in under a stand-in address of a kind safeHtml keeps, swapped for the real one in its output below
          const stand = 'data:image/png;base64,wa0' + r.n + 'z';
          vectors.set(stand, 'data:' + t + ';base64,' + base64(r.data));
          url = stand;
          counts.vector++;
        }
        if (!url) { counts.picturesNotShown++; counts.picturesNotShownKinds.add(t === 'image/svg+xml' ? 'SVG' : t === 'image/avif' ? 'AVIF' : (t || '?').replace(/^image\//, '').toUpperCase()); cidMap.set(id, null); return null; }
        cidMap.set(id, url);
        counts.pictures++;
      } else if (cidMap.get(id) === null) return null;
      return 'cid:' + id;
    },
  };
  const page = textOf(frame.main);
  let html = page.text;
  const cut = html.length > PAGE_LIMITS.html;
  if (cut) html = html.slice(0, PAGE_LIMITS.html);
  let base = frame.main.url;
  const toks = tokenize(html);
  // <base href> first: it sets the address every other address of the page is read against
  for (const t of toks) if (t.type === 'start' && t.name === 'base') { const h = get(t.attrs, 'href'); if (h) { const b = resolve(h, base); if (b) base = b; } break; }
  const out = [];
  // this frame's own frames by address and by name (looked up once per <iframe>)
  const kids = new Map();
  for (const f of archive.frames) if (f.parent === frameNo) { const u = 'u ' + keyOf(f.main.url), n = 'n ' + f.name; if (!kids.has(u)) kids.set(u, f); if (f.name && !kids.has(n)) kids.set(n, f); }
  const pageCss = []; let sheetIndex = null; // the style sheets met so far (for SVG drawings written in the page), and their rules by name
  let sources = null; // srcset values of the <source> elements of the open <picture>
  for (let ti = 0; ti < toks.length; ti++) {
    if (options.onProgress && ti % 50000 === 0 && ti) options.onProgress(ti);
    const t = toks[ti];
    if (t.type === 'text') {
      if (t.raw === 'style') { const css = rewriteCss(t.data, base, st, 0); st.cssChars += css.length; out.push(css); pageCss.push(css); }
      else out.push(t.data);
      continue;
    }
    if (t.type === 'comment' || t.type === 'doctype') continue;
    if (t.type === 'end') { if (t.name === 'picture') sources = null; out.push(`</${t.name}>`); continue; }
    const name = t.name, attrs = t.attrs;
    if (name === 'base') continue;
    if (name === 'script') counts.scripts++;
    if (name === 'svg') {
      // an SVG drawing written in the page (an icon, a logo): safeHtml drops <svg>, so it becomes a picture of its own,
      // shown like an SVG file (no script, nothing loaded), with the element's class, size and style
      counts.svg++;
      const first = ti;
      let depth = t.selfClosing ? 0 : 1, k = ti + 1;
      const xml = [tagXml(t, true)];
      for (; k < toks.length && depth > 0; k++) {
        const u = toks[k];
        if (u.type === 'start') { xml.push(tagXml(u, false)); if (u.name === 'svg' && !u.selfClosing) depth++; }
        else if (u.type === 'end') { xml.push(`</${u.name}>`); if (u.name === 'svg') depth--; }
        else if (u.type === 'text') xml.push(xmlEscape(u.raw ? u.data : decodeEntities(u.data).text));
      }
      ti = k - 1;
      // the page's own style sheets go into the drawing too: rules for its classes and elements (a chart's lines, an
      // icon's fill) still apply there; rules that name elements around the drawing do not
      // only the rules whose selectors name a class or element of this drawing (or :root, *, svg), so a large site
      // sheet is not copied into every icon
      if (pageCss.length) {
        if (!sheetIndex || sheetIndex.n !== pageCss.length) sheetIndex = indexRules(pageCss);
        const names = new Set(['svg']);
        for (let k2 = first; k2 < k; k2++) { const u = toks[k2]; if (u.type !== 'start') continue; names.add(u.name); const c = u.attrs.find((x) => x[0] === 'class'); if (c) for (const w of decodeEntities(c[1]).text.split(/\s+/)) if (w) names.add('.' + w); }
        const picked = new Set(sheetIndex.always);
        for (const nm of names) for (const r of sheetIndex.by.get(nm) || []) picked.add(r);
        let css = [...picked].sort((x, y) => x - y).map((r) => sheetIndex.rules[r]).join('\n');
        if (css.length > PAGE_LIMITS.svgCss) css = '';
        if (css) xml.splice(1, 0, '<style>' + xmlEscape(css) + '</style>');
      }
      const doc = xml.join('');
      if (doc.length <= PAGE_LIMITS.vectorBytes && st.svgChars + doc.length <= PAGE_LIMITS.svgTotal) {
        st.svgChars += doc.length;
        const id = 'wa-svg' + ti, stand = 'data:image/png;base64,wa0s' + ti + 'z';
        vectors.set(stand, 'data:image/svg+xml;base64,' + base64(new TextEncoder().encode(doc)));
        cidMap.set(id, stand);
        counts.svgShown++;
        let img = `<img src="cid:${id}"`;
        for (const a of ['class', 'width', 'height', 'style', 'id']) { const v = attrs.find((x) => x[0] === a); if (v) img += a === 'style' ? attrText(a, rewriteCss(decodeEntities(v[1]).text, base, st, PAGE_LIMITS.importDepth)) : attr(a, v[1]); }
        const label = get(attrs, 'aria-label');
        out.push(img + (label ? attrText('alt', label) : ' alt=""') + '>');
      }
      continue;
    }
    if (name === 'link') {
      const rel = (get(attrs, 'rel') || '').toLowerCase().split(/\s+/);
      if (rel.includes('stylesheet')) {
        const r = st.find(resolve(get(attrs, 'href') || '', base));
        if (r && kindOf(r) === 'style' && st.cssChars < PAGE_LIMITS.cssChars && !rel.includes('alternate')) {
          const css = rewriteCss(textOf(r, 'utf-8').text, r.url, st, 0);
          st.cssChars += css.length;
          uses.add(r.n);
          counts.styles++;
          const media = get(attrs, 'media');
          // the sheet's text stands where its link was; a "</style" inside it would end the element early
          const safe = css.replace(/<\/(style)/gi, '<\\/$1');
          pageCss.push(css);
          out.push('<style>', media && media.toLowerCase() !== 'all' ? `@media ${media}{${safe}}` : safe, '</style>');
          continue;
        }
        counts.stylesMissing++;
      }
      out.push('<link' + attrs.map(([n, v]) => attr(n, v)).join('') + '>');
      continue;
    }
    if (name === 'iframe' || name === 'frame') {
      counts.frames++;
      // a box with the frame's name where the frame was (the frame is shown on its own, from the list of frames)
      const src = resolve(get(attrs, 'src') || '', base);
      const nm = get(attrs, 'name') || '';
      const kid = (src && kids.get('u ' + keyOf(src))) || (nm && kids.get('n ' + nm)) || null;
      const w = /^\d{1,4}$/.test(get(attrs, 'width') || '') ? get(attrs, 'width') + 'px' : '100%';
      const h = /^\d{1,4}$/.test(get(attrs, 'height') || '') ? get(attrs, 'height') + 'px' : '150px';
      const label = (options.labels && options.labels.frame ? options.labels.frame : 'Frame {n}: {name}')
        .replace('{n}', kid ? String(kid.n) : '?').replace('{name}', (src || nm || '').slice(0, 300));
      out.push(`<div style="box-sizing:border-box;max-width:100%;width:${w};height:${h};overflow:auto;border:2px dashed #888;padding:8px;font:14px/1.4 sans-serif;color:#333;background:#f6f6f6">${escapeHtml(label)}</div>`);
      if (name === 'iframe') { // its fallback content up to </iframe> is raw text in the tokenizer: skip the end tag too
        if (toks[ti + 1] && toks[ti + 1].type === 'text' && toks[ti + 1].raw === 'iframe') ti++;
        if (toks[ti + 1] && toks[ti + 1].type === 'end' && toks[ti + 1].name === 'iframe') ti++;
      }
      continue;
    }
    if (name === 'body') {
      // the colours and background of <body> belong to the whole frame (a browser paints them on the canvas), so they
      // become a rule for the frame's body instead of the box safeHtml makes of the element
      const rule = [], linkRule = [];
      const keep = [];
      for (const [an, av] of attrs) {
        const v = decodeEntities(av).text.trim();
        if (an === 'bgcolor' && /^#?[a-z0-9]{1,20}$/i.test(v)) rule.push('background-color:' + (/^[0-9a-f]{6}$/i.test(v) ? '#' + v : v));
        else if (an === 'text' && /^#?[a-z0-9]{1,20}$/i.test(v)) rule.push('color:' + (/^[0-9a-f]{6}$/i.test(v) ? '#' + v : v));
        else if (an === 'link' && /^#?[a-z0-9]{1,20}$/i.test(v)) linkRule.push('color:' + (/^[0-9a-f]{6}$/i.test(v) ? '#' + v : v));
        else if (an === 'background' && v) { const w = st.picture(v, base, 'attr'); if (w) rule.push(`background-image:url(${w})`); }
        else if (an === 'style') rule.push(rewriteCss(v, base, st, PAGE_LIMITS.importDepth));
        else if (!['bgcolor', 'text', 'link', 'vlink', 'alink', 'background'].includes(an)) keep.push([an, av]);
      }
      if (rule.length || linkRule.length) out.push(`<style>body{${rule.join(';')}}${linkRule.length ? `a:link{${linkRule.join(';')}}` : ''}</style>`);
      out.push('<body' + keep.map(([n, v]) => attr(n, v)).join('') + '>');
      continue;
    }
    if (name === 'picture') sources = [];
    if (name === 'source' && sources) { const set = get(attrs, 'srcset'); if (set) sources.push(set); }
    let s = '<' + name;
    let srcDone = false;
    for (const [an, av] of attrs) {
      if (an === 'src' && name === 'img') {
        const ref = decodeEntities(av).text.trim();
        let w = st.picture(ref, base, 'img');
        if (!w) {
          // the src is not in the archive: a candidate of srcset that is (the archive keeps the one the browser used)
          const sets = [...(sources || []), get(attrs, 'srcset')].filter(Boolean);
          for (const set of sets) for (const c of set.split(',')) { const u = c.trim().split(/\s+/)[0]; const x = u && st.picture(u, base, 'srcset'); if (x && !w) { w = x; counts.picturesMissing = Math.max(0, counts.picturesMissing - 1); } }
        }
        s += w ? attr('src', w) : attr(an, av);
        srcDone = true;
        continue;
      }
      if (an === 'background') {
        const w = st.picture(decodeEntities(av).text.trim(), base, 'attr');
        s += attr(an, w || av);
        continue;
      }
      if (an === 'style') {
        const css = rewriteCss(decodeEntities(av).text, base, st, PAGE_LIMITS.importDepth);
        s += attrText(an, css);
        continue;
      }
      if (an === 'href' && name === 'a') {
        const v = decodeEntities(av).text.trim();
        if (v && v[0] !== '#' && !/^(mailto|javascript|data|cid):/i.test(v)) {
          const abs = resolve(v, base);
          // a link to a place in this same page stays a link to the place
          if (abs && keyOf(abs) === keyOf(base) && abs.includes('#')) { s += attrText(an, abs.slice(abs.indexOf('#'))); continue; }
          if (abs) { s += attrText(an, abs); continue; }
        }
        s += attr(an, av);
        continue;
      }
      s += attr(an, av);
    }
    if (name === 'img' && !srcDone) {
      const set = get(attrs, 'srcset');
      if (set) for (const c of set.split(',')) { const u = c.trim().split(/\s+/)[0]; const x = u && st.picture(u, base, 'srcset'); if (x) { s += attr('src', x); break; } }
    }
    out.push(s + (t.selfClosing ? ' />' : '>'));
  }
  const view = safeHtml(out.join(''), { cidMap, linkTarget: null, showLinkUrls: false, maxPictureBytes: options.maxPictureBytes ?? PAGE_LIMITS.pictureChars });
  if (view.error) return { error: view.error };
  const text = htmlToText(html);
  let pictureStyle = view.pictureStyle;
  if (vectors.size) pictureStyle = pictureStyle.replace(/"(data:image\/png;base64,wa0s?\d+z)"/g, (m, stand) => (vectors.has(stand) ? '"' + vectors.get(stand) + '"' : m)); // one pass
  return {
    cut,
    quirks: quirks(html),
    fonts: st.fonts,
    html: pictureStyle + view.html,
    view,
    counts: { ...counts, picturesNotShownKinds: [...counts.picturesNotShownKinds].sort() },
    uses,
    base,
    charset: page.charset, guessed: page.guessed,
    text,
    // the page shows almost no text and no picture of its own, but has scripts: what it shows was made by them
    scriptMade: counts.scripts > 0 && text.replace(/\s+/g, '').length < 40 && counts.pictures === 0,
  };
}

/**
 * Whether a browser lays the page out in quirks mode (WHATWG HTML 13.2.6.4.1, the "initial" insertion mode, in short):
 * no DOCTYPE, or one of the old public identifiers of HTML 2 to 4 without a system identifier. The frame is then made
 * without a DOCTYPE so it lays the page out the same way (line heights in tables, sizes of the body).
 */
export function quirks(html) {
  let i = 0;
  const n = Math.min(html.length, 4096);
  for (;;) { // white space and comments before the DOCTYPE
    while (i < n && /\s/.test(html[i])) i++;
    if (html.startsWith('<!--', i)) { const e = html.indexOf('-->', i + 4); if (e === -1) return true; i = e + 3; continue; }
    break;
  }
  if (html.slice(i, i + 9).toLowerCase() !== '<!doctype') return true;
  const e = html.indexOf('>', i);
  const d = html.slice(i + 9, e === -1 ? n : e).replace(/\s+/g, ' ').trim().toLowerCase();
  if (!d.startsWith('html')) return true;
  const pub = /public\s*["']([^"']*)["']/.exec(d), sys = /public\s*["'][^"']*["']\s*["']([^"']*)["']/.exec(d);
  if (!pub) return /system/.test(d) && /ibm\/\/dtd html/.test(d) ? true : false;
  const id = pub[1];
  if (/^-\/\/w3o\/\/dtd w3 html strict 3\.0\/\/en\/\/|^-\/w3c\/dtd html 4\.0 transitional\/en|^html$/.test(id)) return true;
  if (/^(\+\/\/silmaril\/\/dtd html pro v0r11 19970101\/\/|-\/\/as\/\/dtd html 3\.0 aswedit|-\/\/advasoft ltd\/\/dtd html 3\.0|-\/\/ietf\/\/dtd html|-\/\/metrius\/\/|-\/\/microsoft\/\/dtd internet explorer|-\/\/netscape comm\. corp\.|-\/\/o'reilly and associates|-\/\/softquad|-\/\/spyglass|-\/\/sq\/\/|-\/\/sun microsystems corp\.|-\/\/w3c\/\/dtd html 3|-\/\/w3c\/\/dtd html 4\.0 frameset|-\/\/w3c\/\/dtd html 4\.0 transitional|-\/\/w3c\/\/dtd html experimental|-\/\/w3c\/\/dtd w3 html|-\/\/w3o\/\/dtd w3 html 3\.0|-\/\/webtechs\/\/dtd mozilla html)/.test(id)) return true;
  if (!sys && /^-\/\/w3c\/\/dtd html 4\.01 (frameset|transitional)\/\//.test(id)) return true;
  return false;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function base64(b) {
  const parts = [];
  for (let i = 0; i < b.length; i += 3 * 8192) {
    let s = '';
    const e = Math.min(b.length, i + 3 * 8192);
    for (let j = i; j < e; j += 3) {
      const n = (b[j] << 16) | ((j + 1 < e ? b[j + 1] : 0) << 8) | (j + 2 < e ? b[j + 2] : 0);
      s += B64[n >> 18] + B64[(n >> 12) & 63] + (j + 1 < e ? B64[(n >> 6) & 63] : '=') + (j + 2 < e ? B64[n & 63] : '=');
    }
    parts.push(s);
  }
  return parts.join('');
}

/**
 * The rules of style sheets (top level; an @media or @supports block counts as one rule with everything in it), indexed
 * by the classes (".name") and element names their selectors use. Rules for :root, * or html go to every drawing.
 * One pass over the text; quotes and comments skipped.
 */
function indexRules(sheets) {
  const rules = [], by = new Map(), always = [];
  for (const css of sheets) {
    let depth = 0, start = 0, q = null;
    for (let i = 0; i < css.length; i++) {
      const c = css[i];
      if (q) { if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '/' && css[i + 1] === '*') { const e = css.indexOf('*/', i + 2); i = e === -1 ? css.length : e + 1; continue; }
      if (c === '{') depth++;
      else if (c === '}' && depth > 0 && --depth === 0) {
        const text = css.slice(start, i + 1).trim(), n = rules.length;
        start = i + 1;
        if (/^@(font-face|keyframes|-webkit-keyframes|page|import|charset)/i.test(text)) continue;
        rules.push(text);
        // the selector part: everything up to the first '{' (for an @-block, the whole block is searched for names)
        const sel = text.startsWith('@') ? text : text.slice(0, text.indexOf('{'));
        let any = false;
        for (const m of sel.matchAll(/\.(-?[A-Za-z_][\w-]*)|(?:^|[\s>+~,(])([a-z][a-z0-9]*)(?=[\s.#:[>+~,){]|$)/g)) {
          const key = m[1] ? '.' + m[1] : m[2];
          if (!by.has(key)) by.set(key, []);
          const l = by.get(key); if (l[l.length - 1] !== n) l.push(n);
          any = true;
        }
        if (/:root|(^|[\s,>])\*|(^|[\s,>])html\b/.test(sel) || !any) always.push(n);
      }
    }
  }
  return { rules, by, always, n: sheets.length };
}

const xmlEscape = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// a start tag of an SVG drawing as XML: values decoded and quoted, names as written (the tokenizer gives them in lower
// case: viewBox becomes viewbox, which SVG does not read, so the camel-case names SVG uses are put back)
const SVG_NAMES = new Map('viewBox preserveAspectRatio gradientUnits gradientTransform patternUnits patternContentUnits patternTransform clipPathUnits maskUnits maskContentUnits markerWidth markerHeight markerUnits refX refY stdDeviation textLength lengthAdjust startOffset spreadMethod pathLength baseFrequency numOctaves kernelMatrix tableValues filterUnits primitiveUnits'.split(' ').map((x) => [x.toLowerCase(), x]));
const SVG_TAGS = new Map('linearGradient radialGradient clipPath foreignObject textPath feGaussianBlur feOffset feBlend feColorMatrix feComposite feFlood feMerge feMergeNode feMorphology feTurbulence feDropShadow'.split(' ').map((x) => [x.toLowerCase(), x]));
function tagXml(t, outer) {
  const name = SVG_TAGS.get(t.name) || t.name;
  let s = '<' + name;
  let ns = false;
  for (const [an, av] of t.attrs) {
    if (/^on/i.test(an)) continue;
    if (an === 'xmlns') ns = true;
    s += ' ' + (SVG_NAMES.get(an) || an) + '="' + xmlEscape(decodeEntities(av).text).replace(/"/g, '&quot;') + '"';
  }
  if (outer && !ns) s += ' xmlns="http://www.w3.org/2000/svg"';
  if (outer && !t.attrs.some((a) => a[0] === 'xmlns:xlink')) s += ' xmlns:xlink="http://www.w3.org/1999/xlink"';
  return s + (t.selfClosing ? '/>' : '>');
}
