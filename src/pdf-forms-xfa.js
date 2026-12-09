// PDF Form Data to Excel: the filled-in values of an XFA form, read from its data (the datasets packet), for a PDF whose
// form is XFA only, and to compare with the AcroForm fields of a PDF that holds both. No DOM here: src/pdf-forms-read.js
// calls it (in the page's worker and in the Node tests).
//
// Where the data is (ISO 32000-1 12.7.8, Table 218 /XFA): the AcroForm's /XFA is one stream holding the whole XDP
// document, or an array [name stream name stream …] of its packets (preamble, template, datasets, …, postamble) whose
// streams, put together in order, are that document. Only the datasets packet is read: from an array, the streams named
// preamble, datasets and postamble, put together (so a namespace the preamble declares holds); from one stream, the
// root's start tag, its first child named datasets and the root's end tag, cut out of the document by a scan of its
// tags (the template and the other packets are passed over, not parsed). The XML is read by src/epub-xml.js (the five
// predefined entities and character references expanded, any other &name; kept as written, CDATA as text, comments
// and processing instructions skipped, namespaces resolved). The template is not read: no field type, no layout, no
// script, no binding rule; names are those of the data.
//
// What a value is (the data loading rules as PDF.js 4.10.38 applies them, src/core/xfa/xfa_object.js XmlObject
// [$isDataValue] and [$getDataValue], Apache License 2.0, read on 2026-12-09; the XFA 3.3 specification itself could
// not be read here, its address answered 403: [CHECK] against it). Below xfa:data, element by element:
//   xfa:dataNode="dataGroup"                    a group: no value of its own (an empty one gives nothing)
//   xfa:dataNode="dataValue"                    a value: all the text below it, child elements' text included
//   no element child (empty, text, CDATA)       a value: its text ('' for <a/>, so the field is there, empty)
//   first element child in the XHTML namespace  a value: the text of that rich text, a line break after each p, div and
//                                               br, marked rich (the flag rich-only)
//   other element children                      a group; text of its own beside them that is not white space is not a
//                                               value of any field: counted (mixed), not read
//   attributes                                  not values (XFA loads them as metadata, which fields do not bind to
//                                               by default [CHECK]); not read, not counted
//   xsi:nil="true"                              nothing special: an empty element is an empty value
// A value's text: XML white space (space, tab, line feed, carriage return) taken off both ends (PDF.js trims with
// String.prototype.trim, which also takes no-break spaces and other Unicode spaces: those are kept here), line ends as
// line feeds.
// Names: the local names of the elements from the first one below xfa:data down to the value, joined by a period, the
// namespace prefix left out (namespaces are not compared). An element that has siblings of the same local name gets its
// position among them from 1: name[1], name[2]; one without keeps its plain name. key: the same path with every
// position from 0, always written (a[0].b[0]): the XFA scripting object model's way, which the AcroForm names of an XFA
// form follow (topmostSubform[0].Page1[0].f1_01[0]), for comparing.
import { parseXml, XmlError } from './epub-xml.js';

export const XFA_DATA = 'http://www.xfa.org/schema/xfa-data/1.0/';
const XHTML = 'http://www.w3.org/1999/xhtml';
// chars: characters of the datasets packet; nodes: its elements; depth: elements inside elements (src/epub-xml.js)
export const XFA_LIMITS = Object.freeze({ chars: 16 * 1048576, nodes: 80000, depth: 256 });

const isWs = (c) => c === 32 || c === 9 || c === 10 || c === 13;
// XML white space off both ends (by index: no pattern over the text)
export function trimXml(s) {
  let a = 0, b = s.length;
  while (a < b && isWs(s.charCodeAt(a))) a++;
  while (b > a && isWs(s.charCodeAt(b - 1))) b--;
  return a === 0 && b === s.length ? s : s.slice(a, b);
}
const hasText = (s) => { for (let i = 0; i < s.length; i++) if (!isWs(s.charCodeAt(i))) return true; return false; };
// CR LF and CR as LF (a CDATA section keeps them in src/epub-xml.js), by index
function lineFeeds(s) {
  if (s.indexOf('\r') < 0) return s;
  const out = [];
  let from = 0;
  for (let i = s.indexOf('\r'); i >= 0; i = s.indexOf('\r', i + 1)) {
    out.push(s.slice(from, i), '\n');
    from = s.charCodeAt(i + 1) === 10 ? i + 2 : i + 1;
  }
  out.push(s.slice(from));
  return out.join('');
}

