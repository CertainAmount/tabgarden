// Which text fields look garbled, and what they read as in other encodings.
//
// The bytes examined for a string:
// - declared ISO-8859-1 (encoding byte 0), and ID3v1 fields: the stored bytes;
// - declared UTF-8 that is not valid UTF-8: the stored bytes;
// - declared UTF-16 or valid UTF-8 whose every character is in ISO-8859-1 or windows-1252: the bytes those characters
//   stand for in windows-1252. That is how text looks after a program read legacy bytes (or UTF-8) as Latin-1 and
//   saved the result as Unicode ("double" garbling); reading those bytes again undoes it.
// A string without bytes above 0x7F, or with a character outside both code pages (real Unicode text), is not examined.
import { decodeAs, scoreBytes as score, SINGLE } from './guess.js';

// scores are needed twice (per field, then for the whole file): kept per sample
const cache = new WeakMap();
function scoreBytes(b, enc) {
  let m = cache.get(b);
  if (!m) cache.set(b, m = new Map());
  if (!m.has(enc)) { const r = score(b, enc); m.set(enc, r && { score: r.score, chars: r.chars, text: r.text }); }
  return m.get(enc);
}
import { decodeDeclared, bytesShownAs, hasHigh } from './text.js';

// candidates offered, in the order that breaks ties
export const FIX_ENCODINGS = ['iso-8859-1', 'windows-1252', 'utf-8', 'euc-kr', 'shift_jis', 'gbk', 'big5', 'windows-1251', 'windows-1250',
  'windows-1253', 'windows-1254', 'windows-1255', 'windows-1256', 'windows-1257', 'windows-874', 'koi8-r'];
const MULTI = new Set(['euc-kr', 'shift_jis', 'gbk', 'big5']);
const SHOWN = new Set(['iso-8859-1', 'windows-1252']);
const validUtf8 = (b) => decodeAs(b, 'utf-8') !== null;

// Limits of the diagnosis: a string longer than FIELD_MAX bytes is not examined (it can still be rewritten in a
// chosen encoding); of a longer string than SAMPLE_MAX only the first SAMPLE_MAX bytes are scored, cut after an ASCII
// byte so that no character is split.
export const FIELD_MAX = 64 * 1024, SAMPLE_MAX = 4096;
function sampleOf(b) {
  if (b.length <= SAMPLE_MAX) return b;
  for (let i = SAMPLE_MAX; i > SAMPLE_MAX / 2; i--) if (b[i - 1] < 0x80) return b.subarray(0, i);
  return null; // no ASCII byte to cut at: not examined
}
// One string: what is shown, the bytes a new reading starts from (bytes), and the part of them scored (sample).
// enc: encoding byte, or 0 for ID3v1.
export function stringSource(raw, enc) {
  const d = decodeDeclared(raw, enc);
  let s;
  if (enc === 0) s = { shown: d.text, bytes: hasHigh(raw) ? raw : null, via: 'bytes', note: d.note };
  else if (enc === 3 && !validUtf8(raw)) s = { shown: d.text, bytes: raw, via: 'bytes', broken: true, note: d.note };
  else { const b = bytesShownAs(d.text); s = { shown: d.text, bytes: b && hasHigh(b) ? b : null, via: 'shown', note: d.note }; }
  s.sample = s.bytes && s.bytes.length <= FIELD_MAX ? sampleOf(s.bytes) : null;
  if (s.bytes && !s.sample) s.tooLarge = true;
  return s;
}

// Reads the strings of an item in one encoding: values, or null when one of them cannot be read in it.
export function readAs(sources, enc, max = false) {
  const out = [];
  for (const s of sources) {
    if (!s.bytes) { out.push(s.shown); continue; }
    if (s.tooLarge && max) { out.push(null); continue; } // not shown for long fields (see candidatesFor)
    // candidates of a string longer than the scored part show only that part, followed by U+2026; the whole string is
    // decoded when the encoding is chosen (rewrite)
    if (max && s.sample && s.sample.length < s.bytes.length) { const t = decodeAs(s.sample, enc); if (t === null) return null; out.push(t + '\u2026'); continue; }
    const t = decodeAs(s.bytes, enc);
    if (t === null) return null;
    out.push(t);
  }
  return out;
}

