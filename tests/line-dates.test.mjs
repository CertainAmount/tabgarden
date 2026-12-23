// Tests scripts/line-dates.mjs: a commit that certainly changes only comments in a page's lines does not move the
// page's date; any other change does, and a commit the reader is unsure about counts as a change, so a date can come
// out later than the real last change but never earlier. Each case builds a small git history in a temp folder (no
// network): commit k is dated 2026-01-0k, and the case names the commit whose date is right ("want") and, when the
// careful rule gives a later one on purpose, the commit it gives ("got"). Usage: node tests/line-dates.test.mjs
// (exit code 0 = passed)
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as M from '../scripts/line-dates.mjs';

let n = 0, failed = 0;
const t = (name, fn) => { try { fn(); n++; console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + ': ' + e.message.split('\n')[0]); } };
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'line-dates-'));

// a history of tools.mjs texts in a new repository; returns the git runner of that folder
function repo(name, versions) {
  const dir = path.join(tmp, String(++repo.k)); fs.mkdirSync(dir);
  const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  git(['init', '-q']);
  versions.forEach((v, i) => {
    fs.writeFileSync(path.join(dir, 'tools.mjs'), v); git(['add', 'tools.mjs']);
    const d = `2026-01-0${i + 1}T00:00:00+00:00`;
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'c' + (i + 1), '--allow-empty'], { cwd: dir, env: { ...env, GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d } });
  });
  return git;
}
repo.k = 0;
// the date the build gives these lines (the build's own entry point when the module has it)
function dateOf(git, ranges) {
  if (M.linesDate) return M.linesDate(git, 'tools.mjs', ranges);
  const L = ranges.flatMap(([a, b]) => ['-L', `${a},${b}:tools.mjs`]);
  return M.lastContentChange(git(['log', '--format=%x00%cI', '--no-color', '--no-ext-diff', ...L])) || git(['log', '--format=%cI', '-s', ...L]).trim().split('\n')[0];
}
const kOf = (d) => { const m = /^2026-01-0(\d)T/.exec(d || ''); return m ? +m[1] : null; };

