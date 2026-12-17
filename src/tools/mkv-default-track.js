import { T, el, fmt, filePicker, run, addDownload, clearOutput, UserError, zipBlob, preloadZip } from '../common.js';
import { pacer, progressLine, begun, StopError, clip, zipCounted } from '../heavy.js';
import { uniqueNames } from '../safe-out.js';
import { readMkv, planEdit, patchedBlob, expectedTracks, checkTracks, saveInPlace, MkvError, MkvStop, LIMITS, validLanguage, validBcp47 } from '../mkv-tracks.js';

// MKV Default Track. The person chooses one or more Matroska files (MKV, MKA, MKS, WebM); each file's track header is
// read in slices (src/mkv-tracks.js: the first elements, the SeekHead, the Tracks element; never the whole file), with a
// counted line and Stop. Each file gets a table of its tracks (kind, codec, language, name, Default, Forced) to change in
// place; a rule changes every file at once. Each change is planned as it is typed: it fits in the track header and the
// empty space after it, or it is refused with the sizes (nothing is moved, the audio and video are not rewritten).
// Save gives a changed copy of each file (the new bytes between slices of the original), read back before it is
// offered, and a ZIP of the copies when there are several; in Chrome and Edge, files opened with "Open files to change
// in place" can instead be changed where they are, through their file handle. Text from the files reaches the page as
// textContent and input values only.
const num = (n) => Number(n).toLocaleString('en-US');
const MiB = 1048576;
const MBF = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
// a size with its unit, all binary: bytes under 1 KiB, KiB under 0.1 MiB (a small file was "0.0 MiB"), else MiB; of
// two sizes said together (done of total), both in the unit of the larger, so one sentence has one unit
const unitOf = (n) => n === 1 ? 'byte' : n < 1024 ? 'bytes' : n < MiB / 10 ? 'KiB' : 'MiB';
const inUnit = (n, u) => u === 'bytes' || u === 'byte' ? num(n) : MBF.format(n / (u === 'KiB' ? 1024 : MiB));
const size = (n) => `${inUnit(n, unitOf(n))} ${unitOf(n)}`;
const sizes = (a, b) => { const u = unitOf(Math.max(a, b)); return [inUnit(a, u), `${inUnit(b, u)} ${u}`]; };
const opts = document.getElementById('options');
const canInPlace = typeof window.showOpenFilePicker === 'function';
// Chrome and Edge: the row with "Open files to change in place", first in the options (whose height style.css keeps
// for it, --o: no layout shift when it is drawn), kept there whatever is drawn after it
let openRow = null;
const show = (...kids) => opts.replaceChildren(...(openRow ? [openRow] : []), ...kids);
preloadZip();

