import { T, el, fmt, filePicker, run, addDownload, afterLoad, UserError } from '../common.js';
import { workerJobs, progressLine } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { LIMITS, report } from '../pdf-sig-report.js';

// PDF Signature Check. The person picks one PDF; a worker (src/pdf-sig-worker.js with src/pdf-sig.js) reads it in
// slices, finds each signature, hashes the bytes each one signed and checks each signature value with the key of the
// certificate inside it. The page shows one card per signature, in the order they were signed. Each card's first two
// lines are kept apart on purpose: whether the signed bytes are still the bytes the signature was made over, and
// whether the signature value fits the certificate's key; no line says "valid". What a certificate or the signature
// dictionary says is labelled as theirs. The box "Not checked here" stays on the page: trust, revocation, law, identity.
// Reading and hashing show counted progress and have Stop (src/heavy.js). Every value from the file reaches the page as
// text (textContent through el()), never as HTML. The result can be saved as JSON with the same values.
const num = (n) => Number(n).toLocaleString('en-US');
const count = (n, key) => { const [one, many] = T['psNoun' + key].split('|'); return `${num(n)} ${n === 1 ? one : many}`; };
const mib = (n) => `${num(Math.round(n / 1048576))} MiB`;
const mb = (n) => (n / 1e6).toFixed(n >= 1e8 ? 0 : 1);
const QUIET = 120000;
const VERSION = '1';
const jobs = workerJobs(import.meta.resolve('../pdf-sig-worker.js'), { quiet: QUIET });
afterLoad(() => { if (!(navigator.connection && navigator.connection.saveData)) jobs.warm(); });

// the box "Not checked here" (#psc-not) is in the page as built (tools.mjs note, build.mjs optionsNote), before and after a file

// ---------- words for codes ----------
const WHY = { empty: 'psEmpty', 'not-pdf': 'psNotPdf', memory: 'psMemory', unreadable: 'psUnreadable', time: 'psTime', crashed: 'psCrashed', engine: 'psEngine', failed: 'psFailed' };
function fileWhy(file, code) {
  if (code === 'too-big') return fmt(T.psTooBig, { file, limit: mib(LIMITS.file) });
  return fmt(T[WHY[code] || 'psFailed'], { file, minutes: num(QUIET / 60000) });
}
const RANGE = { 'gap-elsewhere': 'psRangeGapElsewhere', count: 'psRangeCount', 'not-whole': 'psRangeNotWhole', negative: 'psRangeNegative', 'not-from-start': 'psRangeNotFromStart', overlap: 'psRangeOverlap', 'past-end': 'psRangePastEnd', gap: 'psRangeGap', 'no-contents': 'psRangeNoContents', 'contents-not-hex': 'psRangeNotHex', twice: 'psRangeTwice' };
const UNREAD = (code) => fmt(T.psUnread, { why: T.psUnreadWhy[code] || T.psUnreadWhy.read });
function docWhy(d) {
  const i = d.info || {};
  if (d.why === 'range') return fmt(T[RANGE[i.problem]] || T.psRangeOther, { n: num(i.n || 0), gap: count(i.gap || 0, 'Byte'), contents: count(i.contents || 0, 'Byte'), extra: count(i.extra || 0, 'Byte'), from: num(i.from || 0), to: num(i.to || 0), cs: num(i.cs || 0), ce: num(i.ce || 0) });
  if (d.why === 'digest') return fmt(T.psDocDigest, { digest: i.digest });
  if (d.why === 'budget') return fmt(T.psDocBudget, { limit: mib(LIMITS.hashed) });
  if (d.why === 'unread') return UNREAD(i.code);
  return T['psDoc_' + d.why.replace(/-/g, '_')] || T.psDocOther;
}
function sigWhy(s) {
  const i = s.info || {};
  if (s.why === 'unread') return UNREAD(i.code);
  if (s.why === 'too-much') return fmt(T.psSig_too_much, { limit: mib(LIMITS.whole) });
  return fmt(T['psSig_' + (s.why || 'other').replace(/-/g, '_')] || T.psSig_other, { alg: i.alg || s.alg || '', key: i.key || '', hash: i.hash || '', mgf: i.mgf || '', curve: i.curve || '' });
}
const algLine = (s) => [s.alg, s.hash, s.bits ? fmt(T.psBits, { n: num(s.bits) }) : ''].filter(Boolean).join(', ');

