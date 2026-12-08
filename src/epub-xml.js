// Merge EPUB: a small XML reader for the parts of an EPUB that the page reads as a tree (META-INF/container.xml,
// META-INF/encryption.xml, the package document, the navigation document, the NCX). No DOM here: the worker
// (src/epub-worker.js) and the Node tests (tests/epub.mjs) use it, and a worker has no DOMParser.
//
// Why not the site's other XML readers (src/sheet-read/xml.js, src/docx/xml.js): both refuse a document type
// declaration, as Office packages allow none, while an NCX and an XHTML file of an EPUB 2 book usually start with one
// (<!DOCTYPE ncx PUBLIC …>, <!DOCTYPE html PUBLIC …>), and the docx reader gives elements Office prefixes instead of
// their namespace.
//
// Rules: a document type declaration is skipped as written, with its internal subset; no entity declared there is
// read or expanded. Only the five predefined entities and character references are expanded; any other &name; is kept
// as written. Element and attribute names are resolved to { ns, local } by the xmlns declarations in scope. Sizes are
// counted: characters of the part, elements, depth, attributes of one element.
//
//   parseXml(bytesOrText, limits, { pos }) -> root element { ns, local, name, attrs: [{ ns, local, name, value }], kids: [] }
//   (kids: elements and strings) or throws XmlError(code: 'damaged' | 'too-big', why). With pos: true each element also
//   has at: [start of its start tag, end of it, start of its end tag, end of it] (for an empty element the last two are
//   the end of its tag), offsets in the decoded text, which is given as root.source (Edit EPUB Metadata changes an
//   element in place and leaves the rest of the text as it was)
//   attr(el, local, ns = '')  kids(el, local, ns)  kid(el, local, ns)  textOf(el)  walk(el, fn)

export class XmlError extends Error { constructor(code, why) { super(`${code}: ${why}`); this.name = 'XmlError'; this.code = code; this.why = why; } }

// chars: characters of one part; nodes: elements; depth: nesting; attrs: attributes of one element
export const XML_LIMITS = { chars: 16 * 1048576, nodes: 1000000, depth: 256, attrs: 256 };

export const NS = {
  xml: 'http://www.w3.org/XML/1998/namespace',
  opf: 'http://www.idpf.org/2007/opf',
  dc: 'http://purl.org/dc/elements/1.1/',
  ocf: 'urn:oasis:names:tc:opendocument:xmlns:container',
  enc: 'http://www.w3.org/2001/04/xmlenc#',
  ncx: 'http://www.daisy.org/z3986/2005/ncx/',
  xhtml: 'http://www.w3.org/1999/xhtml',
  epub: 'http://www.idpf.org/2007/ops',
};

const PRE = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const okChar = (n) => n === 9 || n === 10 || n === 13 || (n >= 32 && n <= 0xd7ff) || (n >= 0xe000 && n <= 0xfffd) || (n >= 0x10000 && n <= 0x10ffff);
// one pass, no backtracking: &…; with at most 32 characters between
const ENT = /&(#x[0-9a-fA-F]{1,8}|#[0-9]{1,10}|[A-Za-z_][\w.-]{0,31});/g;
// s.replace(re, fn) for a global re, with the pieces joined every 8,192: replace with a function kept every piece until
// the end (about 180 bytes for each reference: hundreds of MiB for a text of millions of them, 2026-12-09)
function replaceJoined(s, re, fn) {
  const out = [], part = [];
  let last = 0, m;
  re.lastIndex = 0;
  while ((m = re.exec(s))) {
    part.push(s.slice(last, m.index), fn(m[0], m[1]));
    last = re.lastIndex;
    if (part.length >= 8192) { out.push(part.join('')); part.length = 0; }
  }
  part.push(s.slice(last));
  out.push(part.join(''));
  return out.length === 1 ? out[0] : out.join('');
}
export const unescape = (s) => (s.indexOf('&') < 0 ? s : replaceJoined(s, ENT, (m, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return okChar(n) ? String.fromCodePoint(n) : '�'; }
  return PRE[e] ?? m; // (no definition: there is no DTD read)
}));