// ---------- the datasets packet out of a whole XDP document ----------
// The end of a tag that starts at s[lt] ('<'): the index after its '>', passing over > in quoted attribute values; -1
// when it does not end
function tagEnd(s, lt) {
  let q = 0;
  for (let e = lt + 1; e < s.length; e++) {
    const c = s.charCodeAt(e);
    if (q) { if (c === q) q = 0; } else if (c === 34 || c === 39) q = c; else if (c === 62) return e + 1;
  }
  return -1;
}
const qnameOf = (body) => { let j = 0; while (j < body.length && !isWs(body.charCodeAt(j)) && body[j] !== '/' && body[j] !== '>') j++; return body.slice(0, j); };
const localOf = (q) => q.slice(q.indexOf(':') + 1);
// '<?…?>', '<!--…-->', '<![CDATA[…]]>', '<!…>': the index after it, or -1 (not one of these: 0)
function skipOther(s, lt) {
  if (s.startsWith('<?', lt)) { const e = s.indexOf('?>', lt + 2); return e < 0 ? -1 : e + 2; }
  if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); return e < 0 ? -1 : e + 3; }
  if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt + 9); return e < 0 ? -1 : e + 3; }
  if (s[lt + 1] === '!') { const e = tagEnd(s, lt); return e; }
  return 0;
}
// The text of the datasets packet with the root's start and end tags around it (so the namespaces the root declares
// hold), or null when the document has no child of its root named datasets. A document whose root is itself named
// datasets (a stream holding the datasets packet alone, with no XDP document around it) is that root, whole. One pass
// over the tags.
// Throws XmlError('damaged') on a tag or a comment that does not end.
export function datasetsOf(s) {
  let i = 0, depth = 0, rootStart = -1, rootEnd = -1, rootName = '', child = -1, childLocal = '', rootIsData = false;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) break;
    const o = skipOther(s, lt);
    if (o < 0) throw new XmlError('damaged', 'markup that does not end');
    if (o > 0) { i = o; continue; }
    const e = tagEnd(s, lt);
    if (e < 0) throw new XmlError('damaged', 'a tag cut off at the end');
    i = e;
    if (s[lt + 1] === '/') {
      depth--;
      if (depth === 1 && child >= 0) { if (childLocal === 'datasets') return s.slice(rootStart, rootEnd) + s.slice(child, e) + `</${rootName}>`; child = -1; }
      if (depth <= 0) return rootIsData ? s.slice(rootStart, e) : null;
      continue;
    }
    const self = s.charCodeAt(e - 2) === 47; // '/>'
    const q = qnameOf(s.slice(lt + 1, Math.min(e, lt + 1 + 4096)));
    if (depth === 0) { if (self) return null; rootStart = lt; rootEnd = e; rootName = q; rootIsData = localOf(q) === 'datasets'; depth = 1; continue; }
    if (depth === 1) {
      if (localOf(q) === 'datasets') { if (self) return null; child = lt; childLocal = 'datasets'; } else child = -1;
      if (self) continue;
    }
    if (!self) depth++;
  }
  if (depth > 0) throw new XmlError('damaged', 'elements that do not end');
  return null;
}

// ---------- the values ----------
const attrIn = (x, local, ns) => { for (const a of x.attrs) if (a.local === local && (a.ns === ns || a.ns === '#undeclared:xfa')) return a.value; return null; };
const elementsOf = (x) => x.kids.filter((k) => typeof k !== 'string');
// all text below x; with lines: a line break after each p, div and br (rich text), as in src/pdf-forms-read.js richText
function textBelow(x, lines) {
  const out = [], todo = [x];
  while (todo.length) {
    const y = todo.pop();
    if (typeof y === 'string') { out.push(y); continue; }
    if (y === LINE) { out.push('\n'); continue; }
    if (lines && y !== x && (y.local === 'p' || y.local === 'div' || y.local === 'br')) todo.push(LINE);
    for (let k = y.kids.length - 1; k >= 0; k--) todo.push(y.kids[k]);
  }
  return out.join('');
}
const LINE = {};

