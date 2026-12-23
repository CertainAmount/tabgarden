// A page of a saved web page archive (src/webarchive/read.js) made ready for the sandboxed frame: the addresses its
// HTML and style sheets name are looked up among the files of the archive, pictures found there are put in as data:
// pictures, style sheets found there are put in as <style>, and the result goes through safeHtml (the allow-list rebuild
// of Email File Viewer, src/mail/safe-html.js, unchanged): no script, handler, frame, form or outside address survives.
// What is not in the archive is not fetched. No DOM; the same code runs in the worker and in Node (tests/webarchive.mjs).
//
// safeHtml was made for mail and drops much of a web page without a word: most element names, most attributes (hidden,
// data-*, aria-*), the attributes of <html> and <body>, and the sense of > and of escapes in style sheets. So each of
// those is moved to where it is carried through, or counted for a sentence, before safeHtml sees the page:
//   elements      src/webarchive/elements.js  (shown, said, or nothing that a browser draws)
//   selectors     src/webarchive/css.js       (Names: one table for the sheets and the elements)
//   drawings      src/webarchive/drawing.js   (an <svg> with what it takes from the rest of the page)
//   <html>, <body>  the result's root: their class, id, lang and dir, set on the frame's own two elements
//
// Every pass here goes over its text once: the HTML through the mail engine's tokenizer, CSS with one regular
// expression that cannot go back (url( and @import), names and addresses with loops (tests/webarchive.mjs times them).

import { tokenize, decodeEntities, escapeHtml, htmlToText } from '../mail/html.js';
import { safeHtml, pictureDataUrl } from '../mail/safe-html.js';
import { decodeText } from '../mail/charset.js';
import { UNSEEN, LEFT, BASE_CSS, OpenElements, standIn, isStandIn, afterTemplate, formulaText, chosenText } from './elements.js';
import { Names, cleanCss, cssUnescape } from './css.js';
import { Drawings } from './drawing.js';

export const PAGE_LIMITS = {
  pictureChars: 96 * 1024 * 1024, // characters of data: pictures in one page (each picture once)
  cssChars: 16 * 1024 * 1024, // characters of style sheets put into one page
  cssWritten: 32 * 1024 * 1024, // the same after their selectors are written for the frame (css.js), which makes some longer
  importDepth: 8, // @import inside @import
  fontBytes: 64 * 1024 * 1024, // bytes of fonts handed to one page
  vectorBytes: 4 * 1024 * 1024, // bytes of one SVG picture
  svgCss: 64 * 1024, // characters of the page's style sheets copied into each SVG drawing written in the page
  svgTotal: 32 * 1024 * 1024, // characters of all SVG drawings written in one page
  svgTaken: 8 * 1024 * 1024, // characters of the shapes that drawings take from elsewhere (<use>), all drawings of one page together
  written: 64 * 1024 * 1024, // characters of a page as written for safeHtml, as many as it takes: the rest is cut (and said)
  tokens: 2_000_000, // tags and pieces of text of one page, as many as the tokenizer gives: the rest is cut (and said)
  // characters of a page's HTML read: the rest is cut (and said). The page is laid out in the frame on the tab's own
  // thread, so this bounds how long the tab is busy with one page
  html: 16 * 1024 * 1024,
};

