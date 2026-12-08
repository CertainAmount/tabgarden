// Number formats: the text a spreadsheet shows for a value under a format code. Written from ECMA-376 Part 1,
// 18.8.30 (built-in formats, the "General" format) and 18.8.31 (format codes), 18.17.4 (serial date-times), the
// format-string grammar in [MS-XLS] 2.4.126, the 1900 leap-year note in [MS-XLS] 2.5.65, and the examples of
// Microsoft's help pages on number format codes. Locale-dependent parts (built-in ids such as 14, month and day
// names, separators) follow English (United States).
//
// formatValue(value, code, { date1904 }) -> { text, ok }. Fill characters (*x) are left out, since there is no
// column width; a space stands for _x. ok is false when the code uses something this file does
// not read (then text is the value in General) or the value cannot be shown under the code (text is '#####', what
// a spreadsheet shows across the cell).

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const COLORS = new Set(['black', 'blue', 'cyan', 'green', 'magenta', 'red', 'white', 'yellow']);
export const HASHES = '#####';

// Built-in formats (ECMA-376 Part 1, 18.8.30, "All Languages"). Ids missing here (5-8, 23-36, 41-44, 50-81) depend
// on the locale and have no published code for English (United States); a file normally carries an explicit
// numFmt (or, in .xls, a Format record) for them. When it does not, the value is shown in General and marked as a
// format that was not read.
export const BUILTIN = {
  0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00',
  9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??',
  14: 'm/d/yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM',
  20: 'h:mm', 21: 'h:mm:ss', 22: 'm/d/yyyy h:mm',
  37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)',
  45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mmss.0', 48: '##0.0E+0', 49: '@',
};
// 14 and 22: ECMA-376 lists "mm-dd-yy" and "m/d/yy h:mm", but these ids show the system's short date (Microsoft's
// help: "This default format is based on the regional date and time settings"). We use the English (United
// States) short date, M/d/yyyy. See README.

// ---------- decimal digits ----------
// A number to at most 15 significant decimal digits, as spreadsheets keep them: { d: '123', e } meaning 0.123 x 10^e.
function digits15(x) {
  if (x === 0) return { d: '', e: 0 };
  const s = x.toExponential(14); // d.dddddddddddddde+X
  const m = /^(\d)\.(\d+)e([+-]\d+)$/.exec(s);
  let d = (m[1] + m[2]).replace(/0+$/, '');
  return { d, e: Number(m[3]) + 1 };
}
// Round a decimal { d, e } (0.d x 10^e) to n decimals; returns { int: '123', frac: '45' } (frac has exactly n
// digits). Working on the digit string, not on floating point, so scaling by 100 or 1000 and numbers near the
// ends of the double range cannot overflow or underflow.
function fixedDec({ d, e }, n) {
  if (!d) return { int: '', frac: '0'.repeat(n) };
  let all = d, point = e; // the integer part is all[0..point)
  const keep = point + n; // digits to keep
  if (keep < 0) return { int: '', frac: '0'.repeat(n) };
  if (all.length > keep) {
    const up = all.charCodeAt(keep) >= 53; // '5'
    all = all.slice(0, keep);
    if (up) {
      let i = all.length - 1, a = all.split('');
      while (i >= 0 && a[i] === '9') { a[i] = '0'; i--; }
      if (i < 0) { a.unshift('1'); point++; } else a[i] = String.fromCharCode(a[i].charCodeAt(0) + 1);
      all = a.join('');
    }
  }
  if (point <= 0) {
    const frac = ('0'.repeat(-point) + all).padEnd(n, '0').slice(0, n);
    return { int: '', frac };
  }
  const int = all.slice(0, point).padEnd(point, '0').replace(/^0+/, '');
  const frac = all.slice(point).padEnd(n, '0').slice(0, n);
  return { int, frac };
}
// |x| scaled by 10^shift, as a decimal
const dec = (x, shift = 0) => { const r = digits15(Math.abs(x)); return r.d ? { d: r.d, e: r.e + shift } : r; };
const fixed = (x, n) => fixedDec(dec(x), n);

