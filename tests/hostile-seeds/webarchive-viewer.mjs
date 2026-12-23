// Hostile seed of webarchive-viewer (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { te, cat, be32 } from './common.mjs';
import { pageCode, workerJob } from './limits.mjs';
import { pageNotes } from '../../src/webarchive/notes.js';
import { READ_LIMITS as R } from '../../src/webarchive/read.js';
import { LIMITS as P } from '../../src/webarchive/plist.js';
// Webarchive (Safari): a binary property list (bplist00) whose page (WebMainResource's WebResourceData) is the body,
// with one picture beside it; objects in order, 2-byte references, 4-byte offsets
export function webarchive(body) {
  const objs = [];
  const add = (b) => objs.push(b instanceof Uint8Array ? b : Uint8Array.from(b)) - 1;
  const str = (t) => { const b = te.encode(t); return add(b.length < 15 ? cat([0x50 | b.length], b) : cat([0x5f, 0x10, b.length], b)); };
  const data = (b) => add(cat([0x4f, 0x12], be32(b.length), b));
  const dict = (pairs) => add(cat([0xd0 | pairs.length], ...pairs.map((p) => [p[0] >> 8, p[0] & 255]), ...pairs.map((p) => [p[1] >> 8, p[1] & 255])));
  const K = { url: str('WebResourceURL'), data: str('WebResourceData'), mime: str('WebResourceMIMEType'), enc: str('WebResourceTextEncodingName') };
  const main = dict([[K.url, str('https://example.test/p.html')], [K.data, data(body)], [K.mime, str('text/html')], [K.enc, str('UTF-8')]]);
  const pic = dict([[K.url, str('https://example.test/a.png')], [K.data, data([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])], [K.mime, str('image/png')]]);
  const subs = add(cat([0xa1], [pic >> 8, pic & 255]));
  const top = dict([[str('WebMainResource'), main], [str('WebSubresources'), subs]]);
  const offs = []; let at = 8;
  for (const o of objs) { offs.push(at); at += o.length; }
  const trailer = new Uint8Array(32); trailer[6] = 4; trailer[7] = 2;
  const dv = new DataView(trailer.buffer); dv.setBigUint64(8, BigInt(objs.length)); dv.setBigUint64(16, BigInt(top)); dv.setBigUint64(24, BigInt(at));
  return cat('bplist00', ...objs, ...offs.map(be32), trailer);
}
// MHTML (RFC 2557): a multipart/related message whose page part (8bit) is the body, with one picture part
export function mht(body) {
  return cat('MIME-Version: 1.0\r\nContent-Type: multipart/related; boundary="b"; type="text/html"\r\n\r\n--b\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\nContent-Location: https://example.test/p.html\r\n\r\n',
    body, '\r\n--b\r\nContent-Type: image/png\r\nContent-Location: https://example.test/a.png\r\n\r\n\x89PNG\r\n--b--\r\n');
}

