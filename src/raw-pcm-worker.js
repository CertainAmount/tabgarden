// Raw PCM to WAV: the work on the chosen file that reads more than a little of it, off the page's thread (src/heavy.js
// workerJobs). Each job reads the file in pieces through Blob.slice, so the file is never held whole:
//   { type: 'look', file, skip }                      the pieces of src/raw-pcm.js piecePlaces, and every reading ranked
//   { type: 'overview', file, skip, kind, channels }  the whole file read with one reading: the lowest and highest
//                                                     sample of each of SIZES.overviewColumns columns
//   { type: 'write', file, plan, kind, channels }     the WAV: the header, then the audio in pieces with each sample's
//                                                     bytes changed for the WAV (swap or sign), as a Blob of pieces
// Progress: { what, done, total } in bytes of the file.
import { TYPES, SIZES, lookAt, decode, change } from './raw-pcm.js';

const PIECE = 4194300; // bytes read at a time: 4 MiB less 4, a whole number of samples of 1, 2, 3 and 4 bytes (12 divides it)
const read = async (file, a, b) => new Uint8Array(await file.slice(a, b).arrayBuffer());

const look = ({ file, skip }) => lookAt(file, skip);

async function overview({ id, file, skip, kind, channels }) {
  const fb = TYPES[kind].bytes * channels, frames = Math.floor((file.size - skip) / fb), cols = Math.max(1, Math.min(SIZES.overviewColumns, frames));
  const min = new Float32Array(cols).fill(Infinity), max = new Float32Array(cols).fill(-Infinity);
  const step = Math.floor(PIECE / fb) * fb || fb, end = skip + frames * fb;
  let bad = 0;
  postMessage({ id, progress: { what: 'overview', done: 0, total: end - skip } });
  for (let at = skip, f0 = 0; at < end; at += step) {
    const bytes = await read(file, at, Math.min(end, at + step)), n = Math.floor(bytes.length / fb);
    const x = decode(bytes, kind, channels, n);
    for (let f = 0, k = 0; f < n; f++) {
      const col = Math.floor(((f0 + f) * cols) / frames);
      let lo = min[col], hi = max[col];
      for (let c = 0; c < channels; c++, k++) { const v = x[k]; if (!(v >= -1 && v <= 1)) { bad++; continue; } if (v < lo) lo = v; if (v > hi) hi = v; }
      min[col] = lo; max[col] = hi;
    }
    f0 += n;
    postMessage({ id, progress: { what: 'overview', done: Math.min(end, at + step) - skip, total: end - skip } });
  }
  for (let c = 0; c < cols; c++) if (min[c] > max[c]) { min[c] = 0; max[c] = 0; }
  return { overview: { min, max, frames, bad } };
}

async function write({ id, file, plan, kind, channels }) {
  const t = TYPES[kind], how = plan.format.change, start = plan.skip, end = plan.skip + plan.audio;
  const parts = [plan.head];
  if (how === 'none') parts.push(file.slice(start, end)); // the file's bytes as they are: a slice, not a copy
  else {
    postMessage({ id, progress: { what: 'write', done: 0, total: plan.audio } });
    for (let at = start; at < end; at += PIECE) {
      const b = await read(file, at, Math.min(end, at + PIECE));
      parts.push(new Blob([change(b, how, t.bytes)])); // each piece goes to the browser's Blob store, not kept here
      postMessage({ id, progress: { what: 'write', done: Math.min(end, at + PIECE) - start, total: plan.audio } });
    }
  }
  if (plan.pad) parts.push(new Uint8Array(1));
  return { blob: new Blob(parts, { type: 'audio/wav' }) };
}

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  try {
    const r = job.type === 'look' ? await look(job) : job.type === 'overview' ? await overview({ id, ...job }) : job.type === 'write' ? await write({ id, ...job }) : null;
    if (!r) throw new Error('unknown job');
    postMessage({ id, ...r }, r.overview ? [r.overview.min.buffer, r.overview.max.buffer] : []);
  } catch (err) {
    postMessage({ id, error: { code: err && err.name === 'RawError' ? err.code : 'unreadable', info: (err && err.info) || {} } });
  }
};
