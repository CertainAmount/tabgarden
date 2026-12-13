// A line before Start on the PDF tools that save a new file: when a chosen file holds digital signatures, it says how
// many, that a copy this tool saves no longer matches them, and links to PDF Signature Check. Nothing is shown for a
// file without one, and nothing stops the task.
// What a saved copy does with a signature was measured on signed test files for each tool named in SAVES
// (research/pdf-signature-check/resave.cjs -> resave.csv): every copy still held the signature objects, and none of them
// could be checked in it (most were packed into a compressed object stream, where a byte range cannot name its value;
// in Protect PDF's and Unlock PDF's copies the byte range no longer fits the file). Sign PDF is not here: it adds its
// items after the original bytes, and the signature keeps covering them (its own note says so).
// The look is src/pdf-sig-find.js countSignatures: the file read in slices for the name /ByteRange and the object around
// each place, no hashing and no certificate. Its module is fetched when the page is idle, so the line works offline
// after that; a file whose look fails, or that is encrypted in a way that hides the name, gets no line. Each file is
// looked at once and one after another; a file taken out of the list stops its look.
//   watchSignatures(picker): picker from common.js filePicker; the tool is the one of the page's address (/<lang>/<id>/)
import { T, fmt, el, importAgain, afterLoad } from './common.js';

export const SAVES = Object.freeze(['merge-pdf', 'split-pdf', 'organize-pdf', 'compress-pdf', 'watermark-pdf', 'add-page-numbers', 'split-long-pdf-page', 'crop-pdf', 'remove-pdf-metadata', 'protect-pdf', 'unlock-pdf']);
export const CHECK_PAGE = '/en/pdf-signature-check/';
const SHOWN = 3; // files named in the line; more are counted
let mod = null, tries = 0;
const load = () => (mod ||= importAgain('./pdf-sig-find.js', import.meta, tries++).catch((e) => { mod = null; throw e; }));

export function watchSignatures(picker) {
  const status = document.getElementById('status'), list = document.getElementById('filelist');
  if (!status || !list || !SAVES.includes(location.pathname.split('/')[2])) return;
  afterLoad(() => load().catch(() => {}));
  const box = el('div', { class: 'sig-notice', id: 'sig-notice', 'aria-live': 'polite', hidden: '' });
  status.before(box);
  const looks = new Map(); // File -> { p: Promise<{ n, maybe } | null>, ctl }
  const look = (f) => {
    let l = looks.get(f);
    if (!l) {
      const ctl = new AbortController();
      l = { ctl, p: load().then((m) => m.countSignatures(f, { signal: ctl.signal })).catch(() => null) };
      looks.set(f, l);
    }
    return l.p;
  };
  const show = (lines) => {
    if (!lines.length) { box.hidden = true; box.replaceChildren(); return; }
    box.replaceChildren(el('p', {}, `${lines.join(' ')} ${T.sgnAfter}`), el('a', { href: CHECK_PAGE }, T.sgnLink));
    box.hidden = false;
  };
  let turn = 0;
  const update = async () => {
    const my = ++turn, files = [...new Set(picker.files)];
    for (const [f, l] of looks) if (!files.includes(f)) { l.ctl.abort(); looks.delete(f); }
    box.dataset.looked = '';
    const said = [];
    let more = 0;
    for (const f of files) {
      const r = await look(f);
      if (my !== turn) return;
      if (!r || !(r.n || r.maybe)) continue;
      if (said.length >= SHOWN) { more++; continue; }
      said.push(r.n ? fmt(r.n === 1 ? T.sgnOne : T.sgnMany, { file: f.name, n: r.n }) : fmt(T.sgnMaybe, { file: f.name }));
      show(said); // a file found is said at once; the files after it are still being looked at
    }
    if (more) said.push(fmt(more === 1 ? T.sgnMoreOne : T.sgnMore, { n: more }));
    show(said);
    box.dataset.looked = String(files.length); // (for the tests: every file of this choice was looked at)
  };
  // the list's rows change with every choice, removal and move (common.js filePicker)
  new MutationObserver(() => { update(); }).observe(list, { childList: true });
  if (picker.files.length) update(); // files chosen before this script ran (common.js filePicker took them already)
}