// The data's values, from the text of an XDP document (or of a datasets packet with the root around it):
//   { state: 'read', values: [{ name, key, local, value, rich }], mixed, renamed }   (in the order of the document)
//     renamed: values whose name came out the same as an earlier value's (an element name may hold a period:
//     <a.b> and <a><b> both give a.b); each is kept, named with (2), (3)… after it (a space and a bracket are in no
//     element name, so such a name is no other value's); its key stays the same as the other's (compared with none)
//   { state: 'none' }        no datasets packet, or no xfa:data in it, or no value in it
//   { state: 'damaged' }     the XML is not well formed (src/epub-xml.js)
//   { state: 'too-large' }   over XFA_LIMITS (the packet's characters, its elements)
// onStep(n): called every 256 values with the number so far
// limits also: values (the most values), partName (the most characters of a value's own element name), fullName (of a
// value's whole name), names (of all its values' names added up): over one of them 'too-large'. The lengths are counted
// as numbers while the elements are walked and checked as each value is reached, before its name is used as a key, so
// no name past the limits is ever hashed or flattened (a review of 2026-12-09: 5,000 values 250 elements of 900
// characters deep, names of 225 KB each, held the tab for minutes when their names were counted in a map).
export function xfaValues(text, { whole = true, limits = XFA_LIMITS, onStep = null } = {}) {
  const most = (k) => (limits[k] >= 0 ? limits[k] : Infinity);
  const maxValues = most('values'), maxPart = most('partName'), maxFull = most('fullName'), maxNames = most('names');
  let root;
  try {
    const ds = whole ? datasetsOf(text) : text;
    if (ds === null) return { state: 'none' };
    if (ds.length > limits.chars) return { state: 'too-large' };
    root = parseXml(ds, { chars: limits.chars, nodes: limits.nodes, depth: limits.depth || XFA_LIMITS.depth, attrs: 256 });
  } catch (e) {
    if (e instanceof XmlError) return { state: e.code === 'too-big' ? 'too-large' : 'damaged' };
    throw e;
  }
  // the datasets element (the root, or a child of it) and its xfa:data
  const datasets = root.local === 'datasets' ? root : elementsOf(root).find((k) => k.local === 'datasets');
  const data = datasets && elementsOf(datasets).find((k) => k.local === 'data' && (k.ns === XFA_DATA || k.ns === '#undeclared:xfa'));
  if (!data) return { state: 'none' };
  const values = [];
  let mixed = 0;
  // depth first, in document order, without recursion: [element, name, key, length of name] entries
  const todo = [];
  let namesLength = 0;
  const expand = (x, name, key, len = 0) => {
    const kids = elementsOf(x), seen = new Map(), at = new Map();
    for (const k of kids) seen.set(k.local, (seen.get(k.local) || 0) + 1);
    const next = [];
    for (const k of kids) {
      const i = at.get(k.local) || 0;
      at.set(k.local, i + 1);
      const seg = seen.get(k.local) > 1 ? `${k.local}[${i + 1}]` : k.local;
      next.push([k, name === null ? seg : `${name}.${seg}`, key === null ? `${k.local}[${i}]` : `${key}.${k.local}[${i}]`, name === null ? seg.length : len + 1 + seg.length]);
    }
    for (let j = next.length - 1; j >= 0; j--) todo.push(next[j]);
  };
  expand(data, null, null);
  while (todo.length) {
    const [x, name, key, len] = todo.pop();
    const node = attrIn(x, 'dataNode', XFA_DATA);
    if (node === 'dataGroup') { expand(x, name, key, len); continue; }
    const kids = elementsOf(x);
    let value = null, rich = false;
    if (node === 'dataValue' || !kids.length) value = textBelow(x, false);
    else if (kids[0].ns === XHTML) { value = textBelow(kids[0], true); rich = true; } else {
      if (x.kids.some((k) => typeof k === 'string' && hasText(k))) mixed++;
      expand(x, name, key, len);
      continue;
    }
    namesLength += len;
    if (values.length >= maxValues || x.local.length > maxPart || len > maxFull || namesLength > maxNames) return { state: 'too-large' };
    values.push({ name, key, local: x.local, value: trimXml(lineFeeds(value)), rich });
    if (onStep && (values.length & 255) === 0) onStep(values.length);
  }
  if (!values.length && !mixed) return { state: 'none' };
  // names that came out the same: the later ones get (2), (3)…
  const times = new Map();
  let renamed = 0;
  for (const v of values) {
    const n = (times.get(v.name) || 0) + 1;
    times.set(v.name, n);
    if (n > 1) { v.name = `${v.name} (${n})`; renamed++; }
  }
  return { state: 'read', values, mixed, renamed };
}

