// Word Tracked Changes to Excel: reads the chosen documents off the page's main thread (src/word-changes-read.js), so a
// large document or hundreds of them do not hold the page. A module worker started when the page is idle
// (src/tools/word-tracked-changes-to-excel.js, through src/heavy.js workerJobs); its imports are fetched then, so it
// still works once the connection drops.
//
// One job reads the files of a choice in order: { files: [File], from, count } (from: the number of the first one in the
// whole choice, for the progress). While it works it sends { id, progress }:
//   { what: 'file', index, count, name }                 a file is started (index counts from 1 in the whole choice)
//   { what: 'part', index, count, name, part, parts }    a part of that file is started (the document, notes, …)
//   { what: 'xml', index, count, name, elements }        XML elements read so far in that file (every 0.1 s at most)
//   { what: 'read', index, read }                        the result, or { error: { code, limit } } (said on the page)
// and at the end { id, done: count }. Each file goes to the page as soon as it is read, so a file that ends the worker
// (out of memory) costs only itself: the page starts a new job from the next file.
import { open, LIMITS } from './word-changes-read.js';

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  const files = (job && job.files) || [], from = (job && job.from) || 0, count = (job && job.count) || files.length;
  for (let k = 0; k < files.length; k++) {
    const f = files[k], index = from + k + 1;
    tell({ what: 'file', index, count, name: f.name });
    let read;
    if (!f.size) read = { error: { code: 'empty' } };
    else if (f.size > LIMITS.file) read = { error: { code: 'too-big', limit: LIMITS.file } };
    else {
      let bytes = null;
      try { bytes = new Uint8Array(await f.arrayBuffer()); } catch { read = { error: { code: 'unreadable' } }; }
      if (bytes) {
        try {
          read = await open(bytes, { onProgress: (p) => tell(p.what === 'part' ? { what: 'part', index, count, name: f.name, part: p.index, parts: p.count } : { what: 'xml', index, count, name: f.name, elements: p.elements }) });
        } catch (err) { read = { error: { code: 'damaged', why: String(err && err.message || err).slice(0, 200) } }; }
      }
    }
    tell({ what: 'read', index, read });
  }
  self.postMessage({ id, done: files.length });
};