// ---------- General (ECMA-376 Part 1, 18.8.30, "General" Format) ----------
// At most 11 characters, not counting a minus sign; exponential form when the number does not fit or when it
// shows more significant digits than the fixed form.
function expForm(x, maxLen) {
  const { d, e } = dec(x);
  for (let sig = 6; sig >= 1; sig--) {
    let ee = e - 1;
    let { int, frac } = fixedDec({ d, e: 1 }, sig - 1); // d.ddd
    if (int.length > 1) { ee++; ({ int, frac } = fixedDec({ d: '1', e: 1 }, sig - 1)); } // rounded up to 10
    frac = frac.replace(/0+$/, '');
    const es = (ee < 0 ? '-' : '+') + String(Math.abs(ee)).padStart(2, '0');
    const out = (int || '0') + (frac ? '.' + frac : '') + 'E' + es;
    if (out.length <= maxLen || sig === 1) return out;
  }
}
export function general(x) {
  if (!isFinite(x)) return '#NUM!';
  if (Number.isInteger(x) && Math.abs(x) < 1e11) return String(x === 0 ? 0 : x);
  const neg = x < 0; x = Math.abs(x);
  if (x === 0) return '0';
  const { d, e } = digits15(x); // x = 0.d x 10^e
  let s;
  if (e > 11) s = expForm(x, 11);
  else if (e > 0) {
    const r = fixed(x, Math.max(0, 10 - e));
    const frac = r.frac.replace(/0+$/, '');
    s = (r.int || '0') + (frac ? '.' + frac : '');
    if (s.length > 11 && !frac) s = expForm(x, 11);
    else if (s.length > 11) s = s.slice(0, 11).replace(/\.?0*$/, '');
  } else {
    // 0.000ddd: room for 9 + e significant digits after "0." and the leading zeros
    const room = 9 + e; // e <= 0
    if (room < 1) s = expForm(x, 11);
    else {
      const r = fixed(x, 9);
      const frac = r.frac.replace(/0+$/, '');
      const fits = d.length <= room;
      // the exponential form shows up to 6 significant digits; use it when it shows more than the fixed one
      if (!fits && room < Math.min(d.length, 6)) s = expForm(x, 11);
      else if (r.int) s = r.int; // rounded up to 1
      else s = frac ? '0.' + frac : expForm(x, 11);
    }
  }
  return neg ? '-' + s : s;
}

