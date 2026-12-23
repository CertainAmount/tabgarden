import { T, el, fmt, filePicker, run, addDownload, baseName, setStatus, UserError, afterLoad } from '../common.js';
import { decodeXml, prolog, kindOf, plan, askedSheet, refName, resultKind, leadingDoctype, titleOf, forFrame, readableLog, XsltError, TREE_SHEET, EMBEDDED_SHEET, MAX_FILES, MAX_TOTAL, MAX_BYTES, TIME_LIMIT } from '../xslt-read.js';
import { safeHtml } from '../mail/safe-html.js';

// XML + XSLT Viewer. The person chooses an XML file and, when it has one, its XSLT stylesheet (and the files that
// stylesheet imports or reads). Start runs the stylesheet with libxslt in a worker (src/xslt-worker.js) and shows the
// result in a sandboxed frame (src/xslt-frame.js); a document without a stylesheet is shown as a tree of elements.
// Every value from a file reaches this page as text (textContent through el()); the transformed HTML only ever goes
// into the frame, after safeHtml (src/mail/safe-html.js, the mail engine's copy, unchanged).
const WASM = new URL(import.meta.resolve('../../vendor/xslt-wasm.js'), location.href).href;
const FRAME = new URL(import.meta.resolve('../xslt-frame.js'), location.href).href;
const opts = document.getElementById('options');
const num = (n) => Number(n).toLocaleString('en-US');
let rawResult = null; // the HTML as the stylesheet made it, saved only from its own button
let current = null; // { files, reading, error, found: [{ name, text, info, kind, size }], docs, sheets, skipped }

// ---------- the worker ----------
let worker = null, seq = 0;
const waiting = new Map();
function getWorker() {
  if (worker) return worker;
  const w = new Worker(import.meta.resolve('../xslt-worker.js'));
  w.onmessage = (e) => { const p = waiting.get(e.data.id); if (p) { waiting.delete(e.data.id); p(e.data); } if (e.data.error) drop(w); };
  w.onerror = (e) => { e.preventDefault(); for (const [id, p] of waiting) { waiting.delete(id); p({ id, error: { code: 'crashed', text: String(e.message || 'worker error') } }); } drop(w); };
  return (worker = w);
}
function drop(w) { if (worker === w) worker = null; try { w.terminate(); } catch { /* gone */ } }
// one job in the worker, stopped after TIME_LIMIT
function work(job, limit = TIME_LIMIT) {
  const w = getWorker(), id = ++seq;
  return new Promise((done) => {
    const timer = setTimeout(() => { if (waiting.delete(id)) { drop(w); done({ id, error: { code: 'time' } }); } }, limit);
    waiting.set(id, (m) => { clearTimeout(timer); done(m); });
    w.postMessage({ id, wasm: WASM, job });
  });
}
// the engine (about 1.3 MB of script with the WebAssembly in it) is fetched and compiled when the browser is idle
// after the page has loaded, so a document can still be shown if the connection drops later
// (the result frames too, see below: they are made then, so their script is already in them when the connection drops)
// When the browser asks to save data (navigator.connection.saveData), nothing is fetched ahead: the engine and the
// frames are made when files are chosen.
let warmed = false;
function warm() {
  if (warmed) return; warmed = true;
  work({ xml: '<a/>', sheet: TREE_SHEET, sheetName: 'warm.xsl' }).catch(() => {});
  frameFor(''); frameFor('<!DOCTYPE html>');
}
const saveData = !!(navigator.connection && navigator.connection.saveData);
if (!saveData) afterLoad(warm);

