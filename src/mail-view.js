// Email File Viewer: what the page and its worker do with the values of a message, apart from the DOM, so Node runs
// the same code (tests/mail-view.mjs). Every function here takes text that came from a mail file, and each one goes
// over it once: loops with indexOf and slice, no regular expression that could go back over the text, and a length
// cut before any work (tests/mail-view.mjs times them on inputs made of 100,000 and 300,000 opening tokens).
// The worker (src/mail-worker.js) uses all of it; the page uses the short functions (dates,
// links, the notes block, the files of a ZIP) on the values the worker gives it.

// lengths of what is shown (characters)
export const LIMITS = { line: 1000, name: 240, header: 4000, headers: 300, link: 2048, addresses: 4000, saved: 4000000 }; // addresses: on the page; saved: of one field in a saved or printed copy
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

/**
 * "Name <address>, Group: a, b;" for a list of { name, address } or { group, members }: { text, count, shown }. Whole
 * addresses only, as many as fit in max characters (the first one in any case) and at most `most`: count - shown are left for the caller to say.
 */
export function addressText(list, max = LIMITS.addresses, most = Infinity) {
  if (!Array.isArray(list) || !list.length) return { text: '', count: 0 };
  const one = (a) => {
    const name = cleanLine(a.name || '', LIMITS.name), addr = cleanLine(a.address || (a.exchangeDn ? a.exchangeDn : ''), LIMITS.name);
    // a name with a comma or other separator is quoted, as it is written in the field, so "Second, Reader" stays one person
    let special = false;
    for (let i = 0; i < name.length && !special; i++) special = ',;:<>@"'.includes(name[i]);
    const shown = special ? `"${name.split('"').join('\\"')}"` : name;
    return name && addr && name !== addr ? `${shown} <${addr}>` : shown || (addr ? addr : '');
  };
  const parts = [];
  let size = 0, count = 0, shown = 0, full = false, first = true; // first: of the list, or of a group
  const put = (s, start = first) => { const t = (start ? '' : ', ') + s; parts.push(t); size += t.length; };
  const add = (a) => { const s = one(a); if (full || shown >= most || (shown && size + s.length + 2 > max)) { full = true; return false; } put(s); first = false; shown++; return true; };
  for (const a of list) {
    if (a && Array.isArray(a.members)) {
      count += a.members.length || 0;
      if (full || size > max) { full = true; continue; }
      put(cleanLine(a.group || '', LIMITS.name) + ': '); first = true;
      let k = 0;
      while (k < a.members.length && add(a.members[k])) k++;
      if (!full) { parts.push(';'); size++; }
      first = false;
    } else if (a) { count++; add(a); }
  }
  return { text: parts.join(''), count, shown };
}

/**
 * The people of one field for the page: addressText, and for a long list `first` (its first two or three, in at most 90
 * characters), which the page shows until the reader asks for the rest. Five or fewer short ones are shown as they are.
 */