// ---------- the two answers ----------
function docChip(c, size) {
  const d = c.doc;
  let text;
  if (d.state === 'same') text = T.psDocSame;
  else if (d.state === 'added') {
    // only later signatures (and their fields and cross-reference data) after it, when that is sure; else other changes
    const r = c.range.revisions;
    text = fmt(!r || !r.count ? T.psDocAddedNoRev : c.range.added === 'signatures' ? T.psDocAddedSigs : T.psDocAdded, { bytes: count(c.range.after, 'Byte'), revs: count(r ? r.count : 0, 'Revision') });
  } else if (d.state === 'differ') text = T.psDocDiffer;
  else text = fmt(T.psDocCannot, { why: docWhy(d) });
  // the digest agrees, but the value that signs it does not fit the certificate: the line does not say who made it
  if ((d.state === 'same' || d.state === 'added') && c.sig.state === 'nomatch') text += ' ' + T.psDocWhoNot;
  void size;
  return el('p', { class: `psc-chip psc-${d.state}`, 'data-state': d.state, 'data-chip': 'doc' }, el('span', { class: 'psc-chip-k' }, T.psDocLabel), ' ', text);
}
function sigChip(c) {
  const s = c.sig;
  let text;
  const by = c.kind === 'doc-timestamp' ? T.psSigByTsa : T.psSigByCert;
  if (s.state === 'match') text = fmt(T.psSigMatch, { by, alg: algLine(s) });
  else if (s.state === 'nomatch') text = fmt(T.psSigNoMatch, { by, alg: algLine(s), why: s.why ? ' ' + (T['psNoMatch_' + s.why.replace(/-/g, '_')] || '') : '' });
  else text = fmt(T.psSigCannot, { why: sigWhy(s) });
  return el('p', { class: `psc-chip psc-${s.state}`, 'data-state': s.state, 'data-chip': 'sig' }, el('span', { class: 'psc-chip-k' }, T.psSigLabel), ' ', text);
}

