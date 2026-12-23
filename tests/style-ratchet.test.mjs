#!/usr/bin/env node
// The design values of the site may not spread: each count below starts at what src/style.css (and the words the pages
// show) held on 2026-12-23 and may only go down. The scales are the tokens in :root of src/style.css (--s1 … --s7,
// --fs-*, --r-*, the colours, --shadow-1).
// Kinds of value (one more use of a value already there is no growth, so a rule can be split in two):
//   font     font sizes that are not a token (15px, .9em, a calc() or clamp(), a token with a value to fall back on)
//   radius   rounded corners that are not a token (0 and 50% aside)
//   color    colours written out (hex, rgb(), a name) anywhere but in the tokens, custom properties of other rules too
//   space    lengths in margin, padding and gap off the 4 8 12 16 24 32 48 px scale (0 aside; 1rem is 16px, em is never on it)
//   shadow   floating shadows (a blur; box-shadow and drop-shadow) that are not a token
// Places (each one more is growth):
//   bar      thick bars on one side of a box (3 px and more: a border on the left or right, a sideways shadow)
//   emoji    pictures from the emoji font in what the pages show (tools.mjs, build.mjs, src/common.js, src/nav.js,
//            src/tools/*.js; comments and plain arrows aside). content/ is not read: there a sample's own text is shown
// The tokens are the custom properties of a rule for :root alone. Not looked at: a style set by a script or written in
// HTML, the fill and stroke attributes of an SVG, a style sheet other than src/style.css, text-shadow, lengths in % or of
// the window (vw), and what a var() of another name holds (a colour is counted where that name is given one).
// tests/style-ratchet.json holds every one of today's places, so a count that grew names the lines that grew it. Moving,
// renaming or splitting a rule changes no count of kinds. A count that went down is said ("checks-note:", which checks.sh shows), and --lower writes the smaller list.
//   node tests/style-ratchet.test.mjs            exit 0 = no count grew
//   node tests/style-ratchet.test.mjs --lower    writes tests/style-ratchet.json; refuses when a count grew
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(SITE, 'tests/style-ratchet.json');

