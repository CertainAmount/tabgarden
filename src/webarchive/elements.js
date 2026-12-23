// How each element of a saved page is shown (src/webarchive/page.js). safeHtml (src/mail/safe-html.js) writes back about
// eighty elements and takes the tags of the others away; an element whose tag is gone loses its class, its style and its
// hidden attribute, so what a page kept out of sight in a <form> or a custom element would come into view. So every
// element is one of these three, and tests/webarchive.mjs with research/webarchive-viewer/check_page.py counts that none
// is a fourth:
//   shown      under its own name (SAME), or as a stand-in element that carries its class, style and hidden attribute and
//              the class wa-e-<name>; the page's style rules for <name> are written for that class (src/webarchive/css.js)
//   said       a player, a drawing surface, an embedded object: an empty box of its size, counted, with a sentence
//   unseen     a browser draws nothing for it (UNSEEN)
// No DOM; the same code runs in the worker and in Node.

/** The elements safeHtml writes back under their own names (its KEEP list; tests/webarchive.mjs checks one against the other). */
export const SAME = new Set(('a abbr acronym address article aside b bdi bdo big blockquote br caption center cite code col colgroup dd del details dfn div dl dt em ' +
  'figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q rp rt ruby s samp section small span strike strong ' +
  'sub summary sup table tbody td tfoot th thead time tr tt u ul var wbr').split(' '));

/**
 * What a browser with scripts on draws nothing for: the parts of the head, scripts and what stands in for them, content
 * kept for a script (template, datalist), and the elements that only give another element its source.
 */
export const UNSEEN = new Set('head meta base link title style script noscript noembed noframes template param source track datalist basefont bgsound'.split(' '));

/** Left out and said: a box of the element's size stands in its place. The word is the one the sentence uses. */
export const LEFT = { video: 'video', audio: 'audio', canvas: 'canvas', object: 'object', embed: 'embed', applet: 'applet', portal: 'portal', fencedframe: 'fencedframe', meter: 'meter', progress: 'progress', area: 'image map link' };

// a stand-in of an element that ends an open <p> has to end it too, so those are a <center> and the others an <acronym>:
// two old elements that a browser gives no behaviour of their own (WHATWG HTML 13.2.6.4.7 and 15.3)
const BLOCK = new Set('form fieldset dialog menu dir hgroup search listing xmp plaintext optgroup option'.split(' '));
/** The element of the output that shows <name>: name itself, or its stand-in. */
export function standIn(name) {
  if (SAME.has(name) || name === 'html' || name === 'body') return name;
  if (name === 'svg' || name === 'image') return 'img';
  return BLOCK.has(name) ? 'center' : 'acronym';
}
export const isStandIn = (name) => standIn(name) !== name;

/**
 * The style rules of the stand-ins and of what page.js marks with classes of its own: each :where() has no weight, so
 * every rule of the page comes before it, as it does before a browser's own rules (WHATWG HTML 15.3 to 15.5, in short).
 * These are the tool's own words, not the page's; they are put in front of the page's style sheets.
 */
