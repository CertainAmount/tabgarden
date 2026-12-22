// Resize Image: the decoding, drawing and writing of each picture off the page's main thread, so a large picture does
// not hold the page (a 10,000 x 10,000 px JPEG resized with the tab slowed 4 times: longest frame gap 600 ms on the page,
// 33 ms with this worker, research/resize-image/thread.csv of 2026-12-22). A module worker started by
// src/tools/resize-image.js through src/heavy.js workerJobs, one picture per job.
//
// Job: { file | bitmap, expect: [w, h] | null, cut, tw, th, type, quality }
//   file     the chosen file, decoded here by the browser (createImageBitmap)
//   bitmap   the picture already decoded by the page (an ImageBitmap made from the page's Image of the file): used for
//            what the page's Image and createImageBitmap turn differently (Chromium 128 turns a PNG by an eXIf chunk
//            before its data in an Image and not in createImageBitmap, research/resize-image/SOURCES.md), and for a file
//            the browser refuses here and the page's Image draws (a picture whose size the worker read otherwise)
//   expect   the upright size the page read for the file (its line before Start); a decoded picture of another size is
//            not drawn: the answer is { error: { code: 'turn' } } and the page sends the file again as a bitmap
//   cut      the file ends early (src/common.js isCutOff): when no pixel of it gets drawn, the answer is { error: { code:
//            'blank' } } instead of an empty picture (Chromium 128 draws nothing of a WebP that ends early)
// Sends { id, progress: { what: 'step', step: 1 | 2 | 3 } } (1 decode, 2 draw, 3 write), then { id, blob } or
// { id, error: { code: 'decode' | 'turn' | 'canvas' | 'blank' | 'nowebp' | 'memory' | 'failed' } }.
import { halvings, noPixel, whiteUnder } from './resize-plan.js';

async function resize(job, tell) {
  const step = (n) => tell({ what: 'step', step: n, steps: 3 });
  step(1);
  let bm = job.bitmap || null;
  if (!bm) {
    try { bm = await createImageBitmap(job.file); } catch {
      // a JPEG that ends early: the browser refuses it as it is, and draws what is there (the rest grey) once it ends
      // with the end-of-image marker (ITU-T T.81 EOI, FF D9) as a whole file does (the way Convert Image reads one,
      // src/image-convert-worker.js). The page's Image of such a file drew nothing: the result was white all over
      // (measured 2026-12-22, research/resize-image/results.csv s17-cut.jpg)
      const head = new Uint8Array(await job.file.slice(0, 2).arrayBuffer());
      if (head[0] !== 0xff || head[1] !== 0xd8) return { error: { code: 'decode' } };
      try { bm = await createImageBitmap(new Blob([job.file, new Uint8Array([0xff, 0xd9])], { type: 'image/jpeg' })); } catch { return { error: { code: 'decode' } }; }
    }
    if (job.expect && (bm.width !== job.expect[0] || bm.height !== job.expect[1])) { const got = [bm.width, bm.height]; bm.close(); return { error: { code: 'turn', got } }; }
  }
  step(2);
  const { tw, th, type } = job;
  let src = bm, canvas = null;
  try {
    const plan = halvings(bm.width, bm.height, tw, th);
    for (let k = 0; k < plan.length; k++) {
      const [w, h] = plan[k], c = new OffscreenCanvas(w, h), g = c.getContext('2d');
      if (!g) return { error: { code: 'canvas', w, h } };
      g.imageSmoothingQuality = 'high';
      if (k === plan.length - 1 && type === 'image/jpeg' && !job.cut) { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); } // (JPG has no transparency)
      g.drawImage(src, 0, 0, w, h);
      if (src !== bm) { src.width = 0; src.height = 0; }
      src = c;
      if (job.cut && k === plan.length - 1) {
        if (noPixel(g, w, h)) return { error: { code: 'blank' } };
        if (type === 'image/jpeg') whiteUnder(g, w, h);
      }
    }
    canvas = src;
  } finally { bm.close(); }
  step(3);
  let blob;
  try { blob = await canvas.convertToBlob({ type, quality: job.quality }); } catch { return { error: { code: 'canvas', w: tw, h: th } }; } finally { canvas.width = 0; canvas.height = 0; }
  // a browser that cannot write WebP gives PNG: said by the type, the page names the file .png
  return { blob };
}

const errorOf = (e) => ({ code: e instanceof RangeError ? 'memory' : 'failed', detail: String((e && e.message) || e).slice(0, 200) });

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  let answer;
  try { answer = typeof OffscreenCanvas === 'undefined' ? { error: { code: 'nocanvas' } } : await resize(job, tell); } catch (err) { answer = { error: errorOf(err) }; }
  self.postMessage({ id, ...answer });
};
