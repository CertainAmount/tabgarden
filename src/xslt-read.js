// XML + XSLT Viewer: reading the chosen files before anything is transformed. No DOM and no XML parser here (the
// files are only scanned as text), so Node runs the same code in tests/xslt-read.mjs, and a file built to stall a
// parser (entity expansion, deep nesting) never reaches the page's own parser: the XML itself is parsed only by
// libxml2 inside the worker (src/xslt-worker.js), which can be stopped.
//
// What is read here:
//   - the text of each file (byte order mark, else the XML declaration's encoding, else UTF-8)
//   - its prolog: the xml-stylesheet processing instructions, the DOCTYPE, and the root element's name, namespaces
//     and attributes (enough to tell a stylesheet from a document)
//   - in a stylesheet: its XSLT version and what it loads (xsl:import, xsl:include, document('literal'))
//   - which chosen file each reference means: by the file name at the end of the reference, whatever folder or
//     address is in front of it (the browser only gives us names), exact case first
// Nothing here fetches anything; a reference to a web address is only reported, so the person can download that
// file and add it.

export const XSL_NS = 'http://www.w3.org/1999/XSL/Transform';
export const XHTML_NS = 'http://www.w3.org/1999/xhtml';
export const MAX_BYTES = 64 * 1048576; // one file
export const MAX_TOTAL = 128 * 1048576; // all chosen files together
export const MAX_FILES = 50;
export const TIME_LIMIT = 20000; // ms a transformation may run in the worker before it is stopped
export const BASE = 'https://files.invalid/'; // where the worker pretends the chosen files are (never requested)

export class XsltError extends Error {
  constructor(code, info = {}) { super(code); this.name = 'XsltError'; this.code = code; this.info = info; }
}

