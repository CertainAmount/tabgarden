// Worker for Crop & Rotate Image: does the work off the page's main thread so a large photo does not freeze the tab.
// JPEG: IJG libjpeg's lossless transform (src/jpegtran/jpegtran.wasm, a new instance per file so its memory is
// released afterwards), PNG: decoded and written again in src/crop-engine.js, WebP: drawn and encoded again by the
// browser (lossless WebP where the browser offers it). Nothing is sent anywhere.
// In: { load: { wasm, engine } } once (URLs), then { id, file, kind: 'jpeg' | 'png' | 'webp', op, rect, fit }.
// Out: { ready: true } | { loadError } | { id, blob, w, h, plan, left, orient, orientUnread } | { id, error, kind, code }.
let E = null, mod = null;
onmessage = async (ev) => {
  const m = ev.data;
  if (m.load) {
    try {
      E = await import(m.load.engine);
      const r = await fetch(m.load.wasm);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      mod = await WebAssembly.compile(await r.arrayBuffer());
      postMessage({ ready: true });
    } catch (e) { postMessage({ loadError: String((e && e.message) || e) }); }
    return;
  }
  try {
    if (m.kind === 'jpeg') {
      const r = await E.cropJpeg(mod, new Uint8Array(await m.file.arrayBuffer()), m);
      postMessage({ id: m.id, blob: new Blob([r.bytes], { type: 'image/jpeg' }), w: r.w, h: r.h, plan: r.plan, left: r.left, orient: r.orient, orientUnread: r.orientUnread });
    } else if (m.kind === 'png') {
      const r = await E.transformPng(new Uint8Array(await m.file.arrayBuffer()), m);
      postMessage({ id: m.id, blob: new Blob([r.bytes], { type: 'image/png' }), w: r.w, h: r.h, left: r.left });
    } else {
      const bmp = await createImageBitmap(m.file, { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      const [W, H] = E.turned(m.op, bmp.width, bmp.height); const r = m.rect || { x: 0, y: 0, w: W, h: H };
      const c = new OffscreenCanvas(r.w, r.h); const g = c.getContext('2d');
      g.translate(-r.x, -r.y); E.drawTurned(g, bmp, m.op);
      bmp.close();
      const blob = await c.convertToBlob({ type: 'image/webp', quality: 1 });
      postMessage({ id: m.id, blob, w: r.w, h: r.h, left: [] });
    }
  } catch (e) {
    postMessage({ id: m.id, error: String((e && e.message) || e), kind: (e && e.kind) || (e instanceof RangeError ? 'memory' : ''), code: e && e.code });
  }
};