// ---------- reading the chosen files ----------
async function readOne(f) {
  if (f.size > MAX_BYTES) throw new XsltError('big', { file: f.name, size: f.size });
  const d = decodeXml(new Uint8Array(await f.arrayBuffer()), f.name);
  const info = prolog(d.text);
  return { name: f.name, size: f.size, text: d.text, info, kind: kindOf(info), encoding: d.encoding };
}
function sentence(e, name) {
  if (!(e instanceof XsltError)) return null;
  const k = { empty: 'xvEmpty', big: 'xvBig', encoding: 'xvEncoding', bytes: 'xvBytes' }[e.code];
  return k ? fmt(T[k], { file: name, label: e.info.label || '', at: num(e.info.at || 0), mib: num(MAX_BYTES / 1048576) }) : null;
}
// the files chosen together over a limit, said from their number and sizes before any of them is read (null: within
// them); tests/hostile-seeds/xml-xslt-viewer.mjs runs it on stand-ins of the files
function tooMany(files) {
  if (files.length > MAX_FILES) return fmt(T.xvTooMany, { n: num(files.length), max: num(MAX_FILES) });
  const total = files.reduce((s, f) => s + f.size, 0);
  if (total > MAX_TOTAL) return fmt(T.xvTooMuch, { size: num(Math.ceil((total / 1048576) * 100) / 100) + ' MiB', mib: num(MAX_TOTAL / 1048576) });
  return null;
}
// "drawings (SVG): 2, video: 1" from safeHtml's counts by kind; T.xvOther names each kind
const leftList = (left) => T.xvOther.split('|').map((x) => x.split('=')).filter(([k]) => left[k]).map(([k, name]) => `${name}: ${num(left[k])}`).join(', ');
// what the result had that is not shown: each count of safeHtml is said here or is part of one that is
// (tests/counts-said.test.mjs lists every one of them)
function leftNotes(view) {
  const b = view.blocked, out = [], say = (n, text) => { if (n) out.push(fmt(text, { n: num(n) })); };
  const undrawn = b.undrawn + b.cidMissing + b.cidNotDrawn; // written into the result, or an address of a mail
  say(b.external - b.undrawn, T.xvOutside); // external counts every address nothing is loaded from
  say(undrawn, T.xvUndrawn);
  if (b.other) out.push(fmt(T.xvLeft, { list: leftList(view.leftOut) }));
  say(b.scripts + b.handlers, T.xvScripts);
  say(b.frames + b.forms, T.xvFramesForms + (b.forms ? ' ' + T.xvFormWords : ''));
  say(b.refresh, T.xvRefresh);
  say(b.links, T.xvLinks);
  say(b.styleRules + b.positions, T.xvStyles);
  for (const n of view.notices) if (n.code === 'nesting-flattened') out.push(fmt(T.xvFlattened, { max: num(n.max) }));
  if (view.truncated) out.push(T.xvTruncated);
  return out;
}
async function choose(files) {
  if (!files.length) { current = null; draw(); return; }
  const c = { files: files.slice(), reading: true, skipped: [] };
  current = c; draw();
  setTimeout(warm); // after this module has run to its end (a file chosen before the script loaded is read while the module is still starting)
  c.ready = (async () => {
    try {
      const many = tooMany(files);
      if (many) throw new UserError(many);
      const found = [];
      const names = new Set();
      for (const f of files) {
        if (names.has(f.name)) { c.skipped.push(fmt(T.xvSameName, { file: f.name })); continue; }
        try { found.push(await readOne(f)); names.add(f.name); }
        catch (e) { const x = sentence(e, f.name); if (!x) console.warn(e); c.skipped.push(x || fmt(T.xvUnreadable, { file: f.name })); }
      }
      c.found = found;
      c.docs = found.filter((x) => x.kind.kind !== 'stylesheet');
      c.sheets = found.filter((x) => x.kind.kind === 'stylesheet');
      if (!found.length) throw new UserError(c.skipped.join(' '));
      if (!c.docs.length) {
        // only stylesheets: one of them may be the document (a stylesheet can be transformed too), but people who
        // chose only .xsl files most likely forgot the XML
        throw new UserError(fmt(T.xvOnlySheets, { files: found.map((x) => x.name).join(', ') }));
      }
      // the first document that asks for a stylesheet comes first
      c.docs.sort((a, b) => (askedSheet(b.info).pi ? 1 : 0) - (askedSheet(a.info).pi ? 1 : 0));
    } catch (e) { c.error = e instanceof UserError ? e.message : (console.warn(e), fmt(T.xvUnreadable, { file: files.map((f) => f.name).join(', ') })); }
    c.reading = false;
    if (current === c) draw();
  })();
  return c.ready;
}

