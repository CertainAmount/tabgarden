#!/usr/bin/env node
// The About page's table "What we wrote ourselves" (build: scripts/own-engines.mjs), checked on its own (2026-12-22):
//   - its rows are the tools of own-engines.json, in that order; each source file a row names is there; given the
//     per-tool records (tests/own-engines.test.mjs, checks.sh), each row's tool is recorded as kind 'engine' there (not
//     read here: e2e runs this file, and a test of e2e that read those records would see every new tool's record)
//   - each row links a tool page that the build wrote (dist/en/<id>/index.html)
//   - each row's counts of result files and rows equal the counts worked out here by another way: git ls-files over
//     research/<id>/*.csv and Python's csv module (records after the header line, blank lines not counted), python3 -I
//   - the counts in the section's text (tools, files, rows) are the sums of the table
//   - each published description a row names as its basis is named in that tool's research/<id>/SOURCES.md or in one
//     of its source files; "For M of them it follows the published descriptions" counts the rows with such a basis;
//     the names given as examples there are bases of rows; each row with basis "none" has its note in the text
//   - "The pages of K of these N tools link their raw data files": K = the rows whose own built page links
//     /research/<id>/ (--dist), or whose article holds {{RESEARCH:<id>}} (the unit test, without a build)
// Not read from the build's code: the counting and the parsing of the page are done here.
//   node tests/own-engines.mjs --dist <dist folder>     exit 0 when the built page holds
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const readOwn = () => JSON.parse(fs.readFileSync(path.join(SITE, 'own-engines.json'), 'utf8'));

// { id: { files, rows, missing, article } } by git and Python's csv module, for the rows given: missing, the basis names
// found neither in research/<id>/SOURCES.md nor in its source files; article, its English article names {{RESEARCH:<id>}}
const PY = `
import csv, json, os, subprocess, sys
out = {}
def read(p):
    try:
        with open(p, encoding='utf-8', errors='replace') as f: return f.read()
    except FileNotFoundError: return ''
for row in json.loads(sys.argv[1]):
    i = row['id']
    where = read(os.path.join('research', i, 'SOURCES.md')) + ''.join(read(s) for s in row.get('sources', []))
    basis = row.get('basis')
    missing = [b for b in basis if b not in where] if isinstance(basis, list) else []
    article = ('{{RESEARCH:%s}}' % i) in read(os.path.join('content', 'en', i + '.md'))
    names = [n for n in subprocess.run(['git', 'ls-files', '-z', '--', 'research/%s/*.csv' % i], capture_output=True, check=True).stdout.decode('utf-8').split('\\0') if n]
    rows = 0
    for n in names:
        with open(n, newline='', encoding='utf-8', errors='replace') as f:
            recs = sum(1 for r in csv.reader(f) if r)
        rows += max(recs - 1, 0)
    out[i] = {'files': len(names), 'rows': rows, 'missing': missing, 'article': article}
print(json.dumps(out))
`;
export function countByPython(ownRows) {
  const r = spawnSync('python3', ['-I', '-c', PY, JSON.stringify(ownRows.map((x) => ({ id: x.id, basis: x.basis, sources: x.sources })))], { cwd: SITE, encoding: 'utf8', maxBuffer: 16 << 20 });
  if (r.status !== 0) throw new Error('python3 count failed: ' + r.stderr.slice(0, 400));
  return JSON.parse(r.stdout);
}

const text = (h) => h.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const num = (s) => Number(String(s).replace(/,/g, ''));