// bytes -> text: a byte order mark (UTF-8, UTF-16), else the encoding the XML declaration names, else UTF-8
export function decodeXml(b) {
  if (typeof b === 'string') return b;
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return new TextDecoder('utf-8').decode(b.subarray(3));
  const head = new TextDecoder('latin1').decode(b.subarray(0, 200));
  const m = /^<\?xml[^>]*?encoding\s*=\s*["']([A-Za-z0-9._-]{1,40})["']/.exec(head);
  if (m && !/^utf-?8$/i.test(m[1])) { try { return new TextDecoder(m[1].toLowerCase()).decode(b); } catch { /* unknown label: UTF-8 below */ } }
  return new TextDecoder('utf-8').decode(b);
}

const isSpace = (c) => c === 32 || c === 9 || c === 10 || c === 13;

// The end of a document type declaration that starts at s[at] ('<!DOCTYPE'): quoted strings and the internal subset
// [ … ] (with its own quoted strings and comments) are passed over, nothing in them is read
function doctypeEnd(s, at) {
  let i = at + 9, q = 0, sub = false;
  for (; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (q) { if (c === q) q = 0; continue; }
    if (c === 34 || c === 39) { q = c; continue; }
    if (sub && c === 60 && s.startsWith('<!--', i)) { const e = s.indexOf('-->', i + 4); if (e < 0) return -1; i = e + 2; continue; }
    if (c === 91) sub = true;
    else if (c === 93) sub = false;
    else if (c === 62 && !sub) return i + 1;
  }
  return -1;
}

export function parseXml(src, limits = XML_LIMITS, { pos = false } = {}) {
  const L = { ...XML_LIMITS, ...limits };
  const s = decodeXml(src);
  if (s.length > L.chars) throw new XmlError('too-big', `an XML part of more than ${L.chars} characters`);
  const n = s.length;
  const root = { ns: '', local: '#root', name: '#root', attrs: [], kids: [] };
  const stack = [root];
  // namespace scopes: prefix -> URI, one object per element that declares some (looked up from the top)
  const scopes = [{ xml: NS.xml, '': '' }];
  const scopeAt = [];
  const lookup = (p) => { for (let i = scopes.length - 1; i >= 0; i--) if (Object.prototype.hasOwnProperty.call(scopes[i], p)) return scopes[i][p]; return undefined; };
  let i = 0, count = 0;
  while (i < n) {
    const lt = s.indexOf('<', i);
    const top = stack[stack.length - 1];
    if (lt !== i) {
      const raw = lt < 0 ? s.slice(i) : s.slice(i, lt);
      if (stack.length > 1) top.kids.push(unescape(raw.replace(/\r\n?/g, '\n')));
      if (lt < 0) break;
    }
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); if (e < 0) throw new XmlError('damaged', 'a comment that does not end'); i = e + 3; continue; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt + 9); if (e < 0) throw new XmlError('damaged', 'a CDATA section that does not end'); if (stack.length > 1) top.kids.push(s.slice(lt + 9, e)); i = e + 3; continue; }
    if (s.startsWith('<!DOCTYPE', lt) || s.startsWith('<!doctype', lt)) { const e = doctypeEnd(s, lt); if (e < 0) throw new XmlError('damaged', 'a document type declaration that does not end'); i = e; continue; }
    if (s[lt + 1] === '!') throw new XmlError('damaged', 'markup declaration outside a document type declaration');
    if (s[lt + 1] === '?') { const e = s.indexOf('?>', lt + 2); if (e < 0) throw new XmlError('damaged', 'a processing instruction that does not end'); i = e + 2; continue; }
    // the end of the tag, passing over > inside quoted attribute values
    let e = lt + 1, q = 0;
    for (; e < n; e++) { const c = s.charCodeAt(e); if (q) { if (c === q) q = 0; } else if (c === 34 || c === 39) q = c; else if (c === 62) break; }
    if (e >= n) throw new XmlError('damaged', 'a tag cut off at the end');
    const body = s.slice(lt + 1, e);
    i = e + 1;
    if (body[0] === '/') {
      const name = body.slice(1).trim();
      if (stack.length < 2 || stack[stack.length - 1].name !== name) throw new XmlError('damaged', 'an end tag that does not match');
      const closed = stack.pop();
      if (pos) { closed.at[2] = lt; closed.at[3] = i; }
      while (scopeAt.length && scopeAt[scopeAt.length - 1] >= stack.length) { scopeAt.pop(); scopes.pop(); }
      continue;
    }
    const self = body.endsWith('/');
    let j = 0;
    while (j < body.length && !isSpace(body.charCodeAt(j)) && body[j] !== '/') j++;
    const qname = body.slice(0, j);
    if (!qname || /[<>&"'=]/.test(qname)) throw new XmlError('damaged', 'an element without a name');
    const raw = [];
    let decl = null;
    const end = self ? body.length - 1 : body.length;
    for (let p = j; p < end;) {
      while (p < end && isSpace(body.charCodeAt(p))) p++;
      if (p >= end) break;
      let x = p;
      while (x < end && body[x] !== '=' && !isSpace(body.charCodeAt(x))) x++;
      const an = body.slice(p, x);
      p = x; while (p < end && isSpace(body.charCodeAt(p))) p++;
      if (body[p] !== '=' || !an) throw new XmlError('damaged', 'an attribute without a value');
      p++; while (p < end && isSpace(body.charCodeAt(p))) p++;
      const qq = body[p];
      if (qq !== '"' && qq !== "'") throw new XmlError('damaged', 'an attribute value without quotes');
      const close = body.indexOf(qq, p + 1);
      if (close < 0) throw new XmlError('damaged', 'an attribute value that does not end');
      const v = unescape(body.slice(p + 1, close).replace(/[\t\n\r]/g, ' '));
      p = close + 1;
      if (raw.length / 2 >= L.attrs) throw new XmlError('too-big', `an element with more than ${L.attrs} attributes`);
      if (an === 'xmlns') (decl ||= {})[''] = v;
      else if (an.startsWith('xmlns:')) (decl ||= {})[an.slice(6)] = v;
      else raw.push(an, v);
    }
    if (++count > L.nodes) throw new XmlError('too-big', `more than ${L.nodes} XML elements`);
    if (decl) { scopes.push(decl); scopeAt.push(stack.length); }
    const split = (q, isAttr) => {
      const c = q.indexOf(':');
      if (c < 0) return { ns: isAttr ? '' : (lookup('') || ''), local: q };
      const uri = lookup(q.slice(0, c));
      return { ns: uri === undefined ? `#undeclared:${q.slice(0, c)}` : uri, local: q.slice(c + 1) };
    };
    const attrs = [];
    for (let t = 0; t < raw.length; t += 2) { const { ns, local } = split(raw[t], true); attrs.push({ ns, local, name: raw[t], value: raw[t + 1] }); }
    const { ns, local } = split(qname, false);
    const node = { ns, local, name: qname, attrs, kids: [] };
    if (pos) node.at = self ? [lt, i, i, i] : [lt, i, -1, -1];
    if (stack.length === 1 && root.kids.length) throw new XmlError('damaged', 'more than one root element');
    top.kids.push(node);
    if (self) { if (decl) { scopeAt.pop(); scopes.pop(); } continue; }
    if (stack.length > L.depth) throw new XmlError('too-big', `XML nested deeper than ${L.depth}`);
    stack.push(node);
  }
  if (stack.length > 1) throw new XmlError('damaged', 'elements that do not end');
  const first = root.kids.find((x) => typeof x !== 'string');
  if (!first) throw new XmlError('damaged', 'no root element');
  if (pos) first.source = s;
  return first;
}

