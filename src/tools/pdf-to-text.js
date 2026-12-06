import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, zipBlob, UserError } from '../common.js';
import { workerJobs, progressLine, clip, zipCounted, StopError } from '../heavy.js';
import { libUrl } from '../pdf-preview.js';
import { parseRange, pagesOf, pageGroups, fileEnd, READ } from '../pdf-text.js';
import { fileStem, uniqueNames } from '../safe-out.js';

// PDF to Text. The person picks PDFs; a worker (src/pdf-text-worker.js, with this site's PDF.js running inside it)
// opens each file once to count its pages and to see whether it can be read (locked, copying not allowed, damaged,
// over a limit). Get text sends the readable files and the three choices (page range, page lines, lines or
// paragraphs) to the same worker, which reads each page's text (src/pdf-text.js) and sends each page's part of the
// text file. Both steps show counted progress and have Stop (src/heavy.js); Stop during the reading keeps the pages read.
// Each file's text is shown in a box with Copy text and its .txt; several files also as one ZIP. Every value from a
// file reaches the page as text (textContent through el()), never as HTML. The file names stay in this page.
const num = (n) => Number(n).toLocaleString('en-US');
const noun = (n, key) => { const [one, many] = T[key].split('|'); return `${num(n)} ${n === 1 ? one : many}`; };
const QUIET = 120000;
// files chosen at once and pages of all files together: those of Search Text in Multiple PDFs (its measures:
// research/search-multiple-pdfs/limits.csv); outBytes: the UTF-8 bytes of text of all files of one run, kept in this tab
// until saved: 64 MiB, the lower of the two sizes measured (research/pdf-to-text/limits.csv: text-64mib peaked at 1,563
// MiB in Node, text-128mib at 1,810 MiB; the tab also holds the .txt files and the ZIP); preview: characters of a file shown in its box (the .txt has
// all); groups: files drawn with their box (the rest are in the ZIP and the summary); copyChars: the most Copy text
// puts on the clipboard at once (set, not measured: a longer text is saved with its .txt)
export const LIMITS = { files: 5000, pages: 200000, outBytes: 64 << 20, preview: 10000, groups: 100, copyChars: 10000000 };
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
const LIB = { pdf: libUrl('../vendor/pdfjs/pdf.min.mjs'), worker: libUrl('../vendor/pdfjs/pdf.worker.min.mjs'), cmaps: libUrl('../vendor/pdfjs/cmaps/'), cantoo: libUrl('../vendor/cantoo-pdf-lib.esm.min.js') };
const workerUrl = (import.meta.resolve ? import.meta.resolve('../pdf-text-worker.js') : new URL('../pdf-text-worker.js', import.meta.url).href) + '?pdf=' + encodeURIComponent(LIB.pdf) + '&worker=' + encodeURIComponent(LIB.worker);
const jobs = workerJobs(workerUrl, { quiet: QUIET });
if (!saveData) afterLoad(() => jobs.warm());
preloadZip();
let current = null; // { files, scanning, ctrl, slots: [{ name, file, pages, copy } | { name, refused: { status, why } }], line, stopped }
let reading = null; // the AbortController of the reading running

// ---------- the choices (drawn once files are chosen) ----------
let range = null, sepBox = null, joinBox = null, scanBox = null;
function drawChoices() {
  if (range) return;
  range = el('input', { id: 'p2t-pages', type: 'text', inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'p2t-pages-hint', placeholder: T.p2tPagesAll });
  sepBox = el('input', { id: 'p2t-sep', type: 'checkbox', checked: '' });
  joinBox = el('select', { id: 'p2t-join', 'aria-describedby': 'p2t-join-hint' }, el('option', { value: 'lines' }, T.p2tLines), el('option', { value: 'paragraphs' }, T.p2tParas));
  scanBox = el('div', { id: 'p2t-scan', 'aria-live': 'polite' });
  opts.replaceChildren(
    el('label', { class: 'p2t-field' }, el('span', {}, T.p2tPages), range),
    el('label', { class: 'p2t-field' }, el('span', {}, T.p2tJoin), joinBox),
    el('label', { class: 'cx-check p2t-check' }, sepBox, el('span', {}, ' ' + T.p2tSep)),
    el('p', { class: 'hint', id: 'p2t-pages-hint' }, T.p2tPagesHint),
    el('p', { class: 'hint', id: 'p2t-join-hint' }, T.p2tJoinHint),
    scanBox);
}

