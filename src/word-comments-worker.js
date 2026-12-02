// Word Comments to Excel: reads one chosen document off the page's main thread (src/word-comments-read.js).
// A module worker; the page stops it when a job takes longer than its time limit or the worker fails, and starts a
// new one for the next file (src/tools/word-comments-to-excel.js). Job: { id, bytes (ArrayBuffer) } -> { id, read }.
import { open } from './word-comments-read.js';

self.onmessage = async (e) => {
  const { id, bytes } = e.data || {};
  let read;
  try { read = await open(new Uint8Array(bytes)); } catch (err) { read = { error: { code: 'damaged', why: String(err && err.message || err).slice(0, 200) } }; }
  self.postMessage({ id, read });
};
self.postMessage({ ready: true });
