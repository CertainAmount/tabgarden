// The style sheets of a saved page, written again so that they mean in the frame what they meant in the page.
// safeHtml (src/mail/safe-html.js, made for mail, shared with Email File Viewer and XML + XSLT Viewer, unchanged here)
// takes most attributes and about half of the element names away, gives ids a prefix, reads the escapes of a style sheet
// once and writes > as an escape. A rule that chooses elements by what is gone would match nothing, without a word. So
// before it, for the page and its sheets together (one Names for a page):
//   [data-x="y"], [hidden], [type=text], :checked ...  become a class, and each element that the selector's brackets
//       match in the page as saved gets that class (same weight: an attribute selector counts as a class)
//   form, dialog, my-card ...  become the class of the element's stand-in (elements.js), with the weight of an element
//   .md\:flex, .mail-list, #a\.b  (names safeHtml cannot carry) become a plain name, here and on the elements
//   >, *, :not( and the like in the selectors  are written as a word made up for this page (Names.mark), and after
//       safeHtml has checked the sheet that word is put back (Names.restore). The word is 10 random letters, so no file
//       can hold it; what is put back is a selector's mark, never a property, a url or an at-rule
// Every pass goes over its text once, with loops and patterns that cannot go back. No DOM.

import { decodeEntities } from '../mail/html.js';
import { isStandIn, standIn } from './elements.js';

const WORK = 300e6; // characters compared for selectors such as [class*="x"], over one page
const ADDED = 16 * 1024 * 1024; // characters of classes added to the elements of one page
const HEX = /^[0-9a-fA-F]$/, WS = /^[ \t\r\n\f]$/;

/** CSS escapes read (CSS Syntax 3, 4.3.7). */
export function cssUnescape(s) {
  return s.indexOf('\\') === -1 ? s : s.replace(/\\(?:([0-9a-fA-F]{1,6})[ \t\r\n\f]?|(\r\n|[\r\n\f])|([\s\S]))/g, (m, hex, nl, ch) => {
    if (nl) return '';
    if (ch !== undefined) return ch;
    const c = parseInt(hex, 16);
    return c === 0 || c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff) ? '\ufffd' : String.fromCodePoint(c);
  });
}
/** A value as a CSS string that safeHtml reads back as it is: it reads escapes once and takes comments out of strings too. */
export function cssText(v) {
  let s = v.replace(/[\u0000-\u001f\u007f]/g, ' ');
  const q = s.indexOf('"') === -1 ? '"' : s.indexOf("'") === -1 ? "'" : null;
  if (!q) s = s.split('"').join('\u201d'); // both kinds in one string: the double ones as ”
  return (q || '"') + s.replace(/\\/g, '\\\\').replace(/\/(?=\*)/g, '\\2f ') + (q || '"');
}

/**
 * A style sheet as written -> the same without comments and <!-- -->, its strings written so that nothing in them can be
 * taken for a quote or a comment (cssText), and its braces in pairs: a sheet that is put inside another one (@import,
 * @media) cannot close it. A } too many spoils the rule after it, as it does in a browser.
 */