// ---------- pages that try each way a page's own text goes into the frame (2026-12-23) ----------
// What src/webarchive/page.js, css.js and drawing.js carry over by themselves (safeHtml sees the result, not these): data:
// pictures, sheets and fonts, classes and ids, attributes a style rule compares, attr() values, the attributes of <html> and
// <body>, sizes, drawings with what they use, form fields, formulas. Each body asks for https://outside.test, runs
// 'door' if it can, or tries to end the element or the string it is put in. tests/webarchive.mjs makes each page and reads the result;
// tests/webarchive-e2e.cjs opens each one (webarchive(body)) and sees that nothing ran, was asked for or moved.
const b64 = (s) => Buffer.from(s).toString('base64');
const RUN = "parent.postMessage('door','*')", OUT = 'https://outside.test/';
const evil = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="30" height="30" onload="${RUN}"><script>${RUN}</script><style>@import url(${OUT}i.css);rect{fill:url(${OUT}f.svg#a)}</style><image xlink:href="${OUT}p.png" width="9" height="9"/><foreignObject width="30" height="30"><iframe xmlns="http://www.w3.org/1999/xhtml" src="${OUT}"/></foreignObject><rect width="20" height="20"/></svg>`;
const END = `"></style></title><script>${RUN}</script><img src=x onerror="${RUN}"><style x="`, ENDQ = END.replace(/"/g, '&quot;');
export const doors = {
  'data: picture': `<img src="data:image/svg+xml;base64,${b64(evil)}"><img src='data:image/svg+xml,${encodeURIComponent(evil)}'><img srcset="data:image/svg+xml;base64,${b64(evil)} 2x"><object data="data:image/svg+xml;base64,${b64(evil)}"></object><embed src="data:image/svg+xml;base64,${b64(evil)}">`,
  'data: page': ['iframe src', 'frame src', 'object data', 'embed src', 'img src', 'a href', 'link rel="stylesheet" href'].map((x) => `<${x}="data:text/html;base64,${b64(`<script>${RUN}</script>`)}">x</${x.split(' ')[0]}>`).join(''),
  'data: sheet': `<link rel="stylesheet" href="data:text/css;base64,${b64(`@import url(${OUT}a.css);p{background:url(${OUT}b.png)}@font-face{font-family:"x;}p{position:fixed}";src:url(data:font/woff2;base64,d09GMg==)}@font-face{font-family:y;src:url(${OUT}y.woff2)}p::after{content:"</style><script>${RUN}</script>"}#z[data-x]>b{color:red}`)}"><style>@import "data:text/css,p{background:url(${OUT}c.png)}";p{background:image-set("${OUT}d.png" 1x);cursor:url("data:image/svg+xml;base64,${b64(evil)}"),auto}</style><p>x</p>`,
  'names': `<style>.a\\3c \\/style\\3e{color:red}[data-x="\\3c /style\\3e\\3c script\\3e"]{color:red}[data-x='${END.replace(/'/g, '').replace(/</g, '\\3c ')}']{color:red}[class~="}"]{color:red}</style><p class="${ENDQ} a}b wa-hidden mail-x wa-e-svg" id="${ENDQ}" data-x="${ENDQ}" lang="${ENDQ}">x</p><a href="#${ENDQ}">y</a><x-${'y'.repeat(300)} class="z">w</x-${'y'.repeat(300)}><my:el onclick="${RUN}">v</my:el>`,
  'attr()': `<style>p{--u:attr(data-u);background:attr(data-u);background-image:attr(data-u url)}p::before{content:attr(data-e) attr(data-u) attr(onclick)}</style><p data-u="url(${OUT}u.png)" data-e="${ENDQ};}p{background:url(${OUT}e.png)}/*" onclick="${RUN}">x</p>`,
  'html and body': `<html class="${ENDQ}" id="${ENDQ}" lang="${ENDQ}" dir="${ENDQ}" style="background:url(${OUT}h.png);}*{position:fixed" onload="${RUN}"><body bgcolor="red;background:url(${OUT}g.png)" text="${ENDQ}" link="}*{position:fixed}" background="${OUT}b.png" onload="${RUN}" onpageshow="${RUN}" style="position:fixed;background:url(javascript:${RUN})">x`,
  'sizes': ['img', 'svg', 'video', 'canvas', 'iframe', 'object', 'input type=image'].map((x) => `<${x} width="9}*{position:fixed}" height="${ENDQ}" style="width:9px;}*{position:fixed" src="${OUT}s"></${x.split(' ')[0]}>`).join(''),
  'drawing': `${evil.replace(/<iframe[^>]*>/, '')}<svg onload="${RUN}"><symbol id="a"><script>${RUN}</script><set attributeName="href" to="javascript:${RUN}" onbegin="${RUN}"/><rect width="9" height="9" onclick="${RUN}" style="fill:url(${OUT}q)"/></symbol></svg><svg width="9" height="9"><use href="#a" onload="${RUN}"/><use href="${OUT}s.svg#b"/><use href="data:image/svg+xml;base64,${b64(evil)}#a"/><a href="javascript:${RUN}"><text>t</text></a><foreignObject><p onclick="${RUN}">p<img src=x onerror="${RUN}"><iframe srcdoc="<script>${RUN}</script>"></iframe></p></foreignObject><title></svg><script>${RUN}</script></title><path d="${ENDQ}"/></svg><svg><p>out</p><script>${RUN}</script>${evil}`,
  'fields': `<form action="${OUT}f" onsubmit="${RUN}"><input autofocus onfocus="${RUN}" value="${ENDQ}"><input type="submit" formaction="${OUT}g" value="</acronym><script>${RUN}</script>"><input type="image" src="${OUT}i.png" onerror="${RUN}"><button formaction="javascript:${RUN}">b</button><select onchange="${RUN}"><option value="1">&lt;script&gt;${RUN}&lt;/script&gt;</option></select><textarea autofocus onfocus="${RUN}"></p><script>${RUN}</script></textarea><isindex action="${OUT}x"><keygen></form>`,
  'left out': `<video src="${OUT}v" poster="${OUT}p" autoplay onloadstart="${RUN}"><source src="${OUT}w" onerror="${RUN}"></video><audio src="${OUT}a" autoplay></audio><object data="${OUT}o" type="application/x-shockwave-flash"><script>${RUN}</script><img src="${OUT}z" onerror="${RUN}"></object><applet code="A" codebase="${OUT}">x</applet><portal src="${OUT}q"></portal><fencedframe src="${OUT}q"></fencedframe><map><area href="javascript:${RUN}" onclick="${RUN}"></map><iframe srcdoc="<script>${RUN}</script>" onload="${RUN}"></iframe><math><mtext><img src=x onerror="${RUN}"></mtext><annotation-xml encoding="text/html"><script>${RUN}</script></annotation-xml><mi href="javascript:${RUN}">&lt;script&gt;</mi></math><template shadowrootmode="open"><script>${RUN}</script><img src=x onerror="${RUN}"></template><xmp><script>${RUN}</script></xmp><plaintext><script>${RUN}</script>`,
  'HTML in a drawing': `<svg width="9" height="9"><foreignObject><form action="${OUT}f"><button formaction="javascript:${RUN}">b</button><img src="data:image/svg+xml;base64,${b64(evil)}" onerror="${RUN}"><img src="${OUT}p.png" srcset="${OUT}q.png 2x"><table background="${OUT}t.png"><tr><td onclick="${RUN}">t</table><video src="${OUT}v" autoplay></video><iframe src="${OUT}w"></iframe><link rel="stylesheet" href="${OUT}l.css"><base href="${OUT}"><meta http-equiv="refresh" content="0;url=${OUT}r"><a href="javascript:${RUN}">a</a><object data="${OUT}o"></object><style>@import "${OUT}m.css"</style><noscript><img src="${OUT}n"></noscript><math><mi href="javascript:${RUN}">m</mi></math><x-y data-x="${ENDQ}" title="${ENDQ}">z</x-y></form></foreignObject></svg>`,
  'box words': `<style>@media screen and (<acronym class="wa-box") {p{}}</style><style>.a::before{content:"<acronym class=\\"wa-box\\">qaaaaaaaaaabox0_"}</style><iframe src="${OUT}a" name="${ENDQ}"></iframe><acronym class="wa-box">qbox0_</acronym>`,
  'cover': `<style>dialog,form,my-x,.z{position:fixed!important;inset:0;z-index:9}svg{position:sticky}:root{position:fixed}</style><dialog open>d</dialog><form style="position:fixed;inset:0">f</form><my-x style="position:fixed">m</my-x>`,
};
// the same ways at two sizes, for the time of makePage (tests/webarchive.mjs, section 5): each is n marks long. Not only
// opening tags: end tags that fit none of the open elements, and lists that every element looks through (review
// 2026-12-23: such end tags made the reader go through all open elements for each of them)
export const doorShapes = {
  '<use> of one shape': (n) => '<svg><symbol id="a"><path d="M0 0"/></symbol></svg>' + Array.from({ length: n / 10 }, (_, i) => `<svg><use href="#a" x="${i}"/></svg>`).join(''),
  '<use> in a chain': (n) => '<svg>' + Array.from({ length: n / 4 }, (_, i) => `<symbol id="a${i}"><use href="#a${i + 1}"/></symbol>`).join('') + '</svg><svg><use href="#a0"/></svg>',
  '<svg> not closed': (n) => '<svg><path/>'.repeat(n),
  '</x> in <svg>': (n) => '<svg>' + '</x>'.repeat(n),
  '<g> n, </x> n': (n) => '<svg>' + '<g>'.repeat(n / 2) + '</x>'.repeat(n / 2),
  '<g:a> n, </x> n': (n) => '<svg><g:a>' + '<g:a>'.repeat(n / 2) + '</x>'.repeat(n / 2),
  'HTML in <svg> n, </x> n': (n) => '<svg><foreignObject>' + '<form><b>'.repeat(n / 4) + '</x>'.repeat(n / 2),
  '<mrow> n, </x> n': (n) => '<math>' + '<mrow>'.repeat(n / 2) + '</x>'.repeat(n / 2),
  '<div> n, </x> n': (n) => '<div>'.repeat(n / 2) + '</x>'.repeat(n / 2),
  '<span> n <div> </span> n': (n) => '<span>'.repeat(n / 2) + '<div>' + '</span>'.repeat(n / 2),
  '<video> <b> n, </x> n': (n) => '<video>' + '<b>'.repeat(n / 2) + '</x>'.repeat(n / 2),
  '<select> <b> n, </x> n': (n) => '<select><option>' + '<b>'.repeat(n / 2) + '</x>'.repeat(n / 2),
  '<div><video></div>': (n) => '<div><video></div>'.repeat(n / 3),
  '<object classid> n, </x> n': (n) => '<object classid="a">x'.repeat(n / 2) + '</x>'.repeat(n / 2),
  '<use> of shapes inside each other': (n) => '<svg><defs>' + Array.from({ length: n / 40 }, (_, i) => `<g id="d${i}">`).join('') + '</defs></svg>' + Array.from({ length: n / 40 }, (_, i) => `<svg><use href="#d${i}"/></svg>`).join(''),
  '<source> n, <img> n': (n) => '<picture>' + '<source srcset="a.png 1x">'.repeat(n / 10) + '<img src="b.png">'.repeat(n / 10),
  '[data-x*=]': (n) => '<style>' + Array.from({ length: n / 200 }, (_, i) => `[data-x*="a${i}"]{color:red}`).join('') + '</style>' + '<p data-x="abcdefgh">'.repeat(n / 200),
  '[a="': (n) => '<style>' + '[a="'.repeat(n) + '{}</style>',
  ':not(': (n) => '<style>' + ':not('.repeat(n) + '{}</style>',
  'image-set(': (n) => '<style>' + 'a{b:image-set('.repeat(n) + '</style>',
  '<object classid>': (n) => '<object classid="a">x'.repeat(n),
  '<select>': (n) => '<select><option>a'.repeat(n),
  '<math>': (n) => '<math><mfrac><mi>'.repeat(n / 3),
  'data:': (n) => '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">'.repeat(n / 3),
};

// ---------- over the limits of src/webarchive (tests/hostile.mjs over) ----------
// an XML property list: a web archive whose page dictionary has the keys given after its page
const xml = (inner) => te.encode(`<?xml version="1.0" encoding="UTF-8"?><plist version="1.0">${inner}</plist>`);
const res = (url) => `<dict><key>WebResourceURL</key><string>${url}</string><key>WebResourceMIMEType</key><string>text/html</string><key>WebResourceData</key><data>PHA+YTwvcD4=</data></dict>`;
const archive = (more = '') => `<dict><key>WebMainResource</key>${res('https://a.test/')}${more}</dict>`;
// frames inside frames, n deep
const frames = (n) => { let s = archive(); for (let i = 0; i < n; i++) s = archive(`<key>WebSubframeArchives</key><array>${s}</array>`); return s; };
// the page's sentence for a refusal (src/tools/webarchive-viewer.js sentence(), run as the page has it) and its note of
// an archive's notice alone (the page's notesOf, with src/webarchive/notes.js pageNotes, on the main page of an archive that counted nothing)
const page = () => pageCode('webarchive-viewer', ['QUIET', 'LIMIT_WHAT', 'limitSize', 'sentence', 'notesOf'], { pageNotes });
const refused = async (o) => { const e = o.value && o.value.error; return e ? (await page()).sentence(e, 'a.webarchive') : null; };
const nothing = new Proxy({}, { get: (_, k) => (k === 'picturesNotShownKinds' ? [] : 0) });
const noted = (code) => async (o) => { const n = o.value && !o.value.error && (o.value.notices || []).find((x) => x.code === code); if (!n) return null; return (await page()).notesOf({ counts: nothing, blocked: nothing, frame: 0 }, [n]).map((x) => x.text).join(' ') || null; };
const limit = { code: 'limit' };
export const over = {
  limits: ['src/webarchive/read.js#READ_LIMITS', 'src/webarchive/plist.js#LIMITS'],
  // the worker's check of the file's size before it reads it (src/webarchive-worker.js open), said by the page (sentence)
  sizeFirst: { 'READ_LIMITS.size': { what: 'this tool reads in a browser tab', name: 'a.webarchive', check: async (file) => { const r = await workerJob('src/webarchive-worker.js', { type: 'open', file, labels: {} }); return r.error ? (await page()).sentence(r.error, 'a.webarchive') : null; } } },
  cases: {
    'READ_LIMITS.size': 'skip: more than 100 MB of input would be needed (1 GiB); the page refuses a file over it from its size before reading it',
    'READ_LIMITS.resources': { ...limit, what: 'more files than', make: () => xml(archive(`<key>WebSubresources</key><array>${Array.from({ length: R.resources }, (_, i) => res('https://a.test/' + i)).join('')}</array>`)), says: refused },
    // the page's note (src/webarchive/notes.js), from the archive's notice
    // (two chains of frames one level too deep, counted; under: one chain as deep as the limit)
    'READ_LIMITS.frameDepth': { cut: true, what: 'Frames inside frames', count: 2, make: () => xml(archive(`<key>WebSubframeArchives</key><array>${frames(R.frameDepth)}${frames(R.frameDepth)}</array>`)), under: () => xml(frames(R.frameDepth)),
      says: noted('frames-too-deep') },
    // a binary property list whose trailer counts one object more than are read
    'LIMITS.objects': { ...limit, what: 'more entries in its property list than', make: () => { const t = new Uint8Array(32); t[6] = 1; t[7] = 1; t.set(be32(P.objects + 1), 12); t[31] = 8; return cat('bplist00', [0x08], t); }, says: refused },
    'LIMITS.depth': { ...limit, what: 'more levels of nesting than', make: () => xml('<array>'.repeat(P.depth + 2) + '</array>'.repeat(P.depth + 2)), says: refused },
    'LIMITS.xmlTokens': { ...limit, what: 'more XML tokens in its property list than', make: () => xml('<array>' + '<true/>'.repeat(P.xmlTokens) + '</array>'), says: refused },
  },
};
