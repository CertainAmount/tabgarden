// Header fields of Internet messages: RFC 5322 (fields, addresses, dates), RFC 2047 (encoded words),
// RFC 2045/2231 (parameters), RFC 6532 (UTF-8 in headers).

import { decodeBase64, decodeQ, decodePercent, latin1, concat, fromLatin1 } from './bytes.js';
import { decodeText, decodeWith, charsetLabel, isUtf8, guessCharset } from './charset.js';

/**
 * Find the end of the header block. Returns { headerEnd, bodyStart }:
 * headerEnd is where the blank line starts, bodyStart is just after it.
 */
export function splitHead(b, start = 0, end = b.length) {
  // a block with no header lines at all starts with the blank line
  if (b[start] === 10) return { headerEnd: start, bodyStart: start + 1 };
  if (b[start] === 13 && b[start + 1] === 10) return { headerEnd: start, bodyStart: start + 2 };
  // the first line must be a field (or an mbox "From " line); otherwise there is no header
  if (!isFieldStart(b, start, end, true)) return { headerEnd: start, bodyStart: start };
  for (let i = b.indexOf(10, start); i !== -1 && i < end; i = b.indexOf(10, i + 1)) {
    const ls = i + 1;
    if (ls >= end) break;
    const n = b[ls];
    if (n === 10) return { headerEnd: ls, bodyStart: ls + 1 };
    if (n === 13 && b[ls + 1] === 10) return { headerEnd: ls, bodyStart: ls + 2 };
    if (n === 32 || n === 9) continue;
    // a line that is neither a field nor a continuation ends the header without a blank line
    if (!isFieldStart(b, ls, end, false)) return { headerEnd: ls, bodyStart: ls };
  }
  return { headerEnd: end, bodyStart: end };
}

/** Whether the line at `p` starts a header field: a name, optional white space, then ':'. */
function isFieldStart(b, p, end, first) {
  if (first && b[p] === 70 && b[p + 1] === 114 && b[p + 2] === 111 && b[p + 3] === 109 && b[p + 4] === 32) return true; // "From "
  if (first && b[p] === 62 && b[p + 1] === 70) return true; // ">From "
  let k = p;
  while (k < end && b[k] > 32 && b[k] < 127 && b[k] !== 58) k++;
  if (k === p) return false;
  while (k < end && (b[k] === 32 || b[k] === 9)) k++;
  return b[k] === 58;
}

/**
 * Header lines to fields. `raw` is the header block bytes.
 * Returns { fields: [{name, value}], charset, guessed } where value is the unfolded text.
 * Lines that are neither a field nor a continuation are skipped (counted in `skipped`).
 */
export function parseFields(raw, limits = {}) {
  const maxFields = limits.headerFields ?? 10000;
  const maxLine = limits.headerLine ?? 1 << 20;
  // RFC 6532 allows UTF-8; older mail sometimes carries raw 8-bit text in a local charset.
  let text, charset = 'us-ascii', guessed = false;
  let high = false;
  for (let i = 0; i < raw.length; i++) if (raw[i] > 127) { high = true; break; }
  if (!high) text = latin1(raw);
  else if (isUtf8(raw)) { text = new TextDecoder().decode(raw); charset = 'utf-8'; }
  else { charset = guessCharset(raw); text = decodeWith(charset, raw); guessed = true; }
  const lines = text.split(/\r?\n|\r(?!\n)/);
  const fields = [];
  let skipped = 0, truncated = false;
  let cur = null;
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k];
    if (k === 0 && line.startsWith('From ') && !/^From\s*:/.test(line)) { skipped++; continue; } // mbox separator
    if (k === 0 && /^>From /.test(line)) { skipped++; continue; }
    if (line === '' && k === lines.length - 1) continue;
    if ((line[0] === ' ' || line[0] === '\t') && cur) {
      if (cur.value.length + line.length > maxLine) { truncated = true; continue; }
      cur.value += line; // RFC 5322 section 2.2.3: unfolding removes the CRLF only
      continue;
    }
    const m = /^([\x21-\x39\x3b-\x7e]+)[ \t]*:/.exec(line);
    if (!m) { skipped++; cur = null; continue; }
    if (fields.length >= maxFields) { truncated = true; cur = null; continue; }
    cur = { name: m[1], value: line.slice(m[0].length) };
    if (cur.value.length > maxLine) { cur.value = cur.value.slice(0, maxLine); truncated = true; }
    fields.push(cur);
  }
  for (const f of fields) f.value = trimWs(f.value);
  return { fields, charset, guessed, skipped, truncated };
}

