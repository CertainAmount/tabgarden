// A small HTML tokenizer (modelled on the tokenization rules of the WHATWG HTML standard, simplified)
// and helpers built on it. It never runs anything and never builds a DOM.

const RAWTEXT = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'textarea', 'title']);

/**
 * Tokens: { type: 'text', data } | { type: 'start', name, attrs: [[name, value]], selfClosing }
 * | { type: 'end', name } | { type: 'comment', data } | { type: 'doctype' }.
 * Attribute and text values are returned as written (character references are not decoded).
 * Duplicate attributes after the first are dropped, as browsers do.
 */
export function tokenize(s, maxTokens = 2_000_000) {
  const out = [];
  const n = s.length;
  let i = 0;
  let text = '';
  const flush = () => { if (text) { out.push({ type: 'text', data: text }); text = ''; } };
  while (i < n) {
    if (out.length > maxTokens) break;
    const lt = s.indexOf('<', i);
    if (lt === -1) { text += s.slice(i); break; }
    text += s.slice(i, lt);
    i = lt;
    const c = s[i + 1];
    if (c === '!') {
      if (s.startsWith('<!--', i)) {
        flush();
        let e;
        if (s.startsWith('<!-->', i)) e = i + 5;
        else if (s.startsWith('<!--->', i)) e = i + 6;
        else { const k = s.indexOf('-->', i + 4); const k2 = s.indexOf('--!>', i + 4); const m = k === -1 ? k2 : k2 === -1 ? k : Math.min(k, k2); e = m === -1 ? n : m + (m === k2 ? 4 : 3); }
        out.push({ type: 'comment', data: s.slice(i + 4, Math.max(i + 4, e - 3)) });
        i = e;
        continue;
      }
      flush();
      let e = s.indexOf('>', i);
      if (e === -1) e = n - 1;
      if (/^<!doctype/i.test(s.slice(i, i + 9))) out.push({ type: 'doctype' });
      else out.push({ type: 'comment', data: s.slice(i + 2, e) });
      i = e + 1;
      continue;
    }
    if (c === '?') {
      flush();
      let e = s.indexOf('>', i);
      if (e === -1) e = n - 1;
      out.push({ type: 'comment', data: s.slice(i + 2, e) });
      i = e + 1;
      continue;
    }
    if (c === '/') {
      const d = s[i + 2];
      if (d === '>') { i += 3; continue; }
      if (d && /[A-Za-z]/.test(d)) {
        flush();
        let j = i + 2;
        while (j < n && !/[\t\n\f\r />]/.test(s[j])) j++;
        const name = s.slice(i + 2, j).toLowerCase();
        // attributes on end tags are skipped, but quoted '>' inside them does not end the tag
        const t = skipTag(s, j);
        if (t === -1) { i = n; break; } // end of file inside a tag: dropped
        out.push({ type: 'end', name });
        i = t;
        continue;
      }
      if (d === undefined) { text += '</'; i = n; break; }
      flush();
      let e = s.indexOf('>', i);
      if (e === -1) e = n - 1;
      out.push({ type: 'comment', data: s.slice(i + 2, e) });
      i = e + 1;
      continue;
    }
    if (c && /[A-Za-z]/.test(c)) {
      let j = i + 1;
      while (j < n && !/[\t\n\f\r />]/.test(s[j])) j++;
      const name = s.slice(i + 1, j).toLowerCase();
      const attrs = [];
      const seen = new Set();
      let selfClosing = false;
      let k = j;
      let closed = false;
      while (k < n) {
        while (k < n && /[\t\n\f\r ]/.test(s[k])) k++;
        if (k >= n) break;
        if (s[k] === '>') { k++; closed = true; break; }
        if (s[k] === '/') { k++; if (s[k] === '>') { selfClosing = true; k++; closed = true; break; } continue; }
        let a = k;
        k++; // the first character may be '=' (it is then part of the name)
        while (k < n && !/[\t\n\f\r />=]/.test(s[k])) k++;
        const an = s.slice(a, k).toLowerCase();
        while (k < n && /[\t\n\f\r ]/.test(s[k])) k++;
        let av = '';
        if (s[k] === '=') {
          k++;
          while (k < n && /[\t\n\f\r ]/.test(s[k])) k++;
          const q = s[k];
          if (q === '"' || q === "'") {
            const e = s.indexOf(q, k + 1);
            if (e === -1) { k = n; break; }
            av = s.slice(k + 1, e);
            k = e + 1;
          } else {
            const st = k;
            while (k < n && !/[\t\n\f\r >]/.test(s[k])) k++;
            av = s.slice(st, k);
          }
        }
        if (!seen.has(an)) { seen.add(an); attrs.push([an, av]); }
      }
      if (!closed) { i = n; break; } // end of file inside a tag: the tag is dropped
      flush();
      out.push({ type: 'start', name, attrs, selfClosing });
      i = k;
      if (name === 'plaintext') { text += s.slice(i); i = n; break; }
      if (RAWTEXT.has(name)) {
        const re = new RegExp('</' + name + '(?=[\\t\\n\\f\\r />])', 'ig');
        re.lastIndex = i;
        const m = re.exec(s);
        const e = m ? m.index : n;
        if (e > i) out.push({ type: 'text', data: s.slice(i, e), raw: name });
        if (!m) { i = n; break; }
        const t = skipTag(s, e + 2 + name.length);
        out.push({ type: 'end', name });
        i = t === -1 ? n : t;
      }
      continue;
    }
    text += '<';
    i++;
  }
  flush();
  return out;
}