const LABELS = { utf8: 'utf-8', 'utf-8': 'utf-8', 'utf-16': 'utf-16le' };
// The text of a file. Throws XsltError: 'empty', 'big', 'encoding' (label unknown to this browser), 'bytes' (bytes
// that are not valid in the encoding the file names; the first offset in info.at).
export function decodeXml(bytes, name = '') {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!b.length) throw new XsltError('empty', { file: name });
  if (b.length > MAX_BYTES) throw new XsltError('big', { file: name, size: b.length });
  let label = null, bom = 0;
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) { label = 'utf-8'; bom = 3; }
  else if (b[0] === 0xfe && b[1] === 0xff) { label = 'utf-16be'; bom = 2; }
  else if (b[0] === 0xff && b[1] === 0xfe) { label = 'utf-16le'; bom = 2; }
  else if (b[0] === 0x00 && b[1] === 0x3c && b[2] === 0x00 && b[3] === 0x3f) label = 'utf-16be'; // "<?" without a mark (XML 1.0 appendix F)
  else if (b[0] === 0x3c && b[1] === 0x00 && b[2] === 0x3f && b[3] === 0x00) label = 'utf-16le';
  let declared = null;
  if (!label) {
    // the declaration is ASCII, so a one-byte decoding finds it
    let head = ''; for (let i = 0; i < Math.min(b.length, 512); i++) head += String.fromCharCode(b[i]);
    declared = /^<\?xml\s[^>]*?encoding\s*=\s*(["'])([A-Za-z][A-Za-z0-9._-]*)\1/.exec(head)?.[2] || null;
    label = declared ? (LABELS[declared.toLowerCase()] || declared) : 'utf-8';
  }
  let dec;
  try { dec = new TextDecoder(label, { fatal: true, ignoreBOM: true }); } catch { throw new XsltError('encoding', { file: name, label: declared || label }); }
  let text;
  try { text = dec.decode(bom ? b.subarray(bom) : b); }
  catch {
    // where the first bad byte is, for the sentence (a lenient decode up to each point would be slow on big files)
    let at = 0;
    if (label === 'utf-8') at = firstBadUtf8(b);
    throw new XsltError('bytes', { file: name, label: declared || label, at });
  }
  return { text, encoding: dec.encoding, declared, bom: bom > 0 };
}
function firstBadUtf8(b) {
  for (let i = 0; i < b.length;) {
    const c = b[i];
    const n = c < 0x80 ? 1 : c >= 0xc2 && c <= 0xdf ? 2 : c >= 0xe0 && c <= 0xef ? 3 : c >= 0xf0 && c <= 0xf4 ? 4 : 0;
    if (!n) return i;
    for (let k = 1; k < n; k++) if ((b[i + k] & 0xc0) !== 0x80) return i;
    i += n;
  }
  return 0;
}

const NAME = '[A-Za-z_:\\u00c0-\\uffff][-A-Za-z0-9_.:\\u00b7\\u00c0-\\uffff]*';
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const unescapeXml = (s) => s.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
});
// attributes of a start tag's inside ('a="1" b=\'2\''): [[name, value]] in order; values unescaped
// One pass, no regular expression: the file decides these strings, and a pattern that retries from every position
// takes time that grows with the square of a long run without '=' (tests/xslt-read.mjs times hostile inputs).
const WS = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const NAME_START = { test: (c) => { const x = c.charCodeAt(0); return (x >= 65 && x <= 90) || (x >= 97 && x <= 122) || x === 95 || x === 58 || x >= 0xc0; } };
const NAME_CHAR = { test: (c) => { const x = c.charCodeAt(0); return (x >= 65 && x <= 90) || (x >= 97 && x <= 122) || (x >= 48 && x <= 57) || x === 95 || x === 58 || x === 45 || x === 46 || x === 0xb7 || x >= 0xc0; } };
export function attrsOf(s) {
  return attrSpans(s).map((a) => [a.name, unescapeXml(a.value)]);
}
// [{ name, value (as written), at (index of the value in s) }]
function attrSpans(s) {
  const out = [];
  let i = 0;
  const n = s.length;
  while (i < n) {
    if (!NAME_START.test(s[i])) { i++; continue; }
    const a = i; i++;
    while (i < n && NAME_CHAR.test(s[i])) i++;
    const name = s.slice(a, i);
    let j = i; while (j < n && WS(s[j])) j++;
    if (s[j] !== '=') { i = j; continue; }
    j++; while (j < n && WS(s[j])) j++;
    const q = s[j];
    if (q !== '"' && q !== "'") { i = j; continue; }
    const e = s.indexOf(q, j + 1);
    if (e < 0) break; // an unclosed value ends the attributes (a later quote is never searched for again)
    out.push({ name, value: s.slice(j + 1, e), at: j + 1 });
    i = e + 1;
  }
  return out;
}
// end of a construct that starts at i: the index after `close`, skipping quoted strings when quoted is set
function skipTo(t, i, close) { const j = t.indexOf(close, i); return j < 0 ? t.length : j + close.length; }
function skipTag(t, i) { // i at '<' of a start tag: index after its '>'
  for (let q = null; i < t.length; i++) { const c = t[i]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') return i + 1; }
  return t.length;
}
function skipDoctype(t, i) { // i at '<!DOCTYPE': index after it, with the internal subset (which may hold '>' in quotes, comments, PIs)
  let depth = 0;
  for (i += 9; i < t.length; i++) {
    const c = t[i];
    if (c === '"' || c === "'") { const j = t.indexOf(c, i + 1); i = j < 0 ? t.length : j; }
    else if (t.startsWith('<!--', i)) i = skipTo(t, i + 4, '-->') - 1;
    else if (t.startsWith('<?', i)) i = skipTo(t, i + 2, '?>') - 1;
    else if (c === '[') depth++;
    else if (c === ']') depth--;
    else if (c === '>' && depth <= 0) return i + 1;
  }
  return t.length;
}

// The prolog of an XML text: { pis: [{ href, type, alternate, media, title, charset, raw }], doctype: null |
// { system, public, subset, entities, externalEntities }, root: null | { name, prefix, local, attrs: [[n, v]],
// ns: { prefix: uri } ('' = default), at } }. Stops at the root element; never reads past its start tag.
export function prolog(t) {
  const pis = []; let doctype = null, root = null;
  let i = t.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < t.length) {
    const c = t[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { i++; continue; }
    if (c !== '<') break; // text before the root: not well-formed; the worker's parser says where
    if (t.startsWith('<?', i)) {
      const end = skipTo(t, i + 2, '?>');
      const body = t.slice(i + 2, end - 2);
      const m = /^([^\s?]+)\s*([\s\S]{0,4096})/.exec(body);
      if (m && m[1] === 'xml-stylesheet' && pis.length < 100) { // the first 100 are read; browsers use the first that fits
        const a = Object.fromEntries(attrsOf(m[2].slice(0, 4096))); // pseudo-attributes of an xml-stylesheet instruction are short
        pis.push({ href: a.href ?? '', type: (a.type || '').trim().toLowerCase(), alternate: a.alternate === 'yes', media: a.media || '', title: a.title || '', charset: a.charset || '', raw: body });
      }
      i = end; continue;
    }
    if (t.startsWith('<!--', i)) { i = skipTo(t, i + 4, '-->'); continue; }
    if (t.startsWith('<!DOCTYPE', i)) {
      const end = skipDoctype(t, i);
      const s = t.slice(i, end);
      const open = s.indexOf('['), close = s.lastIndexOf(']');
      const head = open >= 0 ? s.slice(0, open) : s;
      const subset = open >= 0 && close > open ? s.slice(open + 1, close) : '';
      const ext = /\b(SYSTEM|PUBLIC)\s+(["'])([^"']*)\2(?:\s+(["'])([^"']*)\4)?/.exec(head);
      const ents = [...subset.matchAll(/<!ENTITY\s+(%\s+)?([^\s<>]+)\s+(SYSTEM|PUBLIC)?/g)]; // [^\s<>]: a name never runs into the next declaration
      doctype = { system: ext ? (ext[1] === 'SYSTEM' ? ext[3] : ext[5] || '') : '', public: ext && ext[1] === 'PUBLIC' ? ext[3] : '', subset: subset.length,
        entities: ents.length, externalEntities: ents.filter((m) => m[3]).length };
      i = end; continue;
    }
    const m = new RegExp(`^<(${NAME})`).exec(t.slice(i, i + 1024));
    if (m) {
      const end = skipTag(t, i);
      const attrs = attrsOf(t.slice(i + m[0].length, Math.min(end - 1, i + 65536))); // the root's namespaces and version; a longer start tag is read up to 64 KiB
      const ns = {};
      for (const [n, v] of attrs) { if (n === 'xmlns') ns[''] = v; else if (n.startsWith('xmlns:')) ns[n.slice(6)] = v; }
      const k = m[1].indexOf(':');
      root = { name: m[1], prefix: k > 0 ? m[1].slice(0, k) : '', local: k > 0 ? m[1].slice(k + 1) : m[1], attrs, ns, at: i };
    }
    break;
  }
  return { pis, doctype, root };
}

// What a file is: { kind: 'stylesheet', version, simplified } for XSLT (an xsl:stylesheet or xsl:transform root, or a
// literal result element with xsl:version), else { kind: 'xml' }; { kind: 'none' } when no root element was found.
export function kindOf(p) {
  const r = p.root;
  if (!r) return { kind: 'none' };
  const nsOf = (prefix) => r.ns[prefix];
  if (nsOf(r.prefix) === XSL_NS && (r.local === 'stylesheet' || r.local === 'transform')) {
    const v = r.attrs.find(([n]) => n === 'version');
    return { kind: 'stylesheet', version: v ? v[1].trim() : '', simplified: false };
  }
  for (const [n, v] of r.attrs) {
    const k = n.indexOf(':');
    if (k > 0 && n.slice(k + 1) === 'version' && r.ns[n.slice(0, k)] === XSL_NS) return { kind: 'stylesheet', version: v.trim(), simplified: true };
  }
  return { kind: 'xml' };
}
// XSLT 2.0 and later: the version number is 2 or more (XSLT 1.0 section 2.5 forward-compatible processing)
export const isLaterVersion = (v) => { const n = parseFloat(v); return Number.isFinite(n) && n >= 2; };

// the same length with comments and CDATA blanked, so offsets still point into the original text
// (one pass with indexOf; an unclosed comment or CDATA section hides the rest of the text)
const blank = (s) => s.replace(/[^\n]+/g, (m) => ' '.repeat(m.length));
function hide(t) {
  const parts = [];
  let i = 0;
  for (;;) {
    const c = t.indexOf('<!--', i), d = t.indexOf('<![CDATA[', i);
    const at = c < 0 ? d : d < 0 ? c : Math.min(c, d);
    if (at < 0) { parts.push(t.slice(i)); break; }
    const close = at === c ? '-->' : ']]>';
    const e = t.indexOf(close, at + 4);
    const end = e < 0 ? t.length : e + close.length;
    parts.push(t.slice(i, at), blank(t.slice(at, end)));
    i = end;
    if (e < 0) break;
  }
  return parts.join('');
}

// What a stylesheet loads: [{ how: 'import' | 'include' | 'document', href, at, len }] (at/len: the href value in the
// text, for rewriting). document() is found only with a literal string argument; document('') is the stylesheet
// itself and is left out. Elements are found by any prefix the text binds to the XSLT namespace.
const MAX_REFS = 10000; // imports and includes read from one stylesheet (and as many document() names); more are left unread
export function refsOf(t) {
  const h = hide(t);
  const prefixes = new Set();
  for (const m of h.matchAll(/\sxmlns(?::([^\s=]+))?\s*=\s*(["'])([^"']*)\2/g)) if (m[3] === XSL_NS) prefixes.add(m[1] || '');
  const out = [];
  // start tags: from each '<' to the next '>' (indexOf), so every character is looked at a bounded number of times
  let e = -1; // the next '>' after i, found again only when i has passed it
  for (let i = h.indexOf('<'); i >= 0 && out.length < MAX_REFS; ) {
    if (e <= i) e = h.indexOf('>', i + 1);
    if (e < 0) break;
    const next = h.indexOf('<', i + 1);
    if (next >= 0 && next < e) { i = next; continue; } // a '<' before the '>': this one was not a tag
    let k = i + 1;
    while (k < e && NAME_CHAR.test(h[k])) k++;
    const name = h.slice(i + 1, k), c = name.indexOf(':');
    const pre = c > 0 ? name.slice(0, c) : '', local = c > 0 ? name.slice(c + 1) : name;
    if (name && NAME_START.test(name[0]) && prefixes.has(pre) && (local === 'import' || local === 'include')) {
      const href = attrSpans(h.slice(k, e)).find((a) => a.name === 'href');
      if (href) out.push({ how: local, href: unescapeXml(href.value), at: k + href.at, len: href.value.length });
    }
    i = next;
    if (next < 0) break;
  }
  // document('literal'): the quote after "document(", then its closing quote within 2,048 characters
  for (let i = h.indexOf('document('); i >= 0 && out.length < 2 * MAX_REFS; i = h.indexOf('document(', i + 9)) {
    if (i > 0 && /[\w.-]/.test(h[i - 1])) continue;
    let j = i + 9; while (j < h.length && WS(h[j])) j++;
    const q = h[j] === '"' || h[j] === "'" ? h[j] : h.startsWith('&quot;', j) ? '&quot;' : h.startsWith('&apos;', j) ? '&apos;' : '';
    if (!q) continue;
    const from = j + q.length, end = h.indexOf(q, from);
    if (end < 0 || end - from > 2048 || end === from) continue;
    const v = h.slice(from, end);
    out.push({ how: 'document', href: unescapeXml(v), at: from, len: v.length });
  }
  return out.sort((a, b) => a.at - b.at);
}

// A reference as written: { remote: the address when it names a web or other non-file place, name: the file name at
// its end ('' for none), self: '#id' fragment of the same file }
// the text before a query or fragment: before the first ? or # that no line end follows (what s.replace(/[?#].*$/, '')
// leaves; the pattern looked from each ? and # of a line that does not end the text to the end of the line)
export function beforeQuery(s) {
  const from = Math.max(s.lastIndexOf('\n'), s.lastIndexOf('\r'), s.lastIndexOf('\u2028'), s.lastIndexOf('\u2029')) + 1;
  let k = s.indexOf('?', from); const h = s.indexOf('#', from);
  if (k < 0 || (h >= 0 && h < k)) k = h;
  return k < 0 ? s : s.slice(0, k);
}
export function refName(href) {
  const s = href.trim();
  if (s.startsWith('#')) return { self: s.slice(1), name: '', remote: '' };
  const noQuery = beforeQuery(s);
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(noQuery)?.[1]?.toLowerCase() || (noQuery.startsWith('//') ? 'http' : '');
  const last = noQuery.split(/[\\/]/).pop() || '';
  let name = last; try { name = decodeURIComponent(last); } catch { /* as written */ }
  return { self: '', name, remote: scheme && scheme !== 'file' ? s : '' };
}
// the chosen file a reference means, or null: same name, else the same name in another case
export function matchFile(href, names) {
  const { name } = refName(href);
  if (!name) return null;
  if (names.includes(name)) return name;
  const lower = name.toLowerCase();
  return names.find((n) => n.toLowerCase() === lower) || null;
}

// The stylesheet a document asks for: the first xml-stylesheet instruction of an XSLT type that is not an
// alternate (as browsers did); CSS ones are listed apart. { pi, css: [href] }
const XSL_TYPES = ['text/xsl', 'application/xslt+xml', 'text/xml', 'application/xml'];
export function askedSheet(p) {
  const css = p.pis.filter((x) => x.type === 'text/css').map((x) => x.href);
  const pi = p.pis.find((x) => XSL_TYPES.includes(x.type) && !x.alternate && x.href) || null;
  return { pi, css };
}

// Everything a run needs, from the chosen files ([{ name, text, info: prolog, kind }]), the document's name and the
// stylesheet choice ('auto' = what the document asks for, or a file name, or '' = none):
// { sheet: name | '#id' | null, why: 'asked' | 'only' | 'chosen' | 'none' | 'missing' | 'remote' | 'css',
//   asked: href or '', version, later, texts: { name: text with references rewritten to chosen names },
//   missing: [{ href, from, how }], remote: [{ href, from, how }] }
export function plan(files, docName, choice = 'auto') {
  const names = files.map((f) => f.name);
  const byName = new Map(files.map((f) => [f.name, f]));
  const doc = byName.get(docName);
  const sheets = files.filter((f) => f.kind.kind === 'stylesheet');
  const out = { sheet: null, why: 'none', asked: '', css: [], version: '', later: false, texts: {}, missing: [], remote: [] };
  const { pi, css } = askedSheet(doc.info);
  out.css = css;
  if (choice === 'auto') {
    if (pi) {
      out.asked = pi.href;
      const r = refName(pi.href);
      if (r.self) { out.sheet = '#' + r.self; out.why = 'asked'; }
      else {
        const m = matchFile(pi.href, names);
        if (m && m !== docName) { out.sheet = m; out.why = 'asked'; }
        else { out.why = r.remote ? 'remote' : 'missing'; }
      }
    } else if (sheets.length === 1 && sheets[0].name !== docName) { out.sheet = sheets[0].name; out.why = 'only'; }
    else if (css.length) out.why = 'css';
  } else if (choice) { out.sheet = choice; out.why = 'chosen'; }
  // every chosen file goes to the worker (document() may read any of them); the references in stylesheets are
  // rewritten to the chosen file's name, so libxslt finds it whatever folder or address was written
  const seen = new Set();
  const walk = (name, depth) => {
    if (seen.has(name) || depth > 64) return; seen.add(name);
    const f = byName.get(name);
    if (!f || f.kind.kind !== 'stylesheet' && name !== docName) return;
    const pieces = []; let last = 0; // the text with references rewritten, joined once (not copied per reference)
    for (const ref of refsOf(f.text)) {
      const r = refName(ref.href);
      if (r.self || (ref.how === 'document' && !r.name)) continue;
      const m = matchFile(ref.href, names);
      if (!m) { (r.remote ? out.remote : out.missing).push({ href: ref.href, from: name, how: ref.how }); continue; }
      const enc = encodeURIComponent(m).replace(/'/g, '%27');
      pieces.push(f.text.slice(last, ref.at), enc); last = ref.at + ref.len;
      if (ref.how !== 'document') walk(m, depth + 1);
    }
    pieces.push(f.text.slice(last));
    out.texts[name] = pieces.join('');
  };
  if (out.sheet && !out.sheet.startsWith('#')) {
    const s = byName.get(out.sheet);
    if (!s) { out.why = 'missing'; out.sheet = null; }
    else {
      out.version = s.kind.version || '';
      out.later = isLaterVersion(out.version);
      walk(out.sheet, 0);
    }
  } else if (out.sheet) walk(docName, 0); // an embedded stylesheet: its references are in the document
  for (const f of files) if (!(f.name in out.texts)) out.texts[f.name] = f.text;
  return out;
}

// The stylesheet the worker runs to read a document as a tree (no stylesheet, or "Show as a tree"): every node
// becomes an element of a small fixed vocabulary, so the page parses only that (no DOCTYPE, no entities) and builds
// the tree from it with textContent. e: element (n name), s: namespace declared here (n prefix, v URI), a: attribute,
// x: text, c: comment, p: processing instruction, d: the document type name (when there is one).
export const TREE_SHEET = `<xsl:stylesheet version="1.0" xmlns:xsl="${XSL_NS}">
<xsl:output method="xml" encoding="UTF-8" indent="no"/>
<xsl:template match="/"><t><xsl:apply-templates select="node()"/></t></xsl:template>
<xsl:template match="*"><e n="{name()}"><xsl:for-each select="namespace::*[name() != 'xml']"><xsl:variable name="p" select="name()"/><xsl:variable name="u" select="string(.)"/><xsl:if test="not(../parent::*/namespace::*[name() = $p and string(.) = $u])"><s n="{$p}" v="{$u}"/></xsl:if></xsl:for-each><xsl:for-each select="@*"><a n="{name()}" v="{.}"/></xsl:for-each><xsl:apply-templates select="node()"/></e></xsl:template>
<xsl:template match="text()"><xsl:if test="normalize-space(.) != ''"><x><xsl:value-of select="."/></x></xsl:if></xsl:template>
<xsl:template match="comment()"><c><xsl:value-of select="."/></c></xsl:template>
<xsl:template match="processing-instruction()"><p n="{name()}"><xsl:value-of select="."/></p></xsl:template>
</xsl:stylesheet>`;

// The stylesheet that copies out an embedded stylesheet (<?xml-stylesheet href="#id"?>): the element whose id or
// xml:id is the fragment, as XML. Its id is passed as a parameter, never written into the text.
export const EMBEDDED_SHEET = `<xsl:stylesheet version="1.0" xmlns:xsl="${XSL_NS}">
<xsl:output method="xml" encoding="UTF-8" indent="no" omit-xml-declaration="yes"/>
<xsl:param name="id"/>
<xsl:template match="/"><xsl:copy-of select="(//*[@id = $id or @xml:id = $id])[1]"/></xsl:template>
</xsl:stylesheet>`;

// The result kind for the page: 'html' (shown in the sandboxed frame), 'xhtml' (XML whose root is XHTML html, shown
// the same way), 'xml' (other XML, shown as text), 'text'
export function resultKind(mime, content) {
  if (mime === 'text/html') return 'html';
  if (mime === 'text/plain') return 'text';
  const p = prolog(content);
  if (p.root && p.root.local.toLowerCase() === 'html' && (p.root.ns[p.root.prefix] === XHTML_NS)) return 'xhtml';
  return 'xml';
}
// the DOCTYPE at the start of an HTML result, as written (the frame copies it, so the document is drawn in the same
// mode, standards or quirks, as the browser would have); '' when there is none
export function leadingDoctype(html) {
  const m = /^\s*(<!DOCTYPE\s[^>]*>)/i.exec(html);
  return m ? m[1] : '';
}
// the result's <title> text, for the saved copy (safeHtml drops the title element)
// (the first <title> only, its end found with indexOf, at most 1,000 characters kept: linear in the result's length)
export function titleOf(html) {
  const lower = html.slice(0, 1 << 20).toLowerCase(); // a title is in the head, near the start
  const a = lower.search(/<title[\s>]/);
  if (a < 0) return '';
  const b = lower.indexOf('>', a);
  const e = lower.indexOf('</title', b);
  if (b < 0 || e < 0) return '';
  return unescapeXml(html.slice(b + 1, Math.min(e, b + 1 + 1000)).replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}
// libxml2 / libxslt messages from the worker's log, for the person: the lines that say what went wrong, with the
// line number (file names are the ones the person chose, not the worker's addresses)
export function readableLog(lines) {
  const out = [];
  for (const l of lines) {
    if (l.level === 'debug' || l.level === 'print') continue;
    for (const part of String(l.text).split('\n')) {
      const s = part.replace(/https:\/\/files\.invalid\/([^\s:]+)/g, (m, n) => { try { return decodeURIComponent(n); } catch { return n; } })
        .replace(/^xml:(\d+):/, 'document line $1:').replace(/^file xml line (\d+)/, 'document line $1').trim();
      if (s && !out.includes(s)) out.push(s);
    }
  }
  return out;
}
// safeHtml's output split for the frame (src/xslt-frame.js): the text of its <style> elements apart, and its style
// attributes renamed, so no inline style is parsed under the page's policy. safeHtml writes text and attribute values
// escaped (a quote as &quot;, < in CSS as \3c), so a tag or ' style="' found here is markup it wrote.
export function forFrame(html) {
  const css = [];
  const rest = html.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (m, t) => { css.push(t); return ''; }).replace(/(<[a-z][^>]*?\s)style="/gi, '$1data-tg-style="');
  return { html: rest, css };
}