// ---------- tokenizer ----------
// Token kinds: lit (text), dig ('0' '#' '?'), num (a digit 1-9, used in fixed denominators), point, comma,
// pct, exp, slash, at, gen, date (y m d h M s), abs (h m s in brackets), ampm, sub (fraction of second), fill.
function lex(code) {
  const sections = [];
  let toks = [], sec = { toks, cond: null, color: false, locale: null, bad: null };
  const push = (t) => toks.push(t);
  const n = code.length;
  for (let i = 0; i < n;) {
    const c = code[i];
    const lc = c.toLowerCase();
    if (c === ';') { sections.push(sec); toks = []; sec = { toks, cond: null, color: false, locale: null, bad: null }; i++; continue; }
    if (c === '"') {
      const e = code.indexOf('"', i + 1);
      if (e < 0) { sec.bad = sec.bad || 'unclosed quote'; push({ k: 'lit', s: code.slice(i + 1) }); break; }
      push({ k: 'lit', s: code.slice(i + 1, e) }); i = e + 1; continue;
    }
    if (c === '\\') { if (i + 1 < n) push({ k: 'lit', s: code[i + 1] }); i += 2; continue; }
    if (c === '_') { if (i + 1 < n) push({ k: 'lit', s: ' ', pad: true }); i += 2; continue; }
    if (c === '*') { if (i + 1 < n) push({ k: 'fill', s: code[i + 1] }); i += 2; continue; }
    if (c === '[') {
      const e = code.indexOf(']', i + 1);
      if (e < 0) { sec.bad = sec.bad || 'unclosed ['; i = n; break; }
      const body = code.slice(i + 1, e);
      const lb = body.toLowerCase();
      let m;
      if (COLORS.has(lb) || /^color\s*([1-9]|[1-4][0-9]|5[0-6])$/.test(lb)) sec.color = true;
      else if ((m = /^(<=|>=|<>|<|>|=)\s*(-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)$/.exec(body))) sec.cond = { op: m[1], v: Number(m[2]) };
      else if (body[0] === '$') {
        const dash = body.lastIndexOf('-');
        const cur = dash > 0 ? body.slice(1, dash) : body.slice(1);
        const lid = dash > 0 ? body.slice(dash + 1) : '';
        if (lid && !/^[0-9A-Fa-f]{1,8}$/.test(lid)) sec.bad = sec.bad || `locale [${body}]`;
        const v = lid ? parseInt(lid, 16) : 0;
        if ((v & 0xffff) === 0xf800 || (v & 0xffff) === 0xf400) sec.locale = (v & 0xffff) === 0xf800 ? 'longdate' : 'time';
        // calendar (byte 2) or digits (byte 3) other than Gregorian/Latin are not read
        else if ((v >>> 16) & 0xff && ((v >>> 16) & 0x7f) !== 1) sec.bad = sec.bad || `calendar in [${body}]`;
        else if ((v >>> 24) & 0x7f) sec.bad = sec.bad || `digits in [${body}]`;
        if (cur) push({ k: 'lit', s: cur });
      } else if (/^h+$/.test(lb)) push({ k: 'abs', u: 'h', n: lb.length });
      else if (/^m+$/.test(lb)) push({ k: 'abs', u: 'm', n: lb.length });
      else if (/^s+$/.test(lb)) push({ k: 'abs', u: 's', n: lb.length });
      else sec.bad = sec.bad || `[${body}]`; // [DBNum1], [NatNum1] and the like
      i = e + 1; continue;
    }
    if (c === '0' || c === '#' || c === '?') { push({ k: 'dig', c }); i++; continue; }
    if (c >= '1' && c <= '9') { push({ k: 'num', c }); i++; continue; }
    if (c === '.') {
      // fraction of a second: .0 .00 .000 (decided later; here a point followed by zeros)
      push({ k: 'point' }); i++; continue;
    }
    if (c === ',') { push({ k: 'comma' }); i++; continue; }
    if (c === '%') { push({ k: 'pct' }); i++; continue; }
    if (c === '@') { push({ k: 'at' }); i++; continue; }
    if (c === '/') { push({ k: 'slash' }); i++; continue; }
    if ((c === 'E' || c === 'e') && (code[i + 1] === '+' || code[i + 1] === '-')) { push({ k: 'exp', s: c, sign: code[i + 1] }); i += 2; continue; }
    if (code.substr(i, 7).toLowerCase() === 'general') { push({ k: 'gen' }); i += 7; continue; }
    if (code.substr(i, 5).toUpperCase() === 'AM/PM') { push({ k: 'ampm', am: code.substr(i, 2), pm: code[i + 3] + code[i + 4] }); i += 5; continue; }
    if (code.substr(i, 3).toUpperCase() === 'A/P') { push({ k: 'ampm', am: code[i], pm: code[i + 2] }); i += 3; continue; }
    if (lc === 'y' || lc === 'm' || lc === 'd' || lc === 'h' || lc === 's' || c === 'e') {
      let j = i; while (j < n && code[j].toLowerCase() === lc) j++;
      const len = j - i;
      if (lc === 'e') push({ k: 'date', u: 'y', n: len >= 2 ? 2 : 4 }); // ECMA-376: e becomes yyyy, ee becomes yy outside ja-jp and zh-tw
      else push({ k: 'date', u: lc, n: len });
      i = j; continue;
    }
    if (lc === 'b' && (code[i + 1] === '1' || code[i + 1] === '2')) { if (code[i + 1] === '2') sec.bad = sec.bad || 'Hijri calendar (B2)'; i += 2; continue; }
    if (lc === 'g' || lc === 'r') { sec.bad = sec.bad || `era code ${c}`; i++; continue; }
    // other letters are not among the characters shown without quotes (ECMA-376 18.8.31); some are codes of
    // other language versions (aaa, aaaa, nnn, bbbb...) with no published meaning here: not read
    if (/[A-Za-z]/.test(c)) sec.bad = sec.bad || `letter ${c}`;
    push({ k: 'lit', s: c }); i++;
  }
  sections.push(sec);
  return sections;
}

// ---------- compiled sections ----------
function compile(code) {
  const raw = lex(code);
  const secs = raw.slice(0, 4).map(analyse);
  const out = { secs, bad: raw.length > 4 ? 'more than four sections' : secs.map((s) => s.bad).find(Boolean) || null };
  // the text section: the fourth one, or a last section that has @ and no digits
  out.text = secs.length === 4 ? secs[3] : null;
  if (!out.text && secs.length > 1) { const last = secs[secs.length - 1]; if (last.hasAt && !last.hasDigits && !last.isDate) out.text = last; }
  if (!out.text && secs.length === 1 && secs[0].hasAt && !secs[0].hasDigits && !secs[0].isDate) out.text = secs[0];
  out.nums = secs.filter((s) => s !== out.text);
  return out;
}

