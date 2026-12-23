// MKV Default Track: the page's own functions (src/tools/mkv-default-track.js), cut out as they are written there and run
// in Node on the made-up files of tests/mkv-tracks.mjs: the sentences, the line of defaults, a tick, the rule and its
// buttons (what is not their target must stay), and the engine's language rules. In a file of its own, not in
// tests/mkv-tracks.mjs, whose files tests/mkv-make.mjs makes for the browser runs of every tool (tests/scope.mjs).
// Usage: node tests/mkv-page.mjs [--no-mutations]
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkv, trackEntry, E, idOf, sizeOf, cat } from './mkv-build.mjs';
import { pageCode } from './hostile-seeds/limits.mjs';
import { madeUp, apply, othersKept, py, pyExpected, TMP, MUTATIONS as ENGINE_MUTATIONS } from './mkv-tracks.mjs';

const ENGINE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/mkv-tracks.js');

// ---------- the page's own functions, run as they are written there (tests/hostile-seeds/limits.mjs pageCode) ----------
export async function pageRows(M, made) {
  const rows = [], is = (sample, got, want) => rows.push({ sample, scenario: 'page', outcome: JSON.stringify(got) === JSON.stringify(want) ? 'ok' : `wrong:${JSON.stringify(got)} for ${JSON.stringify(want)}` });
  const { clip } = await import('../src/heavy.js');
  const P = await pageCode('mkv-default-track', ['MiB', 'MBF', 'unitOf', 'inUnit', 'size', 'STRUCTURE', 'why', 'changeWhy', 'planLine', 'readNotes', 'defaultsNow', 'defaultsIn', 'KIND', 'editsOf', 'titleOf', 'countOf', 'handles', 'handleOf', 'asItIsNow', 'saveOriginal', 'setDefault', 'applyRule', 'noDefault', 'clearTitles', 'stepWords', 'stoppedCopies', 'savedWhy'], { MkvError: M.MkvError, MkvStop: M.MkvStop, saveInPlace: M.saveInPlace, expectedTracks: M.expectedTracks, LIMITS: M.LIMITS, clip, languageMatches: M.languageMatches });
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
  return rows;
}

// ---------- the page's test numbers, counted in research/mkv-default-track/results.csv ----------
// The section "How this page was tested": each count and each part of a count in it is worked out from the rows
const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export function numberRows(csv, md) {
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
  };
  const other = [n((r) => r.outcome.startsWith('wrong')), n((r) => r.py === 'NO' || r.probe === 'NO' || r.packets === 'NO'), n(of(second, (r) => !ok(r))), n(of(bad, (r) => !r.outcome.startsWith('refused')))];
  const plain = md.replace(/\*\*/g, '');
  return [...Object.entries(says).map(([k, s]) => ({ sample: `number ${k}`, scenario: 'page', outcome: plain.includes(s) ? 'ok' : `wrong:the page does not say "${s}"` })),
    { sample: 'number none wrong', scenario: 'page', outcome: other.every((x) => x === 0) ? 'ok' : `wrong:${other}` }];
}

// ---------- the engine broken on purpose where only these checks see it ----------
export const MUTATIONS = [
  ['empty space counted as elements', 'if (c.id === ID.Void) { counts.voids += c.de - c.start; continue; }', 'if (c.id === ID.Void) { counts.voids++; continue; }'],
  ['a CRC-32 that does not match not said', 'return [2, 3, 4, 5].every((i) => v[i] === buf[c.ds + i - 2]);', 'return true;'],
  ['a track\'s own CRC-32 that does not match not said', 'if (!crcHolds(buf, cs, k.de)) crcBad = true;', ''],
  ['the code read beside a tag', 'canonical(track.bcp47 || track.language)', 'canonical(track.language)'],
  ['codes compared as they are typed', "const canonical = (s) => { try { return Intl.getCanonicalLocales(String(s).trim())[0] || ''; } catch { return ''; } };", 'const canonical = (s) => String(s).trim();'],
  ['a tag never changed alone', 'if (!sameLanguage(language, tag)) throw', 'if (true) throw'],
  ['a value written twice not said', 'if (met.has(c.id)) f.twice = true;', ''],
  ['a track not usable not said', 'f.enabled = uintOr(v, 1) !== 0;', ';'],
];

async function main() {
  const made = madeUp(), M = await import(pathToFileURL(ENGINE).href), rows = await pageRows(M, made);
  const csv = fs.readFileSync(path.join(SITE, 'research/mkv-default-track/results.csv'), 'utf8'), md = fs.readFileSync(path.join(SITE, 'content/en/mkv-default-track.md'), 'utf8');
  rows.push(...numberRows(csv, md));
  const wrong = rows.filter((r) => r.outcome !== 'ok');
  for (const r of wrong) console.log(`WRONG ${r.sample} ${r.scenario}: ${r.outcome.slice(6)}`);
  let tail = '', missed = 0;
  if (!process.argv.includes('--no-mutations')) {
    const src = fs.readFileSync(ENGINE, 'utf8');
    for (const [i, [name, from, to]] of MUTATIONS.entries()) {
      if (src.split(from).length !== 2) { console.log(`MUTATION NOT CAUGHT ${name}: its text is not in src/mkv-tracks.js once`); missed++; continue; }
      const f = path.join(TMP, `page-mutant-${i}.mjs`); fs.writeFileSync(f, src.replace(from, to));
      let caught = true;
      try { caught = (await pageRows(await import(pathToFileURL(f).href), made)).some((r) => r.outcome !== 'ok'); } catch { /* (a copy that throws is caught) */ }
      if (!caught) { console.log(`MUTATION NOT CAUGHT ${name}`); missed++; }
    }
    tail = `; ${MUTATIONS.length - missed} of ${MUTATIONS.length} broken copies of the engine caught`;
  }
  console.log(`mkv-page: ${rows.length} checks of the page's own functions on ${Object.keys(made).length} made-up files, ${wrong.length} wrong${tail}`);
  process.exit(wrong.length || missed ? 1 : 0);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main().catch((e) => { console.error(e); process.exit(1); });
