// Local static server that imitates the Cloudflare Pages rules this site depends on:
//  - `_redirects` (exact "from to status" lines),
//  - directory index (`/x/` -> `/x/index.html`, `/x` -> 308 `/x/` when that index exists),
//  - `_headers`: only blocks for path patterns ("/*" style, one splat); host blocks (https://…) are skipped. As Pages
//    documents (developers.cloudflare.com/pages/configuration/headers/): matching rules apply in file order, a header
//    set by two rules gets both values joined with ", ", and "! Name" removes what earlier rules set,
//  - unknown paths: `404.html` with status 404 if it exists, otherwise the root index.html with 200
//    (Pages' SPA fallback, which is what production did before 404.html existed).
// Usage: node tests/serve.cjs [port] [distDir]     or require('./serve.cjs').serve(dist, port, { keepAlive: false })
// keepAlive: false answers every request with "Connection: close". A test that runs synchronous work (spawnSync builds,
// git) in the same process as this server needs it: while the event loop is blocked longer than the keep-alive idle limit
// (Node 5 s), the server's idle timer and the client's next request become due together; the server closes the pooled
// socket the client has just written to and the client gets ECONNRESET ("fetch failed"). Without idle sockets there is no race.
const http = require('http'), fs = require('fs'), path = require('path');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.bcmap': 'application/octet-stream', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.wasm': 'application/wasm' };

function serve(dist, port = 0, { keepAlive = true } = {}) {
  const redirects = new Map();
  const rf = path.join(dist, '_redirects');
  if (fs.existsSync(rf)) for (const line of fs.readFileSync(rf, 'utf8').split('\n')) { const [from, to, st] = line.trim().split(/\s+/); if (from && to && !from.startsWith('#')) redirects.set(from, [to, Number(st) || 302]); }
  const headerRules = [];
  const hf = path.join(dist, '_headers');
  if (fs.existsSync(hf)) {
    let cur = null;
    for (const line of fs.readFileSync(hf, 'utf8').split('\n')) {
      if (!line.trim() || line.trim().startsWith('#')) continue;
      if (!/^\s/.test(line)) { cur = line.startsWith('/') ? { re: new RegExp('^' + line.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace('*', '.*') + '$'), ops: [] } : null; if (cur) headerRules.push(cur); continue; }
      const d = line.trim().match(/^!\s*(\S+)$/); if (cur && d) { cur.ops.push([d[1].toLowerCase()]); continue; }
      const m = line.trim().match(/^([^:]+):\s*(.*)$/); if (cur && m) cur.ops.push([m[1].toLowerCase(), m[2]]);
    }
  }
  const extra = (p) => { const h = {}; for (const r of headerRules) if (r.re.test(p)) for (const [k, v] of r.ops) { if (v === undefined) delete h[k]; else h[k] = k in h ? h[k] + ', ' + v : v; } return h; };
  const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  let reqPath = '/';
  const send = (r, status, file) => { r.writeHead(status, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', ...extra(reqPath) }); /* a Content-Type in _headers wins, as on Pages */ r.end(fs.readFileSync(file)); };
  return new Promise((res) => {
    const s = http.createServer((q, r) => {
      if (!keepAlive) r.shouldKeepAlive = false; /* sends Connection: close and closes the socket after the response */
      const pathname = decodeURIComponent(q.url.split('?')[0]);
      reqPath = pathname;
      if (redirects.has(pathname)) { const [to, st] = redirects.get(pathname); r.writeHead(st, { location: to }); r.end(); return; }
      const p = path.join(dist, pathname);
      if (!p.startsWith(dist)) { r.writeHead(400); r.end(); return; }
      if (pathname.endsWith('/') && isFile(path.join(p, 'index.html'))) return send(r, 200, path.join(p, 'index.html'));
      if (!pathname.endsWith('/') && isFile(p) && !pathname.startsWith('/_')) return send(r, 200, p);
      if (!pathname.endsWith('/') && isFile(path.join(p, 'index.html'))) { r.writeHead(308, { location: pathname + '/' }); r.end(); return; }
      if (isFile(path.join(dist, '404.html'))) return send(r, 404, path.join(dist, '404.html'));
      return send(r, 200, path.join(dist, 'index.html'));
    }).listen(port, '127.0.0.1', () => res(s));
  });
}
module.exports = { serve };
if (require.main === module) {
  const port = Number(process.argv[2] || 8090);
  const dist = path.resolve(process.argv[3] || path.join(__dirname, '..', 'dist'));
  serve(dist, port).then(() => console.log(`serving ${dist} on http://127.0.0.1:${port}`));
}