// ---------- the options and what the files ask for ----------
const settings = () => ({ doc: document.getElementById('xv-doc')?.value || current?.docs?.[0]?.name, sheet: document.getElementById('xv-sheet')?.value ?? 'auto' });
function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) { opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.xvReading, { file: c.files.map((f) => f.name).join(', ') }))); return; }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return; }
  const kids = [];
  if (c.docs.length > 1) kids.push(el('label', { class: 'cx-wrap' }, T.xvDocLabel, ' ', el('select', { id: 'xv-doc' }, ...c.docs.map((d) => el('option', { value: d.name }, d.name)))));
  kids.push(el('label', { class: 'cx-wrap' }, T.xvSheetLabel, ' ', el('select', { id: 'xv-sheet' })));
  kids.push(el('div', { class: 'cx-list', id: 'xv-list', 'aria-live': 'polite' }));
  opts.replaceChildren(...kids);
  list();
}
function sheetOptions(c, doc) {
  const sel = document.getElementById('xv-sheet');
  const was = sel.options.length ? sel.value : 'auto';
  const { pi } = askedSheet(doc.info);
  const o = [el('option', { value: 'auto' }, pi ? fmt(T.xvSheetAsked, { href: pi.href }) : c.sheets.length === 1 ? fmt(T.xvSheetOnly, { file: c.sheets[0].name }) : T.xvSheetNoneAsked)];
  for (const s of c.sheets) o.push(el('option', { value: s.name }, s.name));
  o.push(el('option', { value: '' }, T.xvSheetTree));
  sel.replaceChildren(...o);
  if ([...sel.options].some((x) => x.value === was)) sel.value = was;
}
// the sentences about the chosen files: which stylesheet is used, what it needs, what is missing
function notesFor(c, p, doc) {
  const out = [...c.skipped];
  const s = p.sheet;
  if (p.why === 'asked') out.push(s.startsWith('#') ? fmt(T.xvUsesEmbedded, { doc: doc.name, id: s.slice(1) }) : fmt(T.xvUsesAsked, { doc: doc.name, file: s, href: p.asked }));
  else if (p.why === 'only') out.push(fmt(T.xvUsesOnly, { doc: doc.name, file: s }));
  else if (p.why === 'chosen') out.push(fmt(T.xvUsesChosen, { doc: doc.name, file: s }));
  else if (p.why === 'missing') out.push(fmt(T.xvMissingSheet, { doc: doc.name, href: p.asked, name: refName(p.asked).name || p.asked }));
  else if (p.why === 'remote') out.push(fmt(T.xvRemoteSheet, { doc: doc.name, href: p.asked, name: refName(p.asked).name || p.asked }));
  else if (p.why === 'css') out.push(fmt(T.xvCssOnly, { doc: doc.name, list: p.css.join(', ') }));
  else out.push(fmt(T.xvNoSheet, { doc: doc.name }));
  if (p.later) out.push(fmt(T.xvLater, { file: s, v: p.version }));
  const need = (x) => fmt(x.how === 'document' ? T.xvNeedDoc : T.xvNeedSheet, { name: refName(x.href).name || x.href, from: x.from, how: x.how === 'import' ? 'xsl:import' : x.how === 'include' ? 'xsl:include' : 'document()' });
  if (p.missing.length) out.push(fmt(T.xvMissing, { list: p.missing.slice(0, 8).map(need).join('; ') }));
  if (p.remote.length) out.push(fmt(T.xvRemote, { list: p.remote.slice(0, 8).map((x) => `${x.href} (${x.from})`).join('; ') }));
  const dt = doc.info.doctype;
  if (dt && (dt.system || dt.externalEntities)) out.push(T.xvDtd);
  return out;
}
function list() {
  const c = current, s = settings();
  const doc = c.docs.find((d) => d.name === s.doc) || c.docs[0];
  sheetOptions(c, doc);
  const p = plan(c.found, doc.name, document.getElementById('xv-sheet').value);
  const box = document.getElementById('xv-list');
  box.replaceChildren(...notesFor(c, p, doc).map((x) => el('p', { class: 'hint' }, x)));
}
opts.addEventListener('change', (e) => { if (current && !current.reading && !current.error && /^xv-/.test(e.target.id)) { if (e.target.id === 'xv-doc') document.getElementById('xv-sheet').value = 'auto'; list(); } });
const picker = filePicker({ accept: 'application/xml,text/xml,application/xslt+xml,application/rss+xml,application/atom+xml,.xml,.xsl,.xslt,.rss,.atom', multiple: true, reorder: false, skipped: T.xvSkippedType, onChange: (files) => choose(files) });

