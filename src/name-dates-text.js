// Photo Date from Filename: the sentences of the page's table and count line, made from what the worker found for each
// file (src/name-dates-worker.js rows). No DOM: the page draws them as text, and tests/name-dates.mjs puts rows with
// every kind of empty value through them (a sentence must not end on a comma, a colon or nothing).
//   sortRow(row)                          which of the five counts a file is in: add | has | none | format | broken
//   rowText(row, T, { number, overwrite }) -> { name, form, now, does }: the cells of one row
//   countsLine(rows, T)                   the count line above the table
const num = (n) => Number(n).toLocaleString('en-US');
const fmt = (s, v) => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m));
// 2023:05:14 12:00:07 -> 2023-05-14 12:00:07 (an XMP date is shown as written: 2020-01-02)
export const showDate = (d) => (d ? String(d).replace(/^(\d{4}):(\d\d):(\d\d)/, '$1-$2-$3') : '');
const KIND = { jpeg: 'JPG', png: 'PNG', webp: 'WebP', heic: 'HEIC', gif: 'GIF', mp4: 'MP4', mov: 'MOV' };
const ERR = { empty: 'pfnErrEmpty', unknown: 'pfnErrUnknown', mismatch: 'pfnErrMismatch', cut: 'pfnErrCut', damaged: 'pfnErrDamaged', exifFull: 'pfnErrExifFull', mpf: 'pfnErrMpf', read: 'pfnErrRead', memory: 'pfnErrMemory', internal: 'pfnErrInternal' };
const NOTE = { iptc: 'pfnNoteIptc', xmp16: 'pfnNoteXmp16', xmpPacked: 'pfnNoteXmpPacked', xmpExtended: 'pfnNoteXmpExtended', zone: 'pfnNoteZone' };
const WHY = { calendar: 'pfnWhyCalendar', clock: 'pfnWhyClock', order: 'pfnWhyOrder', old: 'pfnWhyOld', future: 'pfnWhyFuture', maybe: 'pfnWhyMaybe' };

export function sortRow(row) {
  if (row.error) return row.error.code === 'mpf' ? 'format' : 'broken'; // (a Multi-Picture file: read, not written in this version)
  if (row.action === 'add' || row.action === 'overwrite') return 'add';
  if (row.action === 'has' || row.action === 'same' || row.action === 'xmp' || row.action === 'odd' || row.action === 'far') return 'has';
  if (row.action === 'format' || (!row.action && row.kind && row.kind !== 'jpeg')) return 'format';
  return 'none';
}
const NOT_READ = ['gif', 'mp4', 'mov']; // kinds whose own dates are not looked for (src/name-dates.js otherKind)
// the date in the name, with how its time was made; the other dates of the name after it, also when none is used
function nameCell(r, T, number) {
  if (!r) return T.pfnNoName;
  const text = r.text || T.pfnNoText;
  const others = (r.others || []).map((o) => o.text).filter(Boolean), also = others.length ? fmt(T.pfnOthers, { list: others.join(', ') }) : '';
  if (!r.date) return fmt(T[r.why === 'maybe' && !r.seen ? 'pfnWhyMaybeNoDate' : WHY[r.why] || 'pfnWhyCalendar'], { text, date: showDate(r.seen) }) + (also ? '. ' + also : '');
  let t = showDate(r.date);
  if (r.time === 'number') t += ' ' + (r.number != null && number ? fmt(T.pfnTimeNumber, { n: num(r.number) }) : T.pfnTimeNoNumber);
  if (r.time === 'noon') t += ' ' + (r.left ? fmt(T.pfnTimeLeft, { text: r.left }) : T.pfnTimeNoon);
  if (r.time === 'unix') t += ' ' + T.pfnTimeUnix;
  if (r.form === 'pixel') t += ' ' + T.pfnTimePixel;
  return also ? t + ' ' + also : t;
}
function doCell(row, T, overwrite) {
  if (row.error) return fmt(T[ERR[row.error.code] || 'pfnErrInternal'], { file: row.name || T.pfnNoText, why: row.error.why || T.pfnWhyUnknown, real: KIND[row.error.real] || T.pfnKindUnknown, ext: row.error.ext || '?', realExt: row.error.realExt || '?' });
  const r = row.read, d = r && showDate(r.date);
  const now = row.now ? showDate(row.now) : T.pfnNowUnread, fields = (row.changes || []).map((c) => c.field).filter(Boolean).join(', ') || T.pfnTheDateFields;
  let t;
  if (row.kind && row.kind !== 'jpeg') t = fmt(T.pfnDoFormat, { kind: KIND[row.kind] || row.kind });
  else if (!r || !r.date) t = T.pfnDoNone;
  else if (row.action === 'add') t = fmt(T.pfnDoAdd, { date: d, fields });
  else if (row.action === 'overwrite') t = fmt(T.pfnDoOverwrite, { date: d, now, fields });
  else if (row.action === 'same') t = T.pfnDoSame;
  else if (row.action === 'xmp') t = fmt(overwrite ? T.pfnDoXmpOverwrite : T.pfnDoXmp, { now });
  else if (row.action === 'has') t = fmt(T.pfnDoHas, { now });
  else if (row.action === 'far') t = fmt(T.pfnDoFar, { now });
  else if (row.action === 'odd') t = fmt(T.pfnDoOdd, { now: row.now || T.pfnNowUnread });
  else t = T.pfnDoNone;
  for (const k of row.notes || []) if (NOTE[k]) t += ' ' + fmt(T[NOTE[k]], { zone: row.zone || T.pfnNowUnread });
  return t;
}
export function rowText(row, T, { number = true, overwrite = false } = {}) {
  return {
    name: row.name || T.pfnNoText,
    form: row.read && row.read.app ? row.read.app : '—',
    now: row.now ? `${showDate(row.now)} (${row.nowField || T.pfnFieldUnknown})` : NOT_READ.includes(row.kind) ? T.pfnNowNotRead : row.action === 'odd' ? T.pfnNowUnread : '—',
    does: doCell(row, T, overwrite),
    date: nameCell(row.read, T, number),
  };
}
export function countsLine(rows, T) {
  const c = { add: 0, has: 0, none: 0, format: 0, broken: 0 };
  for (const r of rows) c[sortRow(r)]++;
  return fmt(T.pfnCounts, { n: num(rows.length), add: num(c.add), has: num(c.has), none: num(c.none), format: num(c.format), broken: num(c.broken) });
}
