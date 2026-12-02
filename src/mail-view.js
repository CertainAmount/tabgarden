// Email File Viewer: what the page and its worker do with the values of a message, apart from the DOM, so Node runs
// the same code (tests/mail-view.mjs). Every function here takes text that came from a mail file, and each one goes
// over it once: loops with indexOf and slice, no regular expression that could go back over the text, and a length
// cut before any work (tests/mail-view.mjs times them on inputs made of 100,000 and 300,000 opening tokens).
// The worker (src/mail-worker.js) uses all of it; the page uses cleanLine, addressText, dateLines, linkOf, safeName,
// uniqueNames on the short values the worker gives it.

// lengths of what is shown (characters)
export const LIMITS = { line: 1000, name: 240, header: 4000, headers: 300, link: 2048, addresses: 4000 };
// the largest file of each kind read (bytes): one message is read whole; an mbox is read in pieces (its index grows
// with the number of messages, not with the file: engines/mail/README.md)
export const SIZE = { message: 512 * 1024 * 1024, mbox: 8 * 1024 * 1024 * 1024 };

// characters that are not shown and could hide or reorder what is: C0 and C1 controls, direction marks and
// embeddings, zero-width characters, line and paragraph separators, the byte order mark
function invisible(c) {
  return c < 32 || (c >= 127 && c <= 159) || c === 0x061c || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2060 && c <= 0x206f) || c === 0xfeff;
}

/** One line for the page: invisible characters dropped, tabs and line breaks as spaces, at most max characters (an ellipsis after a cut). */
export function cleanLine(s, max = LIMITS.line) {
  if (s == null) return '';
  const str = String(s), src = str.slice(0, max * 4 + 16); // invisible characters may take room; more than that is not looked at
  const parts = [];
  let n = 0, run = 0, end = 0; // characters kept, start of the current run of visible characters, where the kept text ends
  const take = (to) => { const k = Math.min(to - run, max - n); if (k > 0) { parts.push(src.slice(run, run + k)); n += k; end = run + k; } };
  for (let i = 0; i < src.length && n < max; i++) {
    const c = src.charCodeAt(i);
    if (c === 9 || c === 10 || c === 13) { take(i); if (n < max) { parts.push(' '); n++; end = i + 1; } run = i + 1; }
    else if (invisible(c)) { take(i); run = i + 1; }
  }
  if (n < max) take(src.length);
  let more = str.length > src.length;
  for (let i = end; i < src.length && !more; i++) if (!invisible(src.charCodeAt(i))) more = true;
  const out = parts.join('');
  return more ? out.trimEnd() + '…' : out;
}

/** "Name <address>, Group: a, b;" for a list of { name, address } or { group, members }, cut at max characters. */
export function addressText(list, max = LIMITS.addresses) {
  if (!Array.isArray(list) || !list.length) return { text: '', count: 0 };
  const one = (a) => {
    const name = cleanLine(a.name || '', LIMITS.name), addr = cleanLine(a.address || (a.exchangeDn ? a.exchangeDn : ''), LIMITS.name);
    // a name with a comma or other separator is quoted, as it is written in the field, so "Second, Reader" stays one person
    let special = false;
    for (let i = 0; i < name.length && !special; i++) special = ',;:<>@"'.includes(name[i]);
    const shown = special ? `"${name.split('"').join('\\"')}"` : name;
    return name && addr && name !== addr ? `${shown} <${addr}>` : shown || (addr ? addr : '');
  };
  let text = '', count = 0, shown = 0;
  const add = (s) => { if (text.length > max) return false; text += (text && !text.endsWith(': ') ? ', ' : '') + s; shown++; return true; };
  for (const a of list) {
    if (a && Array.isArray(a.members)) {
      count += a.members.length || 0;
      if (text.length <= max) {
        text += (text ? ', ' : '') + cleanLine(a.group || '', LIMITS.name) + ': ';
        for (const m of a.members) if (!add(one(m))) break;
        if (text.length <= max) text += ';';
      }
    } else if (a) { count++; add(one(a)); }
  }
  if (text.length > max) text = text.slice(0, max) + '…';
  return { text, count, shown };
}