// ---------- sentences ----------
// a file that is not read, in words (code of src/mkv-tracks.js MkvError)
function why(e, name) {
  const i = (e && e.info) || {}, v = { file: name };
  switch (e && e.code) {
    case 'empty': return fmt(T.mkEmpty, v);
    case 'not-mkv': return fmt(T.mkNotMkv, v);
    case 'doctype': return fmt(T.mkDocType, { ...v, doc: clip(String(i.docType || '?'), 40).text });
    case 'no-segment': return fmt(T.mkNoSegment, v);
    case 'cut': return fmt(T.mkCut, v);
    case 'after-segment': return fmt(T.mkAfterSegment, { ...v, n: num(i.extra) });
    case 'segment-crc': return fmt(T.mkSegmentCrc, v);
    case 'two-tracks': return fmt(T.mkTwoTracks, v);
    case 'seek-mismatch': return fmt(T.mkSeekMismatch, v);
    case 'no-tracks': return fmt(i.stopped ? T.mkNoTracksLive : T.mkNoTracks, v);
    case 'head': return fmt(T.mkOverHead, { ...v, n: num(LIMITS.head) });
    case 'top': return fmt(T.mkOverTop, { ...v, n: num(LIMITS.topElements) });
    case 'seekhead': return fmt(T.mkOverSeekHead, { ...v, mib: num(LIMITS.seekHead / MiB) });
    case 'tracks': return fmt(T.mkOverTracks, { ...v, mib: num(LIMITS.tracks / MiB) });
    case 'entries': return fmt(T.mkOverEntries, { ...v, n: num(LIMITS.trackEntries) });
    case 'info': return fmt(T.mkOverInfo, { ...v, mib: num(LIMITS.info / MiB) });
    case 'unreadable': return fmt(T.mkUnreadable, v);
    default: return fmt(T.mkStructure, v);
  }
}
// a change that cannot be saved, in words
function changeWhy(e) {
  const i = (e && e.info) || {};
  switch (e && e.code) {
    case 'room': return fmt(T.mkRoom, { need: num(i.need), have: num(i.have), spare: num(i.spare) });
    case 'language': return fmt(T.mkBadLanguage, { n: num(i.number), v: clip(String(i.value), 40).text });
    case 'bcp47': return fmt(T.mkBadBcp47, { n: num(i.number), v: clip(String(i.value), 40).text });
    case 'pair': return fmt(T.mkPair, { n: num(i.number), lang: i.language, tag: i.bcp47 });
    case 'name': return fmt(T.mkBadName, { n: num(i.number) });
    case 'title': return T.mkBadTitle;
    case 'title-room': return fmt(T.mkTitleRoom, { got: num(i.got), max: num(i.max) });
    case 'title-two': return T.mkTitleTwo;
    case 'title-none': return T.mkTitleNone;
    default: return T.mkCannot;
  }
}
const KIND = (k) => T.mkKind[k] || T.mkKind.other;
// what Save will do for one file (the plan of src/mkv-tracks.js planEdit)
function planLine(n, p) {
  const s = [fmt(n === 1 ? T.mkFits1 : T.mkFits, { n: num(n), bytes: num(p.written) })];
  if (p.defaults) s.push(fmt(p.defaults === 1 ? T.mkLeftOut1 : T.mkLeftOut, { n: num(p.defaults) }));
  if (p.voids) s.push(fmt(T.mkVoidsDropped, { n: num(p.voids) }));
  if (p.twice) s.push(fmt(T.mkTwice, { n: num(p.twice) }));
  if (p.titleMode === 'title-voided') s.push(T.mkTitleVoided);
  return s.join(' ');
}
// what reading found, said under the table
function readNotes(m) {
  const s = [m.bytesRead >= m.size ? fmt(T.mkReadAll, { size: size(m.size) }) : fmt(T.mkReadBytes, { n: num(m.bytesRead), size: size(m.size) })];
  if (m.after) s.push(T.mkAfterClusters);
  if (m.crc) s.push(T.mkCrc);
  s.push(m.room.spare ? fmt(T.mkSpare, { n: num(m.room.spare) }) : T.mkNoSpare);
  if (m.title.state === 'ok') s.push(fmt(T.mkTitleRoomNote, { max: num(m.title.room.max) }));
  return s;
}

// ---------- the files ----------
let items = [];            // { file, model, error, ui: Map(number -> { default, forced, language, bcp47, name }), title, line, state, open }
let job = null;            // the reading under way: { ctrl }
const handles = new WeakMap(); // File -> its handle (files opened with "Open files to change in place")
const handleOf = (f) => handles.get(f) || null;

// the changes of one file as planEdit takes them (only what differs from the file)
function editsOf(x) {
  const m = new Map();
  for (const t of x.model.tracks) {
    const u = x.ui.get(t.number), e = {};
    if (u.default !== !!t.flagDefault) e.default = u.default;
    if (u.forced !== !!t.flagForced) e.forced = u.forced;
    const lang = u.language.trim(), tag = u.bcp47 === null ? null : u.bcp47.trim();
    if (lang !== t.language) e.language = lang;
    if (t.bcp47 !== null && tag !== t.bcp47) e.bcp47 = tag || null;
    if (u.name !== (t.name || '')) e.name = u.name || null;
    if (Object.keys(e).length) m.set(t.number, e);
  }
  return m;
}
// the file title as planEdit takes it: undefined when unchanged, null to take it out, else the new text
function titleOf(x) {
  if (x.model.title.state !== 'ok') return undefined;
  const now = x.model.title.value, v = x.title;
  if (v === (now ?? '')) return undefined;
  return v === '' ? null : v;
}
const countOf = (s) => [...s.edits.values()].reduce((a, e) => a + Object.keys(e).length, 0) + (s.title !== undefined ? 1 : 0);
// the state of one file now: { edits, title, plan } or { edits, title, error }
function stateOf(x) {
  const edits = editsOf(x), title = titleOf(x);
  if (!edits.size && title === undefined) return { edits, title, plan: null };
  try { return { edits, title, plan: planEdit(x.model, edits, { title }) }; } catch (e) { if (e instanceof MkvError) return { edits, title, error: e }; throw e; }
}
const changed = (s) => s.edits.size > 0 || s.title !== undefined;
// the line under a file's table and its summary
function refresh(x) {
  if (!x.model) return;
  const s = stateOf(x);
  if (x.line) { x.line.textContent = !changed(s) ? T.mkNoChange : s.error ? changeWhy(s.error) : planLine(countOf(s), s.plan); x.line.className = s.error ? 'cx-err' : 'hint'; }
  if (x.state) { x.state.textContent = !changed(s) ? T.mkStateNone : s.error ? T.mkStateNo : fmt(countOf(s) === 1 ? T.mkStateYes1 : T.mkStateYes, { n: num(countOf(s)) }); x.state.className = s.error ? 'mkt-state cx-err' : 'mkt-state'; }
}