// ---------- running ----------
// the worker's answer, or a UserError that says what happened in words (with libxslt's own lines as the details)
// tree: the run that draws a document as a tree (TREE_SHEET), where a stack overflow means a deeply nested document,
// not a stylesheet's templates; an engine that could not be fetched is told apart from one that stopped
function check(m, what, tree = false) {
  if (m.error) {
    const c = m.error.code, txt = String(m.error.text || '');
    const k = c === 'stack' ? (tree ? 'xvTreeDeep' : 'xvStack') : c === 'time' ? 'xvTime' : c === 'memory' ? 'xvMemory'
      : /importScripts|NetworkError|Failed to fetch|Failed to load/i.test(txt) ? 'xvEngine' : 'xvCrashed';
    throw new UserError(fmt(T[k], { s: num(TIME_LIMIT / 1000), what, file: what }), readableLog(m.error.log || []).slice(0, 12).join('\n') || txt);
  }
  return m.result;
}
function failed(r, p, what) {
  const lines = readableLog(r.log);
  const first = lines.find((l) => !/^XSLT Transformation Error:|^Loading external|^Done loading/.test(l)) || '';
  const all = (r.log || []).map((l) => l.text).join('\n'); // libxslt's own step names are printed (print), not logged
  if (/Failed to parse XML document/.test(all)) return new UserError(fmt(T.xvBadXml, { file: what, why: first }), lines.slice(0, 12).join('\n'));
  if (/Failed to parse XSLT document/.test(all)) return new UserError(fmt(T.xvBadXslXml, { file: p.sheet, why: first }), lines.slice(0, 12).join('\n'));
  if (p.later) return new UserError(fmt(T.xvLaterFailed, { file: p.sheet, v: p.version, why: first }), lines.slice(0, 12).join('\n'));
  return new UserError(fmt(T.xvFailed, { file: p.sheet, why: first }), lines.slice(0, 12).join('\n'));
}

