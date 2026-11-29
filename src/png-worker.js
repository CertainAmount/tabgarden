// PNG compressor worker for Compress Image ("PNG, same pixels" and "PNG, fewer colours").
// Runs the WebAssembly module built from src/png/ (Rust) off the page's main thread, so the page stays responsive
// on large images. One thread only: no SharedArrayBuffer, no wasm threads. The file arrives as a File (read here)
// and the result goes back as a Blob; nothing is sent anywhere.
// Messages in: { load: url } once, then { id, file, mode } per file (a File or Blob; mode 0 = same pixels, 1 = fewer colours).
// Messages out: { ready: true } | { loadError: text } | { id, progress } (thousandths, while working) |
// { id, status, info, blob } (blob null when the file is given back or refused) | { id, error: text, oom }.
// The module's one import, env.tg_progress, is called during the run; postMessage still reaches the page then.
let mod = null;
onmessage = async (ev) => {
  const m = ev.data;
  if (m.load) {
    try {
      const r = await fetch(m.load);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      mod = await WebAssembly.compile(await r.arrayBuffer());
      postMessage({ ready: true });
    } catch (e) { postMessage({ loadError: String((e && e.message) || e) }); }
    return;
  }
  let ex = null;
  try {
    // a new instance per file: its memory is released when the instance is dropped (wasm memory cannot shrink)
    ex = (await WebAssembly.instantiate(mod, { env: { tg_progress: (t) => postMessage({ id: m.id, progress: t }) } })).exports;
    // the file is read straight into the module's memory a piece at a time (no second whole copy here)
    const len = m.file.size;
    const p = ex.tg_alloc(len);
    const reader = m.file.stream().getReader();
    for (let at = 0; ;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > len) throw new Error('the file changed while it was read');
      new Uint8Array(ex.memory.buffer, p + at, value.length).set(value);
      at += value.length;
    }
    m.file = null;
    const status = ex.tg_run(p, len, m.mode); // frees the module's copy of the file once it has been read
    const info = [0, 1, 2, 3, 4].map((i) => ex.tg_info(i));
    const n = ex.tg_out_len();
    // the result goes out as a Blob made from the module's memory (one copy, kept by the browser); then the
    // instance and its memory can go
    const blob = n ? new Blob([new Uint8Array(ex.memory.buffer, ex.tg_out_ptr(), n)], { type: 'image/png' }) : null;
    ex = null;
    postMessage({ id: m.id, status, info, blob });
  } catch (e) {
    // a failure ends this file only; the module stays usable. Out of memory: the module could not grow its memory
    // (it records that before it stops: tg_oom) or the browser could not make a buffer (RangeError)
    let oom = e instanceof RangeError;
    try { if (ex && ex.tg_oom) oom = oom || ex.tg_oom() === 1; } catch { /* nothing more to learn */ }
    postMessage({ id: m.id, error: String((e && e.message) || e), oom });
  }
};
