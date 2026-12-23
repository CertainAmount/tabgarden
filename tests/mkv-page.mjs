// MKV Default Track: the page's own functions (src/tools/mkv-default-track.js), cut out as they are written there and run
// in Node on the made-up files of tests/mkv-tracks.mjs: the sentences, the line of defaults, a tick, the rule and its
// buttons (what is not their target must stay), and the engine's language rules. Then the page's text
// (content/en/mkv-default-track.md) against the tool: the example's table and the lines it quotes, the names of the
// buttons, its ffmpeg command, its test numbers; and stand-ins of 5 GiB. In a file of its own, not in
// tests/mkv-tracks.mjs, whose files tests/mkv-make.mjs makes for the browser runs of every tool (tests/scope.mjs).
// Usage: node tests/mkv-page.mjs [--no-mutations]
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkv, trackEntry, E, idOf, sizeOf, cat, master, uint, elem, voidOf } from './mkv-build.mjs';
import { pageCode } from './hostile-seeds/limits.mjs';
import { madeUp, apply, othersKept, py, pyExpected, TMP, MUTATIONS as ENGINE_MUTATIONS } from './mkv-tracks.mjs';

const ENGINE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/mkv-tracks.js');

// ---------- the page's own functions, run as they are written there (tests/hostile-seeds/limits.mjs pageCode) ----------
export async function pageRows(M, made) {
  const rows = [], is = (sample, got, want) => rows.push({ sample, scenario: 'page', outcome: JSON.stringify(got) === JSON.stringify(want) ? 'ok' : `wrong:${JSON.stringify(got)} for ${JSON.stringify(want)}` });
  const { clip } = await import('../src/heavy.js');
  const P = await pageCode('mkv-default-track', ['MiB', 'MBF', 'unitOf', 'inUnit', 'size', 'STRUCTURE', 'why', 'changeWhy', 'planLine', 'readNotes', 'defaultsNow', 'defaultsIn', 'KIND', 'editsOf', 'titleOf', 'countOf', 'changed', 'stateOf', 'names', 'noRoom', 'stateSays', 'noneSaved', 'handles', 'handleOf', 'asItIsNow', 'saveOriginal', 'setDefault', 'applyRule', 'noDefault', 'clearTitles', 'stepWords', 'stoppedCopies', 'savedWhy'], { MkvError: M.MkvError, MkvStop: M.MkvStop, saveInPlace: M.saveInPlace, planEdit: M.planEdit, expectedTracks: M.expectedTracks, LIMITS: M.LIMITS, clip, languageMatches: M.languageMatches });
  const open = async (name) => { const model = await M.readMkv(new Blob([made[name]])); return { model, title: model.title.value ?? '', ui: new Map(model.tracks.map((t) => [t.number, { default: !!t.flagDefault, forced: !!t.flagForced, language: t.language, bcp47: t.bcp47, name: t.name || '' }])) }; };
  // opened and not touched: no change, whatever the file holds (an empty flag, a NUL, a value written twice)
  for (const name of Object.keys(made)) { const x = await open(name); is(`untouched-${name}`, [P.editsOf(x).size, P.titleOf(x) === undefined], [0, true]); }
  const both = (x, e) => { const d = P.defaultsNow(x.model.tracks, x.ui, e); return [d.now, d.next]; }, now = async (name) => both(await open(name));
  is('now-one', await now('m31-example'), ['Default in the file: audio track 2 (eng); subtitle track 4 (eng).', '']);
  is('now-tag', await (async () => { const x = await open('m28-tag-alone'); P.setDefault(x.model.tracks, x.ui, 2, true); return both(x); })(), ['Default in the file: audio track 3 (eng).', 'In the file once saved: audio track 2 (ja).']);
  is('now-second', await now('m12-no-room'), ['Default in the file: audio track 2 (eng).', '']);
  is('now-many', await (async () => { const x = await open('m25-empty'); x.ui.get(3).default = true; return both(x); })(), ['Default in the file: audio track 2 (eng).', `In the file once saved: audio tracks 2 (eng), 3 (jpn). ${P.T.mkNowManySays}`]);
  is('now-none', await (async () => { const x = await open('m31-example'); x.ui.get(4).default = false; return both(x); })(), ['Default in the file: audio track 2 (eng); subtitle track 4 (eng).', `In the file once saved: audio track 2 (eng); no subtitle track. ${P.T.mkNowNoneSays}`]);
  // a change that cannot be saved: the file's own defaults first, the table's told as not saved; ticked back, the file's alone
  is('now-not', await (async () => { const x = await open('m31-example'); P.setDefault(x.model.tracks, x.ui, 3, true); const a = both(x, new M.MkvError('room', {})); P.setDefault(x.model.tracks, x.ui, 2, true); return [a[1], both(x, new M.MkvError('room', {}))]; })(), ['The table is set to audio track 3 (jpn); subtitle track 4 (eng), but Save leaves this file out: the next line says why.', ['Default in the file: audio track 2 (eng); subtitle track 4 (eng).', '']]);
  // What is not the target stays: a tick, the rule (audio, subtitle, with and without "forced") and "No default of this
  // kind", on every made-up file; then the copy of the change, read by check.py: the flags of the kind asked for differ,
  // and nothing else. A rule whose track already is the only default of its kind changes nothing (no copy)
  const cases = [], bad = [];
  for (const name of Object.keys(made)) for (const [what, act, k] of [
    ...['jpn', 'ja', 'eng', 'fre', 'pt-BR', 'kor'].flatMap((c) => ['audio', 'subtitle'].flatMap((k) => [false, true].map((f) => [`rule ${k} ${c}${f ? ' forced' : ''}`, (x) => P.applyRule([x], k, c, f), k]))),
    ...['audio', 'subtitle'].map((k) => [`none ${k}`, (x) => P.noDefault([x], k), k]),
    ...(await open(name)).model.tracks.map((t) => [`tick ${t.number}`, (x) => P.setDefault(x.model.tracks, x.ui, t.number, true), t.kind])]) {
    const x = { ...(await open(name)), file: { name } }, before = new Map([...x.ui].map(([n, u]) => [n, { ...u }]));
    const said = act(x), ts = x.model.tracks, edits = P.editsOf(x), at = `${name} ${what}`;
    for (const t of ts) { const a = before.get(t.number), b = x.ui.get(t.number);
      if (a.language !== b.language || a.bcp47 !== b.bcp47 || a.name !== b.name) bad.push(`${at}: text of track ${t.number}`);
      if (t.kind !== k && (a.default !== b.default || a.forced !== b.forced)) bad.push(`${at}: track ${t.number} of another kind`);
      if (a.forced !== b.forced && !(what.includes('subtitle') && what.endsWith(' forced') && b.forced && b.default)) bad.push(`${at}: Forced of track ${t.number}`); }
    if (said && said.missing && said.missing.length && edits.size) bad.push(`${at}: a file without the language changed`);
    const on = ts.filter((t) => t.kind === k && before.get(t.number).default).map((t) => t.number), after = ts.filter((t) => t.kind === k && x.ui.get(t.number).default).map((t) => t.number);
    if (!what.endsWith(' forced') && on.join() === after.join() && edits.size) bad.push(`${at}: the same default, yet a change`);
    if (what.startsWith('tick') && after.join() !== String(what.slice(5))) bad.push(`${at}: default ${after}`);
    if (!edits.size) continue;
    let plan; try { plan = M.planEdit(x.model, edits); } catch { continue; } // (no room: refused, said)
    cases.push({ at, k, name, out: apply(made[name], plan), edits });
  }
  const dir = fs.mkdtempSync(path.join(TMP, 'others-')), P1 = (n) => path.join(dir, n), orig = Object.keys(made).map((n) => { fs.writeFileSync(P1(n), made[n]); return P1(n); });
  const files = cases.map((c, i) => { const f = P1(`c${i}`); fs.writeFileSync(f, c.out); return f; }), read = py([...orig, ...files]);
  cases.forEach((c, i) => { const o = read[P1(c.name)], g = read[files[i]], want = pyExpected(o, c.edits);
    if (JSON.stringify(g.tracks) !== JSON.stringify(want) || g.title !== o.title || g.crc_bad !== o.crc_bad) bad.push(`${c.at}: check.py ${JSON.stringify(g.tracks).slice(0, 200)}`);
    const lost = othersKept(made[c.name], c.out, c.edits, false); if (lost) bad.push(`${c.at}: ${lost}`); });
  fs.rmSync(dir, { recursive: true, force: true });
  is('others-stay', bad.slice(0, 5), []);
  is('others-tried', cases.length > 200, true);
  if (process.env.MKV_COUNTS) console.log(`others: ${cases.length} copies`);
  // the notes under the table
  const notes = async (bytes) => P.readNotes(await M.readMkv(new Blob([bytes]))).join(' ');
  const crc = Uint8Array.from(mkv({ crc: true, tracksVoid: 40 })); crc[Buffer.from(crc).indexOf('Main')] ^= 1;
  const icrc = Uint8Array.from(mkv({ crc: true, title: 'A title' })); icrc[Buffer.from(icrc).indexOf('A title')] ^= 1;
  is('note-crc-bad', [(await notes(crc)).includes(P.T.mkCrcBad), (await notes(icrc)).includes(P.T.mkCrcBad), (await notes(made['m02-crc'])).includes(P.T.mkCrcBad), (await notes(made['m18-title-crc'])).includes(P.T.mkCrcBad)], [true, true, false, false]);
  // a check of one track's own, in a track header without one (the header's own would cover it)
  { const b = Uint8Array.from(mkv({ entryCrc: true, tracksVoid: 40 })), fine = await M.readMkv(new Blob([b])); b[Buffer.from(b).indexOf('Main')] ^= 1; const m = await M.readMkv(new Blob([b])); is('note-crc-bad-entry', [fine.crc, fine.crcBad, m.crcBad, P.readNotes(m).includes(P.T.mkCrcBad)], [true, false, true, true]); }
  // the room refused: the bytes too few are those needed less those there
  { const m = await M.readMkv(new Blob([made['m12-no-room']])); let e = null; try { M.planEdit(m, new Map([[1, { name: 'x'.repeat(40) }]])); } catch (x) { e = x; }
    is('room-says', P.changeWhy(e), `This does not fit: the new track header needs ${e.info.need} bytes and the file has ${e.info.have} bytes for it: ${e.info.need - e.info.have} too few. Shorten a name, or change fewer values. This page does not move the header to the end of the file.`); }
  // the titles cleared in every file: the two kinds of a title written twice are named and kept, the others emptied
  { const xs = []; for (const n of ['m17-title', 'm22-two-info', 'm27-title-twice', 'm01-plain']) xs.push({ ...(await open(n)), file: { name: n } }); const r = P.clearTitles(xs); is('titles-cleared', [r.n, r.kept, xs[0].title, P.titleOf(xs[0]), P.titleOf(xs[2])], [1, ['m22-two-info', 'm27-title-twice'], '', null, undefined]); }
  // Stop: during the browser's copy it waits, once the copy is put in place it is too late, and both are said
  is('steps', ['copy', 'write', 'close', 'read', 'check'].flatMap((s) => [P.stepWords(s, false), P.stepWords(s, true)]), [P.T.mkCopying, P.T.mkStopWaits, P.T.mkWriting, P.T.mkWriting, P.T.mkPutting, P.T.mkStopLate, P.T.mkChecking, P.T.mkChecking, undefined, undefined]);
  is('stopped-copies', [P.stoppedCopies(1), P.stoppedCopies(2)], ['Stopped before the file was saved.', 'Stopped before the copies were ready. Nothing was saved.']);
  // a file not changed in place, or changed and not checked: each outcome has its own sentence
  { const w = (code, info) => P.savedWhy(new M.MkvError(code, info), 'a.mkv'), t = (k) => P.fmt(P.T[k], { file: 'a.mkv' });
    is('saved-why', [w('changed'), w('unread'), w('check', { undone: true, other: false }), w('check', { undone: false, other: true }), w('check', { undone: false, other: false }), w('check', { undone: false, other: false, during: true }), P.savedWhy(new DOMException('x', 'QuotaExceededError'), 'a.mkv')], ['mkChanged', 'mkUnread', 'mkCheckUndone', 'mkCheckOther', 'mkCheckNotUndone', 'mkCheckDuring', 'mkNoSpace'].map(t));
    is('saved-why-apart', new Set(['mkChanged', 'mkUnread', 'mkCheckUndone', 'mkCheckOther', 'mkCheckNotUndone', 'mkCheckDuring'].map(t)).size, 6);
    // what may be so in each case is not said otherwise: put back, with another program's change elsewhere still there; a
    // change while they were put back leaves this page's bytes there perhaps
    is('saved-why-true', [t('mkCheckUndone').includes('If another program changed other parts of the file in the meantime, that is still in it.'), t('mkCheckDuring').includes('this page’s change may still be in it'), t('mkCheckOther').includes('no longer as this page wrote it')], [true, true, true]); }
  // One file saved in place by the page's own step (saveOriginal), on a stand-in handle: what is said, and what the next
  // change is planned from
  {
    const place = async (name) => { const x = { ...(await open(name)) }, h = { bytes: Uint8Array.from(made[name]), time: 5, bad: false };
      h.getFile = async () => { if (h.bad) throw new DOMException('x', 'NotReadableError'); return new File([h.bytes], `${name}.mkv`, { lastModified: h.time }); };
      h.createWritable = async () => { const c = Uint8Array.from(h.bytes); return { write: async (w) => { c.set(w.data, w.position); }, abort: async () => {}, close: async () => { h.bytes = c; h.time++; if (h.closed) h.closed(); } }; };
      x.file = await h.getFile(); x.model = await M.readMkv(x.file);
      const save = async (at = null) => { const c = new AbortController(), edits = P.editsOf(x), title = P.titleOf(x), plan = M.planEdit(x.model, edits, { title }), was = Uint8Array.from(h.bytes); const r = await P.saveOriginal(x, { edits, title, plan }, h, c.signal, (s) => { if (at) at(s, c); }); return { ...r, bytes: Buffer.compare(Buffer.from(h.bytes), Buffer.from(apply(was, plan))) === 0 }; };
      return { x, h, save }; };
    const said = (k, name, o = {}) => P.fmt(P.T[k], { file: `${name}.mkv`, ...o }), touch = (h) => { h.bytes = Uint8Array.from(h.bytes); h.bytes[h.bytes.length - 1] ^= 255; h.time++; };
    // saved, then changed and saved again (a language tag taken out in the first); then another program changes the file
    const a = await place('m09-bcp47'); a.x.ui.get(3).default = true; a.x.ui.get(2).default = false; a.x.ui.get(4).bcp47 = ''; a.x.title = '';
    const a1 = await a.save(), left = [P.editsOf(a.x).size, P.titleOf(a.x) === undefined, a.x.ui.get(4).bcp47, a.x.file.lastModified === a.h.time, P.handles.get(a.x.file) === a.h];
    is('place-first', [a1.done.length, a1.failed, a1.stopped, a1.bytes, left], [1, [], false, true, [0, true, null, true, true]]);
    is('place-now', P.defaultsNow(a.x.model.tracks, a.x.ui).next, '');
    a.x.ui.get(3).name = 'again'; const a2 = await a.save();
    is('place-second', [a2.done.length, a2.failed, a2.bytes, P.editsOf(a.x).size], [1, [], true, 0]);
    a.x.ui.get(3).name = 'third'; touch(a.h); const held = Buffer.from(a.h.bytes).toString('hex'), a3 = await a.save();
    is('place-other-program', [a3.done, a3.failed, Buffer.from(a.h.bytes).toString('hex') === held, P.editsOf(a.x).size], [[], [said('mkChanged', 'm09-bcp47')], true, 1]);
    // the list of chosen files keeps the File from before the save, which can no longer be read: the file as it is now is
    // read in its place (more files chosen after a save); a file without a handle is read as it was given
    { const gone = new File([made['m09-bcp47']], 'm09-bcp47.mkv', { lastModified: 5 }), plain = new File(['x'], 'b.mkv'), said1 = async (f) => { try { return await P.asItIsNow(f); } catch (e) { return e.code; } }; P.handles.set(gone, a.h);
      const f = await said1(gone); is('place-more-files', [f !== gone, f.lastModified === a.h.time, (await M.readMkv(f)).tracks.find((t) => t.number === 3).name, P.handleOf(f) === a.h, await said1(plain) === plain], [true, true, 'again', true, true]);
      a.h.bad = true; is('place-gone', await said1(gone), 'unreadable'); a.h.bad = false; }
    // a value typed while the file is written stays, as a change of the file as it is now
    const b = await place('m04-void-after'); P.setDefault(b.x.model.tracks, b.x.ui, 3, true); await b.save((s) => { if (s === 'close') b.x.ui.get(3).name = 'typed'; });
    is('place-typed', [...P.editsOf(b.x)], [[3, { name: 'typed' }]]);
    // Stop once the copy is put in place: saved, and said to be too late; in the copy: left as it was, and what it had is kept
    const c = await place('m04-void-after'); P.setDefault(c.x.model.tracks, c.x.ui, 3, true); const c1 = await c.save((s, k) => { if (s === 'close') k.abort(); });
    is('place-stop-late', [c1.done.length, c1.failed, c1.stopped, c1.bytes], [1, [said('mkStoppedLate', 'm04-void-after')], false, true]);
    const d = await place('m04-void-after'); P.setDefault(d.x.model.tracks, d.x.ui, 3, true); const m0 = d.x.model, d1 = await d.save((s, k) => { if (s === 'copy') k.abort(); });
    is('place-stop', [d1.done, d1.failed, d1.stopped, d.x.model === m0], [[], [said('mkStoppedFile', 'm04-void-after')], true, true]);
    // written, but not read again: what the item had is kept, so the next Save is refused as not the same file
    const e = await place('m04-void-after'); P.setDefault(e.x.model.tracks, e.x.ui, 3, true); const m1 = e.x.model; e.h.closed = () => { e.h.bad = true; }; const e1 = await e.save(); e.h.bad = false; const e2 = await e.save();
    is('place-unread', [e1.done, e1.failed, e.x.model === m1, e2.failed], [[], [said('mkUnread', 'm04-void-after')], true, [said('mkChanged', 'm04-void-after')]]);
  }
  const n30 = await notes(made['m30-order']);
  is('note-disabled', n30.includes('Track 3 is marked as not usable in this file (FlagEnabled 0)'), true);
  is('note-twice', [n30.includes('written twice in this file for track 9:'), (await notes(made['m01-plain'])).includes('written twice')], [true, false]);
  // a sound or subtitle track that stores no language, or an empty one, reads as eng: said, by number. Not said of a video
  // track, of a track with a language or a BCP 47 tag, of a file whose tracks all have one
  { const T_ = (tracks) => notes(mkv({ tracks })), a = await T_([{ number: 1, type: 1 }, { number: 2, type: 2 }, { number: 3, type: 2, language: 'jpn' }, { number: 4, type: 0x11, bcp47: 'ja' }]), b = await T_([{ number: 2, type: 2, language: '' }, { number: 3, type: 0x11 }, { number: 4, type: 2, language: 'eng' }]);
    is('note-no-language', [a.includes('Track 2 stores no language: the table shows eng,'), b.includes('Tracks 2, 3 store no language: the table shows eng,'), /stores? no language/.test(await notes(made['m31-example'])), /\{\w+\}/.test(a + b)], [true, true, false, false]);
    const m = await M.readMkv(new Blob([mkv({ tracks: [{ number: 2, type: 2, language: '' }, { number: 3, type: 0x11 }] })])); is('no-language-eng', m.tracks.map((t) => t.language), ['eng', 'eng']); }
  // the bytes of empty space said (they were counted as elements)
  { const m = await M.readMkv(new Blob([mkv({ tracks: [{ number: 1, type: 2, language: 'eng', voidIn: 40 }, { number: 2, type: 2, language: 'fre', flagDefault: 0, voidIn: 30 }] })])); const p = M.planEdit(m, new Map([[1, { default: false }], [2, { default: true }]])); is('void-bytes', P.planLine(2, p).includes('moved to their end: 70 bytes.'), true); }
  // a refusal says its own reason
  const says = async (o) => { try { await M.readMkv(new Blob([mkv(o)])); return ''; } catch (e) { return P.why(e, 'a.mkv'); } };
  is('why-number', await says({ tracks: [{ number: 2, type: 2 }, { number: 2, type: 2 }] }), P.fmt(P.T.mkTrackNumber, { file: 'a.mkv' }));
  is('why-unknown-size', await says({ tracksRaw: cat(idOf(E.Tracks), sizeOf(-1, 8), trackEntry({ number: 1, type: 2 })) }), P.fmt(P.T.mkUnknownSize, { file: 'a.mkv' }));
  is('why-long-sizes', await says({ maxSize: 9 }), P.fmt(P.T.mkLongIds, { file: 'a.mkv' }));
  // one language in its several codes; a tag decides over the code beside it
  const L = (language, bcp47 = null) => ({ language, bcp47 }), M2 = (t, c) => M.languageMatches(t, c);
  is('language-codes', [['jpn', 'ja'], ['ja', 'jpn'], ['fre', 'fra'], ['fra', 'fr'], ['ger', 'de'], ['deu', 'ger'], ['chi', 'zho'], ['por-br', 'pt-BR'], ['por-br', 'por']].map(([a, b]) => M2(L(a), b)), Array(9).fill(true));
  is('language-others', [[L('jpn'), 'kor'], [L('eng', 'ja'), 'eng'], [L('jpn', 'und'), 'jpn'], [L('por'), 'pt-BR'], [L('eng', 'en-US'), 'en-GB'], [L('jpn'), ''], [L('jpn'), 'not a code']].map(([a, b]) => M2(a, b)), Array(7).fill(false));
  is('language-tags', [[L('eng', 'ja'), 'jpn'], [L('eng', 'en-US'), 'eng'], [L('chi', 'zh-Hant-TW'), 'zh-Hant']].map(([a, b]) => M2(a, b)), Array(3).fill(true));
  // Language and LanguageBCP47: one alone when both still name one language, else refused with what would stand
  const m9 = await M.readMkv(new Blob([made['m09-bcp47']])), pair = (n, e) => { try { M.planEdit(m9, new Map([[n, e]])); return 'ok'; } catch (e2) { return `${e2.code} ${e2.info.language} ${e2.info.bcp47}`; } };
  is('pair', [pair(4, { bcp47: 'pt-PT' }), pair(4, { bcp47: null }), pair(3, { language: 'fre' }), pair(3, { bcp47: 'fr' }), pair(3, { language: 'fre', bcp47: 'fr' })], ['ok', 'ok', 'pair fre en-US', 'pair eng fr', 'ok']);
  // both typed: two languages are refused as well; one language in either form, a code with a tag of its group (chi and
  // yue: ISO 639-2 has no code for Cantonese) and a code with the tag taken out are not
  is('pair both', [pair(3, { language: 'kor', bcp47: 'fr' }), pair(3, { language: 'yue', bcp47: 'zh' }), pair(3, { language: 'chi', bcp47: 'nb' }), pair(3, { language: 'chi', bcp47: 'yue' }), pair(3, { language: 'nor', bcp47: 'nb' }), pair(3, { language: 'ara', bcp47: 'arz' }), pair(3, { language: 'ger', bcp47: 'de-AT' }), pair(3, { language: 'kor', bcp47: null })], ['pair kor fr', 'pair yue zh', 'pair chi nb', 'ok', 'ok', 'ok', 'ok', 'ok']);
  // more groups (Central Kurdish, Southern Pashto, Gheg Albanian, Nigerian Fulfulde; nob and nno beside no), and what stays
  // refused: two languages, no language beside one, two of one group, a language with a code of its own beside its group's
  const typed = (list) => list.split(' ').map((x) => { const [language, bcp47] = x.split('+'); return pair(3, { language, bcp47 }); });
  is('pair groups', typed('kur+ckb pus+pbt alb+aln sqi+aln ful+fuv nob+no nno+no nor+nn per+prs may+zsm que+qub'), Array(11).fill('ok'));
  is('pair refused', typed('jpn+fr und+ja may+id may+in ind+ms may+min nob+nn hrv+sr kur+ps ckb+ku zap+zyb'), 'jpn fr,und ja,may id,may in,ind ms,may min,nob nn,hrv sr,kur ps,ckb ku,zap zyb'.split(',').map((x) => `pair ${x}`));
  // the same through the page: the words said, and the rule on two files, one with a code and a tag typed for two languages
  // (that one is not saved, the other is; the rule itself changes no code: a file that holds two languages already takes it)
  { const open = async (b) => { const model = await M.readMkv(new Blob([b])); return { file: { name: 'x.mkv' }, model, ui: new Map(model.tracks.map((t) => [t.number, { default: !!t.flagDefault, forced: !!t.flagForced, language: t.language, bcp47: t.bcp47, name: t.name || '' }])), title: model.title.value ?? '' }; };
    const a = await open(made['m09-bcp47']), b = await open(made['m09-bcp47']), held = await open(mkv({ tracksVoid: 40, tracks: [{ number: 1, type: 2, language: 'jpn', bcp47: 'fr' }, { number: 2, type: 2, language: 'eng', flagDefault: 0 }] }));
    Object.assign(a.ui.get(2), { language: 'kor', bcp47: 'fr' });
    const { done } = P.applyRule([a, b, held], 'audio', 'eng', false), s = [a, b, held].map((x) => P.stateOf(x));
    is('pair rule', [done, s.map((x) => (x.error ? x.error.code : x.plan ? 'plan' : 'none')), P.changeWhy(s[0].error)], [3, ['pair', 'plan', 'plan'], 'Track 2: the code kor and the BCP 47 tag fr would name different languages, and RFC 9559 has a player read the tag. Type both for the same language, such as jpn and ja.']);
    // the file's summary and the line after Save say what is wrong: refused for its languages, or no room for it
    const tight = await open(made['m12-no-room']); tight.ui.get(1).name = 'A much longer name than the file has room for'; s.push(P.stateOf(tight));
    const bad = (k, file) => ({ file, error: s[k].error });
    is('state words', [s.map((x) => P.stateSays(x)), P.noneSaved([bad(0, 'a.mkv')]), P.noneSaved([bad(3, 'b.mkv')]), P.noneSaved([bad(3, 'b.mkv'), bad(0, 'a.mkv')])], [['a change is refused', '2 changes', '2 changes', 'a change does not fit'], 'Nothing was saved. A change is refused in a.mkv: the line under its table says why.', 'Nothing was saved: the changes of these files do not fit: b.mkv.', 'Nothing was saved. A change is refused in b.mkv, a.mkv: the line under its table says why.']); }
  return rows;
}

