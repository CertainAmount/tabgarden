import { T, el, fmt, filePicker, run, addDownload, baseName, preloadZip, importAgain, UserError, humanSize } from '../common.js';
import { readAll, table, cellText, csvBlob, xlsxBlob, longCells, MAX_BYTES, TYPE } from '../bookmarks-sheet.js';
import { placeOf } from '../bookmarks-firefox.js';
import { LIMITS } from '../csv-excel.js';

// One or more bookmarks .html files exported by browsers, or Firefox's own backups (.jsonlz4, .json); or one Firefox
// session file (.jsonlz4: the open tabs, a table of its own). Choosing reads them at once and shows the first rows of
// the table with the current choices; Start writes the whole table as one .xlsx or CSV. Every value from a file reaches
// the page as text (textContent through el()), never as HTML, and no address becomes a link.
preloadZip(); // fflate: writes the .xlsx; fetched when idle after load, so the page still works offline later
let zipTries = 0, zipLoad = null;
const loadFflate = () => (zipLoad ||= importAgain('../../vendor/fflate.mjs', import.meta, zipTries++).catch((e) => { zipLoad = null; throw e; }));

const ROWS = 50, COLS = 30, CELL = 120;
const num = (n) => Number(n).toLocaleString('en-US');
const opts = document.getElementById('options');
const here = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } })();
let current = null; // { files, reading, error, read: readAll() result, skipped: [sentences] }

// a refusal of the reader, in words (codes: README of the engine)
function refusal(name, e) {
  const k = { empty: 'bmEmpty', 'too-large': 'bmBig', 'too-deep': 'bmDeep', 'too-many-bookmarks': 'bmMany', 'too-many-folders': 'bmMany', 'too-many-tabs': 'bmManyTabs', 'json-chromium': 'bmJsonChromium', 'json-firefox': 'bmFxUnknown', jsonlz4: 'bmLz4Broken', json: 'bmJson', plist: 'bmPlist', zip: 'bmZip', sqlite: 'bmSqlite', 'not-bookmarks': 'bmNot', 'jsonlz4-too-large': 'bmLz4Big', 'lz4-size': 'bmLz4Size', 'lz4-broken': 'bmLz4Broken', 'json-broken': 'bmJsonBroken', 'firefox-unknown': 'bmFxUnknown', 'session-with-others': 'bmSessionAlone' }[e.code] || 'bmInternal';
  const mib = (n) => num(Math.ceil(n / 1048576));
  // JSON that stops part way, with its line and column (placed()): where it stops, or that it ends inside a list or object
  if (e.code === 'json-broken' && e.line) return fmt(T[e.atEnd ? 'bmJsonEnds' : e.why === 'string' ? 'bmJsonQuote' : 'bmJsonAt'], { file: name, line: num(e.line), col: num(e.col), after: e.packed ? T.bmJsonUnpacked : '' });
  return fmt(T[k], { file: name, mib: num(MAX_BYTES / 1048576), limit: e.limit ? mib(e.limit) : '', declared: e.declared ? mib(e.declared) : '' });
}
const settings = () => ({
  out: document.getElementById('bm-out')?.value || 'xlsx',
  zone: document.getElementById('bm-zone')?.value || 'local',
  levels: document.getElementById('bm-levels') ? document.getElementById('bm-levels').checked : true,
  icon: !!document.getElementById('bm-icon')?.checked,
});
const tableOf = (c, s) => table(c.read, { levels: s.levels, icon: s.icon, zone: s.zone, zoneName: here || 'UTC' });
const plural = (n, one, many) => fmt(n === 1 ? one : many, { n: num(n) });

