import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, baseName, progress, setStatus, UserError } from '../common.js';
import { stripLocation, LocError, KIND_LABEL, extOf } from '../location-meta.js';
preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"

// JPG, PNG, WebP, HEIC/HEIF, MOV and MP4. Browsers report HEIC and MOV types differently (or not at all), so the
// file name decides when the type is missing (common.js mimeOf), and the contents are checked before anything is done.
const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif,video/quicktime,video/mp4';
const picker = filePicker({ accept: ACCEPT, multiple: true, reorder: false, skipped: T.slSkipped, onChange: () => {} });

// "Exif GPS 11, IPTC 3: City, Province-State, Country-PrimaryLocationName, XMP 2: GPSLatitude, GPSLongitude": the names
// are given for everything but the Exif GPS directory (all of whose tags go), so a name removed by the broad rule shows
const summary = (removed) => {
  const n = new Map();
  for (const r of removed) { if (!n.has(r.where)) n.set(r.where, []); n.get(r.where).push(r.field); }
  return [...n].map(([k, v]) => { const u = [...new Set(v)]; return k === 'Exif GPS' ? `${k} ${v.length}` : `${k} ${v.length}: ${u.slice(0, 8).join(', ')}${u.length > 8 ? ` (+${u.length - 8})` : ''}`; }).join('; ');
};
// parts of a file this tool does not read: said before the result, without claiming a location is there
const WARN_KEY = { makernote: 'slWarnMakerNote', attached: 'slWarnAttached', comment: 'slWarnComment', track: 'slWarnTrack', gpsbox: 'slWarnGpsBox', unread: 'slWarnUnread' };
const warnText = (r, f) => {
  const parts = r.warnings.filter((w) => WARN_KEY[w]);
  let t = parts.length ? fmt(T.slWarn, { file: f.name, list: parts.map((w) => T[WARN_KEY[w]]).join('; ') }) + ' ' : '';
  if (r.warnings.includes('placefield')) t += fmt(T.slWarnPlaceField, { file: f.name, fields: (r.placeFields || []).join(', ') }) + ' ';
  if (r.warnings.includes('place')) t += fmt(T.slWarnPlace, { file: f.name, places: r.places.map((p) => `"${p}"`).join(', ') }) + ' ';
  return t;
};
function sentence(e, f) {
  const v = { file: f.name };
  if (!(e instanceof LocError)) return null;
  if (e.code === 'empty') return fmt(T.errEmpty, v);
  if (e.code === 'mismatch') return fmt(T.slMismatch, { ...v, real: KIND_LABEL[e.info.real], ext: e.info.ext, realExt: e.info.realExt });
  if (e.code === 'cut') return fmt(T.slCut, v);
  if (e.code === 'unsupported') return fmt(T.slUnsupported, { ...v, why: e.info.why || '' });
  if (e.code === 'left') return fmt(T.slLeft, { ...v, n: e.info.left.length });
  if (e.code === 'left2') return fmt(e.info.value ? T.slLeft2 : T.slLeft2Bin, { ...v, value: e.info.value });
  return fmt(T.slUnknown, v);
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  const out = [], failed = [];
  let none = 0;
  for (const [k, f] of files.entries()) {
    progress(k + 1, files.length);
    if (files.length === 1) setStatus(fmt(T.slWorking, { file: f.name }));
    try {
      const r = await stripLocation(f, f.name);
      // a file without any of the fields this tool reads gets no copy (a renamed copy of the same bytes would read as
      // "cleaned"); its line says so and the original is what the user keeps
      // "none were there" only when nothing was found that this tool could not read; otherwise a sentence that does not reassure
      if (r.unchanged) { none++; document.getElementById('output').append(el('p', { class: 'sl-result' + (r.warnings.length ? ' sl-warn' : '') }, warnText(r, f) + fmt(r.warnings.length ? T.slNoneButUnread : T.slNone, { file: f.name }))); continue; }
      const ext = extOf(f.name) || { jpeg: 'jpg', png: 'png', webp: 'webp', heic: 'heic', video: 'mp4' }[r.kind];
      const name = `${baseName(f.name)}-location-removed.${ext}`;
      const blob = r.blob.type || !f.type ? r.blob : new Blob([r.blob], { type: f.type });
      out.push({ name, blob });
      const a = addDownload(blob, name);
      const said = fmt(r.removed.length === 1 ? T.slFoundOne : T.slFound, { file: f.name, n: r.removed.length, list: summary(r.removed) });
      a.parentElement.append(el('p', { class: 'sl-result' + (r.warnings.length ? ' sl-warn' : '') }, warnText(r, f) + said)); // textContent: file names are never read as HTML
    } catch (e) {
      const s = sentence(e, f);
      if (!s) { console.warn(e); failed.push(fmt(/allocation|memory|array length/i.test(String(e && e.message)) ? T.errMemory : T.errUnknownFile, { file: f.name })); }
      else failed.push(s);
    }
  }
  if (!out.length && failed.length) throw new UserError(failed.join(' ') + (none ? ' ' + fmt(none === 1 ? T.slNoneCountOne : T.slNoneCount, { n: none }) : ''));
  for (const s of failed) note(s);
  if (none) note(fmt(none === 1 ? T.slNoneCountOne : T.slNoneCount, { n: none }));
  if (out.length > 1) await zipAndDownload(out, 'location-removed.zip', note);
}));