// ---------- the page's text against the tool ----------
// the words a person reads next to the tool must be the tool's own. P: the page's functions (pageCode); md: the text
export async function textRows(M, P, md) {
  const rows = [], is = (sample, got, want) => rows.push({ sample: `text ${sample}`, scenario: 'page', outcome: JSON.stringify(got) === JSON.stringify(want) ? 'ok' : `wrong:${JSON.stringify(got)} for ${JSON.stringify(want)}` });
  const plain = md.replace(/\*\*|`/g, ''), T = P.T;
  // the example's table: before, as the file is read; after, as the copy is read once track 3 is ticked and saved
  const bytes = M.exampleMkv(), file = new Blob([bytes]), model = await M.readMkv(file), ui = new Map(model.tracks.map((t) => [t.number, { default: !!t.flagDefault, forced: !!t.flagForced, language: t.language, bcp47: t.bcp47, name: t.name || '' }]));
  const { now } = P.defaultsNow(model.tracks, ui); P.setDefault(model.tracks, ui, 3, true);
  const { next } = P.defaultsNow(model.tracks, ui), plan = M.planEdit(model, P.editsOf({ model, ui })), saved = M.patchedBlob(file, plan), copy = await M.readMkv(saved), yes = (v) => (v ? 'yes' : 'no');
  const at = plain.split('\n'), k = at.findIndex((l) => l.startsWith('Table: The tracks of example.mkv, before and after ticking Default on track 3')), cells = (l) => l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const table = []; for (let i = k + 1; k >= 0 && /^\|/.test(at[i] || ''); i++) if (!/^\|[-| ]+\|$/.test(at[i])) table.push(cells(at[i]));
  is('example table', table, [['Track', 'Kind', 'Default before', 'Default after', 'Forced', 'Language', 'Name'], ...model.tracks.map((t, i) => { const c = copy.tracks[i]; return [String(t.number), P.KIND(t.kind), yes(t.flagDefault), yes(c.flagDefault), t.flagForced === c.flagForced ? yes(c.flagForced) : 'changed', c.language, c.name || '']; })]);
  is('example lines', plain.includes(`Before the tick, the line above the table says "${now}" After it, the line below says "${next}" ${'Save'} writes ${plan.written} bytes of the file's headers, and the copy is as large as the original.`) && saved.size === bytes.length, true);
  // each name of the page's own buttons, boxes and columns that the text sets in bold is one the tool draws, and those a
  // person must find are there
  const { TOOLS } = await import(pathToFileURL(path.join(SITE, 'tools.mjs')).href), run = TOOLS.find((t) => t.id === 'mkv-default-track').run.en;
  const own = { mkSample: T.mkSample, mkOpen: T.mkOpen, mkWhereOriginal: T.mkWhereOriginal.replace(/ \(.*$/, ''), mkConfirm: T.mkConfirm, mkRuleLegend: T.mkRuleLegend, mkRuleAudio: T.mkRuleAudio, mkRuleSubtitle: T.mkRuleSubtitle, mkRuleApply: T.mkRuleApply, mkRuleNone: T.mkRuleNone, mkRuleNoTitle: T.mkRuleNoTitle, mkTitleLabel: T.mkTitleLabel, mkStop: T.mkStop, mkColDefault: T.mkColDefault, mkColForced: T.mkColForced, mkColLanguage: T.mkColLanguage, mkColName: T.mkColName, run };
  const others = ['Shown with Foreign Audio', 'Account Settings', 'Audio & Subtitle Settings', 'Automatically Select Audio and Subtitle Tracks', 'Tools', 'Preferences', 'Subtitles/OSD', 'Enable subtitles', 'Audio Track']; // (Plex's and VLC's, as their pages write them)
  const bold = [...md.matchAll(/\*\*([^*]+)\*\*/g)].map((m) => m[1]).filter((b) => !b.endsWith('.')); // (the first sentence of a list line is bold too)
  is('names not of the tool', [...new Set(bold)].filter((b) => !Object.values(own).includes(b) && !others.includes(b)), []);
  is('names not in the text', Object.entries(own).filter(([, v]) => !bold.includes(v)).map(([n]) => n), []);
  // the note on a track without a language, as the text tells it, is one the tool has
  is('note told', plain.includes('the table shows eng for it, and a note under the table names such audio and subtitle tracks.') && /stores no language/.test(T.mkNoLanguage1), true);
  // the ffmpeg command, run as it is written (when ffmpeg is there) on the example given more flags (original, comment,
  // hearing impaired; Forced on the signs is its own): Default moves to the second audio track, which has the new name, and
  // each other flag of each track is as it was; the same for subtitles with s in place of a; and what the text says of a
  // file with one audio track
  const cmd = /```\n(ffmpeg [^\n]+)\n```/.exec(md), args = cmd ? [...cmd[1].matchAll(/(?:[^\s"]|"[^"]*")+/g)].map((m) => m[0].replace(/"/g, '')).slice(1) : [], has = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 && spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;
  is('command there', args.includes('in.mkv') && args.at(-1) === 'out.mkv', true);
  if (has && args.length) {
    const dir = fs.mkdtempSync(path.join(TMP, 'cmd-')), src = path.join(dir, 'in.mkv'); fs.writeFileSync(src, bytes);
    const probe = (a, n) => { const o = path.join(dir, `${n}.mkv`), r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...a.map((x) => (x === 'in.mkv' ? src : x === 'out.mkv' ? o : x))], { encoding: 'utf8' }); if (r.status !== 0) return r.stderr.slice(0, 200);
      const j = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', o], { encoding: 'utf8' }).stdout); return { s: j.streams.map((x) => [x.codec_type, Object.keys(x.disposition).filter((d) => x.disposition[d]).join('+'), (x.tags || {}).language || '', (x.tags || {}).title || '']), title: (j.format.tags || {}).title, seconds: Math.round(Number(j.format.duration)) }; };
    const make = (name, a) => { const o = path.join(dir, name), r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', src, ...a, o], { encoding: 'utf8' }); return r.status === 0 ? o : null; };
    const flagged = make('flags.mkv', ['-map', '0', '-c', 'copy', '-disposition:a:0', 'default+original', '-disposition:a:1', 'comment+hearing_impaired', '-disposition:s:0', 'default+original', '-disposition:s:1', 'forced+hearing_impaired']), oneAudio = make('one.mkv', ['-map', '0:v', '-map', '0:a:0', '-c', 'copy']);
    const first = src, name = (args[args.indexOf('-metadata:s:a:1') + 1] || '').replace(/^title=/, ''), on = (file, a, n) => probe(a.map((x) => (x === 'in.mkv' ? file : x)), n);
    const got = on(flagged, args, 'a'), subs = on(flagged, args.map((x) => x.replace(/^(-disposition|-metadata:s):a:/, '$1:s:')), 'b'), one = on(oneAudio, args, 'd'), titled = on(first, [...args.slice(0, -1), '-metadata', /-metadata title="([^"]+)"/.exec(plain) ? `title=${/-metadata title="([^"]+)"/.exec(plain)[1]}` : 'title=', 'out.mkv'], 'c');
    const T0 = [['video', 'default', '', ''], ['audio', 'default+original', 'eng', 'Low tone'], ['audio', 'comment+hearing_impaired', 'jpn', 'High tone'], ['subtitle', 'default+original', 'eng', 'Full'], ['subtitle', 'forced+hearing_impaired', 'eng', 'Signs']], withRows = (o) => T0.map((r, i) => o[i] || r);
    is('command fixture', on(flagged, ['-i', 'in.mkv', '-map', '0', '-c', 'copy', 'out.mkv'], 'z').s, T0);
    is('command run', got.s, withRows({ 1: ['audio', 'original', 'eng', 'Low tone'], 2: ['audio', 'default+comment+hearing_impaired', 'jpn', name] }));
    is('command for subtitles', [subs.s, /For subtitles, write s in place of a\b/.test(plain)], [withRows({ 3: ['subtitle', 'original', 'eng', 'Full'], 4: ['subtitle', 'default+forced+hearing_impaired', 'eng', name] }), true]);
    const three = make('three.mkv', ['-map', '0', '-map', '0:a:0', '-c', 'copy', '-disposition:a:0', '0', '-disposition:a:1', '0', '-disposition:a:2', 'default']), third = on(three, args.map((x) => x.replace(/^-disposition:a:0$/, '-disposition:a:2')), 'e');
    is('command with the third as the default', [(third.s || []).filter((x) => x[0] === 'audio').map((x) => x[1]), plain.includes('if another one is the default now, write its number in place of a:0, such as a:2 for the third.')], [['', 'default', ''], true]);
    is('command on one audio track', [(one.s || []).map((x) => x.slice(0, 2)), plain.includes('For a file with two or more audio tracks, this command') && plain.includes('On a file with one audio track, it takes Default off that track, so do not use it there.')], [[['video', 'default'], ['audio', '']], true]);
    is('command title', [name.length > 3, got.title, titled.title], [true, 'Example file', 'My title']);
    is('example seconds', [got.seconds, plain.includes(`makes a ${got.seconds}-second MKV`)], [4, true]);
  }
  return rows;
}

// ---------- stand-ins of 5 GiB: the headers are there, the audio and video are zeros made when read ----------
// The track header before the media, and after it (named by the index: positions past 2^32). Read, the change planned, and
// the file read again with the planned bytes laid over it
const GiB5 = 5 * 2 ** 30;
export async function bigRows(M) {
  const rows = [], small = mkv({ tracksVoid: 40 }), top = (id) => { const h = Buffer.from(small), i = h.indexOf(Buffer.from(idOf(id))); return i; };
  const tracks = [{ number: 1, type: 1, language: 'und' }, { number: 2, type: 2, language: 'eng', name: 'Main', flagDefault: 1 }, { number: 3, type: 2, language: 'jpn', name: 'Other', flagDefault: 0 }];
  const head = small.subarray(0, top(E.Segment)), info = master(E.Info, [uint(E.TimestampScale, 1000000)]), tr = master(E.Tracks, tracks.map((t) => trackEntry(t))), room = voidOf(40), cluster = cat(idOf(E.Cluster), sizeOf(GiB5, 8));
  const seek = (at) => master(E.SeekHead, [master(E.Seek, [elem(E.SeekID, idOf(E.Tracks)), uint(E.SeekPosition, at, 8)])]), first = seek(0).length + info.length;
  const files = { before: [info, tr, room, cluster, GiB5], after: [seek(first + cluster.length + GiB5), info, cluster, GiB5, tr, room] };
  for (const [name, parts] of Object.entries(files)) {
    const size = parts.reduce((a, x) => a + (typeof x === 'number' ? x : x.length), 0), all = [cat(head, idOf(E.Segment), sizeOf(size, 8)), ...parts];
    const total = all.reduce((a, x) => a + (typeof x === 'number' ? x : x.length), 0);
    let asked = 0;
    const standIn = (over = []) => ({ size: total, lastModified: 1, slice: (a, b) => ({ arrayBuffer: async () => { const o = new Uint8Array(b - a); asked = Math.max(asked, b - a); let at = 0; for (const x of all) { const n = typeof x === 'number' ? x : x.length; if (typeof x !== 'number' && at < b && at + n > a) for (let i = Math.max(a, at); i < Math.min(b, at + n); i++) o[i - a] = x[i - at]; at += n; } for (const x of over) for (let i = Math.max(a, x.pos); i < Math.min(b, x.pos + x.bytes.length); i++) o[i - a] = x.bytes[i - x.pos]; return o.buffer; } }) });
    let outcome;
    try {
      const m = await M.readMkv(standIn()), edits = new Map([[2, { default: false }], [3, { default: true }]]), plan = M.planEdit(m, edits), back = await M.readMkv(standIn(plan.patches)), diffs = M.checkTracks(back, M.expectedTracks(m, edits)), start = total - (name === 'after' ? tr.length + room.length : GiB5 + cluster.length + tr.length + room.length);
      const fine = [m.tracks.length === 3, m.after === (name === 'after'), !diffs.length, plan.patches.length > 0, plan.patches.every((x) => x.pos >= start && x.pos + x.bytes.length <= start + tr.length + room.length), m.bytesRead < 65536, asked < 65536];
      outcome = fine.every(Boolean) ? 'ok' : `wrong:${JSON.stringify(fine)} ${JSON.stringify(diffs).slice(0, 200)}`;
    } catch (e) { outcome = `wrong:${e.code || e.message}`; }
    rows.push({ sample: `big ${name}`, scenario: 'page', outcome });
  }
  return rows;
}

// ---------- the test numbers, counted in research/mkv-default-track/ (results.csv, title-room.csv, measure.csv) ----------
// Each count, and each part of a count, in the record of the file tests (SOURCES.md, "Results of the file tests") and in
// the page's paragraph on them is worked out from the rows
const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), RES = path.join(SITE, 'research/mkv-default-track');
const csvRows = (text) => { const [cols, ...l] = text.split('\n').filter((x) => x && !x.startsWith('#')).map((x) => x.split(',')); return l.map((v) => Object.fromEntries(cols.map((c, i) => [c, v[i] ?? '']))); };
export function numberRows(csv, md, record) {
  const lines = csv.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).map((c) => c.replace(/,$/, ''))), cols = lines[0];
  const R = lines.slice(1).map((l) => Object.fromEntries(cols.map((c, i) => [c, l[i] ?? '']))), n = (f) => R.filter(f).length, names = (f) => new Set(R.filter(f).map((r) => r.sample)).size;
  const ff = (r) => /^s\d/.test(r.sample), own = (r) => /^m\d/.test(r.sample), refused = (r) => /^r\d/.test(r.sample), again = (r) => r.scenario.includes('+');
  const track = (r) => /^[A-G]_/.test(r.scenario) && !again(r), title = (r) => /^T_/.test(r.scenario), bad = (r) => /^[H-L]_/.test(r.scenario), ok = (r) => r.outcome === 'ok', out = (code) => (r) => r.outcome === `refused:${code}`;
  const of = (...f) => (r) => f.every((g) => g(r)), second = (r) => r.scenario === 'G_second', copies = of(ff, ok, (r) => track(r) || title(r) || again(r)), word = (k) => ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'][k] || String(k);
  const small = [...new Set(R.filter(of(ff, track, out('room'))).map((r) => Number(r.spare)))].sort((a, b) => a - b), list = `${small.slice(0, -1).join(', ')} and ${small.at(-1)}`;
  const long = (r) => r.scenario === 'T_long', twice = (r) => out('title-two')(r) || out('title-twice')(r), pair = (r) => r.scenario === 'H_pair';
  const says = {
    'files made': `against ${names(ff)} MKV and WebM files made with ffmpeg 8.1.1 (a test picture, two tones and two small subtitle files, written with different ffmpeg options, ${word(names(of(ff, (r) => r.scenario === 'T_clear')))} of them with a file title) and ${names(own) + names(refused)} files we wrote from the Matroska specification (${names(own)} to change and ${names(refused)} that must be refused`,
    'the fifth input': `on the ${word(names(pair))} files with BCP 47 tags`,
    'the second audio track': `it fit in the ${n(of(second, ok))} files where that is a change, ${n(of(second, ok, ff))} made by ffmpeg and ${n(of(second, ok, own))} of ours; ${n(of(second, ok, own, (r) => r.void === '0'))} of those ${n(of(second, ok, own))} have no empty space after the track header.`,
    'ffmpeg files': `${n(of(ff, track, ok))} track changes were saved and ${n(of(ff, track, out('room')))} were refused because they did not fit (on files with ${list} bytes of room); ${n(of(ff, title, ok))} title changes were saved, the long title did not fit in any of the ${n(of(ff, long, out('title-room')))} files, and all ${n(of(ff, bad, (r) => r.outcome.startsWith('refused')))} bad inputs were refused.`,
    'our own files': `${n(of(own, track, ok))} track changes and ${n(of(own, title, ok))} title changes were saved, ${n(of(own, track, out('room')))} and ${n(of(own, title, out('title-room')))} did not fit, ${n(of(own, title, twice))} title changes were refused on the ${word(names(of(own, title, twice)))} files whose title or segment information is written twice, all ${n(of(own, bad, (r) => r.outcome.startsWith('refused')))} bad inputs were refused, and all ${n(of(refused, (r) => r.outcome.startsWith('refused')))} files that must be refused were.`,
    'changed again': `changed again (${n(of(again, ok))} more copies)`,
    'ffprobe': `On ${n(of(copies, (r) => r.probe === 'yes' && r.packets === 'yes'))} of the ${n(copies)} copies made from the ffmpeg files (the other ${n(of(copies, (r) => r.probe === ''))} are the copies changed a second time`,
    'check.py': `read all ${n((r) => r.py.startsWith('yes'))} copies with the values we set`,
    'the page functions': `were also run on the ${names(own)} files`,
    'the room': `on each track of the ${names((r) => /^room-m\d/.test(r.sample))} files and the ${names((r) => /^room-s\d/.test(r.sample))} ffmpeg files`,
    'broken on purpose': `in ${ENGINE_MUTATIONS.length + MUTATIONS.length} places`, 'all caught': `the tests caught all ${ENGINE_MUTATIONS.length + MUTATIONS.length}.`,
    'broken where': `on purpose in ${ENGINE_MUTATIONS.length + MUTATIONS.length} ways (${ENGINE_MUTATIONS.length} there, ${MUTATIONS.length} in tests/mkv-page.mjs)`,
  };
  // the page's own paragraph and its two sentences on room
  const once = of(ff, ok, (r) => track(r) || title(r)), changed = n((r) => r.py.startsWith('yes')), kinds = new Set(R.filter((r) => track(r) || title(r)).map((r) => r.scenario)).size;
  const rooms = csvRows(fs.readFileSync(path.join(RES, 'title-room.csv'), 'utf8')), had = [...new Set(rooms.filter((r) => r.title_bytes).map((r) => r.more_than_now))], none = [...new Set(rooms.filter((r) => !r.title_bytes).map((r) => r.title_max_bytes))];
  const big = csvRows(fs.readFileSync(path.join(RES, 'measure.csv'), 'utf8')).find((r) => r.path === 'page-copy');
  const page = {
    'page: files': `we ran this page's code on ${names(ff)} MKV and WebM files made with ffmpeg 8.1.1 and on ${names(own) + names(refused)} that a script of ours wrote from the specification. Of those ${names(own) + names(refused)}, ${n(of(refused, (r) => r.outcome.startsWith('refused')))} had to be refused, and were.`,
    'page: copies': `From the other ${names(ff) + names(own)} files it saved ${changed} changed copies: ${n(of(ok, (r) => (ff(r) || own(r)) && (track(r) || title(r))))} with one of up to ${word(kinds) === String(kinds) && kinds === 11 ? 'eleven' : word(kinds)} kinds of change, and ${n(of(again, ok))} that were changed a second time.`,
    'page: second reader': `found the values we had set in all ${changed}.`,
    'page: ffprobe': `For the ${n(once)} copies of ffmpeg's files that were changed once, ffprobe read those values too, and the audio, video and subtitle packets were the same as in the original.`,
    'page: second track': `Making the second audio track the default fit in the ${n(of(second, ok))} test files where that was a change.`,
    'page: title room': `In our ${rooms.length} test files made with ffmpeg, a title could be at most ${had.join()} bytes longer than the old one, or ${none.join()} bytes long where there was none.`,
    'page: largest': `The largest file we saved had ${(big.size / 1048576).toFixed(1)} MiB, of which the page read ${big.bytes_read} bytes.`,
    'page: stand-ins': `on stand-ins of ${GiB5 / 2 ** 30} GiB, made up while they were read`,
  };
  const other = [n((r) => r.outcome.startsWith('wrong')), n((r) => r.py === 'NO' || r.probe === 'NO' || r.packets === 'NO'), n(of(second, (r) => !ok(r))), n(of(bad, (r) => !r.outcome.startsWith('refused'))), n(of(once, (r) => r.probe !== 'yes' || r.packets !== 'yes'))];
  const said = (list, text, where) => Object.entries(list).map(([k, s]) => ({ sample: `number ${k}`, scenario: 'page', outcome: text.replace(/\*\*/g, '').includes(s) ? 'ok' : `wrong:${where} does not say "${s}"` }));
  return [...said(says, record, 'SOURCES.md'), ...said(page, md, 'the page'),
    { sample: 'number none wrong', scenario: 'page', outcome: other.every((x) => x === 0) ? 'ok' : `wrong:${other}` }];
}

// ---------- the engine broken on purpose where only these checks see it ----------
export const MUTATIONS = [
  ['empty space counted as elements', 'if (c.id === ID.Void) { counts.voids += c.de - c.start; continue; }', 'if (c.id === ID.Void) { counts.voids++; continue; }'],
  ['a CRC-32 that does not match not said', 'return [2, 3, 4, 5].every((i) => v[i] === buf[c.ds + i - 2]);', 'return true;'],
  ['a track\'s own CRC-32 that does not match not said', 'if (!crcHolds(buf, cs, k.de)) crcBad = true;', ''],
  ['the code read beside a tag', 'canonical(track.bcp47 || track.language)', 'canonical(track.language)'],
  ['codes compared as they are typed', "const canonical = (s) => { try { return Intl.getCanonicalLocales(String(s).trim())[0] || ''; } catch { return ''; } };", 'const canonical = (s) => String(s).trim();'],
  ['a tag never changed alone', 'if (tag !== null && !sameLanguage(language, tag)) throw', 'if (tag !== null) throw'],
  ['a code and a tag of two languages taken when both are typed', "if ('language' in e || 'bcp47' in e) {", "if (('language' in e) !== ('bcp47' in e)) {"],
  ['a code refused beside a tag of its group', 'inGroup(x, y) || ', ''],
  ['nob refused beside no', " || (y === 'no' && inGroup('no', x))", ''],
  ['a language with a code of its own taken beside its group', "ms bjn", 'ms id bjn'],
  ['a tag of any group taken', '!!GROUPS.get(group)?.has(language)', '[...GROUPS.values()].some((g) => g.has(language))'],
  ['a value written twice not said', 'if (met.has(c.id)) f.twice = true;', ''],
  ['a track not usable not said', 'f.enabled = uintOr(v, 1) !== 0;', ';'],
  ['an empty language taken as stored', 'f.written.language = v.length > 0;', 'f.written.language = true;'],
  ['a position past 2^32 cut to 32 bits', 'entries.push({ id, at: segDs + pos });', 'entries.push({ id, at: segDs + (pos >>> 0) });'],
];
// ---------- the text changed on purpose: each must fail ----------
export const TEXT_MUTATIONS = [
  ['the example: the English track kept as a default', '| 2 | audio | yes | no | no |', '| 2 | audio | yes | yes | no |'],
  ['the example: the signs track not forced', '| 5 | subtitle | no | no | yes |', '| 5 | subtitle | no | no | no |'],
  ['the example: another language', '| no | `jpn` | High tone |', '| no | `kor` | High tone |'],
  ['the bytes of the example', 'writes 6 bytes of the file\'s headers', 'writes 7 bytes of the file\'s headers'],
  ['the line after the tick', '"In the file once saved: audio track 3 (jpn); subtitle track 4 (eng)."', '"In the file once saved: audio track 3 (jpn); subtitle track 5 (eng)."'],
  ['a button by another name', '**Make it the default**', '**Make default**'],
  ['a button not named', '**Clear the file title** empties that box', 'a button empties that box'],
  ['the command without the first flag', ' -disposition:a:0 -default -disposition:a:1 +default', ' -disposition:a:1 +default'],
  ['the command that clears the other flags', '-disposition:a:0 -default -disposition:a:1 +default', '-disposition:a:0 0 -disposition:a:1 default'],
  ['the command that clears the flags of the second track alone', '-disposition:a:1 +default', '-disposition:a:1 default'],
  ['the command without its condition', 'For a file with two or more audio tracks, this command', 'This command'],
  ['the command without -map 0', 'in.mkv -map 0 -c copy', 'in.mkv -c copy'],
  ['the copies', 'saved 481 changed copies', 'saved 480 changed copies'],
  ['the files refused', 'Of those 47, 16 had', 'Of those 47, 15 had'],
  ['the files where it fit', 'fit in the 49 test files', 'fit in the 48 test files'],
  ['the room for a title', 'could be at most 7 bytes longer', 'could be at most 9 bytes longer'],
  ['the largest file', 'had 87.5 MiB, of which the page read 655 bytes', 'had 87.5 MiB, of which the page read 65 bytes'],
  ['the stand-ins', 'on stand-ins of 5 GiB', 'on stand-ins of 50 GiB'],
];

async function main() {
  const made = madeUp(), M = await import(pathToFileURL(ENGINE).href), rows = await pageRows(M, made);
  const csv = fs.readFileSync(path.join(RES, 'results.csv'), 'utf8'), md = fs.readFileSync(path.join(SITE, 'content/en/mkv-default-track.md'), 'utf8'), record = fs.readFileSync(path.join(RES, 'SOURCES.md'), 'utf8');
  const P = await pageCode('mkv-default-track', ['KIND', 'defaultsNow', 'defaultsIn', 'editsOf', 'setDefault'], { clip: (await import('../src/heavy.js')).clip });
  const text = async (t) => [...numberRows(csv, t, record), ...await textRows(M, P, t)];
  rows.push(...await text(md), ...await bigRows(M));
  const wrong = rows.filter((r) => r.outcome !== 'ok');
  for (const r of wrong) console.log(`WRONG ${r.sample} ${r.scenario}: ${r.outcome.slice(6)}`);
  let tail = '', missed = 0;
  if (!process.argv.includes('--no-mutations')) {
    const src = fs.readFileSync(ENGINE, 'utf8');
    for (const [i, [name, from, to]] of MUTATIONS.entries()) {
      if (src.split(from).length !== 2) { console.log(`MUTATION NOT CAUGHT ${name}: its text is not in src/mkv-tracks.js once`); missed++; continue; }
      const f = path.join(TMP, `page-mutant-${i}.mjs`); fs.writeFileSync(f, src.replace(from, to));
      let caught = true;
      try { const X = await import(pathToFileURL(f).href); caught = [...await pageRows(X, made), ...await bigRows(X)].some((r) => r.outcome !== 'ok'); } catch { /* (a copy that throws is caught) */ }
      if (!caught) { console.log(`MUTATION NOT CAUGHT ${name}`); missed++; }
    }
    tail = `; ${MUTATIONS.length - missed} of ${MUTATIONS.length} broken copies of the engine caught`;
    // (a changed text that makes the checks throw is not counted as caught: every row must be there, and one wrong)
    const whole = (await text(md)).length; let seen = 0;
    for (const [name, from, to] of TEXT_MUTATIONS) {
      if (md.split(from).length !== 2) { console.log(`MUTATION NOT CAUGHT ${name}: its words are not in the text once`); missed++; continue; }
      const r = await text(md.replace(from, to)), bad = r.filter((x) => x.outcome !== 'ok');
      if (process.env.MKV_SHOW) console.log(`${name} -> ${bad.map((x) => x.sample).join(', ')}`);
      if (r.length === whole && bad.length) seen++; else { console.log(`MUTATION NOT CAUGHT ${name}`); missed++; }
    }
    tail += `; ${seen} of ${TEXT_MUTATIONS.length} changed texts caught`;
  }
  console.log(`mkv-page: ${rows.length} checks of the page's own functions on ${Object.keys(made).length} made-up files, ${wrong.length} wrong${tail}`);
  process.exit(wrong.length || missed ? 1 : 0);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main().catch((e) => { console.error(e); process.exit(1); });
