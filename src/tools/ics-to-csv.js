import { T, el, fmt, filePicker, run, addDownload, baseName, preloadZip, importAgain, UserError, explain } from '../common.js';
import { readFile, plan, table, csvBlob, xlsxBlob, earliest, fileCounts, cellText, IcsError, MAX_BYTES, PER_EVENT, CSV_ROWS } from '../icalendar-read.js';
import { LIMITS } from '../csv-excel.js';

// One or more .ics files, or a ZIP of them (Google Calendar's export). Choosing reads every file; the preview shows the
// first 20 rows with the current choices, and Start writes the chosen copy. Every value from a file reaches the page
// as text (textContent through el()), never as HTML.
preloadZip(); // fflate: reads a ZIP and writes the .xlsx; fetched when idle after load, so the page still works offline later
let zipTries = 0, zipLoad = null;
const loadFflate = () => (zipLoad ||= importAgain('../../vendor/fflate.mjs', import.meta, zipTries++).catch((e) => { zipLoad = null; throw e; }));

const ROWS = 20, COLS = 30, CELL = 120;
const num = (n) => Number(n).toLocaleString('en-US');
const opts = document.getElementById('options');
const here = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } })();
const zones = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return []; } })();
const today = () => { const d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); };
const iso = (d) => d.toISOString().slice(0, 10);
let current = null; // { files, reading, error, found: [readFile() results], skipped: [sentences] }

function sentence(e, name) {
  if (e instanceof IcsError) {
    const k = { empty: 'errEmpty', big: 'icBig', notIcs: 'icNotIcs', vcal: 'icVcal', zip: 'icZip', zipEmpty: 'icZipEmpty', rows: 'icRows', csvRows: 'icCsvRows', cell: 'icCell', period: 'icPeriod' }[e.code];
    if (k) return fmt(T[k], { file: name, limit: num(e.info.limit || 0), rows: num(e.info.rows || 0), row: num((e.info.row || 1) - 1), col: e.info.col || '', mib: num(MAX_BYTES / 1048576) });
  }
  return null;
}
const settings = () => ({
  mode: document.getElementById('ic-rows')?.value || 'occurrences',
  from: document.getElementById('ic-from')?.value || '', to: document.getElementById('ic-to')?.value || '',
  target: document.getElementById('ic-tz')?.value || here,
  out: document.getElementById('ic-out')?.value || 'xlsx',
  asText: !!document.getElementById('ic-text')?.checked, other: !!document.getElementById('ic-other')?.checked,
});
const lines = (a, total) => a.slice(0, 5).join(', ') + (total > a.length ? fmt(T.icAndMore, { n: num(total - a.length) }) : '');
const plural = (n, one, many) => fmt(n === 1 ? one : many, { n: num(n) });

// The sentences about what is not a row, or not as written (the same after Start)
function notesFor(c, p, s) {
  const n = p.notes, k = fileCounts(c.found), out = [...c.skipped];
  if (n.endless) out.push(fmt(T.icEndless, { n: num(n.endless), to: s.to }));
  if (n.after) out.push(fmt(T.icAfter, { n: num(n.after), to: s.to }));
  if (n.before) out.push(fmt(T.icBefore, { n: num(n.before), from: s.from }));
  if (n.capped) out.push(fmt(T.icCapped, { n: num(n.capped), max: num(PER_EVENT) }));
  if (n.notExpanded) out.push(fmt(T.icNotExpanded, { n: num(n.notExpanded), list: [...n.notExpandedWhy.keys()].join(', ') }));
  if (n.badRule) out.push(fmt(T.icBadRule, { n: num(n.badRule) }));
  for (const [tz, m] of n.unknownZones) out.push(fmt(T.icUnknownZone, { n: num(m), tzid: tz }));
  if (n.zoneDiffer) out.push(fmt(T.icZoneDiffer, { n: num(n.zoneDiffer) }));
  if (n.gap) out.push(fmt(T.icGap, { n: num(n.gap) }));
  if (n.twice) out.push(fmt(T.icTwice, { n: num(n.twice) }));
  const off = s.out === 'google' ? p.items.filter((r) => r.ev.status === 'CANCELLED').length : 0;
  if (off) out.push(fmt(T.icGoogleCancelled, { n: num(off) }));
  else if (n.cancelled) out.push(fmt(T.icCancelled, { n: num(n.cancelled) }));
  if (n.noStart) out.push(fmt(T.icNoStart, { n: num(n.noStart) }));
  if (n.endBefore) out.push(fmt(T.icEndBefore, { n: num(n.endBefore) }));
  const comps = [...k.components].filter(([x]) => x !== 'VEVENT');
  if (comps.length || k.alarms) out.push(fmt(T.icComponents, { list: [...comps.map(([x, m]) => `${x} ${num(m)}`), ...(k.alarms ? [`VALARM ${num(k.alarms)}`] : [])].join(', ') }));
  if (k.alarms) out.push(s.other && s.out !== 'google' ? T.icAlarmsIn : T.icAlarmsOut);
  if (k.badDates) out.push(fmt(T.icBadDates, { n: num(k.badDates), lines: lines(k.badDatesAt, k.badDates) }));
  if (k.badDuration) out.push(fmt(T.icBadDuration, { n: num(k.badDuration), lines: lines(k.badDurationAt, k.badDuration) }));
  if (k.noColon) out.push(fmt(T.icNoColon, { n: num(k.noColon), lines: lines(k.noColonAt, k.noColon) }));
  if (k.outside) out.push(fmt(T.icOutside, { n: num(k.outside), lines: lines(k.outsideAt, k.outside) }));
  if (k.strayEnd) out.push(fmt(T.icStrayEnd, { n: num(k.strayEnd), lines: lines(k.strayEndAt, k.strayEnd) }));
  if (k.unclosed) out.push(fmt(T.icUnclosed, { n: num(k.unclosed), lines: lines(k.unclosedAt, k.unclosed) }));
  if (k.unreadable) out.push(fmt(T.icBad, { n: num(k.unreadable), k: num(k.unreadableLines) }));
  return out;
}

