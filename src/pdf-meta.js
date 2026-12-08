// Remove PDF Metadata: what a PDF says about itself, and taking it out. No browser APIs here, so the measuring scripts
// under research/ and tests/pdf-meta.mjs run the same code in Node. L is the pdf-lib module (passed in).
//
// readMeta(L, doc) lists what the file holds:
//   - every entry of the document information dictionary (trailer /Info), with its value as text;
//   - the XMP packet of the catalog (/Metadata), decoded (Flate and the other filters pdf-lib reads; UTF-8, UTF-16
//     with or without a byte order mark), and its common properties: dc:title, dc:creator, dc:description,
//     dc:subject, pdf:Producer, pdf:Keywords, xmp:CreatorTool, the three xmp dates, xmpMM document and instance IDs;
//   - the file identifier (trailer /ID);
//   - metadata on other parts (counted): /Metadata streams of pages, pictures, fonts and other objects; /PieceInfo
//     (data an editing program keeps for itself) and a page's /LastModified; page thumbnails (/Thumb); the author
//     (/T), dates (/M, /CreationDate), unique name (/NM) and subject (/Subj) of comments, pop-ups, links and other
//     annotations that are not form widgets;
//   - things it does not remove (counted, for the notes): attached files, form fields, signatures, JPEG pictures that
//     carry Exif or XMP inside their own bytes, optional content (layers), bookmarks, text of structure tags (/T, /Alt,
//     /ActualText, /E), named destinations, JavaScript, output intents, text of comments and links (/Contents, /RC),
//     link addresses.
// stripMeta(L, doc, choice) removes what was chosen, gives the file a new /ID, then drops every object the saved file
// would no longer reach (dropUnreachable): the earlier versions of objects that an incremental update left behind
// are not parsed into the document at all when a later version has the same number, and those under other numbers
// go with the unreachable ones. The document must be loaded with { updateMetadata: false }, and saved with
// saveOptions, so pdf-lib adds no Producer, Creator or dates of its own.
import { dropUnreachable } from './pdf-pages.js';

export const saveOptions = { useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false };
export const loadOptions = { updateMetadata: false };

// the XMP properties shown, in this order; the second name is the older prefix some programs write
export const XMP_PROPS = ['dc:title', 'dc:creator', 'dc:description', 'dc:subject', 'pdf:Producer', 'pdf:Keywords', 'xmp:CreatorTool', 'xmp:CreateDate', 'xmp:ModifyDate', 'xmp:MetadataDate', 'xmpMM:DocumentID', 'xmpMM:InstanceID', 'xmpMM:OriginalDocumentID'];
const OLD_PREFIX = { xmp: 'xap', xmpMM: 'xapMM' };
const MAX_SHOWN = 2000; // characters of one value shown in the table (the rest is cut with …)

const N = (L, s) => L.PDFName.of(s);
const dictOf = (L, o) => (o instanceof L.PDFDict ? o : o instanceof L.PDFStream ? o.dict : null);
function look(L, ctx, v) { try { return v instanceof L.PDFRef ? ctx.lookup(v) : v; } catch { return undefined; } }