function analyse(sec) {
  const t = sec.toks;
  const s = { ...sec, hasAt: false, hasDigits: false, isDate: false, hasGen: false };
  for (const k of t) {
    if (k.k === 'at') s.hasAt = true;
    else if (k.k === 'dig') s.hasDigits = true;
    else if (k.k === 'date' || k.k === 'abs' || k.k === 'ampm') s.isDate = true;
    else if (k.k === 'gen') s.hasGen = true;
  }
  if (s.locale) s.isDate = true;
  if (s.isDate) {
    // 0xF800 / 0xF400: the system long date / time (English (United States) patterns); the rest of the section is
    // what the writing program put there for other readers, and is not used
    if (s.locale === 'longdate') s.toks = lex('dddd, mmmm d, yyyy')[0].toks;
    else if (s.locale === 'time') s.toks = lex('h:mm:ss AM/PM')[0].toks;
    prepareDate(s);
  } else prepareNumber(s);
  s.empty = !t.some((k) => k.k !== 'fill');
  return s;
}

// month or minute: m right after an hour (skipping other tokens) or right before a second is a minute
function prepareDate(s) {
  const t = s.toks;
  const dateIdx = [];
  for (let i = 0; i < t.length; i++) if (t[i].k === 'date' || t[i].k === 'abs') dateIdx.push(i);
  for (let j = 0; j < dateIdx.length; j++) {
    const k = t[dateIdx[j]];
    if (k.k !== 'date' || k.u !== 'm' || k.n > 2) continue;
    const prev = j > 0 ? t[dateIdx[j - 1]] : null, next = j + 1 < dateIdx.length ? t[dateIdx[j + 1]] : null;
    if ((prev && prev.u === 'h') || (next && next.u === 's')) k.u = 'M';
  }
  // fraction of a second: a point followed by up to three zeros
  for (let i = 0; i < t.length; i++) {
    if (t[i].k === 'point' && t[i + 1] && t[i + 1].k === 'dig' && t[i + 1].c === '0') {
      let j = i + 1; while (j < t.length && t[j].k === 'dig' && t[j].c === '0' && j - i <= 3) j++;
      t.splice(i, j - i, { k: 'sub', n: j - i - 1 });
    }
  }
  s.ampm = t.some((k) => k.k === 'ampm');
  s.sub = Math.max(0, ...t.filter((k) => k.k === 'sub').map((k) => k.n));
  for (const k of t) {
    if (k.k === 'dig' || k.k === 'num') { k.s = k.c; k.k = 'lit'; }
    else if (k.k === 'point' || k.k === 'comma' || k.k === 'slash' || k.k === 'pct') { k.s = ({ point: '.', comma: ',', slash: '/', pct: '%' })[k.k]; k.k = 'lit'; }
    else if (k.k === 'exp') { k.s = k.s + k.sign; k.k = 'lit'; }
  }
}

function prepareNumber(s) {
  const t = s.toks;
  // the number part spans the first to the last digit placeholder
  const isPh = (k) => k.k === 'dig';
  let first = t.findIndex(isPh), last = -1;
  // a point right before the first placeholder (".00") belongs to the number: the integer part has no placeholder
  if (first > 0 && t[first - 1].k === 'point') first--;
  for (let i = t.length - 1; i >= 0; i--) if (isPh(t[i]) || (t[i].k === 'num' && fracSlash(t, i))) { last = i; break; }
  s.pct = t.filter((k) => k.k === 'pct').length;
  // fraction: a slash with placeholders on both sides
  const sl = t.findIndex((k, i) => k.k === 'slash' && first >= 0 && i > first && hasNumAfter(t, i));
  if (sl >= 0) { s.kind = 'frac'; prepareFraction(s, sl); return; }
  for (const k of t) if (k.k === 'slash' || k.k === 'num') { k.k = 'lit'; k.s = k.c || '/'; }
  const ex = t.findIndex((k) => k.k === 'exp');
  if (ex >= 0 && !t.slice(ex + 1).some(isPh)) { t[ex].k = 'lit'; t[ex].s = t[ex].s + t[ex].sign; }
  s.kind = t.some((k) => k.k === 'exp') ? 'sci' : 'fixed';
  if (first < 0) { s.kind = s.hasGen ? 'gen' : 'lit'; for (const k of t) if (k.k === 'point' || k.k === 'comma') { k.s = k.k === 'point' ? '.' : ','; k.k = 'lit'; } fixLits(t); return; }
  const exAt = t.findIndex((k) => k.k === 'exp');
  const end = exAt >= 0 ? exAt : last + 1;
  // the decimal point: the first point inside the number part
  let pt = -1;
  for (let i = first; i < end; i++) if (t[i].k === 'point') { pt = i; break; }
  // points outside the number part, and later points, are literal
  for (let i = 0; i < t.length; i++) if (t[i].k === 'point' && i !== pt) { if (!(pt < 0 && i === last + 1)) { t[i].k = 'lit'; t[i].s = '.'; } else pt = i; }
  const intEnd = pt >= 0 ? pt : end;
  // commas: between integer placeholders -> grouping; after the last placeholder before the point or the end -> scale
  s.group = false; s.scale = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i].k !== 'comma') continue;
    const before = t.slice(0, i).some(isPh);
    const afterInInt = t.slice(i + 1, intEnd).some(isPh) && i < intEnd;
    if (before && afterInInt) { s.group = true; t[i].k = 'skip'; }
    else if (before && (i >= last || !t.slice(i + 1, exAt >= 0 ? exAt : t.length).some(isPh) || (i < intEnd && !t.slice(i + 1, intEnd).some(isPh)))) { s.scale++; t[i].k = 'skip'; }
    else { t[i].k = 'lit'; t[i].s = ','; }
  }
  s.pt = pt; s.intEnd = intEnd; s.ex = exAt;
  fixLits(t);
}
function fixLits(t) { for (const k of t) if (k.k === 'point' && k.s === undefined) k.s = '.'; }
function hasNumAfter(t, i) { const k = t[i + 1]; return k && (k.k === 'dig' || k.k === 'num'); }
function fracSlash(t, i) { for (let j = i; j >= 0; j--) { if (t[j].k === 'slash') return true; if (t[j].k !== 'num' && t[j].k !== 'dig') return false; } return false; }

