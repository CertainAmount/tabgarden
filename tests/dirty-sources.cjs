// A wide e2e run (E2E_SCOPE full, pages or tools:…) on uncommitted page sources is refused at the start, before a
// browser opens: the sitemap check takes a page with uncommitted sources as built "now" and wants its lastmod within
// 15 minutes of the build (tests/e2e.cjs, sitemap dates), so such a run fails there once the build is older, after
// minutes of work. Commit first, build again, then run. A part run (only:…) is not refused: it is for trying one thing
// on a branch. A deploy runs in a fresh copy of a commit (deploy.sh), where nothing is uncommitted.
const { execFileSync } = require('child_process');

// the page sources whose state the sitemap dates read: the pages' text, the scripts, tools.mjs
const SOURCES = ['content', 'src', 'tools.mjs'];

// null when the run may go on; otherwise the sentence to print (the run then ends with a non-zero code)
function refuseDirty(scope, root) {
  const s = scope || 'full';
  if (/^only:/.test(s)) return null;
  let out;
  try {
    out = execFileSync('git', ['-c', 'core.quotepath=off', 'status', '--porcelain', '--untracked-files=all', '--', ...SOURCES], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    return `E2E_SCOPE=${s}: could not ask git which page sources are uncommitted (${String((e.stderr || e.message || '')).trim().split('\n')[0]}); a wide run needs a git checkout`;
  }
  // .DS_Store: the Finder's own file, no page is built from it
  const files = out.split('\n').filter((l) => l.trim()).map((l) => l.slice(3)).filter((f) => !/(^|\/)\.DS_Store"?$/.test(f));
  if (!files.length) return null;
  const shown = files.slice(0, 10).join(', ') + (files.length > 10 ? ` and ${files.length - 10} more` : '');
  return `E2E_SCOPE=${s}: uncommitted page sources (${files.length}): ${shown}. Commit them first and build again (node build.mjs), then run; a part run (E2E_SCOPE=only:…) is not refused`;
}

module.exports = { refuseDirty, SOURCES };
