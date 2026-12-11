// MP3 Volume Without Re-encoding: the work off the page's main thread (src/tools/mp3-volume-without-re-encoding.js,
// through src/heavy.js workerJobs). The file is read a piece at a time (File.slice), never whole.
//
// Jobs (wasm: the bytes of src/mp3peak/mp3peak.wasm, fetched once by the page and copied with each job):
//   { type: 'scan', file, wasm }   goes through every frame (src/mp3-gain.js, steps 0) and decodes the audio
//       (src/mp3-peak.js): sends { id, progress: { what: 'scan', done, total } } (bytes of audio), then { id, scan } with
//       the frame counts, the gains' range, the loudest sample and where it is, and the samples over full scale by step
//   { type: 'listen', file, wasm, from, to, keep }   decodes the bytes [from, to) and sends { id, listen: { samples,
//       rate, channels } } (the samples transferred)
//   { type: 'save', file, steps, frames }   writes the copy with the steps added (the original's bytes, piece by piece,
//       with the gains changed) and reads it back: { what: 'write' | 'check', done, total } (frames), then { id, blob,
//       counts, check } or { id, error }
// An Mp3Error is sent as { id, error: { code, info } }; a file the browser cannot read as { code: 'unreadable' }.
import { scanBlob, Mp3Error } from './mp3-gain.js';
import { peakReader } from './mp3-peak.js';

const PIECE = 1 << 20; // 1 MiB read at a time
const SAVE_PIECE = 1 << 18; // 256 KiB when saving and reading back: the count of frames is sent after each
// the decoder: its bytes come with each job (the page fetched them once), compiled once per worker; a new instance
// per job (its memory goes with it)
let compiled = null;
async function decoder(bytes) {
  if (!(bytes instanceof ArrayBuffer)) throw new Mp3Error('engine');
  compiled ||= WebAssembly.compile(bytes).catch((e) => { compiled = null; throw new Mp3Error('engine', { detail: String(e && e.message) }); });
  return peakReader(await WebAssembly.instantiate(await compiled, {}));
}
const piece = async (file, a, z) => new Uint8Array(await file.slice(a, z).arrayBuffer());

async function scan(job, tell) {
  const { file } = job;
  const peak = await decoder(job.wasm);
  peak.reset(0);
  // the decoder gets the audio bytes in file order (walked, unchanged: steps 0)
  const r = await scanBlob(file, { piece: PIECE,
    each: (b) => { peak.push(b, false); },
    told: (at, st) => tell({ what: 'scan', done: Math.min(at, st.end) - st.start, total: st.end - st.start }) });
  peak.push(new Uint8Array(0), true);
  const p = peak.result();
  return { range: r.range, counts: r.counts, peak: p.peak, peakAt: r.range.start + p.peakAt, decoded: { frames: p.frames, samples: p.samples, bad: p.bad, rate: p.rate, channels: p.channels, mixed: p.mixed }, firstOver: [...p.firstOver] };
}

async function listen(job) {
  const peak = await decoder(job.wasm);
  peak.reset(job.keep);
  for (let at = job.from; at < job.to; at += PIECE) peak.push(await piece(job.file, at, Math.min(job.to, at + PIECE)), false);
  peak.push(new Uint8Array(0), true);
  return peak.kept();
}

async function save(job, tell) {
  const { file, steps } = job;
  const parts = [], total = job.frames;
  let shown = -1;
  const say = (what, n) => { if (n !== shown) { shown = n; tell({ what, done: n, total }); } };
  say('write', 0);
  const w = await scanBlob(file, { steps, whole: true, piece: SAVE_PIECE, each: (b) => { parts.push(new Blob([b.slice()])); }, told: (at, st) => say('write', st.frames) });
  const counts = w.counts;
  say('write', counts.frames);
  const blob = new Blob(parts, { type: 'audio/mpeg' });
  // read back: the same frames, each gain where it was meant to go, the same CRCs right and wrong, the same size
  shown = -1; say('check', 0);
  const back = await scanBlob(blob, { piece: SAVE_PIECE, told: (at, st) => say('check', st.frames) });
  const again = back.counts;
  say('check', again.frames);
  const check = {
    size: blob.size === file.size,
    frames: again.frames === counts.frames && again.info === counts.info,
    gains: again.sumIn === counts.sumOut && again.fields === counts.fields,
    crc: again.crc === counts.crc && again.crcBad === counts.crcBad,
  };
  return { blob, counts, check };
}

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  if (!job) return;
  const tell = (progress) => self.postMessage({ id, progress });
  try {
    if (job.type === 'scan') self.postMessage({ id, scan: await scan(job, tell) });
    else if (job.type === 'listen') { const k = await listen(job); self.postMessage({ id, listen: k }, k ? [k.samples.buffer] : []); }
    else if (job.type === 'save') { const r = await save(job, tell); self.postMessage({ id, blob: r.blob, counts: r.counts, check: r.check }); }
  } catch (err) {
    if (err instanceof Mp3Error) self.postMessage({ id, error: { code: err.code, info: err.info } });
    else if (err && err.name === 'NotReadableError') self.postMessage({ id, error: { code: 'unreadable' } });
    else self.postMessage({ id, error: { code: 'failed', info: { detail: String((err && err.message) || err) } } });
  }
};
