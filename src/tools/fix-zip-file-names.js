import { T, el, fmt, filePicker, run, addDownload, baseName, UserError } from '../common.js';
import { readZip, fileSource, plan, build, verify, ZipError, ENCODINGS, shownName } from '../zip-names.js';

// One ZIP. Choosing it reads only its directory (the end of the file and each entry's header, not the compressed
// data) and shows which names change; Start writes the copy from new headers and slices of the original file.
const ENC_KEY = { 'utf-8': 'znEncUtf8', 'euc-kr': 'znEncKo', shift_jis: 'znEncJa', gbk: 'znEncZh', big5: 'znEncTw', ibm866: 'znEncRu', cp437: 'znEncUs' };
const WHY_KEY = { c1: 'znWhyC1', encoding: 'znWhyEnc', cut: 'znWhyCut', nfc: 'znWhyNfc', 'unicode-path': 'znWhyUpath', junk: 'znWhyJunk', 'same-folder': 'znWhyDir', renamed: 'znWhyRenamed', unsafe: 'znWhyUnsafe', undecodable: 'znWhyBad' };
const SHOWN = 200;
const opts = document.getElementById('options');
let current = null; // { file, zip | error, encoding, dropJunk }

function sentence(e, f) {
  if (!(e instanceof ZipError)) return null;
  const v = { file: f.name, why: e.info.why || '' };
  return fmt({ empty: T.errEmpty, notzip: T.znNotZip, cut: T.znCut, split: T.znSplit, broken: T.znBroken, unsupported: T.znUnsupported, 'nothing-left': T.znNothingLeft }[e.code] || T.znBroken, v);
}
const encName = (enc) => T[ENC_KEY[enc || 'utf-8']] || enc;
const settings = () => ({ encoding: document.getElementById('zn-enc')?.value || 'auto', dropJunk: document.getElementById('zn-junk')?.checked ?? true });

// The choice and the box are made once per file; a change to them draws only the summary and the list again, so
// focus and the screen reader's place stay on the control that was changed.
function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) { opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.znReading, { file: c.file.name }))); return; }
  if (c.error) { opts.replaceChildren(el('p', { class: 'zn-err' }, c.error)); return; }
  const legacy = plan(c.zip).legacy;
  const enc = el('select', { id: 'zn-enc' },
    el('option', { value: 'auto' }, fmt(T.znAuto, { how: legacy ? fmt(T.znAutoBoth, { enc: encName(legacy) }) : T.znEncUtf8 })),
    ...ENCODINGS.map((x) => el('option', { value: x }, encName(x))));
  const junk = el('input', { id: 'zn-junk', type: 'checkbox' }); junk.checked = true;
  opts.replaceChildren(el('p', { class: 'zn-summary', id: 'zn-sum' }), el('label', { class: 'wide' }, T.znEncLabel, ' ', enc), el('label', {}, junk, ' ', T.znJunk), el('div', { class: 'zn-list', id: 'zn-list' }));
  list();
}
function list() {
  const c = current, was = settings(), p = plan(c.zip, was);
  const changes = p.rows.filter((r) => r.why.length || r.c1);
  const fixes = p.rows.filter((r) => !r.drop && r.nameChanged).length;
  document.getElementById('zn-sum').textContent = fmt(T.znSummary, { file: c.file.name, n: c.zip.entries.length.toLocaleString('en-US'), fix: fixes.toLocaleString('en-US'), junk: p.junk.toLocaleString('en-US') });
  const kids = [];
  if (p.legacy || was.encoding !== 'auto') kids.push(el('p', { class: 'hint' }, T.znGuessNote));
  if (p.unsafe.length) kids.push(el('p', { class: 'zn-err' }, fmt(T.znUnsafe, { file: c.file.name, n: p.unsafe.length, names: p.unsafe.slice(0, 3).map((r) => `"${r.after ?? r.before}"`).join(', ') })));
  const some = (list) => list.slice(0, 5).map((r) => `"${shownName(r.after)}"`).join(', ') + (list.length > 5 ? ', …' : '');
  if (p.control.length) kids.push(el('p', { class: 'hint' }, fmt(T.znControl, { n: p.control.length }) + ' ' + some(p.control)));
  if (p.c1.length) kids.push(el('p', { class: 'zn-err' }, fmt(T.znC1, { n: p.c1.length, names: some(p.c1) })));
  if (p.tooLong.length) kids.push(el('p', { class: 'zn-err' }, fmt(T.znUnsupported, { file: c.file.name, why: T.znTooLong })));
  if (!p.kept) kids.push(el('p', { class: 'zn-err' }, fmt(T.znNothingLeft, { file: c.file.name })));
  if (p.undecodable.length) kids.push(el('p', { class: 'zn-err' }, fmt(T.znUndecodable, { file: c.file.name, n: p.undecodable.length, enc: encName(was.encoding === 'auto' ? p.legacy : was.encoding) })));
  if (!changes.length) kids.push(el('p', { class: 'zn-summary' }, fmt(T.znNothing, { file: c.file.name })));
  else {
    // a name read by the automatic guess in an old code page is marked as a guess, at the start of its Change cell
    const why = (r) => { const t = r.why.map((w) => fmt(T[WHY_KEY[w]], { enc: encName(r.read) })).join('; ') + (r.falseFlag ? '; ' + T.znWhyFalseFlag : '');
      const c1 = r.c1 ? [el('strong', { class: 'zn-c1' }, T.znWhyC1), '; '] : [];
      return r.guessed && r.read !== 'utf-8' && r.why.includes('encoding') ? [...c1, el('strong', {}, T.znGuessed), ' ', t] : [...c1, t]; };
    const body = changes.slice(0, SHOWN).map((r) => el('tr', {}, el('td', {}, shownName(r.before) ?? ''), el('td', {}, r.drop ? '—' : shownName(r.after) ?? '?'), el('td', {}, ...why(r))));
    kids.push(el('div', { class: 'zn-table' }, el('table', {}, el('caption', {}, fmt(T.znCaption, { n: changes.length.toLocaleString('en-US') })),
      el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, T.znColNow), el('th', { scope: 'col' }, T.znColAfter), el('th', { scope: 'col' }, T.znColWhy))), el('tbody', {}, ...body))));
    if (changes.length > SHOWN) kids.push(el('p', { class: 'hint' }, fmt(T.znMore, { n: (changes.length - SHOWN).toLocaleString('en-US') })));
  }
  document.getElementById('zn-list').replaceChildren(...kids);
}
opts.addEventListener('change', (e) => { if (e.target.id === 'zn-enc' || e.target.id === 'zn-junk') list(); });