function prepareFraction(s, sl) {
  const t = s.toks;
  // denominator: digits or placeholders right after the slash
  let j = sl + 1, den = '';
  const denPh = [];
  while (j < t.length && (t[j].k === 'dig' || t[j].k === 'num')) { den += t[j].c; denPh.push(t[j]); j++; }
  s.fixedDen = /^[0-9]+$/.test(den) && /[1-9]/.test(den) && denPh.every((k) => k.k === 'num' || k.c === '0') && denPh.some((k) => k.k === 'num') ? Number(den) : 0;
  s.denPh = denPh.map((k) => k.c);
  // numerator: placeholders right before the slash (literals may not sit between)
  let i = sl - 1;
  const numPh = [];
  while (i >= 0 && t[i].k === 'dig') { numPh.unshift(t[i].c); i--; }
  s.numPh = numPh;
  // integer part: placeholders before that, separated by something
  const intPh = [];
  for (let q = 0; q <= i; q++) if (t[q].k === 'dig') intPh.push(t[q].c);
  s.intPh = intPh;
  s.fracTok = { from: i + 1, slash: sl, to: j };
  s.kind = 'frac';
  for (let q = 0; q < t.length; q++) if ((q < i + 1 || q >= j) && (t[q].k === 'point' || t[q].k === 'comma' || t[q].k === 'num' || t[q].k === 'slash')) { t[q].s = ({ point: '.', comma: ',', slash: '/' })[t[q].k] || t[q].c; t[q].k = 'lit'; }
}

// ---------- rendering ----------
function litText(k) { return k.k === 'lit' ? k.s : k.k === 'pct' ? '%' : ''; }

function renderFixed(s, x) {
  const t = s.toks;
  const v = Math.abs(x) * Math.pow(100, s.pct) / Math.pow(1000, s.scale); // only for General inside the section
  const fracPh = [], intPh = [];
  for (let i = 0; i < t.length; i++) if (t[i].k === 'dig') (s.pt >= 0 && i > s.pt ? fracPh : intPh).push(i);
  const r = fixedDec(dec(x, 2 * s.pct - 3 * s.scale), fracPh.length);
  let ds = r.int; // integer digits, '' for zero
  // placeholders right to left
  const assign = new Map();
  let k = ds.length;
  for (let p = intPh.length - 1; p >= 0; p--) {
    const tok = t[intPh[p]];
    let str;
    if (k > 0) { str = p === 0 ? ds.slice(0, k) : ds[k - 1]; k = p === 0 ? 0 : k - 1; }
    else str = tok.c === '0' ? '0' : tok.c === '?' ? ' ' : '';
    assign.set(intPh[p], str);
  }
  if (s.group) {
    // count the digit characters of the integer part and put commas between groups of three
    const total = intPh.reduce((a, i) => a + assign.get(i).replace(/ /g, '').length, 0);
    let seen = 0;
    for (const i of intPh) {
      const str = assign.get(i);
      let o = '';
      for (const ch of str) {
        o += ch;
        if (ch === ' ') continue;
        seen++;
        const left = total - seen;
        if (left > 0 && left % 3 === 0) o += ',';
      }
      assign.set(i, o);
    }
  }
  const lastNZ = r.frac.replace(/0+$/, '').length;
  fracPh.forEach((i, j) => {
    const c = t[i].c;
    assign.set(i, j < lastNZ ? r.frac[j] : c === '0' ? '0' : c === '?' ? ' ' : '');
  });
  let out = '';
  for (let i = 0; i < t.length; i++) {
    const tok = t[i];
    if (tok.k === 'dig') out += assign.get(i);
    // no integer placeholder (".00"): the integer digits still show, before the point ("If there are more digits
    // to the left of the decimal point than there are placeholders, the extra digits are displayed")
    else if (tok.k === 'point') out += (intPh.length ? '' : ds) + '.';
    else if (tok.k === 'gen') out += general(v);
    else out += litText(tok);
  }
  return { text: out, zero: !/[1-9]/.test(r.int + r.frac) };
}