export function people(list) {
  const a = addressText(list), first = a.count > 5 || a.text.length > 300 ? addressText(list, 90, 3) : null;
  return first && first.shown < a.count ? { ...a, first: { text: first.text, more: a.count - first.shown } } : a;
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

// the endings of files that have no name in the email, by their type
const ENDING = { 'text/calendar': 'ics', 'application/ics': 'ics', 'text/plain': 'txt', 'text/html': 'html', 'text/csv': 'csv', 'text/vcard': 'vcf', 'text/x-vcard': 'vcf', 'application/pdf': 'pdf', 'application/zip': 'zip',
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/tiff': 'tif', 'image/svg+xml': 'svg', 'message/delivery-status': 'txt', 'message/disposition-notification': 'txt',
  'application/pkcs7-mime': 'p7m', 'application/x-pkcs7-mime': 'p7m', 'application/pkcs7-signature': 'p7s', 'application/x-pkcs7-signature': 'p7s', 'application/pgp-signature': 'asc', 'application/pgp-encrypted': 'asc' };
const endingOf = (type) => (Object.prototype.hasOwnProperty.call(ENDING, type) ? '.' + ENDING[type] : '');
/** The name an attachment is saved under: its own, or "attachment-3.ics"; an invitation always ends in .ics, which calendar programs go by. */
export function attachmentName(name, type, k) {
  const s = name ? safeName(name) : `attachment-${k + 1}${endingOf(type)}`;
  return endingOf(type) === '.ics' && !s.toLowerCase().endsWith('.ics') ? s + '.ics' : s;
}

// what a type is called on the page: [key of the words in tools.mjs (evTypes), endings, types]. The words stand in for a
// type only when the file's name has an ending of that kind: a name and a type that disagree are shown as they are written
const KINDS = [
  ['pdf', 'pdf', 'application/pdf'], ['word', 'doc docx dot dotx', 'application/msword application/vnd.openxmlformats-officedocument.wordprocessingml.document application/vnd.openxmlformats-officedocument.wordprocessingml.template'],
  ['wordm', 'docm dotm', 'application/vnd.ms-word.document.macroenabled.12 application/vnd.ms-word.template.macroenabled.12'], ['excel', 'xls xlsx xlsb xlt xltx', 'application/vnd.ms-excel application/vnd.ms-excel.sheet.binary.macroenabled.12 application/vnd.openxmlformats-officedocument.spreadsheetml.sheet application/vnd.openxmlformats-officedocument.spreadsheetml.template'],
  ['excelm', 'xlsm xltm', 'application/vnd.ms-excel.sheet.macroenabled.12 application/vnd.ms-excel.template.macroenabled.12'], ['ppt', 'ppt pptx pps ppsx', 'application/vnd.ms-powerpoint application/vnd.openxmlformats-officedocument.presentationml.presentation application/vnd.openxmlformats-officedocument.presentationml.slideshow'],
  ['pptm', 'pptm ppsm', 'application/vnd.ms-powerpoint.presentation.macroenabled.12 application/vnd.ms-powerpoint.slideshow.macroenabled.12'], ['odt', 'odt', 'application/vnd.oasis.opendocument.text'], ['ods', 'ods', 'application/vnd.oasis.opendocument.spreadsheet'], ['odp', 'odp', 'application/vnd.oasis.opendocument.presentation'],
  ['rtf', 'rtf', 'application/rtf text/rtf'], ['hwp', 'hwp', 'application/x-hwp application/haansofthwp'], ['txt', 'txt log', 'text/plain'], ['csv', 'csv', 'text/csv'], ['html', 'html htm', 'text/html'], ['ics', 'ics', 'text/calendar application/ics'], ['vcf', 'vcf', 'text/vcard text/x-vcard'],
  ['jpg', 'jpg jpeg', 'image/jpeg'], ['png', 'png', 'image/png'], ['gif', 'gif', 'image/gif'], ['webp', 'webp', 'image/webp'], ['heic', 'heic heif', 'image/heic image/heif'], ['tif', 'tif tiff', 'image/tiff'], ['bmp', 'bmp', 'image/bmp'], ['svg', 'svg', 'image/svg+xml'],
  ['mp3', 'mp3', 'audio/mpeg'], ['wav', 'wav', 'audio/wav audio/x-wav'], ['m4a', 'm4a', 'audio/mp4 audio/x-m4a'], ['mp4', 'mp4', 'video/mp4'], ['mov', 'mov', 'video/quicktime'], ['zip', 'zip', 'application/zip application/x-zip-compressed'], ['xml', 'xml', 'application/xml text/xml'], ['json', 'json', 'application/json'],
  ['eml', 'eml', 'message/rfc822'], ['msg', 'msg', 'application/vnd.ms-outlook'],
];
const KIND_OF = new Map(KINDS.flatMap(([key, ends, types]) => types.split(' ').map((t) => [t, { key, ends: ends.split(' ') }])));
/** The key of the words for an attachment's type, '' when the type is not known here or the name has another ending. */
export function typeKey(type, name) {
  const k = KIND_OF.get(String(type).toLowerCase()), dot = String(name).lastIndexOf('.');
  return k && dot !== -1 && k.ends.includes(String(name).slice(dot + 1).toLowerCase()) ? k.key : '';
}
/** A file name for a line of several: a long one keeps its start and its end, which says what kind of file it is. */
export function shortName(name, max = 40) {
  const c = [...String(name)]; // (by character: a pair of code units is not cut)
  return c.length <= max ? String(name) : c.slice(0, max - 15).join('') + '…' + c.slice(-14).join('');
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
/** Put an engine notice on the page's list: one entry per code, with how many there were and the first one's numbers and words (its sentence needs them: a limit, a name). */
export function addNotice(list, n) {
  const have = list.find((x) => x.code === n.code);
  if (have) { have.count++; return; }
  const kept = { code: n.code, count: 1 };
  for (const [k, v] of Object.entries(n)) if (typeof v === 'number') kept[k] = v; else if (['class', 'value', 'charset', 'type', 'kind', 'protocol'].includes(k) && typeof v === 'string') kept[k] = cleanLine(v, 100);
  list.push(kept);
}

/** One header field for the saved and printed copies: the whole list, or as much as LIMITS.saved holds and how many more there are. */
export function savedAddresses(list, labels) {
  const a = addressText(list, LIMITS.saved);
  return a.count > a.shown ? `${a.text} ${String(labels.more || '(+{n})').split('{n}').join(String(a.count - a.shown))}` : a.text;
}
// the header lines of the saved and printed copies, in the order they are written
const HEAD_LINES = (m) => [['from', m.fromText], ['sender', m.senderText], ['to', m.toText], ['cc', m.ccText], ['bcc', m.bccText], ['replyTo', m.replyToText], ['date', m.dateText], ['subject', m.subject]].filter(([, v]) => v);
// the header block put into the frame for printing and into the saved HTML: the header lines as text.
// Its class starts with mail-, which safeHtml takes out of mail and refuses in mail selectors, so mail CSS cannot pick it by class.
export function headBlock(m, labels, visible) {
  const rows = HEAD_LINES(m).map(([k, v]) => `<tr><th>${esc(labels[k])}</th><td>${esc(v)}</td></tr>`);
  return `<div class="mail-print-head${visible ? ' mail-print-shown' : ''}"><table>${rows.join('')}</table></div>`;
}
// Its rules are all !important, in a layer with no name that stands before the mail's rules: such a rule outranks every
// !important rule of the mail whatever that one's selector weighs (div:not(#a#b#c){display:none!important} would take the
// sender out of a print), and no rule of the mail can be put into a layer that has no name. (all does not reach direction and unicode-bidi.)
export const HEAD_CSS = '@layer{' +
  '.mail-print-head{all:initial!important;display:none!important;visibility:visible!important;color:#000!important;background:#fff!important}' +
  '.mail-print-head.mail-print-shown{display:block!important;font:14px/1.4 system-ui,sans-serif!important;border-bottom:1px solid #999!important;margin:0 0 12px!important;padding:0 0 8px!important}' +
  '@media print{.mail-print-head.mail-print-head{display:block!important;font:12pt/1.4 system-ui,sans-serif!important;border-bottom:1px solid #000!important;margin:0 0 12pt!important;padding:0 0 6pt!important}}' +
  '.mail-print-head *{all:revert!important}.mail-print-head,.mail-print-head *{direction:ltr!important;unicode-bidi:isolate!important}.mail-print-head th{text-align:left!important;padding:0 8px 0 0!important;vertical-align:top!important}' +
  ['.mail-print-head', '.mail-print-head *', 'mail-link-url'].flatMap((x) => [`${x}::before`, `${x}::after`]).join() + '{content:none!important}}';
export const TEXT_CSS = 'body{margin:12px;font:15px/1.5 system-ui,sans-serif;color:#111;background:#fff}pre.mail-text-part{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}';

/** The plain text of a message as a frame document (head: the header block for printing). */
export function textDocument(text, head = '') {
  return { html: `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${head}<pre class="mail-text-part">${esc(text || '')}</pre></body></html>`, css: [TEXT_CSS, HEAD_CSS] };
}

// an attachment there is a file of (one that can be saved here): not an Outlook item kept inside this one, not one the
// email does not hold
export const canSave = (a) => !a.item && !(a.notOpened && !a.size);
/** The files of the ZIP, for its button and for the click on it: every attachment there is a file of, an empty one too, each under a name of its own. */
export function zipFiles(m) {
  const list = m.attachments.filter((a) => !a.inBody && canSave(a)), names = uniqueNames(list.map((a) => a.name));
  return list.map((a, k) => ({ name: names[k], blob: a.blob }));
}

/**
 * What the saved and printed copies say about the message: tail is a list of { title, lines }, the attachments (which are
 * not in the copy) and what the page says was left out. '' when there is nothing to say.
 */
export function notesBlock(tail, visible) {
  if (!tail.length) return '';
  return `<div class="mail-print-head mail-print-notes${visible ? ' mail-print-shown' : ''}">${tail.map((t) => `<p><b>${esc(t.title)}</b></p><ul>${t.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`).join('')}</div>`;
}
/**
 * A document (textDocument, savedHtml) or the frame's markup with that block under the header block. Both stand before the
 * message: put after it, the block was inside whatever the message leaves open, and hidden with it.
 */
export function withNotes(html, block) {
  const head = html.indexOf('<div class="mail-print-head'), end = '</table></div>'; // (values are escaped: the first one is the block's own)
  const at = head === -1 ? -1 : html.indexOf(end, head);
  return at === -1 ? block + html : html.slice(0, at + end.length) + block + html.slice(at + end.length);
}
/** The same for the saved text, where it stands at the end. */
export const tailText = (tail) => tail.map((t) => `\n${t.title}\n${t.lines.map((l) => `- ${l}\n`).join('')}`).join('');

/** The saved HTML: the header block, then the body as shown (safeHtml's output), with a policy that loads nothing. */
export function savedHtml(m, labels, view) {
  const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">';
  const body = view ? view.pictureStyle + view.html + (view.closing || '') : `<pre class="mail-text-part" style="white-space:pre-wrap">${esc(m.text || '')}</pre>`;
  return `<!DOCTYPE html>\n<html><head><meta charset="utf-8">${policy}<title>${esc(m.subject || '')}</title><style>${HEAD_CSS}</style></head><body>\n${headBlock(m, labels, true)}\n${body}\n</body></html>\n`;
}

/** The saved text: the header lines, a blank line, the text of the body. */
export function savedText(m, labels) {
  const lines = HEAD_LINES(m).map(([k, v]) => `${labels[k]}: ${v}`);
  return lines.join('\n') + '\n\n' + (m.text || '') + (m.text && !m.text.endsWith('\n') ? '\n' : '');
}