export const BASE_CSS = [
  ':where(.wa-e){text-decoration:none}:where(center.wa-e){display:block;text-align:inherit}',
  ':where(.wa-e-legend){display:block;padding:0 2px}:where(.wa-e-fieldset){border:2px groove #c0c0c0;margin:0 2px;padding:.35em .75em .625em}',
  ':where(.wa-e-menu,.wa-e-dir){margin:1em 0;padding-left:40px;list-style-type:disc}',
  ':where(.wa-e-listing,.wa-e-xmp,.wa-e-plaintext){font-family:monospace;white-space:pre;margin:1em 0}',
  ':where(.wa-e-nobr){white-space:nowrap}:where(.wa-e-marquee){display:inline-block}:where(.wa-e-slot){display:contents}',
  ':where(.wa-e-dialog){position:absolute;left:0;right:0;width:fit-content;height:fit-content;margin:auto;border:solid;padding:1em;color:#000;background:#fff}',
  ':where(.wa-e-dialog:not([open])){display:none}',
  // form fields: plain boxes
  ':where(.wa-e-button,.wa-e-input,.wa-e-select,.wa-e-textarea){display:inline-block;box-sizing:border-box;margin:0;border:1px solid #767676;padding:1px 2px;font:13.3333px sans-serif;letter-spacing:normal;word-spacing:normal;text-transform:none;text-indent:0;text-align:start;color:#000;background:#fff}',
  ':where(.wa-e-button,.wa-push){border-radius:3px;padding:1px 6px;text-align:center;background:#efefef}',
  ':where(.wa-field){width:153px;height:21px;overflow:hidden;white-space:pre;vertical-align:bottom}:where(.wa-e-select){padding:1px 18px 1px 4px;white-space:pre-line}',
  ':where(.wa-e-textarea){width:182px;min-height:36px;overflow:auto;white-space:pre-wrap}:where(.wa-tick){width:13px;height:13px;margin:3px}:where(.wa-round){border-radius:50%}:where(.wa-on){background:#0075ff}',
  '.wa-hint{color:#757575}',
  // boxes of what is left out
  ':where(.wa-e-video,.wa-e-canvas,.wa-e-object,.wa-e-embed,.wa-e-applet,.wa-e-portal,.wa-e-fencedframe,.wa-e-iframe){display:inline-block;width:300px;height:150px}',
  ':where(.wa-e-audio){display:inline-block;width:300px;height:54px}:where(.wa-e-meter,.wa-e-progress){display:inline-block;width:80px;height:1em}',
  ':where(.wa-gone){outline:1px dashed #888;outline-offset:-1px}:where(.wa-fit){display:block;width:100%;height:100%}:where(.wa-auto){width:auto;height:auto}',
  ':where(.wa-e-frame){display:block;width:100%;height:150px}',
  '.wa-box.wa-box{box-sizing:border-box;max-width:100%;overflow:auto;border:2px dashed #888;padding:8px;font:14px/1.4 sans-serif;color:#333;background:#f6f6f6}',
  ':where(.wa-hidden){display:none}', // last: after the display of every stand-in above
].join('');

// ---------- the start tags after which a browser is out of an <svg> or <math> again ----------
// (WHATWG HTML 13.2.6.5: these end foreign content, so an <svg> that is never closed does not take the page with it)
const BREAKS_OUT = new Set(('b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike ' +
  'sub sup table tt u ul var').split(' '));
export const breaksOut = (t) => BREAKS_OUT.has(t.name) || (t.name === 'font' && t.attrs.some(([n]) => n === 'color' || n === 'face' || n === 'size'));

/** The token after the <template> that starts at toks[i]: no end tag but its own ends it (WHATWG HTML 13.2.6.4.16). */
export function afterTemplate(toks, i) {
  let depth = 1, k = i + 1;
  for (; k < toks.length && depth > 0; k++) {
    if (toks[k].name !== 'template') continue;
    if (toks[k].type === 'start') depth++; else if (toks[k].type === 'end') depth--;
  }
  return k;
}

// ---------- which elements are open ----------
// What is left out or drawn apart (a player, a field, a drawing) ends where a browser ends it: at its own end tag, or where
// the element around it ends. The lists are those of WHATWG HTML 13.2.4.2 (special elements, scopes) and 13.2.6.4.7 (the
// start tags that end a <p>). Which element an end tag closes is found by index, not by a walk over the open ones: a page
// can open n elements and then write n end tags that fit none.
const words = (s) => new Set(s.split(' '));
export const VOID = words('area base basefont bgsound br col embed frame hr image img input keygen link meta param source track wbr');
const SPECIAL = words('address applet article aside blockquote button caption center colgroup dd details dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup iframe li listing main ' +
  'marquee menu nav noembed noframes noscript object ol p plaintext pre search section select summary table tbody td template textarea tfoot th thead title tr ul xmp mi mo mn ms mtext annotation-xml foreignobject desc');
