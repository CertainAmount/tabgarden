import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, progress, UserError } from '../common.js';
import { open, guessAcross, fileModel, firstPick, columnsFor, changesFor, firstTicked, writeOptions, fixFile, outNames, cut, ORDER, LIMITS } from '../mp3-tags.js';

// One or more MP3 files. Choosing them reads only their tags (and the start and end of the audio), lays out for each
// file what players show now beside what the same bytes read as in other encodings, with the likeliest one picked;
// Start writes a copy of each file with the picked fields in Unicode and every other byte as it was. Values from the
// files reach the page as text only (el() and textContent), never as HTML.
preloadZip(); // the ZIP writer for several copies, fetched when idle after load
const ENC = { 'euc-kr': 'mtEncKo', shift_jis: 'mtEncJa', gbk: 'mtEncZh', big5: 'mtEncTw', 'windows-1251': 'mtEncRu', 'windows-1252': 'mtEncWe', 'utf-8': 'mtEncU8', 'windows-1250': 'mtEncCe',
  'windows-1253': 'mtEncEl', 'windows-1254': 'mtEncTr', 'windows-1255': 'mtEncHe', 'windows-1256': 'mtEncAr', 'windows-1257': 'mtEncBa', 'windows-874': 'mtEncTh', 'koi8-r': 'mtEncKoi', 'iso-8859-1': 'mtEncL1' };
const FIELD = { TIT2: 'mtFTitle', TT2: 'mtFTitle', TPE1: 'mtFArtist', TP1: 'mtFArtist', TALB: 'mtFAlbum', TAL: 'mtFAlbum', TPE2: 'mtFAlbumArtist', TP2: 'mtFAlbumArtist', TCOM: 'mtFComposer', TCM: 'mtFComposer', TCON: 'mtFGenre', TCO: 'mtFGenre',
  COMM: 'mtFComment', COM: 'mtFComment', USLT: 'mtFLyrics', ULT: 'mtFLyrics', APIC: 'mtFPicture', PIC: 'mtFPicture', TXXX: 'mtFUser', TXX: 'mtFUser', TYER: 'mtFYear', TYE: 'mtFYear', TDRC: 'mtFYear', TRCK: 'mtFTrack', TRK: 'mtFTrack',
  'v1.title': 'mtF1Title', 'v1.artist': 'mtF1Artist', 'v1.album': 'mtF1Album', 'v1.year': 'mtF1Year', 'v1.comment': 'mtF1Comment' };
const REFUSE = { empty: 'mtEmpty', 'not-mp3': 'mtNotMp3', 'tag-larger-than-file': 'mtTagLong', 'tag-too-large': 'mtTagBig', 'too-many-tags': 'mtTooManyTags', 'too-many-frames': 'mtTooManyFrames', 'unreadable-frames-only': 'mtUnreadableOnly', 'bad-input': 'mtInternal', internal: 'mtInternal' };
const FORMAT = { flac: 'FLAC', ogg: 'Ogg', wav: 'WAV', riff: 'RIFF', aiff: 'AIFF', mp4: 'MP4 (M4A)', ape: "Monkey's Audio", wavpack: 'WavPack', amr: 'AMR', au: 'AU', 'aac-adts': 'AAC (ADTS)' };
const PAGE = 20; // files drawn at first and added by each "Show more"
const ROWS = 40; // fields shown for one file (all are written)
const num = (n) => Number(n).toLocaleString('en-US');
const encName = (e) => T[ENC[e]] || e;
const fieldName = (r) => { const k = FIELD[r.key.startsWith('v1.') ? r.key : r.id]; return k ? fmt(T[k], { d: r.description || '' }) : fmt(T.mtFOther, { id: r.id }); };
const opts = document.getElementById('options');
let current = null; // { files, reading, done, items: [{ file, doc, error, m, pick, ticked }], across, shown }
let uid = 0;