function renderSci(s, x) {
  const t = s.toks;
  const ex = s.ex;
  const intPh = [], fracPh = [], expPh = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i].k !== 'dig') continue;
    if (i > ex) expPh.push(i); else if (s.pt >= 0 && i > s.pt) fracPh.push(i); else intPh.push(i);
  }
  const D = dec(x, 2 * s.pct);
  const v = D.d ? 1 : 0;
  const n = Math.max(intPh.length, 1);
  const eng = intPh.some((i) => t[i].c === '#') && intPh.length > 1;
  let e = 0, mant = { int: '', frac: '0'.repeat(fracPh.length) };
  if (D.d) {
    const de = D.e - 1; // value = d.ddd x 10^de
    e = eng ? Math.floor(de / n) * n : intPh.length ? de - (n - 1) : de + 1;
    mant = fixedDec({ d: D.d, e: D.e - e }, fracPh.length);
    const limit = eng ? n : intPh.length ? n : 0;
    if (mant.int.length > limit) { e += eng ? n : 1; mant = fixedDec({ d: D.d, e: D.e - e }, fracPh.length); }
  }
  const assign = new Map();
  let k = mant.int.length;
  for (let p = intPh.length - 1; p >= 0; p--) {
    const c = t[intPh[p]].c;
    let str;
    if (k > 0) { str = p === 0 ? mant.int.slice(0, k) : mant.int[k - 1]; k = p === 0 ? 0 : k - 1; }
    else str = c === '0' ? '0' : c === '?' ? ' ' : '';
    assign.set(intPh[p], str);
  }
  const lastNZ = mant.frac.replace(/0+$/, '').length;
  fracPh.forEach((i, j) => { const c = t[i].c; assign.set(i, j < lastNZ ? mant.frac[j] : c === '0' ? '0' : c === '?' ? ' ' : ''); });
  const es = String(Math.abs(e));
  const minE = expPh.filter((i) => t[i].c === '0').length;
  const ed = es.padStart(minE, '0');
  let out = '';
  for (let i = 0; i < t.length; i++) {
    const tok = t[i];
    if (tok.k === 'dig') { if (i > ex) { if (i === expPh[0]) out += ed; } else out += assign.get(i); }
    else if (tok.k === 'point') out += '.';
    else if (tok.k === 'exp') out += tok.s + (e < 0 ? '-' : tok.sign === '+' ? '+' : '');
    else out += litText(tok);
  }
  return { text: out, zero: v === 0 };
}

function bestFraction(f, maxDen) {
  let bn = 0, bd = 1, be = Math.abs(f);
  for (let d = 1; d <= maxDen; d++) {
    const n = Math.round(f * d);
    const err = Math.abs(f - n / d);
    if (err < be - 1e-12) { bn = n; bd = d; be = err; if (err === 0) break; }
  }
  return [bn, bd];
}

