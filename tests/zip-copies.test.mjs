#!/usr/bin/env node
// Every file a page puts into "Download all" is still there after unpacking (src/common.js zipNames, used by zipBlob for
// every tool that gives a ZIP): two photos named IMG_0001.jpg went in under one name, and unpacking left the last one.
//   node tests/zip-copies.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const { Zip, ZipPassThrough, unzipSync } = createRequire(import.meta.url)('fflate');
const src = fs.readFileSync(new URL('../src/common.js', import.meta.url), 'utf8');
let n = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
// src/common.js reads the page at its start, so its functions are taken from its text
const take = (head) => { const a = src.indexOf(head); assert.ok(a >= 0, head); return src.slice(a + 7, src.indexOf('\n}\n', a) + 2); };
const { zipNames, zipBlob } = new Function('loadZip', 'ZIP_STEP', `${take('export function zipNames(')}\n${take('export async function zipBlob(')}\nreturn { zipNames, zipBlob };`)(async () => ({ Zip, ZipPassThrough }), 8 << 20);

eq(zipNames(['a.jpg', 'b.jpg']), ['a.jpg', 'b.jpg'], 'different names stay as they are');
eq(zipNames(['a.jpg', 'a.jpg', 'a.jpg']), ['a.jpg', 'a (2).jpg', 'a (3).jpg'], 'the same name gets a number');
eq(zipNames(['IMG_1.JPG', 'img_1.jpg']), ['IMG_1.JPG', 'img_1 (2).jpg'], 'capitals do not tell two files apart on Windows and macOS');
eq(zipNames(['\u00e9.jpg', 'e\u0301.jpg'])[1], 'e\u0301 (2).jpg', 'an accent stored in two ways is one name on macOS');
eq(zipNames(['a.jpg', 'a.jpg', 'a (2).jpg']), ['a.jpg', 'a (3).jpg', 'a (2).jpg'], 'a number that another file already has is not taken');
eq(zipNames(['a (2).jpg', 'a.jpg', 'A.jpg']), ['a (2).jpg', 'a.jpg', 'A (3).jpg'], 'nor when that file comes first');
eq(zipNames(['x/a.txt', 'y/a.txt', 'x/a.txt']), ['x/a.txt', 'y/a.txt', 'x/a (2).txt'], 'folders tell files apart');
eq(zipNames(['v1.2/read', 'v1.2/read', '.env', '.env']), ['v1.2/read', 'v1.2/read (2)', '.env', '.env (2)'], 'a dot of a folder, or a name that starts with one, is no extension');
const many = zipNames(Array.from({ length: 60000 }, () => 'same.pdf'));
eq(new Set(many).size, 60000, '60,000 equal names');

// through the ZIP itself, read back: every file, each with its own bytes
const files = [['IMG_0001.jpg', 'camera one'], ['IMG_0001.jpg', 'camera two'], ['img_0001.JPG', ''], ['other.jpg', 'x'.repeat(1000)]].map(([name, t]) => ({ name, blob: new Blob([t]), t }));
const back = unzipSync(new Uint8Array(await (await zipBlob(files)).arrayBuffer()));
eq(Object.keys(back), ['IMG_0001.jpg', 'IMG_0001 (2).jpg', 'img_0001 (3).JPG', 'other.jpg'], 'the names in the ZIP');
eq(Object.values(back).map((b) => new TextDecoder().decode(b)), files.map((f) => f.t), 'each with the bytes of its own file');

console.log(`zip-copies: ${n} checks passed`);
