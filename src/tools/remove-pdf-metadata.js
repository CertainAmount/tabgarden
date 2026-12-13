import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, baseName, readPdf, progress, setStatus, humanSize, UserError } from '../common.js';
import { watchSignatures } from '../pdf-sig-notice.js';
import * as PL from '../../vendor/pdf-lib.esm.min.js';
import { readMeta, stripMeta, saveOptions, loadOptions } from '../pdf-meta.js';
preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"

// Remove PDF Metadata: once PDFs are chosen, a table per file shows what each says about itself (document information,
// XMP, file ID, metadata on other parts, comment authors), each with a box to keep or remove it (all ticked). Start
// saves a copy without the ticked ones (src/pdf-meta.js) and reads that copy back, so the table under its link is
// what the saved file holds. Values from the file are only ever put on the page as text (el() appends strings).

// no options above the button (nothing to keep space for while the script loads); the list of what is not removed
// is shown with the tables, once files are chosen
const preview = el('div', { id: 'pm-preview', class: 'pm-preview', hidden: '' });
document.getElementById('run-hint').after(preview); // below the button, as Shift Photo Dates: filling it in does not push the button down

const MAX_SHOWN = 20; // files shown in the table; later ones are saved with everything removed
const choices = new WeakMap(); // File -> { info: Map(key -> checkbox), xmp, parts, authors }
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
const partsText = (p) => [p.metadata && fmt(p.metadata === 1 ? T.pmPartsXmpOne : T.pmPartsXmp, { n: p.metadata }), p.pieceInfo && fmt(p.pieceInfo === 1 ? T.pmPartsAppOne : T.pmPartsApp, { n: p.pieceInfo }), p.thumbs && fmt(p.thumbs === 1 ? T.pmPartsThumbOne : T.pmPartsThumb, { n: p.thumbs })].filter(Boolean).join(', ');
// what is in the file and not removed, said once a file is read (none of these claim that anything personal is there)
const keptNotes = (m, name) => {
  const k = m.keep, out = [];
  if (k.signatures) out.push(fmt(T.pmSigned, { file: name }));
  if (k.layers) out.push(fmt(T.pmLayers, { file: name }));
  // [count, key of the sentence for several, for one]
  for (const [n, many, one] of [[k.attachments, 'pmAttach', 'pmAttachOne'], [k.formFields, 'pmForm', 'pmFormOne'], [k.jpegMeta, 'pmJpeg', 'pmJpegOne'], [k.bookmarks, 'pmBookmarks', 'pmBookmarksOne'],
    [k.structure, 'pmStructure', 'pmStructureOne'], [k.dests, 'pmDests', 'pmDestsOne'], [k.scripts, 'pmScripts', 'pmScriptsOne'], [k.intents, 'pmIntents', 'pmIntentsOne'], [k.commentText, 'pmCommentText', 'pmCommentTextOne'], [k.links, 'pmLinks', 'pmLinksOne']])
    if (n) out.push(fmt(n === 1 ? T[one] : T[many], { file: name, n }));
  return out;
};

// one table: a heading row for each part (document information, XMP, …), then Field, Value and, before saving, Remove
// with a box per row or group. Each data row carries its part in data-part (for the tests).
function table(name, m, { boxes, caption }) {
  const groups = [], ch = { info: new Map(), xmp: null, parts: null, authors: null };
  const cols = boxes ? 3 : 2;
  const box = (label) => el('input', { type: 'checkbox', checked: '', 'aria-label': fmt(T.pmRemoveLabel, { field: label, file: name }) });
  let rows = null;
  const part = (title) => { rows = [el('tr', { class: 'g' }, el('th', { scope: 'rowgroup', colspan: String(cols) }, title))]; groups.push(rows); };
  const row = (field, value, cell) => rows.push(el('tr', {}, el('th', { scope: 'row' }, field), el('td', { class: 'v' }, value), ...(boxes ? [el('td', { class: 'c' }, cell || '')] : [])));
  if (m.info.length) { part(T.pmPartInfo); for (const r of m.info) { const b = boxes && box(r.key); if (b) ch.info.set(r.key, b); row(r.key, r.value, b); } }
  if (m.xmp) {
    part(T.pmPartXmp);
    const b = boxes && box(T.pmPartXmp); ch.xmp = b;
    row(T.pmXmpPacket, m.xmp.bytes == null ? fmt(T.pmXmpUnread, { filters: m.xmp.filters.join(', ') }) : fmt(T.pmXmpBytes, { n: m.xmp.bytes.toLocaleString('en'), filters: m.xmp.filters.length ? ', ' + m.xmp.filters.join(', ') : '' }), b);
    for (const p of m.xmp.props) row(p.name, p.value, boxes ? T.pmWithPacket : '');
  }
  if (m.id) { part(T.pmPartId); row('ID', m.id, boxes ? T.pmIdNew : ''); }
  const pt = partsText(m.parts);
  if (pt) { part(T.pmPartOther); const b = boxes && box(T.pmPartOther); ch.parts = b; row(T.pmOtherField, pt, b); }
  if (m.parts.authors) { part(T.pmPartComments); const b = boxes && box(T.pmPartComments); ch.authors = b; row(T.pmCommentsField, fmt(m.parts.authors === 1 ? T.pmCommentsOne : T.pmComments, { n: m.parts.authors }), b); }
  if (!groups.length) { part(T.pmNothingPart); row('—', T.pmNothing, ''); }
  // the part of each data row, for reading the table back (tests): the heading text of its group
  for (const g of groups) for (const r of g.slice(1)) r.dataset.part = g[0].textContent;
  const head = [T.pmColField, T.pmColValue, ...(boxes ? [T.pmColRemove] : [])];
  const t = el('div', { class: 'table-wrap pd-preview pm-table', role: 'region', tabindex: '0', 'aria-label': caption, ...(boxes ? {} : { 'data-result-preview': 'table' }) }, // the table of the saved copy is the result preview (tools.mjs RESULTS)
    el('table', {}, el('caption', {}, caption), el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { scope: 'col' }, h)))), ...groups.map((g) => el('tbody', {}, ...g))));
  return { t, ch };
}

