// A small streaming XML tokenizer for the parts of a SpreadsheetML package. It is fed text in pieces and calls
// handler.open(name, attrs, empty), handler.close(name) and handler.text(text). Names are local names (the prefix
// is dropped); attributes keep their names as written. It does not read DTDs: a document type declaration is an
// error, so no entity other than the five predefined ones and character references is ever expanded. Depth,
// tag length, attribute count and text length are limited.

import { ReadError } from './zip.js';

export const XML_LIMITS = { depth: 256, tag: 1 << 16, attrs: 512, text: 1 << 24 };

const NAMED = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const ENTITY = /&(#[xX][0-9A-Fa-f]{1,8}|#[0-9]{1,10}|[A-Za-z][A-Za-z0-9]*);?/g;

const entity = (m, e) => {
  if (m[m.length - 1] !== ';') throw new ReadError('damaged', 'XML: & without ;');
  if (e[0] === '#') {
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    if (!(n > 0 && n <= 0x10ffff) || (n >= 0xd800 && n <= 0xdfff)) return '�';
    return String.fromCodePoint(n);
  }
  const v = NAMED[e];
  if (v === undefined) throw new ReadError('damaged', `XML: unknown entity &${e};`);
  return v;
};
// What s.replace(ENTITY, entity) gives, with the pieces joined every 8,192: replace with a function kept every piece
// until the end (about 180 bytes for each reference: 530 MiB for a text of 3,000,000 references, 2026-12-09)
export function decodeEntities(s) {
  if (s.indexOf('&') < 0) return s;
  const out = [], part = [];
  let last = 0, m;
  ENTITY.lastIndex = 0;
  while ((m = ENTITY.exec(s))) {
    part.push(s.slice(last, m.index), entity(m[0], m[1]));
    last = ENTITY.lastIndex;
    if (part.length >= 8192) { out.push(part.join('')); part.length = 0; }
  }
  part.push(s.slice(last));
  out.push(part.join(''));
  return out.length === 1 ? out[0] : out.join('');
}

// one attribute, tried only where the next one has to start (y: at lastIndex, after the white space): the same pattern
// searched forward (g) looked from each character of a long name with no = to the end of the tag, the square of the
// tag's length (64 KiB at most: seconds for one tag)
const ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const localName = (q) => { const i = q.indexOf(':'); return i < 0 ? q : q.slice(i + 1); };

export function parseAttrs(body, limits) {
  const a = {};
  if (!body) return a;
  let m, n = 0, last = 0;
  for (;;) {
    // an attribute cannot start on white space, so the next one found forward is the one at the first other character
    // or a later one, and a later one leaves that character between them: 'bad attribute' either way (below or after
    // the loop, where the rest is not white space or '/')
    let p = last;
    while (p < body.length && /\s/.test(body[p])) p++;
    ATTR.lastIndex = p;
    if (!(m = ATTR.exec(body))) break;
    last = ATTR.lastIndex;
    if (++n > limits.attrs) throw new ReadError('too-big', 'XML: too many attributes');
    let v = m[2] !== undefined ? m[2] : m[3];
    if (v.indexOf('<') >= 0) throw new ReadError('damaged', 'XML: < in an attribute');
    v = decodeEntities(v.replace(/[\t\n\r]/g, ' '));
    a[m[1]] = v;
  }
  const rest = body.slice(last).trim();
  if (rest && rest !== '/') throw new ReadError('damaged', 'XML: bad attribute');
  return a;
}

export class XmlTokenizer {
  constructor(handler, limits = XML_LIMITS) {
    this.h = handler; this.limits = limits;
    this.buf = ''; this.stack = []; this.started = false; this.done = false; this.cr = false;
  }

  feed(str) {
    // end-of-line handling (XML 1.0, 2.11): CR LF and a lone CR are read as LF; a CR at the end of a piece waits
    // for the next piece
    if (this.cr) { str = '\r' + str; this.cr = false; }
    if (str.indexOf('\r') >= 0) {
      if (str.charCodeAt(str.length - 1) === 13) { this.cr = true; str = str.slice(0, -1); }
      str = str.replace(/\r\n?/g, '\n');
    }
    let buf = this.buf ? this.buf + str : str;
    const h = this.h, L = this.limits;
    let pos = 0;
    for (;;) {
      const lt = buf.indexOf('<', pos);
      if (lt < 0) {
        // text up to the end of what we have; keep it until the next tag so entities are not split
        if (buf.length - pos > L.text) throw new ReadError('too-big', 'XML: text too long');
        break;
      }
      if (lt > pos) {
        if (this.stack.length) h.text(decodeEntities(buf.slice(pos, lt)));
        else if (buf.slice(pos, lt).trim()) throw new ReadError('damaged', 'XML: text outside the root element');
      }
      pos = lt;
      const c1 = buf.charCodeAt(lt + 1);
      if (c1 !== c1) break; // need more input
      if (c1 === 0x3f) { // <? ... ?>
        const e = buf.indexOf('?>', lt + 2);
        if (e < 0) { if (buf.length - lt > L.tag) throw new ReadError('damaged', 'XML: unclosed <?'); break; }
        pos = e + 2; continue;
      }
      if (c1 === 0x21) { // <!
        if (buf.length - lt < 9) break;
        if (buf.startsWith('<!--', lt)) {
          const e = buf.indexOf('-->', lt + 4);
          if (e < 0) { if (buf.length - lt > L.text) throw new ReadError('too-big', 'XML: comment too long'); break; }
          pos = e + 3; continue;
        }
        if (buf.startsWith('<![CDATA[', lt)) {
          const e = buf.indexOf(']]>', lt + 9);
          if (e < 0) { if (buf.length - lt > L.text) throw new ReadError('too-big', 'XML: CDATA too long'); break; }
          if (!this.stack.length) throw new ReadError('damaged', 'XML: CDATA outside the root element');
          h.text(buf.slice(lt + 9, e));
          pos = e + 3; continue;
        }
        if (/^<!DOCTYPE/i.test(buf.slice(lt, lt + 9))) throw new ReadError('damaged', 'XML: document type declarations are not read');
        throw new ReadError('damaged', 'XML: unknown <! construct');
      }
      // a tag: find the > that is not inside a quoted attribute value
      let e = lt + 1, q = 0;
      for (;;) {
        e = buf.indexOf('>', e);
        if (e < 0) break;
        // count quotes since the last checked point to see whether this > is inside a value
        q = 0;
        let inQ = 0;
        for (let i = lt + 1; i < e; i++) {
          const c = buf.charCodeAt(i);
          if (inQ) { if (c === inQ) inQ = 0; } else if (c === 34 || c === 39) inQ = c;
        }
        if (!inQ) break;
        e++;
      }
      if (e < 0) { if (buf.length - lt > L.tag) throw new ReadError('damaged', 'XML: tag too long or not closed'); break; }
      if (e - lt > L.tag) throw new ReadError('damaged', 'XML: tag too long');
      if (c1 === 0x2f) { // </name>
        const name = buf.slice(lt + 2, e).trim();
        const top = this.stack.pop();
        if (top !== name) throw new ReadError('damaged', `XML: </${name}> does not close <${top}>`);
        h.close(localName(name));
        if (!this.stack.length) this.done = true;
        pos = e + 1; continue;
      }
      let inner = buf.slice(lt + 1, e);
      const empty = inner.charCodeAt(inner.length - 1) === 0x2f;
      if (empty) inner = inner.slice(0, -1);
      let sp = 0;
      while (sp < inner.length) { const c = inner.charCodeAt(sp); if (c === 32 || c === 9 || c === 10 || c === 13) break; sp++; }
      const qname = inner.slice(0, sp);
      if (!qname || /[<&"'=]/.test(qname)) throw new ReadError('damaged', 'XML: bad element name');
      if (this.done) throw new ReadError('damaged', 'XML: content after the root element');
      const attrs = parseAttrs(inner.slice(sp), L);
      if (!empty) {
        if (this.stack.length >= L.depth) throw new ReadError('too-big', 'XML: nested too deep');
        this.stack.push(qname);
      }
      this.started = true;
      h.open(localName(qname), attrs, empty);
      if (empty) { h.close(localName(qname)); if (!this.stack.length) this.done = true; }
      pos = e + 1;
      if (this.h.stop) { this.buf = ''; return; }
    }
    this.buf = pos < buf.length ? buf.slice(pos) : '';
  }

  end() {
    if (this.cr) { this.cr = false; this.feed('\n'); }
    if (this.buf.trim()) {
      if (this.stack.length) throw new ReadError('damaged', 'XML: cut off');
      if (this.buf.indexOf('<') >= 0 || this.buf.trim()) throw new ReadError('damaged', 'XML: trailing content');
    }
    if (this.stack.length) throw new ReadError('damaged', `XML: <${this.stack[this.stack.length - 1]}> not closed`);
    if (!this.started) throw new ReadError('damaged', 'XML: no root element');
  }
}

// Bytes to text: UTF-8 unless a UTF-16 byte order mark says otherwise (XML 1.0 appendix F).
export function textDecoderFor(head) {
  if (head[0] === 0xff && head[1] === 0xfe) return new TextDecoder('utf-16le');
  if (head[0] === 0xfe && head[1] === 0xff) return new TextDecoder('utf-16be');
  if (head[0] === 0x3c && head[1] === 0 && head[2] === 0x3f && head[3] === 0) return new TextDecoder('utf-16le');
  if (head[0] === 0 && head[1] === 0x3c && head[2] === 0 && head[3] === 0x3f) return new TextDecoder('utf-16be');
  return new TextDecoder('utf-8');
}

// Parse a whole part held in memory.
export function parseXml(bytes, handler, limits = XML_LIMITS) {
  const dec = textDecoderFor(bytes);
  const t = new XmlTokenizer(handler, limits);
  const step = 1 << 22;
  for (let o = 0; o < bytes.length; o += step) {
    t.feed(dec.decode(bytes.subarray(o, Math.min(bytes.length, o + step)), { stream: true }));
    if (handler.stop) return;
  }
  t.feed(dec.decode());
  if (handler.stop) return;
  t.end();
}

// _xHHHH_ escapes of ST_Xstring (ECMA-376 Part 1, 22.9.2.19).
export const unescapeX = (s) => (s.indexOf('_x') < 0 ? s : s.replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16))));