// one track's row: number, kind, codec, language (and its BCP 47 tag), name, Default, Forced
function row(x, k, t) {
  const u = x.ui.get(t.number), id = (f) => `mkt-${k}-${t.number}-${f}`;
  const lang = el('input', { type: 'text', id: id('language'), class: 'mkt-lang', maxlength: '6', autocomplete: 'off', spellcheck: 'false', 'aria-label': fmt(T.mkLanguageOf, { n: num(t.number) }) });
  lang.value = u.language;
  // data-label: the column's name, shown before the field on a phone, where a row is a card (style.css)
  const langCell = el('td', { role: 'cell', 'data-label': T.mkColLanguage }, lang);
  let tag = null;
  if (t.bcp47 !== null) {
    tag = el('input', { type: 'text', id: id('bcp47'), class: 'mkt-lang', maxlength: '35', autocomplete: 'off', spellcheck: 'false', 'aria-label': fmt(T.mkBcp47Of, { n: num(t.number) }) });
    tag.value = u.bcp47;
    langCell.append(el('span', { class: 'mkt-tag' }, T.mkBcp47), tag);
  }
  const name = el('input', { type: 'text', id: id('name'), class: 'mkt-name', maxlength: '200', autocomplete: 'off', 'aria-label': fmt(T.mkNameOf, { n: num(t.number) }) });
  name.value = u.name;
  // the box inside a label that fills its cell: a 48 px target for a finger (style.css .mkt-hit), the box itself 22 px
  const box = (f, label) => { const c = el('input', { type: 'checkbox', id: id(f), 'aria-label': fmt(label, { n: num(t.number) }) }); c.checked = u[f]; return c; };
  const def = box('default', T.mkDefaultOf), forced = box('forced', T.mkForcedOf);
  const hit = (c) => el('td', { role: 'cell', class: 'mkt-box' }, el('label', { class: 'mkt-hit' }, c));
  lang.addEventListener('input', () => { u.language = lang.value; refresh(x); });
  if (tag) tag.addEventListener('input', () => { u.bcp47 = tag.value; refresh(x); });
  name.addEventListener('input', () => { u.name = name.value; refresh(x); });
  // Default on one track takes it off the other tracks of the same kind in this file (one default track per kind)
  def.addEventListener('change', () => {
    u.default = def.checked;
    if (def.checked) for (const o of x.model.tracks) if (o.number !== t.number && o.kind === t.kind) { x.ui.get(o.number).default = false; const b = document.getElementById(`mkt-${k}-${o.number}-default`); if (b) b.checked = false; }
    refresh(x);
  });
  forced.addEventListener('change', () => { u.forced = forced.checked; refresh(x); });
  // Default and Forced right after the kind, the codec last (COLS): on a phone the two boxes pressed most are on screen
  // without scrolling the table sideways (360 and 320 px); there the codec column is folded under the kind as small
  // text (style.css .mkt-kcodec), read in the Kind cell, and its own column is hidden
  const codec = clip(t.codec || '?', 40).text;
  return el('tr', { role: 'row' }, el('th', { scope: 'row', role: 'rowheader' }, num(t.number)), el('td', { role: 'cell' }, KIND(t.kind), el('span', { class: 'mkt-kcodec' }, ...codec.split('/').flatMap((x, i) => i ? ['/', el('wbr'), x] : [x]))), hit(def), hit(forced), langCell, el('td', { role: 'cell', 'data-label': T.mkColName }, name), el('td', { role: 'cell', class: 'mkt-codec' }, codec));
}
const COLS = () => [T.mkColNumber, T.mkColKind, T.mkColDefault, T.mkColForced, T.mkColLanguage, T.mkColName, T.mkColCodec];
// the file title: an input when the file has one segment information, else the reason in a sentence
function titleBox(x, k) {
  if (x.model.title.state !== 'ok') return el('p', { class: 'hint mkt-title', id: `mkt-${k}-title-said` }, x.model.title.state === 'two' ? T.mkTitleTwo : T.mkTitleNone);
  const i = el('input', { type: 'text', id: `mkt-${k}-title`, class: 'mkt-name', maxlength: '500', autocomplete: 'off', 'aria-describedby': `mkt-${k}-title-hint` });
  i.value = x.title;
  i.addEventListener('input', () => { x.title = i.value; refresh(x); });
  return el('div', { class: 'mkt-title' }, el('label', {}, T.mkTitleLabel, i), el('p', { class: 'hint', id: `mkt-${k}-title-hint` }, T.mkTitleHint));
}
// The roles are written out (table, rowgroup, row, columnheader, rowheader, cell): on a phone a row is a card drawn with
// CSS grid (style.css), and a browser may drop a table's meaning from what it tells a screen reader once its rows are
// not shown as table rows; with the roles each card stays a row, its number its row header and Default, Forced,
// Language and Name their column headers (the last two hidden on screen, still read)
function table(x, k) {
  const cap = `mkt-cap-${k}`;
  return el('div', { class: 'cx-table mkt-table', role: 'region', 'aria-labelledby': cap, tabindex: '0' }, el('table', { role: 'table', 'aria-labelledby': cap },
    el('caption', { id: cap }, fmt(x.model.tracks.length === 1 ? T.mkTable1 : T.mkTable, { n: num(x.model.tracks.length), file: x.file.name })),
    el('thead', { role: 'rowgroup' }, el('tr', { role: 'row' }, ...COLS().map((h, i) => el('th', { scope: 'col', role: 'columnheader', ...(i === 6 ? { class: 'mkt-codec' } : {}) }, h)))),
    el('tbody', { role: 'rowgroup' }, ...x.model.tracks.map((t) => row(x, k, t)))));
}
// a file's section: a summary line (name, tracks, state) and, when opened, its table and notes (made when first opened:
// a thousand files do not make a thousand tables at once)
function section(x, k) {
  if (x.error) return el('li', { class: 'mkt-file' }, el('p', { class: 'cx-err' }, why(x.error, x.file.name)));
  x.state = el('span', { class: 'mkt-state' });
  const kinds = {};
  for (const t of x.model.tracks) kinds[t.kind] = (kinds[t.kind] || 0) + 1;
  const sum = el('summary', {}, el('bdi', {}, x.file.name), ` · ${Object.entries(kinds).map(([kk, n]) => `${num(n)} ${KIND(kk)}`).join(', ')} · `, x.state);
  const d = el('details', { class: 'mkt-details', id: `mkt-file-${k}` }, sum);
  const fill = () => {
    if (x.line) return;
    x.line = el('p', { class: 'hint', id: `mkt-line-${k}`, 'aria-live': 'polite' });
    const t = table(x, k), wide = el('p', { class: 'hint', id: `mkt-wide-${k}`, hidden: '' }, T.mkScroll);
    d.append(titleBox(x, k), t, wide, x.line, el('ul', { class: 'mkt-notes' }, ...readNotes(x.model).map((s) => el('li', {}, s))));
    refresh(x);
    requestAnimationFrame(() => { wide.hidden = t.scrollWidth <= t.clientWidth; });
  };
  d.addEventListener('toggle', () => { x.open = d.open; if (d.open) fill(); });
  if (x.open) { d.open = true; fill(); }
  refresh(x);
  return el('li', { class: 'mkt-file' }, d);
}
// the values of the open tables drawn again (after the rule changed them)
function redrawValues() {
  items.forEach((x, k) => {
    if (!x.model) return;
    for (const t of x.model.tracks) {
      const u = x.ui.get(t.number);
      for (const f of ['default', 'forced']) { const b = document.getElementById(`mkt-${k}-${t.number}-${f}`); if (b) b.checked = u[f]; }
    }
    const ti = document.getElementById(`mkt-${k}-title`); if (ti) ti.value = x.title;
    refresh(x);
  });
}

