// Excel to Markdown: the reading and the writing off the page's main thread (src/tools/excel-to-markdown.js, through
// src/heavy.js workerJobs). The workbook read last, or the table pasted last, is kept here, so a change of choice writes
// the Markdown again without reading the file again; a job names its source and a token, and a worker that does not hold
// that token (a new worker after Stop, or another file) reads the source first.
//
// { type: 'render', token, source: { file } | { text, html }, options }: progress { phase: 'read', sheet, sheets, name,
// done, total } (bytes of worksheet parts unpacked, src/xlsx-markdown.js readBook) and { phase: 'write', sheet, sheets,
// name, done, total } (rows of the table written, render), then the answer { book: summaryOf(book),
// result } (result: render's answer: { text, chars, tables, skipped } or { error }), or { error } when the source could
// not be read.
import { readBook, readPaste, render, summaryOf } from './xlsx-markdown.js';
// the compound-file reader names a protected or .xls file: fetched now, with the worker
import './sheet-read/cfb.js';

let held = { token: null, book: null };

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  try {
    if (!job || job.type !== 'render') { self.postMessage({ id, error: { code: 'job' } }); return; }
    if (held.token !== job.token) {
      held = { token: null, book: null };
      const src = job.source || {};
      const book = src.file ? await readBook(src.file, { onProgress: (p) => tell({ phase: 'read', ...p }) }) : readPaste({ text: src.text || '', html: src.html || '' });
      if (book.error) { self.postMessage({ id, error: book.error }); return; }
      held = { token: job.token, book };
    }
    const result = render(held.book, job.options || {}, { onProgress: tell });
    self.postMessage({ id, book: summaryOf(held.book), result });
  } catch (err) {
    held = { token: null, book: null };
    if (err instanceof RangeError) { self.postMessage({ id, error: { code: 'memory' } }); return; }
    throw err;
  }
};