// The sentences about each file and the table (the same after Start)
function notesFor(c, t, s) {
  const out = [...c.skipped], several = c.read.docs.length > 1;
  if (c.read.session) { // a session file: what it remembers and the table leaves out
    for (const n of c.read.session.doc.notes) {
      if (n.code === 'closed-windows') out.push(fmt(T.bmClosedWindows, { n: num(n.count) }));
      else if (n.code === 'closed-tabs') out.push(fmt(T.bmClosedTabs, { n: num(n.count) }));
      else if (n.code === 'tabs-without-page') out.push(fmt(T.bmNoPage, { n: num(n.count) }));
    }
    const bad = c.read.session.doc.notes.filter((x) => x.code === 'dates-invalid' || x.code === 'dates-out-of-range').reduce((m, x) => m + x.count, 0);
    if (bad) out.push(fmt(T.bmBadDates, { n: num(bad) }));
  }
  for (const { name, doc } of c.read.docs) {
    const at = several ? fmt(T.bmIn, { file: name }) : '';
    const say = (k, v = {}) => out.push(at + fmt(T[k], { file: name, ...v }));
    if (doc.encodingFrom === 'guess') say('bmGuessed', { enc: doc.encoding });
    const bad = doc.notes.filter((x) => x.code === 'dates-invalid' || x.code === 'dates-out-of-range').reduce((m, x) => m + x.count, 0);
    for (const n of doc.notes) {
      switch (n.code) {
        case 'charset-mismatch': say('bmMismatch', { declared: n.declared, enc: doc.encoding }); break;
        case 'utf8-replaced': if (n.count) say('bmReplaced', { n: num(n.count) }); break;
        case 'encoding-replaced': say('bmUnreadable'); break;
        case 'no-doctype': say('bmNoDoctype'); break;
        case 'dates-in-milliseconds': case 'dates-in-microseconds': case 'dates-in-webkit': say('bmDateUnits', { n: num(n.count) }); break;
        case 'missing-add-date': say(n.count === 1 ? 'bmNoDateOne' : 'bmNoDate', { n: num(n.count) }); break;
        case 'missing-href': say('bmNoHref', { n: num(n.count) }); break;
        case 'top-level-bookmarks': say(doc.hints.cspMeta && doc.heading ? 'bmTopFirefox' : 'bmTop', { n: num(n.count), heading: doc.heading || '' }); break;
        case 'empty-folders': say('bmEmptyFolders', { n: num(n.count) }); break;
        case 'separators': say('bmSeparators', { n: num(n.count) }); break;
        case 'icons': say('bmIcons', { n: num(n.count), size: humanSize(n.bytes) }); break;
        case 'unclosed-lists': case 'extra-list-close': case 'unclosed-quote': case 'unclosed-comment': say('bmMarkup'); break;
        case 'firefox-backup': say('bmFxBackup'); break;
      }
    }
    if (bad) say('bmBadDates', { n: num(bad) });
  }
  const slash = c.read.rows.filter((r) => r.folders.some((f) => f.includes('/'))).length;
  if (slash) out.push(fmt(s.levels ? T.bmSlash : T.bmSlashOff, { n: num(slash) }));
  const kinds = new Map();
  for (const r of c.read.rows) if (r.kind !== 'web') kinds.set(r.kind, (kinds.get(r.kind) || 0) + 1);
  if (kinds.size) out.push(fmt(T.bmKinds, { list: [...kinds].map(([k, n]) => `${TYPE[k] || k} ${num(n)}`).join(', ') }));
  if (s.out === 'xlsx') { const long = longCells(t); if (long.length) out.push(fmt(T.bmLong, { n: num(long.length), rows: long.slice(0, 5).join(', ') + (long.length > 5 ? ' …' : '') })); }
  return [...new Set(out)];
}

// the options are drawn once per choice of files; a change redraws only the notes and the preview
function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) { opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.bmReading, { file: c.files.map((f) => f.name).join(', ') }))); return; }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return; }
  const out = el('select', { id: 'bm-out' }, el('option', { value: 'xlsx' }, T.bmOutXlsx), el('option', { value: 'csv' }, T.bmOutCsv));
  const zone = el('select', { id: 'bm-zone' }, el('option', { value: 'local' }, here ? fmt(T.bmZoneHere, { tz: here }) : T.bmZoneDevice), el('option', { value: 'UTC' }, T.bmZoneUtc));
  // (a session file has no folders or icons: only the two lists)
  const folderChoices = c.read.session ? [] : [
    el('label', { class: 'cx-check' }, el('input', { id: 'bm-levels', type: 'checkbox', checked: true }), el('span', {}, T.bmLevels)),
    el('label', { class: 'cx-check' }, el('input', { id: 'bm-icon', type: 'checkbox' }), el('span', {}, T.bmIcon))];
  opts.replaceChildren(
    el('label', { class: 'cx-wrap' }, T.bmOutLabel, ' ', out),
    el('label', { class: 'cx-wrap' }, T.bmZoneLabel, ' ', zone),
    ...folderChoices,
    el('div', { class: 'cx-list', id: 'bm-list', 'aria-live': 'polite' }));
  list();
}
function list() {
  const c = current, s = settings();
  const t = tableOf(c, s), rows = c.read.rows;
  const folders = c.read.docs.reduce((n, d) => n + d.doc.stats.folders, 0);
  const dupRows = rows.filter((r) => r.duplicate).length;
  const sess = c.read.session;
  const files = sess ? sess.name : c.read.docs.length === 1 ? c.read.docs[0].name : plural(c.read.docs.length, T.bmFileOne, T.bmFiles);
  const summary = sess ? fmt(T.bmSession, { file: sess.name, tabs: plural(rows.length, T.bmTabOne, T.bmTabs), windows: plural(sess.doc.windows, T.bmWindowOne, T.bmWindows) })
    : fmt(T.bmSummary, { files, rows: plural(rows.length, T.bmRowOne, T.bmRowsN), folders: plural(folders, T.bmFolderOne, T.bmFolders) }) + (dupRows ? ' ' + fmt(T.bmDups, { dups: num(c.read.duplicateGroups), duprows: num(dupRows) }) : '');
  const kids = [el('p', { class: 'hint', id: 'bm-summary' }, summary)];
  for (const x of notesFor(c, t, s)) kids.push(el('p', { class: 'hint' }, x));
  if (!t.length) { kids.push(el('p', { class: 'cx-err' }, sess ? fmt(T.bmNoTabs, { file: sess.name }) : fmt(T.bmNothing, { file: c.read.docs.map((d) => d.name).join(', ') }))); document.getElementById('bm-list').replaceChildren(...kids); return; }
  const width = Math.min(COLS, t.header.length);
  const cell = (v) => (v.length > CELL ? v.slice(0, CELL) + '…' : v);
  const shown = [];
  for (let i = 0; i < Math.min(ROWS, t.length); i++) shown.push(t.at(i).map((x) => cellText(x, t.zone)));
  kids.push(el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'bm-cap', tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id: 'bm-cap' }, fmt(t.length > ROWS ? T.bmCaptionMore : T.bmCaption, { n: num(Math.min(ROWS, t.length)), total: num(t.length) })),
    el('thead', {}, el('tr', {}, el('td', {}), ...t.header.slice(0, width).map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...shown.map((row, i) => el('tr', {}, el('th', { scope: 'row' }, String(i + 1)), ...row.slice(0, width).map((v) => el('td', {}, cell(v)))))))));
  if (t.header.length > COLS) kids.push(el('p', { class: 'hint' }, fmt(T.bmMoreCols, { n: num(t.header.length - COLS) })));
  document.getElementById('bm-list').replaceChildren(...kids);
}
opts.addEventListener('change', (e) => { if (current && !current.reading && !current.error && /^bm-/.test(e.target.id)) list(); });