// ---------- the rule for every file ----------
function ruleBox() {
  const kind = el('select', { id: 'mkt-rule-kind' }, el('option', { value: 'audio' }, T.mkRuleAudio), el('option', { value: 'subtitle' }, T.mkRuleSubtitle));
  const lang = el('input', { type: 'text', id: 'mkt-rule-lang', maxlength: '35', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'mkt-rule-hint' });
  const forced = el('input', { type: 'checkbox', id: 'mkt-rule-forced' });
  const said = el('p', { class: 'hint mkt-said', id: 'mkt-rule-said', 'aria-live': 'polite' });
  const apply = el('button', { type: 'button', class: 'btn small', id: 'mkt-rule-apply' }, T.mkRuleApply);
  const none = el('button', { type: 'button', class: 'btn small', id: 'mkt-rule-none' }, T.mkRuleNone);
  apply.addEventListener('click', () => {
    const code = lang.value.trim(), k = kind.value;
    said.className = 'hint mkt-said';
    if (!validLanguage(code.toLowerCase()) && !validBcp47(code)) { said.className = 'cx-err mkt-said'; said.textContent = fmt(T.mkRuleBad, { v: clip(code, 40).text }); return; }
    let done = 0;
    const missing = [];
    for (const x of items) {
      if (!x.model || !x.model.tracks.some((t) => t.kind === k)) continue;
      const hit = x.model.tracks.find((t) => t.kind === k && matches(x.ui.get(t.number), code));
      if (!hit) { missing.push(x.file.name); continue; }
      for (const t of x.model.tracks) if (t.kind === k) { const u = x.ui.get(t.number); u.default = t.number === hit.number; if (k === 'subtitle' && forced.checked && t.number === hit.number) u.forced = true; }
      done++;
    }
    said.textContent = [fmt(done === 1 ? T.mkRuleDone1 : T.mkRuleDone, { n: num(done), kind: KIND(k), code }), missing.length ? fmt(missing.length === 1 ? T.mkRuleMissing1 : T.mkRuleMissing, { n: num(missing.length), kind: KIND(k), list: names(missing) }) : ''].filter(Boolean).join(' ');
    redrawValues();
  });
  none.addEventListener('click', () => {
    const k = kind.value;
    let n = 0;
    for (const x of items) if (x.model) { let hit = false; for (const t of x.model.tracks) if (t.kind === k) { x.ui.get(t.number).default = false; hit = true; } n += hit; }
    said.className = 'hint mkt-said';
    said.textContent = fmt(n === 1 ? T.mkRuleNoneDone1 : T.mkRuleNoneDone, { n: num(n), kind: KIND(k) });
    redrawValues();
  });
  // the title taken out of every file that has one (files with their segment information written twice keep theirs)
  const noTitle = el('button', { type: 'button', class: 'btn small', id: 'mkt-rule-notitle' }, T.mkRuleNoTitle);
  noTitle.addEventListener('click', () => {
    let n = 0;
    const kept = [];
    for (const x of items) {
      if (!x.model) continue;
      if (x.model.title.state === 'two') { kept.push(x.file.name); continue; }
      if (x.model.title.state === 'ok' && (x.model.title.value !== null || x.title !== '')) { x.title = ''; n++; }
    }
    said.className = 'hint mkt-said';
    said.textContent = [fmt(n === 1 ? T.mkRuleNoTitleDone1 : T.mkRuleNoTitleDone, { n: num(n) }), kept.length ? fmt(kept.length === 1 ? T.mkRuleNoTitleCannot1 : T.mkRuleNoTitleCannot, { n: num(kept.length), list: names(kept) }) : ''].filter(Boolean).join(' ');
    redrawValues();
  });
  return el('fieldset', { class: 'mkt-rule', id: 'mkt-rule' }, el('legend', {}, T.mkRuleLegend),
    el('label', { class: 'cx-wrap' }, T.mkRuleKind, ' ', kind), el('label', { class: 'cx-wrap' }, T.mkRuleLanguage, ' ', lang),
    el('label', { class: 'cx-check' }, forced, el('span', {}, T.mkRuleForced)), el('span', { class: 'mkt-btns' }, apply, none),
    el('p', { class: 'hint mkt-said', id: 'mkt-rule-hint' }, T.mkRuleHint), el('span', { class: 'mkt-btns' }, noTitle), said);
}
// a track matches a code typed in the rule: its three-letter code, its BCP 47 tag, or the tag's language part
function matches(u, code) {
  const c = code.toLowerCase(), l = u.language.trim().toLowerCase(), b = u.bcp47 === null ? '' : u.bcp47.trim().toLowerCase();
  return l === c || (!!b && (b === c || b.split('-')[0] === c));
}
const names = (list) => list.slice(0, 5).join(', ') + (list.length > 5 ? ' ' + fmt(T.mkAndMore, { n: num(list.length - 5) }) : '');