function skipTag(s, j) {
  const n = s.length;
  while (j < n) {
    const ch = s[j];
    if (ch === '>') return j + 1;
    if (ch === '"' || ch === "'") {
      // a quote only opens a value right after '='
      let p = j - 1;
      while (p >= 0 && /[\t\n\f\r ]/.test(s[p])) p--;
      if (s[p] === '=') { const e = s.indexOf(ch, j + 1); if (e === -1) return -1; j = e + 1; continue; }
    }
    j++;
  }
  return -1;
}

// ---------- character references ----------

const LATIN1 = 'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'.split(' ');
export const NAMED = Object.create(null);
LATIN1.forEach((name, k) => { NAMED[name] = String.fromCharCode(160 + k); });
Object.assign(NAMED, {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", AMP: '&', LT: '<', GT: '>', QUOT: '"', COPY: '\u00a9', REG: '\u00ae',
  ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009', zwnj: '\u200c', zwj: '\u200d', lrm: '\u200e', rlm: '\u200f',
  ndash: '\u2013', mdash: '\u2014', lsquo: '\u2018', rsquo: '\u2019', sbquo: '\u201a', ldquo: '\u201c', rdquo: '\u201d', bdquo: '\u201e',
  dagger: '\u2020', Dagger: '\u2021', bull: '\u2022', hellip: '\u2026', permil: '\u2030', prime: '\u2032', Prime: '\u2033',
  lsaquo: '\u2039', rsaquo: '\u203a', oline: '\u203e', euro: '\u20ac', trade: '\u2122', larr: '\u2190', uarr: '\u2191', rarr: '\u2192', darr: '\u2193', harr: '\u2194',
  OElig: '\u0152', oelig: '\u0153', Scaron: '\u0160', scaron: '\u0161', Yuml: '\u0178', fnof: '\u0192', circ: '\u02c6', tilde: '\u02dc',
  minus: '\u2212', infin: '\u221e', ne: '\u2260', le: '\u2264', ge: '\u2265', asymp: '\u2248', loz: '\u25ca', spades: '\u2660', clubs: '\u2663', hearts: '\u2665', diams: '\u2666',
  Tab: '\t', NewLine: '\n', excl: '!', num: '#', dollar: '$', percnt: '%', lpar: '(', rpar: ')', ast: '*', plus: '+', comma: ',', period: '.', sol: '/',
  colon: ':', semi: ';', equals: '=', quest: '?', commat: '@', lsqb: '[', lbrack: '[', bsol: '\\', rsqb: ']', rbrack: ']', Hat: '^', lowbar: '_', grave: '`',
  lcub: '{', lbrace: '{', verbar: '|', vert: '|', rcub: '}', rbrace: '}', nbsp: '\u00a0', NonBreakingSpace: '\u00a0',
});

