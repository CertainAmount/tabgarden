// Third-party notices: what the site serves vs. what third-party.json declares vs. what the about and terms pages list.
// build.mjs calls check() and licenseFiles(); publish-engine.sh runs `node scripts/notices.mjs export <dir>` to write
// the same files to third_party/ of the public repository. Run `node scripts/notices.mjs check` to see the findings.
//
// What is read by machine (not taken from the declaration):
//   - served packages: the node_modules/<name>/ files and folders build.mjs copies (passed in, or read from build.mjs)
//   - their dependencies in package-lock.json, followed recursively (optionalDependencies are not shipped)
//   - each served file's source map (<file>.map, else the map of the same file without .min): npm packages in it and
//     every source outside the package's own `ownSources`
//   - each served file's license-like text: /*! ... */ and @licstart comments, @license/@preserve tags,
//     "Copyright <year>" lines, "(from X project)" credits, and embedded WebAssembly (base64 "AGFzbQ" data URIs,
//     whose printable strings are searched too)
//   - every file in each copied folder
//   - the site's own files (src/): license-like text in scripts; in each .wasm module its printable strings, and the
//     source paths in them (Cargo crates, the Rust standard library and its crates, C and Rust files), each of which
//     must be accounted for by a component that names that module in "in"
// Each of those must be claimed by a declared component (by package name, a trace string or a file pattern), and
// each declared trace must be found: a library that is declared but no longer in the bundle fails as well.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadDecl(root = SITE, file = 'third-party.json') { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); }