function renderFrac(s, x) {
  const t = s.toks;
  const v = Math.abs(x) * Math.pow(100, s.pct);
  const hasInt = s.intPh.length > 0;
  let whole = hasInt ? Math.floor(v) : 0;
  let f = v - whole;
  let num, den, wholeText = null;
  if (!(v < 1e15)) {
    // past 15 digits there is no fraction left to show; the integer comes from the decimal digits
    wholeText = fixedDec(dec(x, 2 * s.pct), 0).int; num = 0; den = 1;
    if (!hasInt) { num = wholeText; wholeText = null; }
  } else if (s.fixedDen) { den = s.fixedDen; num = Math.round(f * den); }
  else {
    const maxDen = Math.pow(10, Math.min(s.denPh.length, 4)) - 1;
    [num, den] = bestFraction(f, maxDen);
  }
  if (hasInt && num === den) { whole++; num = 0; }
  const fill = (str, ph, right) => {
    // right-aligned (numerator, integer) or left-aligned (denominator) into placeholders
    if (str.length >= ph.length) return str;
    const pad = ph.slice(0, ph.length - str.length).map((c) => (c === '0' ? '0' : c === '?' ? ' ' : '')).join('');
    if (right) return pad + str;
    const padR = ph.slice(str.length).map((c) => (c === '?' ? ' ' : c === '0' ? '0' : '')).join('');
    return str + padR;
  };
  const blankFrac = hasInt && num === 0;
  let intStr = wholeText !== null ? wholeText : whole > 0 ? String(whole) : '';
  if (hasInt && !intStr && blankFrac) intStr = '0';
  const intOut = hasInt ? fill(intStr, s.intPh, true) : '';
  const numStr = fill(String(num), s.numPh, true);
  const denStr = s.fixedDen ? String(den) : fill(String(den), s.denPh, false);
  let out = '', intDone = false;
  const { from, slash, to } = s.fracTok;
  for (let i = 0; i < t.length; i++) {
    const tok = t[i];
    if (i >= from && i < to) {
      if (i === from) {
        const fr = numStr + '/' + denStr;
        out += blankFrac ? ' '.repeat(fr.length) : fr;
      }
      continue;
    }
    if (tok.k === 'dig') { if (!intDone) { out += intOut; intDone = true; } continue; }
    // a literal between the integer and the fraction stays when the integer part shows nothing: Microsoft's TEXT
    // help trims the result of TEXT(0.34, "# ?/?") to get "1/3", so a leading space is there
    out += litText(tok);
  }
  return { text: out, zero: v === 0 };
}

// ---------- dates ----------
// Days since 0000-03-01 style arithmetic on the proleptic Gregorian calendar.
function civil(days) { // days since 1970-01-01
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { y: m <= 2 ? y + 1 : y, m, d };
}
const DAY_1899_12_30 = -25569; // 1899-12-30 in days since 1970-01-01
const DAY_1904_01_01 = -24107;

// Serial day -> { y, m, d, wd } as a spreadsheet shows it (1900 system: day 0 is "January 0, 1900", day 60 is
// "February 29, 1900"; [MS-XLS] 2.5.65).
export function serialDate(day, date1904) {
  if (date1904) {
    const c = civil(DAY_1904_01_01 + day);
    return { ...c, wd: (day + 1462 + 6) % 7 };
  }
  const wd = (day + 6) % 7;
  if (day === 0) return { y: 1900, m: 1, d: 0, wd };
  if (day === 60) return { y: 1900, m: 2, d: 29, wd };
  const c = civil(DAY_1899_12_30 + (day < 60 ? day + 1 : day));
  return { ...c, wd };
}
export const MAX_SERIAL = { 0: 2958465, 1: 2957003 }; // 9999-12-31 in each system

function renderDate(s, x, date1904) {
  if (x < 0 || !isFinite(x)) return null;
  const sub = s.sub;
  const unit = Math.pow(10, sub);
  const total = Math.round(x * 86400 * unit); // in 10^-sub seconds
  const day = Math.floor(total / (86400 * unit));
  if (day > MAX_SERIAL[date1904 ? 1 : 0]) return null;
  let rest = total - day * 86400 * unit;
  const frac = rest % unit; rest = (rest - frac) / unit;
  const H = Math.floor(rest / 3600), M = Math.floor((rest % 3600) / 60), S = rest % 60;
  const hasDate = s.toks.some((k) => k.k === 'date' && (k.u === 'y' || k.u === 'm' || k.u === 'd'));
  const dt = hasDate ? serialDate(day, date1904) : null;
  const totalSec = Math.floor(total / unit);
  let out = '';
  const pad = (v, n) => String(v).padStart(n, '0');
  for (const k of s.toks) {
    switch (k.k) {
      case 'date': {
        const n = k.n;
        if (k.u === 'y') out += n <= 2 ? pad(dt.y % 100, 2) : pad(dt.y, 4);
        else if (k.u === 'm') out += n === 1 ? dt.m : n === 2 ? pad(dt.m, 2) : n === 3 ? MONTHS[dt.m - 1].slice(0, 3) : n === 5 ? MONTHS[dt.m - 1][0] : MONTHS[dt.m - 1];
        else if (k.u === 'd') out += n === 1 ? dt.d : n === 2 ? pad(dt.d, 2) : n === 3 ? DAYS[dt.wd].slice(0, 3) : DAYS[dt.wd];
        else if (k.u === 'h') { let h = H; if (s.ampm) { h = h % 12; if (h === 0) h = 12; } out += n >= 2 ? pad(h, 2) : h; }
        else if (k.u === 'M') out += n >= 2 ? pad(M, 2) : M;
        else if (k.u === 's') out += n >= 2 ? pad(S, 2) : S;
        break;
      }
      case 'abs': {
        const v = k.u === 'h' ? Math.floor(totalSec / 3600) : k.u === 'm' ? Math.floor(totalSec / 60) : totalSec;
        out += pad(v, k.n);
        break;
      }
      case 'sub': out += '.' + pad(frac, sub).slice(0, k.n); break;
      case 'ampm': out += H < 12 ? k.am : k.pm; break;
      case 'gen': out += general(x); break;
      default: out += litText(k);
    }
  }
  return out;
}

