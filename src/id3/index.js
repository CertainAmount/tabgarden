// ID3 tags of MP3 files: read them, find text fields that look garbled and what they read as in other encodings,
// and write the chosen fixes without changing a byte of the audio.
import { toSource, hashRange, hashExcept } from './source.js';
import { v2Header, readTag, readV1, findTail } from './tags.js';
import { findFrames, otherFormat } from './mpeg.js';
import { ENCODING_NAMES, bytesShownAs } from './text.js';
import { stringSource, diagnoseItem, rankItems, readAs, FIX_ENCODINGS, round } from './diagnose.js';
import { frameData, frameBytes, keptFlags, buildTag, newTag, concat } from './write.js';
import { setDecoder } from './guess.js';

export { setDecoder, FIX_ENCODINGS };

export const LIMITS = {
  tags: 8, // ID3v2 tags in a row at the start
  tagBytes: 128 * 1024 * 1024, // one ID3v2 tag
  frames: 10000, // frames in one tag
  scan: 128 * 1024, // bytes after the tags searched for the first MPEG frame
  diagnoseItems: 2000, // text fields examined in one file
  diagnoseBytes: 256 * 1024, // bytes scored in one file (each field: its first 4 KiB; fields over 64 KiB are not examined)
  diagnoseMs: 2000, // time spent examining one file
};

const NAMES = { flac: 'FLAC', ogg: 'Ogg', wav: 'WAV', riff: 'RIFF', aiff: 'AIFF', mp4: 'MP4/M4A', ape: "Monkey's Audio", wavpack: 'WavPack', amr: 'AMR', au: 'AU', 'aac-adts': 'AAC (ADTS)' };
const refuse = (code, message, extra) => ({ error: { code, message, ...extra } });
const V1_FIELDS = ['title', 'artist', 'album', 'year', 'comment'];

function itemOf(frame, version) {
  const m = frame.model;
  if (!m) return null;
  return m.strings.map((s) => stringSource(s, m.enc));
}

// open(input, options) -> Promise<doc | { error }>. input: Uint8Array, ArrayBuffer or Blob/File.
export async function open(input, options = {}) {
  try {
    return await read(input, options);
  } catch (e) {
    return refuse('internal', 'The file could not be read.', { detail: String(e && e.message || e) });
  }
}

