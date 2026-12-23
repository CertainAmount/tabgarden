// Turning the HTML of a mail into HTML that is safe to show: nothing runs and nothing is fetched.
// The input is tokenized here (no DOMParser), then rebuilt from an allow-list: only known elements and
// attributes are written back, text is escaped, and every URL is checked. Because the output is
// rebuilt rather than filtered, a tokenizing difference from a browser cannot carry markup through.

import { tokenize, decodeEntities, escapeHtml, endTags, afterElement, selectWords, inputWords, textareaHint } from './html.js';

/** Elements written back as they are (with checked attributes). */
const KEEP = new Set(('a abbr acronym address article aside b bdi bdo big blockquote br caption center cite code col colgroup dd del details dfn div dl dt em ' +
  'figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q rp rt ruby s samp section small span strike strong ' +
  'sub summary sup table tbody td tfoot th thead time tr tt u ul var wbr').split(' '));
const VOID = new Set(['br', 'col', 'hr', 'img', 'wbr', 'area', 'base', 'embed', 'input', 'link', 'meta', 'param', 'source', 'track', 'keygen', 'frame', 'image', 'isindex', 'basefont', 'bgsound']);
/** Elements dropped together with everything inside them (where each one ends: afterElement in html.js). */
const DROP_ALL = new Set(['script', 'title', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'noscript', 'noembed', 'noframes', 'template',
  'svg', 'math', 'select', 'datalist', 'audio', 'video', 'canvas', 'portal', 'fencedframe', 'param']);
/** Those of them a reader would have seen something of: counted in `blocked` as frames or forms, or by name in `leftOut`. */
const COUNT_AS = { iframe: 'frames', frame: 'frames', frameset: 'frames', object: 'frames', embed: 'frames', applet: 'frames', portal: 'frames', fencedframe: 'frames', select: 'forms' };
const LEFT_OUT = new Set(['svg', 'math', 'audio', 'video', 'canvas']);
/** Shown by programs that run no scripts or draw no frames; dropped here too, and said when there is something in it. */
const INSTEAD = new Set(['noscript', 'noembed', 'noframes']);
/** Raw-text elements whose content is shown as text when the tag is dropped. */
const AS_TEXT = new Set(['textarea', 'xmp', 'plaintext']);

const GLOBAL_ATTRS = new Set(['align', 'valign', 'bgcolor', 'color', 'face', 'size', 'width', 'height', 'border', 'cellpadding', 'cellspacing', 'colspan', 'rowspan',
  'dir', 'lang', 'title', 'class', 'id', 'nowrap', 'hspace', 'vspace', 'clear', 'start', 'type', 'reversed', 'span', 'headers', 'scope', 'abbr', 'summary',
  'frame', 'rules', 'char', 'charoff', 'axis', 'noshade', 'datetime', 'open', 'value', 'role', 'translate', 'hidden']);
const ELEMENT_ATTRS = { img: new Set(['alt', 'src']), a: new Set(['href']), td: new Set(['background']), th: new Set(['background']), table: new Set(['background']), tr: new Set(['background']) };
/** Attributes that hold an address; none is written back except where this file says so. */
const URL_ATTRS = new Set(['src', 'href', 'background', 'poster', 'data', 'lowsrc', 'dynsrc', 'action', 'formaction', 'xlink:href', 'codebase', 'longdesc', 'usemap',
  'ping', 'manifest', 'profile', 'archive', 'classid', 'icon', 'srcset', 'imagesrcset', 'content', 'cite', 'attributionsrc']);
/** Those of them nothing is loaded from when the message is shown (the source of a quotation, where a form is sent): not counted. */
const NOT_LOADED = new Set(['action', 'formaction', 'codebase', 'longdesc', 'usemap', 'ping', 'profile', 'content', 'cite']);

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
 * The cid map in a form looked up once per reference: keys without angle brackets, exact and lower case, each with the
 * key as given. Built once per call (a scan of all keys per missing reference made many references times many keys).
 * A value of false: the file holds the part, but not as a picture that is drawn here.
 */