/** Trim spaces, tabs, CR and LF at both ends in linear time (an end-anchored regex is not). */
export function trimWs(v) {
  let a = 0, e = v.length;
  const ws = (c) => c === 32 || c === 9 || c === 13 || c === 10;
  while (a < e && ws(v.charCodeAt(a))) a++;
  while (e > a && ws(v.charCodeAt(e - 1))) e--;
  return a === 0 && e === v.length ? v : v.slice(a, e);
}

export class Headers {
  constructor(fields) { this.fields = fields; }
  get(name) {
    const n = name.toLowerCase();
    for (const f of this.fields) if (f.name.toLowerCase() === n) return f.value;
    return null;
  }
  getAll(name) {
    const n = name.toLowerCase();
    return this.fields.filter((f) => f.name.toLowerCase() === n).map((f) => f.value);
  }
  has(name) { return this.get(name) !== null; }
}

// ---------- RFC 2047 encoded words ----------

const EW = /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g;

function wordBytes(enc, text) {
  return enc === 'B' || enc === 'b' ? decodeBase64(fromLatin1(text)) : decodeQ(text);
}

/**
 * Decode encoded words in a piece of text. White space between two encoded words is dropped
 * (RFC 2047 section 6.2), and adjacent words in the same charset are joined as bytes before decoding,
 * so a character split across two words comes out whole.
 */
export function decodeWords(s, report) {
  if (s.indexOf('=?') === -1) return s;
  let out = '';
  let last = 0;
  let pend = null; // { label, bytes: [], raw: [] }
  const flush = () => {
    if (!pend) return;
    const all = concat(pend.bytes);
    let ascii = true;
    for (let k = 0; k < all.length; k++) if (all[k] > 126 || (all[k] < 32 && all[k] !== 9)) { ascii = false; break; }
    const raw = pend.raw.join(' ');
    if (!pend.label && ascii) out += String.fromCharCode(...all); // an unknown label does not matter for plain ASCII
    else {
      // (the label as written when it says US-ASCII: 8-bit bytes under that name are read by guess, and said)
      const d = pend.label ? decodeText(all, /^(us-)?ascii$/i.test(pend.name) ? pend.name : pend.label) : null;
      if (!d || d.text.includes('\ufffd')) {
        // unknown charset or bytes that do not decode: left as written
        out += raw;
        if (report) report({ code: 'encoded-word-kept', charset: pend.name, value: raw.slice(0, 200) });
      } else {
        out += d.text;
        // a label that does not fit the bytes (UTF-8 that is not UTF-8, US-ASCII with 8-bit bytes): read by guess
        if (d.guessed && report) report({ code: 'encoded-word-guessed', declared: pend.name, charset: d.charset });
      }
    }
    pend = null;
  };
  EW.lastIndex = 0;
  let m;
  while ((m = EW.exec(s))) {
    const between = s.slice(last, m.index);
    const label = charsetLabel(m[1]) || null;
    const bytes = wordBytes(m[2], m[3]);
    if (pend && /^[ \t\r\n]*$/.test(between)) {
      if (pend.label === label && label) { pend.bytes.push(bytes); pend.raw.push(m[0]); last = EW.lastIndex; continue; }
      flush();
    } else {
      flush();
      out += between;
    }
    pend = { label, name: m[1].slice(0, 40), bytes: [bytes], raw: [m[0]] };
    last = EW.lastIndex;
  }
  flush();
  out += s.slice(last);
  return out;
}

/** An unstructured field such as Subject, decoded for display. */
export function decodeUnstructured(s, report) {
  if (s == null) return null;
  return decodeWords(s, report);
}

