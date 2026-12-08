// A small XML reader for the parts of an Office Open XML package. It builds a light tree of elements:
//   { n: 'w:p', a: { 'w:val': '…', cx: '…' }, k: [child elements and strings] }
// Element and attribute names carry a fixed prefix chosen by namespace URI (NS below), whatever prefix the file
// itself used, so `<x:p xmlns:x="…/wordprocessingml/2006/main">` and `<w:p>` both become 'w:p'. Strict-conformance
// namespace URIs (ECMA-376 Part 1, the purl.oclc.org ones) get the same prefixes as the transitional ones.
// Names in namespaces not listed keep a prefix of the form 'ns1', 'ns2'…; unprefixed attributes keep their bare name.
// Only the five predefined entities and numeric character references are expanded. A document type declaration is
// refused (ECMA-376 Part 2, 6.2.5 b: "DTD declarations shall not be used"), so no entity is ever defined or fetched.
// Text between elements that is only white space is dropped, except inside the text elements in KEEP_SPACE.
import { DocxError } from './zip.js';

export const XML_LIMITS = { depth: 256, nodes: 4000000, tag: 1 << 20 };

const T = 'http://schemas.openxmlformats.org/';
const S = 'http://purl.oclc.org/ooxml/';
export const NS = {
  [T + 'wordprocessingml/2006/main']: 'w', [S + 'wordprocessingml/main']: 'w',
  [T + 'officeDocument/2006/relationships']: 'r', [S + 'officeDocument/relationships']: 'r',
  [T + 'package/2006/relationships']: 'pr',
  [T + 'package/2006/content-types']: 'ct',
  [T + 'drawingml/2006/wordprocessingDrawing']: 'wp', [S + 'drawingml/wordprocessingDrawing']: 'wp',
  [T + 'drawingml/2006/main']: 'a', [S + 'drawingml/main']: 'a',
  [T + 'drawingml/2006/picture']: 'pic', [S + 'drawingml/picture']: 'pic',
  [T + 'drawingml/2006/chart']: 'c', [S + 'drawingml/chart']: 'c',
  [T + 'drawingml/2006/diagram']: 'dgm', [S + 'drawingml/diagram']: 'dgm',
  [T + 'officeDocument/2006/math']: 'm', [S + 'officeDocument/math']: 'm',
  [T + 'markup-compatibility/2006']: 'mc',
  [T + 'officeDocument/2006/extended-properties']: 'ep', [S + 'officeDocument/extendedProperties']: 'ep',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape': 'wps',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup': 'wpg',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas': 'wpc',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing': 'wp14',
  'http://schemas.microsoft.com/office/word/2010/wordml': 'w14',
  'http://schemas.microsoft.com/office/word/2012/wordml': 'w15',
  'urn:schemas-microsoft-com:vml': 'v',
  'urn:schemas-microsoft-com:office:office': 'o',
  'urn:schemas-microsoft-com:office:word': 'w10',
  'http://www.w3.org/XML/1998/namespace': 'xml',
};
// elements whose white space is text
const KEEP_SPACE = new Set(['w:t', 'w:delText', 'w:instrText', 'w:delInstrText', 'm:t', 'a:t']);