// ---------- reading the tree ----------
export const attr = (x, local, ns = '') => { if (!x) return null; for (const a of x.attrs) if (a.local === local && a.ns === ns) return a.value; return null; };
export const kids = (x, local, ns) => (x ? x.kids.filter((c) => typeof c !== 'string' && (!local || c.local === local) && (ns === undefined || c.ns === ns)) : []);
export const kid = (x, local, ns) => { if (!x) return null; for (const c of x.kids) if (typeof c !== 'string' && c.local === local && (ns === undefined || c.ns === ns)) return c; return null; };
// all text below an element, in order (no recursion: a deep tree cannot overflow the stack)
export function textOf(x) {
  if (!x) return '';
  const out = [], todo = [x];
  while (todo.length) {
    const y = todo.pop();
    if (typeof y === 'string') { out.push(y); continue; }
    for (let k = y.kids.length - 1; k >= 0; k--) todo.push(y.kids[k]);
  }
  return out.join('');
}
// every element below x (x included), depth first in document order; fn(el) returning false skips its children
export function walk(x, fn) {
  const todo = [x];
  while (todo.length) {
    const y = todo.pop();
    if (fn(y) === false) continue;
    for (let k = y.kids.length - 1; k >= 0; k--) if (typeof y.kids[k] !== 'string') todo.push(y.kids[k]);
  }
}
// one line of text: runs of white space as one space, trimmed
export const oneSpace = (t) => String(t).replace(/[\s ]+/g, ' ').trim();
