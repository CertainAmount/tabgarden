// The lengths of each English tool page's title and description, read from tools.mjs as build.mjs makes them (title:
// tool.title.en or "<name> — TabGarden"; description: tool.description.en or tool.short.en), against the same bounds
// the e2e site section asserts on the built pages (tests/e2e.cjs: title 40 to 60, description 110 to 155). The e2e
// assertion stays; this runs in checks.sh, before a build, so a long description is found in seconds instead of at
// the end of a site run (2026-12-13: Export Excel Comments' 162 characters were found by the e2e site section).
// Run: node tests/page-meta.test.mjs   (exit 0 = every page holds)
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { TOOLS, UI } = await import(path.join(SITE, 'tools.mjs'));
const SITE_NAME = UI.en.siteName; // as build.mjs (without its SITE_NAME override)

export const BOUNDS = { title: [40, 60], description: [110, 155] };
export const metaOf = (tool, lang = 'en') => ({ title: tool.title?.[lang] || `${tool.name[lang]} — ${SITE_NAME}`, description: tool.description?.[lang] || tool.short[lang] });
export function problems(tools) {
  const out = [];
  for (const t of tools) {
    const m = metaOf(t);
    for (const [k, [lo, hi]] of Object.entries(BOUNDS)) if (!(m[k].length >= lo && m[k].length <= hi)) out.push(`/en/${t.id}/ ${k} length ${m[k].length} (${lo} to ${hi}): ${m[k]}`);
  }
  return out;
}

let n = 0;
// broken on purpose: a description one character over, a title one under; each caught
const one = TOOLS[0];
assert.equal(problems([{ ...one, description: { en: 'x'.repeat(156) } }]).length, 1, 'a description of 156 characters not caught'); n++;
assert.equal(problems([{ ...one, description: undefined, short: { en: 'x'.repeat(109) } }]).length, 1, 'a short line of 109 characters (no description) not caught'); n++;
assert.equal(problems([{ ...one, title: { en: 'x'.repeat(39) } }]).length, 1, 'a title of 39 characters not caught'); n++;
assert.deepEqual(problems([{ ...one, title: { en: 'x'.repeat(60) }, description: { en: 'x'.repeat(110) } }]), [], 'the bounds themselves refused'); n++;
const p = problems(TOOLS);
assert.deepEqual(p, [], 'English tool pages out of bounds:\n' + p.join('\n')); n++;
console.log(`page-meta.test: ${TOOLS.length} English tool pages, title 40 to 60 and description 110 to 155 characters as build.mjs makes them; 4 broken copies caught; ${n} checks`);