const SCOPE = words('applet caption table td th marquee object select template mi mo mn ms mtext annotation-xml foreignobject desc title');
const TABLE = words('table caption colgroup tbody tfoot thead tr td th');
const ENDS_P = words('address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer header hgroup main menu nav ol p search section summary ul h1 h2 h3 h4 h5 h6 pre listing form li dd dt plaintext table hr xmp');
const FIELD_NEXT = words('input keygen textarea select'); // these start tags end an open <select>
export class OpenElements {
  constructor() { this.list = []; this.places = new Map(); } // places: name -> where it stands in list, the last one last
  /** The place of the element an end tag of this name closes; -1 when it closes none (a browser passes over the tag). */
  closes(name) {
    const at = this.places.get(name), top = this.list[this.list.length - 1];
    if (!at || !at.length) return -1;
    const i = at[at.length - 1];
    return i >= (TABLE.has(name) ? top.table : name === 'p' ? Math.max(top.scope, top.button) : SPECIAL.has(name) ? top.scope : top.special) ? i : -1;
  }
  cut(i) { while (this.list.length > i) this.places.get(this.list.pop().name).pop(); }
  start(name) {
    if (ENDS_P.has(name)) { const p = this.closes('p'); if (p >= 0) this.cut(p); }
    if (VOID.has(name)) return;
    const i = this.list.length, up = this.list[i - 1] || { special: -1, scope: -1, button: -1, table: -1 };
    this.list.push({ name, special: SPECIAL.has(name) ? i : up.special, scope: SCOPE.has(name) ? i : up.scope, button: name === 'button' ? i : up.button, table: name === 'table' || name === 'template' ? i : up.table });
    if (!this.places.has(name)) this.places.set(name, []);
    this.places.get(name).push(i);
  }
  end(name) { const i = this.closes(name); if (i >= 0) this.cut(i); }
  /**
   * The content of the element that starts at toks[i], not opened here yet: { next: the token after it, closed: whether it
   * ended before the page did }. An end or start tag that ends the element around it is left for the page.
   */
  skip(toks, i) {
    const name = toks[i].name, at = this.list.length;
    this.start(name);
    let k = i + 1, closed = false;
    for (; k < toks.length && !closed; k++) {
      const t = toks[k];
      if (t.type === 'start') {
        if (name === 'select' && FIELD_NEXT.has(t.name)) { closed = true; if (t.name !== 'select') k--; continue; } // (a second <select> only ends the first)
        const foreign = (this.places.get('svg') || []).length || (this.places.get('math') || []).length;
        if (!(t.selfClosing && foreign)) this.start(t.name);
        if (this.list.length <= at) { closed = true; k--; }
      } else if (t.type === 'end') {
        const e = this.closes(t.name);
        if (e < 0) continue;
        if (e <= at) { closed = true; if (e < at) k--; } else this.cut(e);
      }
    }
    this.cut(at);
    return { next: k, closed };
  }
}