// the names a browser also reads without the closing ';' (WHATWG HTML 13.5: those listed there without one)
const NO_SEMICOLON = new Set([...LATIN1, 'amp', 'lt', 'gt', 'quot', 'AMP', 'LT', 'GT', 'QUOT', 'COPY', 'REG']);
// what the numbers 128 to 159 stand for in a browser (WHATWG HTML, "numeric character reference end state"): the windows-1252 characters
const C1 = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178';

/**
 * Decode character references as a browser does (WHATWG HTML, "character reference state" and after). attribute: the text is an
 * attribute value, where a name without its ';' in front of '=' or a letter or digit is left as written, so that
 * "?a=1&copy=2" keeps its address. Returns { text, unknown } where `unknown` counts names closed with ';' that this
 * table does not hold (they are left as written).
 */
export function decodeEntities(s, attribute = false) {
  let unknown = 0;
  if (s.indexOf('&') === -1) return { text: s, unknown };
  const text = s.replace(/&(#[xX][0-9a-fA-F]+;?|#[0-9]+;?|[A-Za-z][A-Za-z0-9]*;?)/g, (m, body, at) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const num = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(num) || num === 0 || num > 0x10ffff || (num >= 0xd800 && num <= 0xdfff)) return '\ufffd';
      return num >= 128 && num <= 159 ? C1[num - 128] : String.fromCodePoint(num);
    }
    const closed = body[body.length - 1] === ';';
    const name = closed ? body.slice(0, -1) : body;
    if (closed && NAMED[name] !== undefined) return NAMED[name];
    if (attribute) {
      if (!closed && NO_SEMICOLON.has(name) && s[at + m.length] !== '=') return NAMED[name];
    } else {
      // in text the longest name at the start counts: "&copy2026" is (c)2026
      for (let k = Math.min(6, name.length); k > 1; k--) {
        const head = name.slice(0, k);
        if (NO_SEMICOLON.has(head)) return NAMED[head] + body.slice(k);
      }
    }
    if (closed) unknown++;
    return m;
  });
  return { text, unknown };
}

export function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ---------- elements left out with what is in them ----------

const VOID = new Set('area base basefont bgsound br col embed frame hr image img input keygen link meta param source track wbr'.split(' '));
// the start tags after which a browser is out of an <svg> or <math> again (WHATWG HTML 13.2.6.5), so that a drawing
// that is never closed does not take the rest of the message with it
const BREAKS_OUT = new Set(('b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike ' +
  'sub sup table tt u ul var').split(' '));
const breaksOut = (t) => BREAKS_OUT.has(t.name) || (t.name === 'font' && t.attrs.some(([n]) => n === 'color' || n === 'face' || n === 'size'));
// parts of a drawing or a formula that hold HTML again
const ISLANDS = new Set(['foreignobject', 'desc', 'title', 'annotation-xml', 'mi', 'mo', 'mn', 'ms', 'mtext']);
// what a <select> holds; the start tags in ENDS_SELECT end it (WHATWG HTML, "in select")
const IN_SELECT = new Set(['option', 'optgroup', 'hr', 'script', 'template', 'style']);
const ENDS_SELECT = new Set(['input', 'keygen', 'textarea', 'select']);
// inside these an end tag of an element around them closes nothing (WHATWG HTML 13.2.4.2, "in scope")
const CLOSED_IN = new Set(['object', 'applet', 'template', 'frameset']);

/** The end tag of each start tag of one of `names` that has one: index in `toks` -> index of its end tag. One pass. */
export function endTags(toks, names) {
  const open = new Map(), ends = new Map();
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.type === 'start') {
      if (!names.has(t.name) || t.selfClosing) continue;
      const l = open.get(t.name);
      if (l) l.push(i); else open.set(t.name, [i]);
    } else if (t.type === 'end') {
      const l = open.get(t.name);
      if (l && l.length) ends.set(l.pop(), i);
    }
  }
  return ends;
}

/**
 * The place in `toks` where reading goes on after the element that starts at toks[i] is left out with its content.
 * ends: endTags() of the same tokens; isOpen(name): whether an element of that name is open around it. An <svg> or
 * <math> ends where a browser ends it, a <select> too, and a <template> that is never closed at the end of the text; of any
 * other element that is never closed only the tag is left out, so nothing after it is lost. Every token looked at is passed over, so many calls are one pass.
 */