// The frames for HTML results: sandboxed, their own policy, our one script; a result is handed over by message.
// They stay on the page below the results and are used again for the next result: a sandboxed frame has its own slot
// in the browser's cache, so a new frame would ask the network for its script each time (and fail offline). One frame
// per DOCTYPE, because the DOCTYPE at the start of the frame sets how it is drawn (standards or quirks mode, as the
// browser drew the result); the two common ones are made when the page is idle.
const views = el('div', { class: 'xv-views', 'data-result-preview': 'frame' }); // the mark tests/e2e.cjs counts result previews by
document.getElementById('output').after(views);
const frames = new Map(); // doctype -> { f, ready, pending, shown }
let active = null;
function frameFor(doctype, retried = false) {
  if (frames.has(doctype)) return frames.get(doctype);
  const f = el('iframe', { class: 'xv-frame', title: T.xvFrameTitle, sandbox: 'allow-scripts allow-modals', referrerpolicy: 'no-referrer', hidden: '' });
  const csp = `default-src 'none'; script-src ${FRAME}; style-src 'unsafe-inline'; img-src data:`;
  f.srcdoc = `${doctype}<meta http-equiv="Content-Security-Policy" content="${csp}"><script src="${FRAME}"></script>`;
  const st = { f, ready: false, pending: null, shown: false, html: null };
  frames.set(doctype, st);
  // A frame that loads a second time is no longer our document (a link sent it somewhere, or it became an error page),
  // and one that has not said it is ready after 10 s is not answering: a new frame takes its place and shows the same result.
  let loads = 0;
  f.addEventListener('load', () => { if (++loads > 1) renew(st, doctype); });
  st.wait = setTimeout(() => { if (!st.ready && st.html != null && !retried) renew(st, doctype, true); }, 10000); // once: offline, a new frame would not load either
  views.append(f);
  return st;
}
function renew(st, doctype, retried = false) {
  if (frames.get(doctype) !== st) return;
  clearTimeout(st.wait);
  const again = active === st ? st.html : null;
  st.f.remove(); frames.delete(doctype);
  if (active === st) active = null;
  frameFor(doctype, retried);
  if (again != null) showFrame(again, doctype);
}
function hideFrames() { active = null; for (const st of frames.values()) { st.f.hidden = true; st.f.classList.remove('xv-measure'); st.shown = false; st.pending = null; st.f.dataset.shown = '0'; } }
function showFrame(html, doctype) {
  hideFrames();
  const st = active = frameFor(doctype);
  // drawn first out of the flow (absolute, invisible, 1 px high, the width it will have) so the frame can measure the
  // result; it takes its place when it says it has drawn it, at the result's height
  st.f.hidden = false; st.f.classList.add('xv-measure'); st.f.style.height = '';
  st.pending = html; st.html = html;
  if (st.ready) { st.f.contentWindow.postMessage(forFrame(html), '*'); st.pending = null; }
}
window.addEventListener('message', (e) => {
  const st = [...frames.values()].find((x) => e.source === x.f.contentWindow);
  if (!st || !e.data || typeof e.data !== 'object') return;
  if (e.data.ready) { st.ready = true; if (st.pending != null) { st.f.contentWindow.postMessage(forFrame(st.pending), '*'); st.pending = null; } }
  else if (e.data.shown && st === active) {
    // the frame as tall as the result (from 120 px up to 75% of the window, at most 900 px; a longer result scrolls
    // inside it); it appears only now, so the page moves once, right after Show document
    const h = Number(e.data.height) || 0, max = Math.min(Math.round(innerHeight * 0.75), 900);
    st.f.style.height = `${Math.max(120, Math.min(Math.ceil(h) + 2, max))}px`;
    st.f.classList.remove('xv-measure'); st.shown = true; st.f.dataset.shown = '1';
  }
  else if (typeof e.data.link === 'string' && st === active) {
    const href = e.data.link.slice(0, 2048);
    const box = document.getElementById('xv-link');
    if (!box) return;
    const web = /^(https?:|mailto:)/i.test(href.trim());
    box.replaceChildren(fmt(T.xvLink, { href }), ' ', web ? el('a', { href: href.trim(), rel: 'noopener noreferrer nofollow', target: '_blank' }, T.xvLinkOpen) : T.xvLinkNot);
  }
});

