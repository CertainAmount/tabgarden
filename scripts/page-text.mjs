// What a reader (and a search engine) sees of a built page, for scripts/page-dates.mjs (the build's
// dates), tests/page-changes.mjs and tests/shared-sentences.test.mjs.
//   seen(html)  -> { text, mainText, hasMain, title, description, h1, ownTime, listedTimes, h2, mainLines, contentLines }
//     title, description, h1  the <title>, the meta description and the first h1, as text
//     text      <title> + meta description + the visible text of <body>: no script, style, noscript, template or svg,
//               tags taken out, entities decoded, white space made single; the page's own date (the <time> of its
//               "Last updated" line, <p class="meta">) is left out and given apart as ownTime; every other <time> (the
//               dates listed on the sitemap page) is text like any other
//     listedTimes  the datetime of every other <time> in <main>, in order: the text shows days, these hold the seconds
//     mainText  the same of <main> only, without its <aside> lists (related tools, related guides): title,
//               description and the page's own content, what build.mjs dates a page by (menus, the tool index, the
//               footer and the lists of other pages do not move a page's lastmod: its "page dates" comment)
//     hasMain   false when the page has no <main> (then mainText holds title and description only)
//     h2        the h2 headings of <main>, in order (text only)
//     mainLines the lines of <main> split at block tags, as tests/page-checklist.py lines() does (without <aside>)
//     contentLines  the same without the tool's controls (<section class="tool">: file picker, Start, its hint; the
//               words a tool needs to be used, not what the page says about it)
// Plain regular expressions over the HTML build.mjs writes (no DOM): the same reading for the built and the live copy.
const SKIP = /<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi;
const BLOCK = /<\/?(p|li|ul|ol|div|section|article|h[1-6]|tr|td|th|table|details|summary|br|nav|aside|button|label|figure|figcaption|dl|dt|dd|select|option|pre|blockquote|header|footer|main)\b[^>]*>/gi;
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(c) ? String.fromCodePoint(c) : m; }
  return ENT[e.toLowerCase()] ?? m;
});
const flat = (s) => decode(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const OWN_TIME = /(<p class="meta">(?:(?!<\/p>)[\s\S])*?)<time datetime="([^"]*)">[^<]*<\/time>/;

export function seen(html) {
  const title = flat((/<title>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '');
  const desc = decode((/<meta name="description" content="([^"]*)"/i.exec(html) || [])[1] || '');
  let body = ((/<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html) || [])[1] || '').replace(SKIP, ' ');
  let ownTime = null;
  body = body.replace(OWN_TIME, (m, before, dt) => { ownTime = dt; return before; });
  const mainHit = /<main\b[^>]*>([\s\S]*)<\/main>/i.exec(body);
  const main = (mainHit || [])[1] || '';
  const listedTimes = [...main.matchAll(/<time datetime="([^"]*)"/g)].map((m) => m[1]);
  const h2 = [...main.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)].map((m) => flat(m[1]));
  const linesOf = (h) => decode(h.replace(/<aside\b[\s\S]*?<\/aside>/gi, ' ').replace(BLOCK, '\n').replace(/<[^>]*>/g, ' '))
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const mainLines = linesOf(main), contentLines = linesOf(main.replace(/<section class="tool"[^>]*>[\s\S]*?<\/section>/i, ' '));
  const mainText = [title, desc, flat(main.replace(/<aside\b[\s\S]*?<\/aside>/gi, ' ').replace(BLOCK, '\n'))].join('\n');
  const h1 = flat((/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(body) || [])[1] || '');
  return { text: [title, desc, flat(body.replace(BLOCK, '\n'))].join('\n'), mainText, hasMain: !!mainHit, title, description: desc, h1, ownTime, listedTimes, h2, mainLines, contentLines };
}