// Scores of every candidate for one item (a frame or an ID3v1 field): [{ encoding, score, chars, values }] valid
// ones only, best first.
export function candidatesFor(sources) {
  const parts = sources.filter((s) => s.sample).map((s) => s.sample);
  if (!parts.length) return [];
  const out = [];
  FIX_ENCODINGS.forEach((enc, order) => {
    let sum = 0, n = 0;
    for (const b of parts) {
      const r = scoreBytes(b, enc);
      if (!r) return;
      sum += r.score * r.chars; n += r.chars;
    }
    const values = readAs(sources, enc, true);
    if (values) out.push({ encoding: enc, score: n ? sum / n : 0, chars: n, values, order });
  });
  out.sort((a, b) => (b.score - a.score) || (a.order - b.order));
  return out;
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const round = (x) => Math.round(x * 1000) / 1000;

// Diagnosis of one item. shownValues: what a player shows. Returns { suspect, candidates, shownScore }.
export function diagnoseItem(sources) {
  const cands = candidatesFor(sources);
  if (!cands.length) return { suspect: false, candidates: [], examined: false };
  const shown = sources.map((s) => (s.sample && s.bytes && s.sample.length < s.bytes.length ? s.shown.slice(0, s.sample.length) + '\u2026' : s.shown));
  const asShown = cands.find((c) => SHOWN.has(c.encoding) && same(c.values, shown));
  const broken = sources.some((s) => s.broken);
  const top = cands[0];
  const suspect = broken || (!same(top.values, shown) && (!asShown || top.score >= asShown.score + 0.25));
  return { suspect, candidates: cands, shownScore: asShown ? round(asShown.score) : null, examined: true };
}

// Ranks the candidates over many items (all text of one file, or of several files): an encoding that cannot read
// one of the items is ranked after those that read all.
// confident, only when all of these hold:
// - the best reading is not what players already show, reads every item, and scores at least 0.7 on average over at
//   least 2 characters;
// - every other candidate that reads every item and gives different text scores at least 0.2 lower (this also keeps
//   apart the two-byte encodings, whose byte ranges overlap: Korean and Chinese titles of common characters score
//   alike and are then not confident);
// - if the best is a single-byte code page: no other candidate (single-byte or two-byte) reads every item with
//   different text unless it scores at least 0.5 lower (single-byte pages read any byte, so only the letters tell
//   them apart).
export function rankItems(items) {
  const examined = items.filter((it) => it.sources.some((s) => s.sample));
  if (!examined.length) return { encoding: null, confident: false, ranking: [], items: 0 };
  const ranking = FIX_ENCODINGS.map((enc, order) => {
    let sum = 0, n = 0, read = 0;
    const texts = [];
    let same = true;
    for (const it of examined) {
      let ok = true, s1 = 0, n1 = 0;
      for (const s of it.sources) {
        if (!s.sample) continue;
        const r = scoreBytes(s.sample, enc);
        if (!r) { ok = false; break; }
        s1 += r.score * r.chars; n1 += r.chars; texts.push(r.text);
        if (r.text !== s.shown) same = false;
      }
      if (ok) { read++; sum += s1; n += n1; } else { texts.push(null); same = false; }
    }
    return { encoding: enc, readsAll: read === examined.length, read, score: n ? sum / n : 0, chars: n, texts, same, order };
  });
  ranking.sort((a, b) => (b.readsAll - a.readsAll) || (b.read - a.read) || (b.score - a.score) || (a.order - b.order));
  const best = ranking[0];
  const key = (r) => r.texts.join('\u0000');
  const others = ranking.slice(1).filter((r) => r.readsAll && key(r) !== key(best));
  const close = (group, margin) => others.some((r) => group.has(r.encoding) && r.score > best.score - margin);
  // `same`: the best reading is what players already show (nothing to fix)
  const confident = !best.same && best.readsAll && best.chars >= 2 && best.score >= 0.7 && !others.some((r) => r.score > best.score - 0.2) &&
    !(SINGLE.has(best.encoding) && (close(SINGLE, 0.5) || close(MULTI, 0.5)));
  return {
    encoding: best.encoding, confident, latin: best.same, items: examined.length,
    ranking: ranking.map((r) => ({ encoding: r.encoding, readsAll: r.readsAll, read: r.read, score: round(r.score), chars: r.chars })),
  };
}

export { round };