// the tree of a document without a stylesheet: built from the worker's copy in a fixed vocabulary
// (TREE_SHEET), level by level as branches are opened
const TEXT_MAX = 2000, KIDS_MAX = 1000, OPEN_FEW = 50; // the root is open; its children too when there are at most OPEN_FEW
function treeNode(n, depth, few = false) {
  const tag = n.tagName;
  const clip = (s) => (s.length > TEXT_MAX ? s.slice(0, TEXT_MAX) + '…' : s);
  if (tag === 'x') return el('li', { class: 'xv-t' }, clip(n.textContent));
  if (tag === 'c') return el('li', { class: 'xv-c' }, `<!--${clip(n.textContent)}-->`);
  if (tag === 'p') return el('li', { class: 'xv-p' }, `<?${n.getAttribute('n')} ${clip(n.textContent)}?>`);
  const name = n.getAttribute('n');
  const attrs = [...n.children].filter((k) => k.tagName === 's' || k.tagName === 'a');
  const kids = [...n.children].filter((k) => k.tagName !== 's' && k.tagName !== 'a');
  const head = [el('span', { class: 'xv-n' }, `<${name}`)];
  for (const a of attrs) head.push(' ', el('span', { class: 'xv-an' }, a.tagName === 's' ? (a.getAttribute('n') ? `xmlns:${a.getAttribute('n')}` : 'xmlns') : a.getAttribute('n')), '="', el('span', { class: 'xv-av' }, clip(a.getAttribute('v'))), '"');
  if (!kids.length) return el('li', {}, ...head, el('span', { class: 'xv-n' }, '/>'));
  if (kids.length === 1 && kids[0].tagName === 'x' && kids[0].textContent.length <= 200) return el('li', {}, ...head, el('span', { class: 'xv-n' }, '>'), el('span', { class: 'xv-tx' }, kids[0].textContent), el('span', { class: 'xv-n' }, `</${name}>`));
  const d = el('details', {}, el('summary', {}, ...head, el('span', { class: 'xv-n' }, '>'), el('span', { class: 'xv-more' }, ` ${fmt(kids.length === 1 ? T.xvKid : T.xvKids, { n: num(kids.length) })}`)));
  const fill = () => {
    if (d.dataset.filled) return; d.dataset.filled = '1';
    const ul = el('ul', {}, ...kids.slice(0, KIDS_MAX).map((k) => treeNode(k, depth + 1, kids.length <= OPEN_FEW)));
    if (kids.length > KIDS_MAX) ul.append(el('li', { class: 'xv-more' }, fmt(T.xvKidsCut, { n: num(KIDS_MAX), total: num(kids.length) })));
    d.append(ul, el('span', { class: 'xv-n' }, `</${name}>`));
  };
  if (depth === 0 || (depth === 1 && few)) { d.open = true; fill(); } else d.addEventListener('toggle', fill, { once: true });
  return el('li', {}, d);
}
function showTree(out, xml, docName) {
  const t = new DOMParser().parseFromString(xml, 'application/xml');
  if (t.querySelector('parsererror')) throw new UserError(fmt(T.xvTreeFailed, { file: docName }));
  const top = [...t.documentElement.children];
  out.append(el('div', { class: 'xv-tree', role: 'region', 'aria-label': fmt(T.xvTreeName, { file: docName }), tabindex: '0' }, el('ul', {}, ...top.map((n) => treeNode(n, 0)))));
  return top.length;
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  hideFrames();
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) await choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const s = settings();
  const doc = c.docs.find((d) => d.name === s.doc) || c.docs[0];
  const p = plan(c.found, doc.name, s.sheet);
  const out = document.getElementById('output');
  const stem = baseName(doc.name);
  for (const x of c.skipped) note(x);
  // a stylesheet that cannot load what it imports stops at once in libxslt: say which files to add instead
  const blocking = p.missing.concat(p.remote).filter((x) => x.how !== 'document');
  if (p.sheet && blocking.length) throw new UserError(fmt(T.xvAddFirst, { list: blocking.map((x) => `${refName(x.href).name || x.href} (${x.how === 'import' ? 'xsl:import' : 'xsl:include'} in ${x.from})`).join(', ') }));
  if (!p.sheet) {
    // no stylesheet to run: the document as a tree, with the reason
    const r = check(await work({ xml: p.texts[doc.name], sheet: TREE_SHEET, sheetName: 'tree.xsl' }), doc.name, true);
    rawResult = null;
    if (!r.ok) throw failed(r, { sheet: doc.name }, doc.name);
    out.append(el('p', { class: 'sl-result' }, fmt(T.xvTreeDone, { file: doc.name })));
    showTree(out, r.content, doc.name);
    if (p.why === 'missing' || p.why === 'remote') note(fmt(p.why === 'remote' ? T.xvRemoteSheet : T.xvMissingSheet, { doc: doc.name, href: p.asked, name: refName(p.asked).name || p.asked }));
    if (p.why === 'css') note(fmt(T.xvCssOnly, { doc: doc.name, list: p.css.join(', ') }));
    return;
  }
  let sheet, sheetName = p.sheet;
  if (p.sheet.startsWith('#')) {
    const id = p.sheet.slice(1);
    const r = check(await work({ xml: p.texts[doc.name], sheet: EMBEDDED_SHEET, sheetName: 'embedded.xsl', params: { id } }), doc.name);
    if (!r.ok) throw failed(r, { sheet: doc.name }, doc.name);
    if (!r.content.trim()) throw new UserError(fmt(T.xvNoEmbedded, { doc: doc.name, id }));
    sheet = r.content; sheetName = doc.name;
  } else sheet = p.texts[p.sheet];
  const files2 = Object.fromEntries(Object.entries(p.texts).map(([n, t]) => [n, t]));
  const r = check(await work({ xml: p.texts[doc.name], sheet, sheetName, files: files2 }), p.sheet);
  if (!r.ok) throw failed(r, p, doc.name);
  if (r.asked.length) note(fmt(T.xvAskedMissing, { list: r.asked.slice(0, 8).join(', ') }));
  if (p.later) note(fmt(T.xvLater, { file: p.sheet, v: p.version }));
  const kind = resultKind(r.mime, r.content);
  const words = (r.log || []).filter((l) => l.level === 'error' || l.level === 'warning');
  if (words.length) note(fmt(T.xvMessages, { n: num(words.length), first: readableLog(words)[0] || '' }));
  const sheetLabel = p.sheet.startsWith('#') ? fmt(T.xvEmbeddedName, { id: p.sheet.slice(1) }) : p.sheet;
  if (!r.content.trim()) { out.append(el('p', { class: 'sl-result' }, fmt(T.xvEmptyResult, { file: sheetLabel, doc: doc.name }))); return; }
  out.append(el('p', { class: 'sl-result' }, fmt(T.xvDone, { file: doc.name, sheet: sheetLabel, ms: num(r.ms) })));
  if (kind === 'text' || kind === 'xml') {
    out.append(el('pre', { class: 'xv-text', tabindex: '0', 'aria-label': fmt(kind === 'text' ? T.xvTextName : T.xvXmlName, { file: doc.name }) }, r.content.length > 2e6 ? r.content.slice(0, 2e6) + '…' : r.content));
    addDownload(new Blob([r.content], { type: kind === 'text' ? 'text/plain;charset=utf-8' : 'application/xml;charset=utf-8' }), kind === 'text' ? `${stem}.txt` : `${stem}-result.xml`, kind === 'text' ? T.xvSaveText : T.xvSaveXml);
    if (kind === 'xml') note(T.xvXmlResult);
    return;
  }
  // HTML: safeHtml first (nothing runs, nothing is fetched), then the frame
  const view = safeHtml(r.content, { showLinkUrls: false, linkTarget: null });
  if (view.error) throw new UserError(fmt(T.xvTooBigToShow, { file: doc.name }), JSON.stringify(view.error));
  const doctype = kind === 'xhtml' ? '<!DOCTYPE html>' : leadingDoctype(r.content);
  for (const s of leftNotes(view)) note(s);
  const title = titleOf(r.content);
  const safeDoc = `${doctype || ''}\n<html><head><meta charset="utf-8"><title>${title.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</title></head><body>\n${view.html}\n</body></html>\n`;
  addDownload(new Blob([safeDoc], { type: 'text/html;charset=utf-8' }), `${stem}.html`, T.xvSaveSafe);
  out.append(el('div', { class: 'xv-actions' }, el('button', { type: 'button', class: 'btn', id: 'xv-print' }, T.xvPrint), el('button', { type: 'button', class: 'btn', id: 'xv-raw', 'aria-describedby': 'xv-raw-warn' }, T.xvSaveRaw)));
  out.append(el('p', { class: 'hint', id: 'xv-raw-warn' }, T.xvRawWarn));
  out.append(el('p', { class: 'hint', id: 'xv-link', 'aria-live': 'polite' }));
  showFrame(view.pictureStyle + view.html, doctype);
  rawResult = { text: r.content, name: `${stem}-as-made.html` };
}, { autoSave: false }));
document.getElementById('output').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'xv-print') { if (active && active.shown) active.f.contentWindow.postMessage({ print: true }, '*'); }
  else if (b.id === 'xv-raw' && rawResult) {
    const url = URL.createObjectURL(new Blob([rawResult.text], { type: 'application/octet-stream' }));
    const a = el('a', { href: url, download: rawResult.name }); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    setStatus(fmt(T.xvRawSaved, { file: rawResult.name }), 'ok');
  }
});
