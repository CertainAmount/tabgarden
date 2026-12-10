// Readers that cut a function or constant out of a module's text, with no other import: tests/tool-tests.mjs exports
// them (stats-notes, harness), and tests/hostile-seeds/limits.mjs pageCode reads them from here, so a test that runs a
// page's own sentence code (tests/zpl-viewer.mjs, tests/mail-view.mjs) does not take on tool-tests.mjs's scope (it
// names fixtures/public-samples whole: tests/scope.mjs).

// The end of a bracketed block starting at text[at] ('{', '(' or '['): strings, template literals, comments and
// regular expression literals skipped. -1 when it does not close.
export function blockEnd(text, at) {
  const stack = [];
  let prev = '';                                        // last significant character (to tell a regex from a division)
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') { i = text.indexOf('\n', i); if (i < 0) return -1; continue; }
    if (c === '/' && text[i + 1] === '*') { i = text.indexOf('*/', i + 2) + 1; if (i <= 0) return -1; continue; }
    if (c === "'" || c === '"') { for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++; prev = c; continue; }
    if (c === '`') { i = templateEnd(text, i); if (i < 0) return -1; prev = c; continue; }
    if (c === '/' && (!prev || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || /\b(return|typeof|case|in|of)$/.test(text.slice(Math.max(0, i - 8), i).trimEnd()))) {
      let cls = false;                                  // a regular expression literal
      for (i++; i < text.length; i++) { const d = text[i]; if (d === '\\') { i++; continue; } if (d === '[') cls = true; else if (d === ']') cls = false; else if (d === '/' && !cls) break; else if (d === '\n') return -1; }
      prev = '/x'; continue;
    }
    if (c === '{' || c === '(' || c === '[') stack.push(c);
    else if (c === '}' || c === ')' || c === ']') { stack.pop(); if (!stack.length) return i; }
    if (!/\s/.test(c)) prev = c;
  }
  return -1;
}
function templateEnd(text, at) {
  for (let i = at + 1; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === '`') return i;
    if (text[i] === '$' && text[i + 1] === '{') { const e = blockEnd(text, i + 1); if (e < 0) return -1; i = e; }
  }
  return -1;
}
// the text of a function or constant `name` of a module: function name(…) {…}, const name = (…) => …, const name = {…}
export function definitionOf(text, name) {
  const esc = name.replace(/\$/g, '\\$');
  const re = new RegExp(`^(?:export )?(?:async )?function\\*? ${esc}\\s*\\(|^(?:export )?(?:const|let|var) ${esc}\\s*=`, 'm');
  const m = re.exec(text);
  if (!m) return null;
  let i = m.index + m[0].length;
  if (/\($/.test(m[0])) { const p = blockEnd(text, i - 1); if (p < 0) return null; i = text.indexOf('{', p); const e = i < 0 ? -1 : blockEnd(text, i); return e < 0 ? null : text.slice(m.index, e + 1); }
  // a constant: up to the end of its value (the first ; or line end outside brackets)
  let j = i;
  for (; j < text.length; j++) {
    const c = text[j];
    if ('{(['.includes(c)) { j = blockEnd(text, j); if (j < 0) return null; continue; }
    if (c === "'" || c === '"') { for (j++; j < text.length && text[j] !== c; j++) if (text[j] === '\\') j++; continue; }
    if (c === '`') { j = templateEnd(text, j); if (j < 0) return null; continue; }
    if (c === ';' || (c === '\n' && !/[=,(&|?:+]\s*$/.test(text.slice(i, j)))) break;
  }
  return text.slice(m.index, j);
}
