// Node tests of scripts/file-types.mjs (what the build makes of tools.mjs FILE_TYPES and what stops it), on this
// checkout's tools.mjs and src/common.js and on edited copies of their text. Run: node tests/file-types.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileTypesJson } from '../scripts/file-types.mjs';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const toolsSource = fs.readFileSync(path.join(SITE, 'tools.mjs'), 'utf8'), commonSource = fs.readFileSync(path.join(SITE, 'src/common.js'), 'utf8');
const { FILE_TYPES, TOOLS } = await import(path.join(SITE, 'tools.mjs'));
let n = 0;
// the value of a FILE_TYPES block written as text (the same text is the source and, evaluated, the value)
const block = (lines) => { const src = toolsSource.replace(/^export const FILE_TYPES = \{\n[\s\S]*?\n\};$/m, `export const FILE_TYPES = {\n${lines.join('\n')}\n};`); const v = Function(`return ({\n${lines.join('\n')}\n});`)(); return { FILE_TYPES: v, toolsSource: src }; };
const run = (over) => fileTypesJson({ FILE_TYPES, TOOLS, toolsSource, commonSource, ...over });
const stops = (what, over, re) => { assert.throws(() => run(over), (e) => re.test(e.message), what); n++; };

// this checkout: every line's types, nothing else
const all = JSON.parse(run({}));
assert.deepEqual(all, Object.assign({}, ...Object.values(FILE_TYPES)), 'all lines together'); n++;
const line = (id) => toolsSource.split('\n').find((l) => l.startsWith(`  '${id}': { `) && toolsSource.indexOf(l) > toolsSource.indexOf('export const FILE_TYPES = {'));
const tiff = line('tiff-to-pdf'), hwp = line('hwp-viewer');
assert.ok(tiff && hwp); n++;
stops('a tool written twice', block([tiff, hwp, "  'tiff-to-pdf': { tifx: 'image/tiff' },"]), /tiff-to-pdf has two lines/);
stops('an extension written twice in a line', block(["  'tiff-to-pdf': { tif: 'image/tiff', tif: 'image/x-tiff' },"]), /\.tif written twice/);
stops('an extension written twice, once quoted', block(["  'tiff-to-pdf': { tif: 'image/tiff', 'tif': 'image/x-tiff' },"]), /\.tif written twice/);
stops('capitals in a type', block(["  'tiff-to-pdf': { tif: 'IMAGE/TIFF' },"]), /has capitals/);
assert.doesNotThrow(() => run(block(["  'excel-to-vcf': { xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12' },"])), 'capitals as the accept list writes them'); n++;
stops('an extension src/common.js names', block(["  'tiff-to-pdf': { pdf: 'application/x-zq' },"]), /\.pdf is named by both src\/common\.js and tiff-to-pdf/);
stops('an extension another line names (both named)', block([hwp, "  'tiff-to-pdf': { hwp: 'application/x-zq' },"]), /\.hwp is named by both hwp-viewer and tiff-to-pdf/);
stops('a quoted key in src/common.js', { ...block(["  'tiff-to-pdf': { '3gp': 'video/3gpp' },"]), commonSource: commonSource.replace(/^const EXT_TYPE = \{ /m, "const EXT_TYPE = { '3gp': 'video/3gpp', ") }, /\.3gp is named by both src\/common\.js/);
stops('an Object name', block(["  'tiff-to-pdf': { constructor: 'image/tiff' },"]), /extension 'constructor'/);
stops('not a type', block(["  'tiff-to-pdf': { tif: 'tiff' },"]), /is not a type/);
stops('a calculator', block(["  'car-depreciation': { zq: 'image/x-zq' },"]), /not a file tool/);
stops('no such tool', block(["  'zq-none': { zq: 'image/x-zq' },"]), /not a file tool/);
stops('a line in another form', block(["  'tiff-to-pdf': {", "    tif: 'image/tiff' },"]), /not in the form/);
stops('src/common.js table in another form', { commonSource: commonSource.replace(/^const EXT_TYPE = \{/m, 'const EXT_TYPE = Object.assign({}, {') }, /no one-line/);
// the picker takes a file by the type its ending stands for (src/common.js mimeOf): an ending in a tool's accept list whose
// type is not in that list is shown in the file dialog and then skipped (.olm in Email File Viewer, 2026-12-23)
const EXT = Function(`return ${/^const EXT_TYPE = (\{.*\});/m.exec(commonSource)[1]}`)();
const skippedEndings = (tools, types) => { const by = { ...EXT, ...Object.assign({}, ...Object.values(types)) }; return tools.filter((t) => t.accept).flatMap((t) => { const list = t.accept.split(','); return list.filter((x) => x[0] === '.' && !list.includes(by[x.slice(1).toLowerCase()])).map((x) => `${t.id} ${x}: ${by[x.slice(1).toLowerCase()] || 'no type'}`); }); };
assert.deepEqual(skippedEndings(TOOLS, FILE_TYPES), [], 'every ending in an accept list is taken by the picker'); n++;
assert.deepEqual(skippedEndings([{ id: 'x', accept: 'application/mbox,.mbox,.olm' }], { x: { mbox: 'application/mbox', olm: 'application/zip' } }), ['x .olm: application/zip'], 'an ending whose type is not in the list is seen'); n++;
console.log(`file types: ${n} cases ok`);