export function afterElement(toks, i, ends, isOpen = () => false) {
  const { name, selfClosing } = toks[i];
  if (selfClosing || VOID.has(name)) return i + 1;
  const end = ends.get(i);
  if (end === undefined && name === 'template') return toks.length; // to a browser the rest is in it, and not shown
  const foreign = name === 'svg' || name === 'math';
  if (end === undefined && !foreign && name !== 'select') return i + 1;
  const inner = new Map(); // open inside it: name -> how many
  let islands = 0;
  for (let k = i + 1, stop = end === undefined ? toks.length : end; k < stop; k++) {
    const t = toks[k];
    if (t.type === 'start') {
      if (foreign && (!islands || end === undefined) && breaksOut(t)) return k;
      if (name === 'select' && (ENDS_SELECT.has(t.name) || (end === undefined && !IN_SELECT.has(t.name)))) return k;
      if (t.selfClosing || VOID.has(t.name)) continue;
      inner.set(t.name, (inner.get(t.name) || 0) + 1);
      if (foreign && ISLANDS.has(t.name)) islands++;
    } else if (t.type === 'end') {
      const c = inner.get(t.name);
      if (c) { inner.set(t.name, c - 1); if (foreign && ISLANDS.has(t.name)) islands--; } else if (!CLOSED_IN.has(name) && isOpen(t.name)) return k;
    }
  }
  return end === undefined ? toks.length : end + 1;
}

// ---------- what the fields of a form show before anyone fills them in ----------

const attrOf = (t, name) => { const a = t.attrs.find((x) => x[0] === name); return a ? decodeEntities(a[1], true).text.replace(/\s+/g, ' ').trim() : ''; };
const has = (t, name) => t.attrs.some((x) => x[0] === name);
/**
 * The choices of the <select> at toks[from], up to toks[to]: "\u25cf Medium \u25cb Large", the chosen ones marked \u25cf as a
 * browser chooses them (those marked selected; in a drop-down the last of them, or the first choice that can be taken).
 * hidden: with the choices the sender hid (a drop-down shows the chosen one also when it is hidden in the list).
 */
export function selectWords(toks, from, to, hidden = false) {
  const list = [];
  let cur = null, group = '', off = false;
  for (let k = from + 1; k < to; k++) {
    const t = toks[k];
    if (t.type === 'text') { if (cur && !t.raw) cur.text += decodeEntities(t.data).text; } else if (t.type === 'start' && t.name === 'option') {
      cur = { text: '', label: attrOf(t, 'label'), group, on: has(t, 'selected'), off: off || has(t, 'disabled'), hidden: has(t, 'hidden') || /display\s*:\s*none/i.test(attrOf(t, 'style')) };
      group = '';
      list.push(cur);
    } else if (t.type === 'start' && t.name === 'optgroup') { cur = null; group = attrOf(t, 'label'); off = has(t, 'disabled'); } else if (t.type === 'end' && t.name === 'optgroup') { cur = null; off = false; } else if (t.type === 'end' && t.name === 'option') cur = null;
  }
  const many = has(toks[from], 'multiple'), box = many || parseInt(attrOf(toks[from], 'size'), 10) > 1; // box: a list, not a drop-down
  if (!many) {
    const on = list.filter((o) => o.on), pick = on.length ? on[on.length - 1] : box ? null : list.find((o) => !o.off);
    for (const o of list) o.on = o === pick;
  }
  const words = [];
  for (const o of list) {
    const text = o.text.replace(/\s+/g, ' ').trim(), shown = o.label && o.label !== text ? (o.label + ' ' + text).trim() : text;
    if (o.group) words.push(o.group + ':');
    if (shown && (hidden || !o.hidden || (o.on && !box))) words.push((o.on ? '\u25cf ' : '\u25cb ') + shown);
  }
  return words.join(' ');
}
/** The words on an <input>: the label of a button, the text or the hint standing in a field, a box for a checkbox or a radio button. */
export function inputWords(t) {
  const type = attrOf(t, 'type').toLowerCase(), on = has(t, 'checked');
  if (type === 'checkbox') return on ? '\u2611' : '\u2610';
  if (type === 'radio') return on ? '\u25cf' : '\u25cb';
  if (type === 'image') return attrOf(t, 'alt');
  if (['hidden', 'password', 'file', 'color', 'range'].includes(type)) return '';
  return attrOf(t, 'value') || (['submit', 'reset', 'button'].includes(type) ? '' : attrOf(t, 'placeholder'));
}
/** The hint of an empty <textarea> (its text, when it has one, is the token after it). */
export const textareaHint = (toks, i) => (toks[i + 1] && toks[i + 1].raw === 'textarea' && toks[i + 1].data.trim() ? '' : attrOf(toks[i], 'placeholder'));

