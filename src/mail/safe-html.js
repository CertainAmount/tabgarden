// Turning the HTML of a mail into HTML that is safe to show: nothing runs and nothing is fetched.
// The input is tokenized here (no DOMParser), then rebuilt from an allow-list: only known elements and
// attributes are written back, text is escaped, and every URL is checked. Because the output is
// rebuilt rather than filtered, a tokenizing difference from a browser cannot carry markup through.

import { tokenize, decodeEntities, escapeHtml } from './html.js';

/** Elements written back as they are (with checked attributes). */
const KEEP = new Set(('a abbr acronym address article aside b bdi bdo big blockquote br caption center cite code col colgroup dd del details dfn div dl dt em ' +
  'figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q rp rt ruby s samp section small span strike strong ' +
  'sub summary sup table tbody td tfoot th thead time tr tt u ul var wbr').split(' '));
const VOID = new Set(['br', 'col', 'hr', 'img', 'wbr', 'area', 'base', 'embed', 'input', 'link', 'meta', 'param', 'source', 'track', 'keygen', 'frame', 'image', 'isindex', 'basefont', 'bgsound']);
/** Elements dropped together with everything inside them. */
const DROP_ALL = new Set(['script', 'title', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'noscript', 'noembed', 'noframes', 'template',
  'svg', 'math', 'select', 'datalist', 'audio', 'video', 'canvas', 'map', 'portal', 'fencedframe', 'dialog', 'option', 'optgroup', 'param']);
/** Raw-text elements whose content is shown as text when the tag is dropped. */
const AS_TEXT = new Set(['textarea', 'xmp', 'plaintext']);

const GLOBAL_ATTRS = new Set(['align', 'valign', 'bgcolor', 'color', 'face', 'size', 'width', 'height', 'border', 'cellpadding', 'cellspacing', 'colspan', 'rowspan',
  'dir', 'lang', 'title', 'class', 'id', 'nowrap', 'hspace', 'vspace', 'clear', 'start', 'type', 'reversed', 'span', 'headers', 'scope', 'abbr', 'summary',
  'frame', 'rules', 'char', 'charoff', 'axis', 'noshade', 'datetime', 'open', 'value', 'role', 'translate']);
const ELEMENT_ATTRS = { img: new Set(['alt', 'src']), a: new Set(['href']), td: new Set(['background']), th: new Set(['background']), table: new Set(['background']), tr: new Set(['background']) };
/** Attributes that make a browser fetch or navigate, used to count what was blocked. */
const URL_ATTRS = new Set(['src', 'href', 'background', 'poster', 'data', 'lowsrc', 'dynsrc', 'action', 'formaction', 'xlink:href', 'codebase', 'longdesc', 'usemap',
  'ping', 'manifest', 'profile', 'archive', 'classid', 'icon', 'srcset', 'imagesrcset', 'content', 'cite', 'attributionsrc']);

// pictures that cannot fetch or run anything; SVG is not among them
const SAFE_DATA_IMAGE = /^data:image\/(png|gif|jpe?g|webp|bmp);base64,[a-z0-9+/=\s]*$/i;
// a cidMap value: the same, without any white space or control character
const SAFE_DATA_VALUE = /^data:image\/(png|gif|jpe?g|webp|bmp);base64,[a-z0-9+/=]*$/i;
// characters that change how text reads without being seen
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]/g;

/** Remove what browsers ignore in a URL before reading its scheme (WHATWG URL: C0 controls, space, tab, newline). */
function urlCore(v) {
  return v.replace(/[\u0000-\u0020\u007f-\u009f\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]/g, '');
}

/**
 * The cid map in a form looked up once per reference: keys without angle brackets, exact and lower case.
 * Built once per call (a scan of all keys per missing reference made many references times many keys).
 */
function cidIndex(map) {
  const exact = new Map(), lower = new Map();
  if (!map) return { exact, lower };
  const entries = map instanceof Map ? map.entries() : Object.entries(map);
  for (const [k0, v] of entries) {
    if (typeof v !== 'string') continue;
    const k = String(k0).replace(/^<|>$/g, '');
    if (!exact.has(k)) exact.set(k, v);
    const l = k.toLowerCase();
    if (!lower.has(l)) lower.set(l, v);
  }
  return { exact, lower };
}