const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const charRef = (n) => (Number.isInteger(n) && (n === 9 || n === 10 || n === 13 || (n >= 32 && n <= 0xd7ff) || (n >= 0xe000 && n <= 0xfffd) || (n >= 0x10000 && n <= 0x10ffff)) ? String.fromCodePoint(n) : '�');
// &name; other than the five is left as written (it has no definition: there is no DTD)
const REF = /&(#x[0-9a-fA-F]{1,8}|#[0-9]{1,10}|[A-Za-z][A-Za-z0-9]{0,15});/g;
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
export const unescape = (s) => (s.indexOf('&') < 0 ? s : replaceJoined(s, REF, (m, e) => (e[0] === '#' ? charRef(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e] ?? m)));
const isSpace = (c) => c === 32 || c === 9 || c === 10 || c === 13;

// bytes -> string: UTF-8 (with or without a byte order mark) or UTF-16 with a byte order mark (Part 2, 6.2.5 a)
export function decodeXml(b) {
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  return new TextDecoder('utf-8').decode(b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? b.subarray(3) : b);
}

// Parses a part. Returns the root element. Throws DocxError('damaged' | 'dtd' | 'too-deep' | 'too-many').
// pace: an optional async function called now and then (gives the browser a turn on long parts).
export async function parseXml(src, pace) {
  const s = typeof src === 'string' ? src : decodeXml(src);
  const n = s.length;
  const root = { n: '#root', a: {}, k: [] };
  const stack = [root];
  // namespace scopes: a stack of maps prefix -> canonical prefix, pushed only by elements that declare some
  const scopes = [{ xml: 'xml', '': null }];
  const scopeAt = []; // stack depth at which each scope after the first was pushed
  const ids = new Map(); let nextNs = 1;
  const canon = (uri) => { if (uri in NS) return NS[uri]; if (!ids.has(uri)) ids.set(uri, 'ns' + nextNs++); return ids.get(uri); };
  const lookup = (p) => { for (let i = scopes.length - 1; i >= 0; i--) if (p in scopes[i]) return scopes[i][p]; return undefined; };
  const qname = (q, attr) => {
    const c = q.indexOf(':');
    if (c < 0) { if (attr) return q; const d = lookup(''); return d ? d + ':' + q : q; }
    const p = lookup(q.slice(0, c));
    return (p === undefined ? q.slice(0, c) : p) + ':' + q.slice(c + 1);
  };
  let i = 0, count = 0, k = 0;
  while (i < n) {
    if (pace && (++k & 4095) === 0) await pace();
    const lt = s.indexOf('<', i);
    const top = stack[stack.length - 1];
    if (lt !== i) {
      const raw = lt < 0 ? s.slice(i) : s.slice(i, lt);
      if (KEEP_SPACE.has(top.n) || /[^ \t\r\n]/.test(raw)) top.k.push(unescape(raw.replace(/\r\n?/g, '\n')));
      if (lt < 0) break;
    }
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt + 9); top.k.push(s.slice(lt + 9, e < 0 ? n : e)); i = e < 0 ? n : e + 3; continue; }
    if (s.startsWith('<!', lt)) { if (/^<!DOCTYPE/i.test(s.slice(lt, lt + 9))) throw new DocxError('dtd', { why: 'a document type declaration' }); const e = s.indexOf('>', lt); i = e < 0 ? n : e + 1; continue; }
    if (s[lt + 1] === '?') { const e = s.indexOf('?>', lt); i = e < 0 ? n : e + 2; continue; }
    // the end of the tag, skipping > inside quoted attribute values
    let e = lt + 1, q = 0;
    for (; e < n; e++) { const ch = s.charCodeAt(e); if (q) { if (ch === q) q = 0; } else if (ch === 34 || ch === 39) q = ch; else if (ch === 62) break; }
    if (e - lt > XML_LIMITS.tag) throw new DocxError('damaged', { why: 'an XML tag over 1 MiB' });
    if (e >= n) break; // a tag cut off at the end of the part
    const body = s.slice(lt + 1, e);
    i = e + 1;
    if (body[0] === '/') {
      if (stack.length > 1) {
        stack.pop();
        while (scopeAt.length && scopeAt[scopeAt.length - 1] > stack.length - 1) { scopeAt.pop(); scopes.pop(); }
      }
      continue;
    }
    const self = body.endsWith('/');
    let j = 0; while (j < body.length && !isSpace(body.charCodeAt(j)) && body[j] !== '/') j++;
    const rawName = body.slice(0, j);
    if (!rawName) continue;
    // attributes, read left to right
    const attrs = []; let decl = null;
    for (let p = j, m = self ? body.length - 1 : body.length; p < m;) {
      while (p < m && isSpace(body.charCodeAt(p))) p++;
      let x = p; while (x < m && body[x] !== '=' && !isSpace(body.charCodeAt(x))) x++;
      if (x === p) { p++; continue; }
      const an = body.slice(p, x);
      p = x; while (p < m && isSpace(body.charCodeAt(p))) p++;
      if (body[p] !== '=') continue;
      p++; while (p < m && isSpace(body.charCodeAt(p))) p++;
      const qq = body[p]; if (qq !== '"' && qq !== "'") continue;
      const end = body.indexOf(qq, p + 1); if (end < 0) break;
      const v = unescape(body.slice(p + 1, end).replace(/[\t\n\r]/g, ' '));
      p = end + 1;
      if (an === 'xmlns') (decl ||= {})[''] = v ? canon(v) : null;
      else if (an.startsWith('xmlns:')) (decl ||= {})[an.slice(6)] = canon(v);
      else attrs.push(an, v);
    }
    if (decl) { scopes.push(decl); scopeAt.push(stack.length); }
    const a = {};
    for (let t = 0; t < attrs.length; t += 2) a[qname(attrs[t], true)] = attrs[t + 1];
    const node = { n: qname(rawName, false), a, k: [] };
    if (++count > XML_LIMITS.nodes) throw new DocxError('too-many', { what: 'XML elements', limit: XML_LIMITS.nodes });
    top.k.push(node);
    if (self) { if (decl) { scopeAt.pop(); scopes.pop(); } continue; }
    if (stack.length > XML_LIMITS.depth) throw new DocxError('too-deep', { what: 'XML nesting', limit: XML_LIMITS.depth });
    stack.push(node);
  }
  const first = root.k.find((x) => typeof x !== 'string');
  if (!first) throw new DocxError('damaged', { why: 'a part with no XML element' });
  return first;
}