// [name, versions, range at HEAD, want (right commit), got (what the careful rule gives, when later than want)]
const pre = 'export const T = {\n', post = '};\n', L = (s) => pre + s + post;
const cases = [
  // text in strings that run on over several lines
  ['url in a quoted string', [L("  a: 'x',\n  hint: 'Open https://a.example/x now',\n"), L("  a: 'x',\n  hint: 'Open https://b.example/x now',\n")], [2, 3], 2],
  ['url in a double-quoted string with an apostrophe', [L('  a: "it\'s https://a.example",\n'), L('  a: "it\'s https://b.example",\n')], [2, 2], 2],
  ['url in the middle line of a 3-line template string', [L('  a: `first\n see https://a.example here\n last`,\n'), L('  a: `first\n see https://b.example here\n last`,\n')], [2, 4], 2],
  ['urls on 2 middle lines of a template string', [L('  a: `first\n https://a.example/1\n https://a.example/2\n last`,\n'), L('  a: `first\n https://b.example/1\n https://b.example/2\n last`,\n')], [2, 5], 2],
  ['text after // in the middle of a template string', [L('  a: `first\n tail // old text\n last`,\n'), L('  a: `first\n tail // new text\n last`,\n')], [2, 4], 2],
  ['url in a quoted string continued with a backslash', [L("  a: 'first \\\n https://a.example',\n"), L("  a: 'first \\\n https://b.example',\n")], [2, 3], 2],
  ['template string opened above the range, // text inside it', [L('  a: `first\n  x\n  last`,\n'), L('  a: `first\n  x // one\n  last`,\n'), L('  a: `first\n  x // two\n  last`,\n')], [3, 3], 3],
  ['backslash-continued string opened above the range, // text inside it', [L("  a: 'first \\\n  x \\\n  end',\n"), L("  a: 'first \\\n  x // one \\\n  end',\n"), L("  a: 'first \\\n  x // two \\\n  end',\n")], [3, 3], 3],
  // code and a comment on one line
  ['value changed, comment kept', [L("  a: 'x', // note\n"), L("  a: 'y', // note\n")], [2, 2], 2],
  ['value and comment changed', [L("  a: 'x', // note\n"), L("  a: 'y', // other\n")], [2, 2], 2],
  ['string with // and a comment, comment changed', [L("  a: 'x // y', // one\n"), L("  a: 'x // y', // two\n")], [2, 2], 1],
  ['string with // and a comment, string changed', [L("  a: 'x // y', // one\n"), L("  a: 'x // z', // one\n")], [2, 2], 2],
  // block comments: never read, always a change
  ['comment-only edit in a 2-line block comment', [L("  /* one\n     two */\n  a: 'x',\n"), L("  /* one\n     three */\n  a: 'x',\n")], [2, 4], 1, 2],
  ['code after a one-line block comment', [L("  a: 'x', /* c */ b: 'p',\n"), L("  a: 'x', /* c */ b: 'q',\n")], [2, 2], 2],
  ['block comment start hides code', [L("  a: 'x',\n  b: 'y',\n"), L("  a: 'x',\n  /* b: 'y',\n  */\n")], [2, 3], 2],
  ['block comment removed, code shown again', [L("  a: 'x',\n  /* b: 'y',\n  */\n"), L("  a: 'x',\n  b: 'y',\n")], [2, 3], 2],
  ['line commented out with //', [L("  a: 'x',\n  b: 'y',\n"), L("  a: 'x',\n  // b: 'y',\n")], [2, 3], 2],
  ['edit inside a block comment holding code-like text', [L("  /*\n   b: 'y',\n  */\n  a: 'x',\n"), L("  /*\n   b: 'z',\n  */\n  a: 'x',\n")], [2, 5], 1, 2],
  ['code after */ on the end line of a block comment', [L("  /* start\n   end */ a: 'x',\n"), L("  /* start\n   end */ a: 'y',\n")], [2, 3], 2],
  ['block comment opened above the range, comment edit inside', [L("  /* note\n  a: 'x', // one\n  */\n"), L("  /* note\n  a: 'x', // two\n  */\n")], [3, 3], 1, 2],
  ['/* inside a string, only the comment after it changed', [L("  a: 'see /* x', // one\n"), L("  a: 'see /* x', // two\n")], [2, 2], 1, 2],
  ['/* inside a string, value changed', [L("  a: 'see /* x',\n  b: 'p',\n"), L("  a: 'see /* y',\n  b: 'p',\n")], [2, 3], 2],
  ['/* in one string, */ in a later string', [L("  a: 'x /* y', b: 'one */',\n"), L("  a: 'x /* y', b: 'two */',\n")], [2, 2], 2],
  // comments taken away
  ['comment removed and value changed', [L("  a: 'x1', // note\n"), L("  a: 'x2',\n")], [2, 2], 2],
  ['comment line removed and the next value changed', [L("  // note\n  a: 'x',\n"), L("  a: 'y',\n")], [2, 3], 2],
  ['comment removed only', [L("  a: 'x1', // note\n"), L("  a: 'x1',\n")], [2, 2], 1],
  ['comment moved to its own line', [L("  a: 'x1', // note\n"), L("  // note\n  a: 'x1',\n")], [2, 3], 1],
  // "/" in code: a regular expression or a division, never read
  ['value after a division', [L('  a: 10 / 2, // c\n'), L('  a: 10 / 5, // c\n')], [2, 2], 2],
  ['comment after a division', [L('  a: 10 / 2, // c\n'), L('  a: 10 / 2, // d\n')], [2, 2], 1, 2],
  ['regular expression with a quote', [L("  a: /'/.test(x) ? \"p\" : \"q\",\n"), L("  a: /'/.test(x) ? \"p\" : \"r\",\n")], [2, 2], 2],
  ['value after a regular expression holding //', [L("  a: x.replace(/https?:\\/\\//, 'p'),\n"), L("  a: x.replace(/https?:\\/\\//, 'q'),\n")], [2, 2], 2],
  ['value after a regular expression', [L("  a: 'p'.split(/,/g).join('1'),\n"), L("  a: 'p'.split(/,/g).join('2'),\n")], [2, 2], 2],
  ['regular expression above the range, comment edit in it', [L("  re: /x/,\n  a: 'x', // one\n"), L("  re: /x/,\n  a: 'x', // two\n")], [3, 3], 1, 2],
  ['regular expression below the range, comment edit in it', [L("  a: 'x', // one\n  re: /x/,\n"), L("  a: 'x', // two\n  re: /x/,\n")], [2, 2], 1],
  // spaces, quotes, escapes
  ['trailing spaces only', [L("  a: 'x',\n"), L("  a: 'x',   \n")], [2, 2], 1],
  ['quote kind only', [L("  a: 'x',\n"), L('  a: "x",\n')], [2, 2], 2],
  ['indent only', [L("  a: 'x',\n"), L("    a: 'x',\n")], [2, 2], 2],
  ['space inside a string', [L("  a: 'x y',\n"), L("  a: 'x  y',\n")], [2, 2], 2],
  ['trailing space inside a string', [L("  a: 'x ',\n"), L("  a: 'x  ',\n")], [2, 2], 2],
  ['// inside a string, a later value changed', [L("  a: 'http://x', b: 'one',\n"), L("  a: 'http://x', b: 'two',\n")], [2, 2], 2],
  ['escaped quote, then // in the string', [L("  a: 'it\\'s // one',\n"), L("  a: 'it\\'s // two',\n")], [2, 2], 2],
  ['backtick inside a quoted string, then //', [L("  a: 'x`y // one',\n"), L("  a: 'x`y // two',\n")], [2, 2], 2],
  ['Korean text with a url', [L("  a: '주소 https://a.kr 입니다',\n"), L("  a: '주소 https://b.kr 입니다',\n")], [2, 2], 2],
  ['curly quotes and // inside a string', [L("  a: 'it’s “fine” // here',\n"), L("  a: 'it’s “fine” // there',\n")], [2, 2], 2],
  ['curly quotes in a comment', [L("  a: 'x', // ‘one’\n"), L("  a: 'x', // ‘two’\n")], [2, 2], 1],
  ['tabs: comment changed', [L("\ta: 'x',\t// one\n"), L("\ta: 'x',\t// two\n")], [2, 2], 1],
  ['tabs: tab inside a string', [L("\ta: 'x\ty',\n"), L("\ta: 'x\t\ty',\n")], [2, 2], 2],
  // line ends
  ['CRLF: comment changed', ["export const T = {\r\n  a: 'x', // one\r\n};\r\n", "export const T = {\r\n  a: 'x', // two\r\n};\r\n"], [2, 2], 1],
  ['CRLF: value changed', ["export const T = {\r\n  a: 'x', // one\r\n};\r\n", "export const T = {\r\n  a: 'y', // one\r\n};\r\n"], [2, 2], 2],
  ['CRLF: backslash-continued string', ["export const T = {\r\n  a: 'first \\\r\n  // one',\r\n};\r\n", "export const T = {\r\n  a: 'first \\\r\n  // two',\r\n};\r\n"], [3, 3], 2],
  ['carriage return inside a comment line ends the comment', [L("  a: 'x', // c\r b: 'p',\n"), L("  a: 'x', // c\r b: 'q',\n")], [2, 2], 2],
  ['U+2028 inside a comment line ends the comment', [L("  a: 'x', // c\u2028 b: 'p',\n"), L("  a: 'x', // c\u2028 b: 'q',\n")], [2, 2], 2],
  // moves
  ['two fields swapped', [L("  a: 'x',\n  b: 'y',\n  c: 'z',\n"), L("  b: 'y',\n  a: 'x',\n  c: 'z',\n")], [2, 4], 2],
  ['line moved far down', [L("  a: 'x',\n  p: 1,\n  q: 2,\n  r: 3,\n  s: 4,\n  t: 5,\n  b: 'y',\n"), L("  p: 1,\n  q: 2,\n  r: 3,\n  s: 4,\n  t: 5,\n  b: 'y',\n  a: 'x',\n")], [2, 8], 2],
  ['line repeated', [L("  a: 'x',\n"), L("  a: 'x',\n  a: 'x',\n")], [2, 3], 2],
  // a range of comment lines only: no commit counts, so the newest commit of the lines is used
  ['range of comment lines only', [L('  // one\n'), L('  // two\n')], [2, 2], 2],
];
for (const [name, versions, range, want, got = want] of cases) {
  t(`${name}: c${want}${got !== want ? ` (careful rule: c${got})` : ''}`, () => {
    const k = kOf(dateOf(repo(name, versions), [range]));
    assert.ok(k !== null && k >= want, `EARLY: got c${k}, the last real change is c${want}`);
    assert.equal(k, got, `got c${k}, expected c${got}`);
  });
}