function cidLookup(index, cid) {
  let id = cid;
  try { id = decodeURIComponent(cid); } catch { /* keep as written */ }
  id = id.replace(/^<|>$/g, '');
  return index.exact.get(id) ?? index.lower.get(id.toLowerCase()) ?? null;
}

/** A replacement URL for a picture must be a blob: or data:image URL; anything else is refused. */
function safeReplacement(u) {
  if (typeof u !== 'string') return null;
  if (/^blob:/i.test(u) && u.length <= 2048 && !/["'<>\\\s\u0000-\u001f\u007f]/.test(u)) return u;
  if (SAFE_DATA_VALUE.test(u)) return u;
  return null;
}

/**
 * Check a URL for a picture. Returns { url } to keep (a blob: from cidMap, or a data: picture written in
 * the mail), { picture: n } for a cidMap data: URL (defined once in pictureStyle and referred to as
 * var(--mail-cid-n)), or { blocked: kind }.
 */
function imageUrl(raw, st) {
  const dec = decodeEntities(raw);
  if (dec.unknown) { st.block('external', raw); return { blocked: 'external' }; }
  const v = urlCore(dec.text);
  if (/^cid:/i.test(v)) {
    const cid = v.slice(4);
    st.cids.add(cid);
    // one check per distinct cid (a long data: URL is checked once, not once per reference)
    let rep = st.cidSeen.get(cid);
    if (rep === undefined) { rep = safeReplacement(cidLookup(st.cidIndex, cid)); st.cidSeen.set(cid, rep); }
    if (rep && rep[0] !== 'd' && rep[0] !== 'D') return { url: rep, cid };
    if (rep) {
      const n = st.picture(rep, cid);
      if (n) return { picture: n, cid };
      st.blocked.picturesOverLimit++;
      return { blocked: 'cid', cid };
    }
    st.blocked.cidMissing++;
    return { blocked: 'cid', cid };
  }
  if (SAFE_DATA_IMAGE.test(v)) return { url: v };
  if (v === '') return { blocked: 'empty' };
  if (v[0] === '#') return { blocked: 'fragment' }; // a reference inside the document; nothing to fetch, but not kept either
  st.block('external', dec.text.trim());
  return { blocked: 'external' };
}

function linkUrl(raw, st) {
  const dec = decodeEntities(raw);
  if (dec.unknown) { st.blocked.links++; return null; }
  const v = urlCore(dec.text);
  if (v.length > MAX_HREF) { st.blocked.links++; return null; }
  if (/^https?:\/\/[^/\\]/i.test(v) || /^mailto:/i.test(v)) return v;
  if (/^#/.test(v)) return v;
  st.blocked.links++;
  return null;
}

// ---------- CSS ----------

function cssUnescape(s) {
  return s.replace(/\\([0-9a-fA-F]{1,6})[ \t\r\n\f]?|\\(\r\n|[\r\n\f])|\\([\s\S])|\\$/g, (m, hex, nl, ch) => {
    if (hex) {
      const c = parseInt(hex, 16);
      return c === 0 || c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff) ? '\ufffd' : String.fromCodePoint(c);
    }
    if (nl) return '';
    if (ch !== undefined) return ch;
    return '\ufffd';
  });
}

const FETCH_FN = /(-webkit-|-moz-|-o-|-ms-)?(url|image-set|image|cross-fade|element|src|paint|expression)\s*\(/gi;

/** Find the end of a function call starting after '(' at i; returns the index after ')'. */
function closeParen(s, i) {
  let depth = 1;
  let q = null;
  for (; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i + 1;
  }
  return s.length;
}

/**
 * Make CSS safe: comments removed, escapes decoded (so that "u\72l(" cannot hide a url()), every
 * function that can fetch replaced, @import removed, then '\' and '<' written as escapes again so the
 * browser reads exactly what was checked.
 */
export function safeCss(css, st, sheet = false) {
  let s = css.replace(/\/\*[\s\S]*?(\*\/|$)/g, ' ');
  s = cssUnescape(s);
  // @import (with a string or url) and other at-rules that load things
  s = s.replace(/@import\b[^;{}]*;?/gi, () => { st.block('external', '@import'); st.blocked.cssImports++; return ''; });
  s = s.replace(/@(document|-moz-document)\b/gi, '@x-blocked');
  // custom properties named like the ones this module defines for pictures
  s = s.replace(/--mail-/gi, '--x-mail-');
  let out = '';
  let last = 0;
  FETCH_FN.lastIndex = 0;
  let m;
  while ((m = FETCH_FN.exec(s))) {
    // only a function name, not the end of a longer identifier such as "my-url("
    const before = s[m.index - 1];
    if (before && /[a-zA-Z0-9_\-\u0080-\uffff]/.test(before)) continue;
    const name = m[2].toLowerCase();
    const end = closeParen(s, FETCH_FN.lastIndex);
    out += s.slice(last, m.index);
    const arg = s.slice(FETCH_FN.lastIndex, end - 1).trim();
    if (name === 'url' || name === 'src') {
      const inner = arg.replace(/^(["'])([\s\S]*)\1$/, '$2').trim();
      const r = imageUrl(inner, st);
      out += r.picture ? 'var(--mail-cid-' + r.picture + ')' : r.url ? 'url("' + r.url + '")' : 'none';
    } else if (name === 'expression') {
      st.blocked.scripts++;
      out += 'none';
    } else {
      // image-set(), image(), cross-fade(), element(), paint(): count the URLs they name
      const urls = arg.match(/url\s*\(|["'][^"']*["']/gi) || [];
      for (const u of urls) st.block('external', u);
      out += 'none';
    }
    last = end;
    FETCH_FN.lastIndex = end;
  }
  out += s.slice(last);
  // old browser bindings
  out = out.replace(/(-moz-binding|behavior)\s*:/gi, 'x-blocked:');
  // nothing may cover the page that shows the mail: position may only take a fixed word, and an
  // indirect value (var(), env(), attr()) could still turn into fixed, so such a declaration is dropped
  out = out.replace(/(^|[;{\s])position\s*:([^;{}]*)/gi, (m, d, v) => {
    const w = v.replace(/!\s*important/i, '').trim().toLowerCase();
    if (/(var|env|attr)\s*\(/.test(w)) { st.blocked.positions++; return d; }
    if (['static', 'relative', 'absolute', 'inherit', 'initial', 'unset', 'revert', 'revert-layer'].includes(w)) return m;
    st.blocked.positions++;
    return d + 'position:static';
  });
  if (sheet) out = sheetRules(out, st);
  // write back characters that would change meaning when read again
  // (and a decoded "/*" must not start a comment the browser would see but this check did not)
  out = out.replace(/\\/g, '\\5c ').replace(/</g, '\\3c ').replace(/>/g, '\\3e ').replace(/\/(?=\*)/g, '\\2f ');
  return out;
}

/**
 * Go over the rules of a style sheet: drop rules whose selector names this module's reserved prefix
 * ("mail-", in any form, attribute values included) or that put generated content (::before, ::after)
 * on elements chosen by '*', attributes or :not/:is/:where/:has (which could reach the address labels),
 * and give id selectors the "mail-" prefix the ids get. Linear; quotes are skipped.
 */
function sheetRules(css, st) {
  let out = '';
  let segStart = 0; // start of the current prelude or declaration text
  let i = 0;
  const n = css.length;
  const skipBlock = (from) => { // from: index after '{'; returns index after the matching '}'
    let depth = 1, q = null, k = from;
    for (; k < n && depth > 0; k++) {
      const c = css[k];
      if (q) { if (c === q) q = null; continue; }
      if (c === '"' || c === "'") q = c; else if (c === '{') depth++; else if (c === '}') depth--;
    }
    return k;
  };
  let q = null;
  while (i < n) {
    const c = css[i];
    if (q) { if (c === q) q = null; i++; continue; }
    if (c === '"' || c === "'") { q = c; i++; continue; }
    if (c === ';' || c === '}') { out += css.slice(segStart, i + 1); segStart = i + 1; i++; continue; }
    if (c === '{') {
      const prelude = css.slice(segStart, i);
      const p = prelude.toLowerCase();
      if (!/^\s*@/.test(prelude)) {
        const generated = /::?(before|after|marker|first-letter|first-line)\b/.test(p);
        if (p.includes('mail-') || (generated && /[*[]|:(not|is|where|has|matches|-webkit-any|-moz-any)\(/.test(p))) {
          st.blocked.styleRules++;
          i = skipBlock(i + 1);
          segStart = i;
          continue;
        }
        out += prelude.replace(/#(-?[A-Za-z_\u0080-\uffff][\w\-\u0080-\uffff]*)/g, '#mail-$1') + '{';
      } else out += prelude + '{';
      segStart = i + 1;
      i++;
      continue;
    }
    i++;
  }
  return out + css.slice(segStart);
}

// ---------- the rebuild ----------

// The address shown after a link is a <mail-link-url> element: mail cannot write that element (it is not
// on the allow-list) nor select it by name (rules naming "mail-" are dropped), and its inline !important
// styles outrank mail rules that reach it some other way. Hiding it through an ancestor (font-size:0,
// opacity, display:none, overflow, clip-path) cannot be prevented: the `links` list is the reference.
const LABEL = 'mail-link-url';
const LABEL_STYLE = 'all:revert!important;display:inline!important;visibility:visible!important;font:13px/1.4 sans-serif!important;color:#555!important';
// every mail id gets the prefix, also ids that already start with it, so they never look like ours
const idOf = (v) => 'mail-' + v;

const LIMIT = 64 * 1024 * 1024; // characters of input, and of output (so an output can be put through again)
const MAX_HREF = 8192; // characters of a link address; longer links lose the address
const MAX_LABELS = 2000; // links that get an address label; later links keep their address only
const MAX_LINKS = 10000; // entries of the links list
const LABEL_CHARS = 200; // characters of an address shown in a label
const PICTURE_BYTES = 32 * 1024 * 1024; // characters of data: URLs from cidMap, over all pictures
// elements open inside each other in the output: deeper start tags are dropped (their text stays). A browser takes
// seconds to parse and lay out tens of thousands of nested elements and its tab can crash on 1,500 nested tables
// (measured in Chromium 128, engines/mail/README.md); mail written by mail programs stays far below this.
const DEPTH = 200;
// start tags after which a browser has closed an open <p> (WHATWG HTML 13.2.6.4.7, "in body": the start tags that
// close a p element in button scope), and the elements that bound the implied closes below (an approximation of the
// HTML scopes: tables and their cells)
const CLOSES_P = new Set('address article aside blockquote center details dir div dl fieldset figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr main menu nav ol p pre section summary table ul'.split(' '));
const CELL_SCOPE = new Set(['table', 'td', 'th', 'caption']);
const LIST_SCOPE = new Set(['ul', 'ol', 'table', 'td', 'th', 'caption']);
const DL_SCOPE = new Set(['dl', 'table', 'td', 'th', 'caption']);
const ROW_SCOPE = new Set(['table']);
const CELL_IN_ROW = new Set(['tr', 'table']);

function clip(s, max) {
  if (s.length <= max) return s;
  let t = s.slice(0, max);
  const c = t.charCodeAt(t.length - 1);
  if (c >= 0xd800 && c <= 0xdbff) t = t.slice(0, -1); // do not cut a surrogate pair
  return t + '\u2026';
}

function hostOf(url) {
  if (/^mailto:/i.test(url)) { const at = url.indexOf('@'); return at === -1 ? '' : url.slice(at + 1).split(/[?>]/)[0].toLowerCase(); }
  try { return new URL(url).hostname; } catch { return ''; }
}

function attrString(name, value) {
  return ' ' + name + '="' + escapeHtml(value) + '"';
}

function isTracker(attrs, style) {
  const num = (n) => { const a = attrs.find((x) => x[0] === n); return a ? parseFloat(a[1]) : NaN; };
  const w = num('width'), h = num('height');
  if ((w <= 3 && !Number.isNaN(w)) || (h <= 3 && !Number.isNaN(h))) return true;
  if (style && /display\s*:\s*none|visibility\s*:\s*hidden|(^|[;\s])(width|height)\s*:\s*[0-3](px)?\s*(;|$)/i.test(style)) return true;
  return false;
}

/**
 * Safe HTML for display.
 * options: { cidMap: { contentId: dataUrl | blobUrl } | Map, showLinkUrls = true, linkTarget = '_blank',
 *            maxLength (input characters), maxOutput (output characters), maxPictureBytes }
 * Returns { html, pictureStyle, pictures: [{ id, cid, size }], links: [{ text, url, host, punycode }],
 *           blocked: {...counts}, blockedUrls, cids, truncated, notices } or { error }.
 * Show it as pictureStyle + html: pictureStyle defines each cidMap data: picture once (as a custom
 * property), and html refers to it, so a picture used many times is in the output once.
 * Never throws.
 */
export function safeHtml(input, options = {}) {
  try {
    return rebuild(input, options);
  } catch (e) {
    if (e instanceof RangeError) return { error: { code: 'limit', limit: 'memory', why: String(e.message).slice(0, 200) } };
    return { error: { code: 'damaged', why: String(e && e.message || e).slice(0, 200) } };
  }
}

function rebuild(input, options) {
  if (typeof input !== 'string') return { error: { code: 'bad-input', why: 'expected a string' } };
  const maxLength = options.maxLength ?? LIMIT;
  const maxOutput = Math.min(options.maxOutput ?? LIMIT, LIMIT);
  if (input.length > maxLength) return { error: { code: 'limit', limit: 'size', max: maxLength } };
  const maxPictureBytes = options.maxPictureBytes ?? PICTURE_BYTES;
  const st = {
    cidIndex: cidIndex(options.cidMap || null),
    cidSeen: new Map(),
    cids: new Set(),
    blocked: { external: 0, trackers: 0, scripts: 0, handlers: 0, frames: 0, forms: 0, links: 0, cssImports: 0, cidMissing: 0, picturesOverLimit: 0, refresh: 0, base: 0, positions: 0, styleRules: 0, other: 0, deep: 0 },
    urls: [],
    pics: new Map(), // data URL -> { id, cid, url }
    picChars: 0,
    picture(url, cid) {
      const have = this.pics.get(url);
      if (have) return have.id;
      if (this.picChars + url.length > maxPictureBytes) return 0;
      this.picChars += url.length;
      const id = this.pics.size + 1;
      this.pics.set(url, { id, cid, url });
      return id;
    },
    block(kind, url) {
      this.blocked[kind]++;
      if (url && this.urls.length < 500 && !this.urls.includes(url)) this.urls.push(String(url).slice(0, 2048));
    },
  };
  const showLinkUrls = options.showLinkUrls !== false;
  const target = options.linkTarget === undefined ? '_blank' : options.linkTarget;
  const toks = tokenize(input);
  let out = '';
  let truncated = false;
  const notices = [];
  const skip = []; // names of open DROP_ALL elements
  let link = null; // { href, text } while inside <a href>
  let labels = 0;
  const links = []; // every kept link with its text, for showing addresses outside the mail frame
  // close the open link: its end tag (unless the input's end tag is being handled), the address
  // label, and its entry in `links`. A new <a> or the end of the input closes a link too.
  const closeLink = (ti) => {
    out += '</a>';
    // the label written by an earlier pass is dropped, so a second pass does not add a second one
    if (ti !== undefined) {
      const lt = toks[ti + 1], tt = toks[ti + 2], et = toks[ti + 3];
      if (lt && lt.type === 'start' && lt.name === LABEL && tt && tt.type === 'text' && et && et.type === 'end' && et.name === LABEL) ti += 3;
    }
    const shownHref = link.href.replace(/^mailto:/i, '');
    if (showLinkUrls && !/^#/.test(link.href) && labels < MAX_LABELS) {
      const shown = link.text.replace(/\s+/g, ' ').trim().toLowerCase();
      const plain = shownHref.replace(/\/$/, '').toLowerCase();
      if (shown !== link.href.toLowerCase() && shown !== plain && shown.replace(/^https?:\/\//, '').replace(/\/$/, '') !== plain.replace(/^https?:\/\//, '')) {
        labels++;
        out += '<' + LABEL + ' style="' + LABEL_STYLE + '"> [' + escapeHtml(clip(shownHref, LABEL_CHARS)) + ']</' + LABEL + '>';
      }
    }
    if (!/^#/.test(link.href) && links.length < MAX_LINKS) {
      const host = hostOf(link.href);
      links.push({ text: clip(link.text.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim(), 500), url: clip(link.href.replace(INVISIBLE, ''), 2048), host, punycode: host.split('.').some((l) => l.startsWith('xn--')) });
    }
    link = null;
    return ti;
  };
  // the elements open in the output, as a browser would nest them (roughly: the implied end tags of p, li, dt, dd, tr,
  // td, th and the table sections are followed), to keep the depth under maxDepth; deeper start tags are counted in
  // `deep` by name, and their end tags are dropped with them. Every look down the stack stops at maxDepth entries.
  const maxDepth = options.maxDepth ?? DEPTH;
  const open = [];
  const deep = new Map();
  const closeTo = (names, bound) => {
    for (let i = open.length - 1; i >= 0; i--) {
      if (names.includes(open[i])) { open.length = i; return; }
      if (bound.has(open[i])) return;
    }
  };
  let inStyle = false;
  for (let ti = 0; ti < toks.length; ti++) {
    if (out.length > maxOutput) { truncated = true; break; }
    const t = toks[ti];
    if (skip.length) {
      if (t.type === 'start' && t.name === skip[skip.length - 1] && !VOID.has(t.name) && !t.selfClosing) skip.push(t.name);
      else if (t.type === 'end' && t.name === skip[skip.length - 1]) skip.pop();
      continue;
    }
    if (t.type === 'text') {
      if (t.raw === 'style') {
        if (inStyle) out += safeCss(t.data, st, true);
        continue;
      }
      if (t.raw && !AS_TEXT.has(t.raw)) continue; // script, title, iframe ... content
      const text = t.raw ? escapeHtml(t.data) : escapeText(t.data);
      if (link && link.text.length < 2000) link.text += decodeEntities(t.data).text.slice(0, 2000);
      out += text;
      continue;
    }
    if (t.type === 'comment' || t.type === 'doctype') continue;
    const name = t.name;
    if (t.type === 'end') {
      if (name === 'style') { if (inStyle) { out += '</style>'; inStyle = false; } continue; }
      if (name === 'a' && link) { ti = closeLink(ti); continue; }
      if (name === 'body') { out += '</div>'; continue; }
      if (KEEP.has(name) && !VOID.has(name)) {
        const d = deep.get(name);
        if (d) { deep.set(name, d - 1); continue; } // the end of a start tag dropped for depth
        const at = open.lastIndexOf(name);
        if (at !== -1) open.length = at;
        out += '</' + name + '>';
      }
      continue;
    }
    // start tag
    const attrs = t.attrs;
    if (name === 'a' && link) closeLink(); // links do not nest: a new one ends the open one
    for (const [an, av] of attrs) {
      if (/^on/.test(an)) st.blocked.handlers++;
    }
    if (name === 'script') { st.blocked.scripts++; continue; } // its content is one raw-text token followed by the end tag
    if (DROP_ALL.has(name)) {
      if (['iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'portal', 'fencedframe'].includes(name)) st.blocked.frames++;
      for (const [an, av] of attrs) if (URL_ATTRS.has(an) && av.trim()) st.block('external', decodeEntities(av).text.trim());
      if (!VOID.has(name) && !t.selfClosing && !['title', 'iframe', 'noscript', 'noembed', 'noframes'].includes(name)) skip.push(name);
      continue;
    }
    if (name === 'style') {
      inStyle = true;
      out += '<style>';
      continue;
    }
    if (name === 'meta') {
      if (attrs.some(([an, av]) => an === 'http-equiv' && /refresh/i.test(av))) st.blocked.refresh++;
      continue;
    }
    if (name === 'base') { st.blocked.base++; continue; }
    if (name === 'link') {
      const href = attrs.find((a) => a[0] === 'href');
      if (href && href[1].trim()) st.block('external', decodeEntities(href[1]).text.trim());
      continue;
    }
    if (['form', 'input', 'button', 'textarea', 'fieldset', 'legend', 'label', 'output', 'keygen'].includes(name)) {
      if (name === 'form' || name === 'input' || name === 'button') st.blocked.forms++;
      for (const [an, av] of attrs) if ((an === 'src' || an === 'formaction') && av.trim()) st.block('external', decodeEntities(av).text.trim());
      continue; // tag dropped, content kept (textarea content is shown as text)
    }
    if (name === 'body') {
      let style = '';
      for (const [an, av] of attrs) {
        const v = decodeEntities(av).text;
        if (an === 'bgcolor' && /^#?[a-z0-9]+$/i.test(v.trim())) style += 'background-color:' + v.trim() + ';';
        if (an === 'text' && /^#?[a-z0-9]+$/i.test(v.trim())) style += 'color:' + v.trim() + ';';
        if (an === 'background' && v.trim()) { const r = imageUrl(av, st); if (r.picture) style += 'background-image:var(--mail-cid-' + r.picture + ');'; else if (r.url) style += 'background-image:url("' + r.url + '");'; }
        if (an === 'style') style += safeCss(v, st);
      }
      out += '<div class="mail-body"' + (style ? attrString('style', style) : '') + '>';
      continue;
    }
    if (!KEEP.has(name)) {
      // unknown or not allowed (html, head, o:p, v:shape, custom elements): the tag goes, the content stays
      for (const [an, av] of attrs) if (URL_ATTRS.has(an) && av.trim() && !/^#/.test(av.trim())) st.block('external', decodeEntities(av).text.trim());
      if (name === 'image') st.blocked.other++;
      continue;
    }
    // an allowed element. Its depth first: the elements a browser closes before it, then the limit
    if (name !== 'a' && !VOID.has(name)) {
      if (name === 'p' || CLOSES_P.has(name)) closeTo(['p'], CELL_SCOPE);
      if (name === 'li') closeTo(['li'], LIST_SCOPE);
      else if (name === 'dt' || name === 'dd') closeTo(['dt', 'dd'], DL_SCOPE);
      else if (name === 'tr') closeTo(['tr'], ROW_SCOPE);
      else if (name === 'td' || name === 'th') closeTo(['td', 'th'], CELL_IN_ROW);
      else if (name === 'tbody' || name === 'thead' || name === 'tfoot') closeTo(['tbody', 'thead', 'tfoot'], ROW_SCOPE);
      if (open.length >= maxDepth) { deep.set(name, (deep.get(name) || 0) + 1); st.blocked.deep++; continue; }
      open.push(name);
    }
    // its attributes, rebuilt
    let s = '<' + name;
    const own = ELEMENT_ATTRS[name];
    let styleVal = null;
    let extraStyle = '';
    let cssOut = '';
    const styleAttr = attrs.find((a) => a[0] === 'style');
    if (styleAttr) styleVal = decodeEntities(styleAttr[1]).text;
    // a picture's source, checked before the other attributes because it changes how alt is written
    const srcAttr = name === 'img' ? attrs.find((a) => a[0] === 'src' && a[1].trim()) : null;
    const src = srcAttr ? imageUrl(srcAttr[1], st) : null;
    for (const [an, av] of attrs) {
      if (/^on/.test(an)) continue;
      if (an === 'style') {
        cssOut = safeCss(styleVal, st);
        continue;
      }
      if (an === 'src' && name === 'img') {
        if (!src || srcAttr[1] !== av) continue;
        const r = src;
        if (r.picture) {
          s += attrString('data-cid-ref', String(r.picture));
          extraStyle += 'content:var(--mail-cid-' + r.picture + ');';
          // with content: the width and height attributes are not always applied; the same sizes as CSS are
          for (const dim of ['width', 'height']) {
            const a = attrs.find((x) => x[0] === dim);
            const m = a && /^\s*(\d{1,5}(?:\.\d+)?)(%?)\s*$/.exec(a[1]);
            if (m) extraStyle += dim + ':' + m[1] + (m[2] || 'px') + ';';
          }
        }
        else if (r.url) s += attrString('src', r.url);
        else {
          s += attrString('data-blocked', r.blocked);
          if (r.blocked === 'external' && isTracker(attrs, styleVal)) st.blocked.trackers++;
          if (r.cid) s += attrString('data-cid', r.cid);
        }
        continue;
      }
      if (an === 'background' && own && own.has('background')) {
        if (!av.trim()) continue;
        const r = imageUrl(av, st);
        if (r.picture) extraStyle += 'background-image:var(--mail-cid-' + r.picture + ');';
        else if (r.url) extraStyle += 'background-image:url("' + r.url + '");';
        continue;
      }
      if (an === 'href' && name === 'a') {
        let u = linkUrl(av, st);
        if (u && u[0] === '#' && u.length > 1) u = '#' + idOf(u.slice(1));
        if (u) {
          s += attrString('href', u);
          if (!/^#/.test(u)) {
            if (u.length) s += attrString('title', clip(u, 500));
            if (target) s += attrString('target', target) + attrString('rel', 'noopener noreferrer nofollow');
          }
          link = { href: u, text: '' };
        }
        continue;
      }
      if (URL_ATTRS.has(an)) {
        if (av.trim() && !/^#/.test(av.trim())) st.block('external', decodeEntities(av).text.trim());
        continue;
      }
      if (an === 'title' && name === 'a' && attrs.some((x) => x[0] === 'href')) continue; // replaced by the address
      // a picture drawn through CSS content: browsers ignore its size while it has a non-empty alt,
      // so the alt text is given as an accessible label instead
      if (an === 'alt' && src && src.picture) {
        const v = decodeEntities(av).text;
        if (v) s += attrString('role', 'img') + attrString('aria-label', v);
        continue;
      }
      // ids get a prefix so they cannot clash with the page around the mail; "name" becomes an id
      if (an === 'id' || (an === 'name' && name === 'a' && !attrs.some((x) => x[0] === 'id'))) {
        const v = decodeEntities(av).text.trim();
        if (v) s += attrString('id', idOf(v));
        continue;
      }
      if (an === 'class') {
        const v = decodeEntities(av).text.split(/\s+/).filter((c) => c && !/^mail-/i.test(c)).join(' ');
        if (v) s += attrString('class', v);
        continue;
      }
      if (GLOBAL_ATTRS.has(an) || (own && own.has(an))) {
        s += attrString(an, decodeEntities(av).text);
      }
    }
    const style = (extraStyle + cssOut).trim();
    if (style) s += attrString('style', style);
    s += '>';
    out += s;
  }
  if (inStyle) out += '</style>';
  if (link) closeLink();
  if (truncated) notices.push({ code: 'output-truncated', max: maxOutput });
  if (st.blocked.deep) notices.push({ code: 'nesting-flattened', max: maxDepth, dropped: st.blocked.deep });
  if (st.blocked.picturesOverLimit) notices.push({ code: 'pictures-over-limit', max: maxPictureBytes });
  const pics = [...st.pics.values()];
  const pictureStyle = pics.length ? '<style>:root{' + pics.map((p) => '--mail-cid-' + p.id + ':url("' + p.url + '");').join('') + '}</style>' : '';
  return { html: out, pictureStyle, pictures: pics.map((p) => ({ id: p.id, cid: p.cid, size: p.url.length })), links, blocked: st.blocked, blockedUrls: st.urls, cids: [...st.cids], truncated, notices };
}


/** Text outside tags: '<' and '>' escaped; a '&' that starts a character reference is kept. */
function escapeText(s) {
  return s.replace(/&(?![A-Za-z][A-Za-z0-9]{0,31};|#[0-9]{1,8};|#[xX][0-9a-fA-F]{1,7};)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const PICTURE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'image/bmp']);

/**
 * A data: URL for a picture attachment, to use as a cidMap value (works inside a sandboxed frame
 * without allow-same-origin, where the parent page's blob: URLs do not load). Only PNG, JPEG, GIF,
 * WebP and BMP; anything else (SVG included) gives null.
 */
export function pictureDataUrl(input, mimeType) {
  const t = String(mimeType || '').toLowerCase().split(';')[0].trim();
  if (!PICTURE_TYPES.has(t) || !input) return null;
  let bytes;
  if (input instanceof Uint8Array) bytes = input;
  else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
  else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  else if (Array.isArray(input)) bytes = Uint8Array.from(input, (x) => x & 255);
  else return null;
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return 'data:' + (t === 'image/jpg' ? 'image/jpeg' : t) + ';base64,' + btoa(bin);
}

/** The Content-IDs an HTML body refers to (cid: URLs), so a caller can make blob URLs for just those. */
export function referencedCids(html) {
  const out = new Set();
  const re = /cid:([^"'\s)>]+)/gi;
  let m;
  while ((m = re.exec(html))) { let v = m[1]; try { v = decodeURIComponent(v); } catch { /* as written */ } out.add(v); }
  return [...out];
}