// ---------- the facts ----------
const row = (k, ...v) => [el('dt', {}, k), el('dd', {}, ...v)];
const KINDS = ['sigfield', 'field', 'annotation', 'page', 'signature', 'catalog', 'objstm', 'xref', 'other', 'unsorted'];
function revisionLine(rev, i) {
  const kinds = KINDS.filter((k) => rev.kinds[k]).map((k) => fmt(T.psKind[k], { n: num(rev.kinds[k]) }));
  return fmt(T.psRevision, { n: num(i + 1), objects: count(rev.objects, 'Object'), kinds: kinds.length ? ` (${kinds.join(', ')})` : '' });
}
function certRows(s, kind) {
  const out = [];
  const nameBits = [s.name && fmt(T.psCertCn, { v: s.name }), s.org && fmt(T.psCertO, { v: s.org }), s.unit && fmt(T.psCertOu, { v: s.unit }), s.country && fmt(T.psCertC, { v: s.country }), s.email && fmt(T.psCertEmail, { v: s.email })].filter(Boolean);
  out.push(...row(kind === 'doc-timestamp' ? T.psTsaSays : T.psCertSays, nameBits.length ? nameBits.join('; ') : s.subject || T.psNone));
  out.push(...row(T.psIssuer, s.issuer || T.psNone));
  out.push(...row(T.psSerial, el('code', { class: 'psc-hex' }, s.serial || T.psNone)));
  out.push(...row(T.psValidity, fmt(T.psValidityText, { from: s.notBefore || '?', to: s.notAfter || '?' })));
  out.push(...row(T.psKey, s.key || T.psNone));
  if (s.keyUsage && s.keyUsage.length) out.push(...row(T.psKeyUsage, s.keyUsage.join(', ')));
  if (s.eku && s.eku.length) out.push(...row(T.psEku, s.eku.join(', ')));
  return out;
}
function chainText(ch) {
  const head = fmt(T.psChainHead, { n: count(ch.included, 'Cert'), linked: num(ch.linked) });
  const end = { 'self-signed': T.psChainSelf, 'self-bad': T.psChainSelfBad, 'self-unchecked': T.psChainSelfUnchecked, 'issuer-missing': T.psChainMissing, 'issuer-key': T.psChainKey, 'issuer-unchecked': T.psChainUnchecked, loop: T.psChainLoop }[ch.end] || '';
  return `${head} ${fmt(end, { name: ch.endName || '?' })} ${T.psChainNoTrust}`;
}
function card(c, i, all, res) {
  const head = fmt(c.kind === 'doc-timestamp' ? T.psCardTsHead : T.psCardHead, { i: num(i + 1), n: num(all), name: c.signer && c.signer.name ? c.signer.name : T.psNoName, sub: c.subFilter || T.psNoSub });
  const id = `psc-card-${i + 1}`;
  const facts = [];
  // the signed range
  const v = c.range.values;
  if (v && v.length === 4 && v.every((x) => Number.isFinite(x))) facts.push(...row(T.psRange, fmt(T.psRangeText, { a: num(v[1]), b: num(v[2]), c: num(v[2] + v[3]), size: num(res.size) })));
  else facts.push(...row(T.psRange, fmt(T.psRangeRaw, { v: (v || []).map((x) => (x === null ? '?' : String(x))).join(' ') })));
  if (c.range.ok) {
    const r = c.range.revisions;
    if (c.range.after === 0) facts.push(...row(T.psReach, T.psReachYes));
    else {
      const lines = [fmt(r && r.count ? T.psReachNo : T.psReachNoRev, { bytes: count(c.range.after, 'Byte'), revs: count(r ? r.count : 0, 'Revision') })];
      if (r && r.listed) { r.list.forEach((x, k) => lines.push(revisionLine(x, k))); if (r.tail && r.tail.objects) lines.push(fmt(T.psRevisionTail, { objects: count(r.tail.objects, 'Object') })); if (r.more) lines.push(fmt(T.psObjectsMore, { n: num(r.more) })); }
      else if (r) lines.push(fmt(T.psRevisionsNotListed, { limit: mib(LIMITS.after) }));
      facts.push(...row(T.psReach, ...lines.flatMap((x, k) => (k ? [el('br'), x] : [x]))));
    }
  }
  // digests
  if (c.doc.stored || c.doc.computed) {
    const short = (h) => (h ? `${h.slice(0, 16)}…` : T.psNone);
    facts.push(...row(fmt(T.psDigests, { digest: c.doc.digest || '' }), el('details', { class: 'psc-dig' }, el('summary', {}, fmt(T.psDigestShort, { stored: short(c.doc.stored), computed: short(c.doc.computed) })),
      el('p', {}, T.psDigestStored, ' ', el('code', { class: 'psc-hex' }, c.doc.stored || T.psNone)), el('p', {}, T.psDigestMade, ' ', el('code', { class: 'psc-hex' }, c.doc.computed || T.psNone)))));
  }
  // the certificate
  if (c.signer) {
    facts.push(...certRows(c.signer, c.kind));
    if (c.kind !== 'doc-timestamp') facts.push(...row(T.psSelf, c.selfSigned === 'yes' ? T.psSelfYes : c.selfSigned === 'names-itself' ? T.psSelfNames : T.psSelfNo));
  }
  if (c.chain) facts.push(...row(T.psChain, chainText(c.chain)));
  // times
  if (c.times) {
    if (c.kind !== 'doc-timestamp') facts.push(...row(T.psTimeSigner, c.times.signer || T.psTimeNone));
    if (c.times.dict) facts.push(...row(T.psTimeDict, c.times.dict));
    const t = c.times.tsa;
    if (c.kind === 'doc-timestamp' && t) facts.push(...row(T.psTimeTsa, t.time || T.psNone));
    else if (t && t.unread) facts.push(...row(T.psTimeTsa, fmt(T.psTsaUnread, { why: T.psUnreadWhy[t.unread] || T.psUnreadWhy.read })));
    else if (t) facts.push(...row(T.psTimeTsa, fmt(T.psTsaText, { time: t.time || '?', covers: t.covers === true ? T.psYes : t.covers === false ? T.psNo : fmt(T.psTsaCoversCannot, { alg: t.coversWhy || '?' }), sig: t.sig ? (t.sig.state === 'match' ? T.psTsaSigMatch : t.sig.state === 'nomatch' ? T.psTsaSigNoMatch : fmt(T.psTsaSigCannot, { why: sigWhy(t.sig) })) : '', name: t.tsa && t.tsa.name ? t.tsa.name : T.psNoName })));
    else if (c.kind !== 'doc-timestamp') facts.push(...row(T.psTimeTsa, T.psTsaNone));
  }
  // revocation data inside
  if (c.revocation) {
    const rv = c.revocation, any = rv.crls + rv.ocsp + rv.other + rv.signedData;
    facts.push(...row(T.psRevocation, any ? fmt(T.psRevocationText, { crls: count(rv.crls + rv.signedData, 'Crl'), ocsp: count(rv.ocsp, 'Ocsp'), other: rv.other ? fmt(T.psRevocationOther, { n: num(rv.other) }) : '' }) : T.psRevocationNone));
  }
  // certification
  if (c.docmdp) facts.push(...row(T.psDocMdp, c.docmdp.p === 1 || c.docmdp.p === 2 || c.docmdp.p === 3 ? T.psDocMdpP[c.docmdp.p] : c.docmdp.given ? fmt(T.psDocMdpOther, { p: String(c.docmdp.p) }) : c.docmdp.read ? T.psDocMdpNoP : T.psDocMdpUnread));
  // what the dictionary says
  const d = c.dict;
  const dictBits = [d.name && fmt(T.psDictName, { v: d.name }), d.reason && fmt(T.psDictReason, { v: d.reason }), d.location && fmt(T.psDictLocation, { v: d.location }), d.contact && fmt(T.psDictContact, { v: d.contact })].filter(Boolean);
  if (dictBits.length) facts.push(...row(T.psDictSays, dictBits.join('; '), d.name && c.signer && c.signer.name && d.name !== c.signer.name ? el('span', { class: 'psc-differ' }, ' ', fmt(T.psDictNameDiffers, { cert: c.signer.name })) : ''));
  // weak algorithms and notes
  for (const w of c.weak || []) facts.push(...row(T.psWeak, w.code === 'key' ? fmt(T.psWeakKey, { n: num(w.bits) }) : fmt(T.psWeakDigest, { alg: w.alg })));
  for (const nt of c.notes || []) facts.push(...row(T.psNote, fmt(T['psNote_' + nt.code] || T.psNote_other, { n: num(nt.n || 0), bytes: count(nt.n || 0, 'Byte') })));
  return el('section', { class: 'rp-card psc-card', id, 'aria-labelledby': `${id}-h`, 'data-doc': c.doc.state, 'data-sig': c.sig.state },
    el('h2', { id: `${id}-h` }, head),
    docChip(c, res.size), sigChip(c),
    el('dl', { class: 'psc-facts' }, ...facts));
}