let shown = 0;
const picker = filePicker({ accept: 'application/pdf', multiple: true, reorder: false, onChange: (fl) => { queueMicrotask(() => draw(fl)); } });
watchSignatures(picker); // a line before Start when a chosen file holds digital signatures
async function draw(fl) {
  const my = ++shown;
  preview.hidden = !fl.length;
  const parts = [];
  for (const f of fl.slice(0, MAX_SHOWN)) {
    let block;
    try {
      const doc = await readPdf(PL.PDFDocument, f, loadOptions);
      const m = readMeta(PL, doc);
      const { t, ch } = table(f.name, m, { boxes: true, caption: fmt(T.pmBefore, { file: f.name }) });
      choices.set(f, ch);
      block = [t, ...keptNotes(m, f.name).map((s) => el('p', { class: 'pd-note pm-warn' }, s))];
    } catch (e) {
      block = [el('p', { class: 'pd-note pm-warn' }, e instanceof UserError ? e.message : fmt(T.errBadPdf, { file: f.name }))];
    }
    if (my !== shown) return; // another choice of files came in while this one was read
    parts.push(...block);
  }
  if (fl.length > MAX_SHOWN) parts.push(el('p', { class: 'pd-note' }, fmt(T.pmMore, { n: fl.length - MAX_SHOWN })));
  parts.push(el('p', { class: 'pd-note', id: 'pm-kept' }, T.pmNotRemoved));
  preview.replaceChildren(...parts);
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  const out = [], failed = [];
  let link;
  for (const [k, f] of files.entries()) {
    progress(k + 1, files.length);
    if (files.length === 1) setStatus(fmt(T.pmWorking, { file: f.name }));
    try {
      const doc = await readPdf(PL.PDFDocument, f, loadOptions);
      const before = readMeta(PL, doc), ch = choices.get(f);
      const pick = ch ? { info: [...ch.info].filter(([, b]) => b.checked).map(([key]) => key), xmp: !!(ch.xmp && ch.xmp.checked), parts: !!(ch.parts && ch.parts.checked), authors: !!(ch.authors && ch.authors.checked) } : { info: true, xmp: true, parts: true, authors: true };
      const done = stripMeta(PL, doc, { ...pick, random });
      const bytes = await doc.save(saveOptions);
      const after = readMeta(PL, await PL.PDFDocument.load(bytes, loadOptions)); // the saved copy, read back
      const name = `${baseName(f.name)}-metadata-removed.pdf`;
      const blob = new Blob([bytes], { type: 'application/pdf' });
      out.push({ name, blob });
      const a = addDownload(blob, name);
      const said = [done.info && fmt(done.info === 1 ? T.pmDoneInfoOne : T.pmDoneInfo, { n: done.info }), done.xmp && T.pmDoneXmp, done.parts && fmt(done.parts === 1 ? T.pmDonePartsOne : T.pmDoneParts, { n: done.parts }), done.authors && fmt(done.authors === 1 ? T.pmDoneAuthorsOne : T.pmDoneAuthors, { n: done.authors })].filter(Boolean);
      const line = fmt(said.length ? T.pmDone : T.pmDoneNothing, { file: f.name, list: said.join(', '), id: done.id ? T.pmDoneId : '', from: humanSize(f.size), to: humanSize(blob.size) });
      const { t } = table(name, after, { boxes: false, caption: fmt(T.pmAfter, { file: name }) });
      a.parentElement.append(el('p', { class: 'pm-result' }, line), t, ...keptNotes(before, f.name).map((s) => el('p', { class: 'pd-note pm-warn' }, s)));
    } catch (e) {
      if (!(e instanceof UserError)) { console.warn(e); failed.push(fmt(/allocation|memory|array length/i.test(String(e && e.message)) ? T.errMemory : T.errUnknownFile, { file: f.name })); continue; }
      failed.push(e.message); if (e.link) link = e.link;
    }
  }
  if (!out.length) throw new UserError(failed.join(' '), undefined, link); // an encrypted file: the link to Unlock PDF
  for (const s of failed) note(s);
  if (out.length > 1) await zipAndDownload(out, 'metadata-removed.zip', note);
}));