function cidIndex(map) {
  const exact = new Map(), lower = new Map();
  if (!map) return { exact, lower };
  const entries = map instanceof Map ? map.entries() : Object.entries(map);
  for (const [k0, value] of entries) {
    if (typeof value !== 'string' && value !== false) continue;
    const k = String(k0).replace(/^<|>$/g, ''), v = { key: String(k0), value };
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

/** How an address that is not loaded is counted: on the web, written into the message, or a path that says no server. */
function addressKind(v) {
  if (/^(https?:|ftp:|[\\/]{2})/i.test(v)) return 'web';
  return /^(?!file:)[a-z][a-z0-9+.\-]+:/i.test(v) ? 'undrawn' : 'paths'; // data:, cid: ...; one letter and : is a disk (C:\x.png)
}

/** Count something that is not loaded. `external` counts all of them, `paths` and `undrawn` the ones that are not on the web. */
function notLoaded(st, address, shown = address) {
  const kind = addressKind(urlCore(address));
  if (kind !== 'web') st.blocked[kind]++;
  st.block('external', shown);
}

/**
 * Check a URL for a picture. Returns { url } to keep (a blob: from cidMap, or a data: picture written in
 * the mail), { picture: n } for a cidMap data: URL (defined once in pictureStyle and referred to as
 * var(--mail-cid-n)), or { blocked: kind }. imageUrl: the value of an attribute as written; imageText: the address.
 */
const imageUrl = (raw, st) => imageText(decodeEntities(raw, true).text, st);
function imageText(text, st) {
  const v = urlCore(text);
  const known = (id, found, drawn, cid) => {
    // one check per distinct address (a long data: URL is checked once, not once per reference)
    let rep = st.cidSeen.get(id);
    if (rep === undefined) { rep = found.value === false ? false : safeReplacement(found.value); st.cidSeen.set(id, rep); }
    if (rep === false) { st.blocked.cidNotDrawn++; return { blocked: 'cid' }; }
    if (!rep) { st.blocked.cidMissing++; return { blocked: 'cid' }; }
    if (rep[0] !== 'd' && rep[0] !== 'D') { drawn.add(found.key); return { url: rep }; }
    const n = st.picture(rep, cid);
    if (!n) { st.blocked.picturesOverLimit++; return { blocked: 'cid' }; }
    drawn.add(found.key);
    return { picture: n };
  };
  if (/^cid:/i.test(v)) {
    const cid = v.slice(4);
    st.cids.add(cid);
    const found = cidLookup(st.cidIndex, cid);
    if (found) return { ...known('cid:' + cid, found, st.drawn, cid), cid };
    st.blocked.cidMissing++;
    return { blocked: 'cid', cid };
  }
  // a picture kept in the message under the address the HTML gives (Content-Location, RFC 2557)
  const at = st.locations.get(text.trim());
  if (at) return known('at:' + at.key, at, st.drawnLocations, at.key);
  if (SAFE_DATA_IMAGE.test(v)) return { url: v };
  if (v === '') return { blocked: 'empty' };
  if (v[0] === '#') return { blocked: 'fragment' }; // a reference inside the document; nothing to fetch, but not kept either
  notLoaded(st, v, text.trim());
  return { blocked: 'external', web: addressKind(v) === 'web' };
}

function linkUrl(raw, st) {
  const v = urlCore(decodeEntities(raw, true).text); // what is written back is this text, escaped: a browser reads what is checked here
  if (v.length > MAX_HREF) { st.blocked.links++; return null; }
  if (/^https?:\/\/[^/\\]/i.test(v) || /^mailto:/i.test(v)) return v;
  if (/^#/.test(v)) return v;
  if (v) st.blocked.links++;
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

const NAME_CHAR = /[\w\-\u0080-\uffff]/;
/** A character as a CSS escape: it stays part of the name or the string it is in, whatever it is. */
const cssEscape = (c) => '\\' + c.codePointAt(0).toString(16) + ' ';
// in a string: the characters that would mean something outside it, so no check below meets one that means nothing
const INERT = /[\u0000-\u001f\u007f"'\\(){}[\];:@*<]/g;

/** The escape at css[i] === '\\' (CSS Syntax 3, 4.3.7): { ch: the character, or '' for a line break after \, end }. */
function escapeAt(css, i) {
  const m = /^(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|(\r\n|[\r\n\f])|([\ud800-\udbff][\udc00-\udfff]|[\s\S]))/.exec(css.slice(i + 1, i + 10));
  if (!m) return { ch: '\ufffd', end: css.length };
  return { ch: m[1] ? cssUnescape('\\' + m[1]) : m[3] || '', line: !!m[2], end: i + 1 + m[0].length };
}

/**
 * A style sheet written again so that it can be read only one way: comments out, strings ended where a browser ends them
 * and nothing in them that means something outside a string, url(...) always with its address in quotes, @import out, and
 * escapes read except where the character is not one of a name (.sm\:hide, .w-1\/2 keep theirs). What the checks below
 * read is then what the browser reads. One pass.
 */
function readSheet(css, st) {
  const n = css.length, out = [];
  const NEXT = /["'\\@(]|\/\*|<!--|-->/g;
  let last = 0, tail = ''; // tail: the end of what is written, to see the name in front of a ( and what an escape follows
  const put = (t) => { if (t) { out.push(t); tail = (t.length < 8 ? tail + t : t).slice(-8); } };
  const string = (k, q) => { // from css[k] after the quote: { text, end, cut }
    const parts = []; let from = k;
    for (; k < n; k++) {
      const c = css[k];
      if (c === q) return { text: parts.join('') + css.slice(from, k), end: k + 1 };
      if (c === '\n' || c === '\r' || c === '\f') return { cut: true, end: k };
      if (c === '\\') { const e = escapeAt(css, k); parts.push(css.slice(from, k), e.ch); from = e.end; k = e.end - 1; }
    }
    return { text: parts.join('') + css.slice(from), end: n };
  };
  for (let m; (m = NEXT.exec(css));) {
    const i = m.index, c = m[0];
    put(css.slice(last, i));
    let to = i + c.length;
    if (c === '/*') { const e = css.indexOf('*/', to); to = e === -1 ? n : e + 2; put(' '); }
    else if (c === '<!--') put(' ');
    else if (c === '-->') put(NAME_CHAR.test(tail.slice(-1)) ? c : ' ');
    else if (c === '"' || c === "'") {
      const s = string(to, c);
      put(s.cut ? '!' : c + s.text.replace(INERT, cssEscape) + c); // (cut by a line end: what it is in is not valid)
      to = s.end;
    } else if (c === '\\') {
      const e = escapeAt(css, i), before = tail.slice(-1);
      put(e.line ? '!' : /[A-Za-z_\-\u0080-\uffff]/.test(e.ch) || (/\d/.test(e.ch) && /[\w\u0080-\uffff]/.test(before)) ? e.ch : cssEscape(e.ch));
      to = e.end;
    } else if (c === '@') {
      let k = to, name = '';
      while (k < n && name.length < 40) { if (css[k] === '\\') { const e = escapeAt(css, k); name += e.ch || '!'; k = e.end; } else if (NAME_CHAR.test(css[k])) name += css[k++]; else break; }
      if (name.toLowerCase() === 'import') { to = importEnd(css, k); st.blocked.cssImports++; notLoaded(st, importAddress(css.slice(k, to)), '@import'); } else put(c);
    } else { // (
      put(c);
      if (/(^|[^\w\-\u0080-\uffff])url\($/i.test(tail)) {
        let k = to;
        while (k < n && /[ \t\r\n\f]/.test(css[k])) k++;
        if (css[k] !== '"' && css[k] !== "'") { // an address without quotes: up to its ), whatever is in it
          const from = k;
          while (k < n && css[k] !== ')') k = css[k] === '\\' ? escapeAt(css, k).end : k + 1;
          put('"' + cssUnescape(css.slice(from, k)).trim().replace(INERT, cssEscape) + '")');
          to = Math.min(n, k + 1);
        }
      }
    }
    last = to; NEXT.lastIndex = to;
  }
  put(css.slice(last));
  return out.join('');
}
/** The end of an @import: after its ; or its block, or in front of the } it stands in. */
function importEnd(css, k) {
  let depth = 0;
  for (const n = css.length; k < n; k++) {
    const c = css[k];
    if (c === '\\') k++;
    else if (c === '"' || c === "'") { for (k++; k < n && css[k] !== c && css[k] !== '\n'; k++) if (css[k] === '\\') k++; }
    else if (c === '/' && css[k + 1] === '*') { const e = css.indexOf('*/', k + 2); if (e === -1) return n; k = e + 1; }
    else if (c === '(') depth++;
    else if (c === ')') { if (depth) depth--; }
    else if (depth) continue;
    else if (c === ';') return k + 1;
    else if (c === '{') return blockEnd(css, k + 1);
    else if (c === '}') return k;
  }
  return css.length;
}
function importAddress(s) {
  const m = /^[^"'(;]{0,40}\(?\s{0,20}["']?([^"')\s;]*)/.exec(s);
  return cssUnescape(m ? m[1] : '');
}

/**
 * Make CSS safe: comments removed, escapes decoded (so that "u\72l(" cannot hide a url()), every
 * function that can fetch replaced, @import removed, then '\' and '<' written as escapes again so the
 * browser reads exactly what was checked. sheet: the text of a <style> element, else a style attribute.
 */
export function safeCss(css, st, sheet = false) {
  let s;
  if (sheet) s = readSheet(css, st);
  else {
    s = css.replace(/\/\*[\s\S]*?(\*\/|$)/g, ' ');
    s = cssUnescape(s);
    // @import (with a string or url) and other at-rules that load things
    s = s.replace(/@import\b[^;{}]*;?/gi, () => { st.block('external', '@import'); st.blocked.cssImports++; return ''; });
  }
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
    const read = (x) => (sheet ? cssUnescape(x) : x);
    if (name === 'url' || name === 'src') {
      const inner = read(arg.replace(/^(["'])([\s\S]*)\1$/, '$2')).trim();
      const r = imageText(inner, st);
      out += r.picture ? 'var(--mail-cid-' + r.picture + ')' : r.url ? 'url("' + r.url + '")' : 'none';
    } else if (name === 'expression') {
      st.blocked.scripts++;
      out += 'none';
    } else {
      // image-set(), image(), cross-fade(), element(), paint(): count the URLs they name
      const urls = arg.match(/url\s*\(\s*(?:"[^"]*"|'[^']*'|[^"')]*)|"[^"]*"|'[^']*'/gi) || [];
      for (const u of urls) notLoaded(st, read(u.replace(/^url\s*\(\s*/i, '').replace(/^["']|["']$/g, '')));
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
  // write back characters that would change meaning when read again
  // (and a decoded "/*" must not start a comment the browser would see but this check did not).
  // In a sheet every '\' is one of readSheet's escapes, and '>' stays: the end tag of the <style> element, which is all
  // that could end it, needs a '<'
  if (sheet) out = sheetRules(out, st);
  else out = out.replace(/\\/g, '\\5c ').replace(/>/g, '\\3e ');
  return out.replace(/</g, '\\3c ').replace(/\/(?=\*)/g, '\\2f ');
}

const PAIR = { ')': '(', ']': '[', '}': '{' };
/** From css[k] inside a { }: the place after the } that ends it. Brackets are paired as CSS pairs them; strings passed over. */
function blockEnd(css, k) {
  const STRUCT = /["'()[\]{}\\]/g;
  const open = ['{'];
  STRUCT.lastIndex = k;
  for (let m; (m = STRUCT.exec(css));) {
    const c = m[0];
    if (c === '\\') STRUCT.lastIndex++;
    else if (c === '"' || c === "'") { const e = css.indexOf(c, m.index + 1); STRUCT.lastIndex = e === -1 ? css.length : e + 1; }
    else if (!PAIR[c]) open.push(c);
    else if (PAIR[c] === open[open.length - 1]) { open.pop(); if (!open.length) return m.index + 1; }
  }
  return css.length;
}

// "mail-" where a name starts (.mail-x, mail-link-url, [class^=mail-x]); not .email-x or .gmail-x
const OUR_NAME = /(^|[^\w\-\u0080-\uffff])mail-/;
const GENERATED = /^::?(before|after|marker|first-letter|first-line)$/;
/** A selector without its strings and without what is in its brackets. */
function outside(p) {
  let out = '', from = 0, depth = 0;
  const STRUCT = /["'()[\]]/g;
  for (let m; (m = STRUCT.exec(p));) {
    const c = m[0], i = m.index;
    if (!depth) out += p.slice(from, i);
    if (c === '"' || c === "'") { const e = p.indexOf(c, i + 1); STRUCT.lastIndex = e === -1 ? p.length : e + 1; } else if (PAIR[c]) { if (depth) depth--; } else depth++;
    from = STRUCT.lastIndex;
  }
  return depth ? out : out + p.slice(from);
}
/**
 * Whether a selector (lower case) puts generated content on elements the address labels could be among. A label has no
 * class and no id, so the part of the selector that carries ::before or ::after must name an element, a class or an id
 * itself, outside any brackets; and selectors with '*', an attribute, :not, :is, :where, :has or :nth-child(… of …) are
 * refused whole.
 */
function broadContent(p) {
  if (!/::?(before|after|marker|first-letter|first-line)\b/.test(p)) return false;
  if (/[*[]|:(not|is|where|has|matches|-webkit-any|-moz-any)\(/.test(p)) return true;
  if (/:nth-(last-)?child\([^()]*\sof\b/.test(p)) return true; // (a list after "of" lends the selector the weight of ids it does not need to match)
  const PART = /[\s>+~,]+|(::?[\w\-\u0080-\uffff]+)|([\w\-\u0080-\uffff]+)|[^]/g;
  let named = false;
  for (const m of outside(p.replace(/\\[0-9a-f]{1,6} /g, '_')).matchAll(PART)) {
    if (m[2]) named = true;
    else if (m[1]) { if (!named && GENERATED.test(m[1])) return true; } else if (/^[\s>+~,]/.test(m[0])) named = false;
  }
  return false;
}
/**
 * Type selectors of elements that are not written back (input.x) become the class of what stands in for them, with the
 * same weight as ownRoots gives below. Names in strings and in attribute brackets stay.
 */
function ownFields(prelude, st) {
  if (!st.standIns || !st.standIns.size) return prelude;
  const PART = /["'[\]]|(^|[\s>+~(,])([a-z][a-z0-9-]*)(?![\w\-\u0080-\uffff\\])/gi;
  let out = '', from = 0, depth = 0;
  for (let m; (m = PART.exec(prelude));) {
    const c = m[0];
    if (c === '"' || c === "'") { const e = prelude.indexOf(c, m.index + 1); if (e === -1) break; PART.lastIndex = e + 1; } else if (c === '[') depth++;
    else if (c === ']') { if (depth) depth--; } else if (!depth && st.standIns.has(m[2].toLowerCase())) {
      out += prelude.slice(from, m.index) + m[1] + ':where(.mail-e-' + m[2].toLowerCase() + '):not(mail-x)';
      from = PART.lastIndex;
    }
  }
  return out + prelude.slice(from);
}
/** Selectors of the mail's own <html> and <body>, which stand in the frame as <div class="mail-html"> and <div class="mail-body">. */
function ownRoots(prelude, st) {
  if (!st.roots) return prelude;
  return prelude.replace(/[^,]+/g, (one) => {
    const has = (re) => st.roots.body && re.test(one);
    const html = st.roots.html && /(^|[\s>+~(])html[.#[]/i.test(one);
    const body = has(/(^|[\s>+~(])body([.#[]|\s*>)/i) || (html && has(/(^|[\s>+~(])body(?![\w\-\u0080-\uffff])/i));
    if (!html && !body) return one;
    let s = one;
    if (body && !html) s = s.replace(/(^|\s)html\s*>\s*(?=body)/i, '$1html ');
    // :not(mail-x) is there for its weight, that of the element name it stands for
    if (html) s = s.replace(/(^|[\s>+~(])html(?=[.#[])/gi, '$1:where(.mail-html):not(mail-x)');
    if (body) s = s.replace(/(^|[\s>+~(])body(?![\w\-\u0080-\uffff])/gi, '$1:where(.mail-body):not(mail-x)');
    return s;
  });
}

/**
 * Go over the rules of a style sheet (readSheet's text): drop rules whose selector names this module's reserved prefix
 * ("mail-" where a name starts, attribute values included) or that put generated content (::before, ::after) on elements
 * the address labels could be among, and give id selectors the "mail-" prefix the ids get. What is dropped is counted.
 * Brackets are paired as CSS pairs them, so a ; or { inside ( ) does not end a selector. Linear; strings are skipped.
 */
function sheetRules(css, st) {
  const out = [], open = [];
  const STRUCT = /["'()[\]{};]/g;
  let from = 0; // start of the current prelude or declaration text
  const flush = (to) => { out.push(css.slice(from, to)); from = to; };
  for (let m; (m = STRUCT.exec(css));) {
    const i = m.index, c = m[0], top = open[open.length - 1];
    if (c === '"' || c === "'") { const e = css.indexOf(c, i + 1); STRUCT.lastIndex = e === -1 ? css.length : e + 1; continue; }
    const inside = top === '(' || top === '[' || top === '({';
    if (c === ';') { if (!inside) flush(i + 1); continue; }
    if (c === '(' || c === '[') { open.push(c); continue; }
    if (c === '{') {
      if (inside) { open.push('({'); continue; }
      const prelude = css.slice(from, i), p = prelude.toLowerCase(), at = /^\s*@/.test(prelude);
      if (at ? prelude.includes('<') || (/^\s*@scope/.test(p) && (OUR_NAME.test(p) || prelude.length > 1e5)) : OUR_NAME.test(p) || broadContent(p)) {
        st.blocked.styleRules++;
        from = STRUCT.lastIndex = blockEnd(css, i + 1);
        continue;
      }
      out.push(at ? prelude : ownRoots(ownFields(prelude, st), st).replace(/#(?=[-A-Za-z_\u0080-\uffff\\])/g, '#mail-'), '{');
      from = i + 1;
      open.push(c);
      continue;
    }
    if (c === '}') { if (top === '({') open.pop(); else if (!inside) { if (top) open.pop(); flush(i + 1); } continue; }
    if (top === PAIR[c]) open.pop();
  }
  flush(css.length);
  return out.join('');
}

// ---------- the rebuild ----------

// The address shown after a link is a <mail-link-url> element: mail cannot write that element (it is not
// on the allow-list) nor select it by name (rules with a name that starts with "mail-" are dropped), and its inline !important
// styles outrank mail rules that reach it some other way. Hiding it through an ancestor (font-size:0,
// opacity, display:none, overflow, clip-path) cannot be prevented: the `links` list is the reference.
const LABEL = 'mail-link-url';
// (all: initial, not revert, which leaves what is inherited from the mail's elements, such as a transparent -webkit-text-fill-color;
// all does not reach direction and unicode-bidi)
const LABEL_STYLE = 'all:initial!important;direction:ltr!important;unicode-bidi:isolate!important;display:inline!important;visibility:visible!important;font:13px/1.4 sans-serif!important;color:#555!important';
// every mail id gets the prefix, also ids that already start with it, so they never look like ours
const idOf = (v) => 'mail-' + v;
/** The mail's class names without those that start with ours. */
const classesOf = (raw) => decodeEntities(raw, true).text.split(/\s+/).filter((c) => c && !/^mail-/i.test(c)).join(' ');
// An element that is not written back leaves its content. When it has one of these attributes something hangs on the
// element itself (it is hidden, a rule of the sheet picks it), so a <div> or a <span> stands in for it.
const STAND_IN_FOR = new Set(['hidden', 'popover', 'style', 'class', 'id', 'dir', 'align']);
/** Fields whose words are written in their place. */
const FIELD = new Set(['input', 'select']);
/** Tags that never get a stand-in. */
const NOT_STOOD_FOR = new Set(['html', 'head', 'body', 'style']);
/** What a field's own tag says of how its words are shown (its size and value say nothing about a <span>; its type only where a sheet picks fields by it). */
const FIELD_ATTRS = new Set(['hidden', 'style', 'class', 'id', 'dir', 'lang', 'title']);
const AS_DIV = new Set(['form', 'fieldset', 'legend', 'dialog', 'search', 'hgroup']);
function standIn(name, attrs, st) {
  if (name === LABEL || (name !== 'dialog' && !st.standIns.has(name) && !attrs.some(([an]) => STAND_IN_FOR.has(an) || (an === 'type' && st.typeRules)))) return null;
  return AS_DIV.has(name) ? 'div' : 'span';
}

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
  if (attrs.some((x) => x[0] === 'hidden')) return true;
  if (style && /display\s*:\s*none|visibility\s*:\s*hidden|(^|[;\s])(width|height)\s*:\s*[0-3](px)?\s*(;|$)/i.test(style)) return true;
  return false;
}

/**
 * Safe HTML for display.
 * options: { cidMap: { contentId: dataUrl | blobUrl | false (in the file, not a picture drawn here) } | Map,
 *            locationMap: { address: the same } | Map (pictures kept under their address, Content-Location),
 *            showLinkUrls = true, linkTarget = '_blank',
 *            maxLength (input characters), maxOutput (output characters), maxPictureBytes }
 * The words a form shows are written as text where the field was (selectWords, inputWords in html.js); the fields are not.
 * Returns { html, closing (the end tags of what html leaves open: write them before anything put after it),
 *           pictureStyle, pictures: [{ id, cid, size }], links: [{ text, url, host, punycode }],
 *           blocked: {...counts}, leftOut: { svg, math, audio, video, canvas, areas, noscript, bar: how many },
 *           blockedUrls, cids (referred to), drawn, drawnLocations (the keys of cidMap and locationMap that are in the
 *           output), truncated, notices } or { error }.
 * What each count of `blocked` is: README.md.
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
    locations: cidIndex(options.locationMap || null).exact,
    cidSeen: new Map(),
    cids: new Set(),
    drawn: new Set(),
    drawnLocations: new Set(),
    roots: { html: false, body: false },
    blocked: { external: 0, paths: 0, undrawn: 0, trackers: 0, scripts: 0, handlers: 0, frames: 0, forms: 0, links: 0, cssImports: 0, cidMissing: 0, cidNotDrawn: 0, picturesOverLimit: 0, refresh: 0, base: 0, positions: 0, styleRules: 0, other: 0, deep: 0 },
    leftOut: {},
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
  const leave = (kind) => { st.blocked.other++; st.leftOut[kind] = (st.leftOut[kind] || 0) + 1; };
  const toks = tokenize(input);
  const ends = endTags(toks, DROP_ALL);
  // the mail's own <html> and <body> become <div>s (rules for html.x and body.x are written for them: ownRoots)
  const ROOT_ATTRS = ['class', 'id', 'dir', 'lang', 'style', 'hidden'];
  for (const t of toks) if (t.type === 'start') { if (t.name === 'body') st.roots.body = true; else if (t.name === 'html' && t.attrs.some(([an]) => ROOT_ATTRS.includes(an))) st.roots.html = true; }
  // One <div> each, for the first tag: a browser takes a later one for more attributes of the same element. Their end tags
  // end nothing: what comes after </body> is still in the body, inside whatever is open there. The <div>s are closed at the end.
  // the elements that are not written back and that a sheet names: their stand-ins get a class for those rules (one pass over each)
  const inMail = new Set(), inSheets = new Set();
  for (const t of toks) if (t.type === 'start' && !KEEP.has(t.name) && (FIELD.has(t.name) || (!DROP_ALL.has(t.name) && !VOID.has(t.name))) && !NOT_STOOD_FOR.has(t.name)) inMail.add(t.name);
  if (inMail.size) for (const t of toks) if (t.type === 'text' && t.raw === 'style') for (const m of cssUnescape(t.data).matchAll(/[a-z][a-z0-9-]*/gi)) inSheets.add(m[0].toLowerCase());
  st.standIns = new Set([...inMail].filter((x) => inSheets.has(x)));
  st.typeRules = inSheets.has('type');
  const rootOpen = { html: 0, body: 0 }, rootEnded = { html: false, body: false };
  let out = '';
  let truncated = false;
  const notices = [];
  const stood = new Map(); // name -> for each open element that is not written back: its stand-in, or null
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
  const isOpen = (name) => open.includes(name) || (name === 'a' && !!link) || rootOpen[name] > 0;
  const closeTo = (names, bound) => {
    for (let i = open.length - 1; i >= 0; i--) {
      if (names.includes(open[i])) { open.length = i; return; }
      if (bound.has(open[i])) return;
    }
  };
  const countAddresses = (attrs) => { for (const [an, av] of attrs) if (URL_ATTRS.has(an) && !NOT_LOADED.has(an) && av.trim() && !/^#/.test(av.trim())) notLoaded(st, decodeEntities(av, true).text.trim()); };
  // text into the output, and into the text of the link it is in (raw: what it was written from; plain: no references in it)
  const put = (safe, raw, plain = false) => { if (link && link.text.length < 2000) link.text += (plain ? raw : decodeEntities(raw).text).slice(0, 2000); out += safe; };
  let inStyle = false, hint = ''; // hint: of an empty <textarea>, written after the tag that stands in for it
  for (let ti = 0; ti < toks.length; ti++) {
    if (out.length > maxOutput) { truncated = true; break; }
    const t = toks[ti];
    if (t.type === 'text') {
      if (t.raw === 'style') {
        if (inStyle) out += safeCss(t.data, st, true);
        continue;
      }
      if (t.raw && !AS_TEXT.has(t.raw)) continue; // script, title, iframe ... content
      put(t.raw && t.raw !== 'textarea' ? escapeHtml(t.data) : escapeText(t.data), t.data);
      continue;
    }
    if (t.type === 'comment' || t.type === 'doctype') continue;
    let name = t.name === 'image' ? 'img' : t.name; // (<image> is <img> to a browser)
    if (t.type === 'end') {
      if (name === 'style') { if (inStyle) { out += '</style>'; inStyle = false; } continue; }
      if (name === 'a' && link) { ti = closeLink(ti); continue; }
      if (name === 'body' || name === 'html') { rootEnded[name] = true; continue; }
      if (!KEEP.has(name)) { const l = stood.get(name); name = (l && l.pop()) || name; }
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
    let attrs = t.attrs, words = null, mark = ''; // words: of a field, written in its place; mark: the class of a stand-in
    if (name === 'a' && link) closeLink(); // links do not nest: a new one ends the open one
    for (const [an, av] of attrs) {
      if (/^on/.test(an)) st.blocked.handlers++;
    }
    if (name === 'script') { st.blocked.scripts++; continue; } // its content is one raw-text token followed by the end tag
    if (DROP_ALL.has(name)) {
      if (COUNT_AS[name]) st.blocked[COUNT_AS[name]]++;
      else if (LEFT_OUT.has(name)) leave(name);
      else if (INSTEAD.has(name) && toks[ti + 1] && toks[ti + 1].raw === name && toks[ti + 1].data.trim()) leave('noscript');
      countAddresses(attrs);
      const next = afterElement(toks, ti, ends, isOpen);
      if (name === 'select') words = selectWords(toks, ti, next);
      ti = next - 1;
      if (!words) continue;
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
      countAddresses(attrs.filter((a) => a[0] === 'href'));
      continue;
    }
    if (name === 'area') { if (attrs.some(([an, av]) => an === 'href' && av.trim())) leave('areas'); continue; } // (the links of a picture map)
    if (name === 'form' || name === 'input' || name === 'button' || name === 'keygen') st.blocked.forms++;
    if (name === 'progress' || name === 'meter') leave('bar'); // (the words in it stay)
    if (name === 'input') { countAddresses(attrs); words = inputWords(t); if (!words) continue; }
    if (words) attrs = attrs.filter(([an]) => FIELD_ATTRS.has(an) || (an === 'type' && st.typeRules));
    if (rootOpen[name]) { countAddresses(attrs); for (const [an, av] of attrs) if (an === 'style') safeCss(decodeEntities(av, true).text, st); continue; }
    if (name === 'body' || (name === 'html' && attrs.some(([an]) => ROOT_ATTRS.includes(an)))) {
      let style = '', more = '', classes = '';
      for (const [an, av] of attrs) {
        const v = decodeEntities(av, true).text;
        if (an === 'bgcolor' && /^#?[a-z0-9]+$/i.test(v.trim())) style += 'background-color:' + v.trim() + ';';
        if (an === 'text' && /^#?[a-z0-9]+$/i.test(v.trim())) style += 'color:' + v.trim() + ';';
        if (an === 'background' && v.trim()) { const r = imageText(v, st); if (r.picture) style += 'background-image:var(--mail-cid-' + r.picture + ');'; else if (r.url) style += 'background-image:url("' + r.url + '");'; }
        if (an === 'style') style += safeCss(v, st);
        if (an === 'class') classes = classesOf(av);
        if (an === 'id' && v.trim()) more += attrString('id', idOf(v.trim()));
        if (an === 'dir' || an === 'lang' || an === 'hidden') more += attrString(an, v);
      }
      rootOpen[name]++;
      out += '<div class="mail-' + name + (classes ? ' ' + escapeHtml(classes) : '') + '"' + more + (style ? attrString('style', style) : '') + '>';
      continue;
    }
    if (!KEEP.has(name)) {
      // not written back (a form and its fields, html, head, o:p, v:shape, custom elements): the tag goes, the content
      // stays (that of a <textarea> as text), in a stand-in when the element says something about how it is shown
      if (!words) countAddresses(attrs);
      if (name === 'html' || name === 'head' || (VOID.has(name) && !words)) continue;
      const as = standIn(name, attrs, st);
      if (as && st.standIns.has(name)) mark = 'mail-e-' + name;
      if (words) { // between spaces, as the box of a field stands apart from the text around it
        words = ' ' + words + ' ';
        if (!as || open.length >= maxDepth) { put(escapeHtml(words), words, true); continue; }
      } else {
        if (!stood.has(name)) stood.set(name, []);
        stood.get(name).push(as);
        if (name === 'textarea' && (hint = textareaHint(toks, ti))) hint = ' ' + hint + ' ';
        if (!as) { if (hint) { put(escapeHtml(hint), hint, true); hint = ''; } continue; }
      }
      if (name === 'dialog' && !attrs.some((a) => a[0] === 'open')) attrs.push(['hidden', '']); // a dialog that is not open is not shown
      name = as;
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
    if (styleAttr) styleVal = decodeEntities(styleAttr[1], true).text;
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
          if (r.blocked === 'external' && r.web && isTracker(attrs, styleVal)) st.blocked.trackers++;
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
      if (URL_ATTRS.has(an)) { countAddresses([[an, av]]); continue; }
      if (an === 'title' && name === 'a' && attrs.some((x) => x[0] === 'href')) continue; // replaced by the address
      // a picture drawn through CSS content: browsers ignore its size while it has a non-empty alt,
      // so the alt text is given as an accessible label instead
      if (an === 'alt' && src && src.picture) {
        const v = decodeEntities(av, true).text;
        if (v) s += attrString('role', 'img') + attrString('aria-label', v);
        continue;
      }
      // ids get a prefix so they cannot clash with the page around the mail; "name" becomes an id
      if (an === 'id' || (an === 'name' && name === 'a' && !attrs.some((x) => x[0] === 'id'))) {
        const v = decodeEntities(av, true).text.trim();
        if (v) s += attrString('id', idOf(v));
        continue;
      }
      if (an === 'class') {
        const v = classesOf(av);
        if (v || mark) s += attrString('class', mark && v ? mark + ' ' + v : mark || v);
        mark = '';
        continue;
      }
      if (an === 'popover') { if (!attrs.some((x) => x[0] === 'hidden')) s += attrString('hidden', ''); continue; } // not shown until a script or a button opens it
      if (GLOBAL_ATTRS.has(an) || (own && own.has(an))) {
        s += attrString(an, decodeEntities(av, true).text);
      }
    }
    if (mark) s += attrString('class', mark);
    const style = (extraStyle + cssOut).trim();
    if (style) s += attrString('style', style);
    s += '>';
    out += s;
    if (hint) { put(escapeHtml(hint), hint, true); hint = ''; }
    if (words) { put(escapeHtml(words), words, true); out += '</' + name + '>'; open.pop(); }
  }
  if (inStyle) out += '</style>';
  if (link) closeLink();
  if (truncated) notices.push({ code: 'output-truncated', max: maxOutput });
  if (st.blocked.deep) notices.push({ code: 'nesting-flattened', max: maxDepth, dropped: st.blocked.deep });
  if (st.blocked.picturesOverLimit) notices.push({ code: 'pictures-over-limit', max: maxPictureBytes, n: st.blocked.picturesOverLimit });
  const pics = [...st.pics.values()];
  const pictureStyle = pics.length ? '<style>:root{' + pics.map((p) => '--mail-cid-' + p.id + ':url("' + p.url + '");').join('') + '}</style>' : '';
  // the end tags of what the message left open, for a caller that puts something after it
  let roots = rootOpen.body + rootOpen.html;
  if (!open.length) for (const name of ['body', 'html']) if (roots && rootOpen[name] && rootEnded[name]) { out += '</div>'; roots--; }
  const closing = open.reverse().map((name) => '</' + name + '>').join('') + '</div>'.repeat(roots);
  return { html: out, closing, pictureStyle, pictures: pics.map((p) => ({ id: p.id, cid: p.cid, size: p.url.length })), links, blocked: st.blocked, leftOut: st.leftOut, blockedUrls: st.urls,
    cids: [...st.cids], drawn: [...st.drawn], drawnLocations: [...st.drawnLocations], truncated, notices };
}


/**
 * Text outside tags: '<' and '>' escaped; a reference closed with ';' is kept for the browser to read, one without it
 * ("&nbsp ", "&copy 2026") read here as a browser reads it, and any other '&' escaped.
 */
function escapeText(s) {
  return s.replace(/&(?![A-Za-z][A-Za-z0-9]{0,31};|#[0-9]{1,8};|#[xX][0-9a-fA-F]{1,7};)(?:#[xX]?[0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*)?/g, (m) => (m === '&' ? '&amp;' : decodeEntities(m).text.replace(/&/g, '&amp;')))
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');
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