async function read(input, options) {
  const src = toSource(input);
  if (!src) return refuse('bad-input', 'open() takes a Uint8Array, an ArrayBuffer or a Blob.');
  if (!src.size) return refuse('empty', 'The file is empty.');
  const lim = { ...LIMITS, ...(options.limits || {}) };
  const notes = [];
  const tags = [];
  let pos = 0;
  for (;;) {
    const h = v2Header(await src.read(pos, 10), 0);
    if (!h) break;
    if (h.version < 2 || h.version > 4) { notes.push({ code: 'unknown-id3v2-version', version: h.version, at: pos }); break; }
    if (tags.length >= lim.tags) return refuse('too-many-tags', `More than ${lim.tags} ID3v2 tags in a row at the start.`);
    const total = 10 + h.size + (h.version === 4 && (h.flags & 0x10) ? 10 : 0);
    if (pos + total > src.size) return refuse('tag-larger-than-file', 'An ID3v2 tag says it is longer than the file.', { at: pos, tagSize: total, fileSize: src.size });
    if (total > lim.tagBytes) return refuse('tag-too-large', `An ID3v2 tag is larger than ${lim.tagBytes} bytes.`);
    const t = readTag(await src.read(pos, total), pos, 'front', tags.length, lim);
    if (t.error) return refuse(t.error, 'A tag has more frames than the limit.');
    tags.push(t);
    pos += t.total;
    // zero bytes after a tag (written by some programs) belong to it when another tag follows them
    const peek = await src.read(pos, 65536 + 3);
    let z = 0;
    while (z < peek.length && peek[z] === 0) z++;
    if (z && v2Header(peek, z)) { t.gap = z; pos += z; } else t.gap = 0;
  }
  const audioStart = pos;
  const { tail, audioEnd } = await findTail(src.read, src.size, audioStart);
  for (const t of tail) {
    if (t.kind !== 'id3v2') continue;
    if (t.size > lim.tagBytes) return refuse('tag-too-large', `An ID3v2 tag is larger than ${lim.tagBytes} bytes.`);
    const tag = readTag(await src.read(t.at, t.size), t.at, 'end', tags.length, lim);
    if (tag.error) return refuse(tag.error, 'A tag has more frames than the limit.');
    tag.gap = 0;
    tags.push(tag);
    t.tag = tag.index;
  }
  const v1raw = tail.find((t) => t.kind === 'id3v1');
  const v1 = v1raw ? readV1(v1raw.bytes) : null;

  // audio
  const win = await src.read(audioStart, Math.min(lim.scan, audioEnd - audioStart));
  let skip = 0;
  while (skip < win.length && win[skip] === 0) skip++;
  const other = otherFormat(win, 0) || otherFormat(win, skip);
  if (other) return refuse(other, `This is ${/^[AEIOU]/.test(NAMES[other]) ? 'an' : 'a'} ${NAMES[other]} file, not MP3; this engine does not read it.`, { format: other });
  const first = audioEnd > audioStart ? findFrames(win, 0, win.length === audioEnd - audioStart) : null;
  if (!first) {
    if (!tags.length && !v1) return refuse('not-mp3', 'No ID3 tag and no MPEG audio frames were found; this does not look like an MP3 file.');
    notes.push({ code: audioEnd > audioStart ? 'no-mpeg-frames' : 'no-audio' });
  } else if (first.at > 0) notes.push({ code: 'bytes-before-first-frame', count: first.at });

  // frames and their diagnosis. Budget for one file: at most lim.diagnoseItems fields, lim.diagnoseBytes scored bytes
  // and lim.diagnoseMs of time; fields past it are not examined (note 'diagnosis-budget').
  const frames = [];
  const items = [];
  const budget = { items: 0, bytes: 0, t0: Date.now(), over: false };
  const diagnose = (sources) => {
    const bytes = sources.reduce((n, s) => n + (s.sample ? s.sample.length : 0), 0);
    if (!bytes) return diagnoseItem(sources);
    if (!budget.over && (budget.items >= lim.diagnoseItems || budget.bytes + bytes > lim.diagnoseBytes || Date.now() - budget.t0 > lim.diagnoseMs)) { budget.over = true; notes.push({ code: 'diagnosis-budget' }); }
    if (budget.over) { for (const s of sources) if (s.sample) { s.sample = null; s.skipped = true; } return diagnoseItem(sources); }
    budget.items++; budget.bytes += bytes;
    return diagnoseItem(sources);
  };
  for (const t of tags) {
    t.sizeFixed = (t.version === 4 && t.sizeMode === 'plain') || (t.version === 3 && t.sizeMode === 'syncsafe');
    t.frames.forEach((f, i) => {
      const out = { key: f.key, tag: t.index, index: i, id: f.id, kind: f.kind, size: f.size, flags: f.flags, readable: f.readable, bytes: f.data };
      if (!f.readable) out.unreadable = f.unreadable;
      if (f.textError) out.textError = f.textError;
      if (f.url !== undefined) out.url = f.url;
      if (f.picture) out.picture = f.picture;
      if (f.language !== undefined) out.language = f.language;
      const sources = f.readable && f.model ? itemOf(f) : null;
      if (sources) {
        out.encoding = ENCODING_NAMES[f.model.enc];
        out.values = sources.map((s) => s.shown);
        if (f.kind === 'usertext' || f.kind === 'lang') { out.description = out.values[0]; out.text = out.values[1]; } else if (f.kind === 'userurl' || f.kind === 'picture') { out.description = out.values[0]; out.text = out.values[0]; } else out.text = out.values.join(' / ');
        const odd = sources.map((s) => s.note).filter(Boolean);
        if (odd.length) out.textNotes = [...new Set(odd)];
        if (f.model.ignored) out.ignoredAfterTerminator = true;
        const d = diagnose(sources);
        if (sources.some((s) => s.tooLarge || s.skipped)) out.notExamined = sources.some((s) => s.tooLarge) ? 'too-long' : 'budget';
        out.suspect = d.suspect;
        out.candidates = d.candidates.map((c) => ({ encoding: c.encoding, text: c.values.join(' / '), values: c.values, score: round(c.score) }));
        if (d.examined) items.push({ key: f.key, sources });
        f.sources = sources;
      } else { out.suspect = false; out.candidates = []; }
      frames.push(out);
    });
  }
  if (v1) {
    for (const name of V1_FIELDS) {
      const raw = v1.fields[name];
      const sources = [stringSource(raw, 0)];
      const d = diagnose(sources);
      const key = `v1.${name}`;
      frames.push({ key, tag: 'v1', id: key, kind: 'v1', readable: true, encoding: 'iso-8859-1', bytes: raw, values: [sources[0].shown], text: sources[0].shown, suspect: d.suspect, candidates: d.candidates.map((c) => ({ encoding: c.encoding, text: c.values[0], values: c.values, score: round(c.score) })) });
      if (d.examined) items.push({ key, sources });
      v1.fields[name] = { bytes: raw, text: sources[0].shown, sources };
    }
  }
  const readableFrames = tags.reduce((n, t) => n + (t.readable ? t.frames.filter((f) => f.readable).length : 0), 0);
  const unreadable = tags.reduce((n, t) => n + (t.readable ? t.frames.filter((f) => !f.readable).length : 1), 0);
  if (!v1 && !readableFrames && unreadable) {
    return refuse('unreadable-frames-only', 'The tags hold only compressed or encrypted frames (or a compressed ID3v2.2 tag); there is no text this engine can read.');
  }

  // one encoding for the whole file: the first candidate of every garbled field when it reads that field
  const guess = rankItems(items);
  for (const f of frames) {
    if (!f.candidates || !f.candidates.length) continue;
    if (guess.encoding && !guess.latin) {
      const k = f.candidates.findIndex((c) => c.encoding === guess.encoding);
      if (k > 0 && f.suspect) f.candidates.unshift(...f.candidates.splice(k, 1));
    }
    if (guess.confident && f.suspect && f.candidates[0].encoding === guess.encoding) f.suggested = guess.encoding;
  }
  if (guess.encoding && !guess.latin && !guess.confident && frames.some((f) => f.suspect)) notes.push({ code: 'guess-uncertain', encoding: guess.encoding });

  for (const t of tags) for (const n of t.notes) notes.push({ code: n, tag: t.index });
  const versions = [...tags.map((t) => `ID3v2.${t.version}`), ...(v1 ? [`ID3v${v1.version}`] : [])];
  const doc = {
    size: src.size, versions,
    tags: tags.map((t) => ({ index: t.index, position: t.position, at: t.at, total: t.total, gap: t.gap, version: `2.${t.version}.${t.revision}`, unsync: t.unsync, extendedHeader: !!t.ext, footer: t.footer, experimental: t.experimental, padding: t.padding, frames: t.frames.length, readable: t.readable, frameSizes: t.sizeMode, notes: t.notes })),
    frames,
    v1: v1 ? { version: v1.version, track: v1.track, genre: v1.genre, genreName: v1.genreName, at: v1raw.at } : null,
    audio: { start: audioStart, end: audioEnd, firstFrame: first ? audioStart + first.at : null, mpeg: first ? first.header : null },
    tail: tail.map(({ kind, at, size, tag }) => ({ kind, at, size, ...(tag !== undefined ? { tag } : {}) })),
    guess, notes,
  };
  Object.defineProperty(doc, '_', { value: { src, tags, v1, v1raw, tail } });
  return doc;
}