function refusal(f, e) {
  if (FORMAT[e.code]) return fmt(T.mtOther, { file: f.name, format: FORMAT[e.code] });
  return fmt(T[REFUSE[e.code] || 'mtInternal'], { file: f.name });
}
const settings = () => ({ batch: document.getElementById('mt-all')?.value || 'auto', format: document.getElementById('mt-format')?.value || 'v23', v1: document.getElementById('mt-v1')?.value || 'keep' });

// ---------- drawing ----------
function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) { opts.replaceChildren(el('p', { class: 'hint', id: 'mt-reading' }, fmt(T.mtReading, { k: num(c.done), n: num(c.files.length) }))); return; }
  if (c.error) { opts.replaceChildren(...c.error.split('\n').map((x) => el('p', { class: 'cx-err' }, x))); return; } // one line per file
  const all = el('select', { id: 'mt-all' },
    el('option', { value: 'auto' }, c.across && c.across.confident ? fmt(T.mtAuto, { enc: encName(c.across.encoding) }) : T.mtAutoEach),
    ...ORDER.map((e) => el('option', { value: e }, encName(e))),
    el('option', { value: 'keep' }, T.mtKeepAll));
  const format = el('select', { id: 'mt-format' }, el('option', { value: 'v23' }, T.mtV23), el('option', { value: 'v24' }, T.mtV24));
  const v1 = el('select', { id: 'mt-v1' }, el('option', { value: 'keep' }, T.mtV1Keep), el('option', { value: 'remove' }, T.mtV1Remove));
  opts.replaceChildren(
    el('p', { class: 'hint', id: 'mt-summary' }),
    el('label', { class: 'cx-wrap' }, T.mtAllLabel, ' ', all),
    el('label', { class: 'cx-wrap' }, T.mtFormatLabel, ' ', format),
    el('label', { class: 'cx-wrap' }, T.mtV1Label, ' ', v1),
    el('p', { class: 'hint' }, T.mtWhyV1),
    el('div', { class: 'cx-list', id: 'mt-list' }));
  summary();
  list();
}
function summary() {
  const c = current, items = c.items;
  const bad = items.filter((x) => x.error).length, garbled = items.filter((x) => x.m && x.m.suspect).length, fine = items.length - bad - garbled;
  const parts = [fmt(items.length === 1 ? T.mtOneFile : T.mtFiles, { n: num(items.length) })];
  if (garbled) parts.push(fmt(T.mtSumGarbled, { n: num(garbled) }));
  if (fine) parts.push(fmt(T.mtSumFine, { n: num(fine) }));
  if (bad) parts.push(fmt(T.mtSumLeft, { n: num(bad) }));
  document.getElementById('mt-summary').textContent = parts.join(' ').replace(/;$/, '.');
}
function list() {
  const c = current, box = document.getElementById('mt-list');
  const kids = c.items.slice(0, c.shown).map(panel);
  if (c.items.length > c.shown) kids.push(el('button', { type: 'button', class: 'btn small', id: 'mt-more' }, fmt(T.mtMore, { k: num(Math.min(PAGE, c.items.length - c.shown)), n: num(c.items.length - c.shown) })));
  box.replaceChildren(...kids);
}
// One file: its name and state, the encodings to pick from, and the table of fields side by side.
function panel(it) {
  const f = it.file;
  const box = el('div', { class: 'mt-file', 'data-file': f.name });
  if (it.error) { box.append(el('p', { class: 'cx-err mt-name' }, it.error)); return box; }
  const m = it.m;
  it.id ||= ++uid;
  const head = it.pick === 'keep' ? (m.nothing ? fmt(T.mtNothing, { file: f.name }) : fmt(T.mtKept, { file: f.name })) : fmt(it.pick === m.guess && m.confident ? T.mtPickedSure : T.mtPicked, { file: f.name, enc: encName(it.pick) });
  box.append(el('p', { class: 'mt-name' }, head));
  for (const n of it.notes) box.append(el('p', { class: 'hint' }, n));
  if (!m.rows.length) return box;
  const cols = columnsFor(m, it.pick);
  // one choice per file: the table's columns in order, then "Leave as it is" (a select: 48 px, and short on a phone)
  const opt = (value, label) => { const o = el('option', { value }, label); if (it.pick === value) o.selected = true; return o; };
  box.append(el('label', { class: 'cx-wrap mt-pick' }, fmt(T.mtPickLegend, { file: f.name }), ' ',
    el('select', { id: `mt-pick-${it.id}`, 'data-item': String(it.id) }, ...cols.map((e) => opt(e, e === m.guess ? fmt(T.mtGuessMark, { enc: encName(e) }) : encName(e))), opt('keep', T.mtKeepOne))));
  const cap = `mt-cap-${it.id}`;
  const rows = m.rows.slice(0, ROWS).map((r) => {
    const tick = el('input', { type: 'checkbox', 'data-item': String(it.id), 'data-key': r.key, 'aria-label': fmt(T.mtTickLabel, { field: fieldName(r), file: f.name }) });
    tick.checked = it.ticked.has(r.key);
    const cell = (e) => {
      if (r.notExamined) return el('td', { class: e === it.pick ? 'mt-on' : '' }, T.mtLong);
      const v = r.read[e];
      return el('td', { class: (e === it.pick ? 'mt-on' : '') + (v === undefined ? ' mt-none' : '') }, v === undefined ? T.mtCannot : cut(v));
    };
    // the box to tick and the field's name share one cell, so that on a phone the first readings fit beside "Shown now"
    return el('tr', { class: r.suspect ? 'mt-bad' : '' }, el('th', { scope: 'row' }, el('label', { class: 'mt-tick' }, tick, el('span', {}, fieldName(r), el('br'), el('span', { class: 'mt-id' }, r.key.startsWith('v1.') ? 'ID3v1' : r.id)))), el('td', {}, cut(r.nowShown)), ...cols.map(cell));
  });
  // the table's name above its scrolling box (a caption inside it would scroll away with a wide table)
  box.append(el('p', { class: 'mt-cap', id: cap }, fmt(T.mtCaption, { file: f.name })));
  box.append(el('div', { class: 'cx-table mt-table', role: 'region', 'aria-labelledby': cap, tabindex: '0' }, el('table', { 'aria-labelledby': cap },
    el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, T.mtColField), el('th', { scope: 'col' }, T.mtColNow), ...cols.map((e) => el('th', { scope: 'col', class: e === it.pick ? 'mt-on' : '' }, encName(e), e === it.pick ? el('span', { class: 'mt-id' }, ' ' + T.mtColPicked) : '')))),
    el('tbody', {}, ...rows))));
  box.append(el('p', { class: 'hint mt-scroll' }, T.mtScroll));
  if (m.rows.length > ROWS) box.append(el('p', { class: 'hint' }, fmt(T.mtMoreRows, { n: num(m.rows.length - ROWS) })));
  if (it.pick !== 'keep') {
    const { skipped } = changesFor(m, it.pick, it.ticked);
    if (skipped.length) box.append(el('p', { class: 'hint' }, fmt(T.mtSkipped, { n: num(skipped.length), enc: encName(it.pick) })));
  }
  return box;
}
const byId = (id) => current && current.items.find((x) => x.id === Number(id));
function redraw(it) {
  const old = document.querySelector(`#mt-list .mt-file[data-file="${CSS.escape(it.file.name)}"]`);
  const i = current.items.indexOf(it);
  const box = [...document.querySelectorAll('#mt-list .mt-file')][i];
  (box || old)?.replaceWith(panel(it));
}
opts.addEventListener('change', (e) => {
  const t = e.target, c = current;
  if (!c || c.reading || c.error) return;
  if (t.id === 'mt-all') { for (const it of c.items) if (it.m) it.pick = firstPick(it.m, { batch: t.value, across: c.across }); list(); return; }
  if (t.tagName === 'SELECT' && t.dataset.item) {
    const it = byId(t.dataset.item); if (!it) return;
    it.pick = t.value;
    // the panel is drawn again (columns, marks); focus goes back to its choice
    redraw(it);
    document.getElementById(`mt-pick-${it.id}`)?.focus();
    return;
  }
  if (t.type === 'checkbox' && t.dataset.key) { const it = byId(t.dataset.item); if (!it) return; if (t.checked) it.ticked.add(t.dataset.key); else it.ticked.delete(t.dataset.key); }
});
opts.addEventListener('click', (e) => {
  if (e.target.id !== 'mt-more') return;
  const c = current; const first = c.shown;
  c.shown = Math.min(c.items.length, c.shown + PAGE); list();
  document.querySelectorAll('#mt-list .mt-file')[first]?.querySelector('input, .mt-name')?.focus?.();
});

