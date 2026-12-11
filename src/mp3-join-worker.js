// Join MP3 Without Re-encoding: the work off the page's main thread (src/tools/join-mp3-without-re-encoding.js, through
// src/heavy.js workerJobs). Files are read a piece at a time (File.slice), never whole; the joined file is a Blob made
// of the new bytes and slices of the files, so the audio is not copied into memory.
//
// Jobs:
//   { type: 'scan', file, before, all }   one file's frames walked (src/mp3-join.js scanFile) and its tags read (src/id3):
//       sends { id, progress: { what: 'scan', done, total } } (bytes: `before` of the files read before it, then this
//       file's, out of `all`), then { id, scan, titles: { album, title } }
//   { type: 'join', files, plan, title, chapters }   files: the chosen files by the plan's row index; the first joined
//       file's tags read again, the joined file made (joinBlob) and read back (scanFile, checkBack): { what: 'check', done,
//       total } (bytes of the joined file), then { id, blob, tag, xing, check, frames }
// An Mp3Error is sent as { id, error: { code, info } }; a file the browser cannot read as { code: 'unreadable' }.
import { scanFile, readTags, joinBlob, checkBack, Mp3Error } from './mp3-join.js';

const PIECE = 1 << 18; // 256 KiB read at a time: the count is sent after each

async function scan(job, tell) {
  const { file, before = 0, all = file.size } = job;
  let shown = -1;
  const say = (n) => { if (n !== shown) { shown = n; tell({ what: 'scan', done: before + n, total: all }); } };
  say(0);
  const s = await scanFile(file, { piece: PIECE, told: (at) => say(Math.min(at, file.size)) });
  let titles = { album: '', title: '' };
  try { const t = await readTags(file); titles = { album: t.album, title: t.title }; } catch { /* no titles: the file's name is used */ }
  say(file.size);
  return { scan: s, titles };
}

async function join(job, tell) {
  const { files, plan } = job;
  const first = plan.joined[0].index;
  let doc = null;
  try { doc = (await readTags(files[first])).doc; } catch { doc = null; } // (a tag that cannot be read: a new one is written)
  const j = joinBlob(plan, files, doc, { title: job.title, chapters: job.chapters });
  let shown = -1;
  const say = (n) => { if (n !== shown) { shown = n; tell({ what: 'check', done: n, total: j.blob.size }); } };
  say(0);
  const back = await scanFile(j.blob, { piece: PIECE, told: (at) => say(Math.min(at, j.blob.size)) });
  say(j.blob.size);
  const t = j.tag;
  return { blob: j.blob, xing: j.xing, frames: back.frames, check: checkBack(plan, back),
    tag: { from: t.from, version: t.version, kept: t.kept, dropped: t.dropped, droppedIds: t.droppedIds, why: t.why || null, chaptersLeftOut: !!t.chaptersLeftOut, bytes: t.bytes.length } };
}

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  if (!job) return;
  const tell = (progress) => self.postMessage({ id, progress });
  try {
    if (job.type === 'scan') { const r = await scan(job, tell); self.postMessage({ id, ...r }); }
    else if (job.type === 'join') { const r = await join(job, tell); self.postMessage({ id, ...r }); }
  } catch (err) {
    if (err instanceof Mp3Error) self.postMessage({ id, error: { code: err.code, info: err.info } });
    else if (err && err.name === 'NotReadableError') self.postMessage({ id, error: { code: 'unreadable' } });
    else self.postMessage({ id, error: { code: 'failed', info: { detail: String((err && err.message) || err) } } });
  }
};