// ---------- entry points ----------
const cache = new Map();
export function compileFormat(code) {
  let c = cache.get(code);
  if (!c) {
    c = compile(code);
    if (cache.size > 2000) cache.clear();
    cache.set(code, c);
  }
  return c;
}

const COND = { '<': (a, b) => a < b, '>': (a, b) => a > b, '=': (a, b) => a === b, '<=': (a, b) => a <= b, '>=': (a, b) => a >= b, '<>': (a, b) => a !== b };

function pickSection(f, x) {
  const n = f.nums;
  if (!n.length) return { sec: null, abs: false };
  const c1 = n[0].cond, c2 = n[1] && n[1].cond;
  if (!c1 && !c2) {
    if (n.length === 1) return { sec: n[0], abs: false };
    if (x < 0) return { sec: n[1], abs: true };
    if (x === 0 && n.length >= 3) return { sec: n[2], abs: false };
    return { sec: n[0], abs: false };
  }
  if (c1 ? COND[c1.op](x, c1.v) : (n.length >= 3 ? x > 0 : x >= 0)) return { sec: n[0], abs: false };
  if (n.length === 1) return { sec: null, abs: false };
  if (c2 ? COND[c2.op](x, c2.v) : (n.length >= 3 ? x < 0 : true)) return { sec: n[1], abs: true };
  if (n.length >= 3) return { sec: n[2], abs: false };
  return { sec: null, abs: false };
}

// Is this a date or time format (a number under it is a date)?
export function isDateFormat(code) {
  const f = compileFormat(code);
  return f.nums.length > 0 && f.nums[0].isDate;
}

export function formatValue(value, code, opts = {}) {
  try { return format(value, code, opts); } catch {
    // a code this file cannot render: the value in General, marked as not read
    return { text: typeof value === 'number' ? general(value) : typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : String(value), ok: false };
  }
}

// The same without the safety net, for tests: an exception here is a fault in this file.
export const formatStrict = (value, code, opts = {}) => format(value, code, opts);

function format(value, code, opts) {
  const date1904 = !!opts.date1904;
  if (code == null || code === '') code = 'General';
  if (typeof value === 'boolean') return { text: value ? 'TRUE' : 'FALSE', ok: true };
  const f = compileFormat(code);
  if (typeof value === 'string') {
    if (f.bad) return { text: value, ok: false };
    if (!f.text) return { text: value, ok: true };
    return { text: f.text.toks.map((k) => (k.k === 'at' ? value : litText(k))).join(''), ok: true };
  }
  if (typeof value !== 'number' || !isFinite(value)) return { text: String(value), ok: false };
  if (f.bad) return { text: general(value), ok: false };
  const { sec, abs } = pickSection(f, value);
  if (!sec) {
    if (f.nums.length === 0 && f.text) return { text: general(value), ok: true }; // "@" alone
    return { text: HASHES, ok: true };
  }
  if (sec.empty && !sec.color && !sec.cond) return { text: '', ok: true };
  const x = abs ? Math.abs(value) : value;
  if (sec.isDate) {
    const t = renderDate(sec, x, date1904);
    return t === null ? { text: HASHES, ok: true } : { text: t, ok: true };
  }
  if (sec.empty || sec.kind === 'gen' && !sec.toks.some((k) => k.k === 'lit')) return { text: general(x), ok: true };
  const neg = x < 0;
  let r;
  if (sec.kind === 'frac') r = renderFrac(sec, x);
  else if (sec.kind === 'sci') r = renderSci(sec, x);
  else if (sec.kind === 'lit' || sec.kind === 'gen') r = { text: sec.toks.map((k) => (k.k === 'gen' ? general(Math.abs(x)) : litText(k))).join(''), zero: false };
  else r = renderFixed(sec, x);
  const showMinus = neg && ((sec.kind !== 'lit' && sec.kind !== 'gen') || sec.hasGen);
  return { text: (showMinus ? '-' : '') + r.text, ok: true };
}
