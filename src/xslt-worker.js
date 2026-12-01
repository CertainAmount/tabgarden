// XML + XSLT Viewer: runs libxslt and libxml2 (the WebAssembly build in npm xslt-polyfill, dist/xslt-wasm.js) off the
// page's main thread. A classic worker, because that file is a classic script. The page stops this worker when a run
// takes longer than its time limit, and makes a new one after any run that ended in an exception (an endless
// template recursion overflows the stack part way through libxslt, and the module's state is not trusted after that).
//
// Nothing is fetched from the network here:
//   - the WebAssembly module is inside dist/xslt-wasm.js (compiled from that text, no request)
//   - the module asks for xsl:import, xsl:include and document() files through fetch() on addresses it builds from
//     the base below; this worker replaces fetch() with a lookup in the files the person chose, and an address on
//     another host is refused by the module itself before fetch() is called (dist/xslt-wasm.js
//     fetch_and_load_document: "Cross-origin URLs are not allowed")
//   - XMLHttpRequest, importScripts (after the module is in) and WebSocket are removed
// libxml2 in that build has no HTTP or FTP client (xslt_polyfill Makefile: --without-http --without-ftp), and its
// file reads go to Emscripten's in-memory file system, which is empty: an external entity or DTD named
// file:///etc/passwd finds nothing.
'use strict';
const BASE = 'https://files.invalid/';
let mod = null, transform = null, files = new Map(), asked = [], log = [];

function setup(wasmUrl) {
  importScripts(wasmUrl); // defines createXSLTTransformModule
  self.importScripts = () => { throw new Error('not here'); };
  self.XMLHttpRequest = undefined; self.WebSocket = undefined; self.EventSource = undefined;
  // read by fetch_and_load_document to resolve and check addresses (set after the module is loaded, so it still
  // takes this for a worker, not a window)
  self.window = { location: { href: BASE, origin: new URL(BASE).origin, protocol: 'https:' } };
  self.fetch = async (url) => {
    const u = new URL(String(url));
    let name = u.pathname.slice(1); try { name = decodeURIComponent(name); } catch { /* as written */ }
    if (u.origin === self.window.location.origin && files.has(name)) return new Response(files.get(name), { status: 200, headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
    asked.push(name);
    return new Response('', { status: 404 });
  };
  const keep = (level) => (...a) => { if (log.length < 200) log.push({ level, text: a.map(String).join(' ').slice(0, 2000) }); };
  console.error = keep('error'); console.warn = keep('warning'); console.debug = keep('debug'); console.log = keep('print'); console.info = keep('print');
}

async function load() {
  if (mod) return;
  const m = await createXSLTTransformModule({ print: (t) => log.push({ level: 'print', text: String(t) }), printErr: (t) => log.push({ level: 'error', text: String(t) }) });
  mod = m;
  transform = m.cwrap('transform', 'number', ['number', 'number', 'number', 'number', 'number', 'number', 'number'], { async: true });
}

const enc = new TextEncoder(), dec = new TextDecoder();
function put(bytes) {
  const p = mod._malloc(bytes.length + 1);
  if (!p) throw new RangeError('out of memory');
  const h = new Uint8Array(mod.wasmMemory.buffer); h.set(bytes, p); h[p + bytes.length] = 0;
  return p;
}
function read(p) {
  const h = new Uint8Array(mod.wasmMemory.buffer); let e = p; while (h[e]) e++;
  return dec.decode(h.subarray(p, e));
}

// one transformation: { xml, sheet, sheetName, files: { name: text }, params: { name: value } }
async function run(job) {
  files = new Map(Object.entries(job.files || {})); asked = []; log = [];
  const ptrs = [];
  const t0 = performance.now();
  try {
    const xb = enc.encode(job.xml), sb = enc.encode(job.sheet);
    const xp = put(xb); ptrs.push(xp);
    const sp = put(sb); ptrs.push(sp);
    const up = put(enc.encode(BASE + encodeURIComponent(job.sheetName || 'stylesheet.xsl'))); ptrs.push(up);
    const mp = mod._malloc(32); ptrs.push(mp); new Uint8Array(mod.wasmMemory.buffer, mp, 32).fill(0);
    let pp = 0;
    const params = Object.entries(job.params || {});
    if (params.length) {
      pp = mod._malloc((params.length * 2 + 1) * 4); ptrs.push(pp);
      params.flat().forEach((s, i) => { const q = put(enc.encode(String(s))); ptrs.push(q); new DataView(mod.wasmMemory.buffer).setUint32(pp + i * 4, q, true); });
      new DataView(mod.wasmMemory.buffer).setUint32(pp + params.length * 8, 0, true);
    }
    const r = await transform(xp, xb.length, sp, sb.length, pp, up, mp);
    const mime = read(mp);
    let content = null;
    if (r) { content = read(r); mod._free(r); if (content.endsWith('\n')) content = content.slice(0, -1); } // libxslt ends the output with a line feed (Chromium drops it too)
    return { ok: !!r, content, mime, asked: [...new Set(asked)], log, ms: Math.round(performance.now() - t0), memory: mod.wasmMemory.buffer.byteLength };
  } finally {
    for (const p of ptrs) try { mod._free(p); } catch { /* the module is being dropped */ }
  }
}

self.onmessage = async (e) => {
  const { id, wasm, job } = e.data || {};
  try {
    if (!mod) { setup(wasm); await load(); }
    self.postMessage({ id, result: await run(job) });
  } catch (err) {
    const stack = err instanceof RangeError || /call stack|recursion/i.test(String(err && err.message));
    const memory = /memory|Cannot enlarge|alloc/i.test(String(err && err.message));
    self.postMessage({ id, error: { code: stack ? 'stack' : memory ? 'memory' : 'failed', text: String(err && err.message || err).slice(0, 500), log } });
    self.close(); // not trusted after an exception inside the module
  }
};
