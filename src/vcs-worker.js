// VCS to ICS: reads the chosen .vcs files and writes the new .ics files off the page's main thread (src/vcs-read.js),
// so a file of a hundred thousand events does not freeze the page. A module worker, started when the page is idle
// (src/tools/vcs-to-ics.js), so it still works once the connection drops. The files read stay here between jobs; the
// page gets counts, the first rows of each file and the notes, and the new files when Start is pressed.
//
// Jobs ({ id, job }):
//   open { files: [File] }  -> { read: [{ name, error?: { code, file, limit } }] }
//   plan { settings }       -> { view }   (settings: { charset, combine })
//   save { settings }       -> { view, outputs: [{ name, blob, size }] }
// While a job runs it sends { id, progress: { phase: 'read' | 'convert' | 'write' | 'check', done, total, file, index,
// count } }; the page stops a job by ending the worker (src/heavy.js workerJobs).
import { readVcs, convertFile, write, readBack, sameAsWritten, uidNotes, VcsError, MAX_BYTES, MAX_TOTAL, MAX_ITEMS, ROWS, NOTE_ROWS } from './vcs-read.js';
import { tally } from './heavy.js';
import { fileStem, uniqueNames } from './safe-out.js';

let files = [], made = null; // made: { key, view, outputs } of the last plan, for Start with the same settings
const err = (code, extra = {}) => ({ error: { code, ...extra } });

async function open({ files: chosen }, tell) {
  files = []; made = null;
  const read = [];
  const total = tally({ input: { limit: MAX_TOTAL, code: 'total' }, items: { limit: MAX_ITEMS, code: 'items' } });
  for (const [index, f] of chosen.entries()) {
    if (f.size > MAX_BYTES) { read.push({ name: f.name, error: { code: 'big', file: f.name, limit: MAX_BYTES } }); continue; }
    if (!total.fits('input', f.size)) { read.push({ name: f.name, error: { code: 'total', file: f.name, limit: MAX_TOTAL } }); continue; }
    tell({ phase: 'read', done: 0, total: f.size, file: f.name, index: index + 1, count: chosen.length });
    let bytes;
    try { bytes = new Uint8Array(await f.arrayBuffer()); } catch { read.push({ name: f.name, error: { code: 'read', file: f.name } }); continue; }
    try {
      const one = readVcs(bytes, f.name, { onProgress: (done, all) => tell({ phase: 'read', done, total: all, file: f.name, index: index + 1, count: chosen.length }) });
      const n = one.calendars.reduce((a, c) => a + c.items.length, 0);
      if (!total.fits('items', n)) { read.push({ name: f.name, error: { code: 'items', file: f.name, limit: MAX_ITEMS } }); continue; }
      total.add('input', f.size); total.add('items', n);
      files.push(one); read.push({ name: f.name });
    } catch (e) {
      if (e instanceof VcsError) read.push({ name: f.name, error: { code: e.code, file: f.name, limit: e.info.limit || 0, version: e.info.version || '' } });
      else if (e instanceof RangeError) read.push({ name: f.name, error: { code: 'memory', file: f.name } });
      else throw e;
    }
  }
  return { read };
}

// notes of one file for the page: the ones about places (with `at`) grouped by kind and reason, with the first
// NOTE_ROWS places and the count of those convertFile only counted (more); the others as they are
function grouped(list, more = {}) {
  const groups = new Map(), out = [];
  for (const n of list) {
    if (!n.at) { out.push(n); continue; }
    const key = n.code + '|' + (n.why || '');
    let g = groups.get(key);
    if (!g) { g = { code: n.code, why: n.why || '', n: 0, places: [] }; groups.set(key, g); out.push(g); }
    g.n++;
    if (g.places.length < NOTE_ROWS) g.places.push({ line: n.at.line, title: n.at.title || '', what: n.what || '', value: n.value || '', token: n.token || '', name: n.name || '', limit: n.limit || 0 });
  }
  for (const [key, c] of Object.entries(more)) if (groups.has(key)) groups.get(key).n += c;
  return out;
}

