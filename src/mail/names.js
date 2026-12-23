// Attachment names and types made safe to save: what a file is called on disk, and whether opening
// it in a browser tab could run something.

// characters that change how a name reads without being seen: controls, direction marks and
// overrides, zero-width and other format characters, line and paragraph separators, tag characters
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]|\udb40[\udc00-\udc7f]/g;
const RESERVED = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i;
const MAX = 200;

/**
 * A file name that is safe to offer for saving: the last path segment ('/' and '\' both separate),
 * no invisible or direction characters, no characters Windows refuses, no trailing dots or spaces,
 * no reserved device names, at most 200 characters. Returns { filename, rawName }; filename is null
 * when there was no name at all.
 */
export function safeFilename(raw) {
  if (raw == null) return { filename: null, rawName: null };
  const rawName = String(raw);
  let s = rawName.replace(INVISIBLE, '');
  const parts = s.split(/[\\/]/).filter((p) => p.trim() !== '');
  s = parts.length ? parts[parts.length - 1] : '';
  s = s.replace(/[<>:"|?*]/g, '_').trim();
  let e = s.length;
  while (e > 0 && (s[e - 1] === '.' || s[e - 1] === ' ')) e--;
  s = s.slice(0, e);
  if (s === '' || /^\.+$/.test(s)) s = 'attachment';
  const dot = s.indexOf('.');
  const base = dot === -1 ? s : s.slice(0, dot);
  if (RESERVED.test(base.trim())) s = '_' + s;
  if (s.length > MAX) {
    const ext = /\.[A-Za-z0-9]{1,10}$/.exec(s);
    let keep = MAX - (ext ? ext[0].length : 0);
    const c = s.charCodeAt(keep - 1);
    if (c >= 0xd800 && c <= 0xdbff) keep--; // do not cut a surrogate pair
    s = s.slice(0, keep) + (ext ? ext[0] : '');
  }
  return { filename: s, rawName };
}

const TYPE_RE = /^[a-z0-9!#$&^_.+-]{1,127}\/[a-z0-9!#$&^_.+-]{1,127}$/;

/** A MIME type in the form type/subtype (lower case), or application/octet-stream. null stays null. */
export function safeMimeType(v) {
  if (v == null || String(v).trim() === '') return null;
  const t = String(v).split(';')[0].trim().toLowerCase();
  return TYPE_RE.test(t) ? t : 'application/octet-stream';
}

const RISKY_TYPES = new Set(['text/html', 'application/xhtml+xml', 'image/svg+xml', 'text/xml', 'application/xml', 'text/javascript',
  'application/javascript', 'application/x-javascript', 'application/ecmascript', 'text/vbscript', 'application/hta', 'application/x-msdownload',
  'application/x-msdos-program', 'application/x-ms-installer', 'application/x-msi', 'application/x-sh', 'application/x-csh', 'application/x-bat',
  'application/java-archive', 'application/x-java-jnlp-file', 'application/vnd.microsoft.portable-executable', 'message/rfc822', 'multipart/related',
  'application/x-mimearchive', 'text/x-component']);
const RISKY_EXT = new Set(('htm html shtml xht xhtml svg svgz xml xsl xslt mht mhtml hta js jse mjs vbs vbe wsf wsh wsc ws ps1 psm1 psd1 ps1xml ' +
  'exe com scr pif bat cmd msi msp mst cpl dll ocx sys drv jar jnlp lnk url website inf reg scf msc gadget appref-ms application vb ' +
  'py pyw rb pl php ahk xll one ' + // scripts of other languages, an Excel add-in, a OneNote section (it can hold any file)
  'sh bash zsh csh ksh command app dmg pkg desktop run bin elf apk iso img vhd vhdx chm hlp library-ms settingcontent-ms ' +
  // Office files that may carry macros
  'docm dotm xlsm xltm xlsb xlam pptm potm ppam ppsm sldm').split(' '));

// the dots and spaces at the end taken off (what s.replace(/[. ]+$/, '') gives, by index: the pattern looked from each of
// a run of them that does not end the name to the end of the run)
export const noDotsAtEnd = (s) => { let e = s.length; while (e > 0 && (s[e - 1] === '.' || s[e - 1] === ' ')) e--; return s.slice(0, e); };
/**
 * Whether opening the file in a browser tab or with a double click could run something: a page, an
 * SVG, a script or a program, judged by the MIME type and by the extension of either name.
 */
export function isRisky(filename, rawName, mimeType) {
  if (mimeType && RISKY_TYPES.has(mimeType)) return true;
  for (const n of [filename, rawName]) {
    if (!n) continue;
    const m = /\.([A-Za-z0-9-]{1,20})$/.exec(noDotsAtEnd(String(n).replace(INVISIBLE, '').trim()));
    if (m && RISKY_EXT.has(m[1].toLowerCase())) return true;
  }
  return false;
}

/** Content-ID without its angle brackets: the first <...>, or the whole value; null when empty. */
export function cleanContentId(raw) {
  if (raw == null) return null;
  const s = String(raw);
  const m = /<([^<>]*)>/.exec(s);
  const v = (m ? m[1] : s).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return v || null;
}
