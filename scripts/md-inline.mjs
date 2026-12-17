// The inline part of the build's tiny markdown: **bold**, *emphasis*, `code`, [text](url), {ko:text}.
// Its own module so a Node test can run it on every article without building the site (tests/md-inline.test.mjs).
//
// Code spans are taken out first and put back last, so no other rule reaches inside them (`**x**` and `*.xlsx` in code
// stay as written). *x* was not read before 2026-12-17: 51 places on 12 English pages showed the stars
// (*Notes: Markdown (.md)*). Emphasis takes a star that follows the line's start, a space or an opening mark, then
// text that does not start or end with a space and holds no star, then a star not followed by a letter, a digit or a
// star: a product (a * b) and a pattern (*.xlsx or *.csv) stay as written. An escaped star (L\*a\*b\*) is shown as a plain star.
export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const EM = /(^|[\s(\[>"'“‘—–-])\*(?![\s*])([^*]*?[^\s*\\])\*(?![\p{L}\p{N}*])/gu;

export function inline(s) {
  const codes = [];
  const t = esc(s).replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`).replace(/\\\*/g, '\u0001')
    .replace(/\{ko:([^{}]+)\}/g, '<span lang="ko">$1</span>').replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(EM, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, x, u) => `<a href="${u}">${x}</a>`);
  return t.replace(/\u0001/g, '*').replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[+i]}</code>`);
}
