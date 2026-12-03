// Text from an input file written into a result file: what each kind of place may hold, by a list of what is allowed
// (never by a list of a few bad characters to take out: each such list missed one, 2026-12-03). One function per kind
// of place; each says which review of 2026-12-03 found the hole it closes. No DOM here: the pages, the workers and the
// Node tests (tests/safe-out.mjs) use it.
//
//   XML                 xmlText, xmlAttr (no _xHHHH_ rule: core.xml, relationships), xmlCanHold
//   .xlsx strings       xlsxText, xlsxAttr (ST_Xstring: cells, headers, sheet names; _xHHHH_ for what XML cannot hold)
//   one line            oneLine, icsText (.ics TEXT values)
//   links               linkKind (web, file, relative or unsafe, judged after invisible characters are taken out)
//   CSS                 cssString, cssValue (a value in a saved page's style sheet, or nothing)
//   names               fileStem, uniqueNames (a file saved or a ZIP entry)
//   CSV                 csvFormula (a cell a spreadsheet may take as a formula)
import { formulaLike } from './csv-excel.js';

// ---------- XML ----------
// Characters XML 1.0 cannot hold at all (2.2 Char): C0 controls but tab, LF and CR; U+FFFE, U+FFFF; a half of a UTF-16
// pair without its other half.
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const NOT_XML_G = new RegExp(NOT_XML.source, 'g');
// & < > escaped; CR as &#13; (a parser turns a CR as written, and CR LF, into LF: XML 1.0 2.11)
const esc = (s) => String(s).replace(/[&<>\r]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&#13;'));
// whether text can be written in XML as it is (formula text, which has no _xHHHH_ rule: check, and keep the value instead)
// (XLS to XLSX review 2026-12-03, 1: formula text and headers had the same hole as cells)
export const xmlCanHold = (s) => !NOT_XML.test(String(s));
// XML text in a part with no _xHHHH_ rule: what XML cannot hold becomes U+FFFD (count it with xmlCanHold first)
// (XLS to XLSX review 2026-12-03, 1: a CR written as it is came back as LF)
export const xmlText = (s) => esc(s).replace(NOT_XML_G, '\ufffd');
// an attribute value there: also ", ' and the tab and LF a parser turns into spaces in attributes (XML 1.0 3.3.3)
// (XLS to XLSX review 2026-12-03, "link targets": a Relationship Target has no _xHHHH_ rule)
export const xmlAttr = (s) => xmlText(s).replace(/["'\t\n]/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------- .xlsx strings (ECMA-376 22.9.2.19 ST_Xstring) ----------
// cells, inline strings, headers and footers: what XML cannot hold as _xHHHH_, and a literal _xHHHH_ kept by writing its
// underscore as _x005F_ (XLS to XLSX review 2026-12-03, 1: CR came back as LF; the escape used there, same output)
const XSTRING_BAD = new RegExp(NOT_XML.source + '|_(?=x[0-9A-Fa-f]{4}_)', 'g');
export const xlsxText = (s) => esc(s).replace(XSTRING_BAD, (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`);
// an ST_Xstring attribute value (sheet names, number format codes): also " and the tab and LF of 3.3.3
export const xlsxAttr = (s) => xlsxText(s).replace(/["\t\n]/g, (c) => (c === '"' ? '&quot;' : `&#${c.charCodeAt(0)};`));

// ---------- one line ----------
// Every character a reader may take for a line end (CR, LF, NEL U+0085, U+2028, U+2029) and every other control
// character (C0 with tab, DEL, C1) becomes a space: a value from a file must not start a line of its own
// (Merge & Split ICS review 2026-12-03, 2nd round: a lone CR in a file name put BEGIN:VEVENT in the header)
export const oneLine = (t) => String(t).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ');
// a TEXT value of an .ics line (RFC 5545 3.3.11): one line, then backslash, semicolon and comma escaped
// (Merge & Split ICS review 2026-12-03, 2nd round: X-TABGARDEN-NOTE)
export const icsText = (t) => oneLine(t).replace(/[\\;,]/g, (c) => '\\' + c);

// ---------- links ----------
// Characters taken out before a link's scheme is read (a browser-like reader skips them): C0, space, DEL to NBSP, soft
// hyphen, joiners and marks of no width, direction marks, separators, variation selectors, the byte order mark,
// Hangul fillers
const INVISIBLE = /[\u0000-\u0020\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g;
export const WEB_SCHEMES = ['http', 'https', 'mailto', 'ftp'];
// 'web' (a scheme of `web`), 'file' (file:, \\host\share, C:\), 'network-path' (//host or /\host: a browser reads it
// as another host, so it is not a link within the file), 'relative' (no scheme) or 'unsafe' (any other scheme, or a
// control character anywhere in it): only the allowed are kept (XLS to XLSX review 2026-12-03, 2: " javascript:",
// "\x01javascript:", "java\tscript:", "java\nscript:" got past a pattern that read the scheme as written)
export function linkKind(target, { web = WEB_SCHEMES } = {}) {
  const t = String(target);
  if (/[\u0000-\u001f\u007f]/.test(t)) return 'unsafe';
  const bare = t.replace(INVISIBLE, '');
  if (/^\\\\/.test(bare) || /^[a-z]:[\\/]/i.test(bare)) return 'file';
  if (/^[\\/]{2}/.test(bare)) return 'network-path';
  const m = /^([^:/?#]*):/.exec(bare);
  if (!m) return 'relative';
  const scheme = m[1].toLowerCase();
  if (web.includes(scheme)) return 'web';
  return scheme === 'file' ? 'file' : 'unsafe';
}

// ---------- CSS ----------
// A font family name, or any other word put between quotes in a saved page's style sheet: letters, digits, spaces and
// - _ . only, else null (the value is not written at all) (Webarchive Viewer review 2026-12-03, 1: a form feed, a line
// end to CSS, got out of the quotes past a cleaning of \ " < > CR LF)
const CSS_WORD = /^[\p{L}\p{N} _.\-]{1,200}$/u;
export const cssString = (s) => (CSS_WORD.test(String(s)) ? `"${s}"` : null);
// a descriptor value written bare (font-weight: 400 700, unicode-range: U+0-7F, font-style: oblique 10deg): letters,
// digits, spaces and , . % + ? - only, else null (same review)
const CSS_VALUE = /^[A-Za-z0-9 ,.%+?\-]{0,200}$/;
export const cssValue = (s) => (CSS_VALUE.test(String(s)) ? String(s) : null);

// ---------- file names ----------
// Characters dropped from a name: direction marks and embeddings, joiners and spaces of no width, the byte order mark,
// soft hyphen, Arabic letter mark, Mongolian vowel separator, interlinear annotation marks
const NAME_INVISIBLE = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g;
// Windows device names (also with an extension, and with the superscript digits Windows treats as digits)
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/i;
const utf8 = new TextEncoder();
// The stem of a name to save a file under (the extension is added by the caller): no folder, none of the characters
// Windows or macOS refuse, no control character or line end, no invisible direction mark, no space or dot at either end,
// at most maxChars characters and maxBytes bytes of UTF-8 (so with a suffix it stays under the 255 bytes file systems
// allow), a Windows device name with "_" before it. ext: the extensions taken off the end first.
// (Merge & Split ICS review 2026-12-03, "names": 80 emoji were 320 bytes; Webarchive Viewer review 2026-12-03: device
// names with an extension, direction marks)
export function fileStem(name, { fallback = 'file', ext = null, maxChars = 80, maxBytes = 200 } = {}) {
  let s = String(name == null ? '' : name).replace(/^.*[\\/]/, '');
  if (ext) s = s.replace(ext, '');
  s = [...s.slice(0, maxChars * 5)].slice(0, maxChars).join('');
  // (a half of a UTF-16 pair alone is no character: "_", as the characters refused)
  s = s.replace(NAME_INVISIBLE, '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u2028\u2029]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '');
  if (!s) return fallback;
  if (DEVICE.test(s.split('.')[0].trim())) s = '_' + s;
  while (utf8.encode(s).length > maxBytes) s = [...s].slice(0, -1).join('');
  // cut there, it may end in a space or dot again (Windows drops those: the name would change)
  s = s.replace(/[\s.]+$/, '');
  return s || fallback;
}
// The same names made different, as a file system that ignores case, in either Unicode form, sees them: "a.png",
// "a (2).png" (Webarchive Viewer review 2026-12-03, "names": NFC/NFD and case pairs; one pass over the names)
export function uniqueNames(names) {
  const seen = new Set(), next = new Map(), out = [];
  const key = (x) => x.normalize('NFC').toLowerCase();
  for (const n of names) {
    let name = n;
    const k0 = key(n);
    if (seen.has(k0)) {
      const dot = n.lastIndexOf('.');
      const stem = dot > 0 ? n.slice(0, dot) : n, e = dot > 0 ? n.slice(dot) : '';
      let k = next.get(k0) || 2;
      do { name = `${stem} (${k++})${e}`; } while (seen.has(key(name)));
      next.set(k0, k);
    }
    seen.add(key(name));
    out.push(name);
  }
  return out;
}

// ---------- CSV ----------
// a cell a spreadsheet may take as a formula: = + - @ first, also after spaces, tabs and line breaks (a number such as
// -5 is not) (PDF Comments to Excel review 2026-12-03, F: " =1+1" and "\n=SUM(A1)" were not counted). The rule is
// csv-excel.js formulaLike, which every tool that counts such cells uses (one rule since 2026-12-03)
export const csvFormula = (v) => formulaLike(String(v));
