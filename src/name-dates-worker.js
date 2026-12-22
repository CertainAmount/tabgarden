// Photo Date from Filename: reads each chosen file's name and the date inside it, and writes the copies, off the
// page's main thread (src/name-dates.js), so hundreds of photos do not freeze the page. A module worker, started when
// the page is idle (src/tools/add-photo-date-from-filename.js); its imports are fetched then, so it still works once
// the connection drops.
//
// Job ({ id, job }): { files: [File], opts: { today, number, maybe, overwrite }, edit }
//   -> { rows: [{ name, size, read, kind, now, nowField, zone, action, changes, notes, error, blob }] }
//   read: what the name gave (src/name-dates.js dateFromName, with the form's app name), or null
//   error: { code, why } when the file could not be read (a DateError's code; 'read' when the browser could not read it)
//   blob: the copy (edit only, and only for a file that gets a date)
//   or { error: { code: 'outBig' | 'outMany', limit, got, n, bytes } } when the copies would not fit in one ZIP (checked
//   before any copy goes to the page)
// While it works it sends { id, progress: { done, total, file } } after each file, so the page can count; the page
// stops it by ending the worker.
import { dateFromName, photoDate, outputTotals, NAME_FORMS, DateError } from './name-dates.js';

const APP = Object.fromEntries(NAME_FORMS.map((f) => [f.id, f.app]));
self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const { files = [], opts = {}, edit = false } = job || {};
  const rows = [];
  for (const [i, f] of files.entries()) {
    self.postMessage({ id, progress: { done: i, total: files.length, file: f.name } });
    const read = dateFromName(f.name, { today: opts.today, number: opts.number !== false, maybe: !!opts.maybe });
    const row = { name: f.name, size: f.size, read: read && { ...read, app: APP[read.form] }, kind: null, now: null, nowField: null, zone: null, action: null, changes: [], notes: [], error: null, blob: null };
    try {
      const r = await photoDate(f, f.name, { date: read ? read.date : null, overwrite: !!opts.overwrite, edit });
      Object.assign(row, { kind: r.kind, now: r.now, nowField: r.nowField, zone: r.zone, action: r.action, changes: r.changes, notes: r.notes, blob: r.blob });
    } catch (x) {
      if (x instanceof DateError) row.error = { code: x.code, why: (x.info && x.info.why) || '', real: x.info && x.info.real, ext: x.info && x.info.ext, realExt: x.info && x.info.realExt };
      else if (x instanceof RangeError) row.error = { code: 'memory' };
      else if (x && (x.name === 'NotReadableError' || x.name === 'NotFoundError')) row.error = { code: 'read' };
      else row.error = { code: 'internal', why: String(x && x.message).slice(0, 200) };
    }
    rows.push(row);
  }
  self.postMessage({ id, progress: { done: files.length, total: files.length, file: '' } });
  if (edit) { // the totals before the copies go to the page (a ZIP of them must fit): over a limit, none goes
    const made = rows.filter((r) => r.blob), size = made.reduce((s, r) => s + r.blob.size, 0);
    try { outputTotals(made.map((r) => ({ size: r.blob.size, name: r.name }))); } catch (x) {
      if (!(x instanceof DateError)) throw x;
      for (const r of rows) r.blob = null;
      self.postMessage({ id, error: { code: x.code, ...x.info, bytes: size } });
      return;
    }
  }
  self.postMessage({ id, rows });
};