const pad = (n) => String(n).padStart(2, '0');
/** "UTC+09:00" for an offset in minutes. */
export function offsetText(min) {
  const s = min < 0 ? '-' : '+', a = Math.abs(min);
  return `UTC${s}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}
const DATE = { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
/**
 * The two ways a date is shown: in the time zone of this device (timeZone undefined) or a given one, and as the
 * sender's clock read it (the offset written in the Date field). date: { iso, offset, text } from the engine.
 */
export function dateLines(date, timeZone, locale = 'en-US') {
  if (!date) return null;
  const t = date.iso ? Date.parse(date.iso) : NaN;
  if (Number.isNaN(t)) return { local: null, original: null, written: cleanLine(date.text || '', 200) };
  const local = new Intl.DateTimeFormat(locale, { ...DATE, timeZone, timeZoneName: 'short' }).format(t);
  const original = date.offset == null ? null : `${new Intl.DateTimeFormat(locale, { ...DATE, timeZone: 'UTC' }).format(t + date.offset * 60000)} (${offsetText(date.offset)})`;
  return { local, original, written: cleanLine(date.text || '', 200) };
}

/** A link address the frame passed up: cleaned, cut, and whether it is a web or mail address the page may offer. */
export function linkOf(href) {
  const url = cleanLine(String(href == null ? '' : href).slice(0, LIMITS.link), LIMITS.link).trim();
  const head = url.slice(0, 7).toLowerCase();
  return { url, web: head.startsWith('http:') || head.startsWith('https:') || head.startsWith('mailto:') };
}

/** A file name to save under: the last path segment, no invisible characters or characters systems refuse. */
export function safeName(name, fallback = 'attachment') {
  let s = cleanLine(name || '', LIMITS.name);
  if (s.endsWith('…')) s = s.slice(0, -1);
  const cut = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  if (cut >= 0) s = s.slice(cut + 1);
  let out = '';
  for (let i = 0; i < s.length; i++) { const ch = s[i]; out += '<>:"|?*'.includes(ch) ? '_' : ch; }
  let a = 0, b = out.length;
  while (a < b && (out[a] === ' ' || out[a] === '.')) a++;
  while (b > a && (out[b - 1] === ' ' || out[b - 1] === '.')) b--;
  out = out.slice(a, b);
  return out || fallback;
}

/** The same names made different for a ZIP: "a.pdf", "a (2).pdf". */
export function uniqueNames(names) {
  const seen = new Map(), out = []; // lower-case name -> how many have it (the next number to try)
  for (const n of names) {
    const low = n.toLowerCase();
    let name = n;
    const k0 = seen.get(low);
    if (k0) {
      const dot = n.lastIndexOf('.');
      const stem = dot > 0 ? n.slice(0, dot) : n, ext = dot > 0 ? n.slice(dot) : '';
      let k = k0;
      do { k++; name = `${stem} (${k})${ext}`; } while (seen.has(name.toLowerCase()));
      seen.set(low, k);
      seen.set(name.toLowerCase(), 1);
    } else seen.set(low, 1);
    out.push(name);
  }
  return out;
}

/**
 * For the result frame (src/xslt-frame.js): safeHtml's output without its <style> elements (returned as css) and
 * with its style attributes renamed data-tg-style, which the frame's script applies through CSSOM (the frame keeps
 * the page's policy, which refuses inline styles while parsing). The input is safeHtml's output: text and attribute
 * values are escaped there, so every '<' starts a tag, a tag ends at the next '>', and a style element ends at the
 * next "</style>". One pass.
 */
export function forFrame(html) {
  const css = [], out = [];
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) { out.push(html.slice(i)); break; }
    out.push(html.slice(i, lt));
    const gt = html.indexOf('>', lt);
    if (gt === -1) { out.push(html.slice(lt)); break; }
    const c6 = html.charCodeAt(lt + 6);
    if ((gt === lt + 6 || c6 === 32) && html.slice(lt + 1, lt + 6).toLowerCase() === 'style') {
      const close = html.indexOf('</style>', gt + 1);
      css.push(html.slice(gt + 1, close === -1 ? n : close));
      i = close === -1 ? n : close + 8;
      continue;
    }
    const tag = html.slice(lt, gt + 1); // searched on its own: a search in the whole text would go past the tag every time
    out.push(tag.indexOf(' style="') === -1 ? tag : tag.split(' style="').join(' data-tg-style="'));
    i = gt + 1;
  }
  return { html: out.join(''), css };
}

// the same escaping as the engine's escapeHtml (src/mail/html.js), here so the page does not load the HTML reader to show a message
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// the header block put into the frame for printing and into the saved HTML: From, To, Cc, Date and Subject as text.
// Its class starts with mail-, which safeHtml takes out of mail and refuses in mail selectors, so mail CSS cannot pick it by class.
export function headBlock(m, labels, visible) {
  const rows = [];
  for (const [k, v] of [['from', m.fromText], ['to', m.toText], ['cc', m.ccText], ['date', m.dateText], ['subject', m.subject]]) if (v) rows.push(`<tr><th>${esc(labels[k])}</th><td>${esc(v)}</td></tr>`);
  return `<div class="mail-print-head${visible ? ' mail-print-shown' : ''}"><table>${rows.join('')}</table></div>`;
}
export const HEAD_CSS = '.mail-print-head.mail-print-head{display:none!important}' +
  '@media print{html body .mail-print-head.mail-print-head{display:block!important;font:12pt/1.4 system-ui,sans-serif!important;color:#000!important;background:#fff!important;border-bottom:1px solid #000!important;margin:0 0 12pt!important;padding:0 0 6pt!important}' +
  'html body .mail-print-head.mail-print-head th{text-align:left!important;padding:0 8pt 0 0!important;vertical-align:top!important}}' +
  'html body .mail-print-head.mail-print-shown.mail-print-shown{display:block!important;font:14px/1.4 system-ui,sans-serif;border-bottom:1px solid #999;margin:0 0 12px;padding:0 0 8px}' +
  '.mail-print-shown th{text-align:left;padding:0 8px 0 0;vertical-align:top}';
export const TEXT_CSS = 'body{margin:12px;font:15px/1.5 system-ui,sans-serif;color:#111;background:#fff}pre.mail-text-part{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}';

/** The plain text of a message as a frame document (head: the header block for printing). */
export function textDocument(text, head = '') {
  return { html: `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${head}<pre class="mail-text-part">${esc(text || '')}</pre></body></html>`, css: [TEXT_CSS, HEAD_CSS] };
}

/** The saved HTML: the header block, then the body as shown (safeHtml's output), with a policy that loads nothing. */
export function savedHtml(m, labels, view) {
  const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">';
  const body = view ? view.pictureStyle + view.html : `<pre class="mail-text-part" style="white-space:pre-wrap">${esc(m.text || '')}</pre>`;
  return `<!DOCTYPE html>\n<html><head><meta charset="utf-8">${policy}<title>${esc(m.subject || '')}</title><style>${HEAD_CSS}</style></head><body>\n${headBlock(m, labels, true)}\n${body}\n</body></html>\n`;
}

/** The saved text: the header lines, a blank line, the text of the body. */
export function savedText(m, labels) {
  const lines = [];
  for (const [k, v] of [['from', m.fromText], ['to', m.toText], ['cc', m.ccText], ['date', m.dateText], ['subject', m.subject]]) if (v) lines.push(`${labels[k]}: ${v}`);
  return lines.join('\n') + '\n\n' + (m.text || '') + (m.text && !m.text.endsWith('\n') ? '\n' : '');
}
