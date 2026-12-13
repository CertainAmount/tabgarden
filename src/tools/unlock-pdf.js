import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, baseName, withFile, UserError } from '../common.js';
import { watchSignatures } from '../pdf-sig-notice.js';
import * as PL from '../../vendor/cantoo-pdf-lib.esm.min.js';
import { inspect, unlock } from '../pdf-password.js';

// Unlock PDF: one password field for the chosen PDFs. A file is decrypted only with the password typed here (or the
// empty one when it opens without a password). Restrictions on printing, copying or editing come off only when the
// typed password passes this site's own owner-password check (src/pdf-password.js); otherwise the copy keeps them.
// The password stays in the field: it is not logged, put in the address, stored, or written into any message.

const opts = document.getElementById('options');
const pw = el('input', { id: 'pw', type: 'password', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', 'aria-describedby': 'pw-hint' });
const files = el('ul', { id: 'pw-files', class: 'pw-files' });
opts.append(el('label', { class: 'wide' }, T.ulPassword + ' ', pw), el('p', { id: 'pw-hint', class: 'hint' }, T.ulPasswordHint), files);
preloadZip();

const list = (keys) => keys.map((k) => T['ulR_' + k]).join(', ');
// the line shown for a file once it is chosen: what protection it has, and what this page needs for it
function stateLine(name, s) {
  if (!s.encrypted) return fmt(T.ulStatePlain, { file: name });
  if (s.refuse) return refuseText(name, { refuse: s.refuse, name: s.name, why: s.why });
  const k = s.opens ? (s.restricted.length ? (s.kind === 'standard' ? 'ulStateOwner' : 'ulStateOwner256') : 'ulStateNothing') : s.restricted.length ? 'ulStateOpenLocked' : 'ulStateOpen';
  return fmt(T[k], { file: name, cipher: s.cipher, list: list(s.restricted) });
}
function refuseText(name, r) {
  const v = { file: name, list: r.restricted ? list(r.restricted) : '', cipher: r.cipher || '', name: r.name || '', why: r.why || '' };
  return fmt({ notEncrypted: T.ulNotEncrypted, certificate: T.ulCertificate, handler: T.ulHandler, unsupported: T.ulUnsupported, needPassword: T.ulNeedPassword, wrong: T.ulWrong,
    ownerNeeded: T.ulOwnerNeeded, notOwner: T.ulNotOwner, aes256Restricted: T.ulAes256Restricted, tampered: T.ulTampered }[r.refuse], v);
}

let shown = 0;
const picker = filePicker({ accept: 'application/pdf', multiple: true, reorder: false, onChange: async (fl) => {
  const my = ++shown;
  files.replaceChildren();
  for (const f of fl.slice(0, 20)) {
    let line;
    try { line = stateLine(f.name, await withFile(f, 'pdfRead', async () => inspect(PL, new Uint8Array(await f.arrayBuffer())))); } catch (e) { line = e instanceof UserError ? e.message : fmt(T.errBadPdf, { file: f.name }); }
    if (my !== shown) return;
    files.append(el('li', {}, line));
  }
} });
watchSignatures(picker); // a line before Start when a chosen file holds digital signatures

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const fl = picker.files;
  if (!fl.length) throw new UserError(T.needFile);
  const typed = pw.value, done = [], refused = [];
  for (const f of fl) {
    const r = await withFile(f, 'pdfRead', async () => unlock(PL, new Uint8Array(await f.arrayBuffer()), typed));
    if (r.refuse) { refused.push(refuseText(f.name, r)); continue; }
    const name = `${baseName(f.name)}-unlocked.pdf`;
    done.push({ name, blob: new Blob([r.bytes], { type: 'application/pdf' }) });
    if (r.mode === 'kept') note(fmt(r.aes256 ? T.ulKept256 : T.ulKept, { file: f.name, list: list(r.restricted) }));
    else note(fmt(r.mode === 'full' ? (r.alsoOpens ? T.ulFullBoth : T.ulFull) : T.ulNoRestrictions, { file: f.name, cipher: r.cipher }));
  }
  if (!done.length) throw new UserError(refused.join(' '));
  for (const m of refused) note(m);
  for (const d of done) addDownload(d.blob, d.name);
  if (done.length > 1) await zipAndDownload(done, 'unlocked-pdfs.zip', note);
}));