// ---------- formulas (MathML) as one line of text ----------
// text here keeps its character references as written (the browser reads them); a reference counts as one character
const one = (s) => s.replace(/&[#A-Za-z0-9]{1,33};/g, 'x');
const wrap = (s) => ([...one(s)].length > 1 ? `(${s})` : s);
// the operators MathML writes for what is not seen: multiplied, applied to, a comma left out
const UNSEEN_OPS = /&(?:InvisibleTimes|ApplyFunction|InvisibleComma|it|af|ic);|&#(?:8289|829[0-2]|x206[1-4]);|[\u2061-\u2064]/gi;
const ACCENT = /^[\u00af\u02c6\u02c7\u02d8-\u02dd\u0302-\u030c\u203e\u20d6\u20d7^~\u2190\u2192.]$/;
// how the parts of an element read; the others are their parts one after another
const FORMULA = {
  mfrac: (p) => `${wrap(p[0] || '')}/${wrap(p[1] || '')}`,
  msqrt: (p) => `\u221a${wrap(p.join(''))}`,
  mroot: (p) => `${wrap(p[0] || '')}^(1/${wrap(p[1] || '')})`,
  msup: (p) => `${p[0] || ''}^${wrap(p[1] || '')}`,
  msub: (p) => `${p[0] || ''}_${wrap(p[1] || '')}`,
  msubsup: (p) => `${p[0] || ''}_${wrap(p[1] || '')}^${wrap(p[2] || '')}`,
  munder: (p) => `${p[0] || ''}_${wrap(p[1] || '')}`,
  mover: (p) => (ACCENT.test(p[1] || '') ? `${p[0] || ''}${p[1]}` : `${p[0] || ''}^${wrap(p[1] || '')}`),
  munderover: (p) => `${p[0] || ''}_${wrap(p[1] || '')}^${wrap(p[2] || '')}`,
  mfenced: (p) => `(${p.join(', ')})`,
  mtr: (p) => p.join(', '), mlabeledtr: (p) => p.slice(1).join(', '), mtable: (p) => `[${p.join('; ')}]`,
  mspace: () => ' ', mphantom: () => '',
  annotation: () => '', 'annotation-xml': () => '',
};
const HOLDS = words('mi mo mn ms mtext annotation-xml');
const FORMULA_DEPTH = 200; // parts inside parts; deeper ones read as if their marks were not there
/**
 * The text of the <math> that starts at toks[i], in one line: fractions as a/b, powers as a^b, indices as a_b, roots as
 * √(a), with brackets around a part of more than one character. { text (character references as written), next: the
 * token after it }. outer(name): whether an end tag of this name closes an element around the <math>.
 */
export function formulaText(toks, i, outer = () => false) {
  const open = [{ name: 'math', parts: [] }], count = new Map(); // count: how many of each name are open
  let k = i + 1, flat = 0, points = 0; // points: open elements that hold words or HTML; the tags in them do not end the formula
  const close = () => { const e = open.pop(), f = FORMULA[e.name]; count.set(e.name, count.get(e.name) - 1); if (HOLDS.has(e.name)) points--; open[open.length - 1].parts.push(f ? f(e.parts) : e.parts.join('')); };
  for (; k < toks.length; k++) {
    const t = toks[k];
    if (t.type === 'text') { const s = t.data.replace(UNSEEN_OPS, '').replace(/\s+/g, ' ').trim(); if (s) open[open.length - 1].parts.push(s); continue; }
    if (t.type === 'start') {
      if (breaksOut(t) && !points) break;
      if (t.selfClosing) { open[open.length - 1].parts.push(t.name === 'mspace' ? ' ' : ''); continue; } // (an empty part keeps its place)
      if (open.length >= FORMULA_DEPTH) { flat++; continue; }
      open.push({ name: t.name, parts: [] });
      count.set(t.name, (count.get(t.name) || 0) + 1);
      if (HOLDS.has(t.name)) points++;
      continue;
    }
    if (t.type !== 'end') continue;
    if (t.name === 'math') { k++; break; }
    if (flat) { flat--; continue; }
    if (count.get(t.name) > 0) { while (open[open.length - 1].name !== t.name) close(); close(); }
    else if (!points && (t.name === 'p' || t.name === 'br' || outer(t.name))) break; // the element around the formula ends, and the formula with it
  }
  while (open.length > 1) close();
  return { text: open[0].parts.join('').replace(/\s+/g, ' ').trim(), next: k };
}

/** What the <select> at toks[i], whose content ends before toks[end], shows when it is closed (the option its HTML marks as chosen, else the first one), or all of a list box; character references as written. */
export function chosenText(toks, i, end) {
  const all = [];
  let cur = null;
  for (let k = i + 1; k < end; k++) {
    const t = toks[k];
    if (t.type === 'start' && t.name === 'option') {
      const a = (n) => t.attrs.find((x) => x[0] === n);
      cur = { parts: [], label: a('label') ? a('label')[1] : '', chosen: !!a('selected'), off: !!a('disabled') };
      all.push(cur);
    } else if ((t.type === 'end' && (t.name === 'option' || t.name === 'select')) || (t.type === 'start' && t.name === 'optgroup')) cur = null;
    else if (t.type === 'text' && cur && !t.raw) cur.parts.push(t.data);
  }
  const say = (o) => (o.label || o.parts.join('')).replace(/\s+/g, ' ').trim();
  const attrs = toks[i].attrs, size = attrs.find((x) => x[0] === 'size'), list = attrs.some((x) => x[0] === 'multiple') || (size && Number(size[1]) > 1);
  if (list) return all.map(say).join('\n');
  let pick = null;
  for (const o of all) if (o.chosen) pick = o; // (the last one marked, as a browser takes it)
  pick = pick || all.find((o) => !o.off) || all[0];
  return pick ? say(pick) : '';
}
