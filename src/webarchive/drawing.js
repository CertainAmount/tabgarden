// An SVG drawing written in a page (an icon, a logo, a chart) as an SVG file of its own, which the frame shows as a
// picture: an SVG shown as a picture runs no script and loads nothing (HTML 4.8.4.3; SVG 2, 2.3).
// What the drawing takes from elsewhere is put into it: the shapes its <use href="#i"> names, wherever in the page (or in
// which SVG file of the archive) they are, and the gradients, masks and markers those name in turn; pictures of the
// archive; the page's style rules that name its classes and elements. A drawing that names a shape that is not there is
// counted apart and not said to be shown. No DOM.

import { tokenize, decodeEntities } from '../mail/html.js';
import { SAME, UNSEEN, LEFT, VOID, standIn, breaksOut, formulaText } from './elements.js';

const xmlEscape = (v) => String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// the tokenizer gives names in lower case; the names SVG writes with capitals are put back (WHATWG HTML 13.2.6.1 has the
// same two lists: "adjust SVG attributes" and, in 13.2.6.5, the element names)
const cased = (names) => new Map(names.split(' ').map((x) => [x.toLowerCase(), x]));
const SVG_NAMES = cased('attributeName attributeType baseFrequency baseProfile calcMode clipPathUnits diffuseConstant edgeMode filterUnits glyphRef gradientTransform gradientUnits kernelMatrix ' +
  'kernelUnitLength keyPoints keySplines keyTimes lengthAdjust limitingConeAngle markerHeight markerUnits markerWidth maskContentUnits maskUnits numOctaves pathLength patternContentUnits ' +
  'patternTransform patternUnits pointsAtX pointsAtY pointsAtZ preserveAlpha preserveAspectRatio primitiveUnits refX refY repeatCount repeatDur requiredExtensions requiredFeatures ' +
  'specularConstant specularExponent spreadMethod startOffset stdDeviation stitchTiles surfaceScale systemLanguage tableValues targetX targetY textLength viewBox viewTarget xChannelSelector yChannelSelector zoomAndPan');
const SVG_TAGS = cased('altGlyph altGlyphDef altGlyphItem animateColor animateMotion animateTransform clipPath feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix ' +
  'feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset fePointLight ' +
  'feSpecularLighting feSpotLight feTile feTurbulence foreignObject glyphRef linearGradient radialGradient textPath');
const NAME = /^[a-z_][\w.\-]*$/i; // an XML name without a prefix
const SHAPES = new Set('path rect circle ellipse line polyline polygon text image use foreignobject'.split(' '));
const KEPT_APART = new Set('defs symbol clippath mask marker pattern lineargradient radialgradient filter'.split(' ')); // drawn only where something names them
const HOLDS_HTML = new Set(['foreignobject', 'desc']); // (SVG <title> is read as text)
const FIELDS = new Set('input select textarea keygen button'.split(' '));
// attributes of HTML in a drawing that name something to load or to send to (a picture's own address is put in apart), and those written apart
const NOT_IN_HTML = 'src srcset sizes background action formaction poster data ping manifest hidden popover'.split(' ');
const attrOf = (t, name) => { const a = t.attrs.find((x) => x[0] === name); return a ? a[1] : null; };
const DEPTH = 200; // elements inside each other; deeper ones lose their tag
const STEPS = 2e6; // definitions and rules looked at over one page
// what belongs to the element's box in the page (its place, its turn, its shade) is given by the picture in the frame, and
// not a second time inside the drawing
const OWN_BOX = 'svg:root{position:static!important;float:none!important;margin:0!important;padding:0!important;border:0!important;outline:0!important;box-shadow:none!important;background:none!important;' +
  'opacity:1!important;filter:none!important;transform:none!important;rotate:none!important;scale:none!important;translate:none!important;animation:none!important;transition:none!important;display:inline!important}';

/** The part of an address after # as an id, or null. */
const idAfter = (v) => { const h = v.indexOf('#'); if (h === -1) return null; try { return decodeURIComponent(v.slice(h + 1)); } catch { return v.slice(h + 1); } };

