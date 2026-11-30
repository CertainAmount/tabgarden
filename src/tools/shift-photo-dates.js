import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, baseName, progress, setStatus, UserError } from '../common.js';
import { shiftDates, shiftExifDate, secondsBetween, DateError, KIND_LABEL, extOf } from '../photo-dates.js';
preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"

// ---------- options: the shift (an amount, or one photo's real time), time zones, GPS; the preview table ----------
const opts = document.getElementById('options');
const num = (id, label) => { const i = el('input', { id, type: 'number', min: '0', step: '1', value: '0', inputmode: 'numeric' }); return [i, el('label', {}, label + ' ', i)]; };
const mode = el('select', { id: 'pd-mode' }, el('option', { value: 'amount' }, T.pdByAmount), el('option', { value: 'ref' }, T.pdByPhoto));
const dir = el('select', { id: 'pd-dir' }, el('option', { value: '1' }, T.pdLater), el('option', { value: '-1' }, T.pdEarlier));
const [days, daysL] = num('pd-days', T.pdDays), [hours, hoursL] = num('pd-hours', T.pdHours), [mins, minsL] = num('pd-minutes', T.pdMinutes);
const refFile = el('select', { id: 'pd-ref' }), refTime = el('input', { id: 'pd-real', type: 'datetime-local', step: '1' });
const zones = el('input', { id: 'pd-zones', type: 'checkbox' }), gps = el('input', { id: 'pd-gps', type: 'checkbox' });
const amountRow = [el('label', {}, T.pdDirection + ' ', dir), daysL, hoursL, minsL];
const refRow = [el('label', { class: 'wide' }, T.pdRefFile + ' ', refFile), el('label', {}, T.pdRealTime + ' ', refTime)];
const said = el('p', { id: 'pd-shift', class: 'hint', 'aria-live': 'polite' });
const zoneRange = el('p', { id: 'pd-zone-range', class: 'hint', hidden: '' }, T.pdZonesRange); // shown while the time zone box is ticked
const table = el('tbody'), previewNote = el('p', { class: 'pd-note', id: 'pd-preview-note' });
const preview = el('div', { class: 'table-wrap pd-preview', role: 'region', 'aria-labelledby': 'pd-cap', tabindex: '0', hidden: '' },
  el('table', {}, el('caption', { id: 'pd-cap' }, T.pdPreview), el('thead', {}, el('tr', {}, ...[T.pdColFile, T.pdColNow, T.pdColAfter, T.pdColFields].map((h) => el('th', { scope: 'col' }, h)))), table));
opts.append(el('label', {}, T.pdMode + ' ', mode), ...amountRow, ...refRow,
  el('label', { class: 'wide' }, zones, ' ' + T.pdZones), el('p', { class: 'hint' }, T.pdZonesHint), zoneRange,
  el('label', { class: 'wide' }, gps, ' ' + T.pdGps), said);
// the preview goes below the button: it fills in after the files are read, and above the button it pushed the button
// off a phone screen right after choosing (360 px, e2e)
document.getElementById('run-hint').after(preview, previewNote);
const showMode = () => { for (const l of amountRow) l.hidden = mode.value !== 'amount'; for (const l of refRow) l.hidden = mode.value !== 'ref'; zoneRange.hidden = !zones.checked; };

// filePicker calls onChange while it starts when a file was chosen before this script arrived: `picker` and the
// functions below do not exist yet then, so the list comes from the argument and the work waits for a microtask
let chosen = [];
const picker = filePicker({ accept: 'image/jpeg,image/png,image/webp,image/heic,image/heif', multiple: true, reorder: false, skipped: T.pdSkipped, onChange: (files) => { chosen = files; queueMicrotask(() => { refreshRef(); schedule(); }); } });

// the date shown for each chosen file (read once per file, without any shift)
const info = new WeakMap(); // File -> Promise<{ main } | { error }>
const infoOf = (f) => { if (!info.has(f)) info.set(f, shiftDates(f, f.name).then((r) => ({ main: r.main }), (e) => ({ error: e }))); return info.get(f); };
const show = (d) => (d ? d.replace(/^(\d{4}):(\d\d):(\d\d)/, '$1-$2-$3') : ''); // 2024:05:01 10:20:30 -> 2024-05-01 10:20:30
const asInput = (d) => d.replace(/^(\d{4}):(\d\d):(\d\d) /, '$1-$2-$3T'); // for datetime-local
const fromInput = (v) => { const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d))?$/.exec(v); return m ? `${m[1]}:${m[2]}:${m[3]} ${m[4]}:${m[5]}:${m[6] || '00'}` : null; };
let refList = [];
async function refreshRef() {
  const files = chosen, keep = refFile.value;
  const rows = await Promise.all(files.map(async (f, i) => ({ f, i, main: (await infoOf(f)).main })));
  if (files !== chosen) return;
  refList = rows.filter((r) => r.main);
  refFile.replaceChildren(...(refList.length ? refList.map((r) => el('option', { value: String(r.i) }, `${r.f.name} (${show(r.main)})`)) : [el('option', { value: '' }, T.pdRefNone)]));
  if (refList.some((r) => String(r.i) === keep)) refFile.value = keep;
  const r = refList.find((x) => String(x.i) === refFile.value);
  if (r && (!refTime.value || refTime.dataset.for !== refFile.value)) { refTime.value = asInput(r.main); refTime.dataset.for = refFile.value; }
  schedule();
}
refFile.addEventListener('change', () => { refTime.dataset.for = ''; refreshRef(); });