// ---------- HTML to plain text (for the text view of HTML-only mail) ----------

const BLOCK = new Set(['p', 'div', 'table', 'tr', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'hr', 'section', 'article', 'header', 'footer', 'address', 'dl', 'dt', 'dd', 'center', 'form', 'fieldset', 'figure', 'figcaption', 'main', 'nav', 'aside', 'caption', 'tbody', 'thead', 'tfoot']);
const SKIP = new Set(['script', 'style', 'head', 'title', 'noscript', 'template', 'iframe', 'object', 'svg', 'math', 'noembed', 'noframes', 'select']);

export function htmlToText(html) {
  const toks = tokenize(html);
  const ends = endTags(toks, SKIP);
  const open = new Map(); // elements open around the one read: name -> how many (only for what is left out inside them)
  // pieces in an array and the last character in a variable: no test on the growing string
  // (testing the end of a string built with += makes the engine flatten it each time)
  const parts = [];
  let last = ''; // last character written ('' at the start)
  let gap = false; // after the words of a field: what follows stands apart from them
  const put = (s) => { if (!s) return; if (gap && !/\s/.test(s[0])) parts.push(' '); gap = false; parts.push(s); last = s[s.length - 1]; };
  const field = (w) => { if (w) { put((last && !/\s/.test(last) ? ' ' : '') + w); gap = true; } };
  let pre = 0;
  const nl = () => { if (last && last !== '\n') put('\n'); };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.type === 'start') {
      if (SKIP.has(t.name)) {
        const next = afterElement(toks, i, ends, (name) => open.get(name) > 0);
        if (t.name === 'select') field(selectWords(toks, i, next, true));
        i = next - 1;
        continue;
      }
      field(t.name === 'input' ? inputWords(t) : t.name === 'textarea' ? textareaHint(toks, i) : '');
      if (!VOID.has(t.name)) open.set(t.name, (open.get(t.name) || 0) + 1);
      if (t.name === 'br') put('\n');
      else if (t.name === 'li') { nl(); put('- '); }
      else if (t.name === 'td' || t.name === 'th') { if (last && last !== '\n' && last !== '\t') put('\t'); }
      else if (t.name === 'pre') { nl(); pre++; }
      else if (BLOCK.has(t.name)) nl();
      else if (t.name === 'img') {
        const alt = t.attrs.find((a) => a[0] === 'alt');
        if (alt && alt[1].trim()) put(decodeEntities(alt[1], true).text);
      }
    } else if (t.type === 'end') {
      if (open.get(t.name)) open.set(t.name, open.get(t.name) - 1);
      if (t.name === 'pre') { if (pre) pre--; nl(); }
      else if (BLOCK.has(t.name)) nl();
    } else if (t.type === 'text' && (!t.raw || t.raw === 'textarea' || t.raw === 'xmp')) {
      let v = t.raw === 'xmp' ? t.data : decodeEntities(t.data).text;
      if (!pre) v = v.replace(/[\t\n\f\r ]+/g, ' ');
      if (!pre && (last === '' || last === '\n') && v[0] === ' ') v = v.slice(1);
      put(v.replace(/\u00a0/g, ' '));
    }
  }
  return tidyLines(parts.join(''));
}

/**
 * Remove spaces and tabs at line ends, keep at most one empty line in a row, trim the ends.
 * One pass over the text (an end-anchored regex such as /[ \t]+\n/ is quadratic on long runs of spaces).
 */
export function tidyLines(s) {
  const lines = s.split('\n');
  const out = [];
  let empty = 0;
  for (let line of lines) {
    let e = line.length;
    while (e > 0 && (line.charCodeAt(e - 1) === 32 || line.charCodeAt(e - 1) === 9)) e--;
    if (e !== line.length) line = line.slice(0, e);
    if (line === '') { if (++empty > 1) continue; } else empty = 0;
    out.push(line);
  }
  return out.join('\n').trim();
}
