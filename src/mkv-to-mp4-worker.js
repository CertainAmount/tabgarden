// MKV to MP4: the work off the page's main thread (src/tools/mkv-to-mp4.js, through src/heavy.js workerJobs), with
// src/mkv-remux.js. The file is read in slices (File.slice), never whole.
//
// Jobs:
//   { type: 'read', file, key }   the track header read (openMkv) and sent at once as
//       { id, progress: { what: 'tracks', rows, info } } (the table of what the MP4 will hold, before any frame is read),
//       then every cluster walked (scanMkv): { what: 'scan', done, total } in bytes of the file; then the MP4 planned in
//       both layouts for their sizes (compact, over 65,536 frames: { what: 'order', done, total } in frames put in order): { id, rows, info, frames, sizes: { inplace, compact, compactOver }, left }
//       The frame tables stay here (keyed by `key`) for the next job.
//   { type: 'make', file, key, layout }   the MP4 made: 'inplace' a Blob of the new head, the converted subtitle samples
//       and one slice of the file (nothing of the frames copied); 'compact' only the carried frames, read again and
//       copied ({ what: 'write', done, total } in bytes of the MP4). When this worker does not hold the tables of `key`
//       (a new worker after Stop) the file is walked again first ('scan'). Answer: { id, blob, size, tracks, notes }
// An MkvError is sent as { id, error: { code, info } }; a file the browser cannot read as { code: 'unreadable' }.
import { openMkv, carryTable, scanMkv, planMp4, mp4Blob, compactChunks, MkvError, LIMITS } from './mkv-remux.js';

let held = null; // { key, file, model, scan }
const BLOB_STEP = 64 << 20; // compact: the pieces read so far are put into one Blob every 64 MiB (not held twice)

function rowsOf(model) {
  return carryTable(model).map((r) => {
    const t = model.tracks.find((x) => x.number === r.number) || {};
    return { ...r, width: t.width || 0, height: t.height || 0, channels: t.channels || 0, rate: t.rate || 0 };
  });
}
function infoOf(model) {
  return { size: model.size, docType: model.docType, chapters: model.chapters, attachments: model.attachments, duration: model.duration, scale: model.scale, tracks: model.tracks.length };
}

async function load(job, tell) {
  const { file } = job;
  const model = await openMkv(file);
  tell({ what: 'tracks', rows: rowsOf(model), info: infoOf(model) });
  tell({ what: 'scan', done: 0, total: file.size });
  const scan = await scanMkv(file, model, { onProgress: (done, total) => tell({ what: 'scan', done: Math.min(done, total), total }) });
  tell({ what: 'scan', done: file.size, total: file.size });
  held = { key: job.key, file, model, scan };
  return held;
}

// compact: the frames of all tracks put in file order, counted (only files of more than 65,536 frames say it)
const order = (tell) => (done, total) => { if (total > 65536) tell({ what: 'order', done, total }); };

async function read(job, tell) {
  held = null;
  const h = await load(job, tell);
  const frames = {};
  for (const [n, tb] of h.scan.tracks) frames[n] = tb.n;
  const left = [];
  for (const [n, d] of h.scan.info.dropped) left.push({ number: n, blocks: d.blocks, bytes: d.bytes });
  const inplace = await planMp4(h.file, h.model, h.scan, { layout: 'inplace' });
  let compact = 0, compactOver = false;
  try { compact = (await planMp4(h.file, h.model, h.scan, { layout: 'compact', onProgress: order(tell) })).size; } catch (e) {
    if (!(e instanceof MkvError) || e.code !== 'compact') throw e;
    compactOver = true; compact = e.info.size;
  }
  return { rows: rowsOf(h.model), info: infoOf(h.model), frames, left, samples: h.scan.samples, unknownTrack: h.scan.info.unknownTrack,
    sizes: { inplace: inplace.size, compact, compactOver, compactLimit: LIMITS.compact }, notes: inplace.notes, tracks: inplace.tracks };
}

async function make(job, tell) {
  const h = held && held.key === job.key && held.file === job.file ? held : await load(job, tell);
  const plan = await planMp4(h.file, h.model, h.scan, { layout: job.layout, onProgress: order(tell) });
  let blob;
  if (job.layout === 'inplace') blob = mp4Blob(h.file, plan);
  else {
    let acc = new Blob([]), parts = [], inParts = 0, done = 0;
    tell({ what: 'write', done: 0, total: plan.size });
    for await (const piece of compactChunks(h.file, plan)) {
      parts.push(piece); inParts += piece.length; done += piece.length;
      if (inParts >= BLOB_STEP) { acc = new Blob([acc, ...parts]); parts = []; inParts = 0; }
      tell({ what: 'write', done, total: plan.size });
    }
    blob = new Blob([acc, ...parts], { type: 'video/mp4' });
  }
  if (blob.size !== plan.size) throw new MkvError('size', { got: blob.size, want: plan.size });
  return { blob, size: blob.size, layout: plan.layout, tracks: plan.tracks, notes: plan.notes, co64: plan.co64 };
}

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  if (!job) return;
  const tell = (progress) => self.postMessage({ id, progress });
  try {
    if (job.type === 'read') self.postMessage({ id, ...(await read(job, tell)) });
    else if (job.type === 'make') self.postMessage({ id, ...(await make(job, tell)) });
  } catch (err) {
    if (err instanceof MkvError) self.postMessage({ id, error: { code: err.code, info: err.info } });
    else if (err && err.name === 'NotReadableError') self.postMessage({ id, error: { code: 'unreadable' } });
    else self.postMessage({ id, error: { code: 'failed', info: { detail: String((err && err.message) || err) } } });
  }
};
