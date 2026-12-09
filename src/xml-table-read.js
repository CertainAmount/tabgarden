// XML to Excel: reads any XML file as a stream of pieces (never as one tree in memory) and lays out the elements that
// repeat as rows of a table, written as .xlsx or CSV. Written from the W3C texts, not from another reader:
// Extensible Markup Language (XML) 1.0, Fifth Edition (2.2 characters, 2.4 character data, 2.5 comments, 2.6
// processing instructions, 2.7 CDATA sections, 2.8 the prolog and the DOCTYPE, 2.10 white space handling, 2.11
// end-of-line handling, 3.1 start and end tags, 3.3.3 attribute-value normalization, 4.1 character and entity
// references, 4.2 entity declarations, 4.3.3 character encoding, 4.6 predefined entities, appendix F autodetection of
// the encoding) and Namespaces in XML 1.0 (3rd edition: 3 declaring namespaces, 4 qualified names, 6.2 scope).
// No DOM here: the worker (src/xml-table-worker.js) and the Node tests (tests/xml-to-excel.mjs) use the same code.
//
// The work is done in passes over the file, each reading it again in pieces of PIECE bytes:
//   scanXml(file)            the elements by path: how many of each, whether they repeat under one parent, how many
//                            values (text and attributes) each holds; the path picked for rows (pickRow)
//   flatten(file, plan)      the rows of one path, with the columns in the order they first appear (planTable), then
//                            the same again written into an .xlsx or a CSV (writeTable), with every value counted
// A value is one attribute (other than a namespace declaration) or one text node: the character data between two
// pieces of markup (tags, comments, processing instructions), with its CDATA sections and references, that holds a
// character other than white space (or any character inside xml:space="preserve").

import { xlsxText, csvFormula } from './safe-out.js';

export class XmlTableError extends Error { constructor(code, info = {}) { super(code); this.name = 'XmlTableError'; this.code = code; this.info = info; } }

export const PIECE = 4 * 1048576; // bytes read at a time
// characters of a piece between two progress calls: the reader says how far it is inside a piece, so the count on the
// page moves on during a piece that takes long (2026-12-09: a piece of elements nested 900 deep took about 21 s of the
// layout pass with one count for the whole piece; tests/xml-to-excel.mjs counts the bytes between two calls)
export const TICK = 1 << 18;
export const LIMITS = {
  bytes: 256 * 1048576,      // one file (a larger one is refused before it is read)
  depth: 1000,               // elements inside one another
  paths: 100000,             // different element paths in one file
  tag: 16 * 1048576,         // characters of one tag, comment, processing instruction or DOCTYPE
  attrs: 65536,              // attributes of one element
  value: 64 * 1048576,       // characters of one value
  entityChars: 16 * 1048576, // characters that entity references expand to, the whole file together
  columns: 65536,            // columns of a table (a CSV); an .xlsx has at most EXCEL.columns
  chars: 512 * 1048576,      // characters in the cells of a table together
  xlsxCells: 8000000,        // cells with a value in an .xlsx (the read-back reads up to this many)
};
export const EXCEL = { rows: 1048576, columns: 16384, cell: 32767 }; // Excel specifications and limits
export const PREVIEW = { rows: 50, columns: 50 };
export const OUTSIDE_LIST = 10; // paths of values outside the rows listed by name; the others are counted

const XML_NS = 'http://www.w3.org/XML/1998/namespace', XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
// characters XML 1.0 does not allow (2.2 Char); lone halves of a UTF-16 pair cannot come out of a fatal decoder
const NOT_CHAR = /[\x00-\x08\x0B\x0C\x0E-\x1F￾￿]/;
// a name (2.3 Name, the ASCII part strict, other letters as the production's ranges allow)
const NAME_START = 'A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\uD800-\\uDBFF\\uDC00-\\uDFFF';
const NAME_CHAR = NAME_START + '\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040';
const NAME = new RegExp(`^[:${NAME_START}][:${NAME_CHAR}]*$`);
const NAME_AT = new RegExp(`[:${NAME_START}][:${NAME_CHAR}]*`, 'y');
const isWs = (c) => c === 32 || c === 9 || c === 10 || c === 13;
const NON_WS = /[^ \t\n\r]/;
const PREDEFINED = { lt: '<', gt: '>', amp: '&', apos: "'", quot: '"' };

