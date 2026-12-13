import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, baseName, withFile, UserError, unlockLink } from '../common.js';
import { watchSignatures } from '../pdf-sig-notice.js';
import * as PL from '../../vendor/cantoo-pdf-lib.esm.min.js';
import { protect, utf8Length } from '../pdf-password.js';

// Protect PDF: an open password (typed twice) and, optionally, a permissions password with what it allows. AES-256
// (revision 6). The passwords stay in their fields: they are not logged, put in the address, stored, or written into
// any message; the fields ask browsers not to fill them in or offer them later (new-password).

const opts = document.getElementById('options');
const field = (id, label, hint) => {
  const i = el('input', { id, type: 'password', autocomplete: 'new-password', spellcheck: 'false', autocapitalize: 'off', ...(hint ? { 'aria-describedby': id + '-hint' } : {}) });
  return [el('label', { class: 'wide' }, label + ' ', i), i];
};
const [l1, pw1] = field('pw1', T.ptOpen, true), [l2, pw2] = field('pw2', T.ptAgain), [l3, pw3] = field('pw3', T.ptOwner, true);
const short = el('p', { id: 'pw1-hint', class: 'hint' }, T.ptOpenHint);
const box = (id, label) => { const c = el('input', { id, type: 'checkbox', checked: '' }); return [el('label', { class: 'check' }, c, ' ' + label), c]; };
const [b1, allowPrint] = box('pt-print', T.ptAllowPrint), [b2, allowCopy] = box('pt-copy', T.ptAllowCopy), [b3, allowEdit] = box('pt-edit', T.ptAllowEdit);
opts.append(l1, short, l2, el('fieldset', { class: 'pt-perms' }, el('legend', {}, T.ptPerms), l3, el('p', { id: 'pw3-hint', class: 'hint' }, T.ptOwnerHint), b1, b2, b3));
preloadZip();
// a length note only (no strength score): how many characters, under 8
pw1.addEventListener('input', () => {
  const n = [...pw1.value].length;
  short.textContent = n > 0 && n < 8 ? fmt(T.ptShort, { n }) : T.ptOpenHint;
  short.classList.toggle('warn', n > 0 && n < 8);
});

const picker = filePicker({ accept: 'application/pdf', multiple: true, reorder: false, onChange: () => {} });
watchSignatures(picker); // a line before Start when a chosen file holds digital signatures

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const fl = picker.files;
  if (!fl.length) throw new UserError(T.needFile);
  const user = pw1.value, owner = pw3.value;
  if (!user) throw new UserError(T.ptErrEmpty);
  if (user !== pw2.value) throw new UserError(T.ptErrAgain);
  if (utf8Length(user) > 127 || utf8Length(owner) > 127) throw new UserError(T.ptErrLong);
  const all = allowPrint.checked && allowCopy.checked && allowEdit.checked;
  if (!all && !owner) throw new UserError(T.ptErrOwner);
  if (owner && owner === user) throw new UserError(T.ptErrSame);
  const perms = { printing: allowPrint.checked ? 'highResolution' : false, copying: allowCopy.checked, contentAccessibility: true,
    modifying: allowEdit.checked, annotating: allowEdit.checked, fillingForms: allowEdit.checked, documentAssembly: allowEdit.checked };
  const done = [], refused = [];
  for (const f of fl) {
    const r = await withFile(f, 'pdfRead', async () => protect(PL, new Uint8Array(await f.arrayBuffer()), { userPassword: user, ownerPassword: owner, permissions: perms }));
    if (r.refuse) { refused.push(fmt(T.ptEncrypted, { file: f.name })); continue; }
    done.push({ name: `${baseName(f.name)}-protected.pdf`, blob: new Blob([r.bytes], { type: 'application/pdf' }) });
    if (r.signed) note(fmt(T.ptSigned, { file: f.name }));
  }
  if (!done.length) throw new UserError(refused.join(' '), undefined, unlockLink());
  for (const m of refused) note(m);
  note(owner ? T.ptKeepBoth : T.ptKeep);
  for (const d of done) addDownload(d.blob, d.name);
  if (done.length > 1) await zipAndDownload(done, 'protected-pdfs.zip', note);
}));