// ---------- where Save puts the files ----------
let where = null, confirm = null;
function whereBox() {
  where = null; confirm = null;
  const withHandle = items.filter((x) => x.model && handleOf(x.file)).length;
  if (!canInPlace || !withHandle) return [el('p', { class: 'hint mkt-said', id: 'mkt-copy-says' }, canInPlace ? `${T.mkCopySays} ${T.mkOpenHint}` : T.mkCopySays)];
  const r = (value, text, checked) => { const i = el('input', { type: 'radio', name: 'mkt-where', value, id: `mkt-where-${value}` }); i.checked = checked; return el('label', { class: 'cx-check' }, i, el('span', {}, text)); };
  where = el('fieldset', { class: 'mkt-where', id: 'mkt-where' }, el('legend', {}, T.mkWhereLegend), r('copy', T.mkWhereCopy, true), r('original', fmt(T.mkWhereOriginal, { n: num(withHandle) }), false));
  confirm = el('input', { type: 'checkbox', id: 'mkt-confirm' });
  const warn = el('div', { class: 'mkt-warn', id: 'mkt-warn', hidden: '' }, el('p', {}, T.mkInPlaceSays), el('label', { class: 'cx-check' }, confirm, el('span', {}, T.mkConfirm)));
  where.addEventListener('change', () => { warn.hidden = whereValue() !== 'original'; });
  return [where, warn];
}
const whereValue = () => { const c = where && where.querySelector('input:checked'); return c ? c.value : 'copy'; };