// A frame made from srcdoc is never in quirks mode (HTML, 13.2.6.4.1: "an iframe srcdoc document" is left in no-quirks
// mode), so a page saved without a DOCTYPE gets the style rules the HTML standard gives quirks mode instead (15.3.8:
// tables do not inherit the font, white space and alignment around them; 15.4.2: the gap beside align=left/right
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
// The base of a message that gives no address of its own (RFC 2557, section 5: "thismessage:/"): an .mht whose page and
// pictures have relative addresses, or the page none, reads both against it
const NOWHERE = 'thismessage:/';
function resolve(ref, base) {
  if (!ref) return '';
  try { return new URL(ref, base || NOWHERE).href; } catch { return ''; }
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

/**
 * Index of the files of an archive by address (and by Content-ID for .mht); the first file with an address wins. A file
 * whose address is relative (.mht) is also found by the address it makes with the page's, and on its own.
 */
export function indexOf(archive) {
  const byUrl = new Map(), add = (k, r) => { if (k && !byUrl.has(k)) byUrl.set(k, r); };
  for (const r of archive.files) {
    add(keyOf(r.url), r);
    if (r.cid) add('cid:' + r.cid, r);
  }
  const page = archive.frames[0] ? resolve(archive.frames[0].main.url) : '';
  for (const r of archive.files) if (r.url) { add(keyOf(resolve(r.url, page)), r); add(keyOf(resolve(r.url)), r); }
  return byUrl;
}

// one regular expression over a style sheet: url(, @import, @font-face and image-set(, each found once, never going back
const CSS_REF = /url\(|@import\b|@font-face\b|(?:-webkit-)?image-set\(/gi;
// the descriptors of an @font-face rule that FontFace takes (CSS Fonts 4, section 4)
const FACE_DESCRIPTORS = { 'font-weight': 'weight', 'font-style': 'style', 'font-stretch': 'stretch', 'unicode-range': 'unicodeRange', 'font-display': 'display', 'font-feature-settings': 'featureSettings' };
// the end of what starts after the '{' or '(' before i (quotes skipped; what is inside in pairs): the place of its closing mark, or -1
function blockEnd(css, i, from = '{', to = '}') {
  let q = null, depth = 0;
  for (; i < css.length; i++) {
    const c = css[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c; else if (c === from) depth++; else if (c === to && !depth--) return i;
  }
  return -1;
}
// the declarations of a rule: name -> value, split at the ; outside quotes and brackets (a data: address holds one)
function declarations(body) {
  const decl = new Map();
  let q = null, depth = 0, start = 0;
  const take = (to) => { const part = body.slice(start, to), c = part.indexOf(':'); if (c > 0) decl.set(part.slice(0, c).trim().toLowerCase(), part.slice(c + 1).trim()); start = to + 1; };
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c; else if (c === '(') depth++; else if (c === ')') { if (depth) depth--; } else if (c === ';' && !depth) take(i);
  }
  take(body.length);
  return decl;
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
// a media condition from an attribute or an @import, put in front of a sheet: nothing that could end it early
const mediaOf = (v) => (/[{};<]/.test(v) ? 'not all' : v);

/**
 * Rewrite a style sheet (cleaned by cleanCss): url() of a picture in the archive becomes url(cid:wa-<n>); @import of a
 * sheet in the archive becomes that sheet's text (rewritten the same way, at most PAGE_LIMITS.importDepth deep).
 * Addresses outside the archive are left as written, for safeHtml to take out and count.
 */
function rewriteCss(css, base, st, depth) {
  const out = [];
  let last = 0;
  const re = new RegExp(CSS_REF.source, 'gi');
  let m;
  while ((m = re.exec(css))) {
    const at = m.index, what = m[0].toLowerCase();
    if (what === '@font-face') { // @font-face { ... }: a font in the archive goes to the frame on its own (FontFace)
      const open = css.indexOf('{', at), end = open === -1 ? -1 : blockEnd(css, open + 1);
      if (end === -1) break; // no block closes after this one, so none after it either (each search would go to the end)
      re.lastIndex = end + 1;
      const decl = declarations(css.slice(open + 1, end));
      const family = unquote(decl.get('font-family') || '');
      const urls = fontUrls(decl.get('src') || '').map((x) => x.trim());
      let font = null;
      for (const u of urls) { const r = DATA.test(u) ? st.dataFile(u) : st.find(resolve(u, base)); if (r && (DATA.test(u) ? r.data.length : kindOf(r) === 'font')) { font = r; break; } }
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
        st.fonts.push({ family, n: fontN, descriptors, data: font.data });
        st.counts.fonts++;
      } else if (!st.fontKeys.has(key)) st.counts.fontsOverLimit++;
      out.push(css.slice(last, at));
      last = end + 1;
      continue;
    }
    if (what[0] === '@') {
      // @import <string or url()> [layer] [supports()] [media] ;
      let i = at + 7;
      while (i < css.length && /\s/.test(css[i])) i++;
      let ref = null, end = i;
      if (css[i] === '"' || css[i] === "'") { const q = css.indexOf(css[i], i + 1); if (q !== -1) { ref = css.slice(i + 1, q); end = q + 1; } }
      else if (css.slice(i, i + 4).toLowerCase() === 'url(') { const p = css.indexOf(')', i + 4); if (p !== -1) { ref = css.slice(i + 4, p).trim().replace(/^(["'])([\s\S]*)\1$/, '$2'); end = p + 1; } }
      const semi = css.indexOf(';', end);
      if (semi === -1) break;
      if (ref == null) continue;
      const media = css.slice(end, semi).trim();
      const r = DATA.test(ref) ? st.dataFile(ref) : st.find(resolve(ref.trim(), base));
      // each sheet is put in once per page: a sheet imported again (k times at each of 8 levels is k^8 copies) adds nothing
      // a browser would show differently, as later rules repeat earlier ones
      const sheetN = r ? (r.same >= 0 ? r.same : r.n) : -1;
      if (r && kindOf(r) === 'style' && depth < PAGE_LIMITS.importDepth && st.cssChars < PAGE_LIMITS.cssChars && !st.sheets.has(sheetN)) {
        st.sheets.add(sheetN);
        const inner = rewriteCss(cleanCss(textOf(r, 'utf-8').text), r.url || base, st, depth + 1);
        st.cssChars += inner.length;
        st.use(r);
        out.push(css.slice(last, at), importedAs(media, inner));
        last = semi + 1;
        re.lastIndex = semi + 1;
        st.imports++;
      } else { // taken out here, or safeHtml counts it once more, as an address on the web
        if (r) st.counts.importsNotUsed++; else st.counts.stylesMissing++; // (not in the archive: said as a style sheet that is missing)
        out.push(css.slice(last, at)); last = semi + 1; re.lastIndex = semi + 1;
      }
      continue;
    }
    if (what !== 'url(') {
      // image-set(a 1x, b 2x): safeHtml takes the function out whole, so the first of its pictures that is in the archive stands for it
      const end = blockEnd(css, at + m[0].length, '(', ')');
      if (end === -1) break;
      let w;
      for (const u of setUrls(css.slice(at + m[0].length, end))) { w = st.picture(u, base, 'srcset'); if (w) break; }
      if (w === undefined) st.counts.cssMissing++;
      out.push(css.slice(last, at), w ? `url(${w})` : 'none');
      last = end + 1; re.lastIndex = end + 1;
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
    ref = cssUnescape(ref).trim();
    const rewritten = st.picture(ref, base, 'css');
    // (a picture written in the sheet itself, or one of the archive, that is not drawn has been counted: no address is left)
    if (rewritten || rewritten === null) { out.push(css.slice(last, at), rewritten ? `url(${rewritten})` : 'none'); last = end + 1; }
  }
  out.push(css.slice(last));
  return out.join('');
}
// the addresses of an image-set( ): its strings (but for those in type( )), and its url( ) without quotes
function setUrls(s) {
  const out = [], NEXT = /["']|url\(|type\(/gi;
  for (let m; (m = NEXT.exec(s));) {
    const c = m[0].toLowerCase();
    let i = NEXT.lastIndex;
    if (c === 'url(') while (i < s.length && /\s/.test(s[i])) i++;
    if (c === 'type(' || (c === 'url(' && s[i] !== '"' && s[i] !== "'")) {
      const e = s.indexOf(')', i);
      if (e === -1) break;
      if (c === 'url(') out.push(cssUnescape(s.slice(i, e)).trim());
      NEXT.lastIndex = e + 1;
    } else if (c !== 'url(') { const e = s.indexOf(c, i); if (e === -1) break; out.push(cssUnescape(s.slice(i, e)).trim()); NEXT.lastIndex = e + 1; }
  }
  return out;
}
// what stands between the address of an @import and its ; : layer, layer(name), supports(...), media conditions
function importedAs(rest, inner) {
  let s = rest, open = '', close = '';
  const layer = /^layer(?:\(\s*([\w.-]+)\s*\))?(?=\s|$|supports)/i.exec(s);
  if (layer) { open += `@layer ${layer[1] || ''}{`; close += '}'; s = s.slice(layer[0].length).trim(); }
  if (/^supports\(/i.test(s)) { const e = blockEnd(s, 9, '(', ')'); if (e !== -1) { const c = s.slice(9, e); open += `@supports ${/^\s*(\(|not\b|selector\()/i.test(c) ? c : `(${c})`}{`; close += '}'; s = s.slice(e + 1).trim(); } }
  if (s && s.toLowerCase() !== 'all') { open += `@media ${mediaOf(s)}{`; close += '}'; }
  return open + inner + close;
}

// ---------- data: addresses ----------
const DATA = /^\s*data:/i;
/** The type and the bytes of a data: address (RFC 2397), or null. */
function readData(ref) {
  const u = ref.trim(), hash = u.indexOf('#'), all = hash === -1 ? u : u.slice(0, hash), comma = all.indexOf(',');
  if (comma === -1) return null;
  const head = all.slice(5, comma).toLowerCase();
  let body = all.slice(comma + 1);
  const mime = head.split(';')[0].trim();
  if (!/;\s*base64\s*$/.test(head)) { // the bytes as %XX or as they are
    const enc = new TextEncoder().encode(body), out = new Uint8Array(enc.length);
    let n = 0;
    for (let i = 0; i < enc.length; i++) {
      const v = enc[i] === 37 && i + 2 < enc.length ? parseInt(String.fromCharCode(enc[i + 1], enc[i + 2]), 16) : NaN;
      if (Number.isNaN(v) || !/^[0-9a-f]{2}$/i.test(String.fromCharCode(enc[i + 1], enc[i + 2]))) out[n++] = enc[i]; else { out[n++] = v; i += 2; }
    }
    return { mime, data: out.slice(0, n) };
  }
  if (body.includes('%')) try { body = decodeURIComponent(body); } catch { return null; }
  try { const s = atob(body.replace(/\s/g, '')), b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return { mime, data: b }; } catch { return null; }
}

// an attribute written back as it was given (the value as written, with " escaped)
const attr = (n, v) => ` ${n}="${String(v).replace(/"/g, '&quot;')}"`;
const attrText = (n, v) => ` ${n}="${escapeHtml(v)}"`;
const get = (attrs, n) => { const a = attrs.find((x) => x[0] === n); return a ? decodeEntities(a[1]).text.trim() : null; };
const has = (attrs, n) => attrs.some((x) => x[0] === n);
// text of the page put between tags again: a < in it is text (the tokens on both sides of it could make a tag of it)
const asText = (s) => s.replace(/</g, '&lt;');
// numeric references 128 to 159 mean the characters windows-1252 has there (WHATWG HTML 13.2.5.80); a browser reads those of
// the page itself, this is for the title
const oldReferences = (s) => s.replace(/&#(?:(1[2-5]\d)|x([89][0-9a-f]))(?:;|(?![0-9a-f]))/gi, (m, d, h) => { const n = d ? Number(d) : parseInt(h, 16); return n < 128 || n > 159 ? m : new TextDecoder('windows-1252').decode(Uint8Array.of(n)); });
// the addresses of a srcset, in its order (WHATWG HTML 4.8.4.3.12, in short: an address can hold a comma, not end with one)
function srcsetUrls(set) {
  const out = [];
  let i = 0;
  while (i < set.length) {
    while (i < set.length && /[\s,]/.test(set[i])) i++;
    let a = i;
    while (i < set.length && !/\s/.test(set[i])) i++;
    let e = i;
    while (e > a && set[e - 1] === ',') e--;
    if (e > a) out.push(set.slice(a, e));
    if (e === i) while (i < set.length && set[i] !== ',') i++; // its width or density
  }
  return out;
}

// an SVG file's start: white space, an XML declaration, comments, <svg. Comments one after another are the same as one
// comment from the first <!-- to the last --> (what is between them can be anything), so one comment is looked for: with
// a repeated lazy comment, /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i tried every way to split the
// comments of a start with no <svg after them (2026-12-09: 2 to the power of their count, in 512 bytes)
const SVG_START = /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*-->\s*)?<svg[\s>]/i;
// pictures a browser draws that safeHtml does not take as data: (it takes five kinds): given to the frame as pictures, never as documents
const DRAWN_AS_FILES = new Set(['image/svg+xml', 'image/avif', 'image/x-icon']);
function pictureType(r) {
  const seen = sniffPicture(r.data);
  if (seen) return seen;
  if (SHOWN_PICTURES.has(r.mime)) return 'broken ' + r.mime; // (said to be a PNG, JPEG ..., and does not start as any picture: a browser draws nothing)
  if (/svg\+xml/.test(r.mime) || SVG_START.test(String.fromCharCode.apply(null, r.data.subarray(0, 512)))) return 'image/svg+xml';
  if (/^image\/(x-icon|vnd\.microsoft\.icon|ico)$/.test(r.mime)) return 'image/x-icon';
  return r.mime.startsWith('image/') ? r.mime : null;
}

// attributes that name an address: safeHtml takes them out and counts those that name one on the web
const ADDRESS = new Set(['src', 'href', 'background', 'poster', 'data', 'lowsrc', 'dynsrc', 'action', 'formaction', 'xlink:href', 'codebase', 'longdesc', 'ping', 'manifest', 'profile', 'archive', 'classid', 'icon', 'cite', 'attributionsrc']);
const COLOUR = /^#?[a-z0-9]{1,20}$/i;
const colour = (v) => (/^[0-9a-f]{6}$/i.test(v) ? '#' + v : v);
const TABLE_PARTS = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr']), CELLS = new Set(['td', 'th', 'caption']);
const OLD_PLUGIN = /flash|futuresplash|java|silverlight|director|x-ms-|x-oleobject/i, LOOKED = 4e6;
const PUSHED = new Set(['submit', 'reset', 'button']), NO_TEXT = new Set(['password', 'file', 'range', 'color']);

/**
 * The page of one frame, ready for the frame: { html, css, root, title, fonts, copy, counts, view, text, uses: Set of
 * resource numbers ... }.
 * html is safeHtml's output (with its picture style first); css: the tool's own rules that go before it; root: { html, body },
 * each { class, id, lang, dir }, for the frame's own two elements; copy: html as it goes into a saved copy (other words
 * in the boxes that stand where frames were); counts say what was found, put in and left out.
 * labels: { frame: 'Frame {n}: {name}', missing: '… {name}', saved: 'Frame {n}: {name} …', nameless: 'no address' } for those boxes.
 */
export function makePage(archive, frameNo, options = {}) {
  const frame = archive.frames[frameNo];
  const byUrl = options.index || indexOf(archive);
  const counts = {
    pictures: 0, picturesMissing: 0, picturesNotShown: 0, picturesNotShownKinds: new Set(), styles: 0, stylesMissing: 0, imports: 0, importsNotUsed: 0,
    fonts: 0, fontsMissing: 0, fontsOverLimit: 0, fontsBadName: 0, picturesOverLimit: 0, vector: 0, cssMissing: 0, scripts: 0, frames: 0, framesMissing: 0,
    svg: 0, svgShown: 0, svgEmpty: 0, svgMissing: 0, leftOut: 0, leftOutKinds: [], formulas: 0, unmatched: 0,
  };
  const leftKinds = new Map();
  const cidMap = new Map();
  const vectors = new Map(); // stand-in data: address -> the SVG, AVIF or ICO picture
  const uses = new Set(), missed = new Set(), dataFiles = new Map(), sizes = new Map();
  const extra = { handlers: 0, forms: 0, links: 0 }; // what safeHtml would have counted of the elements that do not reach it
  const st = {
    counts, picBytes: 0, cssChars: 0, imports: 0, fonts: [], fontKeys: new Set(), fontFiles: new Set(), fontBytes: 0, sheets: new Set(),
    find: (u) => (u ? byUrl.get(keyOf(u)) || null : null),
    use: (r) => { if (typeof r.n === 'number') uses.add(r.n); },
    // a data: address as a file of the archive (the same address again is the same file)
    dataFile(ref) {
      if (!dataFiles.has(ref)) { const d = readData(ref); dataFiles.set(ref, d && { ...d, n: 'd' + dataFiles.size, url: '', same: -1 }); }
      return dataFiles.get(ref);
    },
    // a picture reference: the cid: address to write; null when the picture is here and not drawn (counted); undefined when it is
    // not in the archive (counted, once for each address, unless where is 'srcset': other addresses are tried)
    picture(ref, base, where) {
      if (!ref || ref[0] === '#') return undefined;
      const inline = DATA.test(ref), url = inline ? ref : /^cid:/i.test(ref) ? 'cid:' + ref.slice(4) : resolve(ref, base);
      const r = inline ? this.dataFile(ref) : this.find(url);
      if (!r && !inline) {
        if (where !== 'srcset' && !missed.has(where + url)) {
          missed.add(where + url);
          if (where !== 'css') counts.picturesMissing++; else if (FONT_EXT.test(ref)) counts.fontsMissing++; else counts.cssMissing++;
        }
        return undefined;
      }
      if (r) this.use(r);
      const id = 'wa-' + (r ? (r.same >= 0 ? r.same : r.n) : 'bad'); // the same bytes under another address are one picture
      if (!cidMap.has(id)) {
        const t = r && pictureType(r);
        // every picture of the page is made into data: text here, so their bytes are counted before (entries whose
        // ranges overlap could name far more bytes than the file holds): past PAGE_LIMITS.pictureChars, left out and said
        if (r && t && st.picBytes + r.data.length * 4 / 3 > PAGE_LIMITS.pictureChars) { counts.picturesOverLimit++; cidMap.set(id, null); return null; }
        let to = t && SHOWN_PICTURES.has(t) ? pictureDataUrl(r.data, t) : null;
        if (!to && t && DRAWN_AS_FILES.has(t) && r.data.length <= PAGE_LIMITS.vectorBytes) {
          // safeHtml takes data: pictures of five raster kinds only. An SVG or AVIF picture is drawn as an image (an SVG
          // shown as a picture runs no script and loads nothing, HTML 4.8.4.3 and SVG 2, 2.3), so it
          // goes in under a stand-in address of a kind safeHtml keeps, swapped for the real one in its output below
          to = 'data:image/png;base64,wa0' + r.n + 'z';
          vectors.set(to, 'data:' + t + ';base64,' + base64(r.data));
          if (t !== 'image/x-icon') counts.vector++;
        }
        if (r && t) st.picBytes += r.data.length * 4 / 3; // (one that is no picture counts too: its bytes were asked for)
        if (!to) { counts.picturesNotShown++; counts.picturesNotShownKinds.add(t === 'image/svg+xml' ? 'SVG' : t === 'image/avif' ? 'AVIF' : (t || '?').replace(/^(broken )?image\//, '').toUpperCase()); cidMap.set(id, null); return null; }
        cidMap.set(id, to);
        counts.pictures++;
      } else if (cidMap.get(id) === null) return null;
      return 'cid:' + id;
    },
  };
  const page = textOf(frame.main);
  let html = page.text;
  let cut = html.length > PAGE_LIMITS.html;
  if (cut) html = html.slice(0, PAGE_LIMITS.html);
  const old = quirks(html);
  const own = resolve(frame.main.url, frameNo ? resolve(archive.frames[0].main.url) : ''); // the page's own address
  let base = own;
  const toks = tokenize(html, PAGE_LIMITS.tokens);
  if (toks.length > PAGE_LIMITS.tokens) cut = true; // (the tokenizer stops there)
  // <base href> first: it sets the address every other address of the page is read against
  for (const t of toks) if (t.type === 'start' && t.name === 'base') { const h = get(t.attrs, 'href'); if (h) { const b = resolve(h, base); if (b) base = b; } break; }

  // ---------- the style sheets first: which attributes and names they choose elements by ----------
  const standIns = new Set();
  for (const t of toks) if (t.type === 'start' && isStandIn(t.name)) standIns.add(standIn(t.name));
  const names = new Names(old, standIns);
  const pageCss = [], sheetAt = new Map(); // the sheets as written (for drawings); the token a sheet stands at -> its text for the frame
  let written = 0;
  const putSheet = (at, text, from, media) => {
    const css = rewriteCss(cleanCss(text), from, st, 0);
    st.cssChars += css.length;
    pageCss.push(css);
    const s = names.sheet(css, PAGE_LIMITS.cssWritten - written);
    if (s === null) { counts.importsNotUsed++; return; }
    written += s.length;
    const m = media && media.toLowerCase() !== 'all' ? names.atRule(mediaOf(media)) : null;
    // (a "</style" inside a sheet would end the element early when safeHtml reads it)
    sheetAt.set(at, (m ? `@media ${m}{${s}}` : s).replace(/<\/(style)/gi, '<\\/$1'));
  };
  for (let ti = 0; ti < toks.length; ti++) {
    const t = toks[ti];
    if (t.type !== 'start') continue;
    if (t.name === 'template') { ti = afterTemplate(toks, ti) - 1; continue; } // (its sheets apply to nothing on the page)
    if (t.name === 'style') {
      const type = (get(t.attrs, 'type') || '').toLowerCase(), next = toks[ti + 1];
      if ((type === '' || type === 'text/css') && next && next.type === 'text' && next.raw === 'style') putSheet(ti, next.data, base, get(t.attrs, 'media'));
    } else if (t.name === 'link') {
      const rel = (get(t.attrs, 'rel') || '').toLowerCase().split(/\s+/);
      if (!rel.includes('stylesheet') || rel.includes('alternate') || has(t.attrs, 'disabled')) continue; // (a browser does not apply these)
      const href = get(t.attrs, 'href') || '';
      const r = DATA.test(href) ? st.dataFile(href) : st.find(resolve(href, base));
      if (r && (kindOf(r) === 'style' || (DATA.test(href) && !r.mime)) && st.cssChars < PAGE_LIMITS.cssChars) {
        st.use(r);
        counts.styles++;
        putSheet(ti, textOf(r, 'utf-8').text, r.url || base, get(t.attrs, 'media'));
      } else if (r && kindOf(r) === 'style') counts.importsNotUsed++;
      else counts.stylesMissing++;
    }
  }

  // ---------- the frames of this page: each one stands once, in the order of the page ----------
  const kids = new Map();
  const kid = (k, f) => { if (!kids.has(k)) kids.set(k, []); kids.get(k).push(f); };
  for (const f of archive.frames) {
    // (an .mht does not say which page a frame is in: any other page of it can be the one)
    if (f.n === frameNo || (archive.kind === 'mht' ? f.n === 0 : f.parent !== frameNo)) continue;
    kid('u ' + keyOf(resolve(f.main.url, own)), f);
    if (f.main.cid) kid('u cid:' + f.main.cid, f);
    if (f.name) kid('n ' + f.name, f);
  }
  const placed = new Set();
  const frameOf = (keys) => {
    for (const k of keys) { const l = kids.get(k); if (!l) continue; const i = l.findIndex((f) => !placed.has(f.n)); const f = i === -1 ? l[l.length - 1] : l[i]; l.splice(0, i === -1 ? l.length - 1 : i); placed.add(f.n); return f; } // (those passed are not looked at again)
    return null;
  };

  // ---------- the page ----------
  const out = [], boxes = [], root = { html: {}, body: {} }, hints = [];
  const handlers = (attrs) => { for (const [an] of attrs) if (/^on/.test(an)) extra.handlers++; };
  // the classes an element gets: its own (written as the sheets write them), those of the attribute selectors it matches, hidden
  const classesOf = (attrs, cls) => {
    for (const [an, av] of attrs) {
      if (an === 'class') { for (const w of decodeEntities(av).text.split(/[ \t\r\n\f]+/)) if (w) cls.add(names.cls(w)); }
      else if (an === 'hidden' || an === 'popover') cls.add('wa-hidden'); // (a popover is out of sight until a script or a button opens it)
    }
    names.match(attrs, cls);
    return cls;
  };
  // width="600" is weaker than any rule of the page (WHATWG HTML 15.2 and 15.4.3, "maps to the dimension property"), so for the
  // elements shown as a picture or a box it is a rule of its own (safeHtml would make it a style of the element, which wins)
  const sized = (attrs, cls, svg = false) => {
    for (const dim of ['width', 'height']) {
      // (an <svg> has CSS lengths there: width="1em"; the other elements a number of pixels or a percentage)
      const m = (svg ? /^(\d{0,5}(?:\.\d{1,6})?)(%|[a-z]{1,4})?$/i : /^(\d{1,5}(?:\.\d{1,6})?)\s*(%)?/).exec(get(attrs, dim) || '');
      if (!m || !m[1]) continue;
      const value = Number(m[1]) + (m[2] || 'px').toLowerCase(), c = `wa-${dim[0]}${value.replace('.', '_').replace('%', 'p')}`;
      sizes.set(c, `:where(.${c}){${dim}:${value}}`);
      cls.add(c);
    }
    return cls;
  };
  const styleOf = (v) => rewriteCss(cleanCss(decodeEntities(v).text), base, st, PAGE_LIMITS.importDepth);
  // an address attribute that is worth counting: one that is not in the archive and not written in the page itself
  const outside = (an, av) => {
    const v = decodeEntities(av).text.trim();
    if (!v || /^(data|blob|about):/i.test(v)) return '';
    if (/^(javascript|vbscript|file):/i.test(v)) { extra.links++; return ''; }
    return st.find(resolve(v, base)) ? '' : attr(an, av);
  };
  const addresses = (attrs) => attrs.map(([an, av]) => (ADDRESS.has(an) ? outside(an, av) : an === 'srcset' && srcsetUrls(decodeEntities(av).text).some((u) => !DATA.test(u) && !st.find(resolve(u, base))) ? attr(an, av) : '')).join('');
  // the start tag of an element, under its own name or its stand-in's
  const start = (t, { cls = new Set(), skip = '', style = '', add = '' } = {}) => {
    const { name, attrs } = t, tag = standIn(name), drop = skip ? skip.split(' ') : [];
    if (tag !== name) { cls.add('wa-e'); cls.add(names.typeClass(name)); }
    classesOf(attrs, cls);
    let s = '', css = style + names.valuesOf(attrs);
    for (const [an, av] of attrs) {
      if (an === 'class' || an === 'hidden' || an === 'popover' || an === 'srcset' || drop.includes(an) || an.startsWith('data-') || an.startsWith('aria-')) continue;
      if (an === 'style') { css += styleOf(av); continue; }
      if (an === 'id' || (an === 'name' && name === 'a' && !has(attrs, 'id'))) { const v = decodeEntities(av).text.trim(); if (v) s += attrText('id', names.id(v)); continue; }
      if (an === 'background') { const w = st.picture(decodeEntities(av).text.trim(), base, 'attr'); if (w) s += attr(an, w); else if (w === undefined) s += outside(an, av); continue; }
      if (an === 'href' && name === 'a') {
        const v = decodeEntities(av).text.trim();
        const place = (u) => { let id = u.slice(u.indexOf('#') + 1); try { id = decodeURIComponent(id); } catch { /* as written */ } const to = names.id(id); return to === id ? u.slice(u.indexOf('#')) : '#' + to; };
        if (v[0] === '#') { s += attrText(an, place(v)); continue; }
        if (v && !/^(mailto|javascript|data|cid):/i.test(v)) {
          const abs = resolve(v, base);
          // a link to a place in this same page stays a link to the place
          if (abs && keyOf(abs) === keyOf(own) && abs.includes('#')) { s += attrText(an, place(abs)); continue; }
          if (abs) { s += attrText(an, abs); continue; }
        }
        s += attr(an, av);
        continue;
      }
      s += ADDRESS.has(an) ? outside(an, av) : attr(an, av);
    }
    if (!drop.includes('srcset')) s += addresses(attrs.filter((x) => x[0] === 'srcset'));
    return `<${tag}${cls.size ? attrText('class', [...cls].join(' ')) : ''}${add}${s}${css ? attrText('style', css) : ''}>`;
  };
  const picture = (w, cls = '') => `<img${cls ? ` class="${cls}"` : ''} src="${w}" alt="">`;
  const left = (kind) => { counts.leftOut++; leftKinds.set(kind, (leftKinds.get(kind) || 0) + 1); };
  // the picture an <img> shows: its src, else a candidate of srcset that is in the archive (which keeps the one the browser
  // used); null or undefined when there is none (st.picture)
  const imageOf = (attrs, sets) => {
    const src = get(attrs, 'src') || '';
    let w = src ? st.picture(src, base, 'srcset') : undefined;
    if (!w) for (const set of sets) { if (set) for (const u of srcsetUrls(set)) if ((w = st.picture(u, base, 'srcset') || w)) break; if (w) break; }
    if (w === undefined && src) st.picture(src, base, 'img'); // (counted as missing)
    return w;
  };
  const dataOf = (w) => (w ? vectors.get(cidMap.get(w.slice(4))) || cidMap.get(w.slice(4)) : null); // its data: address
  const open = new OpenElements(), outer = (nm) => open.closes(nm) >= 0;
  const drawings = new Drawings(toks, pageCss, {
    picture: (ref) => dataOf(st.picture(ref, base, 'img')),
    image: (attrs) => dataOf(imageOf(attrs, [get(attrs, 'srcset')])),
    handlers, left, outer, formula: () => { counts.formulas++; },
    svgFile: (ref) => { const r = st.find(resolve(ref, base)); if (!r || pictureType(r) !== 'image/svg+xml' || r.data.length > PAGE_LIMITS.vectorBytes) return null; st.use(r); return textOf(r, 'utf-8').text; },
  }, PAGE_LIMITS);

  let looked = 0; // tokens looked through for what is inside an <object>
  let sources = null; // srcset values of the <source> elements of the open <picture>
  let title = null, gap = false, form = null, plain = false; // gap: between the cells of a table; form: how the open <form> was written
  for (let ti = 0; ti < toks.length; ti++) {
    if (options.onProgress && ti % 50000 === 0 && ti) options.onProgress(ti);
    const t = toks[ti];
    if (t.type === 'text') {
      if (plain || t.raw === 'xmp') out.push(escapeHtml(t.data));
      else if (!t.raw) out.push(asText(t.data));
      continue;
    }
    if (t.type === 'comment' || t.type === 'doctype') continue;
    const { name, attrs } = t;
    if (t.type === 'end') {
      open.end(name);
      if (TABLE_PARTS.has(name) || CELLS.has(name)) gap = name !== 'table';
      if (name === 'picture') sources = null;
      if (name === 'form') { if (form === 'drawn') out.push('</center>'); form = null; continue; }
      if (UNSEEN.has(name) || (LEFT[name] && name !== 'object') || ['html', 'body', 'frameset', 'frame', 'iframe', 'svg', 'math', 'input', 'select', 'textarea', 'image'].includes(name)) continue;
      out.push(`</${standIn(name)}>`);
      continue;
    }
    if (TABLE_PARTS.has(name)) gap = true; else if (CELLS.has(name)) gap = false;

    if (name === 'html' || name === 'body') {
      // the frame has these two elements already: their class, id and language go on them. Their style and colours are rules:
      // the attributes of an old page weaker than its sheets, a style attribute stronger (the frame's own <body> is what the
      // rules for body, and the colours a browser paints the whole window with, apply to)
      handlers(attrs);
      const to = root[name];
      if (to.seen) continue;
      to.seen = true;
      const cls = classesOf(attrs, new Set());
      if (cls.size) to.class = [...cls].join(' ');
      const id = get(attrs, 'id'), lang = get(attrs, 'lang'), dir = (get(attrs, 'dir') || '').toLowerCase(), style = attrs.find((x) => x[0] === 'style');
      if (id) to.id = 'mail-' + names.id(id); // (the prefix safeHtml gives every id and every #id of the sheets)
      if (lang && /^[a-z0-9-]{1,60}$/i.test(lang)) to.lang = lang;
      if (['ltr', 'rtl', 'auto'].includes(dir)) to.dir = dir;
      if (style) hints.push(`${name}:not(#z):not(#z){${styleOf(style[1])}}`);
      if (name === 'body') {
        const of = (n) => { const v = get(attrs, n); return v && COLOUR.test(v) ? colour(v) : null; };
        const w = get(attrs, 'background') ? st.picture(get(attrs, 'background'), base, 'attr') : null;
        const rule = [of('bgcolor') && `background-color:${of('bgcolor')}`, of('text') && `color:${of('text')}`, w && `background-image:url(${w})`].filter(Boolean);
        if (rule.length) hints.unshift(`:where(body){${rule.join(';')}}`);
        if (of('link')) hints.unshift(`:where(a:link){color:${of('link')}}`);
      }
      continue;
    }
    if (UNSEEN.has(name)) {
      if (name === 'script') { counts.scripts++; out.push('<script' + attrs.filter((x) => /^on/.test(x[0])).map(() => ' onload="1"').slice(0, 1).join('') + '></script>'); } // (counted by safeHtml)
      else if (name === 'style') { if (sheetAt.has(ti)) out.push('<style>', sheetAt.get(ti), '</style>'); }
      else if (name === 'link') { if (sheetAt.has(ti)) out.push('<style>', sheetAt.get(ti), '</style>'); else out.push('<link' + addresses(attrs) + '>'); }
      else if (name === 'meta') out.push('<meta' + attrs.map(([n, v]) => attr(n, v)).join('') + '>');
      else if (name === 'title') { const next = toks[ti + 1]; if (title === null) title = next && next.type === 'text' && next.raw === 'title' ? decodeEntities(oldReferences(next.data)).text : ''; }
      else if (name === 'template') { if (has(attrs, 'shadowrootmode')) left('web component'); ti = afterTemplate(toks, ti) - 1; }
      else if (name === 'datalist') ti = open.skip(toks, ti).next - 1;
      else if (name !== 'head' && name !== 'base') {
        if (name === 'source' && sources) { const set = get(attrs, 'srcset'); if (set) sources.push(set); }
        const a = addresses(attrs);
        if (a) out.push(`<${name}${a}>`);
      }
      continue;
    }
    if (name === 'svg') {
      // an SVG drawing written in the page: safeHtml drops <svg>, so it becomes a picture of its own (drawing.js), in an
      // <img> with the element's class, size and style
      counts.svg++;
      const d = drawings.at(ti);
      ti = d.next - 1;
      if (d.state === 'shown') counts.svgShown++; else if (d.state === 'empty') counts.svgEmpty++; else if (d.state === 'missing') counts.svgMissing++;
      const id = 'wa-svg' + d.key;
      if (d.doc) { const stand = 'data:image/png;base64,wa0s' + d.key + 'z'; vectors.set(stand, 'data:image/svg+xml;base64,' + base64(new TextEncoder().encode(d.doc))); cidMap.set(id, stand); }
      const label = get(attrs, 'aria-label');
      out.push(start({ name, attrs: attrs.filter((x) => !/^on/.test(x[0])) }, { cls: sized(attrs, new Set(), true), skip: 'width height xmlns', add: `${d.key ? ` src="cid:${id}"` : ''}${attrText('alt', label || '')}` }));
      continue;
    }
    if (name === 'math') {
      const f = formulaText(toks, ti, outer);
      ti = f.next - 1;
      counts.formulas++;
      out.push(start(t), asText(f.text), '</acronym>');
      continue;
    }
    if (name === 'iframe' || name === 'frame') {
      // a box with the frame's name where the frame was (the frame is shown on its own, from the list of frames), with the
      // class, size and style the frame had: one that was not seen in the page is not seen here
      counts.frames++;
      const src = resolve(get(attrs, 'src') || '', base), nm = get(attrs, 'name') || '';
      const f = frameOf([src && 'u ' + keyOf(src), nm && 'n ' + nm, !src && 'u about:' + (has(attrs, 'srcdoc') ? 'srcdoc' : 'blank')].filter(Boolean));
      if (!f) counts.framesMissing++;
      const labels = options.labels || {}, what = ((f && f.main.url) || src || nm || labels.nameless || '').slice(0, 300);
      const say = (s) => s.replace('{n}', f ? String(f.n) : '?').replace('{name}', () => what);
      const label = say(f || !labels.missing ? labels.frame || 'Frame {n}: {name}' : labels.missing);
      // (its words are put in when safeHtml is done, at a mark no page can hold: the frame and a saved copy have different ones)
      out.push(start(t, { cls: sized(attrs, new Set(['wa-box'])), skip: 'width height name srcdoc' }), names.sign('box' + boxes.length), '</acronym>');
      boxes.push({ here: label, copy: f && labels.saved ? say(labels.saved) : label });
      if (name === 'iframe') { // its fallback content up to </iframe> is raw text in the tokenizer: skip the end tag too
        if (toks[ti + 1] && toks[ti + 1].type === 'text' && toks[ti + 1].raw === 'iframe') ti++;
        if (toks[ti + 1] && toks[ti + 1].type === 'end' && toks[ti + 1].name === 'iframe') ti++;
      }
      continue;
    }
    if (name === 'frameset') { handlers(attrs); continue; } // its frames stand one under another
    if (LEFT[name]) {
      const ti0 = ti, { next, closed } = name === 'embed' || name === 'area' ? { next: ti + 1, closed: true } : open.skip(toks, ti);
      ti = next - 1;
      if (name === 'area') { left(LEFT[name]); handlers(attrs); continue; }
      const cls = sized(attrs, new Set()), skip = 'width height value';
      // an <object> or <embed> that shows a picture of the archive is that picture
      const ref = name === 'object' ? get(attrs, 'data') : name === 'embed' ? get(attrs, 'src') : null;
      const file = ref ? (DATA.test(ref) ? st.dataFile(ref) : st.find(resolve(ref, base))) : null;
      const w = file && pictureType(file) ? st.picture(ref, base, 'srcset') : null;
      if (w) { const whole = has(attrs, 'width') || has(attrs, 'height'); if (!whole) cls.add('wa-auto'); out.push(start(t, { cls, skip }), picture(w, whole ? 'wa-e wa-fit' : 'wa-e'), '</acronym>'); continue; }
      left(LEFT[name]);
      // a plug-in no current browser has (Flash, Java, Silverlight ...), an <object> that names nothing, or one that is never
      // closed (the rest of the page is in it): what the page gives instead of it is what is seen
      if (name === 'object' && (!ref || !closed || has(attrs, 'classid') || OLD_PLUGIN.test(get(attrs, 'type') || '') || /\.(swf|class|jar|dcr)([?#]|$)/i.test(ref || '')) && (looked += next - ti0) < LOOKED) {
        let inside = false;
        for (let k = ti0 + 1; k < next && !inside; k++) { const x = toks[k]; inside = x.type === 'text' ? !x.raw && /\S/.test(x.data) : x.type === 'start' && !UNSEEN.has(x.name) && !LEFT[x.name]; }
        if (inside) { ti = ti0; open.start(name); cls.add('wa-auto'); out.push(start(t, { cls, skip })); continue; }
      }
      // the box stays as large as the element was; a canvas is left clear (it can lie over the page)
      if (name === 'audio' && !has(attrs, 'controls')) cls.add('wa-hidden'); else if (name !== 'canvas') cls.add('wa-gone');
      const poster = name === 'video' && get(attrs, 'poster') ? st.picture(get(attrs, 'poster'), base, 'img') : null;
      out.push(start(t, { cls, skip: skip + ' poster', style: poster ? `background:url(${poster}) center/contain no-repeat;` : '' }), '</acronym>');
      continue;
    }
    if (name === 'select') { const { next } = open.skip(toks, ti); extra.forms++; out.push(start(t, { skip: 'size' }), asText(chosenText(toks, ti, next)), '</acronym>'); ti = next - 1; continue; }
    if (name !== 'textarea') open.start(name); // (the tokenizer gives a <textarea> whole)
    if (name === 'form') {
      extra.forms++;
      // a <form> inside another is no element; one between the cells of a table holds nothing (WHATWG HTML 13.2.6.4.9)
      if (form) { handlers(attrs); continue; }
      form = gap ? 'between' : 'drawn';
      if (gap) handlers(attrs); else out.push(start(t));
      continue;
    }
    if (name === 'input') {
      const type = (get(attrs, 'type') || 'text').toLowerCase();
      if (type === 'hidden') continue;
      extra.forms++;
      const cls = sized(attrs, new Set()), skip = 'width height value type src alt', value = attrs.find((x) => x[0] === 'value'), hint = attrs.find((x) => x[0] === 'placeholder');
      let inside = '';
      if (type === 'image') { const w = get(attrs, 'src') ? st.picture(get(attrs, 'src'), base, 'img') : null; cls.add('wa-auto'); if (w) inside = picture(w, 'wa-e'); }
      else if (type === 'checkbox' || type === 'radio') { cls.add('wa-tick'); if (type === 'radio') cls.add('wa-round'); if (has(attrs, 'checked')) cls.add('wa-on'); }
      else if (PUSHED.has(type)) { cls.add('wa-push'); inside = value ? asText(value[1]) : ''; }
      else {
        cls.add('wa-field');
        if (!NO_TEXT.has(type)) inside = value && value[1] ? asText(value[1]) : hint ? `<acronym class="wa-e wa-hint">${asText(hint[1])}</acronym>` : '';
      }
      out.push(start(t, { cls, skip }), inside, '</acronym>');
      continue;
    }
    if (name === 'textarea') {
      extra.forms++;
      const next = toks[ti + 1], text = next && next.type === 'text' && next.raw === 'textarea' ? next.data.replace(/^\r?\n/, '') : '', hint = attrs.find((x) => x[0] === 'placeholder');
      out.push(start(t), text || !hint ? asText(text) : `<acronym class="wa-e wa-hint">${asText(hint[1])}</acronym>`, '</acronym>');
      continue;
    }
    if (name === 'keygen') { extra.forms++; continue; }
    if (name === 'button') { extra.forms++; out.push(start(t, { skip: 'value type' })); continue; }
    if (name === 'img' || name === 'image') {
      const w = imageOf(attrs, [...(sources || []), get(attrs, 'srcset')]);
      if (sources) sources = []; // (a <picture> is for one <img>: more of them do not look through all its sources again)
      if (w) out.push(start(t, { cls: sized(attrs, new Set()), skip: 'src srcset sizes width height', add: attr('src', w) }));
      else out.push(start(t)); // (its place keeps its size)
      continue;
    }
    if (name === 'picture') sources = [];
    if (name === 'plaintext') plain = true;
    out.push(start(t));
  }
  counts.leftOutKinds = [...leftKinds].map(([k, n]) => `${n} ${k}`);
  counts.unmatched = names.over;

  let input = (hints.length ? `<style>${hints.join('')}</style>` : '') + out.join('');
  if (input.length > PAGE_LIMITS.written) { input = input.slice(0, input.lastIndexOf('<', PAGE_LIMITS.written)); cut = true; } // (stand-ins are longer than what they stand for)
  const view = safeHtml(input, { cidMap, linkTarget: null, showLinkUrls: false, maxPictureBytes: options.maxPictureBytes ?? PAGE_LIMITS.pictureChars });
  if (view.error) return { error: view.error };
  const marked = names.restore(view.html), sign = names.mark + 'box';
  // the words of the boxes that stand where frames were, in the frame (here) or in a saved copy (copy)
  const boxed = (which) => marked.split(sign).map((s, k) => { if (!k) return s; const e = s.indexOf('_'); return escapeHtml(boxes[Number(s.slice(0, e))][which]) + s.slice(e + 1); }).join('');
  view.html = boxed('here');
  for (const [k, n] of Object.entries(extra)) view.blocked[k] += n;
  const text = htmlToText(view.html);
  let pictureStyle = view.pictureStyle;
  if (vectors.size) pictureStyle = pictureStyle.replace(/"(data:image\/png;base64,wa0[sd]?\w+z)"/g, (m, stand) => (vectors.has(stand) ? '"' + vectors.get(stand) + '"' : m)); // one pass
  for (const to of Object.values(root)) delete to.seen;
  return {
    cut,
    quirks: old,
    title: title || '',
    fonts: st.fonts,
    html: pictureStyle + view.html,
    css: BASE_CSS + names.valueRules() + [...sizes.values()].join(''),
    root,
    copy: boxes.length ? pictureStyle + boxed('copy') : null,
    view,
    counts: { ...counts, picturesNotShownKinds: [...counts.picturesNotShownKinds].sort() },
    uses,
    base,
    charset: page.charset, guessed: page.guessed,
    text,
    // the page shows almost no text and no picture of its own, but has scripts: what it shows was made by them
    scriptMade: counts.scripts > 0 && text.replace(/\s+/g, '').length < 40 && counts.pictures === 0 && counts.svgShown === 0,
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