// The changes that the file-wide guess makes when it is confident: { key: encoding } for each suspect field it reads.
export function suggested(doc) {
  const out = {};
  for (const f of doc.frames) if (f.suggested) out[f.key] = f.suggested;
  return out;
}

// One guess over several files (an album is usually tagged by one program): { encoding, confident, ranking }.
export function guessAcross(docs) {
  const items = [];
  for (const d of docs) {
    if (!d || d.error) continue;
    const { tags, v1 } = d._;
    for (const t of tags) for (const f of t.frames) if (f.sources && f.sources.some((s) => s.sample)) items.push({ sources: f.sources });
    if (v1) for (const n of V1_FIELDS) if (v1.fields[n].sources[0].sample) items.push({ sources: v1.fields[n].sources });
  }
  return rankItems(items);
}

const V1_TO = { 2: { title: 'TT2', artist: 'TP1', album: 'TAL', year: 'TYE', comment: 'COM', track: 'TRK', genre: 'TCO' }, 3: { title: 'TIT2', artist: 'TPE1', album: 'TALB', year: 'TYER', comment: 'COMM', track: 'TRCK', genre: 'TCON' }, 4: { title: 'TIT2', artist: 'TPE1', album: 'TALB', year: 'TDRC', comment: 'COMM', track: 'TRCK', genre: 'TCON' } };