export function cleanCss(css) {
  const out = [], n = css.length, NEXT = /["'\\{}]|\/\*|<!--|-->|url\(/gi;
  let last = 0, depth = 0;
  const put = (from, to, text) => { out.push(css.slice(last, from), text); last = to; };
  for (let m; (m = NEXT.exec(css));) {
    const i = m.index, c = m[0];
    if (c === '\\') NEXT.lastIndex = i + 2;
    else if (c === '/*') { const e = css.indexOf('*/', i + 2), to = e === -1 ? n : e + 2; put(i, to, ' '); NEXT.lastIndex = to; }
    else if (c === '<!--' || c === '-->') put(i, i + c.length, ' ');
    else if (c === '{') depth++;
    else if (c === '}') { if (depth) depth--; else put(i, i + 1, '!'); }
    else if (c === '"' || c === "'") {
      let k = i + 1, plain = true;
      for (; k < n && css[k] !== c && css[k] !== '\n'; k++) { if (css[k] === '\\') { plain = false; k++; } else if (css[k] === '*' && css[k - 1] === '/') plain = false; }
      if (k < n && css[k] === '\n') put(i, k, ' '); // a string cut by a line end: its declaration is not valid
      else if (!plain || k >= n) put(i, Math.min(n, k + 1), cssText(cssUnescape(css.slice(i + 1, k))));
      NEXT.lastIndex = Math.min(n, k + 1);
    } else { // url( with no quote: up to its ) nothing is a quote, a comment or a brace
      let k = i + 4;
      while (k < n && WS.test(css[k])) k++;
      if (css[k] === '"' || css[k] === "'") { NEXT.lastIndex = k; continue; }
      while (k < n && css[k] !== ')') k += css[k] === '\\' ? 2 : 1;
      NEXT.lastIndex = Math.min(n, k + 1);
    }
  }
  out.push(css.slice(last), '}'.repeat(depth));
  return out.join('');
}

// the attributes whose values a selector compares without regard to capitals in an HTML page (WHATWG HTML, "Case-sensitivity of selectors")
const FOLDED = new Set(('accept accept-charset align alink axis bgcolor charset checked clear codetype color compact declare defer dir direction disabled enctype face frame hreflang ' +
  'http-equiv lang language link media method multiple nohref noresize noshade nowrap readonly rel rev rules scope scrolling selected shape target text type valign valuetype vlink').split(' '));
const PLAIN = /^-?[A-Za-z_\u0080-\uffff][\w\-\u0080-\uffff]*$/;
// names safeHtml takes for its own (mail-), or that would be taken for one of page.js (wa-)
const OURS = /mail-|^wa-/i;
// one attribute selector, from its [ at i: { name, op, value, flag, end }, or null when it is not one. Read by index: as one
// pattern it took time in the fourth power of the white space in it (tests/regex-scan.test.mjs)
export function attribute(s, i) {
  const n = s.length;
  let k = i + 1;
  const space = () => { while (k < n && WS.test(s[k])) k++; };
  const word = (stop) => { const a = k; while (k < n && !stop.test(s[k])) k += s[k] === '\\' ? 2 : 1; k = Math.min(k, n); return s.slice(a, k); };
  const NAME_END = /[^\w\-\\\u0080-\uffff]/;
  space();
  let name = s[k] === '*' ? (k++, '*') : word(NAME_END);
  if (s[k] === '|' && s[k + 1] !== '=') { k++; name = word(NAME_END); } // (a prefix: ns|name, *|name, |name)
  if (!name || name === '*') return null;
  space();
  if (s[k] === ']') return { name, op: '', value: '', flag: '', end: k + 1 };
  const op = s[k] === '=' ? '=' : '~|^$*'.includes(s[k]) && s[k + 1] === '=' ? s[k] + '=' : null;
  if (!op) return null;
  k += op.length;
  space();
  let value;
  if (s[k] === '"' || s[k] === "'") { const e = s.indexOf(s[k], k + 1); if (e === -1) return null; value = s.slice(k + 1, e); k = e + 1; }
  else if (!(value = word(/[\s\]"']/))) return null;
  space();
  const flag = /[is]/i.test(s[k] || '') ? s[k++] : '';
  space();
  return s[k] === ']' ? { name, op, value, flag, end: k + 1 } : null;
}
// at-rules whose block is not a list of rules with selectors: left as they are
const VERBATIM = new Set(['font-face', 'keyframes', '-webkit-keyframes', '-moz-keyframes', '-o-keyframes', 'page', 'property', 'counter-style', 'font-feature-values', 'font-palette-values', 'view-transition', 'position-try']);
const CHOOSERS = new Set(['not', 'is', 'where', 'has', 'matches', '-webkit-any', '-moz-any']); // functions that hold selectors
// what restore() puts back for the page's own word and one of these
const MARKS = Object.assign(Object.create(null), { gt: '>', lt: '<', any: '*', open: '[open]' });

export class Names {
  /** quirks: the page is laid out as an old one (class names and ids are then compared without regard to capitals); tags: the elements that stand for others in it. */
  constructor(quirks, tags) {
    this.fold = quirks; this.tags = tags;
    this.classes = new Map(); this.ids = new Map(); this.types = new Map(); this.attrs = new Map(); this.values = new Map();
    this.attrCount = 0; this.work = 0; this.added = 0; this.over = 0;
    this.mark = 'q' + Array.from(crypto.getRandomValues(new Uint8Array(10)), (x) => 'abcdefghijklmnopqrstuvwxyz'[x % 26]).join('');
  }
  sign(what) { return `${this.mark}${what}_`; }

  // one name, the same for a selector and an element
  plain(name, map, prefix) {
    const n = this.fold ? name.toLowerCase() : name;
    if (PLAIN.test(n) && !OURS.test(n)) return n;
    if (!map.has(n)) map.set(n, prefix + map.size);
    return map.get(n);
  }
  cls(name) { return this.plain(name, this.classes, 'wa-c'); }
  id(name) { return this.plain(name, this.ids, 'wa-i'); }
  /** The class of an element's stand-in. */
  typeClass(name) { return 'wa-e-' + this.plain(name.toLowerCase(), this.types, '_'); }

  // ---------- selectors ----------
  type(name) {
    const low = name.toLowerCase();
    if (!isStandIn(low)) return this.tags.has(low) ? `${name}:${this.sign('where')}(:${this.sign('not')}(.wa-e))` : name; // (not the stand-ins, which are this element too)
    return `${standIn(low)}:${this.sign('where')}(.${this.typeClass(low)})`;
  }
  attr(name, op = '', raw = '', flag = '') {
    const nm = name.toLowerCase();
    if (nm === 'open' && !op) return this.sign('open'); // <details> opens and closes in the frame too: read there
    const ci = !!op && (/i/i.test(flag) || (!/s/i.test(flag) && FOLDED.has(nm)));
    const value = ci ? raw.toLowerCase() : raw, key = `${op}${ci ? 'i' : ''} ${value}`;
    let a = this.attrs.get(nm);
    if (!a) this.attrs.set(nm, (a = { keys: new Map(), any: null, eq: new Map(), eqi: new Map(), word: new Map(), wordi: new Map(), list: [] }));
    let cls = a.keys.get(key);
    if (cls) return '.' + cls;
    a.keys.set(key, (cls = 'wa-a' + this.attrCount++));
    if (!op) a.any = cls;
    else if (op === '=') (ci ? a.eqi : a.eq).set(value, cls);
    else if (op === '~=') (ci ? a.wordi : a.word).set(value, cls);
    else if (value || op === '|=') a.list.push({ op, value, ci, cls }); // (^= $= *= with an empty value match nothing)
    return '.' + cls;
  }
  /** Adds to `into` (a Set) the classes of the attribute selectors that an element with these attributes matches. */
  match(attrs, into) {
    if (!this.attrs.size) return;
    for (const [an, av] of attrs) {
      const a = this.attrs.get(an);
      if (!a) continue;
      if (this.added > ADDED || this.work > WORK) { this.over++; return; }
      const before = into.size, v = decodeEntities(av).text;
      if (a.any) into.add(a.any);
      const low = a.eqi.size || a.wordi.size || a.list.some((r) => r.ci) ? v.toLowerCase() : v;
      const same = a.eq.get(v), samei = a.eqi.get(low);
      if (same) into.add(same);
      if (samei) into.add(samei);
      if (a.word.size) for (const w of v.split(/[ \t\r\n\f]+/)) { const c = a.word.get(w); if (c && w) into.add(c); }
      if (a.wordi.size) for (const w of low.split(/[ \t\r\n\f]+/)) { const c = a.wordi.get(w); if (c && w) into.add(c); }
      for (const r of a.list) {
        const x = r.ci ? low : v;
        this.work += r.op === '*=' ? x.length + 16 : 16;
        if (r.op === '^=' ? x.startsWith(r.value) : r.op === '$=' ? x.endsWith(r.value) : r.op === '*=' ? x.includes(r.value) : x === r.value || x.startsWith(r.value + '-')) into.add(r.cls);
        if (this.work > WORK) { this.over++; break; }
      }
      this.added += (into.size - before) * 9;
    }
  }

  // a selector list, or the selectors of a nested rule
  selector(s) {
    const out = [], n = s.length;
    let i = 0, start = true, bad = 0; // start: an element name can stand here
    // the name at i, its escapes read; i goes past it
    const ident = () => {
      const a = i;
      let esc = false;
      while (i < n) {
        const c = s[i];
        if (c === '\\' && i + 1 < n) {
          esc = true; i++;
          if (!HEX.test(s[i])) { i++; continue; }
          for (let k = 0; k < 6 && i < n && HEX.test(s[i]); k++) i++;
          if (i < n && WS.test(s[i])) i++;
        } else if (/[\w\-\u0080-\uffff]/.test(c)) i++; else break;
      }
      const t = s.slice(a, i);
      return esc ? cssUnescape(t) : t;
    };
    while (i < n) {
      const c = s[i];
      if (c === '[') {
        const a = i < bad ? null : attribute(s, i);
        if (!a) { out.push(c); if (i >= bad) { const e = s.indexOf(']', i); bad = e === -1 ? n : e; } i++; start = false; continue; } // (one that is none is not looked at again up to its ])
        out.push(this.attr(cssUnescape(a.name), a.op, cssUnescape(a.value), a.flag));
        i = a.end; start = false;
      } else if (c === '.' || c === '#') {
        i++;
        const name = ident();
        out.push(c, name ? (c === '.' ? this.cls(name) : this.id(name)) : '');
        start = false;
      } else if (c === ':') {
        const one = s[i + 1] !== ':';
        i += one ? 1 : 2;
        const name = ident(), low = name.toLowerCase(), call = s[i] === '(';
        start = false;
        if (one && call && CHOOSERS.has(low)) { out.push(':', this.sign(low), '('); i++; start = true; }
        else if (one && !call && (low === 'checked' || low === 'disabled')) out.push(this.attr(low)); // form fields are boxes here: what the page's HTML says
        else if (call) { const e = s.indexOf(')', i); out.push(one ? ':' : '::', name, s.slice(i, e === -1 ? n : e + 1)); i = e === -1 ? n : e + 1; }
        else out.push(one ? ':' : '::', name);
      } else if (c === '*') { out.push(this.sign('any')); i++; start = false; }
      else if (c === '>') { out.push(this.sign('gt')); i++; start = true; }
      else if (c === ')' || c === '&') { out.push(c); i++; start = false; }
      else if (/[\\A-Za-z_\u0080-\uffff-]/.test(c)) {
        const name = ident();
        out.push(name ? (start ? this.type(name) : name) : c);
        if (!name) i++;
        start = false;
      } else { out.push(c); i++; start = true; } // white space, commas, + ~ | (
    }
    return out.join('');
  }
  // @media (width > 600px): the signs of a comparison; a < only before what cannot make a tag of it
  atRule(s) { return s.replace(/>/g, () => this.sign('gt')).replace(/<(?=[=\s\d(.\-a-z])/gi, () => this.sign('lt')); }

  /** A sheet cleaned by cleanCss, its url()s already looked up, with its selectors written for the frame; null when it grows past `room` characters. */
  sheet(css, room = Infinity) {
    const out = [], n = css.length, NEXT = /[{};"']|url\(/gi;
    let last = 0, size = 0;
    const put = (t) => { out.push(t); size += t.length; };
    for (let m; (m = NEXT.exec(css));) {
      const i = m.index, c = m[0];
      if (size > room) return null;
      if (c === '"' || c === "'") { const e = css.indexOf(c, i + 1); if (e === -1) break; NEXT.lastIndex = e + 1; continue; }
      if (c.length > 1) { if (/\s*["']/y.test(css.slice(i + 4, i + 24))) continue; const e = css.indexOf(')', i + 4); if (e === -1) break; NEXT.lastIndex = e + 1; continue; }
      if (c !== '{') { put(this.values_(css.slice(last, i + 1))); last = i + 1; continue; }
      const prelude = css.slice(last, i), at = /^@([\w-]+)/.exec(prelude.trimStart().slice(0, 60));
      if (at && VERBATIM.has(at[1].toLowerCase())) {
        let depth = 1, k = i + 1; // the whole block, with the blocks in it
        for (; k < n && depth > 0; k++) {
          const d = css[k];
          if (d === '"' || d === "'") { const e = css.indexOf(d, k + 1); k = e === -1 ? n : e; } else if (d === '{') depth++; else if (d === '}') depth--;
        }
        put(css.slice(last, k)); last = k; NEXT.lastIndex = k;
        continue;
      }
      put((at ? this.atRule(prelude) : this.selector(prelude)) + '{');
      last = i + 1;
    }
    put(css.slice(last));
    return size > room ? null : out.join('');
  }
  // attr(x) in a value: the attribute is gone in the frame, so its text comes as a property of the element (valuesOf)
  values_(s) {
    return s.indexOf('attr(') === -1 ? s : s.replace(/\battr\(\s*([\w-]+)\s*(?:string\s*|raw-string\s*)?\)/gi, (m, name) => {
      const nm = name.toLowerCase();
      if (!this.values.has(nm)) this.values.set(nm, '--wa-t-' + this.values.size);
      return `var(${this.values.get(nm)},"")`;
    });
  }
  /** The properties that carry the attributes named by attr() in the sheets, for one element's style. */
  valuesOf(attrs) {
    let s = '';
    if (this.values.size) for (const [an, av] of attrs) {
      const p = this.values.get(an);
      // (a text that looks like a function safeHtml takes out of styles would lose its closing mark there: left empty)
      if (p) { const v = decodeEntities(av).text; s += `${p}:${/(url|image-set|image|cross-fade|element|src|paint|expression)\s*\(/i.test(v) ? '""' : cssText(v)};`; }
    }
    return s;
  }
  /** One element does not pass its attributes on to those inside it. */
  valueRules() { return [...this.values.values()].map((p) => `*{${p}:initial}`).join(''); }

  /** safeHtml's output with the marks put back, in its style sheets only. */
  restore(html) {
    const out = [];
    // a mark is the page's word, a name and _ (sign)
    const back = (css) => css.split(this.mark).map((t, k) => { if (!k) return t; const e = t.indexOf('_'), w = t.slice(0, e); if (e === -1) return this.mark + t; return (w in MARKS ? MARKS[w] : CHOOSERS.has(w) ? w : this.mark + w + '_') + t.slice(e + 1); }).join('');
    let i = 0;
    for (;;) {
      const a = html.indexOf('<style>', i);
      if (a === -1) break;
      const e = html.indexOf('</style>', a), to = e === -1 ? html.length : e;
      out.push(html.slice(i, a), back(html.slice(a, to)));
      i = to;
    }
    out.push(html.slice(i));
    return out.join('');
  }
}
