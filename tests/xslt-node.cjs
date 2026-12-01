// Runs src/xslt-worker.js in Node, as the page's worker runs it: the same file in a context with a worker-like
// `self` (postMessage, importScripts that loads node_modules/xslt-polyfill/dist/xslt-wasm.js, fetch). Used by
// tests/xslt-read.mjs and research/xml-xslt-viewer/measure.cjs. engine().run(job) answers what the page would get:
// { result } or { error }; after an error the worker closes itself and the next run gets a fresh one, as in the page.
const fs = require('fs'), path = require('path'), vm = require('vm');
const SITE = path.join(__dirname, '..');
const WORKER = fs.readFileSync(path.join(SITE, 'src/xslt-worker.js'), 'utf8');
const WASM = path.join(SITE, 'node_modules/xslt-polyfill/dist/xslt-wasm.js');
function fresh() {
  const out = [];
  let closed = false;
  const self = {
    postMessage: (m) => out.push(m), close: () => { closed = true; },
    importScripts: (u) => { if (u !== 'xslt-wasm.js') throw new Error('unexpected script ' + u); vm.runInContext(fs.readFileSync(WASM, 'utf8'), ctx, { filename: WASM }); },
    fetch: async () => { throw new Error('network'); }, // replaced by the worker; a call here would be a request
  };
  const ctx = vm.createContext({ self, console: { ...console }, TextEncoder, TextDecoder, Response, URL, performance, setTimeout, clearTimeout, WebAssembly, Uint8Array, DataView, Promise });
  // the worker's globals are those of a worker: self is the global object
  vm.runInContext('globalThis.self = globalThis; ', ctx);
  Object.assign(ctx, self);
  ctx.self = ctx;
  vm.runInContext(WORKER, ctx, { filename: 'src/xslt-worker.js' });
  return { ctx, out, get closed() { return closed; } };
}
function engine() {
  let w = null, id = 0;
  return {
    async run(job) {
      if (!w || w.closed) w = fresh();
      const my = ++id;
      await w.ctx.onmessage({ data: { id: my, wasm: 'xslt-wasm.js', job } });
      const m = w.out.find((x) => x.id === my);
      return m;
    },
  };
}
module.exports = { engine };
