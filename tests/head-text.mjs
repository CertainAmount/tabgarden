// The head of each English tool and guide page, read from the sources the build reads (2026-12-11):
//   tool:  <title> (tools.mjs title.en, else "name — site"), H1 (name.en), meta description (description.en, else short.en),
//          the first paragraph of content/en/<id>.md and, if the page has one, its "Short answer" paragraph
//   guide: <title> and H1 (the "# " line), meta description and lead (the "description:" line), the "Short answer"
//          paragraph and the first paragraph that is not it
// and the words of a text as the head-terms check compares them (lower case, a light stem so "pages"/"page" and
// "separated"/"separate" meet). Used by tests/head-terms.test.mjs and by the query-word table in improve/data.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// words that carry no meaning of their own in a search for a tool
export const STOP = new Set(('a an the to of in on for from with without and or my your our me i you it its is are be ' +
  'can do does how what which why where when this that these those into as at by not no vs via using use online free ' +
  'file files tool tools way ways best easy quick quickly fast app apps program software site website').split(' '));

export function stem(w) {
  let s = w.toLowerCase().replace(/['’]s$/, '');
  if (s.length > 4 && s.endsWith('ies')) s = s.slice(0, -3) + 'y';
  else if (s.length > 4 && /(ss|x|ch|sh)es$/.test(s)) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
  if (s.length > 3 && s.endsWith('e')) s = s.slice(0, -1);
  return s;
}

// plain words of a markdown or plain text: link targets, code marks and emphasis are not words of the page
export function plain(text) {
  return String(text).replace(/\]\([^)]*\)/g, ']').replace(/[`*_[\]#>|]/g, ' ');
}
export function words(text) {
  return (plain(text).toLowerCase().match(/[\p{L}\p{N}]+(?:['’]\p{L}+)?/gu) || []);
}
export function stems(text) { return new Set(words(text).map(stem)); }

function paragraphs(body) {
  const out = []; let cur = [];
  for (const line of body.split('\n')) {
    if (!line.trim()) { if (cur.length) out.push(cur.join(' ')); cur = []; continue; }
    cur.push(line.trim());
  }
  if (cur.length) out.push(cur.join(' '));
  // prose only: not headings, tables, lists, block quotes, captions or template lines
  return out.filter((p) => !/^(#|\||- |\d+\. |>|Table:|\{\{)/.test(p));
}
const isShort = (p) => /^\*\*Short answer[:.]?\*\*/i.test(p);

export async function pageHeads() {
  const { TOOLS, UI } = await import(pathToFileURL(path.join(SITE, 'tools.mjs')).href);
  const siteName = UI.en.siteName || 'tabgarden';
  const heads = {};
  for (const t of TOOLS) {
    const f = path.join(SITE, 'content', 'en', t.id + '.md');
    if (!fs.existsSync(f)) continue;
    const ps = paragraphs(fs.readFileSync(f, 'utf8'));
    const first = ps.find((p) => !isShort(p)) || '';
    heads[t.id] = { kind: 'tool', title: t.title?.en || `${t.name.en} — ${siteName}`, h1: t.name.en,
      description: t.description?.en || t.short.en, first, short: ps.find(isShort) || '' };
  }
  const gdir = path.join(SITE, 'content', 'en', 'guides');
  for (const f of fs.readdirSync(gdir).filter((x) => x.endsWith('.md')).sort()) {
    const [one, two, ...rest] = fs.readFileSync(path.join(gdir, f), 'utf8').split('\n');
    const title = one.replace(/^#\s*/, '').trim();
    const ps = paragraphs(rest.join('\n'));
    heads['guides/' + f.replace(/\.md$/, '')] = { kind: 'guide', title, h1: title,
      description: ((two || '').match(/^description:\s*(.*)$/) || [, ''])[1].trim(),
      first: ps.find((p) => !isShort(p)) || '', short: ps.find(isShort) || '' };
  }
  return heads;
}
export const FIELDS = ['title', 'h1', 'description', 'first', 'short'];
export const headText = (h) => FIELDS.map((k) => h[k]).join('\n');