/**
 * The element that starts at toks[first] (in an <svg>) as XML: { xml, next: the token after it, uses: addresses its <use>
 * elements name, refs: ids it names in url(#x) and in the href of gradients and paths, ids: ids inside it, names: its element
 * names and ".class" names, draws: it has a shape of its own }. last: the token it ends before (a definition; the page's
 * own drawing ends at its end tag, or where the element around it ends).
 * Open elements are counted by name, so an end tag that fits none is passed over at once and not looked for in all of them.
 */
function elementXml(toks, first, ctx, outer, last = toks.length) {
  const xml = [], open = [], uses = new Set(), refs = new Set(), ids = new Set(), names = new Set();
  const count = new Map(), flat = new Map(); // open elements by name; those past DEPTH, whose tags are not written
  let draws = false, dead = 0, apart = 0, points = 0, k = first; // points: open elements of the drawing that hold HTML
  const tally = (m, name, d) => m.set(name, (m.get(name) || 0) + d);
  const holds = (e) => !e.html && HOLDS_HTML.has(e.name);
  const push = (e) => { open.push(e); tally(count, e.name, 1); if (e.dead) dead++; if (e.apart) apart++; if (holds(e)) points++; };
  const pop = () => {
    const e = open.pop();
    tally(count, e.name, -1);
    if (e.dead) dead--; if (e.apart) apart--; if (holds(e)) points--;
    if (e.tag) xml.push(`</${e.tag}>`);
    if (flat.size) flat.clear(); // (what was past the depth was inside it)
    return e;
  };
  for (; k < last; k++) {
    const t = toks[k];
    if (t.type === 'text') {
      // (a <style> of the drawing: its CDATA marks are XML's, not CSS's; the text of a script, a frame or <noscript> is not seen)
      if (!dead && (!t.raw || t.raw === 'title' || t.raw === 'style')) xml.push(xmlEscape(t.raw === 'style' ? t.data.split('<![CDATA[').join('').split(']]>').join('') : decodeEntities(t.data).text));
    } else if (t.type === 'start') {
      const name = t.name;
      let up = open[open.length - 1];
      let html = !!up && (up.html || holds(up)) && name !== 'svg';
      if (dead) { if (!(html ? VOID.has(name) : t.selfClosing)) { if (open.length < DEPTH) push({ name, dead: true }); else tally(flat, name, 1); } continue; }
      if (!html && k !== first && breaksOut(t)) {
        if (!points) break; // the page goes on: this drawing was never closed
        while (!(up.html || holds(up))) { pop(); up = open[open.length - 1]; } // (a drawing in the HTML of a drawing)
        html = true;
      }
      const empty = html ? VOID.has(name) : t.selfClosing;
      const none = () => { if (!empty) push({ name, dead: true }); }; // with everything in it
      ctx.handlers(t.attrs);
      // no script, no animation of a link's address, and no element of another vocabulary (an editor's own data)
      if (name === 'script' || t.attrs.some((x) => x[0] === 'attributename' && /href/i.test(x[1])) || (!html && !NAME.test(name))) { none(); continue; }
      let src = '';
      if (html) {
        // HTML in a drawing (<foreignObject>): its words, boxes and pictures are drawn; what is not is counted, as it is in the page
        if (UNSEEN.has(name) && name !== 'style') { none(); continue; }
        if (LEFT[name]) { ctx.left(LEFT[name]); none(); continue; }
        if (name === 'iframe' || name === 'frame') { ctx.left('frame inside a drawing'); none(); continue; }
        if (FIELDS.has(name)) { if ((attrOf(t, 'type') || '').toLowerCase() !== 'hidden') ctx.left('form field inside a drawing'); if (name !== 'button') { none(); continue; } }
        if (name === 'math') { const f = formulaText(toks, k); k = f.next - 1; ctx.formula(); xml.push(xmlEscape(decodeEntities(f.text).text)); continue; }
        if (name === 'img' || name === 'image') src = ctx.image(t.attrs) || '';
      }
      if (open.length >= DEPTH) { if (!empty) tally(flat, name, 1); continue; }
      // (a form, a label, an element of the page's own: as a plain box, for its class, its style and what is hidden)
      const tag = !html ? SVG_TAGS.get(name) || name : name === 'image' ? 'img' : SAME.has(name) || name === 'style' ? name : standIn(name) === 'center' ? 'div' : 'span';
      let s = '<' + tag;
      const written = new Set(html ? NOT_IN_HTML : []);
      if (src) s += ` src="${xmlEscape(src).replace(/"/g, '&quot;')}"`;
      if (html && (t.attrs.some((x) => x[0] === 'hidden' || x[0] === 'popover') || (name === 'dialog' && !t.attrs.some((x) => x[0] === 'open')))) s += ' hidden="hidden"';
      for (const [an, av] of t.attrs) {
        if (/^on/i.test(an) || an === 'xmlns' || an.startsWith('xmlns:') || written.has(an)) continue;
        const link = an === 'href' || an === 'xlink:href';
        if (!(link || an === 'xml:space' || an === 'xml:lang' || NAME.test(an))) continue;
        let v = decodeEntities(av).text;
        if (an === 'id') ids.add(v);
        if (an === 'class') for (const w of v.split(/\s+/)) if (w) names.add('.' + w);
        if (link) {
          const ref = v.trim();
          if (html) continue;
          if (name === 'use') { uses.add(ref); const id = idAfter(ref); if (id === null) continue; v = '#' + id; }
          else if (name === 'image' || name === 'feimage') { if (ref[0] !== '#') { v = ctx.picture(ref); if (!v) continue; } }
          else if (ref[0] === '#') refs.add(idAfter(ref));
          else continue; // (a link of the drawing, or another file)
          if (written.has('href')) continue;
          written.add('href');
          s += ` xlink:href="${xmlEscape(v).replace(/"/g, '&quot;')}"`;
          continue;
        }
        for (const m of v.matchAll(/url\(\s*["']?#([^"')\s]+)/gi)) refs.add(m[1]);
        s += ` ${(html ? null : SVG_NAMES.get(an)) || an}="${xmlEscape(v).replace(/"/g, '&quot;')}"`;
      }
      if (k === first && outer) s += ' xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
      else if (html && !up.html) s += ' xmlns="http://www.w3.org/1999/xhtml"';
      else if (name === 'svg' && up && (up.html || holds(up))) s += ' xmlns="http://www.w3.org/2000/svg"';
      names.add(name);
      if (!html && !apart && SHAPES.has(name)) draws = true;
      if (empty) { xml.push(s + '/>'); if (k === first) { k++; break; } continue; }
      xml.push(s + '>');
      push({ name, tag, html, apart: !html && KEPT_APART.has(name) });
    } else if (t.type === 'end') {
      if (flat.get(t.name) > 0) { tally(flat, t.name, -1); continue; }
      if (!(count.get(t.name) > 0)) {
        if (!points && (t.name === 'p' || t.name === 'br' || ctx.outer(t.name))) break; // the element around the drawing ends, and the drawing with it
        continue;
      }
      while (pop().name !== t.name);
      if (!open.length) { k++; break; }
    }
  }
  while (open.length) pop();
  return { xml: xml.join(''), next: k, uses, refs, ids, names, draws };
}

/** Where each id inside an <svg> of these tokens stands: id -> { first, last } (the first one with an id wins; last: the token after it). */
function idsOf(toks, wholeFile) {
  const at = new Map(), open = [], count = new Map();
  let drawings = 0, points = 0;
  const pop = (k) => { const e = open.pop(); count.set(e.name, count.get(e.name) - 1); if (e.name === 'svg') drawings--; else if (HOLDS_HTML.has(e.name)) points--; if (e.id) e.id.last = k; return e.name; };
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.type === 'start') {
      if (!drawings && !wholeFile && t.name !== 'svg') continue;
      if (!wholeFile && !points && breaksOut(t)) { while (open.length) pop(k); continue; }
      const a = attrOf(t, 'id'), v = a ? decodeEntities(a).text : '', id = v && !at.has(v) ? { first: k, last: k + 1 } : null;
      if (id) at.set(v, id);
      if (t.selfClosing) continue;
      open.push({ name: t.name, id });
      count.set(t.name, (count.get(t.name) || 0) + 1);
      if (t.name === 'svg') drawings++; else if (HOLDS_HTML.has(t.name)) points++;
    } else if (t.type === 'end' && count.get(t.name) > 0) while (pop(k + 1) !== t.name);
  }
  while (open.length) pop(toks.length);
  return at;
}

/**
 * The drawings of one page. toks: the page's tokens; css: its style sheets (as written, without comments), given before the first drawing.
 * ctx: { picture(address), image(attributes of an <img>): a data: address or null; handlers(attributes), left(kind), formula():
 * count them; outer(name): whether an end tag of this name closes an element around the drawing; svgFile(address): the text
 * of an SVG file of the archive or null }.
 * limits: { svgCss, vectorBytes, svgTotal, svgTaken } (page.js PAGE_LIMITS).
 */
export class Drawings {
  constructor(toks, css, ctx, limits) {
    this.toks = toks; this.css = css; this.ctx = ctx; this.limits = limits;
    this.files = new Map(); // '' (the page) or an address -> { toks, ids, made: Map(token -> elementXml) }
    this.index = null; this.done = new Map(); this.chars = 0; this.steps = 0;
    this.taken = 0; // characters of definitions read and put into drawings: shapes inside each other, each named by a drawing, would add up to the square of the page
    // (a definition is a part of the page or of a picture file: what is in it is counted where it stands)
    this.quiet = { ...ctx, handlers() {}, left() {}, formula() {}, outer: () => false };
  }
  place(file) {
    let p = this.files.get(file);
    if (!p) {
      let toks = this.toks;
      if (file) { const text = this.ctx.svgFile(file); toks = text === null ? [] : tokenize(text); }
      this.files.set(file, (p = { toks, ids: idsOf(toks, !!file), made: new Map() }));
    }
    return p;
  }
  /** The definition with this id in this file, as XML; null when there is none, 'big' when svgTaken is used up. */
  definition(file, id) {
    const p = this.place(file), at = p.ids.get(id);
    if (at === undefined) return null;
    let d = p.made.get(at);
    if (!d) {
      if (this.taken > this.limits.svgTaken) return 'big';
      p.made.set(at, (d = elementXml(p.toks, at.first, this.quiet, false, at.last)));
      this.taken += d.xml.length;
    }
    this.taken += d.xml.length;
    return this.taken > this.limits.svgTaken ? 'big' : d;
  }
  /**
   * The drawing at toks[i]: { next, state, key, doc }. state: 'shown' (doc: the SVG file, given the first time a drawing like it
   * comes; key: the same for the same drawing), 'missing' (the same, but a shape it names is nowhere in the archive: drawn
   * without it), 'big' (over a limit: no doc), 'empty' (it only keeps shapes for other drawings, and shows nothing itself).
   */
  at(i) {
    const own = elementXml(this.toks, i, this.ctx, true), next = own.next;
    if (!own.draws) return { next, state: 'empty', key: 'empty', doc: this.done.has('empty') ? null : (this.done.set('empty', 'empty'), '<svg xmlns="http://www.w3.org/2000/svg"/>') };
    if (own.xml.length > this.limits.vectorBytes) return { next, state: 'big' };
    // the same drawing again (an icon used many times) is one picture
    const seen = this.done.get(own.xml);
    if (seen) return { next, ...seen, doc: null };
    const r = this.make(own);
    this.done.set(own.xml, { state: r.state, key: r.key });
    return { next, ...r };
  }
  make(own) {
    const taken = new Map([...own.ids].map((id) => [id, ''])), parts = [], names = new Set(own.names);
    let size = own.xml.length, missing = false, extra = '';
    // the shapes it names, then what those name; an id that two files use differently cannot be both
    const todo = [];
    const ask = (e, file) => {
      for (const u of e.uses) {
        const id = idAfter(u), h = u.indexOf('#');
        if (id === null || (h > 0 && file)) { missing = true; continue; }
        todo.push([h > 0 ? u.slice(0, h) : file, id, true]);
      }
      for (const id of e.refs) todo.push([file, id, false]);
    };
    ask(own, '');
    while (todo.length) {
      const [file, id, shape] = todo.pop();
      if (++this.steps > STEPS) return { state: 'big' };
      if (taken.has(id)) { if (taken.get(id) !== file && shape) missing = true; continue; }
      const d = this.definition(file, id);
      if (d === 'big') return { state: 'big' };
      if (!d) { if (shape) missing = true; continue; }
      size += d.xml.length; // (before anything is done with it: many drawings can name one large shape)
      if (size > this.limits.vectorBytes || this.chars + size > this.limits.svgTotal) return { state: 'big' };
      taken.set(id, file);
      for (const x of d.ids) if (!taken.has(x)) taken.set(x, file);
      parts.push(d.xml);
      for (const x of d.names) names.add(x);
      ask(d, file);
    }
    if (parts.length) extra = `<defs>${parts.join('')}</defs>`;
    // the page's style rules whose selectors name a class or element of this drawing (or :root, *), so a large site sheet
    // is not copied into every icon; rules that name elements around the drawing do not apply in it
    let css = '';
    if (this.css.length) {
      if (!this.index) this.index = indexRules(this.css);
      const { rules, by, always } = this.index, picked = new Set();
      let chars = 0;
      const take = (list) => { for (const r of list) { this.steps++; if (!picked.has(r)) { picked.add(r); chars += rules[r].length + 1; if (chars > this.limits.svgCss) return false; } } return true; };
      if (this.index.fits === undefined) this.index.fits = always.reduce((n, r) => n + rules[r].length + 1, 0) <= this.limits.svgCss;
      let fits = this.index.fits && take(always);
      if (fits) for (const nm of names) if (!(fits = take(by.get(nm) || []))) break;
      if (this.steps > STEPS) return { state: 'big' };
      if (fits) css = [...picked].sort((a, b) => a - b).map((r) => rules[r]).join('\n');
    }
    const cut = own.xml.indexOf('>') + 1; // (a > inside a value is written &gt;)
    const doc = `${own.xml.slice(0, cut)}<style>${xmlEscape(css)}</style>${extra}${own.xml.slice(cut, -6)}<style>${OWN_BOX}</style></svg>`;
    if (doc.length > this.limits.vectorBytes || this.chars + doc.length > this.limits.svgTotal) return { state: 'big' };
    this.chars += doc.length;
    return { state: missing ? 'missing' : 'shown', key: String(this.done.size), doc };
  }
}

/**
 * The rules of style sheets (top level; an @media or @supports block counts as one rule with everything in it), indexed
 * by the classes (".name") and element names their selectors use. Rules for :root, * or html go to every drawing.
 * One pass over the text; quotes and comments skipped.
 */
function indexRules(sheets) {
  const rules = [], by = new Map(), always = [];
  for (const css of sheets) {
    let depth = 0, start = 0, q = null;
    for (let i = 0; i < css.length; i++) {
      const c = css[i];
      if (q) { if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '/' && css[i + 1] === '*') { const e = css.indexOf('*/', i + 2); i = e === -1 ? css.length : e + 1; continue; }
      if (c === '{') depth++;
      else if (c === '}' && depth > 0 && --depth === 0) {
        const text = css.slice(start, i + 1).trim(), n = rules.length;
        start = i + 1;
        if (/^@(font-face|keyframes|-webkit-keyframes|page|import|charset)/i.test(text)) continue;
        rules.push(text);
        // the selector part: everything up to the first '{' (for an @-block, the whole block is searched for names)
        const sel = text.startsWith('@') ? text : text.slice(0, text.indexOf('{'));
        let any = false;
        for (const m of sel.matchAll(/\.(-?[A-Za-z_][\w-]*)|(?:^|[\s>+~,(])([a-z][a-z0-9]*)(?=[\s.#:[>+~,){]|$)/g)) {
          const key = m[1] ? '.' + m[1] : m[2];
          if (!by.has(key)) by.set(key, []);
          const l = by.get(key); if (l[l.length - 1] !== n) l.push(n);
          any = true;
        }
        if (/:root|(^|[\s,>])\*|(^|[\s,>])html\b/.test(sel) || !any) always.push(n);
      }
    }
  }
  return { rules, by, always };
}