// New strings for one field from a change: { encoding } re-reads the examined bytes; { text } / { values } /
// { description, text } set them. Returns { strings } or { error }.
function newStrings(kind, sources, change) {
  if (typeof change === 'string') change = { encoding: change };
  if (!change || typeof change !== 'object') return { error: 'bad-change' };
  if (change.encoding !== undefined) {
    if (!FIX_ENCODINGS.includes(change.encoding)) return { error: 'unknown-encoding' };
    const v = readAs(sources, change.encoding);
    return v ? { strings: v } : { error: 'cannot-decode' };
  }
  const shown = sources.map((s) => s.shown);
  if (Array.isArray(change.values)) return change.values.every((x) => typeof x === 'string') && change.values.length ? { strings: change.values } : { error: 'bad-change' };
  if (typeof change.text !== 'string' && typeof change.description !== 'string') return { error: 'bad-change' };
  if (kind === 'usertext' || kind === 'lang') return { strings: [change.description ?? shown[0], change.text ?? shown[1]] };
  if (kind === 'userurl' || kind === 'picture') return { strings: [change.description ?? change.text] };
  if (kind === 'v1') return { strings: [change.text] };
  return { strings: [change.text] };
}

// rewrite(doc, changes, options) -> Promise<{ bytes | blob, parts, size, audioSha256Before, audioSha256After,
// changed, notes } | { error }>. changes: { key: encoding | { encoding } | { text } | { values } | { description, text } },
// key being a frame key ('t0.TIT2', 'v1.title'), a frame ID used once in the file ('TIT2'), or '*' for every
// suspect field (with an encoding). options: { padding (bytes added when a front tag grows or is created, 1024),
// newVersion (3 or 4, for a tag created in front when there is none, 3), v1: 'keep' | 'remove', check: true,
// v24Text: 'utf-8' | 'utf-16' (changed frames of an ID3v2.4 tag, 'utf-8') }.
export async function rewrite(doc, changes, options = {}) {
  try {
    return await write(doc, changes, options);
  } catch (e) {
    return refuse('internal', 'The new file could not be made.', { detail: String(e && e.message || e) });
  }
}