// ---------- drawing ----------
let view = null;
function draw() {
  const ok = items.filter((x) => x.model).length;
  const kids = [el('p', { class: 'hint', id: 'mkt-ready' }, fmt(items.length === 1 ? T.mkRead1 : T.mkRead, { n: num(ok), all: num(items.length) }))];
  if (ok) kids.push(ruleBox());
  kids.push(el('ul', { class: 'mkt-files', id: 'mkt-files' }, ...items.map((x, k) => section(x, k))));
  if (ok) kids.push(...whereBox());
  view = el('div', { class: 'mkt-view', id: 'mkt-view' }, ...kids);
  show(view);
}

// read the chosen files one after another, counted, with Stop (choosing other files ends this reading as stopped)
async function readAll(files) {
  if (job) job.ctrl.abort();
  clearOutput(); // (the links of an earlier Save belong to the files chosen before)
  if (!files.length) { job = null; items = []; show(); return; }
  const mine = { ctrl: new AbortController() }, end = begun();
  job = mine;
  const list = files.map((file, k) => ({ file, model: null, error: null, ui: new Map(), title: '', open: k === 0, line: null, state: null }));
  items = [];
  const line = progressLine({ id: 'mkt-progress', stopId: 'mkt-stop', stopLabel: T.mkStop, stopClass: 'btn small', boxClass: 'mkt-busy', onStop: () => mine.ctrl.abort() });
  view = el('div', { class: 'mkt-view', id: 'mkt-view' }, line.box);
  show(view);
  const total = files.length, say = (i, now) => line.say(fmt(T.mkReading, { i: num(i), n: num(total), file: files[Math.max(0, i - 1)].name }), now);
  const pace = pacer(mine.ctrl.signal, (i) => say(i));
  let stopped = false;
  try {
    say(1, true);
    for (const [k, x] of list.entries()) {
      await pace(k + 1);
      say(k + 1);
      try {
        x.model = await readMkv(x.file, { signal: mine.ctrl.signal });
        for (const t of x.model.tracks) x.ui.set(t.number, { default: !!t.flagDefault, forced: !!t.flagForced, language: t.language, bcp47: t.bcp47, name: t.name || '' });
        x.title = x.model.title.value ?? '';
      } catch (e) {
        if (e instanceof MkvStop) throw new StopError();
        if (e instanceof MkvError) x.error = e; else { console.warn(e); x.error = new MkvError('structure'); }
      }
    }
    say(total, true);
    await new Promise((ok) => setTimeout(ok, 0)); // (the last count stays on screen for a task before the tables replace it)
  } catch (e) { if (!(e instanceof StopError)) throw e; stopped = true; }
  finally { line.end(); end(stopped); }
  if (mine !== job) return; // other files were chosen meanwhile: their reading draws the page
  job = null;
  if (stopped) { show(el('div', { class: 'mkt-view', id: 'mkt-view' }, el('p', { class: 'cx-err', id: 'mkt-stopped' }, fmt(total === 1 ? T.mkReadStopped1 : T.mkReadStopped, { n: num(list.filter((x) => x.model || x.error).length), all: num(total) })))); return; }
  items = list;
  draw();
}
filePicker({ accept: 'video/x-matroska,audio/x-matroska,video/webm', multiple: true, reorder: false, skipped: T.mkSkipped, onChange: (files) => { readAll(files || []); } });