// ---------- reading ----------
function openNotes(it) {
  const d = it.doc, out = [];
  const hidden = d.frames.filter((x) => !x.readable).length;
  if (hidden) out.push(fmt(T.mtHidden, { n: num(hidden) }));
  if (d.notes.some((n) => n.code === 'diagnosis-budget') || it.m.rows.some((r) => r.notExamined)) out.push(fmt(T.mtBudget, { items: num(LIMITS.diagnoseItems), kib: num(LIMITS.diagnoseBytes / 1024), s: num(LIMITS.diagnoseMs / 1000) }));
  if (d.notes.some((n) => n.code === 'no-mpeg-frames' || n.code === 'no-audio')) out.push(fmt(T.mtNoAudio, { kib: num(LIMITS.scan / 1024) }));
  return out;
}
async function choose(files) {
  if (!files.length) { current = null; draw(); return; }
  const c = { files: files.slice(), reading: true, done: 0, items: [], shown: PAGE };
  current = c; draw();
  c.ready = (async () => {
    try {
      let shownAt = 0;
      for (const f of files) {
        const doc = await open(f);
        const it = { file: f, notes: [], ticked: new Set() };
        if (doc.error) it.error = refusal(f, doc.error);
        else { it.doc = doc; it.m = fileModel(doc); it.ticked = firstTicked(it.m); it.notes = openNotes(it); }
        c.items.push(it);
        c.done++;
        if (current === c && performance.now() - shownAt > 150) { shownAt = performance.now(); const p = document.getElementById('mt-reading'); if (p) p.textContent = fmt(T.mtReading, { k: num(c.done), n: num(files.length) }); }
      }
      const docs = c.items.filter((x) => x.doc).map((x) => x.doc);
      if (!docs.length) throw new UserError(c.items.map((x) => x.error).join('\n'));
      const g = docs.length > 1 ? guessAcross(docs) : null;
      c.across = g && g.encoding && !g.latin ? { encoding: g.encoding, confident: g.confident } : null;
      for (const it of c.items) if (it.m) it.pick = firstPick(it.m, { across: c.across });
    } catch (e) { c.error = e instanceof UserError ? e.message : fmt(T.mtInternal, { file: files.map((f) => f.name).join(', ') }); if (!(e instanceof UserError)) console.warn(e); }
    c.reading = false;
    if (current === c) draw();
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'audio/mpeg,audio/mp3,.mp3,audio/mp4,.m4a,audio/flac,.flac,audio/ogg,.ogg,.opus,audio/wav,.wav,audio/aiff,.aif,.aiff', multiple: true, reorder: false, skipped: T.mtSkippedType, onChange: (files) => choose(files) });

// ---------- writing ----------
const NOTE = { 'unsynchronisation-removed': 'mtNoteUnsync', 'extended-header-dropped': 'mtNoteExt', 'tag-created': 'mtNoteCreated', 'v1-removed': 'mtNoteV1Removed', 'bytes-after-frames-kept': 'mtNoteKeptBytes' };
const WRITE_ERR = { 'cannot-decode': 'mtErrDecode', 'self-check-failed': 'mtErrCheck', 'not-writable': 'mtErrWritable' };
function previewTable(done) {
  const rows = [];
  for (const d of done) {
    // the file's name and its audio check once, spanning its rows
    const k = d.rows.length;
    d.rows.forEach((r, i) => rows.push(el('tr', {}, ...(i ? [] : [el('th', { scope: 'rowgroup', rowspan: String(k) }, d.name)]), el('td', {}, fieldName(r)), el('td', {}, cut(r.value)), el('td', {}, r.encoding === 'utf-8' ? 'UTF-8' : 'UTF-16'),
      ...(i ? [] : [el('td', { rowspan: String(k) }, fmt(d.extra ? T.mtAudioKept : T.mtAudioSame, { sha: d.sha.slice(0, 12), n: num(d.extra) }))]))));
    if (rows.length >= 200) break; // (whole files only)
  }
  const n = done.reduce((k, d) => k + d.rows.length, 0);
  const box = el('div', { class: 'cx-table mt-table mt-result', role: 'region', 'aria-labelledby': 'mt-rcap', tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id: 'mt-rcap' }, fmt(n > rows.length ? T.mtResultCapMore : T.mtResultCap, { k: num(rows.length), n: num(n) })),
    el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, T.mtRFile), el('th', { scope: 'col' }, T.mtRField), el('th', { scope: 'col' }, T.mtRSaved), el('th', { scope: 'col' }, T.mtRAs), el('th', { scope: 'col' }, T.mtRAudio))),
    el('tbody', {}, ...rows)));
  const out = document.getElementById('output'), first = out.querySelector(':scope > .dl-row');
  if (first) first.after(box); else out.append(box);
}
document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) await choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const s = settings(), o = writeOptions(s.format, s.v1);
  const names = outNames(c.items.map((x) => x.file.name));
  const done = [], said = [];
  let kept = 0, fine = 0;
  for (const [i, it] of c.items.entries()) {
    progress(i + 1, c.items.length);
    if (it.error) { said.push(it.error); continue; }
    if (it.pick === 'keep') { if (it.m.nothing) fine++; else kept++; continue; }
    const { changes } = changesFor(it.m, it.pick, it.ticked);
    const r = await fixFile(it.doc, changes, o);
    if (r.unchanged) { kept++; continue; }
    if (r.error) {
      const row = it.m.rows.find((x) => x.key === r.key);
      said.push(fmt(T[WRITE_ERR[r.error]] || T.mtErrOther, { file: it.file.name, field: row ? fieldName(row) : '', enc: encName(it.pick), code: r.error }));
      continue;
    }
    done.push({ ...r, name: names[i], file: it.file });
    for (const n of new Set(r.notes.map((x) => x.code))) if (NOTE[n]) said.push(fmt(T[NOTE[n]], { file: it.file.name, v: s.format === 'v24' ? '4' : '3' }));
  }
  if (fine) note(fmt(fine === 1 ? T.mtDoneFineOne : T.mtDoneFine, { n: num(fine) }));
  if (kept) note(fmt(kept === 1 ? T.mtDoneKeptOne : T.mtDoneKept, { n: num(kept) }));
  for (const x of said) note(x);
  if (!done.length) {
    const why = [fine ? fmt(fine === 1 ? T.mtDoneFineOne : T.mtDoneFine, { n: num(fine) }) : '', kept ? fmt(kept === 1 ? T.mtDoneKeptOne : T.mtDoneKept, { n: num(kept) }) : '', ...said].filter(Boolean).join('\n');
    if (said.length && !fine && !kept) throw new UserError(why);
    return { say: (n) => fmt(n > 1 ? T.mtNoCopyAgain : T.mtNoCopy, { n, why }), kind: 'ok none' };
  }
  for (const d of done) addDownload(d.blob, d.name);
  if (done.length > 1) await zipAndDownload(done.map((d) => ({ name: d.name, blob: d.blob })), 'mp3-tags-fixed.zip', note);
  previewTable(done);
  const last = document.getElementById('output').querySelector('.mt-result');
  last.after(el('p', { class: 'hint mt-scroll' }, T.mtScrollResult), el('p', { class: 'sl-result' }, fmt(done.length === 1 ? T.mtDoneOne : T.mtDone, { n: num(done.length), as: s.format === 'v24' ? T.mtAsV24 : T.mtAsV23 })),
    el('p', { class: 'sl-result mt-keep' }, T.mtKeepOriginals)); // a copy fixed with the wrong pick reads as right Unicode and cannot be fixed again
}));