function summary(res, name) {
  const sigs = res.cards.filter((c) => c.kind === 'signature').length, ts = res.cards.length - sigs, cert = res.certifications;
  const parts = [];
  if (!res.cards.length) parts.push(fmt(T.psNoSignatures, { file: name }));
  else {
    const kinds = [sigs && count(sigs, 'Sig'), cert && fmt(T.psSumCert, { n: count(cert, 'CertSig') }), ts && count(ts, 'DocTs')].filter(Boolean);
    parts.push(fmt(T.psSummary, { file: name, kinds: kinds.join(', '), revs: count(res.eofs, 'Eof') }));
  }
  if (res.over) parts.push(fmt(T.psOver, { limit: num(LIMITS.signatures), places: num(LIMITS.places), n: num(res.over) }));
  if (res.refsCut) parts.push(fmt(T.psRefsCut, { n: num(res.refsCut), limit: num(LIMITS.refs) }));
  if (res.looked) {
    const why = Object.entries(res.whyLooked || {}).map(([k, n]) => fmt(T.psLookedWhy[k] || T.psLookedWhy.other, { n: num(n), limit: mib(LIMITS.contents / 2) }));
    parts.push(fmt(T.psLooked, { n: count(res.looked, 'Place'), why: why.join('; ') }));
  }
  return el('p', { class: 'psc-summary', id: 'psc-summary' }, parts.join(' '));
}