// ---------- structured fields: tokens ----------

/**
 * Tokens of a structured field. Kinds: 'atom', 'qs' (quoted string, value unescaped),
 * 'comment' (value unescaped, nesting kept), 'dl' (domain literal), 'sp' (white space),
 * and one-character specials.
 */
export function tokenize(s) {
  const out = [];
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
      let j = i + 1;
      while (j < n && /[ \t\r\n]/.test(s[j])) j++;
      out.push({ t: 'sp', v: s.slice(i, j) });
      i = j;
    } else if (c === '"') {
      let v = '';
      let j = i + 1;
      for (; j < n && s[j] !== '"'; j++) {
        if (s[j] === '\\' && j + 1 < n) j++;
        v += s[j];
      }
      out.push({ t: 'qs', v });
      i = j + 1;
    } else if (c === '(') {
      let depth = 1, v = '';
      let j = i + 1;
      for (; j < n && depth > 0; j++) {
        if (s[j] === '\\' && j + 1 < n) { v += s[++j]; continue; }
        if (s[j] === '(') depth++;
        else if (s[j] === ')' && --depth === 0) break;
        v += s[j];
      }
      out.push({ t: 'comment', v });
      i = j + 1;
    } else if (c === '[') {
      let j = s.indexOf(']', i);
      if (j === -1) j = n - 1;
      out.push({ t: 'dl', v: s.slice(i, j + 1) });
      i = j + 1;
    } else if ('<>:;@,.'.includes(c)) {
      out.push({ t: c, v: c });
      i++;
    } else {
      let j = i;
      // an encoded word may hold characters that are specials elsewhere (RFC 2047 section 5)
      while (j < n) {
        if (s.startsWith('=?', j)) {
          EW.lastIndex = j;
          const m = EW.exec(s);
          if (m && m.index === j) { j = EW.lastIndex; continue; }
        }
        if (/[ \t\r\n"()<>:;@,.[\]]/.test(s[j])) break;
        j++;
      }
      if (j === i) j = i + 1;
      out.push({ t: 'atom', v: s.slice(i, j) });
      i = j;
    }
  }
  return out;
}

/** Words of a phrase (display name) joined for display, with encoded words decoded. */
function phrase(tokens, report) {
  // keep the original spacing between words; encoded words drop the space between them
  let s = '';
  let pendingSpace = false;
  for (const t of tokens) {
    if (t.t === 'sp' || t.t === 'comment') { if (s) pendingSpace = true; continue; }
    let v;
    if (t.t === 'qs') v = '\u0000Q' + t.v + '\u0000'; // marked so encoded words in quotes are decoded too
    else v = t.v;
    if (pendingSpace) s += ' ';
    pendingSpace = false;
    s += v;
  }
  s = s.replace(/\u0000Q([^\u0000]*)\u0000/g, (_, q) => q);
  return decodeWords(s, report).trim();
}