// Firefox JSON that JSON.parse refused: the line and column where it stops, by JSON to Excel's reader (src/json-read.js,
// 7 KB gzipped), loaded only when such a file is chosen. The text is let go once placed; without the reader (offline
// before it was fetched) the sentence without a place is said.
let readTries = 0, readLoad = null;
const loadReader = () => (readLoad ||= importAgain('../json-read.js', import.meta, readTries++).catch((e) => { readLoad = null; throw e; }));
async function placed(refused) {
  for (const r of refused) {
    const e = r.error;
    if (e.code !== 'json-broken' || typeof e.text !== 'string') continue;
    const text = e.text;
    delete e.text;
    try {
      const at = placeOf(text, await loadReader());
      if (at) { e.line = at.line; e.col = at.col; e.atEnd = at.atEnd; e.why = at.code; }
    } catch (x) { console.warn(x); }
  }
}

async function choose(files) {
  if (!files.length) { current = null; draw(); return; }
  const c = { files: files.slice(), reading: true, skipped: [] };
  current = c; draw();
  c.ready = (async () => {
    try {
      const list = [], errs = [];
      for (const f of files) {
        // the size is checked before the file is read into memory
        if (f.size > MAX_BYTES) { errs.push(refusal(f.name, { code: 'too-large' })); continue; }
        list.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
      }
      const read = readAll(list);
      await placed(read.refused);
      for (const r of read.refused) errs.push(refusal(r.name, r.error));
      if (!read.docs.length && !read.session) throw new UserError(errs.join(' '));
      c.read = read; c.skipped = errs.map((x) => fmt(T.bmLeftOut, { why: x }));
    } catch (e) { c.error = e instanceof UserError ? e.message : fmt(T.bmInternal, { file: files.map((f) => f.name).join(', ') }); if (!(e instanceof UserError)) console.warn(e); }
    c.reading = false;
    if (current === c) draw();
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'text/html,.html,.htm,application/json,.json,application/x-jsonlz4,.jsonlz4,application/x-plist,.plist,application/vnd.sqlite3,.sqlite', multiple: true, reorder: false, skipped: T.bmSkippedType, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) await choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const s = settings(), t = tableOf(c, s);
  const sess = c.read.session;
  // a session file's copy is named for what it holds: recovery-open-tabs.xlsx
  const names = sess ? [sess.name] : c.read.docs.map((d) => d.name), stem = sess ? baseName(sess.name) + '-open-tabs' : names.length === 1 ? baseName(names[0]) : 'bookmarks';
  if (!t.length) throw new UserError(sess ? fmt(T.bmNoTabs, { file: sess.name }) : fmt(T.bmNothing, { file: names.join(', ') }));
  let blob, name, formulas = 0;
  if (s.out === 'xlsx') {
    if (t.length + 1 > LIMITS.rows) throw new UserError(fmt(T.bmRows, { rows: num(t.length), limit: num(LIMITS.rows) }));
    let fflate;
    try { fflate = await loadFflate(); } catch (e) { throw new UserError(T.cxNoEngine, String(e && e.message)); }
    blob = await xlsxBlob(t, { fflate, name: stem });
    name = `${stem}.xlsx`;
  } else {
    const x = csvBlob(t); blob = x.blob; formulas = x.formulas;
    name = `${stem}.csv`;
  }
  const a = addDownload(blob, name);
  const done = sess ? (t.length === 1 ? T.bmDoneTabsOne : T.bmDoneTabs) : (t.length === 1 ? T.bmDoneOne : T.bmDone);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(done, { out: name, n: num(t.length), cols: num(t.header.length) }) + ' ' + (s.out === 'xlsx' ? (sess ? T.bmDoneXlsxTabs : T.bmDoneXlsx) : T.bmDoneCsv)));
  for (const x of notesFor(c, t, s)) note(x);
  if (formulas) note(fmt(T.cxFormula, { n: num(formulas) }));
}));
