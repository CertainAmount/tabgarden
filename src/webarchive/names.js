// File names for the files of a saved page: what a download or a ZIP entry is called. Made from the file's address,
// so nothing in them is trusted: no folders (only the last part of the path), no control, direction or invisible
// characters, none of the characters Windows refuses, no Windows device name, at most NAME_MAX characters, and two
// names that a case-insensitive file system or a different Unicode form would take for one get a number.
// One pass over each name (tests/webarchive.mjs).

export const NAME_MAX = 120;

const EXT = {
  'text/html': 'html', 'application/xhtml+xml': 'xhtml', 'text/css': 'css', 'text/javascript': 'js', 'application/javascript': 'js', 'application/x-javascript': 'js',
  'application/json': 'json', 'text/plain': 'txt', 'text/xml': 'xml', 'application/xml': 'xml', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg',
  'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif', 'image/svg+xml': 'svg', 'image/bmp': 'bmp', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
  'font/woff2': 'woff2', 'font/woff': 'woff', 'application/font-woff': 'woff', 'application/font-woff2': 'woff2', 'font/ttf': 'ttf', 'font/otf': 'otf',
  'application/x-font-ttf': 'ttf', 'video/mp4': 'mp4', 'audio/mpeg': 'mp3', 'application/pdf': 'pdf',
};

// characters dropped: C0 and C1 controls, direction marks and embeddings, zero-width characters, line and paragraph
// separators, the byte order mark, soft hyphen
function invisible(c) {
  return c < 32 || (c >= 127 && c <= 159) || c === 0xad || c === 0x061c || c === 0x180e || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2060 && c <= 0x206f) || c === 0xfeff || (c >= 0xfff9 && c <= 0xfffb);
}
// Windows device names (also with an extension, and with the superscript digits Windows treats as digits)
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/i;

const ALIAS = [['jpg', 'jpeg', 'jpe', 'jfif'], ['html', 'htm', 'shtml', 'xhtml'], ['js', 'mjs', 'cjs'], ['svg', 'svgz'], ['ico', 'cur'], ['xml', 'xsl', 'rss', 'atom'], ['txt', 'text']];
const same = (a, b) => a === b || ALIAS.some((g) => g.includes(a) && g.includes(b));

/** One name from an address and a type: the last part of the path, cleaned, with an extension the type gives when it has none. */
export function nameOf(url, mime, fallback = 'file') {
  let seg = '';
  let host = '';
  try {
    const u = new URL(url);
    host = u.hostname;
    const p = u.pathname;
    seg = p.slice(p.lastIndexOf('/') + 1);
    if (u.protocol === 'data:') seg = '';
  } catch {
    const s = String(url || '').split(/[?#]/)[0];
    seg = s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1);
  }
  try { seg = decodeURIComponent(seg); } catch { /* as written */ }
  let out = '';
  for (let i = 0; i < seg.length && out.length < NAME_MAX * 2; i++) {
    const c = seg.charCodeAt(i);
    if (invisible(c)) continue;
    const ch = seg[i];
    out += '<>:"/\\|?*'.includes(ch) ? '_' : ch;
  }
  out = out.normalize('NFC');
  let a = 0, b = out.length;
  while (a < b && (out[a] === ' ' || out[a] === '.')) a++;
  while (b > a && (out[b - 1] === ' ' || out[b - 1] === '.')) b--;
  out = out.slice(a, b);
  const ext = EXT[String(mime || '').toLowerCase().split(';')[0].trim()];
  if (!out) out = (mime && /html/.test(mime) ? 'index' : (host.replace(/[^a-z0-9.-]/gi, '') || fallback));
  // the type's extension is added when the name has none or another one (a picture named x.exe is saved as x.exe.png;
  // the name a server gave can say anything, the type is what the file was used as)
  const has = /\.([A-Za-z0-9]{1,8})$/.exec(out);
  if (ext && (!has || !same(has[1].toLowerCase(), ext))) out += '.' + ext;
  if (out.length > NAME_MAX) {
    const dot = out.lastIndexOf('.');
    const e = dot > 0 && out.length - dot <= 9 ? out.slice(dot) : '';
    let stem = out.slice(0, NAME_MAX - e.length);
    const c = stem.charCodeAt(stem.length - 1);
    if (c >= 0xd800 && c <= 0xdbff) stem = stem.slice(0, -1);
    out = stem + e;
  }
  // Windows reads "con .txt" and "nul. .png" as its devices too (spaces and dots at the end of the part before the
  // extension are ignored): those are taken out and the name gets the _
  const dot = out.indexOf('.');
  const stem = dot === -1 ? out : out.slice(0, dot);
  const bare = stem.replace(/[ .]+$/, '');
  if (DEVICE.test(bare)) out = '_' + bare + (dot === -1 ? '' : out.slice(dot).replace(/^[ .]*\./, '.'));
  return out;
}

/** The same names made different, as a case-insensitive file system in either Unicode form sees them: "a.png", "a (2).png". */
export function uniqueNames(names) {
  const seen = new Set(), next = new Map(), out = []; // next: a name taken -> the number to try first for it
  const key = (x) => x.normalize('NFC').toLowerCase();
  for (const n of names) {
    let name = n;
    const k0 = key(n);
    if (seen.has(k0)) {
      const dot = n.lastIndexOf('.');
      const stem = dot > 0 ? n.slice(0, dot) : n, ext = dot > 0 ? n.slice(dot) : '';
      let k = next.get(k0) || 2;
      do { name = `${stem} (${k++})${ext}`; } while (seen.has(key(name)));
      next.set(k0, k);
    }
    seen.add(key(name));
    out.push(name);
  }
  return out;
}