// ---------- choosing a file starts the check ----------
let pickerMade = false, timer = 0;
function later() {
  clearTimeout(timer);
  const go = () => {
    const btn = document.getElementById('run');
    if (btn.disabled) { jobs.stop(); timer = setTimeout(go, 50); return; }
    if (picker.files.length) btn.click();
  };
  timer = setTimeout(go, 0);
}
const picker = filePicker({ accept: 'application/pdf,.pdf', multiple: false, reorder: false, skipped: T.psSkipped, onChange: () => { if (pickerMade) later(); } });
pickerMade = true;

const outName = (name) => `${fileStem(name, { ext: /\.pdf$/i, fallback: 'document' })} (signature report).json`;
document.getElementById('run').addEventListener('click', () => run(async () => {
  const file = picker.files[0];
  if (!file) throw new UserError(T.needFiles);
  if (file.size > LIMITS.file) throw new UserError(fileWhy(file.name, 'too-big'));
  const out = document.getElementById('output');
  const line = progressLine({ id: 'psc-progress', stopId: 'psc-stop', stopLabel: T.psStop, stopClass: 'btn small', onStop: () => jobs.stop() });
  out.append(line.box);
  line.say(fmt(T.psProgressScan, { done: mb(0), total: mb(file.size) }), true);
  let r;
  try {
    r = await jobs.work({ kind: 'check', file }, { onProgress: (p) => {
      const key = { scan: 'psProgressScan', hash: 'psProgressHash', after: 'psProgressAfter', object: 'psProgressAfter' }[p.what] || 'psProgressScan';
      line.say(fmt(T[key], { done: mb(p.done), total: mb(p.total) }), p.done === 0 || p.done === p.total);
    } });
  } finally { line.end(); }
  if (r.error && r.error.code === 'stopped') throw new UserError(T.psStopped);
  if (r.error) throw new UserError(fileWhy(file.name, r.error.code));
  const res = r.result;
  // the report's link first (in view when the run ends), then the summary line and the cards
  const rep = report(res, { file: file.name, version: VERSION, date: new Date().toISOString().slice(0, 10) });
  const a = addDownload(new Blob([JSON.stringify(rep, null, 2) + '\n'], { type: 'application/json' }), outName(file.name), T.psSaveReport);
  a.parentElement.after(el('p', { class: 'hint psc-report-hint' }, T.psReportHint));
  out.append(summary(res, file.name), el('div', { class: 'psc-cards', 'data-result-preview': 'cards' }, ...res.cards.map((c, i) => card(c, i, res.cards.length, res))));
  return { say: (n) => (n > 1 ? fmt(T.psDoneAgain, { n: num(n) }) : T.psDone), kind: 'ok' };
}, { autoSave: false }));