// the shift in seconds, or a sentence saying what is wrong with the fields
function shift() {
  if (mode.value === 'ref') {
    const r = refList.find((x) => String(x.i) === refFile.value);
    if (!r) return { error: T.pdErrRef };
    const real = fromInput(refTime.value), s = real && secondsBetween(r.main, real);
    if (s == null) return { error: T.pdErrRealTime };
    return { seconds: s, ref: r };
  }
  const v = [days, hours, mins].map((i) => i.value.trim() === '' ? 0 : Number(i.value));
  if (v.some((x) => !Number.isInteger(x) || x < 0 || x > 3650000)) return { error: T.pdErrAmount };
  return { seconds: Number(dir.value) * (v[0] * 86400 + v[1] * 3600 + v[2] * 60) };
}
// "+1 day 3 hours 20 minutes" / "−9 hours" / "0"
function amountText(s) {
  if (!s) return '0';
  let a = Math.abs(s); const parts = [];
  for (const [n, one, many] of [[86400, T.pdDay, T.pdDaysN], [3600, T.pdHour, T.pdHoursN], [60, T.pdMinute, T.pdMinutesN], [1, T.pdSecond, T.pdSecondsN]]) {
    const k = Math.floor(a / n); a -= k * n; if (k) parts.push(fmt(k === 1 ? one : many, { n: k.toLocaleString('en') }));
  }
  return (s < 0 ? '−' : '+') + parts.join(' ');
}

let gen = 0, timer = 0;
const schedule = () => { clearTimeout(timer); timer = setTimeout(draw, 120); };
// the shift in words follows every key press; the table (which reads the files) waits for a pause
const sayShift = () => { const s = shift(); said.textContent = s.error ? s.error : fmt(s.seconds ? (s.seconds > 0 ? T.pdShiftLater : T.pdShiftEarlier) : T.pdShiftZero, { amount: amountText(s.seconds) }); said.classList.toggle('warn', !!s.error); return s; };
for (const i of [mode, dir, days, hours, mins, refTime, zones, gps]) for (const ev of ['input', 'change']) i.addEventListener(ev, () => { showMode(); sayShift(); schedule(); });
async function draw() {
  const my = ++gen, files = chosen, s = sayShift();
  preview.hidden = !files.length;
  if (!files.length) { table.replaceChildren(); previewNote.textContent = ''; return; }
  const rows = [];
  let moving = 0;
  for (const f of files.slice(0, 200)) {
    let now = '', after = '', fields = '', isDate = false;
    try {
      const r = await shiftDates(f, f.name, { seconds: s.error ? 0 : s.seconds, offsets: zones.checked, gps: gps.checked });
      now = show(r.main) || (r.changes[0] ? r.changes[0].from : '');
      if (!r.changes.length) after = r.notes.includes('gpsOnly') ? T.pdRowGpsOnly : T.pdRowNone;
      else { after = s.error ? '' : show(r.mainAfter) || r.changes[0].to; isDate = true; if (s.seconds) { fields = String(r.changes.length); moving++; } }
    } catch (e) { after = sentence(e, f, s.seconds) || T.pdRowUnread; }
    if (my !== gen) return; // the fields changed while this was read: a newer table is on its way
    rows.push(el('tr', {}, el('th', { scope: 'row' }, f.name), el('td', { class: 'd' }, now), el('td', isDate ? { class: 'd' } : {}, after), el('td', { class: 'n' }, fields))); // dates do not wrap (the table scrolls)
  }
  table.replaceChildren(...rows);
  previewNote.textContent = (files.length > 200 ? fmt(T.pdPreviewFirst, { n: files.length }) + ' ' : '') + (!s.error && !s.seconds ? T.pdPreviewZero : fmt(moving === 1 ? T.pdPreviewCountOne : T.pdPreviewCount, { n: moving, total: files.length }));
}
showMode(); draw();