function addrSpec(tokens) {
  // local@domain with comments and white space dropped (obsolete forms allow them between dots)
  let s = '';
  for (const t of tokens) {
    if (t.t === 'sp' || t.t === 'comment') continue;
    if (t.t === 'qs') s += '"' + t.v.replace(/(["\\])/g, '\\$1') + '"';
    else s += t.v;
  }
  // a quoted local part that needs no quotes reads better without them
  s = s.replace(/^"([A-Za-z0-9!#$%&'*+\-/=?^_`{|}~.]+)"@/, (m, l) => (/^\.|\.\.|\.$/.test(l) ? m : l + '@'));
  return s;
}

function lastComment(tokens, report) {
  for (let i = tokens.length - 1; i >= 0; i--) if (tokens[i].t === 'comment') return decodeWords(tokens[i].v, report).trim();
  return '';
}

/** One mailbox from its tokens: "name <addr>", "<addr>", or "addr (comment)". */
function mailbox(tokens, report) {
  const lt = tokens.findIndex((t) => t.t === '<');
  if (lt !== -1) {
    let gt = tokens.findIndex((t, i) => i > lt && t.t === '>');
    if (gt === -1) gt = tokens.length;
    let inner = tokens.slice(lt + 1, gt);
    // obsolete route: "<@a,@b:user@host>"
    const colon = inner.findIndex((t) => t.t === ':');
    if (colon !== -1 && inner.slice(0, colon).some((t) => t.t === '@') && inner.findIndex((t) => t.t !== 'sp') === inner.findIndex((t) => t.t === '@')) inner = inner.slice(colon + 1);
    return { name: phrase(tokens.slice(0, lt), report), address: addrSpec(inner) };
  }
  const address = addrSpec(tokens);
  if (!address) return null;
  return { name: lastComment(tokens, report), address };
}

/**
 * An address list (From, To, Cc, Reply-To...). Returns an array of
 * { name, address } and { group, members: [{name, address}] }.
 */
export function parseAddressList(s, report) {
  if (s == null) return [];
  const tokens = tokenize(s);
  const out = [];
  let cur = [];
  let group = null;
  let openAngle = false; // inside <...>, a comma does not end the address
  const push = (toks) => {
    if (!toks.some((t) => t.t !== 'sp' && t.t !== 'comment')) return;
    const mb = mailbox(toks, report);
    if (!mb) return;
    if (group) group.members.push(mb); else out.push(mb);
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.t === ':' && !group && !cur.some((x) => x.t === '<' || x.t === '@')) {
      group = { group: phrase(cur, report), members: [] };
      cur = [];
      continue;
    }
    if (t.t === ';' && group) {
      push(cur); cur = [];
      out.push(group); group = null;
      continue;
    }
    if (t.t === '<') openAngle = true;
    else if (t.t === '>') openAngle = false;
    if (t.t === ',' && !openAngle) {
      push(cur); cur = [];
      continue;
    }
    cur.push(t);
  }
  push(cur);
  if (group) out.push(group);
  return out;
}

// Read by index or split at the last place a pattern can end (2026-12-09): the patterns these give the same text as
// looked from each ( or white space of a long run to its end (time in the square of the run; a field may be 1 MiB).
const isLineEnd = (c) => c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029';
// x.replace(/\s+|\([^)]*\)/g, ''): after the last ) no ( can end, so only white space is taken out there
export function noSpaceOrParen(x) {
  const k = x.lastIndexOf(')');
  return k < 0 ? x.replace(/\s+/g, '') : x.slice(0, k + 1).replace(/\s+|\([^)]*\)/g, '') + x.slice(k + 1).replace(/\s+/g, '');
}
// x.replace(/\((?:[^()\\]|\\.)*\)/g, ' '): from each (, characters other than ( ) \ and pairs of \ and a character other
// than a line end, up to ); a ( inside what one ( went through (an escaped one) goes the same way and ends the same
export function commentsAsSpace(x) {
  let p = x.indexOf('(');
  if (p < 0) return x;
  const parts = [];
  let last = 0;
  while (p >= 0) {
    let k = p + 1;
    for (; k < x.length; k++) {
      const c = x[k];
      if (c === ')' || c === '(') break;
      if (c === '\\') { if (k + 1 < x.length && !isLineEnd(x[k + 1])) { k++; continue; } break; }
    }
    if (x[k] === ')') { parts.push(x.slice(last, p), ' '); last = k + 1; p = x.indexOf('(', k + 1); }
    else p = x[k] === '(' ? k : x.indexOf('(', k + 1);
  }
  parts.push(x.slice(last));
  return parts.join('');
}
// x.replace(/\s*:\s*/g, ':'): the white space on either side of each : taken off
export function tightColons(x) {
  if (x.indexOf(':') < 0) return x;
  const a = x.split(':'), last = a.length - 1;
  return a.map((v, k) => (k === 0 ? v.trimEnd() : k === last ? v.trimStart() : v.trim())).join(':');
}
// x.replace(/\(.*?\)/g, ''): from each ( to the first ) of the same line; a ( with no ) before the line ends, and every
// ( after it on that line, is kept
export function noParens(x) {
  let p = x.indexOf('(');
  if (p < 0) return x;
  const parts = [];
  let last = 0;
  while (p >= 0) {
    let k = p + 1;
    while (k < x.length && x[k] !== ')' && !isLineEnd(x[k])) k++;
    if (x[k] === ')') { parts.push(x.slice(last, p)); last = k + 1; p = x.indexOf('(', k + 1); }
    else p = x.indexOf('(', k);
  }
  parts.push(x.slice(last));
  return parts.join('');
}

/** Message-ID lists (Message-ID, In-Reply-To, References): the ids without angle brackets. */
export function parseIdList(s) {
  if (s == null) return [];
  const ids = [];
  const re = /<([^<>]*)>/g;
  let m;
  while ((m = re.exec(s))) ids.push(noSpaceOrParen(m[1]));
  if (!ids.length && s.trim()) ids.push(s.trim());
  return ids;
}

// ---------- dates ----------

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const ZONES = { ut: 0, utc: 0, gmt: 0, z: 0, est: -300, edt: -240, cst: -360, cdt: -300, mst: -420, mdt: -360, pst: -480, pdt: -420 };

/**
 * RFC 5322 date-time, with the obsolete forms of section 4.3 (two-digit years, named zones,
 * comments and white space anywhere). Returns { iso, offset } (offset in minutes, null when the
 * zone is unknown) or null when the text is not a date.
 */
export function parseDate(s) {
  if (s == null) return null;
  // drop comments, then normalise white space around ':'
  let t = tightColons(commentsAsSpace(s)).replace(/,/g, ' ').trim().toLowerCase();
  const parts = t.split(/\s+/);
  let i = 0;
  if (parts[i] && /^[a-z]{3,}$/.test(parts[i]) && !(parts[i].slice(0, 3) in MONTHS)) i++; // day name
  let day, mon, year;
  if (/^\d{1,2}$/.test(parts[i] || '') && MONTHS[(parts[i + 1] || '').slice(0, 3)] !== undefined) {
    day = +parts[i]; mon = MONTHS[parts[i + 1].slice(0, 3)]; i += 2;
  } else if (MONTHS[(parts[i] || '').slice(0, 3)] !== undefined && /^\d{1,2}$/.test(parts[i + 1] || '')) {
    mon = MONTHS[parts[i].slice(0, 3)]; day = +parts[i + 1]; i += 2; // "Nov 21 ..." seen in the wild
  } else return null;
  let hh = 0, mm = 0, ss = 0, haveTime = false;
  if (/^\d{2,4}$/.test(parts[i] || '')) { year = parts[i]; i++; }
  const tm = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/.exec(parts[i] || '');
  if (tm) { hh = +tm[1]; mm = +tm[2]; ss = +(tm[3] || 0); haveTime = true; i++; }
  if (year === undefined && /^\d{2,4}$/.test(parts[i] || '')) { year = parts[i]; i++; } // asctime order
  if (year === undefined) return null;
  let y = +year;
  if (year.length === 2) y += y < 50 ? 2000 : 1900; // RFC 5322 section 4.3
  else if (year.length === 3) y += 1900;
  let offset = null;
  const z = parts[i];
  if (z) {
    const zm = /^([+-])(\d{2})(\d{2})$/.exec(z);
    if (zm) {
      offset = (zm[1] === '-' ? -1 : 1) * (+zm[2] * 60 + +zm[3]);
      if (offset === 0 && zm[1] === '-') offset = null; // "-0000": the zone is not known (section 3.3)
    } else if (z in ZONES) offset = ZONES[z];
    // military zones and anything else: unknown, treated as UTC for the timestamp
  } else offset = null;
  if (day < 1 || day > 31 || hh > 23 || mm > 59 || ss > 60) return null;
  const ms = Date.UTC(y, mon, day, hh, mm, Math.min(ss, 59)) - (offset || 0) * 60000;
  if (!Number.isFinite(ms)) return null;
  return { iso: new Date(ms).toISOString(), offset, time: haveTime };
}

// ---------- parameters (Content-Type, Content-Disposition) ----------

/**
 * "type/subtype; a=b; c*=utf-8''x%20y" -> { value: 'type/subtype', params: { a: 'b', c: 'x y' } }.
 * RFC 2231 continuations (name*0, name*1*) are joined and decoded; RFC 2047 words inside quoted
 * values (a common non-standard form) are decoded too. Parameter names are lower case.
 */
export function parseParams(s) {
  if (s == null) return { value: '', params: {} };
  const str = s.replace(/\r?\n[ \t]*/g, ' ');
  let i = 0;
  const n = str.length;
  const skipCfws = () => {
    for (;;) {
      while (i < n && /[ \t]/.test(str[i])) i++;
      if (str[i] === '(') {
        let d = 1; i++;
        while (i < n && d > 0) { if (str[i] === '\\') i++; else if (str[i] === '(') d++; else if (str[i] === ')') d--; i++; }
      } else break;
    }
  };
  skipCfws();
  let j = i;
  while (j < n && str[j] !== ';') j++;
  let value = noParens(str.slice(i, j)).trim().toLowerCase();
  // parameters written without the ';' separator ("type/sub name=value name2=value2"): read them
  // anyway, with unquoted values ending at white space
  let noSemi = false;
  let t = i;
  while (t < j && !/[\s(]/.test(str[t])) t++;
  if (t < j && /^\s+[^\s=;]+\s*=/.test(str.slice(t, j))) { value = str.slice(i, t).toLowerCase(); j = t; noSemi = true; }
  i = j;
  const raw = []; // [name, value, quoted]
  while (i < n) {
    if (str[i] === ';') { i++; continue; }
    skipCfws();
    let k = i;
    while (k < n && str[k] !== '=' && str[k] !== ';') k++;
    const name = str.slice(i, k).trim().toLowerCase();
    if (noSemi && /\s/.test(name)) { i = k; continue; }
    if (str[k] !== '=') { i = k; continue; }
    i = k + 1;
    skipCfws();
    let v = '', quoted = false;
    if (str[i] === '"') {
      quoted = true;
      i++;
      while (i < n && str[i] !== '"') {
        // a backslash escapes only '"' and '\\'; before anything else it is kept (Windows paths in file names)
        if (str[i] === '\\' && (str[i + 1] === '"' || str[i + 1] === '\\')) i++;
        v += str[i++];
      }
      i++;
      while (i < n && str[i] !== ';') i++; // anything after the closing quote is dropped
    } else {
      let e = i;
      while (e < n && str[e] !== ';' && !(noSemi && /\s/.test(str[e]))) e++;
      v = str.slice(i, e).trim();
      i = e;
    }
    if (name) raw.push([name, v, quoted]);
  }
  // RFC 2231: group the sections
  const params = {};
  const sections = new Map();
  for (const [name, v, quoted] of raw) {
    const m = /^([^*]+)\*(?:(\d+)\*?|)$/.exec(name);
    const ext = name.endsWith('*');
    if (m) {
      const base = m[1];
      const idx = m[2] === undefined ? 0 : +m[2];
      if (!sections.has(base)) sections.set(base, []);
      sections.get(base).push({ idx, v, ext, quoted, plainSingle: m[2] === undefined && !ext });
    } else if (!(name in params)) {
      params[name] = quoted || v.includes('=?') ? decodeWords(v) : v;
    }
  }
  for (const [base, list] of sections) {
    list.sort((a, b) => a.idx - b.idx);
    let charset = null;
    const chunks = [];
    list.forEach((sec, k) => {
      if (k > 0 && sec.idx !== list[k - 1].idx + 1 && sec.idx === list[k - 1].idx) return; // duplicate section
      let v = sec.v;
      if (sec.ext) {
        if (k === 0) {
          const q = /^([^']*)'([^']*)'(.*)$/s.exec(v);
          if (q) { charset = q[1] || null; v = q[3]; }
        }
        chunks.push(decodePercent(v));
      } else {
        chunks.push(new TextEncoder().encode(v));
      }
    });
    const bytes = concat(chunks);
    const text = charset ? decodeText(bytes, charset).text : decodeText(bytes, 'utf-8').text;
    params[base] = text; // the RFC 2231 form wins over a plain parameter of the same name
  }
  return { value, params };
}