// the options are drawn once per choice of files; a change redraws only the notes and the preview
function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) { opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.icReading, { file: c.files.map((f) => f.name).join(', ') }))); return; }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return; }
  const rows = el('select', { id: 'ic-rows' }, el('option', { value: 'occurrences' }, T.icRowsEach), el('option', { value: 'events' }, T.icRowsEvent));
  const from = el('input', { id: 'ic-from', type: 'date', value: c.from, min: '1900-01-01', max: '9999-12-31' });
  const to = el('input', { id: 'ic-to', type: 'date', value: c.to, min: '1900-01-01', max: '9999-12-31' });
  const tz = el('select', { id: 'ic-tz' }, el('option', { value: here }, fmt(T.icTzHere, { tz: here })), el('option', { value: 'asis' }, T.icTzAsis),
    ...['UTC', ...zones.filter((z) => z !== here && z !== 'UTC')].filter((z) => z !== here).map((z) => el('option', { value: z }, z)));
  const out = el('select', { id: 'ic-out' }, el('option', { value: 'xlsx' }, T.icOutXlsx), el('option', { value: 'csv' }, T.icOutCsv), el('option', { value: 'google' }, T.icOutGoogle));
  opts.replaceChildren(
    el('label', { class: 'cx-wrap' }, T.icRowsLabel, ' ', rows),
    el('label', { class: 'cx-wrap ic-period' }, T.icFrom, ' ', from), el('label', { class: 'cx-wrap ic-period' }, T.icTo, ' ', to),
    el('label', { class: 'cx-wrap' }, T.icTzLabel, ' ', tz),
    el('label', { class: 'cx-wrap' }, T.icOutLabel, ' ', out),
    el('label', { class: 'cx-check' }, el('input', { id: 'ic-text', type: 'checkbox' }), el('span', {}, T.icAsText)),
    el('label', { class: 'cx-check' }, el('input', { id: 'ic-other', type: 'checkbox' }), el('span', {}, T.icOther)),
    el('div', { class: 'cx-list', id: 'ic-list', 'aria-live': 'polite' }));
  list();
}
// plan() with the current choices; a sentence instead when the period is not a pair of dates
function planned(c, s) {
  if (s.mode === 'occurrences' && !(/^\d{4}-\d{2}-\d{2}$/.test(s.from) && /^\d{4}-\d{2}-\d{2}$/.test(s.to) && s.from <= s.to)) return { error: T.icPeriod };
  return { p: plan(c.found, { mode: s.mode, from: s.from, to: s.to, target: s.target }) };
}
function list() {
  const c = current, s = settings();
  for (const id of ['ic-from', 'ic-to']) document.getElementById(id).disabled = s.mode !== 'occurrences';
  document.getElementById('ic-text').disabled = s.out !== 'xlsx';
  document.getElementById('ic-other').disabled = s.out === 'google';
  const box = document.getElementById('ic-list');
  const r = planned(c, s);
  if (r.error) { box.replaceChildren(el('p', { class: 'cx-err' }, r.error)); return; }
  const p = r.p, n = p.notes, t = table(p, { layout: s.out === 'google' ? 'google' : 'standard', other: s.other && s.out !== 'google', eventsMode: s.mode === 'events' });
  const kids = [el('p', { class: 'hint' }, fmt(T.icSummary, { files: c.found.length === 1 ? c.found[0].file : plural(c.found.length, T.icFileOne, T.icFiles), calendars: plural(n.calendars, T.icCalOne, T.icCals), events: plural(n.events, T.icEventOne, T.icEvents), repeating: num(n.repeating), rows: plural(t.length, T.icRowOne, T.icRowsN) }))];
  kids.push(el('p', { class: 'hint' }, s.mode === 'occurrences' ? fmt(T.icPeriodNote, { from: s.from, to: s.to }) : T.icEventsNote));
  for (const x of notesFor(c, p, s)) kids.push(el('p', { class: 'hint' }, x));
  const width = Math.min(COLS, t.header.length);
  const cell = (v) => (v.length > CELL ? v.slice(0, CELL) + '…' : v);
  const shown = [];
  for (let i = 0; i < Math.min(ROWS, t.length); i++) shown.push(t.at(i).map(cellText));
  kids.push(el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'ic-cap', tabindex: '0' }, el('table', {},
    el('caption', { id: 'ic-cap' }, fmt(t.length > ROWS ? T.icCaptionMore : T.icCaption, { n: num(Math.min(ROWS, t.length)), total: num(t.length) })),
    el('thead', {}, el('tr', {}, el('td', {}), ...t.header.slice(0, width).map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...shown.map((row, i) => el('tr', {}, el('th', { scope: 'row' }, String(i + 1)), ...row.slice(0, width).map((v) => el('td', {}, cell(v)))))))));
  if (t.header.length > COLS) kids.push(el('p', { class: 'hint' }, fmt(T.icMoreCols, { n: num(t.header.length - COLS) })));
  box.replaceChildren(...kids);
}
opts.addEventListener('change', (e) => { if (current && !current.reading && !current.error && /^ic-/.test(e.target.id)) list(); });