// ---------- bytes to characters (4.3.3, appendix F) ----------
// The encoding from the first bytes: a byte order mark, then the XML declaration's encoding="…", else UTF-8.
// Returns { label, bom, utf16 } or throws (an encoding this browser does not know, or one that contradicts the bytes).
export function encodingOf(head) {
  const b = head;
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { label: 'utf-8', bom: 3 };
  if (b[0] === 0xff && b[1] === 0xfe) return { label: 'utf-16le', bom: 2, utf16: true };
  if (b[0] === 0xfe && b[1] === 0xff) return { label: 'utf-16be', bom: 2, utf16: true };
  if (b[0] === 0x3c && b[1] === 0x00 && b[2] === 0x3f && b[3] === 0x00) return { label: 'utf-16le', bom: 0, utf16: true };
  if (b[0] === 0x00 && b[1] === 0x3c && b[2] === 0x00 && b[3] === 0x3f) return { label: 'utf-16be', bom: 0, utf16: true };
  if (b[0] === 0x00 && b[1] === 0x00) throw new XmlTableError('encoding', { name: 'UCS-4' });
  // the declaration, read as ASCII (every encoding a declaration may name here writes it in ASCII)
  let s = '';
  for (let i = 0; i < Math.min(b.length, 512); i++) { const c = b[i]; if (c > 0x7e) break; s += String.fromCharCode(c); if (c === 0x3e) break; }
  const m = /^<\?xml\s[^>]*?\bencoding\s*=\s*(["'])([A-Za-z][A-Za-z0-9._-]*)\1/.exec(s);
  if (!m) return { label: 'utf-8', bom: 0 };
  const name = m[2], low = name.toLowerCase();
  if (/^utf-?16/.test(low)) throw new XmlTableError('encoding-mismatch', { name });
  if (/^(utf-?32|ucs-?4|ucs-?2|ebcdic|cp037|ibm037)/.test(low)) throw new XmlTableError('encoding', { name });
  if (low === 'iso-8859-1' || low === 'latin1' || low === 'iso_8859-1' || low === 'l1' || low === 'iso-ir-100') return { label: 'latin1', bom: 0, declared: name }; // (true ISO 8859-1: the browser's label is windows-1252)
  if (low === 'us-ascii' || low === 'ascii') return { label: 'ascii', bom: 0, declared: name };
  try { const d = new TextDecoder(low); return { label: d.encoding, bom: 0, declared: name }; } catch { throw new XmlTableError('encoding', { name }); }
}
// a decoder of pieces of bytes into characters: decode(bytes, last) -> string; throws XmlTableError('bad-bytes')
function decoderFor(enc) {
  if (enc.label === 'latin1' || enc.label === 'ascii') {
    const ascii = enc.label === 'ascii';
    return (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) { const part = b.subarray(i, i + 8192); if (ascii) for (const c of part) if (c > 0x7f) throw new XmlTableError('bad-bytes', { name: 'US-ASCII' }); s += String.fromCharCode.apply(null, part); } return s; };
  }
  const fatal = /^utf-(8|16le|16be)$/.test(enc.label);
  const d = new TextDecoder(enc.label, { fatal, ignoreBOM: true });
  return (b, last) => { try { return d.decode(b, { stream: !last }); } catch { throw new XmlTableError('bad-bytes', { name: enc.declared || enc.label.toUpperCase() }); } };
}

// ---------- the DOCTYPE's entities (2.8, 4.2) ----------
// Only general entities with a value in the internal subset are expanded, and only when their value holds no markup
// (no < after its own references are expanded): a "simple" entity. The others are kept as written (&name;) and counted.
function parseDoctype(text, counts) {
  const ents = new Map(); // name -> { value } | { external: true } | { unparsed: true }
  const open = text.indexOf('[');
  const head = open < 0 ? text : text.slice(0, open);
  if (/\b(SYSTEM|PUBLIC)\b/.test(head)) counts.externalDtd++;
  if (open < 0) return ents;
  const sub = text.slice(open + 1, text.lastIndexOf(']'));
  let i = 0;
  const n = sub.length;
  while (i < n) {
    const c = sub[i];
    if (c === '<') {
      if (sub.startsWith('<!--', i)) { const e = sub.indexOf('-->', i + 4); if (e < 0) throw new XmlTableError('doctype'); i = e + 3; continue; }
      if (sub.startsWith('<?', i)) { const e = sub.indexOf('?>', i + 2); if (e < 0) throw new XmlTableError('doctype'); i = e + 2; continue; }
      // a declaration: up to its >, quotes skipped
      let j = i + 2, q = 0;
      for (; j < n; j++) { const d = sub.charCodeAt(j); if (q) { if (d === q) q = 0; } else if (d === 34 || d === 39) q = d; else if (d === 62) break; }
      if (j >= n) throw new XmlTableError('doctype');
      const decl = sub.slice(i, j + 1);
      if (decl.startsWith('<!ENTITY')) entityDecl(decl, ents, counts);
      else if (decl.startsWith('<!ATTLIST')) counts.attlists++;
      i = j + 1; continue;
    }
    if (c === '%') { const e = sub.indexOf(';', i); if (e < 0) throw new XmlTableError('doctype'); counts.paramRefs++; i = e + 1; continue; }
    i++;
  }
  return ents;
}
function entityDecl(decl, ents, counts) {
  // the fixed head by a pattern, the rest by slicing: a lazy [\s\S]*? before \s*>$ took time in the square of a long
  // run of white space in the value (trimEnd takes the same white space as \s)
  const m = /^<!ENTITY\s+(%\s+)?([^\s%&;<>"']+)\s+/.exec(decl);
  if (!m || decl[decl.length - 1] !== '>') throw new XmlTableError('doctype');
  if (m[1]) { counts.paramEntities++; return; }
  const name = m[2], rest = decl.slice(m[0].length, -1).trimEnd();
  if (ents.has(name)) return; // the first declaration binds (4.2)
  const lit = /^(["'])([\s\S]*)\1$/.exec(rest);
  if (lit) {
    if (lit[2].includes('%')) { counts.paramRefs++; ents.set(name, { external: true }); return; } // (a parameter reference in a value: not read)
    // character references in the value are replaced when it is declared (4.5); entity references stay for later
    let v = lit[2].replace(/&#(x[0-9a-fA-F]+|[0-9]+);/g, (all, d) => { const cp = d[0] === 'x' ? parseInt(d.slice(1), 16) : parseInt(d, 10); return charOf(cp); });
    ents.set(name, { value: v });
    return;
  }
  ents.set(name, /\bNDATA\b/.test(rest) ? { unparsed: true } : { external: true });
}
const charOf = (cp) => {
  if (!(cp === 9 || cp === 10 || cp === 13 || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff))) throw new XmlTableError('bad-ref', { ref: cp.toString(16) });
  return String.fromCodePoint(cp);
};

// ---------- the reader of markup ----------
// new XmlReader(handler): write(text) as the decoded characters come, end() at the end. The handler gets
//   open(qname, uri, attrs)   attrs: [{ q, uri, v }] without the namespace declarations
//   close()
//   text(s)                   character data, already with its references and CDATA (a text node may come in pieces)
//   mark()                    a comment or a processing instruction (it ends a text node)
// counts: what was read that is not a value (namespace declarations, comments, …): the page says them.
export function newCounts() {
  return { elements: 0, comments: 0, pis: 0, cdata: 0, nsDecls: 0, refsExpanded: 0, keptUndefined: 0, keptExternal: 0, keptMarkup: 0, externalDtd: 0, paramEntities: 0, paramRefs: 0, attlists: 0 };
}
const T_TEXT = 0, T_LT = 1, T_START = 2, T_END = 3, T_COMMENT = 4, T_PI = 5, T_CDATA = 6, T_DOCTYPE = 7;
export class XmlReader {
  constructor(h, limits = LIMITS) {
    this.h = h; this.limits = limits; this.counts = newCounts();
    this.buf = ''; this.pos = 0; this.state = T_TEXT; this.parts = []; this.partLen = 0; this.quote = 0;
    this.depth = 0; this.rootSeen = false; this.rootDone = false; this.first = true; this.ents = new Map(); this.entChars = 0;
    this.ns = [{ map: new Map([['xml', XML_NS], ['xmlns', XMLNS_NS]]), parent: null }];
    this.names = []; // the open elements' qnames
    this.line = 1; this.linePos = 0; this.lineBuf = ''; this.cr = false; this.textAmp = '';
    this.bracket = 0; this.inSub = 0;
    this.onTick = null; this.from = 0; this.tickAt = Infinity; // onTick(characters of the last piece read, its length)
  }
  // the line of position p of the current buffer (counted forward only: linear over the file)
  lineAt(p) {
    if (this.lineBuf !== this.buf) { this.lineBuf = this.buf; this.linePos = 0; }
    let k = this.buf.indexOf('\n', this.linePos);
    while (k >= 0 && k < p) { this.line++; k = this.buf.indexOf('\n', k + 1); }
    this.linePos = Math.max(this.linePos, p);
    return this.line;
  }
  fail(code, info = {}) { throw new XmlTableError(code, { line: this.lineAt(this.pos), ...info }); }
  // characters in, end-of-line handling first (2.11: CR LF and CR alone become LF)
  write(s, last = false) {
    if (this.cr && s.charCodeAt(0) === 10) s = s.slice(1);
    this.cr = s.charCodeAt(s.length - 1) === 13;
    if (s.indexOf('\r') >= 0) s = s.replace(/\r\n?/g, '\n');
    if (this.first && s.length) { this.first = false; this.xmlDecl = /^<\?xml[ \t\n]/.test(s.slice(0, 6)); }
    // the line count moves with what is cut off the front of the buffer
    if (this.pos > 0) { this.lineAt(this.pos); this.buf = this.buf.slice(this.pos); this.pos = 0; this.linePos = 0; }
    const bad = s.search(NOT_CHAR);
    this.buf += s; this.lineBuf = this.buf;
    this.from = this.buf.length - s.length; this.tickAt = this.onTick ? this.from + TICK : Infinity;
    if (bad >= 0) { this.pos = this.buf.length - s.length + bad; this.fail('bad-char', { char: s.charCodeAt(bad) }); }
    this.run(last);
  }
  end() {
    this.write('', true);
    if (this.state !== T_TEXT || this.textAmp) this.fail('cut', { name: this.names[this.names.length - 1] || '' });
    if (this.depth > 0) this.fail('unclosed', { name: this.names[this.names.length - 1], depth: this.depth });
    if (!this.rootSeen) this.fail('no-root');
  }
  // the text of a token that may run over several pieces
  take(from, to) { if (to > from) { this.parts.push(this.buf.slice(from, to)); this.partLen += to - from; if (this.partLen > this.limits.tag) this.fail('tag', { limit: this.limits.tag }); } }
  token() { const s = this.parts.length === 1 ? this.parts[0] : this.parts.join(''); this.parts = []; this.partLen = 0; return s; }
  run(last) {
    const buf = this.buf, n = buf.length;
    let p = this.pos;
    for (;;) {
      this.pos = p;
      if (p >= this.tickAt) { this.tickAt = p + TICK; this.onTick(p - this.from, n - this.from); }
      if (this.state === T_TEXT) {
        let lt = buf.indexOf('<', p);
        const to = lt < 0 ? n : lt;
        if (to > p) {
          // a reference cut by the end of the piece waits for the next one
          let end = to;
          if (lt < 0 && !last) { const amp = buf.lastIndexOf('&', to - 1); if (amp >= p && buf.indexOf(';', amp) < 0) { if (to - amp > 1024) this.fail('bad-ref'); end = amp; } }
          if (end > p) this.chars(buf.slice(p, end), p);
          p = end;
        }
        if (lt < 0) { this.pos = p; return; }
        p = lt; this.state = T_LT;
      }
      if (this.state === T_LT) {
        if (n - p < 9 && !last && !this.decided(buf, p, n)) { this.pos = p; return; }
        const c = buf[p + 1];
        if (c === '/') { this.state = T_END; p += 2; }
        else if (c === '?') { this.state = T_PI; p += 2; }
        else if (c === '!') {
          if (buf.startsWith('<!--', p)) { this.state = T_COMMENT; p += 4; }
          else if (buf.startsWith('<![CDATA[', p)) { if (this.depth === 0) this.fail('text-outside'); this.state = T_CDATA; this.counts.cdata++; p += 9; }
          else if (buf.startsWith('<!DOCTYPE', p)) { if (this.rootSeen || this.doctypeSeen) this.fail('doctype'); this.doctypeSeen = true; this.state = T_DOCTYPE; this.bracket = 0; this.inSub = 0; this.quote = 0; p += 9; }
          else this.fail('markup');
        } else { this.state = T_START; this.quote = 0; p += 1; }
        if (p > n) { if (last) this.fail('cut'); }
        continue;
      }
      if (this.state === T_START) {
        // up to the > outside quotes; one regular expression from where it stopped (linear in the tag)
        let i = p, done = -1;
        while (i < n) {
          if (this.quote) { const q = buf.indexOf(this.quote, i); if (q < 0) { i = n; break; } i = q + 1; this.quote = ''; continue; }
          QTE.lastIndex = i; const m = QTE.exec(buf);
          if (!m) { i = n; break; }
          if (m[0] === '>') { done = m.index; break; }
          if (m[0] === '<') { this.pos = m.index; this.fail('lt-in-tag'); }
          this.quote = m[0]; i = m.index + 1;
        }
        if (done < 0) { this.take(p, n); p = n; this.pos = p; if (last) this.fail('cut'); return; }
        this.take(p, done); p = done + 1; this.pos = p; this.state = T_TEXT;
        this.startTag(this.token());
        continue;
      }
      if (this.state === T_END) {
        const gt = buf.indexOf('>', p);
        if (gt < 0) { this.take(p, n); this.pos = n; if (last) this.fail('cut'); return; }
        this.take(p, gt); p = gt + 1; this.pos = p; this.state = T_TEXT;
        this.endTag(this.token());
        continue;
      }
      if (this.state === T_COMMENT) {
        // "--" may only end a comment (2.5)
        const k = buf.indexOf('--', p);
        if (k < 0 || k + 2 >= n) {
          const keep = k >= 0 ? k : (buf.charCodeAt(n - 1) === 45 ? n - 1 : n);
          this.partLen += keep - p; if (this.partLen > this.limits.tag) this.fail('tag', { limit: this.limits.tag });
          p = keep; this.pos = p; if (last) this.fail('cut'); return;
        }
        if (buf[k + 2] !== '>') { this.pos = k; this.fail('comment'); }
        if (this.partLen + (k - p) > this.limits.tag) this.fail('tag', { limit: this.limits.tag });
        p = k + 3; this.partLen = 0; this.state = T_TEXT; this.counts.comments++; this.h.mark();
        continue;
      }
      if (this.state === T_PI) {
        const k = buf.indexOf('?>', p);
        if (k < 0) { const keep = buf.charCodeAt(n - 1) === 63 ? n - 1 : n; this.take(p, keep); p = keep; this.pos = p; if (last) this.fail('cut'); return; }
        this.take(p, k); p = k + 2; this.pos = p; this.state = T_TEXT;
        this.pi(this.token());
        continue;
      }
      if (this.state === T_CDATA) {
        const k = buf.indexOf(']]>', p);
        if (k < 0) {
          let keep = n; if (buf.charCodeAt(n - 1) === 93) keep = buf.charCodeAt(n - 2) === 93 ? n - 2 : n - 1;
          if (keep > p) this.raw(buf.slice(p, keep));
          p = keep; this.pos = p; if (last) this.fail('cut'); return;
        }
        if (k > p) this.raw(buf.slice(p, k));
        p = k + 3; this.state = T_TEXT;
        continue;
      }
      if (this.state === T_DOCTYPE) {
        // up to the > that ends it: outside quotes, outside the internal subset [ … ] and its comments
        let i = p, done = -1;
        for (; i < n; i++) {
          const d = buf.charCodeAt(i);
          if (this.quote) { if (d === this.quote) this.quote = 0; continue; }
          if (this.inSub === 2) { if (d === 45 && buf.startsWith('-->', i)) { this.inSub = 1; i += 2; } continue; }
          if (d === 34 || d === 39) { this.quote = d; continue; }
          if (d === 91) { this.inSub = 1; continue; }
          if (this.inSub === 1 && d === 60 && buf.startsWith('<!--', i)) { this.inSub = 2; i += 3; continue; }
          if (d === 93) { this.inSub = 0; continue; }
          if (d === 62 && !this.inSub) { done = i; break; }
        }
        if (done < 0) { this.take(p, n); p = n; this.pos = p; if (last) this.fail('cut'); return; }
        this.take(p, done); p = done + 1; this.pos = p; this.state = T_TEXT;
        this.ents = parseDoctype(this.token(), this.counts);
        continue;
      }
    }
  }
  // enough characters after < to know the kind of markup
  decided(buf, p, n) {
    const s = buf.slice(p, n);
    if (s.length < 2) return false;
    if (s[1] !== '!') return true;
    return !('<!--'.startsWith(s.slice(0, 4)) || '<![CDATA['.startsWith(s) || '<!DOCTYPE'.startsWith(s));
  }
  // character data of the text: references replaced (4.1, 4.4.2), "]]>" refused (2.4)
  chars(s, at) {
    // outside the root: any reference is refused, so no replace (/&[^;]*;/g took time in the square of a run of & with no ;)
    if (this.depth === 0) { if (s.indexOf('&') >= 0 || NON_WS.test(s)) { this.pos = at; this.fail('text-outside'); } return; }
    if (s.indexOf(']]>') >= 0) { this.pos = at + s.indexOf(']]>'); this.fail('cdata-end'); }
    if (s.indexOf('&') < 0) { this.h.text(s); return; }
    this.h.text(this.refs(s, false, at));
  }
  raw(s) { this.h.text(s); }
  // the references of a text or an attribute value replaced; attr: white space becomes a space (3.3.3)
  refs(s, attr, at = this.pos) {
    let out = '', i = 0;
    for (;;) {
      const a = s.indexOf('&', i);
      if (a < 0) { out += s.slice(i); break; }
      out += s.slice(i, a);
      const e = s.indexOf(';', a);
      if (e < 0) { this.pos = at; this.fail('bad-ref'); }
      const r = s.slice(a + 1, e);
      if (r[0] === '#') {
        const cp = r[1] === 'x' ? (/^x[0-9a-fA-F]+$/.test(r.slice(1)) ? parseInt(r.slice(2), 16) : NaN) : (/^[0-9]+$/.test(r.slice(1)) ? parseInt(r.slice(1), 10) : NaN);
        if (!Number.isFinite(cp)) { this.pos = at; this.fail('bad-ref', { ref: r }); }
        try { out += charOf(cp); } catch (x) { this.pos = at; throw new XmlTableError('bad-ref', { line: this.lineAt(at), ref: r }); }
      } else {
        if (!NAME.test(r)) { this.pos = at; this.fail('bad-ref', { ref: r }); }
        out += this.entity(r, attr, at);
      }
      i = e + 1;
    }
    return out;
  }
  // a named reference: predefined, a simple internal entity (expanded), or kept as written and counted by kind
  entity(name, attr, at) {
    if (PREDEFINED[name]) return PREDEFINED[name];
    const e = this.ents.get(name);
    if (!e) { this.counts.keptUndefined++; return '&' + name + ';'; }
    if (e.external || e.unparsed) { this.counts.keptExternal++; return '&' + name + ';'; }
    const x = this.expand(name, new Set(), at);
    if (x === null) { this.counts.keptMarkup++; return '&' + name + ';'; }
    this.counts.refsExpanded++;
    this.entChars += x.length;
    if (this.entChars > this.limits.entityChars) { this.pos = at; this.fail('entities', { limit: this.limits.entityChars }); }
    return attr ? x.replace(/[\t\n\r]/g, ' ') : x;
  }
  // the replacement text of an internal entity with its own references expanded, or null when it holds markup (a <
  // in its value) or refers to an entity that is not simple (4.4.5); its size is checked as it is built
  expand(name, seen, at) {
    const e = this.ents.get(name);
    if (!e || e.external || e.unparsed) return null;
    if (e.done !== undefined) return e.done;
    if (seen.has(name)) { this.pos = at; this.fail('entity-loop', { name }); }
    const v = e.value;
    if (v.indexOf('<') >= 0) { e.done = null; return null; }
    seen.add(name);
    const parts = [];
    let i = 0, len = 0;
    for (;;) {
      const a = v.indexOf('&', i);
      if (a < 0) { parts.push(v.slice(i)); len += v.length - i; break; }
      parts.push(v.slice(i, a)); len += a - i;
      const s = v.indexOf(';', a);
      if (s < 0) { seen.delete(name); e.done = null; return null; }
      const r = v.slice(a + 1, s);
      let x;
      if (PREDEFINED[r]) x = PREDEFINED[r];
      else if (r[0] === '#') { const cp = r[1] === 'x' ? parseInt(r.slice(2), 16) : parseInt(r.slice(1), 10); x = Number.isFinite(cp) ? charOf(cp) : null; }
      else x = this.expand(r, seen, at);
      if (x === null) { seen.delete(name); e.done = null; return null; }
      parts.push(x); len += x.length;
      if (len > this.limits.entityChars) { this.pos = at; this.fail('entities', { limit: this.limits.entityChars }); }
      i = s + 1;
    }
    seen.delete(name);
    e.done = parts.join('');
    return e.done;
  }
  pi(t) {
    const m = /^([^ \t\n]+)([ \t\n][\s\S]*)?$/.exec(t);
    if (!m || !NAME.test(m[1])) this.fail('markup');
    if (m[1].toLowerCase() === 'xml') {
      // the XML declaration: only at the very start (2.8)
      if (this.declSeen || this.counts.elements || this.counts.comments || this.counts.pis || !this.xmlDecl || this.doctypeSeen) this.fail('markup');
      this.declSeen = true;
      const v = /\bversion\s*=\s*(["'])([^"']*)\1/.exec(m[2] || '');
      if (!v) this.fail('markup');
      if (!/^1\.[0-9]+$/.test(v[2])) this.fail('version', { version: v[2] });
      if (v[2] !== '1.0') this.counts.version = v[2];
      return;
    }
    this.counts.pis++; this.h.mark();
  }
  startTag(t) {
    if (this.rootDone) this.fail('two-roots');
    let empty = false;
    if (t.charCodeAt(t.length - 1) === 47) { empty = true; t = t.slice(0, -1); }
    NAME_AT.lastIndex = 0;
    const nm = NAME_AT.exec(t);
    if (!nm) this.fail('markup');
    const q = nm[0];
    let i = q.length;
    const raw = [];
    const n = t.length;
    for (;;) {
      const i0 = i;
      while (i < n && isWs(t.charCodeAt(i))) i++;
      if (i >= n) break;
      if (i === i0) this.fail('markup');
      NAME_AT.lastIndex = i;
      const an = NAME_AT.exec(t);
      if (!an) this.fail('markup');
      i += an[0].length;
      while (i < n && isWs(t.charCodeAt(i))) i++;
      if (t[i] !== '=') this.fail('markup');
      i++;
      while (i < n && isWs(t.charCodeAt(i))) i++;
      const qc = t[i];
      if (qc !== '"' && qc !== "'") this.fail('markup');
      const e = t.indexOf(qc, i + 1);
      if (e < 0) this.fail('markup');
      raw.push([an[0], t.slice(i + 1, e)]);
      if (raw.length > this.limits.attrs) this.fail('attrs', { limit: this.limits.attrs });
      i = e + 1;
    }
    // attribute values: references replaced, white space to spaces (3.3.3); a name twice is not allowed (3.1)
    const seen = new Set(), scope = { map: null, parent: this.ns[this.ns.length - 1] };
    const vals = [];
    for (const [an, rv] of raw) {
      if (seen.has(an)) this.fail('attr-twice', { name: an });
      seen.add(an);
      if (rv.indexOf('<') >= 0) this.fail('lt-in-tag');
      // white space written in the value becomes a space first; what references give is put in after (3.3.3)
      let v = /[\t\n]/.test(rv) ? rv.replace(/[\t\n]/g, ' ') : rv;
      if (v.indexOf('&') >= 0) v = this.refs(v, true);
      if (an === 'xmlns' || an.startsWith('xmlns:')) {
        const pfx = an === 'xmlns' ? '' : an.slice(6);
        if (pfx === 'xmlns' || (pfx === 'xml' && v !== XML_NS) || (pfx !== 'xml' && v === XML_NS) || v === XMLNS_NS || (pfx && !v)) this.fail('namespace', { name: an });
        if (!scope.map) scope.map = new Map();
        scope.map.set(pfx, v); this.counts.nsDecls++;
        continue;
      }
      vals.push([an, v]);
    }
    if (scope.map) this.ns.push(scope);
    const lookup = (p) => { for (let s = this.ns[this.ns.length - 1]; s; s = s.parent) if (s.map && s.map.has(p)) return s.map.get(p); return undefined; };
    const pref = (qn, attr) => {
      const c = qn.indexOf(':');
      if (c < 0) return attr ? '' : (lookup('') || '');
      const p = qn.slice(0, c);
      if (c === 0 || c === qn.length - 1 || qn.indexOf(':', c + 1) >= 0) this.fail('namespace', { name: qn });
      const u = lookup(p);
      if (u === undefined) this.fail('unbound', { name: qn });
      return u;
    };
    const uri = pref(q, false);
    const attrs = vals.map(([an, v]) => ({ q: an, uri: pref(an, true), v }));
    if (this.depth === 0) this.rootSeen = true;
    this.depth++; this.counts.elements++;
    if (this.depth > this.limits.depth) this.fail('deep', { limit: this.limits.depth });
    this.names.push(q); this.nsPushed = this.nsPushed || []; this.nsPushed.push(!!scope.map);
    this.h.open(q, uri, attrs);
    if (empty) this.close(q);
  }
  endTag(t) {
    let e = t.length; while (e > 0 && isWs(t.charCodeAt(e - 1))) e--;
    const q = t.slice(0, e);
    const want = this.names[this.names.length - 1];
    if (want === undefined) this.fail('stray-end', { name: q });
    if (q !== want) this.fail('mismatch', { name: q, want });
    this.close(q);
  }
  close() {
    this.names.pop();
    if (this.nsPushed.pop()) this.ns.pop();
    this.depth--;
    if (this.depth === 0) this.rootDone = true;
    this.h.close();
  }
}
const QTE = /[>"'<]/g;

// ---------- reading a file in pieces ----------
// read(file, handler, onBytes(done, total)) -> the reader's counts and the encoding
export async function read(file, h, onBytes = () => {}, limits = LIMITS) {
  const total = file.size;
  if (!total) throw new XmlTableError('empty');
  if (total > limits.bytes) throw new XmlTableError('big', { limit: limits.bytes });
  const head = new Uint8Array(await file.slice(0, Math.min(total, 512)).arrayBuffer());
  if (head[0] === 0x50 && head[1] === 0x4b) throw new XmlTableError('zip');
  const enc = encodingOf(head);
  const decode = decoderFor(enc);
  const r = new XmlReader(h, limits);
  let at = 0, to = 0;
  // inside a piece: its bytes in step with its characters read (counted at least every TICK characters)
  r.onTick = (done, chars) => { if (chars > 0) onBytes(at + Math.floor(((to - at) * done) / chars), total); };
  for (; at < total; at = to) {
    to = Math.min(total, at + PIECE);
    let b = new Uint8Array(await file.slice(at, to).arrayBuffer());
    if (at === 0 && enc.bom) b = b.subarray(enc.bom);
    const last = to >= total;
    r.write(decode(b, last), false);
    onBytes(to, total);
  }
  r.end();
  return { counts: r.counts, encoding: enc.declared || (enc.label === 'utf-8' ? 'UTF-8' : enc.label.toUpperCase()), bom: !!enc.bom };
}

// ---------- pass 1: the element paths ----------
// Each path is a node of a tree: /catalog/book is the node "book" under "catalog". Per node: the elements counted,
// the values inside them (all depths), whether one parent held two or more of it (it repeats), where it first came.
export class Paths {
  constructor() { this.parent = [-1]; this.name = ['']; this.kids = [new Map()]; this.count = [0]; this.values = [0]; this.repeats = [false]; this.depth = [0]; }
  child(p, q, limits = LIMITS) {
    let id = this.kids[p].get(q);
    if (id !== undefined) return id;
    id = this.parent.length;
    if (id > limits.paths) throw new XmlTableError('paths', { limit: limits.paths });
    this.parent.push(p); this.name.push(q); this.kids.push(new Map()); this.count.push(0); this.values.push(0); this.repeats.push(false); this.depth.push(this.depth[p] + 1);
    this.kids[p].set(q, id);
    return id;
  }
  path(id) { const s = []; for (let k = id; k > 0; k = this.parent[k]) s.push(this.name[k]); return '/' + s.reverse().join('/'); }
}

// values of one text node: none when white space only (unless xml:space="preserve")
export async function scanXml(file, onBytes, limits = LIMITS) {
  const paths = new Paths();
  const stack = []; // { id, at (values before it), kids: Map(path id -> count), preserve }
  let values = 0, texts = 0, attrs = 0, run = false, runLen = 0;
  const top = () => stack[stack.length - 1];
  const endRun = () => {
    if (run) { values++; texts++; }
    run = false; runLen = 0;
  };
  const h = {
    open(q, uri, as) {
      endRun();
      const p = stack.length ? top() : null;
      const id = paths.child(p ? p.id : 0, q, limits);
      paths.count[id]++;
      if (p) { const c = (p.kids.get(id) || 0) + 1; p.kids.set(id, c); if (c === 2) paths.repeats[id] = true; }
      let preserve = p ? p.preserve : false;
      for (const a of as) if (a.q === 'xml:space') preserve = a.v === 'preserve' ? true : a.v === 'default' ? false : preserve;
      const at = values;
      values += as.length; attrs += as.length;
      stack.push({ id, at, kids: new Map(), preserve });
    },
    close() {
      endRun();
      const e = stack.pop();
      paths.values[e.id] += values - e.at;
    },
    text(s) {
      runLen += s.length;
      if (runLen > limits.value) throw new XmlTableError('value', { limit: limits.value });
      if (!run && (top().preserve ? s.length > 0 : NON_WS.test(s))) run = true;
    },
    mark() { endRun(); },
  };
  const r = await read(file, h, onBytes, limits);
  return { paths, values, texts, attrs, counts: r.counts, encoding: r.encoding, bom: r.bom };
}

// The candidates for rows: the paths that repeat under one parent, best first. Best: the most values inside its
// elements taken together (their count times the values each holds); the same number: the one nearer the top, then
// the one that came first. A file where nothing repeats: the root element, one row.
export function candidates(paths) {
  const out = [];
  for (let id = 1; id < paths.parent.length; id++) if (paths.repeats[id]) out.push(id);
  out.sort((a, b) => paths.values[b] - paths.values[a] || paths.depth[a] - paths.depth[b] || a - b);
  return out;
}
export function pickRow(paths) {
  const c = candidates(paths);
  if (c.length && paths.values[c[0]] > 0) return { id: c[0], repeats: true };
  if (c.length) return { id: c[0], repeats: true };
  return { id: 1, repeats: false };
}

// ---------- typing a cell of the .xlsx ----------
// A value becomes a number cell only when Excel would show it back exactly as written: an optional minus, no leading
// zero, at most 15 digits in all, and no zero at the end of a decimal part (String(Number(s)) === s). Every other
// value is a text cell, as written. Of those, the kinds a spreadsheet would change if it read them as typed in are
// counted: a leading zero (0123), 16 digits or more, an exponent (1E5), a date or time form (2026-03-04, 3/4,
// 4.3.2026, 12:30), another number form (10.50, +5, -0).
const NUMBER = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;
const LEADING_ZERO = /^[+-]?0[0-9]+(?:\.[0-9]*)?$/;
const LONG_DIGITS = /^[+-]?[0-9]{16,}$/;
const EXPONENT = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)[eE][+-]?[0-9]+$/;
const DATE_FORM = /^(?:[0-9]{1,4}[-/][0-9]{1,2}(?:[-/][0-9]{1,4})?|[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{2,4})(?:[ T][0-9]{1,2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]+)?)?)?$|^[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?$/;
// white space (2.3: space, tab, CR, LF) off both ends, by index: the pattern /[ \t\n\r]+$/ took time in the square of
// a long run of white space inside a value
export function trimXml(s) {
  const ws = (c) => c === 32 || c === 9 || c === 10 || c === 13;
  let a = 0, b = s.length;
  while (a < b && ws(s.charCodeAt(a))) a++;
  while (b > a && ws(s.charCodeAt(b - 1))) b--;
  return a === 0 && b === s.length ? s : s.slice(a, b);
}
const NUMBER_FORM = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/;
export const KINDS = ['number', 'zero', 'long', 'exponent', 'date', 'form', 'text'];
export function cellKind(s) {
  if (s.length > 40) return 'text';
  if (NUMBER.test(s) && s.replace(/[-.]/g, '').length <= 15 && String(Number(s)) === s) return 'number';
  if (LEADING_ZERO.test(s)) return 'zero';
  if (LONG_DIGITS.test(s)) return 'long';
  if (EXPONENT.test(s)) return 'exponent';
  if (DATE_FORM.test(s)) return 'date';
  if (NUMBER_FORM.test(s)) return 'form';
  return 'text';
}

// ---------- pass 2: rows and columns ----------
// plan: { row (path id), repeat: 'columns' | 'join', ancestors (bool) }. Column names (relative to the row element):
//   @a          an attribute of the row element         #text   the row element's own text
//   b           the text of a child b                    b.@x    an attribute of b
//   b.c         the text of a grandchild                 b[2]    the second b of one row (when one row has two or more)
//   /a/@x       with ancestors: an attribute of an element above the rows (its path)
// A qname that stands for a second namespace name at the same place gets ~2 (~3 …) at its end.
// Text nodes of one element are joined by a space (each with the white space at its ends taken off), or as they are
// inside xml:space="preserve"; with repeat 'join', the values of repeated elements share one cell, one per line.
// The names and keys of the steps are not made again for each element (2026-12-09: making them as text for each
// element took time in step with its depth: about 2.7 s of processor time a MB, nested 900 deep). Each element finds
// its shape (its steps' names from the row element) and its key in a tree from its parent's in one step: a shape is
// made once per different shape (and shapes with the same text, a name may hold a dot, share their counts as before),
// a key only when a value is put under it (then once), with the columns of its text and attributes kept on it.
export class Flattener {
  constructor(paths, plan, limits = LIMITS) {
    this.paths = paths; this.plan = plan; this.limits = limits;
    this.rowId = plan.row; this.join = plan.repeat === 'join'; this.anc = !!plan.ancestors;
    this.stack = []; this.inRow = -1; // stack index of the row element
    this.cols = new Map(); this.colList = []; // key -> index, in the order they first come
    this.shapes = new Map(); // shape text -> { uris: Map(qname -> [uris]) (for ~2), max: Map(name -> most under one parent in a row) }
    this.shapeRoot = { str: '', kids: new Map(), info: this.infoOf('') };
    this.keyRoot = { str: '', kids: null, text: undefined, attrs: null, up: null, step: '', name: '', pinfo: null, disp: '' };
    this.colOf = []; // column index -> { n: its key node, an: attribute name or null } (for names())
    this.ancs = []; // the open elements above the row with attributes, outermost first
    this.rows = 0; this.placed = 0; this.values = 0; this.outside = new Map(); // path id -> values outside the rows
    this.cells = 0; this.chars = 0; this.joined = 0; this.nsSplit = new Map(); // qname -> uris
    this.row = null; this.serial = 0; this.run = null;
    this.onRow = null; // (cells: Map key -> string) when a row is complete
  }
  infoOf(str) { let i = this.shapes.get(str); if (!i) this.shapes.set(str, (i = { uris: new Map(), max: new Map() })); return i; }
  // the shape of a child named name (with ~n) of the shape node `parent`
  shapeOf(parent, name) {
    let n = parent.kids.get(name);
    if (!n) { const str = parent.str ? parent.str + '.' + name : name; n = { str, kids: new Map(), info: this.infoOf(str) }; parent.kids.set(name, n); }
    return n;
  }
  // the key of a step: its qname, with ~n when that qname is a second namespace at the same place (info: the shape's)
  stepName(info, q, uri) {
    let list = info.uris.get(q);
    if (!list) { info.uris.set(q, [uri]); return q; }
    let i = list.indexOf(uri);
    if (i < 0) {
      i = list.push(uri) - 1;
      let u = this.nsSplit.get(q); if (!u) this.nsSplit.set(q, (u = new Set())); u.add(list[0]); u.add(uri);
    }
    return i === 0 ? q : `${q}~${i + 1}`;
  }
  // the key node of an element of a row (made with those of its parents that have none yet)
  keyNode(e) {
    if (e.kn) return e.kn;
    const chain = [];
    let x = e; while (!x.kn) { chain.push(x); x = x.kp; }
    let n = x.kn;
    for (let i = chain.length - 1; i >= 0; i--) {
      const c = chain[i];
      if (!n.kids) n.kids = new Map();
      let k = n.kids.get(c.step);
      if (!k) { k = { str: n.str ? n.str + '.' + c.step : c.step, kids: null, text: undefined, attrs: null, up: n, step: c.step, name: c.name, pinfo: c.kp.shape.info, disp: null }; n.kids.set(c.step, k); }
      c.kn = n = k;
    }
    return n;
  }
  textCol(e) {
    const n = this.keyNode(e);
    if (n.text === undefined) { n.text = this.key(n.str === '' ? '#text' : n.str); if (!this.colOf[n.text]) this.colOf[n.text] = { n, an: null }; }
    return n.text;
  }
  attrCol(e, an) {
    const n = this.keyNode(e);
    if (!n.attrs) n.attrs = new Map();
    let i = n.attrs.get(an);
    if (i === undefined) { i = this.key(n.str === '' ? '@' + an : n.str + '.@' + an); n.attrs.set(an, i); if (!this.colOf[i]) this.colOf[i] = { n, an }; }
    return i;
  }
  key(k) {
    let i = this.cols.get(k);
    if (i === undefined) {
      i = this.colList.length;
      if (i >= this.limits.columns) throw new XmlTableError('columns', { limit: this.limits.columns });
      this.cols.set(k, i); this.colList.push(k);
    }
    return i;
  }
  // a value into its cell (i: its column): a second text node of the same element after a space ('' inside
  // xml:space="preserve"), a value of another element (repeats sharing a cell) on a new line
  put(i, v, owner, glue = ' ') {
    const cell = this.row.get(i);
    let add = 0;
    if (cell === undefined) { this.row.set(i, { v, owner }); this.cells++; }
    else { const g = cell.owner === owner ? glue : '\n'; cell.v += g + v; add = g.length; if (cell.owner !== owner) this.joined++; cell.owner = owner; }
    this.chars += v.length + add;
    if (this.chars > this.limits.chars) throw new XmlTableError('chars', { limit: this.limits.chars });
    this.placed++;
  }
  endRun() {
    const r = this.run;
    if (!r) return;
    this.run = null;
    const e = this.stack[this.stack.length - 1];
    const s = r.join('');
    if (!(e.preserve ? s.length > 0 : NON_WS.test(s))) return;
    this.values++;
    if (this.inRow < 0) { this.outside.set(e.id, (this.outside.get(e.id) || 0) + 1); return; }
    const v = e.preserve ? s : trimXml(s);
    this.put(this.textCol(e), v, e.serial, e.preserve ? '' : ' ');
  }
  open(q, uri, as) {
    this.endRun();
    const p = this.stack.length ? this.stack[this.stack.length - 1] : null;
    const id = this.paths.kids[p ? p.id : 0].get(q);
    if (id === undefined) throw new XmlTableError('changed');
    let preserve = p ? p.preserve : false;
    for (const a of as) if (a.q === 'xml:space') preserve = a.v === 'preserve' ? true : a.v === 'default' ? false : preserve;
    const e = { id, q, preserve, serial: ++this.serial, shape: null, kids: null, rows: 0, attrs: as, kp: null, name: '', step: '', kn: null, ancCols: null };
    this.stack.push(e);
    if (this.inRow < 0 && id === this.rowId) {
      // a new row: ancestors' attributes first (with that choice), then its own
      this.inRow = this.stack.length - 1; this.row = new Map(); e.kn = this.keyRoot; e.shape = this.shapeRoot; e.kids = new Map();
      if (p) p.rows++;
      if (this.anc) for (const a of this.ancs) this.putAncestors(a);
      for (const x of as) { this.values++; this.put(this.attrCol(e, this.stepName(e.shape.info, '@' + x.q, x.uri).slice(1)), x.v, e.serial); }
      return;
    }
    if (this.inRow < 0) { if (as.length) this.ancs.push(e); return; }
    // inside a row: the step's number among its parent's children of the same name
    const name = this.stepName(p.shape.info, q, uri);
    const c = (p.kids.get(name) || 0) + 1; p.kids.set(name, c);
    if (c > (p.shape.info.max.get(name) || 0)) p.shape.info.max.set(name, c);
    e.shape = this.shapeOf(p.shape, name);
    e.kp = p; e.name = name; e.step = this.join ? name : `${name}[${c}]`;
    e.kids = new Map();
    for (const x of as) { this.values++; this.put(this.attrCol(e, this.stepName(e.shape.info, '@' + x.q, x.uri).slice(1)), x.v, e.serial); }
  }
  // the attributes of an element above the rows, into the row (their columns found once for each such element)
  putAncestors(a) {
    if (!a.ancCols) { const at = this.paths.path(a.id) + '/@'; a.ancCols = a.attrs.map((x) => this.key(at + x.q)); }
    a.attrs.forEach((x, j) => { this.put(a.ancCols[j], x.v, -a.serial); this.placed--; }); // (counted once, when its element ends with rows under it)
  }
  close() {
    this.endRun();
    const e = this.stack.pop();
    if (this.inRow === this.stack.length) {
      this.inRow = -1; this.rows++;
      const row = this.row; this.row = null;
      if (this.onRow) this.onRow(row);
      return;
    }
    if (this.inRow < 0) {
      // rows under it count for the element above (whether an element has rows under it: its attributes below)
      if (e.rows && this.stack.length) this.stack[this.stack.length - 1].rows += e.rows;
      // attributes of an element outside the rows: in the table once when ancestors are put in and rows are under it
      if (e.attrs.length) {
        this.ancs.pop();
        this.values += e.attrs.length;
        if (this.anc && e.rows > 0) this.placed += e.attrs.length;
        else this.outside.set(e.id, (this.outside.get(e.id) || 0) + e.attrs.length);
      }
    }
  }
  text(s) { (this.run || (this.run = [])).push(s); }
  mark() { this.endRun(); }
  // the column names as the table shows them: [1] taken off a step that is never more than one in a row (from the key
  // nodes, each named once: reading the steps again from each key's text took time in its depth times the depth)
  names() {
    if (this.join) return this.colList.slice();
    return this.colList.map((k, i) => {
      if (k[0] === '/' || k === '#text' || k[0] === '@') return k;
      const c = this.colOf[i], d = this.shown(c.n);
      return c.an === null ? d : d + '.@' + c.an;
    });
  }
  shown(n) {
    const chain = [];
    for (let x = n; x.disp === null; x = x.up) chain.push(x);
    for (let j = chain.length - 1; j >= 0; j--) {
      const x = chain[j], max = x.pinfo.max.get(x.name) || 1, st = max > 1 ? x.step : x.name;
      x.disp = x.up.disp ? x.up.disp + '.' + st : st;
    }
    return n.disp;
  }
}

// plan a table: the columns and counts, the kinds of the cells, the first rows; plan: as for Flattener. With a
// column for each repeat and more columns than LIMITS.columns or than Excel's 16,384, the repeats share a cell
// instead (switched: the page says it).
const newKinds = () => Object.fromEntries(KINDS.map((k) => [k, 0]));
async function onePlan(file, paths, plan, onBytes, limits) {
  const f = new Flattener(paths, plan, limits);
  const preview = [], kinds = newKinds();
  let long = 0;
  f.onRow = (row) => {
    if (preview.length < PREVIEW.rows) preview.push(row);
    for (const c of row.values()) { if (c.v === '') continue; kinds[cellKind(c.v)]++; if (c.v.length > EXCEL.cell) long++; }
  };
  await read(file, f, onBytes, limits);
  return { f, preview, kinds, long };
}
export async function planTable(file, paths, plan, onBytes, limits = LIMITS) {
  let r, switched = false;
  try { r = await onePlan(file, paths, plan, onBytes, limits); } catch (e) {
    if (!(e instanceof XmlTableError && e.code === 'columns' && plan.repeat !== 'join')) throw e;
    switched = true;
  }
  if (!switched && plan.repeat !== 'join' && r.f.colList.length > EXCEL.columns) switched = true;
  if (switched) r = await onePlan(file, paths, { ...plan, repeat: 'join' }, onBytes, limits);
  const { f, preview, kinds, long } = r;
  const names = f.names();
  return {
    repeat: f.join ? 'join' : 'columns', switched, keys: f.colList.slice(), names, rows: f.rows, values: f.values, placed: f.placed, cells: f.cells, chars: f.chars, joined: f.joined, long,
    outside: [...f.outside.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([id, n]) => ({ path: paths.path(id), n })),
    nsSplit: [...f.nsSplit.entries()].map(([q, u]) => ({ name: q, uris: [...u] })),
    preview: preview.map((row) => names.map((_, i) => (row.get(i) ? row.get(i).v : ''))),
    kinds,
  };
}
// what keeps a table from being an .xlsx: its rows with the header, its columns, its cells (null: it fits)
export function xlsxProblem(planned, limits = LIMITS) {
  if (planned.rows + 1 > EXCEL.rows) return { code: 'xlsx-rows', limit: EXCEL.rows };
  if (planned.names.length > EXCEL.columns) return { code: 'xlsx-columns', limit: EXCEL.columns };
  if (planned.cells > limits.xlsxCells) return { code: 'xlsx-cells', limit: limits.xlsxCells };
  return null;
}

// ---------- pass 3: writing ----------
// The CSV (RFC 4180: a field with the separator, a quote, CR or LF is put in quotes, a quote in it doubled; CRLF
// after each row): UTF-8 with or without a byte order mark; separator , ; or tab. A cell that starts like a formula is
// kept as written and counted (src/safe-out.js csvFormula).
export class CsvOut {
  constructor({ sep = ',', bom = true } = {}) {
    this.sep = sep; this.enc = new TextEncoder(); this.parts = bom ? [new Uint8Array([0xef, 0xbb, 0xbf])] : []; this.buf = ''; this.formulas = 0; this.size = this.parts.length ? 3 : 0;
    this.need = new RegExp(`[${sep === '\t' ? '\\t' : sep}"\\r\\n]`);
  }
  cell(s) { return this.need.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
  row(cells) {
    for (const v of cells) if (v && csvFormula(v)) this.formulas++;
    // a row of one empty cell is written "" (an empty line would be skipped by readers that skip empty lines)
    this.buf += (cells.length === 1 && cells[0] === '' ? '""' : cells.map((c) => this.cell(c)).join(this.sep)) + '\r\n';
    if (this.buf.length > 1 << 20) this.flush();
  }
  flush() { const b = this.enc.encode(this.buf); this.parts.push(b); this.size += b.length; this.buf = ''; }
  blob() { this.flush(); return new Blob(this.parts, { type: 'text/csv;charset=utf-8' }); }
}

// FNV-1a over the cells written, so the .xlsx read back can be compared with what was written: a cell is
// "column:value" with the value as text (a number cell as String(number), which is the text it was made from)
export const hashStep = (h, s) => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h; };

// write the table: book (a src/sms-sheet.js Workbook with its sheet begun, the header written) or csv (a CsvOut);
// plan as planned (its keys in their order: a column not among them means the file changed since). An .xlsx cell that
// would pass Excel's 32,767 characters is cut there and counted; number cells: cellKind.
export async function writeTable(file, paths, plan, planned, { book = null, csv = null, onBytes, onRows } = {}, limits = LIMITS) {
  const f = new Flattener(paths, { ...plan, repeat: planned.repeat }, limits);
  const width = planned.keys.length;
  const index = new Map(planned.keys.map((k, i) => [k, i]));
  const kinds = newKinds();
  let cut = 0, rows = 0, cells = 0, last = 0; // last: the last row with a value (rows with no value are not in a sheet read back)
  let hash = 2166136261 >>> 0;
  planned.names.forEach((n, i) => { hash = hashStep(hash, `1:${i}:${n}\u0001`); });
  if (csv) csv.row(planned.names);
  f.onRow = (row) => {
    const out = new Array(width).fill('');
    for (const [i, c] of row) {
      const at = index.get(f.colList[i]);
      if (at === undefined) throw new XmlTableError('changed');
      out[at] = c.v;
    }
    rows++;
    if (book) {
      const typed = out.map((s, i) => {
        if (s === '') return '';
        cells++;
        const kind = cellKind(s); kinds[kind]++;
        let v = s;
        if (kind === 'number') v = Number(s);
        else if (s.length > EXCEL.cell) { cut++; const c = s.charCodeAt(EXCEL.cell - 1); v = s.slice(0, c >= 0xd800 && c <= 0xdbff ? EXCEL.cell - 1 : EXCEL.cell); }
        hash = hashStep(hash, `${rows + 1}:${i}:${typeof v === 'number' ? String(v) : v}\u0001`);
        last = rows;
        return v;
      });
      book.row(typed);
    } else {
      for (const s of out) if (s !== '') { cells++; kinds[cellKind(s)]++; }
      csv.row(out);
    }
    if (onRows) onRows(rows);
  };
  await read(file, f, onBytes, limits);
  if (f.rows !== planned.rows || f.colList.length !== width) throw new XmlTableError('changed');
  return { rows, last, cells, cut, kinds, hash, placed: f.placed, values: f.values };
}

// the .xlsx read back (src/sheet-read, the reader of XLSX to CSV): its first sheet's last row with a value (rows
// below the header), columns, cells with a value and the same hash as writeTable made (each cell with its row
// number), to compare with what was written
export async function readBack(blob, sheetRead, onRows) {
  const doc = await sheetRead.open(blob);
  if (doc.error) return { error: doc.error };
  const it = sheetRead.rows(doc, 0);
  let rows = 0, seen = 0, cols = 0, cells = 0, hash = 2166136261 >>> 0;
  for await (const r of it) {
    seen++;
    r.cells.forEach((c, i) => {
      if (!c || c.v === null || c.v === undefined || c.v === '') return;
      if (r.row > 1) cells++;
      if (r.row > rows) rows = r.row;
      if (i + 1 > cols) cols = i + 1;
      hash = hashStep(hash, `${r.row}:${i}:${String(c.v)}\u0001`);
    });
    if (onRows && seen % 10000 === 0) onRows(r.row);
  }
  if (it.info.error) return { error: it.info.error.error || 'failed' };
  return { rows: Math.max(0, rows - 1), cols, cells, hash };
}

// the rows of the .xlsx sheet "About this table" (what the page said, for a file opened without the page): name of the
// file, scan (an 'open' answer), view (a 'plan' answer), T: the page's strings (xeAbout*; xeAboutOutside with {path})
export function aboutRows(name, scan, view, T) {
  const k = scan.counts, rows = [[T.xeAboutFile, name], [T.xeAboutRow, view.row.path], [T.xeAboutRows, view.rows], [T.xeAboutColumns, view.names.length], [T.xeAboutValues, view.values], [T.xeAboutPlaced, view.placed]];
  for (const x of view.outside.slice(0, 50)) rows.push([T.xeAboutOutside.replace('{path}', x.path), x.n]);
  if (view.long) rows.push([T.xeAboutCut, view.long]);
  for (const [key, label] of [['zero', 'xeAboutZero'], ['long', 'xeAboutLong'], ['exponent', 'xeAboutExponent'], ['date', 'xeAboutDate'], ['form', 'xeAboutForm']]) if (view.kinds[key]) rows.push([T[label], view.kinds[key]]);
  const kept = k.keptUndefined + k.keptExternal + k.keptMarkup;
  if (kept) rows.push([T.xeAboutKept, kept]);
  if (view.switched) rows.push([T.xeAboutSwitched, T.xeAboutYes]);
  return rows;
}

// the three passes with the page's first choices (the row picked, a column for each repeat) into a CSV: the whole way
// a file goes through this reader, in one call (tests/hostile.mjs gives it hostile files) -> the CSV as a Blob
export async function csvOf(file, limits = LIMITS) {
  const s = await scanXml(file, undefined, limits);
  const plan = { row: pickRow(s.paths).id, repeat: 'columns', ancestors: false };
  const v = await planTable(file, s.paths, plan, undefined, limits);
  const csv = new CsvOut();
  await writeTable(file, s.paths, plan, v, { csv }, limits);
  return csv.blob();
}

// ---------- the worker's jobs (src/xml-table-worker.js; the Node tests run them the same way) ----------
// new TableJobs({ fflate, sheetRead, Workbook }).run(job, tell) -> answer. Jobs:
//   { type: 'open', file }                          -> { scan } (the element paths, the row picked) or { error }
//   { type: 'plan', settings }                      -> { view } (columns, counts, first rows); settings: { row, repeat, ancestors }
//   { type: 'save', settings, out, sep, bom, about } -> { view, written, back, same, blob } (out: 'xlsx' | 'csv'; about:
//                                                     the rows of the .xlsx sheet "About this table"; back: the .xlsx read back)
// While a job runs, tell({ phase: 'read' | 'plan' | 'write' | 'check', done, total }) with bytes of the file (rows for
// check). The file stays here between jobs as a File: its bytes are read again in pieces for each pass.
export const CANDIDATES = 200; // paths offered for rows
export class TableJobs {
  constructor({ fflate, sheetRead, Workbook }) { this.fflate = fflate; this.sheetRead = sheetRead; this.Workbook = Workbook; this.file = null; this.scan = null; this.made = null; }
  async run(job, tell) {
    try {
      if (job.type === 'open') return await this.open(job, tell);
      if (!this.file) return { error: { code: 'no-file' } };
      if (job.type === 'plan') return { view: (await this.plan(job.settings || {}, tell)).view };
      if (job.type === 'save') return await this.save(job, tell);
      return { error: { code: 'job' } };
    } catch (e) {
      if (e instanceof XmlTableError) return { error: { ...e.info, code: e.code } };
      if (e instanceof RangeError) return { error: { code: 'memory' } };
      if (e && (e.name === 'NotReadableError' || e.name === 'NotFoundError')) return { error: { code: 'unreadable' } };
      return { error: { code: 'internal', detail: String(e && e.message).slice(0, 300) } };
    }
  }
  async open({ file }, tell) {
    this.file = null; this.scan = null; this.made = null;
    const s = await scanXml(file, (done, total) => tell({ phase: 'read', done, total }));
    this.file = file; this.scan = s;
    const p = s.paths, all = candidates(p), pick = pickRow(p);
    const list = all.slice(0, CANDIDATES).map((id) => ({ id, path: p.path(id), count: p.count[id], values: p.values[id] }));
    return { scan: { pick: { id: pick.id, path: p.path(pick.id), count: p.count[pick.id], repeats: pick.repeats }, candidates: list, more: Math.max(0, all.length - CANDIDATES), values: s.values, texts: s.texts, attrs: s.attrs, counts: s.counts, encoding: s.encoding, bom: s.bom, paths: p.parent.length - 1 } };
  }
  async plan(settings, tell) {
    const key = JSON.stringify([settings.row, settings.repeat, !!settings.ancestors]);
    if (this.made && this.made.key === key) return this.made;
    const p = this.scan.paths;
    if (!(settings.row >= 1 && settings.row < p.parent.length)) throw new XmlTableError('no-path');
    const v = await planTable(this.file, p, { row: settings.row, repeat: settings.repeat === 'join' ? 'join' : 'columns', ancestors: !!settings.ancestors }, (done, total) => tell({ phase: 'plan', done, total }));
    const view = { row: { id: settings.row, path: p.path(settings.row), count: p.count[settings.row] }, ...v, xlsx: xlsxProblem(v) };
    this.made = { key, view };
    return this.made;
  }
  async save(job, tell) {
    const v = (await this.plan(job.settings || {}, tell)).view;
    if (!v.placed) throw new XmlTableError('no-values'); // a table of empty cells only: no file is offered (the page says why)
    const s = { row: job.settings.row, ancestors: !!job.settings.ancestors };
    const onBytes = (done, total) => tell({ phase: 'write', done, total });
    if (job.out === 'xlsx') {
      if (v.xlsx) throw new XmlTableError(v.xlsx.code, { limit: v.xlsx.limit });
      const book = new this.Workbook(this.fflate, 'utc');
      book.sheet('Table', v.names);
      const w = await writeTable(this.file, this.scan.paths, s, v, { book, onBytes });
      book.sheet('About this table', ['What', 'Value']);
      for (const r of job.about || []) book.row(r);
      const blob = book.blob();
      const all = w.rows + 1;
      tell({ phase: 'check', done: 0, total: all });
      const back = await readBack(blob, this.sheetRead, (n) => tell({ phase: 'check', done: Math.min(n, all), total: all }));
      tell({ phase: 'check', done: all, total: all });
      const same = !back.error && back.rows === w.last && back.cols === v.names.length && back.cells === w.cells && back.hash === w.hash;
      return { view: v, written: { rows: w.rows, last: w.last, cols: v.names.length, cells: w.cells, cut: w.cut, kinds: w.kinds, placed: w.placed, values: w.values, formulas: 0 }, back, same, blob: same ? blob : null };
    }
    const csv = new CsvOut({ sep: job.sep === ';' ? ';' : job.sep === '\t' ? '\t' : ',', bom: job.bom !== false });
    const w = await writeTable(this.file, this.scan.paths, s, v, { csv, onBytes });
    return { view: v, written: { rows: w.rows, cols: v.names.length, cells: w.cells, cut: 0, kinds: w.kinds, placed: w.placed, values: w.values, formulas: csv.formulas }, same: true, blob: csv.blob() };
  }
}