// [source in this folder, published path] pairs from build.mjs's ASSET_FILES / ASSET_DIRS (for the CLI and tests):
// the pairs written out in build.mjs plus the tool scripts it lists from src/tools/
export function servedFromBuild(buildSrc, root = SITE) {
  const files = [], dirs = [];
  for (const m of buildSrc.matchAll(/\['((?:node_modules|src)\/[^']+)', '(\/(?:vendor|assets)\/[^']*)'/g)) (m[2].endsWith('/') ? dirs : files).push([m[1], m[2]]);
  const tools = path.join(root, 'src/tools');
  if (fs.existsSync(tools)) for (const f of fs.readdirSync(tools).filter((x) => x.endsWith('.js')).sort()) files.push([`src/tools/${f}`, `/assets/tools/${f}`]);
  return { files, dirs };
}
// the files a component is served in ("in" is one file or a list)
export const ins = (c) => (c.in == null ? [] : [].concat(c.in));
// Files of a copied folder that the site serves from this repository instead of the npm copy ("replaces" in the
// declaration): dir -> Map(name -> { from, sha256 }). build.mjs serves the folder through dirView, so the hash in the
// manifest, the copy in dist/ and this check all see the same files.
export function overlays(decl) {
  const out = new Map();
  for (const c of decl.components) if (c.replaces) {
    const m = out.get(c.dir) || new Map(); out.set(c.dir, m);
    for (const f of c.replaces.files) m.set(f.name, { from: f.from, sha256: f.sha256, by: c.id });
  }
  return out;
}
// [relative name, file path under root] of every file the site serves from a copied folder, names sorted
export function dirView(root, dir, decl) {
  const over = overlays(decl).get(dir) || new Map();
  const base = path.join(root, dir);
  return fs.readdirSync(base, { recursive: true }).map(String).filter((x) => fs.statSync(path.join(base, x)).isFile())
    .map((f) => { const rel = f.split(path.sep).join('/'); return [rel, over.has(rel) ? over.get(rel).from : `${dir}/${rel}`]; })
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}
// name table of a TrueType / OpenType font: name ID -> string (Windows English, else Mac Roman); null when it is not one
export function fontNames(buf) {
  if (buf.length < 12 || ![0x00010000, 0x4f54544f, 0x74727565].includes(buf.readUInt32BE(0))) return null;
  const n = buf.readUInt16BE(4);
  for (let i = 0; i < n; i++) {
    const at = 12 + 16 * i;
    if (buf.toString('latin1', at, at + 4) !== 'name') continue;
    const off = buf.readUInt32BE(at + 8), count = buf.readUInt16BE(off + 2), strings = off + buf.readUInt16BE(off + 4);
    const out = {};
    for (let k = 0; k < count; k++) {
      const r = off + 6 + 12 * k, pid = buf.readUInt16BE(r), lid = buf.readUInt16BE(r + 4), id = buf.readUInt16BE(r + 6);
      const raw = buf.subarray(strings + buf.readUInt16BE(r + 10), strings + buf.readUInt16BE(r + 10) + buf.readUInt16BE(r + 8));
      if (pid === 3 && lid === 0x409) out[id] = raw.swap16 ? Buffer.from(raw).swap16().toString('utf16le') : '';
      else if (pid === 1 && !(id in out)) out[id] = raw.toString('latin1');
    }
    return out;
  }
  return {};
}
// printable strings (6+ characters) of a binary file
const binStrings = (buf) => [...buf.toString('latin1').matchAll(/[\x20-\x7e]{6,}/g)].map((s) => s[0]);
// source paths in a .wasm module's strings, as keys: cargo:<crate> <version> (a crate from the Cargo registry),
// rust-deps:<crate> <version> (a crate built into the Rust standard library), rustc-library (the standard library
// itself), file:<path> (any other C or Rust source file named), own:<path> (the module's own sources, relative paths
// under rust/ or src/)
export function wasmSources(strings) {
  const keys = new Set();
  for (const s of strings) {
    for (const m of s.matchAll(/\/cargo-registry\/[^/]+\/([A-Za-z0-9_-]+?)-(\d+\.\d+\.\d+[^/]*)\//g)) keys.add(`cargo:${m[1]} ${m[2]}`);
    for (const m of s.matchAll(/\/rust\/deps\/([A-Za-z0-9_-]+?)-(\d+\.\d+\.\d+[^/]*)\//g)) keys.add(`rust-deps:${m[1]} ${m[2]}`);
    if (/\/rustc\/[0-9a-f]{40}\/library\//.test(s)) keys.add('rustc-library');
    for (const m of s.matchAll(/(?:^|[^\w./-])((?:\/|\w)[\w./-]*\.(?:c|cc|cpp|h|rs))\b/g)) {
      const f = m[1];
      if (/\/cargo-registry\/|\/rustc\/[0-9a-f]{40}\/|\/rust\/deps\//.test(f)) continue;
      keys.add(/^(rust|src)\//.test(f) ? `own:${f}` : `file:${f}`);
    }
  }
  return [...keys].sort();
}
const pkgOf = (p) => { const r = p.replace(/^node_modules\//, '').split('/'); return r[0].startsWith('@') ? `${r[0]}/${r[1]}` : r[0]; };

export function lockDeps(roots, lock) {
  const via = new Map(roots.map((r) => [r, null]));
  const queue = [...roots];
  while (queue.length) {
    const n = queue.shift();
    for (const d of Object.keys(lock?.packages?.[`node_modules/${n}`]?.dependencies || {})) if (!via.has(d)) { via.set(d, n); queue.push(d); }
  }
  return [...via].filter(([, from]) => from).map(([name, from]) => ({ name, from }));
}

// printable strings (6+ chars) of every base64 WebAssembly module embedded in a text file
export function embeddedWasm(text) {
  const out = [];
  for (const m of text.matchAll(/["'`]data:application\/(?:octet-stream|wasm);base64,(AGFzbQ[A-Za-z0-9+/=]*)/g)) {
    const bin = Buffer.from(m[1], 'base64').toString('latin1');
    out.push({ at: m.index, strings: [...bin.matchAll(/[\x20-\x7e]{6,}/g)].map((s) => s[0]) });
  }
  const bare = [...text.matchAll(/AGFzbQ/g)].filter((m) => !out.some((w) => m.index > w.at && m.index < w.at + 80)); // not in a data URI
  for (const m of bare) out.push({ at: m.index, strings: [] });
  return out;
}

export function findings(text) {
  const f = [];
  const add = (kind, s) => f.push({ kind, text: s.replace(/\s+/g, ' ').trim() });
  for (const m of text.matchAll(/\/\*![\s\S]*?\*\/|\/\*\*?[\s*]*@licstart[\s\S]*?\*\//g)) add('license comment', m[0]);
  for (const m of text.matchAll(/@(?:license|preserve)\b[^\n]{0,80}/g)) add('license tag', m[0]);
  for (const m of text.matchAll(/Copyright\s+(?:\([cC]\)\s*|©\s*)?\d{4}[^\n"'`*]{0,80}/g)) add('copyright', m[0]);
  for (const m of text.matchAll(/\(from [A-Z][\w .-]{0,40} project\)/g)) add('credit', m[0]);
  for (const w of embeddedWasm(text)) add('embedded wasm', `embedded wasm ${[...new Set(w.strings.flatMap((s) => s.match(/[\w.-]+(?:\/[\w.-]+)+\.(?:c|cc|cpp|h|rs)\b/g) || []))].slice(0, 5).join(' ') || '(no source names)'}`);
  return [...new Map(f.map((x) => [x.kind + '\0' + x.text, x])).values()];
}

function mapFor(root, file) {
  for (const c of [`${file}.map`, file.replace(/\.min\.(m?js)$/, '.$1') + '.map']) if (fs.existsSync(path.join(root, c))) return c;
  return null;
}

function licensePart(root, part) {
  if (part.afmNotices) {
    const dir = path.join(root, part.afmNotices);
    const notes = new Set();
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.compressed.json')).sort()) {
      const j = JSON.parse(zlib.inflateSync(Buffer.from(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), 'base64')).toString('utf8'));
      if (j.Notice) notes.add(`${j.FontName}: ${j.Notice}`);
    }
    if (!notes.size) throw new Error(`${part.afmNotices}: no Notice fields found`);
    return [...notes].join('\n') + '\n';
  }
  const buf = fs.readFileSync(path.join(root, part.from));
  if (part.sha256) { const h = crypto.createHash('sha256').update(buf).digest('hex'); if (h !== part.sha256) throw new Error(`${part.from}: sha256 ${h}, declared ${part.sha256}`); }
  const txt = buf.toString('utf8');
  if (!part.match) return txt;
  const m = new RegExp(part.match, 'm').exec(txt);
  if (!m) throw new Error(`${part.from}: /${part.match}/ not found`);
  return m[0] + '\n';
}

// name -> text of every published license file, plus NOTICES.txt (one index of everything)
export function licenseFiles(root = SITE, decl = loadDecl(root)) {
  const out = {};
  const ver = (c) => c.version || (c.npm && fs.existsSync(path.join(root, 'node_modules', c.npm, 'package.json')) ? JSON.parse(fs.readFileSync(path.join(root, 'node_modules', c.npm, 'package.json'), 'utf8')).version
    : c.dir ? `data in npm ${pkgOf(c.dir)}@${JSON.parse(fs.readFileSync(path.join(root, 'node_modules', pkgOf(c.dir), 'package.json'), 'utf8')).version} ${c.dir.split('/').slice(2).join('/')}/` : '?');
  const index = ['Third-party software and data served by this site, with the license text of each.', ''];
  for (const c of decl.components) {
    const parts = c.license.map((p) => {
      const body = licensePart(root, p);
      const head = p.title ? `${p.title}${p.source ? `\nSource: ${p.source} (retrieved ${p.fetched})` : ''}\n${'-'.repeat(60)}\n` : '';
      return head + body;
    });
    if (out[c.publish]) throw new Error(`publish name used twice: ${c.publish}`);
    out[c.publish] = parts.join(c.license.length > 1 ? '\n\n' : '');
    const where = (f) => f.startsWith('node_modules/') ? f.replace(/^node_modules\//, 'npm ') : f.replace(/^src\/(.*)\/([^/]+)$/, '$2 (built from src/$1)');
    index.push(`${c.name}`, `  version: ${ver(c)}`, `  license: ${c.spdx}`, `  project: ${c.home}`, `  served in: ${c.in ? ins(c).map(where).join(', ') : c.replaces ? `${[...new Set(c.replaces.files.map((f) => path.posix.dirname(f.from)))].join(', ')}/ of this site's code, in place of the same names in ${c.dir.replace(/^node_modules\//, 'npm ')}/` : c.dir ? c.dir.replace(/^node_modules\//, 'npm ') + '/' : 'npm ' + c.npm}`, `  license text: ${c.publish}`, '');
  }
  out['NOTICES.txt'] = index.join('\n');
  return out;
}

// returns a list of problems (empty = notices match what is served)
export function check({ root = SITE, decl = loadDecl(root), served = servedFromBuild(fs.readFileSync(path.join(root, 'build.mjs'), 'utf8')), pages } = {}) {
  const err = [];
  const C = decl.components;
  const ids = new Set();
  for (const c of C) { if (ids.has(c.id)) err.push(`declared twice: ${c.id}`); ids.add(c.id); for (const k of ['id', 'name', 'spdx', 'home', 'license', 'publish']) if (!c[k]) err.push(`${c.id || '?'}: no "${k}"`); }
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const roots = [...new Set([...served.files, ...served.dirs].filter(([s]) => s.startsWith('node_modules/')).map(([s]) => pkgOf(s)))].sort();
  // 1. every served package is declared as a served component
  for (const r of roots) if (!C.some((c) => c.npm === r && !c.in)) err.push(`served from node_modules/${r} but not declared`);
  // 2. every dependency in package-lock.json is declared (bundled into a served file) or listed as not shipped
  for (const d of lockDeps(roots, lock)) if (!C.some((c) => c.npm === d.name) && !(decl.notShipped || []).some((n) => n.npm === d.name)) err.push(`package-lock.json: ${d.name} (dependency of ${d.from}) is not declared`);
  // 3. per served file: source map, license-like text, traces
  for (const [src] of served.files) {
    const owner = src.startsWith('node_modules/') ? C.find((c) => c.npm === pkgOf(src) && !c.in) : null;
    const inside = C.filter((c) => ins(c).includes(src));
    const here = [owner, ...inside].filter(Boolean);
    const wasm = src.endsWith('.wasm');
    const strings = wasm ? binStrings(fs.readFileSync(path.join(root, src))) : null;
    const text = wasm ? strings.join('\n') : fs.readFileSync(path.join(root, src), 'utf8');
    const searchable = text + '\n' + embeddedWasm(text).flatMap((w) => w.strings).join('\n');
    if (wasm) {
      // every source path in the module is the module's own or accounted for by a component served in it; a crate
      // must also be named in that component's license text ("== name version" or "name-version")
      for (const k of wasmSources(strings)) {
        if (k.startsWith('own:')) continue;
        const by = inside.filter((c) => c.wasmSources && new RegExp(c.wasmSources).test(k));
        if (!by.length) { err.push(`${src}: ${k.replace(/^file:/, 'source file ')} is not accounted for by any component declared "in" it`); continue; }
        const crate = /^(?:cargo|rust-deps):(\S+) (\S+)$/.exec(k);
        if (crate) for (const c of by.filter((x) => x.crateHeaders)) {
          let lic = ''; try { lic = c.license.map((p) => licensePart(root, p)).join('\n'); } catch { /* reported by check 5 */ }
          // a heading line of its own: "== name version" (src/png/licenses.mjs) or "name-version" (Rust's COPYRIGHT-library)
          const lines = new Set(lic.split('\n').map((l) => l.trim()));
          if (![...lines].some((l) => l.startsWith(`== ${crate[1]} ${crate[2]}`) && /^== \S+ \S+( \(.*\))?$/.test(l)) && !lines.has(`${crate[1]}-${crate[2]}`)) err.push(`${src}: crate ${crate[1]} ${crate[2]} has no heading in the license text of ${c.id}`);
        }
      }
    }
    for (const c of here) for (const t of c.trace || []) if (!searchable.includes(t)) err.push(`${src}: declared ${c.id} but its trace ${JSON.stringify(t)} is not in the file`);
    for (const f of findings(text)) if (!here.some((c) => (c.trace || []).some((t) => f.text.includes(t) || t.includes(f.text)))) err.push(`${src}: ${f.kind} not claimed by any declared component: ${JSON.stringify(f.text.slice(0, 120))}`);
    const map = mapFor(root, src);
    if (map) {
      const own = owner?.ownSources ? new RegExp(owner.ownSources) : null;
      const seen = new Set();
      for (const s of JSON.parse(fs.readFileSync(path.join(root, map), 'utf8')).sources) {
        const i = s.lastIndexOf('node_modules/');
        const key = i >= 0 ? 'npm:' + pkgOf(s.slice(i)) : s;
        if (seen.has(key)) continue; seen.add(key);
        if (i >= 0) { const n = pkgOf(s.slice(i)); if (!inside.some((c) => c.npm === n)) err.push(`${map}: bundles npm ${n}, not declared with "in": "${src}"`); continue; }
        if (own?.test(s)) continue;
        if (!inside.some((c) => c.mapSources && s.includes(c.mapSources))) err.push(`${map}: source ${s} is not ${pkgOf(src)}'s own and not declared`);
      }
    }
  }
  for (const c of C) for (const f of ins(c)) if (!served.files.some(([s]) => s === f)) err.push(`${c.id}: "in" ${f} is not a served file`);
  // 4. every file in a copied folder is claimed (data by pattern, license files by a declared license part)
  const licFroms = new Set(C.flatMap((c) => c.license.map((p) => p.from).filter(Boolean)));
  // files replaced from this repository: the file is there with the declared sha256, and it replaces a file of the
  // npm copy (never adds one), so the folder keeps the names PDF.js asks for
  for (const [dir, m] of overlays(decl)) for (const [name, o] of m) {
    if (!fs.existsSync(path.join(root, dir, name))) err.push(`${o.by}: replaces ${dir}/${name}, which is not in the npm copy`);
    if (!fs.existsSync(path.join(root, o.from))) { err.push(`${o.by}: replacement ${o.from} is missing`); continue; }
    const h = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, o.from))).digest('hex');
    if (h !== o.sha256) err.push(`${o.by}: replacement ${o.from} has sha256 ${h}, declared ${o.sha256}`);
  }
  for (const [dir] of served.dirs) {
    const owners = C.filter((c) => c.dir === dir);
    if (!owners.length) err.push(`${dir}: copied folder with no declared component`);
    const unclaimed = [];
    for (const [f, src] of dirView(root, dir, decl)) {
      const rel = `${dir}/${f}`;
      if (licFroms.has(rel) || licFroms.has(src)) continue;
      if (/licen[cs]e|copying|notice|copyright|readme/i.test(f)) { err.push(`${rel}: license-like file in a copied folder, not declared`); continue; }
      const own = owners.filter((c) => new RegExp(c.dataFiles).test(path.basename(f)));
      if (!own.length) { unclaimed.push(rel); continue; }
      // a served font says in its name table which version and license it is: it must be what the component declares
      // (pdfjs-dist 4.10.38 shipped Liberation Sans 1.07.4, "Licensed under the Liberation Fonts license", next to an
      // OFL text; this stops the build when such a font is served again)
      const names = /\.(ttf|otf)$/i.test(f) ? fontNames(fs.readFileSync(path.join(root, src))) : null;
      if (names) for (const c of own) {
        if (!c.font) { err.push(`${rel}: a font, but ${c.id} declares no "font" version and license`); continue; }
        if (!(names[5] || '').startsWith(`Version ${c.font.version}`)) err.push(`${rel} (${src}): name table version "${names[5]}", ${c.id} declares ${c.font.version}`);
        if ((names[13] || '').trim() !== c.font.license) err.push(`${rel} (${src}): name table license "${(names[13] || '').slice(0, 80)}", ${c.id} declares "${c.font.license}"`);
      }
    }
    for (const rel of unclaimed.slice(0, 8)) err.push(`${rel}: not claimed by any declared component`);
    if (unclaimed.length > 8) err.push(`${dir}: ${unclaimed.length - 8} more files not claimed by any declared component`);
  }
  for (const c of C) if (c.dir && !served.dirs.some(([d]) => d === c.dir)) err.push(`${c.id}: "dir" ${c.dir} is not a copied folder`);
  // 5. license files can be built
  try { licenseFiles(root, decl); } catch (e) { err.push(`license text: ${e.message}`); }
  // 6. the about and terms pages list exactly the declared components, each with its license file
  for (const [page, file] of Object.entries(decl.notices || {})) {
    const md = pages?.[page] ?? fs.readFileSync(path.join(root, file), 'utf8');
    const items = md.split('\n').filter((l) => /^-\s/.test(l) && l.includes('/vendor/LICENSE-'));
    const linked = new Map(items.flatMap((l) => [...l.matchAll(/\(\/vendor\/(LICENSE-[^)\s]+)\)/g)].map((m) => [m[1], l])));
    for (const c of C) {
      const l = linked.get(c.publish);
      if (!l) err.push(`${file}: no list item links /vendor/${c.publish} (${c.name})`);
      else if (!l.replace(/\]\([^)]*\)/g, ']').includes(c.name.replace(/ \(.*\)$/, ''))) /* the name in the text, not in a link address */ err.push(`${file}: the item linking ${c.publish} does not name ${c.name}`);
    }
    for (const n of linked.keys()) if (!C.some((c) => c.publish === n)) err.push(`${file}: links /vendor/${n}, which is not declared`);
  }
  return err;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, dir] = process.argv.slice(2);
  const problems = check();
  for (const p of problems) console.error('NOTICES ' + p);
  if (problems.length) { console.error(`${problems.length} notice problem(s): fix third-party.json or the about/terms lists`); process.exit(1); }
  if (cmd === 'export') {
    if (!dir) { console.error('usage: node scripts/notices.mjs export <dir>'); process.exit(2); }
    fs.mkdirSync(dir, { recursive: true });
    for (const [n, t] of Object.entries(licenseFiles())) fs.writeFileSync(path.join(dir, n), t);
    console.log(`wrote ${Object.keys(licenseFiles()).length} files to ${dir}`);
  } else if (cmd === 'check' || !cmd) console.log(`notices ok: ${loadDecl().components.length} components`);
  else { console.error('usage: node scripts/notices.mjs [check | export <dir>]'); process.exit(2); }
}