// The key of an AcroForm field's full name, to compare with the data's keys: each part's position from 0, written
// (name → name[0]); a part already ending in [digits] keeps its number. By index: no pattern over the name.
export function acroKey(name) {
  return name.split('.').map((p) => {
    const lb = p.lastIndexOf('[');
    if (lb > 0 && p.endsWith(']') && lb < p.length - 2) {
      let digits = true;
      for (let i = lb + 1; i < p.length - 1; i++) { const c = p.charCodeAt(i); if (c < 48 || c > 57) { digits = false; break; } }
      if (digits) return `${p.slice(0, lb)}[${Number(p.slice(lb + 1, -1))}]`;
    }
    return `${p}[0]`;
  }).join('.');
}

// Whether an AcroForm field's value and the data's value for it differ: true, false, or null when that cannot be told
// without the form's template (which is not read), so the field is not compared.
//   check box  on or off. The AcroForm value: Off or '' off, any other name on (ISO 32000-1 12.7.4.2.3). The data's
//              value: '', 0 and off off, 1 and on on; any other text (such as Y, N, true or an on value of the form's
//              own) cannot be told without the template: PDF.js 4.10.38 (CheckButton [$toHTML]) takes the box as on
//              when the data equals the first of the field's items and off otherwise, an empty value as "off", the
//              items "on" and "off" when the template gives none, and 1 and 0 for boolean items. Equal texts: the same.
//   radio      equal texts the same; an AcroForm button chosen and the data empty differ (PDF.js: an empty value is
//              no item); any other pair cannot be told (the data holds the chosen item's value, such as 2, and the
//              AcroForm the name of the chosen button's state, such as Choice2)
//   drop-down and list (combo, list)  equal texts the same, also when the data's text is the one the AcroForm list
//              shows for its choice (shown), line by line, but only where that text is no option's export value
//              (values): with options [1, shown 2] and [2, shown 3], 1 chosen and the data 2, the data may be the
//              other option's value (a review of 2026-12-10), so not told; an AcroForm choice and the data empty
//              differ (as radio); any other pair
//              cannot be told: the data holds the chosen item's saved value, and the template may give each item a
//              saved value apart from the text it shows (PDF.js 4.10.38 ChoiceList [$toHTML]: with two lists of items,
//              the one marked save holds the values compared with the data, the other the texts shown), while the
//              AcroForm holds the export value of its /Opt (or the text shown), which need not be the same (a review
//              of 2026-12-09: a drop-down stored as 2 in the data and as US in the AcroForm was said to differ)
//   others     the text without the white space at its ends (the data's is taken off); lists as their lines
const CHECK_OFF = new Set(['', '0', 'off']), CHECK_ON = new Set(['1', 'on']);
export function valuesDiffer(kind, acro, data, shown = '', values = null) {
  const a = trimXml(String(acro)), d = data;
  if (a === d) return false;
  if (kind === 'check') {
    const dataOn = CHECK_ON.has(d) ? true : CHECK_OFF.has(d) ? false : null;
    return dataOn === null ? null : (a !== 'Off' && a !== '') !== dataOn;
  }
  if (kind === 'radio') return d === '' ? !(a === 'Off' || a === '') : null;
  if (kind === 'combo' || kind === 'list') {
    if (shown !== '' && d !== '') {
      const al = a.split('\n'), sl = trimXml(String(shown)).split('\n'), dl = d.split('\n'), vs = values || new Set();
      if (dl.length === al.length && dl.length === sl.length && dl.every((x, i) => x === al[i] || (x === sl[i] && !vs.has(x)))) return false;
    }
    return d === '' ? a !== '' : null;
  }
  return true;
}