// a commit in another block, and several commits in a row, on one history
t('history: comment edits skipped, other blocks ignored, a value change counts', () => {
  const v1 = "export const T = [\n  {\n    id: 'a',\n    name: 'A', // first note\n  },\n  {\n    id: 'b',\n    name: 'B',\n  },\n];\n";
  const g = repo('history', [v1, v1.replace('// first note', '// second note'), v1.replace("    name: 'A', // first note\n", "    // a note on its own line\n    name: 'A',\n"),
    v1.replace("    // first note", '').replace("name: 'B',", "name: 'B2',")]);
  assert.equal(kOf(dateOf(g, [[3, 4]])), 1);
  const g2 = repo('history2', [v1, v1.replace('// first note', '// second note'), v1.replace("name: 'A'", "name: 'A2'")]);
  assert.equal(kOf(dateOf(g2, [[3, 4]])), 3);
});
t('codeOf', () => {
  assert.equal(M.codeOf("    measured: 'x', // a note (somewhere/else)"), "    measured: 'x',");
  assert.equal(M.codeOf("    url: 'https://example.com/a', // note"), "    url: 'https://example.com/a',");
  assert.equal(M.codeOf('    a: "it\'s // not a comment",'), '    a: "it\'s // not a comment",');
  assert.equal(M.codeOf("    a: 'don\\'t', // c"), "    a: 'don\\'t',");
  assert.equal(M.codeOf("    a: 'x', // c\r"), "    a: 'x',");
  assert.equal(M.codeOf('    // whole line with `code` and /* this */'), '');
  for (const l of ["    a: 'open", '    a: `t`, // c', '    a: 1, /* open', "    a: 'x' /* c */, b: 1", '    a: 10 / 2,', "    a: /x/,", "    a: 'x \\", "    a: 1, // c\r b: 2", '    a: 1, // c\u2028 b: 2'])
    assert.equal(M.codeOf(l), null, l);
});
t('commentOnly', () => {
  assert.equal(M.commentOnly(["  a: 'x', // one"], ["  a: 'x', // two"]), true);
  assert.equal(M.commentOnly(['  // old note', "  a: 'x',"], ["  a: 'x',"]), true);
  assert.equal(M.commentOnly(["  a: 'x', // c"], ["  a: 'y', // c"]), false);
  assert.equal(M.commentOnly([], ["  a: 'x',"]), false);
  assert.equal(M.commentOnly(['  a: `x`, // one'], ['  a: `x`, // two']), false);
  assert.equal(M.commentOnly(["  a: 'x', // see /* one"], ["  a: 'x', // see /* two"]), false);
});
t('a log without commit hashes: a comment-only commit cannot be checked against the file, so it counts', () => {
  const g = repo('nohash', [L("  a: 'x', // one\n"), L("  a: 'x', // two\n")]);
  assert.equal(kOf(M.lastContentChange(g(['log', '--format=%x00%cI', '--no-color', '--no-ext-diff', '-L', '2,2:tools.mjs']))), 2);
  assert.equal(kOf(M.lastContentChange(g(['log', '--format=%x00%H %cI', '--no-color', '--no-ext-diff', '-L', '2,2:tools.mjs']), () => null)), 2);
});
// Keys a page does not show (linesDate hidden, build.mjs TOOL_LINES and GROUPS_LINES): a commit that changed only a
// tool's menu group, uses list or search flag, or only a group's near list, leaves the date alone; a visible key on the
// same line, the block's other lines, a block that cannot be evaluated on its own and a range read without hidden all count.
{
  const tl = (id) => (lines) => { const i = lines.findIndex((l) => l.includes(`id: '${id}'`)); if (i < 0) return null; const j = lines.findIndex((l, k) => k > i && l === '  },'); return j < 0 ? null : [i + 1, j]; };
  const TOOL_HIDDEN = { find: tl('a'), open: '({', close: '})', drop: ({ group, uses, search, ...rest }) => rest };
  const gl = (lines) => { const i = lines.findIndex((l) => l === 'export const GROUPS = ['); if (i < 0) return null; const j = lines.findIndex((l, k) => k > i && l === '];'); return j < 0 || j < i + 2 ? null : [i + 2, j]; };
  const GROUPS_HIDDEN = { find: gl, open: '[', close: ']', drop: (gs) => gs.map(({ near, ...g }) => g) };
  // a tools.mjs like the real one: the line with id, group and accept; a uses list built with a one-line template string
  // (the comment rule cannot read such a line), then the block of the next tool
  const tools = ({ group = 'data', accept = '.xls', name = 'A', note = '', uses = "...['zip', 'xml'].map((f) => `src/r/${f}.js`)", extra = '' } = {}) =>
    `export const TOOLS = [\n  {\n    id: 'a', group: '${group}', accept: '${accept}', multiple: true,${note}\n    name: { en: '${name}' },\n    uses: ['src/a.js', ${uses}],${extra}\n  },\n  {\n    id: 'b', group: 'data', accept: '.csv', multiple: false,\n    name: { en: 'B' },\n  },\n];\n`;
  const groups = ({ near = "['excel']", coming = '[]' } = {}) => `export const GROUPS = [\n  { id: 'data', near: ${near}, coming: ${coming} },\n  { id: 'excel', near: ['data'], coming: [] },\n];\n`;
  const rangeAt = (g, fn) => fn(g(['show', 'HEAD:tools.mjs']).split('\n'));
  const hiddenCases = [
    // [name, versions, hidden, want]
    ['tool block: only group changed', [tools(), tools({ group: 'excel' })], TOOL_HIDDEN, 1],
    ['tool block: group changed twice, then back', [tools(), tools({ group: 'excel' }), tools({ group: 'data' })], TOOL_HIDDEN, 1],
    ['tool block: group and a comment changed', [tools(), tools({ group: 'excel', note: ' // menu group split' })], TOOL_HIDDEN, 1],
    ['tool block: group and accept changed on the same line', [tools(), tools({ group: 'excel', accept: '.xls,.xlsx' })], TOOL_HIDDEN, 2],
    ['tool block: group changed, then the name', [tools(), tools({ group: 'excel' }), tools({ group: 'excel', name: 'A2' })], TOOL_HIDDEN, 3],
    ['tool block: name changed, then group', [tools(), tools({ name: 'A2' }), tools({ name: 'A2', group: 'excel' })], TOOL_HIDDEN, 2],
    ['tool block: only the uses list changed (its scripts are dated as files)', [tools(), tools({ uses: "...['zip'].map((f) => `src/r/${f}.js`)" })], TOOL_HIDDEN, 1],
    ['tool block: only accept changed', [tools(), tools({ accept: '.xls,.xlsx' })], TOOL_HIDDEN, 2],
    ['tool block: search: false added on its own line', [tools(), tools({ extra: '\n    search: false, // 2026-12-23' })], TOOL_HIDDEN, 1],
    ['tool block: search: false taken out again', [tools(), tools({ extra: '\n    search: false, // 2026-12-23' }), tools()], TOOL_HIDDEN, 1],
    ['tool block: a key added on its own line', [tools(), tools({ extra: "\n    run: { en: 'Convert' }," })], TOOL_HIDDEN, 2],
    ['tool block: a function in the block changed', [tools({ extra: '\n    check: (x) => x > 1,' }), tools({ extra: '\n    check: (x) => x > 2,' })], TOOL_HIDDEN, 2],
    ['tool block: only group changed, block names a constant defined elsewhere', [tools({ extra: '\n    limit: LIMIT,' }), tools({ group: 'excel', extra: '\n    limit: LIMIT,' })], TOOL_HIDDEN, 2],
    ['tool block: only group changed, read without hidden', [tools(), tools({ group: 'excel' })], null, 2],
    ['tool block: another tool\'s group changed', [tools(), tools().replace("id: 'b', group: 'data'", "id: 'b', group: 'excel'")], TOOL_HIDDEN, 1],
    ['GROUPS: only near changed', [groups(), groups({ near: "['excel', 'doc']" })], GROUPS_HIDDEN, 1],
    ['GROUPS: coming changed', [groups(), groups({ coming: "['Next Tool']" })], GROUPS_HIDDEN, 2],
  ];
  for (const [name, versions, hidden, want] of hiddenCases) {
    t(`hidden keys, ${name}: c${want}`, () => {
      const g = repo(name, versions), r = rangeAt(g, hidden ? hidden.find : tl('a'));
      assert.ok(r, 'range found');
      const k = kOf(M.linesDate(g, 'tools.mjs', [r], { hidden }));
      assert.ok(k !== null && k >= want, `EARLY: got c${k}, the last change the page shows is c${want}`);
      assert.equal(k, want, `got c${k}, expected c${want}`);
    });
  }
  // a side branch changes the name (c2), main changes only the groups (c3), a merge joins them (c4). git log -L gives
  // the merge no patch lines (it took each line from one side: no change of its own, the rule above), c3 is a group
  // change only, so the date is c2, the commit that made the change the page shows
  t('hidden keys, merges: a side branch name change under a group-only change on main', () => {
    const dir = path.join(tmp, 'merge'); fs.mkdirSync(dir);
    const g = (args, d) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: d ? { ...env, GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d } : env, stdio: ['ignore', 'pipe', 'pipe'] });
    const commit = (k, text) => { fs.writeFileSync(path.join(dir, 'tools.mjs'), text); g(['add', 'tools.mjs']); g(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'c' + k], `2026-01-0${k}T00:00:00+00:00`); };
    g(['init', '-q', '-b', 'main']);
    commit(1, tools());
    g(['checkout', '-q', '-b', 'side']); commit(2, tools({ name: 'A2' }));
    g(['checkout', '-q', 'main']); commit(3, tools({ group: 'excel' }).replace("id: 'b', group: 'data'", "id: 'b', group: 'excel'"));
    try { g(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'merge', '-q', '--no-ff', '--no-commit', 'side']); } catch { /* the two sides touch next lines: resolved by hand below */ }
    fs.writeFileSync(path.join(dir, 'tools.mjs'), tools({ group: 'excel', name: 'A2' }).replace("id: 'b', group: 'data'", "id: 'b', group: 'excel'")); g(['add', 'tools.mjs']);
    g(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'c4'], '2026-01-04T00:00:00+00:00');
    const r = rangeAt(g, TOOL_HIDDEN.find);
    assert.equal(kOf(M.linesDate(g, 'tools.mjs', [r], { hidden: TOOL_HIDDEN })), 2, 'the name A2 was made in c2');
  });
  // a merge that drops the side branch's name change and sets a new group (lines differ from both parents): git log -L
  // gives a merge no patch lines even then, so it is left out like any merge (the rule above) and the date is the
  // dropped name change c2 — later than the last change the page shows (c1, the name A), never earlier
  t('hidden keys, merges: a merge that drops a side change comes out later, not earlier', () => {
    const dir = path.join(tmp, 'merge2'); fs.mkdirSync(dir);
    const g = (args, d) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: d ? { ...env, GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d } : env, stdio: ['ignore', 'pipe', 'pipe'] });
    const commit = (k, text) => { fs.writeFileSync(path.join(dir, 'tools.mjs'), text); g(['add', 'tools.mjs']); g(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'c' + k], `2026-01-0${k}T00:00:00+00:00`); };
    g(['init', '-q', '-b', 'main']);
    commit(1, tools());
    g(['checkout', '-q', '-b', 'side']); commit(2, tools({ name: 'A2' }));
    g(['checkout', '-q', 'main']); commit(3, tools({ group: 'excel' }));
    try { g(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'merge', '-q', '--no-ff', '--no-commit', 'side']); } catch { /* resolved by hand below */ }
    fs.writeFileSync(path.join(dir, 'tools.mjs'), tools({ group: 'doc' })); g(['add', 'tools.mjs']);
    g(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'c4'], '2026-01-04T00:00:00+00:00');
    const r = rangeAt(g, TOOL_HIDDEN.find);
    assert.equal(kOf(M.linesDate(g, 'tools.mjs', [r], { hidden: TOOL_HIDDEN })), 2);
  });
  t('serialize and blockValue', () => {
    assert.equal(M.serialize({ a: [1, 'x', null, undefined], f: (x) => x }), '{"a":[1,"x",null,u],"f":f"(x) => x"}');
    assert.notEqual(M.serialize({ a: 1, b: 2 }), M.serialize({ b: 2, a: 1 }));
    assert.equal(M.blockValue("x\n  {\n    id: 'a', group: 'p',\n  },\n", { find: () => [3, 3], open: '({', close: '})', drop: ({ group, ...r }) => r }), '{"id":"a"}');
    assert.equal(M.blockValue("    id: 'a', limit: LIMIT,\n", { find: () => [1, 1], open: '({', close: '})', drop: (v) => v }), null);
    assert.equal(M.blockValue("    id: 'a',\n", { find: () => null, open: '({', close: '})', drop: (v) => v }), null);
    assert.equal(M.blockValue(null, { find: () => [1, 1], open: '({', close: '})', drop: (v) => v }), null);
  });
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${n} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