// problems of an About page's html (an empty list: it holds). own: own-engines.json; meta (optional): the tool records;
// pageExists(id): the build wrote /en/<id>/; counts: { id: { files, rows, missing } } worked out on their own;
// linked(id): that tool's own page links its raw data
export function check({ html, own, meta, pageExists, counts, linked, siteDir = SITE }) {
  const bad = [];
  const sec = html.match(/<h2[^>]*>What we wrote ourselves<\/h2>([\s\S]*?)(?=<h2[\s>]|<\/article>|$)/);
  if (!sec) return ['no section "What we wrote ourselves"'];
  const tables = sec[1].match(/<table class="own-engines">[\s\S]*?<\/table>/g) || [];
  if (tables.length !== 1) return [`the section holds ${tables.length} own-engines tables, not 1`];
  const rows = [...tables[0].matchAll(/<tr><th scope="row"><a href="\/en\/([a-z0-9-]+)\/">([\s\S]*?)<\/a><\/th><td>([\s\S]*?)<\/td><td class="n">([\d,]+)<\/td><td class="n">([\d,]+)<\/td><\/tr>/g)]
    .map((m) => ({ id: m[1], name: text(m[2]), wrote: text(m[3]), files: num(m[4]), rows: num(m[5]) }));
  const bodyRows = (tables[0].match(/<tbody>([\s\S]*)<\/tbody>/)?.[1].match(/<tr>/g) || []).length;
  if (bodyRows !== rows.length) bad.push(`${bodyRows} table rows, ${rows.length} of them in the expected form`);
  const listed = (own.rows || []).filter((r) => !meta || meta[r.id]?.kind === 'engine');
  for (const r of own.rows || []) {
    if (meta && meta[r.id]?.kind !== 'engine') bad.push(`own-engines.json: ${r.id} is not kind 'engine' in the tool records`);
    for (const s of r.sources || []) if (!fs.existsSync(path.join(siteDir, s))) bad.push(`own-engines.json: ${r.id} source ${s} is not there`);
    if (!(r.sources || []).length) bad.push(`own-engines.json: ${r.id} names no source`);
  }
  if (rows.length !== listed.length) bad.push(`table rows ${rows.length}, engine tools with a sentence ${listed.length}`);
  const want = listed.map((r) => r.id).join(' '), got = rows.map((r) => r.id).join(' ');
  if (want !== got) bad.push(`table ids [${got}] are not own-engines.json's [${want}]`);
  for (const r of rows) {
    const o = listed.find((x) => x.id === r.id);
    if (o && o.wrote.trim() !== r.wrote) bad.push(`${r.id}: sentence on the page differs from own-engines.json`);
    if (!pageExists(r.id)) bad.push(`${r.id}: links /en/${r.id}/, which the build did not write`);
    const c = counts[r.id];
    if (!c) { bad.push(`${r.id}: not counted`); continue; }
    if (c.files !== r.files || c.rows !== r.rows) bad.push(`${r.id}: page ${r.files} files / ${r.rows} rows, counted here ${c.files} / ${c.rows}`);
    if (!c.files) bad.push(`${r.id}: no committed result file`);
    for (const b of c.missing || []) bad.push(`${r.id}: basis "${b}" is named neither in research/${r.id}/SOURCES.md nor in its source files`);
  }
  const t = text(sec[1]);
  const n = t.match(/For ([\d,]+) of the tools/), fr = t.match(/([\d,]+) CSV files with ([\d,]+) rows/);
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  if (!n || num(n[1]) !== rows.length) bad.push(`text says "For ${n?.[1]} of the tools", the table has ${rows.length} rows`);
  if (!fr || num(fr[1]) !== sum('files') || num(fr[2]) !== sum('rows')) bad.push(`text says ${fr?.[1]} files / ${fr?.[2]} rows, the table sums to ${sum('files')} / ${sum('rows')}`);
  const shown = listed.filter((o) => rows.some((r) => r.id === o.id));
  const withBasis = shown.filter((o) => Array.isArray(o.basis) && o.basis.length), none = shown.filter((o) => o.basis === 'none');
  for (const o of shown) if (!(Array.isArray(o.basis) && o.basis.length) && o.basis !== 'none') bad.push(`own-engines.json: ${o.id} has no basis`);
  const m = t.match(/For ([\d,]+) of them it follows the published descriptions of the formats(?: \(such as ([^)]*)\))?/);
  if (!m || num(m[1]) !== withBasis.length) bad.push(`text says "For ${m?.[1]} of them it follows the published descriptions", rows with a basis: ${withBasis.length}`);
  const names = new Set(withBasis.flatMap((o) => o.basis));
  for (const x of (m?.[2] || '').match(/ECMA-\d+|RFC \d+|ISO(?:\/IEC)? [\d-]+|\[MS-[A-Z]+\]/g) || []) if (!names.has(x)) bad.push(`the example ${x} is the basis of no row`);
  for (const o of none) if (!t.includes(text(o.note || ''))) bad.push(`${o.id}: basis "none" and its note is not in the text`);
  const k = t.match(/The pages of ([\d,]+) of these ([\d,]+) tools link their raw data files/), kWant = rows.filter((r) => linked(r.id)).length;
  if (!k || num(k[1]) !== kWant || num(k[2]) !== rows.length) bad.push(`text says "The pages of ${k?.[1]} of these ${k?.[2]} tools link their raw data", counted here ${kWant} of ${rows.length}`);
  return bad;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--dist');
  if (i < 0 || !process.argv[i + 1]) { console.error('usage: node tests/own-engines.mjs --dist <dist folder>'); process.exit(2); }
  const dist = path.resolve(process.argv[i + 1]);
  const html = fs.readFileSync(path.join(dist, 'en', 'about', 'index.html'), 'utf8');
  const own = readOwn();
  const counts = countByPython(own.rows);
  const pageOf = (id) => { const f = path.join(dist, 'en', id, 'index.html'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
  const linkedIds = own.rows.filter((r) => pageOf(r.id).includes(`href="/research/${r.id}/`)).map((r) => r.id);
  const bad = check({ html, own, counts, linked: (id) => linkedIds.includes(id), pageExists: (id) => fs.existsSync(path.join(dist, 'en', id, 'index.html')) });
  if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
  const tot = Object.values(counts).reduce((a, c) => [a[0] + c.files, a[1] + c.rows], [0, 0]);
  console.log(`own-engines: About table ${own.rows.length} rows = own-engines.json, links to built pages, ${tot[0]} CSV files / ${tot[1]} rows = git + Python csv, section counts = table sums, bases found in each tool's sources, ${own.rows.filter((r) => r.basis !== 'none').length} with a published description, ${linkedIds.length} pages link their raw data (dist)`);
}
