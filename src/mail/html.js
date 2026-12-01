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
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", AMP: '&', LT: '<', GT: '>', QUOT: '"',
  ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009', zwnj: '\u200c', zwj: '\u200d', lrm: '\u200e', rlm: '\u200f',
  ndash: '\u2013', mdash: '\u2014', lsquo: '\u2018', rsquo: '\u2019', sbquo: '\u201a', ldquo: '\u201c', rdquo: '\u201d', bdquo: '\u201e',
  dagger: '\u2020', Dagger: '\u2021', bull: '\u2022', hellip: '\u2026', permil: '\u2030', prime: '\u2032', Prime: '\u2033',
  lsaquo: '\u2039', rsaquo: '\u203a', oline: '\u203e', euro: '\u20ac', trade: '\u2122', larr: '\u2190', uarr: '\u2191', rarr: '->', darr: '\u2193', harr: '\u2194',
  OElig: '\u0152', oelig: '\u0153', Scaron: '\u0160', scaron: '\u0161', Yuml: '\u0178', fnof: '\u0192', circ: '\u02c6', tilde: '\u02dc',
  minus: '\u2212', infin: '\u221e', ne: '\u2260', le: '\u2264', ge: '\u2265', asymp: '\u2248', loz: '\u25ca', spades: '\u2660', clubs: '\u2663', hearts: '\u2665', diams: '\u2666',
  Tab: '\t', NewLine: '\n', excl: '!', num: '#', dollar: '$', percnt: '%', lpar: '(', rpar: ')', ast: '*', plus: '+', comma: ',', period: '.', sol: '/',
  colon: ':', semi: ';', equals: '=', quest: '?', commat: '@', lsqb: '[', lbrack: '[', bsol: '\\', rsqb: ']', rbrack: ']', Hat: '^', lowbar: '_', grave: '`',
  lcub: '{', lbrace: '{', verbar: '|', vert: '|', rcub: '}', rbrace: '}', nbsp: '\u00a0', NonBreakingSpace: '\u00a0',
});

/**
 * Decode character references. Returns { text, unknown } where `unknown` counts named references
 * this table does not hold (they are left as written).
 */
export function decodeEntities(s) {
  let unknown = 0;
  if (s.indexOf('&') === -1) return { text: s, unknown };
  const text = s.replace(/&(#[xX][0-9a-fA-F]+;?|#[0-9]+;?|[A-Za-z][A-Za-z0-9]*;?)/g, (m, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const num = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(num) || num === 0 || num > 0x10ffff || (num >= 0xd800 && num <= 0xdfff)) return '\ufffd';
      return String.fromCodePoint(num);
    }
    const name = body.replace(/;$/, '');
    if (NAMED[name] !== undefined) return NAMED[name];
    unknown++;
    return m;
  });
  return { text, unknown };
}

export function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ---------- HTML to plain text (for the text view of HTML-only mail) ----------

const BLOCK = new Set(['p', 'div', 'table', 'tr', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'hr', 'section', 'article', 'header', 'footer', 'address', 'dl', 'dt', 'dd', 'center', 'form', 'fieldset', 'figure', 'figcaption', 'main', 'nav', 'aside', 'caption', 'tbody', 'thead', 'tfoot']);
const SKIP = new Set(['script', 'style', 'head', 'title', 'noscript', 'template', 'iframe', 'object', 'svg', 'math', 'xmp', 'noembed', 'noframes']);

export function htmlToText(html) {
  const toks = tokenize(html);
  // pieces in an array and the last character in a variable: no test on the growing string
  // (testing the end of a string built with += makes the engine flatten it each time)
  const parts = [];
  let last = ''; // last character written ('' at the start)
  const put = (s) => { if (s) { parts.push(s); last = s[s.length - 1]; } };
  let skip = 0, pre = 0;
  const nl = () => { if (last && last !== '\n') put('\n'); };
  for (const t of toks) {
    if (t.type === 'start') {
      if (SKIP.has(t.name)) { if (!t.selfClosing) skip++; continue; }
      if (t.name === 'br') put('\n');
      else if (t.name === 'li') { nl(); put('- '); }
      else if (t.name === 'td' || t.name === 'th') { if (last && last !== '\n' && last !== '\t') put('\t'); }
      else if (t.name === 'pre') { nl(); pre++; }
      else if (BLOCK.has(t.name)) nl();
      else if (t.name === 'img') {
        const alt = t.attrs.find((a) => a[0] === 'alt');
        if (alt && alt[1].trim()) put(decodeEntities(alt[1]).text);
      }
    } else if (t.type === 'end') {
      if (SKIP.has(t.name)) { if (skip) skip--; continue; }
      if (t.name === 'pre') { if (pre) pre--; nl(); }
      else if (BLOCK.has(t.name)) nl();
    } else if (t.type === 'text' && !skip && !t.raw) {
      let v = decodeEntities(t.data).text;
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