// ---------- opening the files (pages, locked, copying, damaged, limits) ----------
const WHY = { unchecked: 'p2tUnchecked', 'decrypt-unloaded': 'p2tDecryptUnloaded', 'encrypted-big': 'p2tEncryptedBig', empty: 'p2tEmpty', 'not-pdf': 'p2tNotPdf', damaged: 'p2tDamaged', encryption: 'p2tEncryption', unreadable: 'p2tUnreadable', locked: 'p2tLocked', nocopy: 'p2tNoCopy', 'too-big': 'p2tTooBig', 'too-many-pages': 'p2tTooManyPages', 'too-many-files': 'p2tTooManyFiles', 'total-pages': 'p2tTotalPages', time: 'p2tTime', crashed: 'p2tCrashed', engine: 'p2tEngine' };
const STATUS_OF = { locked: 'locked', nocopy: 'nocopy', unchecked: 'over', 'encrypted-big': 'over', 'too-big': 'over', 'too-many-pages': 'over', 'too-many-files': 'over', 'total-pages': 'over' };
const refusal = (name, code, e = {}) => ({ status: STATUS_OF[code] || 'unread', why: fmt(T[WHY[code] || 'p2tDamaged'], { file: name, mb: num(READ.bytes / 1000000), mib: num(READ.uncheckedBytes / 1048576), emb: num(READ.encryptedBytes / 1000000), pages: num(e.pages || 0), limit: num(code === 'too-many-pages' ? READ.pages : code === 'total-pages' ? LIMITS.pages : LIMITS.files), minutes: num(QUIET / 60000) }) });

async function scanAll(c) {
  const files = c.files, n = files.length, last = Math.min(n, LIMITS.files);
  const slots = c.slots = files.map((f) => ({ name: f.name, file: f }));
  for (let k = last; k < n; k++) slots[k].refused = refusal(slots[k].name, 'too-many-files');
  let next = 0, pages = 0;
  while (next < last && !c.ctrl.signal.aborted) {
    const r = await jobs.work({ kind: 'scan', lib: LIB, files: files.slice(next, last), from: next, count: last }, { onProgress: (p) => {
      if (current !== c) return;
      if (p.what === 'file') { if (c.line) c.line.say(fmt(T.p2tOpening, { i: num(p.index), n: num(p.count), file: slots[p.index - 1].name }), p.index === 1 || p.index === p.count); return; }
      if (p.what !== 'scanned' || p.index - 1 !== next) return;
      const s = slots[next], sc = p.scan;
      if (sc.error) s.refused = refusal(s.name, sc.error.code, sc.error);
      else if (!sc.copy) { s.refused = refusal(s.name, 'nocopy'); s.pages = undefined; }
      else if (pages + sc.pages > LIMITS.pages) s.refused = refusal(s.name, 'total-pages');
      else { s.pages = sc.pages; pages += sc.pages; }
      next++;
    } });
    if (!r.error) continue;
    if (r.error.code === 'stopped') { c.stopped = true; break; }
    do { slots[next].refused = refusal(slots[next].name, r.error.code); next++; } while (r.error.code === 'engine' && next < last);
  }
  c.pages = pages;
}

function drawScan() {
  const c = current;
  if (!c) { opts.replaceChildren(); range = null; return; }
  drawChoices();
  if (c.scanning) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'p2t-progress', stopId: 'p2t-stop', stopLabel: T.p2tStop, stopClass: 'btn small', boxClass: 'p2t-busy', onStop: () => { if (current === c) { c.ctrl.abort(); jobs.stop(); } } });
    c.line.say(fmt(T.p2tOpening, { i: '1', n: num(c.files.length), file: c.files[0].name }), true);
    scanBox.replaceChildren(c.line.box);
    return;
  }
  if (c.line) { c.line.end(); c.line = null; }
  if (c.error) { scanBox.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return; }
  const ready = c.slots.filter((s) => s.pages !== undefined), refused = c.slots.filter((s) => s.refused);
  const kids = [];
  if (ready.length) kids.push(el('p', { class: 'hint', id: 'p2t-ready' }, fmt(T.p2tReady, { files: noun(ready.length, 'p2tNounFile'), pages: noun(c.pages, 'p2tNounPage'), of: num(c.slots.length) })));
  else kids.push(el('p', { class: 'cx-err', id: 'p2t-none' }, T.p2tNoneReadable));
  for (const s of refused.slice(0, 20)) kids.push(el('p', { class: 'hint p2t-refused' }, s.refused.why));
  if (refused.length > 20) kids.push(el('p', { class: 'hint' }, fmt(T.p2tRefusedMore, { n: num(refused.length - 20) })));
  if (refused.some((s) => s.refused.status === 'locked')) kids.push(el('p', { class: 'hint' }, el('a', { href: `/${document.documentElement.lang || 'en'}/unlock-pdf/` }, T.unlockLink)));
  scanBox.replaceChildren(...kids);
}