async function choose(files) {
  if (!files.length) { current = null; draw(); return; }
  const c = { files: files.slice(), reading: true, skipped: [] };
  current = c; draw();
  c.ready = (async () => {
    try {
      const found = [], errs = [];
      let fflate = null;
      for (const f of files) {
        try {
          if (!fflate && f.size >= 4 && /^PK\x03\x04/.test(String.fromCharCode(...new Uint8Array(await f.slice(0, 4).arrayBuffer())))) {
            try { fflate = await loadFflate(); } catch (e) { throw new UserError(T.cxNoEngine, String(e && e.message)); }
          }
          found.push(await readFile(f, { fflate }));
        } catch (e) {
          const x = e instanceof UserError ? e.message : sentence(e, f.name) || explain(e, f, 'ics').message;
          if (!(e instanceof IcsError) && !(e instanceof UserError)) console.warn(e);
          errs.push(x);
        }
      }
      if (!found.length) throw new UserError(errs.join(' '));
      c.found = found; c.skipped = errs.map((x) => fmt(T.icSkippedFile, { why: x }));
      c.from = earliest(found) || iso(today());
      const t = today(); t.setUTCFullYear(t.getUTCFullYear() + 1); c.to = iso(t);
      if (c.to < c.from) c.to = c.from;
    } catch (e) { c.error = e.message; }
    c.reading = false;
    if (current === c) draw();
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'text/calendar,application/ics,application/zip,application/x-zip-compressed,.ics,.ical,.ifb,.zip', multiple: true, reorder: false, skipped: T.icSkippedType, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) await choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const s = settings(), r = planned(c, s);
  if (r.error) throw new UserError(r.error);
  const t = table(r.p, { layout: s.out === 'google' ? 'google' : 'standard', other: s.other && s.out !== 'google', eventsMode: s.mode === 'events' });
  const first = c.found[0].file, stem = c.found.length === 1 ? baseName(first) : 'calendars';
  if (!t.length) throw new UserError(fmt(t.leftOut ? T.icNothingGoogle : T.icNothing, { file: c.found.map((f) => f.file).join(', '), n: num(t.leftOut || 0) }));
  let blob, name, formulas = 0;
  try {
    if (s.out === 'xlsx') {
      if (t.length + 1 > LIMITS.rows) throw new IcsError('rows', { rows: t.length, limit: LIMITS.rows });
      let fflate;
      try { fflate = await loadFflate(); } catch (e) { throw new UserError(T.cxNoEngine, String(e && e.message)); }
      blob = await xlsxBlob(t, { fflate, name: stem, asText: s.asText });
      name = `${stem}.xlsx`;
    } else {
      if (t.length > CSV_ROWS) throw new IcsError('csvRows', { rows: t.length, limit: CSV_ROWS });
      const x = csvBlob(t); blob = x.blob; formulas = x.formulas;
      name = `${stem}${s.out === 'google' ? '-google' : ''}.csv`;
    }
  } catch (e) { const x = sentence(e, first); if (x) throw new UserError(x); throw e; }
  const a = addDownload(blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(t.length === 1 ? T.icDoneOne : T.icDone, { out: name, n: num(t.length), cols: num(t.header.length) }) + ' ' + (s.out === 'xlsx' ? (s.asText ? T.icDoneText : T.icDoneXlsx) : s.out === 'google' ? T.icDoneGoogle : T.icDoneCsv)));
  for (const x of notesFor(c, r.p, s)) note(x);
  if (formulas) note(fmt(T.cxFormula, { n: num(formulas) }));
}));