// ---------- sentences ----------
const WHY = { blank: 'pdWhyBlank', notdate: 'pdWhyNotDate', notzone: 'pdWhyNotDate', noday: 'pdWhyNoTime', notime: 'pdWhyNoTime', noseconds: 'pdWhyNoSeconds', length: 'pdWhyLength', gpsodd: 'pdWhyGpsOdd', gpsnodate: 'pdWhyGpsNoDate', gpsnotime: 'pdWhyGpsNoTime' };
function sentence(e, f, seconds) {
  if (!(e instanceof DateError)) return null;
  const v = { file: f.name };
  if (e.code === 'empty') return fmt(T.errEmpty, v);
  if (e.code === 'unknown') return fmt(T.pdUnknown, v);
  if (e.code === 'mismatch') return fmt(T.pdMismatch, { ...v, real: KIND_LABEL[e.info.real], ext: e.info.ext, realExt: e.info.realExt });
  if (e.code === 'cut') return fmt(T.pdCut, v);
  if (e.code === 'damaged') return fmt(T.pdDamaged, { ...v, why: e.info.why || '' });
  if (e.code === 'range') return fmt(T.pdRange, { ...v, amount: amountText(seconds) });
  if (e.code === 'tzrange') return fmt(T.pdZoneRange, v);
  if (e.code === 'tzseconds') return fmt(T.pdZoneSeconds, v);
  return null;
}
function line(r, f) {
  const list = [...new Set(r.changes.map((c) => c.field))].join(', '); // DateTimeOriginal, XMP xmp:CreateDate, GPS date and time
  let t = r.main ? fmt(r.changes.length === 1 ? T.pdMovedOne : T.pdMoved, { file: f.name, n: r.changes.length, from: show(r.main), to: show(r.mainAfter), list })
    : fmt(r.changes.length === 1 ? T.pdMovedOneNoMain : T.pdMovedNoMain, { file: f.name, n: r.changes.length, list });
  for (const s of r.skipped) t += ' ' + fmt(T[WHY[s.why]] || T.pdWhyNotDate, { field: s.field, value: s.value.trim() || s.value });
  if (r.notes.includes('gpsLeft')) t += ' ' + T.pdNoteGps;
  for (const [k, key] of [['iptc', 'pdNoteIptc'], ['xmp16', 'pdNoteXmp16'], ['xmpPacked', 'pdNoteXmpPacked'], ['xmpExtended', 'pdNoteXmpExtended']]) if (r.notes.includes(k)) t += ' ' + T[key];
  return t;
}
// the new date taken as a local clock time, for the ZIP entry's date (the ZIP format holds 1980 to 2107; fflate 1980-2099)
const asLocal = (d) => { const m = d && /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(d); if (!m || +m[1] < 1980 || +m[1] > 2099) return null; return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]); };

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  const s = shift();
  if (s.error) throw new UserError(s.error);
  if (!s.seconds) throw new UserError(T.pdErrZero);
  if (zones.checked && s.seconds % 60) throw new UserError(T.pdErrZoneSeconds);
  const out = [], failed = [];
  let none = 0;
  for (const [k, f] of files.entries()) {
    progress(k + 1, files.length);
    if (files.length === 1) setStatus(fmt(T.pdWorking, { file: f.name }));
    try {
      const r = await shiftDates(f, f.name, { seconds: s.seconds, offsets: zones.checked, gps: gps.checked, edit: true });
      if (!r.blob) { // nothing to move: no copy (a renamed copy of the same bytes would read as "shifted")
        none++;
        const why = r.notes.includes('gpsOnly') ? T.pdNoneGpsOnly : r.skipped.length ? T.pdNoneSkipped : T.pdNone;
        document.getElementById('output').append(el('p', { class: 'pd-result' }, fmt(why, { file: f.name, list: r.skipped.map((x) => `${x.field} "${x.value.trim() || x.value}"`).join(', ') })));
        continue;
      }
      const name = `${baseName(f.name)}-shifted.${extOf(f.name) || { jpeg: 'jpg', png: 'png', webp: 'webp', heic: 'heic' }[r.kind]}`;
      out.push({ name, blob: r.blob, mtime: asLocal(r.mainAfter) });
      const a = addDownload(r.blob, name);
      a.parentElement.append(el('p', { class: 'pd-result' }, line(r, f))); // textContent: file names are never read as HTML
    } catch (e) {
      const t = sentence(e, f, s.seconds);
      if (!t) { console.warn(e); failed.push(fmt(/allocation|memory|array length/i.test(String(e && e.message)) ? T.errMemory : T.errUnknownFile, { file: f.name })); } else failed.push(t);
    }
  }
  if (!out.length && failed.length) throw new UserError(failed.join(' ') + (none ? ' ' + fmt(none === 1 ? T.pdNoneCountOne : T.pdNoneCount, { n: none }) : ''));
  if (!out.length) throw new UserError(fmt(none === 1 ? T.pdNoneCountOne : T.pdNoneCount, { n: none }));
  for (const t of failed) note(t);
  if (none) note(fmt(none === 1 ? T.pdNoneCountOne : T.pdNoneCount, { n: none }));
  note(T.pdFileDate);
  if (out.length > 1) await zipAndDownload(out, 'dates-shifted.zip', note);
}));