function build(settings, tell) {
  const key = JSON.stringify(settings);
  if (made && made.key === key) return made;
  const now = new Date();
  const parts = [], failed = []; // failed: files that could not be converted, each with its reason; the others go on
  const totalItems = files.reduce((n, f) => n + f.calendars.reduce((a, c) => a + c.items.length, 0), 0);
  let done = 0, lines = 0;
  for (const [k, f] of files.entries()) {
    const before = done;
    try {
      const c = convertFile(f, { charset: settings.charset, now, linesBefore: lines, onItem: (d) => tell({ phase: 'convert', done: Math.min(before + d, totalItems), total: totalItems, file: f.name, index: k + 1, count: files.length }) });
      lines += c.counts.lines;
      parts.push({ f, c });
    } catch (e) {
      if (e instanceof VcsError) failed.push({ name: f.name, error: { code: e.code, file: f.name, limit: e.info.limit || 0 } });
      else if (e instanceof RangeError) failed.push({ name: f.name, error: { code: 'memory', file: f.name } });
      else throw e;
    }
    done += f.calendars.reduce((a, x) => a + x.items.length, 0);
    tell({ phase: 'convert', done: Math.min(done, totalItems), total: totalItems, file: f.name, index: k + 1, count: files.length });
  }
  if (!parts.length) throw new VcsError(failed[0].error.code, failed[0].error);
  // one new file per file chosen, or one for all
  const groups = settings.combine && parts.length > 1 ? [parts] : parts.map((p) => [p]);
  const stems = uniqueNames(groups.map((g) => (g.length > 1 ? 'calendar-from-vcs' : fileStem(g[0].f.name, { ext: /\.(vcs|ics|vcal|txt)$/i, fallback: 'calendar' })) + '.ics'));
  const outputs = [], outs = [];
  let written = 0;
  for (const [k, g] of groups.entries()) {
    const w = write(g.map((p) => p.c), { onItem: (d) => tell({ phase: 'write', done: Math.min(written + d, totalItems), total: totalItems }) });
    written += w.items;
    const r = readBack(w.chunks, { onSlice: (d, t) => tell({ phase: 'check', done: d, total: t, index: k + 1, count: groups.length }) });
    const same = sameAsWritten(w, r);
    // a new file that does not read back as written is not offered (the page says why)
    outputs.push({ name: stems[k], blob: same ? new Blob(w.chunks, { type: 'text/calendar' }) : null, size: w.size });
    outs.push({ name: stems[k], size: w.size, events: w.events, todos: w.todos, alarms: w.alarms, rules: w.rules, back: r, same, from: g.map((p) => p.f.name), notes: uidNotes(g.map((p) => p.c)) });
  }
  const view = {
    combine: groups.length === 1 && parts.length > 1,
    needsCharset: parts.some((p) => p.c.notes.some((n) => n.code === 'unmarked' || n.code === 'charsetUnknown')),
    files: parts.map(({ f, c }) => ({ name: f.name, events: c.counts.events, todos: c.counts.todos, alarms: c.counts.alarms, rules: c.counts.rules, rows: c.items.slice(0, ROWS).map((x) => x.row), more: Math.max(0, c.items.length - ROWS), notes: grouped(c.notes, c.more) })),
    outputs: outs,
    failed,
  };
  made = { key, view, outputs };
  return made;
}

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  let res;
  try {
    if (job.type === 'open') res = await open(job, tell);
    else if (!files.length) res = err('no-file');
    else if (job.type === 'plan') res = { view: build(job.settings || {}, tell).view };
    else if (job.type === 'save') { const m = build(job.settings || {}, tell); res = { view: m.view, outputs: m.outputs }; }
    else res = err('job');
  } catch (x) {
    if (x instanceof VcsError) res = err(x.code, x.info);
    else res = err(x instanceof RangeError ? 'memory' : 'internal', { detail: String(x && x.message).slice(0, 300) });
  }
  self.postMessage({ id, ...res });
};