// a PDF date (D:YYYYMMDDHHmmSSOHH'mm') as 2019-01-02 03:04:05 +09:00; anything else as it is
export function pdfDate(s) {
  const m = /^D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?([Zz]|[+-]\d\d'?(?:\d\d'?)?)?/.exec(s);
  if (!m) return s;
  let t = `${m[1]}-${m[2] || '01'}-${m[3] || '01'}`;
  if (m[4]) t += ` ${m[4]}:${m[5] || '00'}:${m[6] || '00'}`;
  if (m[7]) { const z = m[7].replace(/'/g, ''); t += /^[Zz]$/.test(z) ? ' UTC' : ` ${z.slice(0, 3)}:${z.slice(3, 5) || '00'}`; }
  return t;
}
const cut = (s) => (s.length > MAX_SHOWN ? s.slice(0, MAX_SHOWN) + '…' : s);

// one value of the information dictionary as text
function infoValue(L, ctx, v) {
  v = look(L, ctx, v);
  if (v instanceof L.PDFString || v instanceof L.PDFHexString) { try { return v.decodeText(); } catch { return v.asString ? v.asString() : String(v); } }
  if (v instanceof L.PDFName) return v.decodeText ? v.decodeText() : String(v).slice(1);
  if (v instanceof L.PDFNumber || v instanceof L.PDFBool) return String(v);
  if (v === undefined || v === L.PDFNull) return '';
  return String(v);
}

// bytes of a stream after its filters, or null when pdf-lib cannot undo them
function streamBytes(L, s) {
  if (s instanceof L.PDFRawStream) { try { return L.decodePDFRawStream(s).decode(); } catch { return null; } }
  if (s instanceof L.PDFStream && s.getContents) { try { return s.getContents(); } catch { return null; } }
  return null;
}
// XMP text: UTF-8 unless a byte order mark or the zero bytes of the first characters say UTF-16
export function xmpText(b) {
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b.length >= 2 && b[0] === 0 && b[1] !== 0) return new TextDecoder('utf-16be').decode(b);
  if (b.length >= 2 && b[0] !== 0 && b[1] === 0) return new TextDecoder('utf-16le').decode(b);
  return new TextDecoder('utf-8').decode(b);
}
const unescapeXml = (s) => s.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(lt|gt|amp|quot|apos));/g, (m, h, d, n) => {
  if (n) return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[n];
  const c = h ? parseInt(h, 16) : +d;
  return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : m;
});
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The bodies of the elements <q …>…</q> in the text, in order: what the pattern <q(?:\s[^>]*)?>([\s\S]*?)</q\s*> (global)
// finds, found by indexes. The pattern looked from each start tag with no end tag after it to the end of the text, the
// square of its length for a text of start tags only
const isSpace = (ch) => /\s/.test(ch);
export function elementBodies(text, q) {
  const out = [], open = '<' + q, close = '</' + q;
  for (let i = 0; ;) {
    const a = text.indexOf(open, i);
    if (a < 0) return out;
    let gt = a + open.length;
    if (text[gt] !== '>') {
      if (gt >= text.length || !isSpace(text[gt])) { i = a + 1; continue; }
      gt = text.indexOf('>', gt);
      if (gt < 0) return out; // no > after this start: none after a later one
    }
    let k = text.indexOf(close, gt + 1), end = -1;
    while (k >= 0) {
      let e = k + close.length;
      while (e < text.length && isSpace(text[e])) e++;
      if (text[e] === '>') { end = e + 1; break; }
      k = text.indexOf(close, k + 1);
    }
    if (end < 0) return out; // no end tag after this start: none after a later one
    out.push(text.slice(gt + 1, k));
    i = end;
  }
}
// the text with its tags (<…>) taken out, as replace(/<[^>]*>/g, '') does: only up to the last > (after it no < has a >
// to end at; the pattern looked from each such < to the end of the text)
export function noTags(v) {
  const k = v.lastIndexOf('>');
  return k < 0 ? v : v.slice(0, k + 1).replace(/<[^>]*>/g, '') + v.slice(k + 1);
}
// the value of one property, element form (<dc:title><rdf:Alt><rdf:li>…</rdf:li></rdf:Alt></dc:title>, or plain text)
// or attribute form (xmp:CreatorTool="…"); several list items are joined with "; "
export function xmpProp(text, name) {
  const [pre, local] = name.split(':');
  const out = [];
  for (const p of [pre, OLD_PREFIX[pre]].filter(Boolean)) {
    const q = esc(`${p}:${local}`);
    for (const body of elementBodies(text, `${p}:${local}`)) {
      const items = elementBodies(body, 'rdf:li');
      for (const v of items.length ? items : [body]) { const t = unescapeXml(noTags(v)).trim(); if (t) out.push(t); }
    }
    const at = new RegExp(`(?:^|[\\s<])${q}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'g');
    for (const m of text.matchAll(at)) { const t = unescapeXml(m[1] ?? m[2]).trim(); if (t) out.push(t); }
  }
  return out.length ? out.join('; ') : null;
}

const filterNames = (L, ctx, d) => {
  const f = look(L, ctx, d.get(N(L, 'Filter')));
  if (f instanceof L.PDFName) return [f.asString().slice(1)];
  if (f instanceof L.PDFArray) return f.asArray().map((x) => String(look(L, ctx, x)).slice(1));
  return [];
};

// walk every object of the file once: indirect objects and the dictionaries and arrays inside them
function eachDict(L, ctx, fn) {
  const seen = new Set();
  const visit = (o, ref) => {
    if (!o || seen.has(o)) return;
    seen.add(o);
    const d = dictOf(L, o);
    if (d) { fn(d, o, ref); for (const [, v] of d.entries()) if (!(v instanceof L.PDFRef)) visit(v, null); }
    else if (o instanceof L.PDFArray) for (const v of o.asArray()) if (!(v instanceof L.PDFRef)) visit(v, null);
  };
  for (const [ref, o] of ctx.enumerateIndirectObjects()) visit(o, ref);
}
const typeOf = (L, ctx, d, key) => { const t = look(L, ctx, d.get(N(L, key))); return t instanceof L.PDFName ? t.asString().slice(1) : ''; };
// annotations that are comments and other markup: their /T is the author (a widget's /T is a form field's name)
// An annotation other than a form widget: its /T is an author (on a comment, a pop-up, a link that a program marked),
// its /NM a unique name, /Subj a subject line, /M and /CreationDate dates. A widget's /T is its form field's name.
export const ANNOT_WHO = ['T', 'M', 'CreationDate', 'NM', 'Subj'];
const isAnnot = (L, ctx, d) => { const sub = typeOf(L, ctx, d, 'Subtype'), type = typeOf(L, ctx, d, 'Type'); return d.has(N(L, 'Rect')) && !!sub && (type === 'Annot' || !type) && sub !== 'Widget' && !d.has(N(L, 'FT')); };
const outlineCount = (L, ctx, root) => { // bookmarks with a title, following /First and /Next
  let n = 0; const seen = new Set();
  const go = (o) => { for (let d = look(L, ctx, o); d instanceof L.PDFDict && !seen.has(d) && seen.size < 1e6; d = look(L, ctx, d.get(N(L, 'Next')))) { seen.add(d); if (d.has(N(L, 'Title'))) n++; go(d.get(N(L, 'First'))); } };
  const r = look(L, ctx, root); if (r instanceof L.PDFDict) go(r.get(N(L, 'First')));
  return n;
};
const nameTreeCount = (L, ctx, node, seen = new Set()) => { // entries of a name tree (/Names pairs, /Kids)
  const d = look(L, ctx, node); if (!(d instanceof L.PDFDict) || seen.has(d)) return 0; seen.add(d);
  const names = look(L, ctx, d.get(N(L, 'Names'))), kids = look(L, ctx, d.get(N(L, 'Kids')));
  let n = names instanceof L.PDFArray ? Math.floor(names.size() / 2) : 0;
  if (kids instanceof L.PDFArray) for (const k of kids.asArray()) n += nameTreeCount(L, ctx, k, seen);
  return n;
};

export function readMeta(L, doc) {
  const ctx = doc.context, cat = doc.catalog;
  const info = [];
  const infoDict = look(L, ctx, ctx.trailerInfo.Info);
  if (infoDict instanceof L.PDFDict) for (const [k, v] of infoDict.entries()) {
    const key = k.asString().slice(1); let value = infoValue(L, ctx, v);
    if (/Date$/.test(key)) value = pdfDate(value);
    info.push({ key, value: cut(value) });
  }
  let xmp = null;
  const ms = look(L, ctx, cat.get(N(L, 'Metadata')));
  if (ms instanceof L.PDFStream) {
    const b = streamBytes(L, ms);
    const filters = filterNames(L, ctx, ms.dict);
    xmp = { bytes: b ? b.length : null, filters, props: [] };
    if (b) {
      const t = xmpText(b);
      for (const p of XMP_PROPS) { const v = xmpProp(t, p); if (v != null) xmp.props.push({ name: p, value: cut(v) }); }
    }
  }
  const idArr = look(L, ctx, ctx.trailerInfo.ID);
  let id = null;
  if (idArr instanceof L.PDFArray && idArr.size()) { const a = look(L, ctx, idArr.get(0)); id = a instanceof L.PDFHexString ? a.asString() : a instanceof L.PDFString ? [...a.asString()].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('') : String(a); }

  const parts = { metadata: 0, pieceInfo: 0, thumbs: 0, authors: 0 };
  // left in the copy and said per file: attached files; form fields (names, values, tooltips); signatures; JPEG pictures
  // with Exif or XMP; layers; bookmarks; text of structure tags; named destinations; JavaScript; output intents; text of
  // comments and links; link addresses
  const keep = { attachments: 0, formFields: 0, signatures: 0, jpegMeta: 0, layers: false, bookmarks: 0, structure: 0, dests: 0, scripts: 0, intents: 0, commentText: 0, links: 0 };
  eachDict(L, ctx, (d, o) => {
    if (d !== cat && d.has(N(L, 'Metadata'))) parts.metadata++;
    if (d.has(N(L, 'PieceInfo'))) parts.pieceInfo++;
    const type = typeOf(L, ctx, d, 'Type'), sub = typeOf(L, ctx, d, 'Subtype');
    if (type === 'Page' && d.has(N(L, 'Thumb'))) parts.thumbs++;
    if (type === 'Page' && d.has(N(L, 'LastModified')) && !d.has(N(L, 'PieceInfo'))) parts.pieceInfo++;
    if (isAnnot(L, ctx, d)) {
      if (ANNOT_WHO.some((k) => d.has(N(L, k)))) parts.authors++;
      if (d.has(N(L, 'Contents')) || d.has(N(L, 'RC'))) keep.commentText++;
      if (sub === 'Link') keep.links++;
    }
    if (type === 'Filespec' && d.has(N(L, 'EF'))) keep.attachments++;
    if (type === 'StructElem' && ['T', 'Alt', 'ActualText', 'E'].some((k) => d.has(N(L, k)))) keep.structure++;
    if (d.has(N(L, 'JS'))) keep.scripts++;
    if (type === 'OutputIntent') keep.intents++;
    const ft = typeOf(L, ctx, d, 'FT');
    if (ft === 'Sig') { if (d.has(N(L, 'V'))) keep.signatures++; } else if (ft) keep.formFields++;
    if (o instanceof L.PDFStream && sub === 'Image' && filterNames(L, ctx, d).includes('DCTDecode') && o instanceof L.PDFRawStream) {
      const b = o.contents, n = Math.min(b.length, 65536);
      let hit = false;
      for (let i = 2; i + 4 < n && !hit;) { // JPEG markers up to the first scan: APP1 holding Exif or XMP
        if (b[i] !== 0xff) break;
        const m = b[i + 1], len = (b[i + 2] << 8) | b[i + 3];
        if (m === 0xda) break;
        if (m === 0xe1) { const tag = String.fromCharCode(...b.subarray(i + 4, i + 10)); if (tag.startsWith('Exif') || tag.startsWith('http')) hit = true; }
        i += 2 + len;
      }
      if (hit) keep.jpegMeta++;
    }
  });
  // a file attachment named only in the catalog's /Names /EmbeddedFiles tree is counted through its Filespec above
  if (cat.has(N(L, 'OCProperties'))) keep.layers = true;
  keep.bookmarks = outlineCount(L, ctx, cat.get(N(L, 'Outlines')));
  const names = look(L, ctx, cat.get(N(L, 'Names'))), dests = look(L, ctx, cat.get(N(L, 'Dests')));
  keep.dests = (names instanceof L.PDFDict ? nameTreeCount(L, ctx, names.get(N(L, 'Dests'))) : 0) + (dests instanceof L.PDFDict ? dests.entries().length : 0);
  return { info, xmp, id, parts, keep };
}

// choice: { info: true | [keys to remove], xmp: bool, parts: bool, authors: bool, random(n) -> Uint8Array }
// Returns what was removed: { info: n, xmp: bool, parts: n, authors: n, id: bool }
export function stripMeta(L, doc, choice) {
  const ctx = doc.context, cat = doc.catalog, done = { info: 0, xmp: false, parts: 0, authors: 0, id: false };
  const infoRef = ctx.trailerInfo.Info, infoDict = look(L, ctx, infoRef);
  if (infoDict instanceof L.PDFDict) {
    const all = choice.info === true;
    const keys = all ? null : new Set(choice.info || []);
    for (const [k] of [...infoDict.entries()]) if (all || keys.has(k.asString().slice(1))) { infoDict.delete(k); done.info++; }
    if (!infoDict.entries().length) ctx.trailerInfo.Info = undefined; // nothing left: no information dictionary at all
  } else if (infoRef) ctx.trailerInfo.Info = undefined; // a broken entry (not a dictionary)
  if (choice.xmp && cat.has(N(L, 'Metadata'))) { cat.delete(N(L, 'Metadata')); done.xmp = true; }
  if (choice.parts || choice.authors) {
    eachDict(L, ctx, (d) => {
      if (choice.parts) {
        for (const k of ['Metadata', 'PieceInfo']) if (d !== cat || k === 'PieceInfo') if (d.has(N(L, k))) { d.delete(N(L, k)); done.parts++; }
        if (typeOf(L, ctx, d, 'Type') === 'Page') for (const k of ['Thumb', 'LastModified']) if (d.has(N(L, k))) { d.delete(N(L, k)); done.parts++; }
      }
      if (choice.authors) {
        if (isAnnot(L, ctx, d)) {
          let hit = false;
          for (const k of ANNOT_WHO) if (d.has(N(L, k))) { d.delete(N(L, k)); hit = true; }
          if (hit) done.authors++;
        }
      }
    });
  }
  // the file identifier cannot be left out of most files (encryption and some readers use it): a new random one
  const idArr = look(L, ctx, ctx.trailerInfo.ID);
  if (idArr instanceof L.PDFArray) {
    const hex = () => L.PDFHexString.of([...choice.random(16)].map((x) => x.toString(16).padStart(2, '0')).join(''));
    const first = hex();
    ctx.trailerInfo.ID = ctx.obj([first, first]);
    done.id = true;
  }
  dropUnreachable(L, doc);
  return done;
}