function choose(files) {
  if (reading) { reading.abort(); jobs.stop(); }
  if (current && current.ctrl) { current.ctrl.abort(); jobs.stop(); }
  if (!files.length) { current = null; drawScan(); return null; }
  const c = { files: files.slice(), scanning: true, ctrl: new AbortController(), slots: [] };
  current = c; drawScan();
  c.ready = (async () => {
    try {
      await scanAll(c);
      if (c.ctrl.signal.aborted || c.stopped) { c.stopped = true; throw new UserError(T.p2tScanStopped); }
    } catch (e) { c.error = e instanceof UserError ? e.message : T.p2tScanFailed; if (!(e instanceof UserError)) console.warn(e); }
    c.scanning = false;
    if (current === c) drawScan(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'application/pdf,.pdf', multiple: true, reorder: false, skipped: T.skippedPdf, onChange: (files) => choose(files) });

// ---------- the reading ----------
const STATUS = ['read', 'partly', 'no-text', 'no-pages', 'locked', 'nocopy', 'unread', 'over', 'not-read'];
const STATUS_KEY = { read: 'p2tStRead', partly: 'p2tStPartly', 'no-text': 'p2tStNoText', 'no-pages': 'p2tStNoPages', locked: 'p2tStLocked', nocopy: 'p2tStNoCopy', unread: 'p2tStUnread', over: 'p2tStOver', 'not-read': 'p2tStNotRead' };
// a file's status after the reading (the less read first: Partly read before Read; No text only for a file read to its
// end with no letter on any page)
function statusOf(s) {
  if (s.refused) return s.refused.status;
  const r = s.res;
  if (!r) return 'not-read';
  if (r.asked === 0) return 'no-pages';
  if (!r.started) return 'not-read';
  const missingAny = r.failed || r.overPages || r.loopPages || r.cutPages || r.ended || r.missing || r.k < r.asked;
  if (!r.withText && !missingAny) return 'no-text';
  if (missingAny) return r.k || r.read ? 'partly' : r.ended === 'stopped' || r.ended === 'out' ? 'not-read' : 'unread';
  return 'read';
}
function fileLine(s) {
  const st = statusOf(s), r = s.res, head = T[STATUS_KEY[st]];
  if (s.refused) return [head, s.refused.why];
  if (!r) return [head, T.p2tNotReadWhy];
  if (st === 'no-pages') return [head, fmt(T.p2tNoPagesWhy, { pages: noun(s.pages, 'p2tNounPage') })];
  if (!r.started) return [head, r.ended === 'out' ? fmt(T.p2tOutBefore, { mib: num(LIMITS.outBytes / 1048576) }) : T.p2tNotReadWhy];
  const said = [];
  said.push(fmt(T.p2tReadOf, { read: num(r.read), asked: noun(r.asked, 'p2tNounPage'), chars: noun(r.chars, 'p2tNounChar') }));
  if (r.asked < s.pages) said.push(fmt(T.p2tInRange, { pages: pageGroups(r.list), of: num(s.pages) }));
  if (r.ended === 'stopped') said.push(fmt(T.p2tStoppedAt, { page: num(r.lastPage), pages: num(s.pages) }));
  else if (r.ended === 'out') said.push(fmt(T.p2tOutAt, { page: num(r.lastPage), mib: num(LIMITS.outBytes / 1048576) }));
  else if (r.ended) said.push(fmt(T[WHY[r.ended] || 'p2tCrashed'], { file: s.name, minutes: num(QUIET / 60000) }));
  if (r.failed) said.push(fmt(T.p2tFailedPages, { pages: pageGroups(r.failedPages) }));
  if (r.overPages) said.push(fmt(T.p2tOverPages, { pages: pageGroups(r.overList), limit: num(READ.pageChars) }));
  if (r.loopPages) said.push(fmt(T.p2tLoopPages, { pages: pageGroups(r.loopList) }));
  if (r.cutPages) said.push(fmt(T.p2tCutPages, { pages: pageGroups(r.cutList), limit: num(READ.pageChars) }));
  if (r.missing) said.push(fmt(T.p2tMissing, { declared: num(r.declared), pages: num(s.pages), n: noun(r.missing, 'p2tNounPage') }));
  if (st === 'no-text') said.push(T.p2tNoTextWhy);
  else if (r.noText) said.push(fmt(T.p2tSomeNoText, { k: num(r.noText), n: num(r.read), pages: pageGroups(r.noTextPages) }));
  if (r.outside) said.push(fmt(T.p2tOutside, { n: noun(r.outside, 'p2tNounPage'), pages: num(s.pages) }));
  if (r.replaced) said.push(fmt(T.p2tReplaced, { n: num(r.replaced) }));
  if (r.cmaps) said.push(T.p2tCmaps);
  if (!r.withText && st !== 'no-text') said.push(T.p2tNoFile);
  return [head, said.join(' ')];
}

async function readAll(c, ranges, s, line, ctrl) {
  const ready = c.slots.map((x, i) => [x, i]).filter(([x]) => x.pages !== undefined);
  for (const [x] of ready) {
    const { list, outside } = pagesOf(ranges, x.pages);
    x.res = { started: false, list, asked: list.length, outside, k: 0, read: 0, chars: 0, noText: 0, noTextPages: [], failed: 0, failedPages: [], overPages: 0, overList: [], loopPages: 0, loopList: [], cutPages: 0, cutList: [], replaced: 0, withText: 0, missing: 0, declared: 0, lastPage: 0, parts: [], bytes: 0, preview: '', previewChars: 0, ended: null };
  }
  const todo = ready.filter(([x]) => x.res.asked > 0);
  const total = todo.reduce((a, [x]) => a + x.res.asked, 0);
  let next = 0, done = 0, at = null, outUsed = 0;
  const dec = new TextDecoder();
  const say = (now) => { if (at) line.say(fmt(T.p2tReading, { done: num(done), total: num(total), i: num(at.k + 1), n: num(todo.length), file: at.x.name, page: num(at.page), pages: num(at.x.pages) }), now); };
  while (next < todo.length && !ctrl.signal.aborted) {
    const batch = todo.slice(next).map(([x, i], k) => ({ file: x.file, index: i, name: x.name, k: next + k }));
    let outHit = false;
    const r = await jobs.work({ kind: 'text', lib: LIB, files: batch.map(({ file, index, name }) => ({ file, index, name })), ranges, sep: s.sep, join: s.join, done, total, count: todo.length, outLeft: LIMITS.outBytes - outUsed }, { onProgress: (p) => {
      const b = batch.find((y) => y.index === p.index);
      if (!b) return;
      const x = c.slots[p.index], res = x.res;
      if (p.what === 'file') { res.started = true; at = { k: b.k, x, page: 0 }; say(true); return; }
      if (p.what === 'page') {
        done = p.done; at = { k: b.k, x, page: p.page };
        res.k = p.k; res.lastPage = p.page;
        res.parts.push(p.bytes); res.bytes += p.bytes.length; outUsed += p.bytes.length;
        if (res.previewChars < LIMITS.preview + 1) { const t = dec.decode(p.bytes); res.preview += t.slice(0, LIMITS.preview + 1 - res.previewChars); res.previewChars += t.length; } else res.previewChars += p.bytes.length; // (past the preview: counted by bytes, only "more than shown" is read from it)
        res.chars += p.chars; res.replaced += p.replaced;
        if (p.failed) { res.failed++; res.failedPages.push(p.page); }
        else if (p.over) { res.overPages++; res.overList.push(p.page); }
        else if (p.loop) { res.loopPages++; res.loopList.push(p.page); }
        else {
          res.read++;
          if (p.noText) { res.noText++; res.noTextPages.push(p.page); } else res.withText++;
          if (p.cut) { res.cutPages++; res.cutList.push(p.page); }
        }
        say(p.k === p.of && b.k + 1 === todo.length);
        return;
      }
      if (p.what === 'out') { outHit = true; res.ended = 'out'; at = { k: b.k, x, page: res.lastPage }; return; }
      if (p.what === 'read') {
        // (a file that opened before and does not now: moved, changed or deleted since)
        const e = p.result.error;
        if (e) { if (['too-many-pages', 'locked', 'unchecked', 'encrypted-big', 'nocopy'].includes(e.code)) x.refused = refusal(x.name, e.code, e); else res.ended = e.code; }
        else { res.missing = p.result.missing; res.declared = p.result.declared; if (p.result.cmaps) res.cmaps = true; }
        next = b.k + 1;
      }
    } });
    if (outHit || r.out) {
      // the text of the files read so far is at the limit: the file being read keeps its pages, the next ones are not read
      for (let k = next + 1; k < todo.length; k++) { todo[k][0].res.ended = 'out'; }
      break;
    }
    if (!r.error) continue;
    if (r.error.code === 'stopped') break;
    const cur = at && at.x.res && !at.x.res.ended && next <= at.k ? at.k : next;
    if (cur < todo.length) { todo[cur][0].res.ended = r.error.code; todo[cur][0].res.started = true; }
    next = cur + 1;
    if (r.error.code === 'engine') { for (let k = next; k < todo.length; k++) { todo[k][0].res.ended = 'engine'; todo[k][0].res.started = true; } break; }
  }
  if (ctrl.signal.aborted && at && at.x.res && !at.x.res.ended && at.x.res.k < at.x.res.asked) at.x.res.ended = 'stopped';
  return { stopped: ctrl.signal.aborted, total, done };
}

// ---------- the result on the page ----------
// Copy text: the whole text of one file (up to LIMITS.copyChars) on the clipboard, said next to the button
async function copyText(blob, chars, said) {
  if (chars > LIMITS.copyChars) { said.textContent = fmt(T.p2tCopyLong, { n: num(LIMITS.copyChars) }); return; }
  try { await navigator.clipboard.writeText(await blob.text()); said.textContent = fmt(T.p2tCopied, { n: noun(chars, 'p2tNounChar') }); } catch { said.textContent = T.p2tCopyFail; }
}
function view(c, made) {
  const box = el('div', { class: 'p2t-view', id: 'p2t-view' });
  let groups = 0;
  const all = c.slots;
  for (const x of all) {
    if (groups++ >= LIMITS.groups) break;
    const [st, said] = fileLine(x);
    const sec = el('section', { class: 'p2t-file', 'aria-label': x.name }, el('p', { class: 'p2t-name' }, el('bdi', {}, x.name)), el('p', { class: 'p2t-state' }, el('strong', {}, st), said ? ' — ' + said : ''));
    const m = made.get(x);
    if (m) {
      const shown = clip(x.res.preview, LIMITS.preview);
      sec.append(el('div', { class: 'p2t-preview', 'data-result-preview': 'text' }, el('pre', { tabindex: '0', role: 'region', 'aria-label': fmt(T.p2tTextOf, { file: x.name }) }, shown.text)));
      if (shown.cut) sec.append(el('p', { class: 'hint' }, fmt(T.p2tPreviewCut, { n: num(LIMITS.preview) })));
      const ok = el('span', { class: 'p2t-copied', 'aria-live': 'polite' });
      const btn = el('button', { type: 'button', class: 'btn small p2t-copy' }, T.p2tCopy);
      btn.addEventListener('click', () => copyText(m.blob, x.res.chars, ok));
      const a = addDownload(m.blob, m.name, T.p2tSave);
      sec.append(el('div', { class: 'p2t-actions' }, btn, a.parentElement, ok));
    }
    box.append(sec);
  }
  if (all.length > LIMITS.groups) box.append(el('p', { class: 'hint' }, fmt(T.p2tGroupsMore, { n: num(all.length - LIMITS.groups) })));
  return box;
}

const settings = () => ({ range: range ? range.value : '', sep: !!(sepBox && sepBox.checked), join: !!(joinBox && joinBox.value === 'paragraphs') });
document.getElementById('run').addEventListener('click', () => run(async () => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  const s = settings();
  const pr = parseRange(s.range);
  if (pr && pr.error) throw new UserError(fmt(T.p2tBadRange, { part: pr.error.part }));
  const ranges = pr ? pr.ranges : null;
  if (!current || current.stopped || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  if (!c.slots.some((x) => x.pages !== undefined)) throw new UserError(T.p2tNoneReadable);
  const ctrl = (reading = new AbortController());
  const line = progressLine({ id: 'p2t-progress', stopId: 'p2t-stop', stopLabel: T.p2tStop, stopClass: 'btn small', boxClass: 'p2t-busy', onStop: () => { ctrl.abort(); jobs.stop(); } });
  document.getElementById('output').append(line.box);
  let r;
  try { r = await readAll(c, ranges, s, line, ctrl); } finally { line.end(); }
  // each file with text on at least one page read: its .txt (the pages read, and the line that says why it ends early)
  const withText = c.slots.filter((x) => !x.refused && x.res && x.res.withText);
  const names = uniqueNames(withText.map((x) => fileStem(x.name, { ext: /\.pdf$/i }) + '.txt'));
  const made = new Map();
  withText.forEach((x, k) => {
    const res = x.res, tail = fileEnd({ how: res.ended, page: res.lastPage, pages: x.pages, declared: res.declared, missing: res.missing });
    made.set(x, { name: names[k], blob: new Blob([...res.parts, tail], { type: 'text/plain;charset=utf-8' }) });
    res.parts = [];
  });
  for (const x of c.slots) if (x.res) x.res.parts = [];
  const first = [], rest = [];
  if (r.stopped) first.push(fmt(T.p2tStopped, { done: num(r.done), total: num(r.total) }));
  if (c.slots.some((x) => x.res && x.res.ended === 'out')) first.push(fmt(T.p2tOutSaid, { mib: num(LIMITS.outBytes / 1048576) }));
  // several files: one ZIP of the .txt files, written with its counted line and Stop (src/heavy.js zipCounted)
  if (made.size > 1) {
    const zl = progressLine({ id: 'p2t-zip-progress', stopId: 'p2t-zip-stop', stopLabel: T.p2tStop, stopClass: 'btn small', boxClass: 'p2t-busy', onStop: () => zc.abort() });
    const zc = new AbortController();
    document.getElementById('output').append(zl.box);
    try {
      const z = await zipCounted(zipBlob, [...made.values()].map((m) => ({ name: m.name, blob: m.blob })), { signal: zc.signal, onProgress: (d, t) => zl.say(fmt(T.p2tZipping, { done: num(d), total: num(t) }), d === 0 || d === t) });
      if (z) addDownload(z, 'pdf-text.zip', T.downloadAll, true); else first.push(T.zipTooBig);
    } catch (e) { if (e instanceof StopError) first.push(T.p2tZipStopped); else { console.warn(e); first.push(T.zipFailed); } } finally { zl.end(); }
  }
  const counts = {};
  for (const x of c.slots) { const st = statusOf(x); counts[st] = (counts[st] || 0) + 1; }
  if (c.slots.some((x) => x.res && x.res.noText)) rest.push(T.p2tNoOcr);
  rest.push(T.p2tGarbled);
  rest.push(T.p2tOrder);
  const list = STATUS.filter((k) => counts[k]).map((k) => `${T[STATUS_KEY[k]]} ${num(counts[k])}`).join(', ');
  const pagesRead = c.slots.reduce((a, x) => a + (x.res ? x.res.read : 0), 0), chars = c.slots.reduce((a, x) => a + (x.res ? x.res.chars : 0), 0);
  const summary = fmt(T.p2tSummary, { txt: noun(made.size, 'p2tNounTxt'), files: noun(c.slots.length, 'p2tNounFile'), pages: noun(pagesRead, 'p2tNounPage'), chars: noun(chars, 'p2tNounChar'), list });
  const out = document.getElementById('output');
  const firstRow = out.querySelector('.dl-row');
  const v = view(c, made);
  if (firstRow) firstRow.after(v); else out.append(v);
  out.append(el('ul', { class: 'notes p2t-notes' }, ...[...first, ...rest].map((x) => el('li', {}, x))));
  return { say: (n) => (n > 1 ? fmt(T.p2tRunN, { n: num(n) }) + ' ' : '') + summary, kind: 'ok' };
}, { autoSave: false }));
