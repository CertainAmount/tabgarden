// Writes THIRD-PARTY.txt: the copyright and license notices of the third-party Rust crates compiled into
// png-same.wasm and png-fewer.wasm (published by build.mjs as /vendor/LICENSE-png-crates.txt).
//   node licenses.mjs          write THIRD-PARTY.txt (needs cargo and the crates in the cargo registry)
//   node licenses.mjs --check  exit 1 if THIRD-PARTY.txt differs from what would be written
// Which crates: `cargo tree -e normal,no-proc-macro --target wasm32-unknown-unknown` for each module (the same
// graph build.sh compiles; derive macros and other build-time crates are left out because they are not in the
// modules). The texts come from each crate's own license files in its published source; a crate that ships none
// has its file in licenses/ with the address it was taken from (FROM below). Nothing is written by hand.
// Where a crate offers a choice ("MIT OR Apache-2.0"), the MIT License text is given and the crate is used under it.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'THIRD-PARTY.txt');
// crates whose published source has no license file: the file kept here and where it came from
const FROM = {
  'quantette 0.6.0': { file: 'licenses/quantette-LICENSE-MIT', url: 'https://github.com/IanManske/quantette/blob/066855ad3efb4143c3b901c812f80b9b17f8f303/LICENSE-MIT (the commit the crate was published from, .cargo_vcs_info.json)' },
};

const tree = (features) => execFileSync('cargo', ['tree', '--locked', '--target', 'wasm32-unknown-unknown', '-e', 'normal,no-proc-macro', '--prefix', 'none',
  '--format', '{p}\t{l}\t{r}', ...features], { cwd: HERE, encoding: 'utf8' })
  .split('\n').filter(Boolean).map((l) => l.replace(/ \(\*\)$/, '').split('\t'))
  .map(([p, l, r]) => ({ id: p.replace(/ \(.*\)$/, '').replace(/ v(\S+)$/, ' $1'), license: l, repo: r }))
  .filter((c) => !c.id.startsWith('tabgarden-png '));
const same = tree([]), fewer = tree(['--features', 'lossy']);
const all = new Map();
for (const c of [...same, ...fewer]) all.set(c.id, c);
const inSame = new Set(same.map((c) => c.id));

const registry = path.join(process.env.CARGO_HOME || path.join(process.env.HOME, '.cargo'), 'registry/src');
const crateDir = (id) => {
  const dir = id.replace(' ', '-');
  for (const r of fs.readdirSync(registry)) if (fs.existsSync(path.join(registry, r, dir, 'Cargo.toml'))) return path.join(registry, r, dir);
  throw new Error(`${id}: not in ${registry} (run cargo fetch)`);
};
// a string or an array of strings in the [package] part of a crate's Cargo.toml (as cargo publishes it)
const field = (toml, k) => {
  const m = new RegExp(`^${k}\\s*=\\s*(\\[[^\\]]*\\]|"[^"]*")`, 'm').exec(toml);
  if (!m) return null;
  const strs = [...m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => JSON.parse(`"${x[1]}"`));
  return m[1].startsWith('[') ? strs : strs[0];
};

const blocks = [];
for (const id of [...all.keys()].sort((a, b) => a.localeCompare(b))) {
  const c = all.get(id), dir = crateDir(id), toml = fs.readFileSync(path.join(dir, 'Cargo.toml'), 'utf8');
  const expr = field(toml, 'license') || c.license;
  if (/GPL/.test(expr)) throw new Error(`${id}: ${expr} (GPL licenses are not allowed in the site)`);
  const files = fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying|copyright|notice)/i.test(f)).sort();
  const mit = files.filter((f) => /mit/i.test(f));
  const onlyOne = files.filter((f) => !/apache|zlib|0bsd|mit/i.test(f) && !/^copyright/i.test(f)); // LICENSE.txt, COPYING
  let used, texts;
  if (/\bMIT\b/.test(expr) && / OR /.test(expr)) { used = 'MIT'; texts = mit.length ? mit : onlyOne.filter((f) => /^MIT License|Permission is hereby granted/m.test(fs.readFileSync(path.join(dir, f), 'utf8'))); }
  else { used = expr; texts = [...mit, ...onlyOne].length ? [...mit, ...onlyOne] : files.filter((f) => !/^copyright/i.test(f)); }
  texts = [...texts, ...files.filter((f) => /^(copyright|notice)/i.test(f))]; // project copyright and NOTICE files are kept too
  let body = texts.map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim()).join('\n\n');
  let src = texts.map((f) => `${id.replace(' ', '-')}/${f}`).join(', ');
  if (!texts.length) {
    const kept = FROM[id];
    if (!kept) throw new Error(`${id}: no license file in its source and none kept in licenses/`);
    body = fs.readFileSync(path.join(HERE, kept.file), 'utf8').trim();
    src = kept.url;
  }
  const authors = field(toml, 'authors');
  blocks.push([
    `== ${id} (${inSame.has(id) ? 'both modules' : 'png-fewer.wasm only'})`,
    `License: ${expr}${used !== expr ? ` (used under ${used})` : ''}`,
    `Source: ${field(toml, 'repository') || c.repo || 'crates.io'}`,
    ...(authors && authors.length ? [`Authors (Cargo.toml): ${authors.join(', ')}`] : []),
    `Text from: ${src}`,
    '',
    body,
  ].join('\n'));
}
const text = `Third-party Rust crates compiled into the PNG compression modules of Compress Image
(/assets/png/png-same.wasm "PNG, same pixels" and /assets/png/png-fewer.wasm "PNG, fewer colours").
Each entry gives the crate, its license as declared by the crate, where it comes from and the license text from
its published source. Where a crate offers a choice of licenses, it is used under the MIT License.
The modules' own code (src/png/rust/) is under the MIT License like the rest of the site's code.
Generated by src/png/licenses.mjs from Cargo.lock; ${all.size} crates.

${blocks.join('\n\n\n')}
`;
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('THIRD-PARTY.txt is not up to date: run node src/png/licenses.mjs'); process.exit(1); }
  console.log(`THIRD-PARTY.txt up to date (${all.size} crates)`);
} else {
  fs.writeFileSync(OUT, text);
  console.log(`wrote THIRD-PARTY.txt (${all.size} crates, ${text.length} bytes)`);
}