async function choose(files) {
  const f = files[0];
  if (!f) { current = null; draw(); return; }
  const c = { file: f, reading: true };
  current = c; draw();
  c.ready = (async () => {
    try { c.zip = await readZip(fileSource(f)); } catch (e) {
      c.error = sentence(e, f) || fmt(/allocation|memory|array length/i.test(String(e && e.message)) ? T.errMemory : T.errUnknownFile, { file: f.name });
      if (!(e instanceof ZipError)) console.warn(e);
    }
    c.reading = false;
    if (current === c) draw();
  })();
}
// The copy as one Blob: new header bytes and slices of the original file. A ZIP of many small files would give a
// Blob of hundreds of thousands of pieces, which made the browser use about 3 GB for 70,000 entries (measured
// 2026-11-30), so pieces under 64 KB are copied into 4 MB blocks, up to 128 MB in all; larger pieces, and the rest
// once that budget is spent, stay slices of the file and are not read here.
async function toBlob(parts, file) {
  const src = fileSource(file), out = [];
  let buf = [], len = 0, packed = 0;
  const flush = () => { if (!len) return; const u = new Uint8Array(len); let o = 0; for (const b of buf) { u.set(b, o); o += b.length; } out.push(u); buf = []; len = 0; };
  for (const x of parts) {
    if (!Array.isArray(x)) { buf.push(x); len += x.length; }
    else if (x[1] - x[0] < 1 << 16 && packed < 128 << 20) { buf.push((await src.read(x[0], x[1] - x[0], 4 << 20)).slice()); len += x[1] - x[0]; packed += x[1] - x[0]; }
    else { flush(); out.push(file.slice(x[0], x[1])); }
    if (len >= 4 << 20) flush();
  }
  flush();
  return new Blob(out, { type: 'application/zip' });
}
const picker = filePicker({ accept: 'application/zip,.zip', multiple: false, reorder: false, skipped: T.znSkipped, onChange: (files) => choose(files) });

// "nothing to fix" is not a finished task: its status line says that no copy was made instead of "Done"
document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const f = picker.files[0];
  if (!f) throw new UserError(T.needFile);
  if (!current || current.file !== f) await choose([f]);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const s = settings();
  const p = plan(c.zip, s);
  if (p.unsafe.length) throw new UserError(fmt(T.znUnsafe, { file: f.name, n: p.unsafe.length, names: p.unsafe.slice(0, 3).map((r) => `"${r.after ?? r.before}"`).join(', ') }));
  if (p.undecodable.length) throw new UserError(fmt(T.znUndecodable, { file: f.name, n: p.undecodable.length, enc: encName(s.encoding === 'auto' ? p.legacy : s.encoding) }));
  // names with C1 controls were most likely read in the wrong encoding: with Automatic, no copy until one is chosen
  if (p.c1.length && s.encoding === 'auto') throw new UserError(fmt(T.znC1, { n: p.c1.length, names: p.c1.slice(0, 3).map((r) => `"${shownName(r.after)}"`).join(', ') }));
  // from the second run on the page the line says which run it is, so a screen reader reads the same result again
  if (p.nothing) return { say: (n) => fmt(n > 1 ? T.znNoCopyAgain : T.znNoCopy, { n, what: fmt(T.znNothing, { file: f.name }) }), kind: 'ok none' };
  if (!p.kept) throw new UserError(fmt(T.znNothingLeft, { file: f.name }));
  if (p.tooLong.length) throw new UserError(fmt(T.znUnsupported, { file: f.name, why: T.znTooLong }));
  let built;
  try { built = build(c.zip, p); } catch (e) { const t = sentence(e, f); if (t) throw new UserError(t); throw e; }
  const blob = await toBlob(built.parts, f);
  const bad = await verify(c.zip, p, fileSource(blob));
  if (bad.length) throw new UserError(fmt(T.znVerify, { file: f.name, what: bad.slice(0, 3).join(', ') }));
  const name = `${baseName(f.name)}-names-fixed.zip`;
  const a = addDownload(blob, name);
  const fixed = p.rows.filter((r) => !r.drop && r.nameChanged).length;
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(T.znDone, { file: f.name, fixed: fixed.toLocaleString('en-US'), junk: p.junk.toLocaleString('en-US'), n: built.count.toLocaleString('en-US') })));
  if (p.renamed) note(fmt(T.znRenamed, { n: p.renamed, name: `"${p.rows.find((r) => r.why.includes('renamed')).after}"` }));
  if (p.mergedDirs) note(fmt(T.znDirs, { n: p.mergedDirs }));
  const locked = p.rows.filter((r) => !r.drop && r.e.flags & 1).length;
  if (locked) note(fmt(T.znPassword, { n: locked }));
  if (p.control.length) note(fmt(T.znControl, { n: p.control.length }));
}));
