// Dates of a page's lines in tools.mjs: the newest commit that changed what those lines say, leaving out commits
// that certainly changed only JavaScript comments there (a comment is never shown on a page, so a comment-only
// commit is not an update of the page). Used by build.mjs and tests/e2e.cjs (linesDate); tested by
// tests/line-dates.test.mjs.
//
// The rule leans one way: when a commit cannot be read with certainty, it counts as a change, so a page can come out
// newer than needed, never older than its last real change. A commit is left out only when all of these hold:
// - its patch lines (removed, added and unchanged lines of the range) have no backtick, no "/*" or "*/" and no line
//   that ends in a backslash: these start or end text that runs on over several lines (template strings, block
//   comments, continued strings), which a line-by-line reader would take for code or comments;
// - every line of the file from line 1 to the end of the range, before and after the commit, can be read on its
//   own (codeOf below is not null): each such line then starts outside any string or comment, so the "//" the
//   reader finds really starts a comment;
// - with comments, trailing spaces and blank lines taken out, the removed and the added lines are the same.
// A commit with no patch lines (git log -L shows a merge that took the lines unchanged from a parent) changes
// nothing in the range. When no commit is left, linesDate falls back to the newest commit of the lines.

// The code of one line without a trailing "//" comment and trailing spaces, read as if the line started outside any
// string or comment; null when this simple reader is not sure: a backtick, a "/" that does not start a "//" comment
// (a block comment, a regular expression or a division: a regular expression can hold "//" or a quote), a string
// that is not closed on the line (or continued with a backslash), or a line break JavaScript sees and git does not
// (a carriage return inside the line, U+2028, U+2029: a "//" comment ends there).
export function codeOf(line) {
  if (line.endsWith('\r')) line = line.slice(0, -1);
  if (/[\r\u2028\u2029]/.test(line)) return null;
  let out = '', q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      out += c;
      if (c === '\\') { if (i + 1 >= line.length) return null; out += line[++i]; continue; }
      if (c === q) q = null;
      continue;
    }
    if (c === '`') return null;
    if (c === "'" || c === '"') { q = c; out += c; continue; }
    if (c === '/') { if (line[i + 1] === '/') break; return null; }
    out += c;
  }
  return q ? null : out.replace(/\s+$/, '');
}

// text that may run on over several lines, anywhere in a line (strings and comments included)
const MULTI = /`|\/\*|\*\/|\\\r?$/;
const codeLines = (lines) => lines.map(codeOf);

// true when the removed and the added lines say the same once comments, trailing spaces and blank lines are taken
// out, and every one of them can be read with certainty (no multi-line text, codeOf not null)
export function commentOnly(removed, added) {
  if ([...removed, ...added].some((l) => MULTI.test(l))) return false;
  const a = codeLines(removed), b = codeLines(added);
  if (a.includes(null) || b.includes(null)) return false;
  const x = a.filter((l) => l.trim() !== ''), y = b.filter((l) => l.trim() !== '');
  return x.length === y.length && x.every((l, i) => l === y[i]);
}

// [{ hash, time, removed, added, context, files: [{ from, to, oldEnd, newEnd }] }] from the output of
// `git log --format=%x00%H %cI --no-color --no-ext-diff --src-prefix=a/ --dst-prefix=b/ -L a,b:file ...`
// (%x00%cI alone also works: then hash is null). oldEnd / newEnd: the last line of the file, before and after the
// commit, that the patch reaches (from the @@ lines).
export function parseLog(out) {
  const commits = [];
  for (const chunk of out.split('\0').slice(1)) {
    const lines = chunk.split('\n');
    const head = lines[0].trim(), m = /^([0-9a-f]{40}) (\S+)$/.exec(head);
    const c = { hash: m ? m[1] : null, time: m ? m[2] : head, removed: [], added: [], context: [], files: [] };
    let body = false, f = null;
    for (const l of lines.slice(1)) {
      if (l.startsWith('diff --git ')) { body = false; f = { from: null, to: null, oldEnd: 0, newEnd: 0 }; c.files.push(f); continue; }
      if (!body && f && l.startsWith('--- ')) { f.from = l === '--- /dev/null' ? '' : l.startsWith('--- a/') ? l.slice(6) : null; continue; }
      if (!body && f && l.startsWith('+++ ')) { f.to = l.startsWith('+++ b/') ? l.slice(6) : null; continue; }
      if (l.startsWith('@@')) {
        body = true;
        const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
        if (!h || !f) { c.unreadable = true; continue; }
        const [a, b, d, e] = [h[1], h[2] ?? '1', h[3], h[4] ?? '1'].map(Number);
        f.oldEnd = Math.max(f.oldEnd, b ? a + b - 1 : a); f.newEnd = Math.max(f.newEnd, e ? d + e - 1 : d);
        continue;
      }
      if (!body) continue;
      if (l.startsWith('-')) c.removed.push(l.slice(1));
      else if (l.startsWith('+')) c.added.push(l.slice(1));
      else if (l.startsWith(' ')) c.context.push(l.slice(1));
    }
    commits.push(c);
  }
  return commits;
}

// every line from line 1 to line `end` of a file text can be read on its own
const prefixReadable = (text, end) => {
  if (typeof text !== 'string') return false;
  const lines = text.split('\n');
  for (let i = 0; i < end && i < lines.length; i++) if (codeOf(lines[i]) === null) return false;
  return true;
};

// was this commit certainly a comment-only change of the range? show(rev, path) = the file's text at a commit, or
// null when git cannot give it
function skippable(c, show) {
  if (!c.removed.length && !c.added.length) return true;
  if (c.unreadable || !c.hash || !show || !c.files.length) return false;
  if (c.context.some((l) => MULTI.test(l)) || !commentOnly(c.removed, c.added)) return false;
  for (const f of c.files) {
    if (f.from === null || f.to === null) return false;
    if (f.from !== '' && !prefixReadable(show(c.hash + '^', f.from), f.oldEnd)) return false;
    if (!prefixReadable(show(c.hash, f.to), f.newEnd)) return false;
  }
  return true;
}

// the time (%cI) of the newest commit in the log that is not certainly comment-only, or null
export function lastContentChange(out, show) {
  const hit = parseLog(out).find((c) => !skippable(c, show));
  return hit ? hit.time : null;
}

// The date of lines of a file as build.mjs uses it. git(args) runs git in the file's folder and returns its output;
// ranges: [[a, b], ...] (1-based, inclusive, at HEAD). skipComments: leave out comment-only commits (build.mjs does
// so for scripts only: in Markdown "//" is part of a link). Returns a %cI time or undefined.
export function linesDate(git, file, ranges, { skipComments = /\.m?js$/.test(file) } = {}) {
  const L = ranges.flatMap(([a, b]) => ['-L', `${a},${b}:${file}`]);
  const newest = () => git(['log', '--format=%cI', '-s', ...L]).split('\n').find((l) => l.trim());
  if (!skipComments) return newest();
  const cache = new Map();
  const show = (rev, p) => {
    const k = rev + ':' + p;
    if (!cache.has(k)) { let t = null; try { t = git(['show', `${rev}:${p}`]); } catch { t = null; } cache.set(k, t); }
    return cache.get(k);
  };
  return lastContentChange(git(['log', '--format=%x00%H %cI', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', ...L]), show) || newest();
}
