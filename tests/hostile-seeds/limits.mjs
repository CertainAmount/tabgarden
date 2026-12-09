// Shared by the `over` declarations of the hostile seeds (tests/hostile.mjs: inputs over each limit of a reader).
// A change here runs the e2e sections of every tool whose seed file imports it (tests/scope.mjs).
import fs from 'node:fs';

const TOOLS_MJS = new URL('../../tools.mjs', import.meta.url);
const PAGE = (id) => new URL(`../../src/tools/${id}.js`, import.meta.url);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');

// The sentence a tool's page shows for a refusal code: the page script src/tools/<id>.js must map the code to a string
// key (written there as `'<code>': '<key>'`, `<code>: '<key>'` or `<code>: T.<key>`), and the key must be a string of the tool (tools.mjs
// strings.en, else UI.en); vars fill its {placeholders} ({file} is a.file; numbers written as the page writes them).
// null when the page maps no key to that code.
export async function pageSays(id, code, vars = {}) {
  const page = fs.readFileSync(PAGE(id), 'utf8');
  const m = new RegExp(`(?:'${esc(code)}'|(?<![\\w-])${esc(code)}(?![\\w-]))\\s*:\\s*(?:'([A-Za-z0-9]+)'|T\\.([A-Za-z0-9]+)\\b)`).exec(page);
  if (!m) return null;
  return toolString(id, m[1] || m[2], vars);
}
// a string of the tool by key, its {placeholders} filled from vars
export async function toolString(id, key, vars = {}) {
  const { TOOLS, UI } = await import(TOOLS_MJS.href), entry = TOOLS.find((t) => t.id === id);
  const s = ((entry && entry.strings && entry.strings.en) || {})[key] ?? UI.en[key];
  if (typeof s !== 'string') return null;
  const all = { file: 'a.file', ...vars };
  return s.replace(/\{([a-z]+)\}/gi, (x, k) => (k in all ? (typeof all[k] === 'number' ? all[k].toLocaleString('en-US') : String(all[k])) : x));
}