// ---------- the declarations of a style sheet: { sel, prop, value, line } ----------
export function declarations(css) {
  // comments blanked, line ends kept; strings and url() blanked too (content: ';', url(#add))
  const t = css.replace(/\/\*[\s\S]*?\*\/|\burl\([^)"']*\)|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (m) => m.replace(/[^\n]/g, ' '));
  const out = [], stack = [];
  let line = 1, from = 0, at = 1;
  const decl = (end) => {
    const s = t.slice(from, end), k = s.indexOf(':');
    if (k > 0 && stack.length && !/^\s*@/.test(s)) out.push({ sel: stack.at(-1), prop: s.slice(0, k).trim().toLowerCase(), value: s.slice(k + 1).replace(/\s+/g, ' ').trim(), line: at });
  };
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (!t.slice(from, i).trim()) at = line; // the line the declaration (or selector) starts on
    if (c === '\n') line++;
    else if (c === '{') { stack.push(t.slice(from, i).replace(/\s+/g, ' ').trim()); from = i + 1; }
    else if (c === '}') { decl(i); stack.pop(); from = i + 1; }
    else if (c === ';') { decl(i); from = i + 1; }
  }
  return out;
}
// split at spaces or commas outside brackets
function parts(v, comma = false) {
  const out = []; let depth = 0, cur = '';
  for (const c of v) {
    if (c === '(') depth++; else if (c === ')') depth--;
    if (!depth && (comma ? c === ',' : /[\s/]/.test(c))) { if (cur) out.push(cur.trim()); cur = ''; } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const SCALE = [4, 8, 12, 16, 24, 32, 48];
const COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\([^)]*\)/gi;
// the 148 colour names of CSS (transparent and currentcolor aside), looked for where a colour can stand
const NAMES = 'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen';
const NAMED = new RegExp(`(?<![\\w-])(?:${NAMES.replaceAll(' ', '|')})(?![\\w-])`, 'gi');
const COLORED = /color|background|border|outline|fill|stroke|shadow|filter|column-rule|text-decoration|^--/;
const LENGTH = /(?<![\w.-])-?(\d*\.?\d+)(px|r?em)\b/g;
const px = (s) => { const m = /^(-?[\d.]+)px$/.exec(s); return m ? +m[1] : s === '0' ? 0 : null; };
// a length as px, em and rem taken as 16 px; the three words of a border's width; null for anything else
const len = (s) => { const m = /^(-?[\d.]+)r?em$/.exec(s); return m ? +m[1] * 16 : ({ thin: 1, medium: 3, thick: 5 })[s] ?? px(s); };
const nearest = (list, v) => list.reduce((a, b) => (Math.abs(b[1] - v) < Math.abs(a[1] - v) ? b : a));

// the tokens of :root (the light ones: the first value of each name)
export function tokensOf(decls) {
  const out = new Map();
  for (const d of decls) if (d.sel === ':root' && d.prop.startsWith('--') && !out.has(d.prop)) out.set(d.prop, d.value);
  const scale = (re) => [...out].filter(([k, v]) => re.test(k) && px(v) !== null).map(([k, v]) => [k, px(v)]);
  return { all: out, space: scale(/^--s\d$/), font: scale(/^--fs-/), radius: scale(/^--r-/) };
}

// ---------- what each count finds: { kind, value, place, line, use } ----------
export function find(css) {
  const decls = declarations(css), T = tokensOf(decls), out = [];
  const use = (list, v) => { const m = [...String(v).matchAll(LENGTH)].at(-1); return list.length && m ? `var(${nearest(list, m[1] * (m[2] === 'px' ? 1 : 16))[0]})` : ''; };
  const add = (kind, d, value, how) => out.push({ kind, value, place: `${d.sel} { ${d.prop}`, line: d.line, use: how });
  const bar = (d, w, side) => add('bar', d, `${w}px ${side}`, 'a plain border, a soft face (var(--soft)) or bold text');
  for (const d of decls) {
    if (d.sel === ':root' && d.prop.startsWith('--')) continue;
    for (const v of [...(d.value.match(COLOR) || []), ...(COLORED.test(d.prop) ? d.value.replace(COLOR, ' ').match(NAMED) || [] : [])]) {
      const same = [...T.all].find(([, x]) => x.toLowerCase() === v.toLowerCase());
      add('color', d, v.toLowerCase().replace(/\s+/g, ''), same ? `var(${same[0]})` : 'a colour of :root (var(--fg), var(--muted), var(--line), var(--accent), …)');
    }
    if (d.prop === 'font-size' || d.prop === 'font') {
      const v = d.prop === 'font' ? parts(d.value).find((x) => /^(\.?\d[\d.]*(px|r?em|%|pt)|(calc|clamp|min|max|var)\(.*|(x{0,3}-)?(small|large)|medium|smaller|larger)$/.test(x)) : d.value;
      if (v && !/^(var\(--fs-[\w-]+\)|inherit)$/.test(v)) add('font', d, v, use(T.font, v));
    }
    if (/^border-(?:[a-z]+-[a-z]+-)?radius$/.test(d.prop)) for (const v of parts(d.value)) if (!/^(var\(--r-[\w-]+\)|0(px)?|50%|inherit)$/.test(v)) add('radius', d, v, use(T.radius, v));
    if (/^(margin|padding|gap|row-gap|column-gap|grid-gap)(-|$)/.test(d.prop)) for (const [m, n, unit] of d.value.matchAll(LENGTH)) if (+n && !(unit !== 'em' && SCALE.includes(n * (unit === 'px' ? 1 : 16)))) add('space', d, `${+n}${unit}`, use(T.space, m));
    const side = /^border-(left|right|inline-start|inline-end)(-width)?$/.exec(d.prop);
    if (side && !/\btransparent\b/.test(d.value)) {
      const v = parts(d.value), w = v.map(len).find((x) => x !== null) ?? (v.some((x) => /^(solid|dashed|dotted|double|groove|ridge|inset|outset)$/.test(x)) ? 3 : 0); // (a style with no width is medium: 3 px)
      if (w >= 3) bar(d, w, side[1]);
    }
    if (d.prop === 'border-width') { const [t = 0, r = t, b = t, l = r] = parts(d.value).map(len); for (const [w, name] of [[l, 'left'], [r, 'right']]) if (w >= 3 && w > t && w > b) bar(d, w, name); }
    const layers = d.prop === 'box-shadow' ? parts(d.value, true) : /^(-webkit-)?(backdrop-)?filter$/.test(d.prop) ? parts(d.value).filter((x) => /^drop-shadow\(/.test(x)) : [];
    for (const layer of layers) {
      const n = parts(layer.replace(/^drop-shadow\((.*)\)$/, '$1')).map(len).filter((x) => x !== null), [x = 0, y = 0, blur = 0] = n;
      if (Math.abs(x) >= 3 && !y && !blur) bar(d, x, 'shadow');
      if (blur > 0 && !/\binset\b/.test(layer)) add('shadow', d, layer, 'var(--shadow-1), or a border (1px solid var(--line))');
    }
  }
  return out;
}
// pictures from the emoji font in the words of a script, whole-line comments and the ends after // aside
export function findEmoji(files) {
  const out = [];
  for (const [f, text] of files) text.split('\n').forEach((l, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(l)) return;
    const shown = l.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|(\s\/\/.*$)/g, (m, note) => (note ? '' : m));
    // (an arrow is a letter of the text font unless U+FE0F asks for the picture)
    for (const m of shown.match(/\p{Extended_Pictographic}\uFE0F?/gu) || []) if (!/^([©®™]|[\u2190-\u21FF\u2934\u2935\u2B05-\u2B07])$/.test(m)) out.push({ kind: 'emoji', value: m, place: f, line: i + 1, file: f, use: 'a word, or a small inline SVG like the ones in src/icons' });
  });
  return out;
}

// ---------- counted, and held against the list ----------
const KINDS = { font: 'kinds of font size off the tokens', radius: 'kinds of rounded corner off the tokens', color: 'kinds of colour written out outside :root', space: 'kinds of margin, padding and gap off the scale', bar: 'thick bars on one side', shadow: 'kinds of floating shadow off the token', emoji: 'emoji in the words of the pages' };
const byKind = (k) => k !== 'bar' && k !== 'emoji';
const keyOf = (x) => (byKind(x.kind) ? x.value : `${x.value} | ${x.place}`);
export function listOf(found) {
  const out = {};
  for (const k of Object.keys(KINDS)) { const all = found.filter((x) => x.kind === k).map(keyOf); out[k] = (byKind(k) ? [...new Set(all)] : all).sort(); }
  return out;
}
// -> { grew: [text], fell: [text] }
export function compare(found, base) {
  const grew = [], fell = [], now = listOf(found);
  for (const k of Object.keys(KINDS)) {
    const was = base[k] || [], n = now[k].length;
    if (n < was.length) fell.push(`${KINDS[k]}: ${was.length} -> ${n}`);
    if (n <= was.length) continue;
    const left = new Map(); for (const x of was) left.set(x, (left.get(x) || 0) + 1);
    const lines = [];
    for (const x of found.filter((y) => y.kind === k)) {
      const key = keyOf(x), c = left.get(key) || 0;
      if (byKind(k) ? c : c > 0) { if (!byKind(k)) left.set(key, c - 1); continue; }
      lines.push(`  ${x.file || 'src/style.css'}:${x.line} ${x.value}${x.file ? '' : `  in ${x.place.slice(0, 90)}`}${x.use ? `  -> use ${x.use}` : ''}`);
    }
    grew.push(`${KINDS[k]}: ${was.length} -> ${n}\n${lines.join('\n')}`);
  }
  return { grew, fell };
}

const read = (f) => fs.readFileSync(path.join(SITE, f), 'utf8');
const css = read('src/style.css');
const scripts = ['tools.mjs', 'build.mjs', 'src/common.js', 'src/nav.js'].map((f) => [f, read(f)]);
const toolDir = path.join(SITE, 'src/tools');
for (const f of fs.readdirSync(toolDir).filter((x) => x.endsWith('.js')).sort()) scripts.push([`src/tools/${f}`, fs.readFileSync(path.join(toolDir, f), 'utf8')]);
const foundCss = find(css), foundEmoji = findEmoji(scripts), found = [...foundCss, ...foundEmoji];
const lower = process.argv.includes('--lower');
const base = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : (lower ? null : assert.fail('tests/style-ratchet.json is missing'));
const now = listOf(found);
const res = base ? compare(found, base) : { grew: [], fell: [] };
assert.ok(!res.grew.length, `design values grew. Use the token named, or take out as many others:\n${res.grew.join('\n')}`);
if (lower) { fs.writeFileSync(FILE, JSON.stringify(now, null, 1) + '\n'); console.log('style-ratchet: tests/style-ratchet.json written: ' + Object.entries(now).map(([k, v]) => `${k} ${v.length}`).join(', ')); process.exit(0); }
if (res.fell.length) console.log(`checks-note: style-ratchet: fewer than the list (${res.fell.join('; ')}): lower it with node tests/style-ratchet.test.mjs --lower`);

// ---------- each rule broken on purpose ----------
let n = 0;
const want = (rule, kind, re) => {
  const r = compare([...find(css + '\n' + rule), ...foundEmoji], now), line = css.split('\n').length + 1;
  assert.equal(r.grew.length, 1, `${rule}: one count must grow: ${JSON.stringify(r.grew)}`);
  assert.ok(r.grew[0].startsWith(KINDS[kind]) && r.grew[0].includes(`src/style.css:${line} `) && re.test(r.grew[0]), `${rule}: the message must name its line and a token: ${r.grew[0]}`); n++;
};
want('.zz { font-size: 19px; }', 'font', /19px .*var\(--fs-h3\)/);
want('.zz { font: 600 21px/1.2 var(--font-sans); }', 'font', /21px .*var\(--fs-h2\)/);
want('.zz { border-radius: 9px; }', 'radius', /9px .*var\(--r-md\)/);
want('.zz { border-top-left-radius: 14px; }', 'radius', /14px .*var\(--r-lg\)/);
want('.zz { color: #ff00aa; }', 'color', /#ff00aa/);
want('.zz { background: #15803d; }', 'color', /var\(--ok\)/); // (#2563eb is on the list already)
want('.zz { border-color: rebeccapurple red; }', 'color', /red/);
want('@media (min-width: 1px) { .zz { padding: 4px 7px; } }', 'space', /7px .*var\(--s2\)/);
want('.zz { margin: calc(-1 * 15px) 0 0; }', 'space', /15px .*var\(--s4\)/);
want('.zz { border-left: 5px solid var(--accent); }', 'bar', /5px left/);
want('.zz { box-shadow: inset 6px 0 0 var(--err); }', 'bar', /6px shadow/);
want('.zz { box-shadow: 0 8px 30px var(--line); }', 'shadow', /var\(--shadow-1\)/);
want('.zz { font: 600 calc(19px)/1.2 sans-serif; }', 'font', /calc\(19px\) .*var\(--fs-h3\)/);
want('.zz { font: clamp(1rem, 2vw, 19px) sans-serif; }', 'font', /clamp\(.*var\(--fs-h3\)/);
want('.zz { font-size: var(--fs-sm, 19px); }', 'font', /var\(--fs-sm, 19px\)/);
want('.zz { font-size: x-large; }', 'font', /x-large/);
want('.zz { border-radius: var(--r-md, 9px); }', 'radius', /var\(--r-md, 9px\)/);
want('.zz { color: crimson; }', 'color', /crimson/);
want('.zz { background: linear-gradient(tomato, var(--bg)); }', 'color', /tomato/);
want('.zz { --c: #ff00aa; color: var(--c); }', 'color', /#ff00aa/);
want(':root .zz { color: #ff00aa; }', 'color', /#ff00aa/);
want(':root[data-theme=x] { --line: #ff00aa; }', 'color', /#ff00aa/);
want('.zz { padding: 0.7rem; }', 'space', /0\.7rem .*var\(--s3\)/);
want('.zz { margin: 1.1em; }', 'space', /1\.1em .*var\(--s4\)/);
want('.zz { padding: var(--s2, 7px); }', 'space', /7px .*var\(--s2\)/);
want('.zz { border: solid var(--accent); border-width: 0 0 0 5px; }', 'bar', /5px left/);
want('.zz { border-left: .4rem solid var(--accent); }', 'bar', /6\.4px left/);
want('.zz { border-right: thick solid var(--accent); }', 'bar', /5px right/);
want('.zz { border-left: solid var(--accent); }', 'bar', /3px left/);
want('.zz { box-shadow: 0 .5rem 2rem var(--line); }', 'shadow', /2rem/);
want('.zz { filter: grayscale(1) drop-shadow(0 8px 12px var(--line)); }', 'shadow', /drop-shadow\(0 8px 12px/);
for (const rule of ['.zz { font-size: var(--fs-sm); border-radius: var(--r-md) 0; color: var(--fg); padding: 0 12px var(--s4); }', '.zz { border-left: 1px solid var(--line); box-shadow: var(--shadow-1); }', '.zz::after { content: "#fff 7px"; } /* color: #123456; padding: 7px */',
  '.zz { grid-area: red-box; padding: 0; border-left: 3px solid transparent; }', '.zz { padding: 1rem .5rem; border-width: 3px; font: inherit; }', '.zz { animation: snow 1s; font-family: Linen; transition: color .1s; }',
  '.zz a[href="#add"] { fill: url(#bad); mask: url(#fade) 7px; }', `.zz-split { padding: ${foundCss.find((x) => x.kind === 'space').value} 0; color: #fff; }`]) { assert.deepEqual(compare([...find(css + '\n' + rule), ...foundEmoji], now).grew, [], `${rule}: nothing grew`); n++; }
// a place taken out makes room for one other; a rule renamed or moved changes nothing; fewer is said
const some = foundCss.find((x) => x.kind === 'bar');
assert.deepEqual(compare(found.filter((x) => x !== some), now), { grew: [], fell: [`${KINDS.bar}: ${now.bar.length} -> ${now.bar.length - 1}`] }); n++;
assert.deepEqual(compare(found.map((x) => (x === some ? { ...x, place: '.renamed { border-left' } : x)), now), { grew: [], fell: [] }); n++;
assert.deepEqual(compare(found.filter((x) => x.value !== '13px' || x.kind !== 'space'), now).fell, now.space.includes('13px') ? [`${KINDS.space}: ${now.space.length} -> ${now.space.length - 1}`] : []); n++;
const smile = compare([...foundCss, ...findEmoji([...scripts, ['tools.mjs', "const a = 1; // \u{1F600} in a note\n// \u{1F600}\n  hint: 'Done \u{1F389}',"]])], now);
assert.ok(smile.grew.length === 1 && smile.grew[0].includes('tools.mjs:3 \u{1F389}') && !smile.grew[0].includes('\u{1F600}'), smile.grew.join()); n++;
assert.deepEqual(findEmoji([['tools.mjs', "x = 'Left ↔ right, open ↗, row ↩ 2, ✓ done, ©'"]]), []); assert.equal(findEmoji([['tools.mjs', "x = '↔\uFE0F ✂ ⭐'"]]).length, 3); n += 2;
console.log(`style-ratchet: ${Object.entries(now).map(([k, v]) => `${k} ${v.length}`).join(', ')}, none over the list; ${n} cases judged as written`);