// ---------- reading the tree ----------
export const kids = (x, name) => (x ? x.k.filter((c) => typeof c !== 'string' && (!name || c.n === name)) : []);
export const kid = (x, name) => { if (!x) return null; for (const c of x.k) if (typeof c !== 'string' && c.n === name) return c; return null; };
export const attr = (x, name) => (x ? x.a[name] ?? null : null);
// all strings below an element, in order
export function textOf(x) { let s = ''; const walk = (y) => { for (const c of y.k) if (typeof c === 'string') s += c; else walk(c); }; if (x) walk(x); return s; }
// the first descendant (depth first) with this name
export function find(x, name) {
  if (!x) return null;
  const todo = [];
  for (let i = x.k.length - 1; i >= 0; i--) if (typeof x.k[i] !== 'string') todo.push(x.k[i]);
  while (todo.length) {
    const y = todo.pop();
    if (y.n === name) return y;
    for (let i = y.k.length - 1; i >= 0; i--) if (typeof y.k[i] !== 'string') todo.push(y.k[i]);
  }
  return null;
}
// Markup compatibility (ECMA-376 Part 3, 7.5-7.7, 9.3): every mc:AlternateContent is replaced by the children of its
// mc:Fallback, or, when it has none, of its first mc:Choice. Done once over the whole tree, without recursion.
// Returns how many were replaced.
export function resolveAlternates(root) {
  let n = 0;
  const todo = [root];
  while (todo.length) {
    const y = todo.pop();
    let changed = false;
    const out = [];
    for (const c of y.k) {
      if (typeof c !== 'string' && c.n === 'mc:AlternateContent') {
        const pick = kid(c, 'mc:Fallback') || kid(c, 'mc:Choice');
        n++; changed = true;
        if (pick) for (const g of pick.k) out.push(g);
      } else out.push(c);
    }
    if (changed) { y.k = out; todo.push(y); continue; } // the picked children may hold alternates themselves
    for (const c of y.k) if (typeof c !== 'string') todo.push(c);
  }
  return n;
}
