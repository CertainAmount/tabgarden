// tools.mjs: no key written twice in one object literal. In a string table the later key wins without a word (2026-12-08:
// the XML to Excel limit sentence xeColumns took the place of the word "{n} columns", and the page showed "3 rows, This
// table would have more than {limit} columns"; the Node tests did not see it, only the page's browser test).
// The check reads the source: strings, template strings and line comments are blanked first, then each `key:` at the
// start of a line or after "{" or "," is kept per object (one map per open brace).
// node tests/tool-strings.test.mjs [file]   exit 0 when no key is written twice
import fs from 'fs';
import path from 'path';
import assert from 'assert';
import { fileURLToPath } from 'url';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export function duplicateKeys(text) {
  const out = [], stack = [new Map()];
  text.split('\n').forEach((line, i) => {
    const s = line.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''").replace(/\/\/.*$/, '');
    const re = /([{}])|(?:^|(?<=[,{]))\s*([A-Za-z_$][\w$]*)\s*:(?!:)/g;
    let m;
    while ((m = re.exec(s))) {
      if (m[1] === '{') { stack.push(new Map()); continue; }
      if (m[1] === '}') { if (stack.length > 1) stack.pop(); continue; }
      const top = stack[stack.length - 1];
      if (top.has(m[2])) out.push(`${m[2]}: lines ${top.get(m[2]) + 1} and ${i + 1}`);
      else top.set(m[2], i);
    }
  });
  return out;
}

// the check itself: a key twice is found (on its own lines, on one line, after "{"), the same key in two objects is not
const self = [
  [`const T = {\n  a: 'x',\n  b: 'y',\n  a: 'z',\n};`, ['a: lines 2 and 4']],
  [`const T = { a: 1, b: 2, a: 3 };`, ['a: lines 1 and 1']],
  [`const T = {a: 1,\n a: 2};`, ['a: lines 1 and 2']],
  [`const T = {\n  en: { a: 'x' },\n  ko: { a: 'y' },\n};`, []],
  [`const T = { s: 'a: b, a: c', t: "x: {y: 1}" }; // a: 1, a: 2`, []],
];
for (const [t, want] of self) assert.deepStrictEqual(duplicateKeys(t), want, 'tool-strings self check: ' + JSON.stringify(t));

const file = process.argv[2] || path.join(SITE, 'tools.mjs');
const dups = duplicateKeys(fs.readFileSync(file, 'utf8'));
assert.deepStrictEqual(dups, [], `${path.relative(SITE, file)}: keys written twice in one object (the later one wins): ${dups.join('; ')}`);
console.log(`tool-strings: no key written twice in one object of ${path.relative(SITE, file) || file} (${self.length} self checks)`);