async function write(doc, changes, options) {
  if (!doc || doc.error || !doc._) return refuse('bad-doc', 'rewrite() takes the result of open().');
  const { src, tags, v1, tail } = doc._;
  const opts = { padding: 1024, newVersion: 3, v1: 'keep', check: true, ...options };
  if (!Number.isInteger(opts.padding) || opts.padding < 0 || opts.padding > 1 << 20) return refuse('bad-option', 'padding must be 0 to 1048576.');
  if (opts.newVersion !== 3 && opts.newVersion !== 4) return refuse('bad-option', 'newVersion must be 3 or 4.');
  // v24Text: the encoding of changed and added frames in an ID3v2.4 tag. 'utf-8' ($03, the default) or 'utf-16'
  // ($01 with a byte order mark, which ID3v2.4 allows too and ID3v2.2/2.3 readers know). ID3v2.2/2.3 tags are always
  // written in UTF-16: they have no UTF-8.
  if (opts.v24Text !== undefined && opts.v24Text !== 'utf-8' && opts.v24Text !== 'utf-16') return refuse('bad-option', "v24Text must be 'utf-8' or 'utf-16'.");
  const encFor = (version) => (version === 4 && opts.v24Text !== 'utf-16' ? 3 : 1);
  // resolve keys
  const byKey = new Map(doc.frames.map((f) => [f.key, f]));
  const plan = new Map();
  for (const [k, change] of Object.entries(changes || {})) {
    let targets;
    if (k === '*') targets = doc.frames.filter((f) => f.suspect);
    else if (byKey.has(k)) targets = [byKey.get(k)];
    else {
      const same = doc.frames.filter((f) => f.id === k && f.tag !== 'v1');
      if (same.length !== 1) return refuse('unknown-key', `No single field "${k}" in this file.`, { key: k });
      targets = same;
    }
    for (const f of targets) plan.set(f.key, change);
  }
  if (!plan.size) return refuse('nothing-to-change', 'No change was given.');

  const changedByTag = new Map(); // tag index -> Map(frame index -> bytes)
  const v1Fix = {};
  const expect = new Map(); // frame key -> values expected after the change
  const notes = [];
  for (const [key, change] of plan) {
    const f = byKey.get(key);
    if (f.tag === 'v1') {
      const r = newStrings('v1', v1.fields[f.id.slice(3)].sources, change);
      if (r.error) return refuse(r.error, `The change for ${key} cannot be made.`, { key });
      v1Fix[f.id.slice(3)] = r.strings[0];
      continue;
    }
    const t = tags[f.tag];
    const fr = t.frames[f.index];
    if (!t.readable || !fr.readable || !fr.model) return refuse('not-writable', `${key} cannot be changed (not readable text).`, { key });
    const r = newStrings(fr.kind, fr.sources, change);
    if (r.error) return refuse(r.error, `The change for ${key} cannot be made.`, { key });
    let strings = r.strings;
    if (fr.kind === 'text' && t.version < 4 && strings.length > 1) strings = [strings.join('/')];
    if (fr.kind === 'list' && strings.length < 1) return refuse('bad-change', `${key}: a list needs values.`, { key });
    const enc = encFor(t.version);
    const data = frameData(fr.kind, fr.model, strings, enc, t.version);
    const bytes = frameBytes(t.version, fr.id, keptFlags(t.version, fr.flags), fr.group, data, t.version === 4 && t.unsync);
    if (!changedByTag.has(t.index)) changedByTag.set(t.index, new Map());
    changedByTag.get(t.index).set(f.index, bytes);
    expect.set(key, strings);
  }

  // fixed ID3v1 fields: the v1 bytes stay; the text goes into the first front tag when it has no frame for it
  const front = tags.filter((t) => t.position === 'front');
  const added = [];
  let created = null;
  const v1Keys = Object.keys(v1Fix);
  if (v1Keys.length) {
    notes.push({ code: 'v1-kept', fields: v1Keys });
    const target = front.find((t) => t.readable);
    const ver = target ? target.version : opts.newVersion;
    const have = new Set(front.flatMap((t) => t.frames.map((f) => f.id)));
    // A file with only ID3v1 gets a new ID3v2 tag. Players read ID3v2 first, so every ID3v1 field goes into it, not
    // only the fixed ones: the other text fields as shown, the year, the track (ID3v1.1) and the genre name.
    const carry = [];
    if (!target && !front.length) {
      for (const name of V1_FIELDS) if (!(name in v1Fix) && v1.fields[name].text) carry.push([name, v1.fields[name].text]);
      if (doc.v1.track) carry.push(['track', String(doc.v1.track)]);
      if (doc.v1.genreName) carry.push(['genre', doc.v1.genreName]);
    }
    for (const name of [...v1Keys, ...carry.map((c) => c[0])]) {
      const text = name in v1Fix ? v1Fix[name] : carry.find((c) => c[0] === name)[1];
      const id = V1_TO[ver][name];
      if (have.has(id) || (name === 'year' && (have.has('TYER') || have.has('TDRC') || have.has('TYE')))) { notes.push({ code: 'v1-field-has-v2-frame', field: name, frame: id }); continue; }
      const enc = encFor(ver);
      const kind = name === 'comment' ? 'lang' : 'text';
      const model = { prefix: kind === 'lang' ? Uint8Array.from('und', (c) => c.charCodeAt(0)) : new Uint8Array(0) };
      const strings = kind === 'lang' ? ['', text] : [text];
      added.push({ id, bytes: frameBytes(ver, id, [0, 0], null, frameData(kind, model, strings, enc, ver), ver === 4 && target && target.unsync), strings });
    }
    if (added.length && !target) {
      if (front.length) return refuse('not-writable', 'The ID3v2 tag in front cannot be read, so the fixed ID3v1 text has nowhere to go.');
      created = newTag(opts.newVersion, added.map((a) => a.bytes), opts.padding);
      notes.push({ code: 'tag-created', version: `2.${opts.newVersion}` });
    } else if (added.length) {
      if (!changedByTag.has(target.index)) changedByTag.set(target.index, new Map());
    }
  }

  for (const t of tags) if (changedByTag.has(t.index) && t.keepUnknown) return refuse('not-writable', 'This tag has bytes after its frames whose place in the file cannot be told (whole-tag unsynchronisation); it is not rewritten.', { tag: t.index });

  // assemble: front tags, audio, tail. replaced: spans of the original that new bytes stand for; inserted: where the
  // new bytes are in the output. Everything else must come through unchanged and in order (checked below).
  const parts = [], replaced = [], inserted = [];
  let outAt = 0;
  const lenOf = (p) => (p instanceof Uint8Array ? p.length : p.size);
  const put = (p) => { parts.push(p); outAt += lenOf(p); };
  const putNew = (b) => { inserted.push([outAt, outAt + b.length]); put(b); };
  const rebuilt = (t, bytes) => {
    replaced.push([t.at, t.keep ? t.keep.from : t.at + t.total]);
    putNew(bytes);
    if (t.keep) {
      put(src.part(t.keep.from, t.keep.to));
      if (t.footer) replaced.push([t.keep.to, t.at + t.total]);
    }
  };
  if (created) putNew(created);
  const addTarget = added.length && !created ? front.find((t) => t.readable) : null;
  for (const t of front) {
    if (changedByTag.has(t.index)) {
      const r = buildTag(t, changedByTag.get(t.index), t === addTarget ? added.map((a) => a.bytes) : [], opts);
      if (r.error) return refuse(r.error, 'The new tag would be too large.');
      rebuilt(t, r.bytes);
      for (const n of r.notes) notes.push({ code: n, tag: t.index });
    } else put(src.part(t.at, t.at + t.total));
    if (t.gap) put(src.part(t.at + t.total, t.at + t.total + t.gap));
  }
  put(src.part(doc.audio.start, doc.audio.end));
  for (const tl of tail) {
    if ((tl.kind === 'id3v1' || tl.kind === 'id3v1-enhanced') && opts.v1 === 'remove') { replaced.push([tl.at, tl.at + tl.size]); notes.push({ code: 'v1-removed', kind: tl.kind }); continue; }
    if (tl.kind === 'id3v2' && changedByTag.has(tl.tag)) {
      const r = buildTag(tags[tl.tag], changedByTag.get(tl.tag), [], opts);
      if (r.error) return refuse(r.error, 'The new tag would be too large.');
      rebuilt(tags[tl.tag], r.bytes);
      for (const n of r.notes) notes.push({ code: n, tag: tl.tag });
    } else put(src.part(tl.at, tl.at + tl.size));
  }
  const isBytes = src.kind === 'bytes';
  const result = isBytes ? concat(parts) : new Blob(parts);
  const size = isBytes ? result.length : result.size;

  // The engine checks its own result:
  // - every byte of the original outside the replaced tag spans is in the new file, in the same order, and nothing
  //   else is (SHA-256 of the original without the replaced spans = SHA-256 of the new file without the new tags);
  // - the new file read again has an ID3v2 tag exactly where each new tag was put;
  // - the changed fields read back as written.
  // The audio section is hashed as well (audioSha256Before/After); it can differ only when a tag's size field
  // covered audio, whose bytes then follow the new tag unchanged and count as audio again.
  const out = { size, parts, changed: [...plan.keys()], notes };
  if (isBytes) out.bytes = result; else out.blob = result;
  out.audioSha256Before = await hashRange(src, doc.audio.start, doc.audio.end);
  if (!opts.check) return out;
  const again = await open(result);
  if (again.error) return refuse('self-check-failed', 'The new file could not be read back.', { detail: again.error.code });
  const keptBefore = await hashExcept(src, replaced), keptAfter = await hashExcept(again._.src, inserted);
  out.keptSha256 = keptAfter.hash;
  out.keptSame = keptBefore.hash === keptAfter.hash && keptBefore.length === keptAfter.length;
  if (!out.keptSame) return refuse('self-check-failed', 'Bytes of the original outside the rewritten tags differ in the new file.', { before: keptBefore.hash, after: keptAfter.hash });
  for (const [a, e] of inserted) if (!again.tags.some((t) => t.at === a && t.total === e - a)) return refuse('self-check-failed', 'A new tag is not read back where it was written.', { at: a });
  out.audioSha256After = await hashRange(again._.src, again.audio.start, again.audio.end);
  out.audioSame = out.audioSha256After === out.audioSha256Before && again.audio.end - again.audio.start === doc.audio.end - doc.audio.start;
  if (!out.audioSame) notes.push({ code: 'audio-section-includes-kept-bytes' });
  const byKey2 = new Map(again.frames.map((f) => [f.key, f]));
  for (const [key, strings] of expect) {
    const f = byKey2.get(key);
    if (!f || !f.values || f.values.join('\u0000') !== strings.join('\u0000')) return refuse('self-check-failed', `${key} does not read back as written.`, { key });
  }
  for (const a of added) {
    const f = again.frames.find((x) => x.id === a.id && x.tag !== 'v1');
    const want = a.strings[a.strings.length - 1];
    if (!f || (f.kind === 'lang' ? f.text : f.values.join('/')) !== want) return refuse('self-check-failed', `${a.id} does not read back as written.`);
  }
  out.reread = again;
  return out;
}

export { bytesShownAs };