// Chrome and Edge: files opened with their handles, to be changed where they are
if (canInPlace) {
  const open = el('button', { type: 'button', class: 'btn', id: 'mkt-open' }, T.mkOpen);
  open.addEventListener('click', async () => {
    let hs;
    try { hs = await window.showOpenFilePicker({ multiple: true, types: [{ description: 'Matroska', accept: { 'video/x-matroska': ['.mkv', '.mk3d', '.mks'], 'audio/x-matroska': ['.mka'], 'video/webm': ['.webm'] } }] }); } catch { return; } // (the picker was closed)
    const dt = new DataTransfer(), got = [];
    for (const h of hs) { const f = await h.getFile(); got.push([f, h]); dt.items.add(f); }
    const input = document.getElementById('file');
    input.files = dt.files;
    // the files the input gives may be other File objects for the same files: their handles by place, name and size
    [...input.files].forEach((f, k) => { const g = got[k]; if (g && g[0].name === f.name && g[0].size === f.size) handles.set(f, g[1]); });
    input.dispatchEvent(new Event('change'));
  });
  openRow = el('p', { class: 'mkt-open-row' }, open);
  show();
}

// ---------- saving ----------
document.getElementById('run').addEventListener('click', () => run(async (note) => {
  if (job) throw new UserError(T.mkStillReading);
  if (!items.length) throw new UserError(T.needFiles);
  const states = items.filter((x) => x.model).map((x) => [x, stateOf(x)]);
  const todo = states.filter(([, s]) => s.plan), bad = states.filter(([, s]) => s.error);
  const unread = items.filter((x) => x.error).map((x) => why(x.error, x.file.name));
  if (!todo.length) throw new UserError([bad.length ? fmt(T.mkNoneFit, { list: names(bad.map(([x]) => x.file.name)) }) : T.mkNothing, ...unread].join(' '));
  const inPlace = whereValue() === 'original';
  if (inPlace && !(confirm && confirm.checked)) throw new UserError(T.mkConfirmFirst);
  // the write permission of every handle, asked first (while the press of Save still counts as the person's action)
  const perm = new Map();
  if (inPlace) for (const [x] of todo) { const h = handleOf(x.file); if (h) { try { perm.set(x, (await h.requestPermission({ mode: 'readwrite' })) === 'granted'); } catch { perm.set(x, false); } } }
  const ctrl = new AbortController(), end = begun();
  const line = progressLine({ id: 'mkt-progress', stopId: 'mkt-stop', stopLabel: T.mkStop, stopClass: 'btn small', boxClass: 'mkt-busy', onStop: () => ctrl.abort() });
  view.append(line.box);
  let stopped = false;
  const failed = [], copies = [], done = [];
  try {
    for (const [k, [x, s]] of todo.entries()) {
      if (ctrl.signal.aborted) { stopped = true; break; }
      const at = { i: num(k + 1), n: num(todo.length), file: x.file.name };
      line.say(fmt(T.mkSaving, at), true);
      const expected = expectedTracks(x.model, s.edits), h = inPlace ? handleOf(x.file) : null;
      if (h) {
        if (!perm.get(x)) { failed.push(fmt(T.mkNoPermission, { file: x.file.name })); continue; }
        let t0 = Date.now(), timer = 0;
        try {
          await saveInPlace(h, x.model, s.plan, expected, { signal: ctrl.signal, title: s.title, onStep: (st) => {
            clearInterval(timer);
            if (st === 'copy') { t0 = Date.now(); const tick = () => line.say(fmt(T.mkCopying, { ...at, s: num(Math.floor((Date.now() - t0) / 1000)) }), true); tick(); timer = setInterval(tick, 1000); }
            else if (st === 'write') line.say(fmt(T.mkWriting, at), true);
            else if (st === 'read') line.say(fmt(T.mkChecking, at), true);
          } });
          done.push(fmt(countOf(s) === 1 ? T.mkDoneInPlace1 : T.mkDoneInPlace, { file: x.file.name, n: num(countOf(s)), bytes: num(s.plan.written) }));
        } catch (e) {
          if (e instanceof MkvStop) { stopped = true; failed.push(fmt(T.mkStoppedFile, { file: x.file.name })); break; }
          failed.push(savedWhy(e, x.file.name));
        } finally { clearInterval(timer); }
        continue;
      }
      // a changed copy: the new bytes between slices of the original, read back before it is offered
      const blob = patchedBlob(x.file, s.plan, x.file.type || 'video/x-matroska');
      line.say(fmt(T.mkChecking, at), true);
      let diffs;
      try { diffs = checkTracks(await readMkv(blob, { signal: ctrl.signal }), expected, s.title); } catch (e) { if (e instanceof MkvStop) { stopped = true; break; } diffs = [{ field: 'read' }]; }
      if (diffs.length) { failed.push(fmt(T.mkCheckFailed, { file: x.file.name })); continue; }
      copies.push({ x, s, blob });
      done.push(fmt(countOf(s) === 1 ? T.mkDoneCopy1 : T.mkDoneCopy, { file: x.file.name, n: num(countOf(s)), bytes: num(s.plan.written), rest: size(x.model.size - s.plan.written) }));
    }
    if (stopped && !inPlace) throw new UserError(fmt(todo.length === 1 ? T.mkStopped1 : T.mkStopped, { n: num(0), all: num(todo.length) }));
    // several copies: a ZIP of them too (stored, not compressed; the copies are slices of the originals, read in pieces)
    if (copies.length > 1) {
      const out = uniqueNames(copies.map((c) => c.x.file.name)).map((name, k) => ({ name, blob: copies[k].blob }));
      let zip = null;
      try {
        zip = await zipCounted(zipBlob, out, { signal: ctrl.signal, onProgress: (d, all) => { const [done, total] = sizes(d, all); line.say(fmt(T.mkZipping, { done, total }), d >= all); } });
        if (!zip) note(T.zipTooBig);
      } catch (e) {
        if (e instanceof StopError) { stopped = true; throw new UserError(T.mkZipStopped); } // (nothing half saved)
        console.warn(e); note(T.zipFailed);
      }
      if (zip) addDownload(zip, 'mkv-tracks-changed.zip', T.downloadAll, true);
      out.forEach((o) => addDownload(o.blob, o.name));
    } else if (copies.length === 1) addDownload(copies[0].blob, copies[0].x.file.name);
  } finally { line.end(); end(stopped); }
  if (stopped) failed.unshift(fmt(todo.length === 1 ? T.mkStopped1 : T.mkStopped, { n: num(done.length), all: num(todo.length) }));
  for (const [x, s] of bad) failed.push(`${x.file.name}: ${changeWhy(s.error)}`);
  failed.push(...unread);
  if (!done.length) throw new UserError(failed.join(' '));
  document.getElementById('output').append(el('ul', { class: 'mkt-done', id: 'mkt-done' }, ...done.map((d) => el('li', {}, d))));
  const all = todo.length + bad.length + unread.length;
  note(fmt(all === 1 ? T.mkSavedOnly : done.length === 1 ? T.mkSaved1 : T.mkSaved, { n: num(done.length), all: num(all) }));
  for (const f of failed) note(f);
  note(inPlace ? T.mkKeepInPlace : T.mkKeepCopy);
}, { next: T.next })); // "Next:" under the results (tools.mjs `next`), after a run that saved files as links
// a file not changed in place, in words
function savedWhy(e, name) {
  if (e instanceof MkvError && e.code === 'changed') return fmt(T.mkChanged, { file: name });
  if (e instanceof MkvError && e.code === 'check') return fmt(e.info.undone ? T.mkCheckUndone : T.mkCheckNotUndone, { file: name });
  if (e instanceof MkvError) return why(e, name);
  if (e && e.name === 'QuotaExceededError') return fmt(T.mkNoSpace, { file: name });
  if (e && e.name === 'NotAllowedError') return fmt(T.mkNoPermission, { file: name });
  return fmt(T.mkWriteFailed, { file: name });
}
