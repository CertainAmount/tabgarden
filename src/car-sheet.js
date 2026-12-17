// AT Protocol CAR to CSV: from the records of the reader (src/car-read.js) to one table per kind of record, and those
// tables to an .xlsx (one sheet per kind), CSV files, and a readable HTML archive.
// No DOM here: the worker (src/car-worker.js) and the Node tests (tests/car-read.mjs) both use it.
// Field names come from the public record definitions (lexicons app.bsky.*, MIT/Apache-2.0): feed.post (text, facets,
// reply, embed, langs, labels, tags, createdAt), richtext.facet (byte ranges of the UTF-8 text), embed.images, .video,
// .external, .record, .recordWithMedia, feed.like and .repost (subject, via), graph.follow and .block (subject),
// graph.list, .listitem, .listblock, .starterpack, feed.generator, actor.profile.
import { parseTime, Link, LIMITS as CAR_LIMITS } from './car-read.js';
import { formulaLike, LIMITS } from './csv-excel.js';

const str = (v) => (typeof v === 'string' ? v : '');
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array) && !(v instanceof Link) ? v : null);
const arr = (v) => (Array.isArray(v) ? v : []);
const uriOf = (ref) => str(obj(ref)?.uri);
const num = (n) => Number(n).toLocaleString('en-US');

// ---------- what a post holds ----------
const enc = new TextEncoder(), dec = new TextDecoder('utf-8');
// The text in pieces by its facets. A facet's byteStart/byteEnd count bytes of the UTF-8 text (richtext.facet);
// one that is out of range, overlaps the one before, or cuts a character in two is not used for a link (bad++).
export function pieces(text, facets) {
  const list = [];
  let bad = 0;
  for (const f of arr(facets).slice(0, 1000)) {
    const ix = obj(obj(f)?.index), s = ix?.byteStart, e = ix?.byteEnd;
    if (!Number.isInteger(s) || !Number.isInteger(e)) { bad++; continue; }
    list.push({ s, e, features: arr(obj(f).features) });
  }
  if (!list.length) return { parts: [{ text }], bad };
  const b = enc.encode(text), cut = (i) => i > 0 && i < b.length && (b[i] & 0xc0) === 0x80;
  list.sort((x, y) => x.s - y.s || x.e - y.e);
  const parts = [];
  let at = 0;
  for (const f of list) {
    if (f.s < at || f.e <= f.s || f.e > b.length || cut(f.s) || cut(f.e)) { bad++; continue; }
    if (f.s > at) parts.push({ text: dec.decode(b.subarray(at, f.s)) });
    const link = f.features.map(obj).find((x) => x && x.$type === 'app.bsky.richtext.facet#link' && typeof x.uri === 'string');
    const p = { text: dec.decode(b.subarray(f.s, f.e)) };
    if (link) p.uri = link.uri;
    parts.push(p);
    at = f.e;
  }
  if (at < b.length) parts.push({ text: dec.decode(b.subarray(at)) });
  return { parts, bad };
}
// only https addresses become links in the archive
export const webLink = (u) => (typeof u === 'string' && /^https:\/\/[^\s/?#]+/i.test(u) && !/[\u0000- \u007f]/.test(u) ? u : null);

function features(post, type) {
  const out = [];
  for (const f of arr(post.facets)) for (const x of arr(obj(f)?.features)) { const o = obj(x); if (o && o.$type === type) out.push(o); }
  return out;
}
// the embed of a post, flattened: { images: [{ alt, blob }], video, external, quote }
export function embedOf(post) {
  const e = obj(post.embed), r = { images: [], video: null, external: null, quote: '' };
  if (!e) return r;
  const media = (m) => {
    const t = str(m?.$type);
    if (t === 'app.bsky.embed.images') for (const im of arr(m.images)) { const o = obj(im); if (o) r.images.push({ alt: str(o.alt), blob: blobOf(o.image) }); }
    else if (t === 'app.bsky.embed.video') r.video = { alt: str(m.alt), blob: blobOf(m.video) };
    else if (t === 'app.bsky.embed.external') { const x = obj(m.external); if (x) r.external = { uri: str(x.uri), title: str(x.title), description: str(x.description), thumb: blobOf(x.thumb) }; }
  };
  const t = str(e.$type);
  if (t === 'app.bsky.embed.record') r.quote = uriOf(e.record);
  else if (t === 'app.bsky.embed.recordWithMedia') { r.quote = uriOf(obj(e.record)?.record); media(obj(e.media)); }
  else media(e);
  return r;
}
// a blob reference (data model "blob", or the older { cid, mimeType }): { mime, size } or null
export function blobOf(v) {
  const o = obj(v); if (!o) return null;
  if (o.$type === 'blob' && o.ref instanceof Link) return { mime: str(o.mimeType), size: Number.isSafeInteger(o.size) ? o.size : null };
  if (typeof o.cid === 'string' && typeof o.mimeType === 'string') return { mime: o.mimeType, size: null };
  return null;
}
const blobText = (b) => (b ? `${b.mime || 'file'}${b.size != null ? `, ${num(b.size)} bytes` : ''} (not in the file)` : '');
const blobNote = (b) => (b ? `${b.mime || 'file'}${b.size != null ? `, ${num(b.size)} bytes` : ''}, not in the file` : 'not in the file');
const labelsOf = (v) => arr(obj(v)?.values).map((x) => str(obj(x)?.val)).filter(Boolean);
const after = (s) => { const i = s.lastIndexOf('#'); return i >= 0 ? s.slice(i + 1) : s; };

// ---------- the sheets ----------
// Each kind: id, sheet name, the collection it reads, and its columns after the two time columns; a column is
// [heading, (record value, context) -> string]. Every sheet ends with Record key and AT URI (at://<account DID>/<collection>/<record key>,
// the address the specification gives a record; the file does not hold the account's handle).
export const KINDS = [
  { id: 'posts', name: 'Posts', collection: 'app.bsky.feed.post', cols: [
    ['Text', (v) => str(v.text)],
    ['Kind', (v) => (obj(v.reply) ? 'reply' : 'post')],
    ['Reply to', (v) => uriOf(obj(v.reply)?.parent)],
    ['Thread root', (v) => uriOf(obj(v.reply)?.root)],
    ['Quoted post', (v, x) => x.embed(v).quote],
    ['Images', (v, x) => { const n = x.embed(v).images.length; return n ? String(n) : ''; }],
    ['Image alt text', (v, x) => x.embed(v).images.map((i) => i.alt).filter(Boolean).join(' | ')],
    ['Video', (v, x) => { const vd = x.embed(v).video; return vd ? vd.alt || 'yes' : ''; }],
    ['Link card', (v, x) => x.embed(v).external?.uri || ''],
    ['Link card title', (v, x) => x.embed(v).external?.title || ''],
    ['Links', (v) => features(v, 'app.bsky.richtext.facet#link').map((f) => str(f.uri)).filter(Boolean).join(' ')],
    ['Mentions', (v) => features(v, 'app.bsky.richtext.facet#mention').map((f) => str(f.did)).filter(Boolean).join(' ')],
    ['Hashtags', (v) => [...features(v, 'app.bsky.richtext.facet#tag').map((f) => str(f.tag)), ...arr(v.tags).map(str)].filter(Boolean).join(', ')],
    ['Languages', (v) => arr(v.langs).map(str).filter(Boolean).join(', ')],
    ['Labels', (v) => labelsOf(v.labels).join(', ')],
  ] },
  { id: 'reposts', name: 'Reposts', collection: 'app.bsky.feed.repost', cols: [['Post', (v) => uriOf(v.subject)], ['Via', (v) => uriOf(v.via)]] },
  { id: 'likes', name: 'Likes', collection: 'app.bsky.feed.like', cols: [['Liked', (v) => uriOf(v.subject)], ['Via', (v) => uriOf(v.via)]] },
  { id: 'follows', name: 'Follows', collection: 'app.bsky.graph.follow', cols: [['Account', (v) => str(v.subject)], ['Via', (v) => uriOf(v.via)]] },
  { id: 'blocks', name: 'Blocks', collection: 'app.bsky.graph.block', cols: [['Account', (v) => str(v.subject)]] },
  { id: 'lists', name: 'Lists', collection: 'app.bsky.graph.list', cols: [['Name', (v) => str(v.name)], ['Purpose', (v) => after(str(v.purpose))], ['Description', (v) => str(v.description)]] },
  { id: 'listitems', name: 'List items', collection: 'app.bsky.graph.listitem', cols: [['List', (v) => str(v.list)], ['List name', (v, x) => x.listName(str(v.list))], ['Account', (v) => str(v.subject)]] },
  { id: 'listblocks', name: 'List blocks', collection: 'app.bsky.graph.listblock', cols: [['List', (v) => str(v.subject)]] },
  { id: 'starterpacks', name: 'Starter packs', collection: 'app.bsky.graph.starterpack', cols: [['Name', (v) => str(v.name)], ['Description', (v) => str(v.description)], ['List', (v) => str(v.list)]] },
  { id: 'feeds', name: 'Feeds', collection: 'app.bsky.feed.generator', cols: [['Name', (v) => str(v.displayName)], ['Description', (v) => str(v.description)], ['Feed service', (v) => str(v.did)]] },
  { id: 'profile', name: 'Profile', collection: 'app.bsky.actor.profile', cols: [
    ['Display name', (v) => str(v.displayName)], ['Description', (v) => str(v.description)], ['Pronouns', (v) => str(v.pronouns)], ['Website', (v) => str(v.website)],
    ['Avatar', (v) => blobText(blobOf(v.avatar))], ['Banner', (v) => blobText(blobOf(v.banner))], ['Pinned post', (v) => uriOf(v.pinnedPost)]] },
  { id: 'other', name: 'Other', collection: null, cols: [] }, // every other record, and those that could not be read
];
export const KIND = Object.fromEntries(KINDS.map((k) => [k.id, k]));
const BY_COLLECTION = new Map(KINDS.filter((k) => k.collection).map((k) => [k.collection, k.id]));

// The atproto JSON form of a value: links as { "$link": … }, bytes as { "$bytes": base64 }; keys as stored.
export function toJson(v) {
  return JSON.stringify(v, function (k, x) {
    const raw = this[k];
    if (raw instanceof Link) return { $link: raw.toString() };
    if (raw instanceof Uint8Array) { let s = ''; for (let i = 0; i < raw.length; i += 8192) s += String.fromCharCode.apply(null, raw.subarray(i, i + 8192)); return { $bytes: btoa(s).replace(/=+$/, '') }; }
    if (typeof raw === 'bigint') return raw.toString();
    return x;
  });
}

// Sorts the records of a reader result into kinds; reads each record once to see where it goes.
// -> { did, groups: { kind id: [record index] }, reasons: Map(record index -> note for the Other sheet), counts }
export function sortRecords(repo) {
  const groups = Object.fromEntries(KINDS.map((k) => [k.id, []]));
  const reasons = new Map(), lists = new Map();
  const c = { replies: 0, quotes: 0, images: 0, videos: 0, blobs: 0, badTimes: 0, noTime: 0, missing: 0, damaged: 0, unreadable: 0, large: 0, deep: 0, typeDiffers: 0, badFacets: 0 };
  const recs = repo.records;
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i], got = repo.record(r);
    if (!got.value) {
      const why = got.missing ? 'missing' : got.damaged ? 'damaged' : got.unreadable === 'large' ? 'large' : got.unreadable === 'deep' ? 'deep' : 'unreadable'; // (over a limit: said with it)
      c[why === 'large' || why === 'deep' ? 'unreadable' : why]++; if (why === 'large' || why === 'deep') c[why]++; // (large and deep: of the unreadable ones, over a limit)
      reasons.set(i, why); groups.other.push(i); continue;
    }
    const v = obj(got.value);
    let kind = BY_COLLECTION.get(r.collection) || 'other';
    if (!v) { reasons.set(i, 'not-object'); kind = 'other'; c.unreadable++; }
    else if (kind !== 'other' && v.$type !== r.collection) { reasons.set(i, 'type'); kind = 'other'; c.typeDiffers++; }
    groups[kind].push(i);
    if (!v) continue;
    if (kind !== 'other' || typeof v.createdAt === 'string') {
      if (typeof v.createdAt !== 'string') c.noTime++; else if (!timeOk(v.createdAt)) c.badTimes++;
    }
    if (kind === 'posts') {
      if (obj(v.reply)) c.replies++;
      const e = embedOf(v);
      if (e.quote) c.quotes++;
      c.images += e.images.length; if (e.video) c.videos++;
      if (typeof v.text === 'string' && Array.isArray(v.facets)) c.badFacets += pieces(v.text, v.facets).bad;
    }
    if (kind === 'lists' && typeof v.name === 'string') lists.set(`at://${repo.info.did}/app.bsky.graph.list/${r.rkey}`, v.name);
    c.blobs += countBlobs(v);
  }
  return { groups, reasons, lists, counts: c };
}
function countBlobs(v, depth = 0) {
  if (depth > 40 || !v || typeof v !== 'object' || v instanceof Link || v instanceof Uint8Array) return 0;
  if (blobOf(v) && (v.$type === 'blob' || typeof v.cid === 'string')) return 1;
  let n = 0; for (const x of Array.isArray(v) ? v : Object.values(v)) n += countBlobs(x, depth + 1);
  return n;
}
const timeOk = (s) => { const t = parseTime(s); return t !== null && t >= MIN_T && t < MAX_T; };
// Excel dates run from 1900 to 9999; times outside 1900-03-01 .. 9998-12-31 are left empty in the date column
const MIN_T = Date.UTC(1900, 2, 1), MAX_T = Date.UTC(9999, 0, 1);

const REASON = { missing: 'Not in the file: the tree lists this record, but its block is missing.', damaged: 'Damaged: the block’s bytes do not match its hash, so it was not read.', unreadable: 'Could not be read as a record.', large: `Larger than the ${CAR_LIMITS.block / 1048576} MiB this page reads for one record.`, deep: `Nested more than ${CAR_LIMITS.cborDepth} levels deep, more than this page reads.`, 'not-object': 'Could not be read as a record.', type: 'Its $type differs from its collection.' };
export const reasonText = (k) => REASON[k] || '';

// The table of one kind: { header, length, at(i) -> cells, dateCol } where a cell is a string or { time: ms }.
// zone: 'local' (this device, through Date) or 'UTC'; zoneName: what the date heading says.
export function table(repo, sorted, kindId, { zone = 'local', zoneName = 'UTC' } = {}) {
  const k = KIND[kindId], list = sorted.groups[kindId], did = repo.info.did;
  const ctx = { embed: memo(embedOf), listName: (u) => sorted.lists.get(u) || '' };
  const when = `Created (${zone === 'UTC' ? 'UTC' : zoneName})`;
  const header = kindId === 'other' ? ['Collection', 'Record key', when, 'Created as written', 'JSON', 'Note', 'AT URI'] : [when, 'Created as written', ...k.cols.map((c) => c[0]), 'Record key', 'AT URI'];
  const at = (i) => {
    const r = repo.records[list[i]], got = repo.record(r), v = obj(got.value), uri = `at://${did}/${r.path}`;
    const raw = v && typeof v.createdAt === 'string' ? v.createdAt : '';
    const t = raw && timeOk(raw) ? { time: parseTime(raw) } : '';
    if (kindId === 'other') {
      const why = sorted.reasons.get(list[i]);
      const note = why === 'type' ? `Its $type (${str(v?.$type) || 'none'}) differs from its collection.` : reasonText(why);
      return [r.collection, r.rkey, t, raw, got.value !== undefined ? toJson(got.value) : '', note, uri];
    }
    return [t, raw, ...k.cols.map((c) => c[1](v, ctx)), r.rkey, uri];
  };
  return { header, length: list.length, at, dateCol: kindId === 'other' ? 2 : 0, zone, name: k.name, id: kindId };
}
function memo(f) { let last = null, out = null; return (v) => (v === last ? out : (last = v, out = f(v))); }

const pad = (n, w = 2) => String(n).padStart(w, '0');
const wall = (ms, zone) => (zone === 'UTC' ? ms : ms - new Date(ms).getTimezoneOffset() * 60000);
export function timeText(ms, zone) {
  const d = new Date(wall(ms, zone));
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
export const excelTime = (ms, zone) => wall(ms, zone) / 86400000 + 25569;
export const cellText = (c, zone) => (typeof c === 'string' ? c : timeText(c.time, zone));

// ---------- CSV: UTF-8 with a byte order mark, CRLF after each row ----------
// Values are written as they are; cells a spreadsheet may take as formulas are counted (the page says how many),
// also when spaces, tabs or line breaks come before the =, +, - or @ (csv-excel.js formulaLike, the site's one rule).
export const formulaish = formulaLike;
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export function csvBlob(t) {
  const parts = [new Uint8Array([0xef, 0xbb, 0xbf])];
  let buf = t.header.map(csvCell).join(',') + '\r\n', formulas = 0;
  for (let i = 0; i < t.length; i++) {
    const s = t.at(i).map((c) => cellText(c, t.zone));
    for (const v of s) if (v && formulaish(v)) formulas++;
    buf += s.map(csvCell).join(',') + '\r\n';
    if (buf.length > 1 << 20) { parts.push(enc.encode(buf)); buf = ''; }
  }
  parts.push(enc.encode(buf));
  return { blob: new Blob(parts, { type: 'text/csv;charset=utf-8' }), formulas };
}

// ---------- .xlsx: an About sheet, then one sheet per kind that has rows ----------
// Styles: 0 General, 1 text (number format 49), 2 date and time (yyyy-mm-dd hh:mm:ss), 3 bold text (headings).
// Every text cell is a text cell, so a post that starts with = stays text; no hyperlinks and no formulas.
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const xmlText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlAttr = (s) => xmlText(s).replace(/"/g, '&quot;');
// characters XML 1.0 cannot hold are written as _xHHHH_ (and a literal _xHHHH_ is escaped), as Excel reads them
const xText = (s) => xmlText(s.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_').replace(/[\u0000-\u0008\u000b-\u001f￾￿]/g, (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`));
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const fit = (v) => { if (v.length <= LIMITS.cell) return v; let n = LIMITS.cell; if (/[\ud800-\udbff]/.test(v[n - 1])) n--; return v.slice(0, n); };
const WIDTH = { __proto__: null, Text: 60, JSON: 60, Description: 40, 'AT URI': 40, 'Created as written': 26, Note: 40 };
// the number of cells longer than an Excel cell holds, per table (cut in the .xlsx)
export function longCells(t) { let n = 0; for (let i = 0; i < t.length; i++) for (const c of t.at(i)) if (typeof c === 'string' && c.length > LIMITS.cell) n++; return n; }

export async function xlsxBlob(tables, about, { fflate, onProgress } = {}) {
  if (!fflate) throw new Error('no zip engine');
  for (const t of tables) if (t.length + 1 > LIMITS.rows) throw new RangeError('rows');
  const chunks = [];
  let failed = null;
  const zip = new fflate.Zip((err, dat) => { if (err) failed = err; else chunks.push(dat); });
  const sheets = [{ name: 'About' }, ...tables];
  const add = (name, text) => { const f = new fflate.ZipDeflate(name, { level: 6 }); zip.add(f); f.push(enc.encode(text), true); };
  add('[Content_Types].xml', `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`);
  add('_rels/.rels', `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  add('xl/workbook.xml', `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="${xmlAttr(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  add('xl/_rels/workbook.xml.rels', `${XML_HEAD}<Relationships xmlns="${PKG_REL}">${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`);
  add('xl/styles.xml', STYLES);
  const str = (ref, v, s = 1) => `<c r="${ref}" t="inlineStr" s="${s}"><is><t${/^\s|\s$/.test(v) ? ' xml:space="preserve"' : ''}>${xText(fit(v))}</t></is></c>`;
  // About: two columns of text
  add('xl/worksheets/sheet1.xml', `${XML_HEAD}<worksheet xmlns="${NS}"><cols><col min="1" max="1" width="24" customWidth="1"/><col min="2" max="2" width="90" customWidth="1"/></cols><sheetData>${about.map(([a, b], i) => `<row r="${i + 1}">${str('A' + (i + 1), a, 3)}${b ? str('B' + (i + 1), b) : ''}</row>`).join('')}</sheetData></worksheet>`);
  let done = 0; const total = tables.reduce((n, t) => n + t.length, 0);
  for (let s = 0; s < tables.length; s++) {
    const t = tables[s];
    const sheet = new fflate.ZipDeflate(`xl/worksheets/sheet${s + 2}.xml`, { level: 6 }); zip.add(sheet);
    const cols = t.header.map((h, i) => { const w = i === t.dateCol ? 20 : WIDTH[h] || (/^(Created|Reply to|Thread root|Quoted post|Post|Liked|List|Via|Link card)/.test(h) ? 30 : 0); return w ? `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>` : ''; }).join('');
    let xml = `${XML_HEAD}<worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols ? `<cols>${cols}</cols>` : ''}<sheetData>`;
    const letters = t.header.map((h, i) => colName(i));
    xml += `<row r="1">${t.header.map((h, i) => str(letters[i] + 1, h, 3)).join('')}</row>`;
    for (let i = 0; i < t.length; i++) {
      const n = i + 2, cells = t.at(i);
      let row = `<row r="${n}">`;
      for (let j = 0; j < cells.length; j++) {
        const c = cells[j];
        if (c === '') continue;
        row += typeof c === 'string' ? str(letters[j] + n, c) : `<c r="${letters[j] + n}" s="2"><v>${excelTime(c.time, t.zone)}</v></c>`;
      }
      xml += row + '</row>';
      if (xml.length >= 1 << 20) { sheet.push(enc.encode(xml), false); xml = ''; if (failed) throw failed; if (onProgress) await onProgress(done + i, total); }
    }
    done += t.length;
    sheet.push(enc.encode(xml + '</sheetData></worksheet>'), true);
  }
  zip.end();
  if (failed) throw failed;
  return new Blob(chunks, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// ---------- CSV files of every kind, in one ZIP (posts.csv, likes.csv …) ----------
export const csvName = (t) => `${t.id}.csv`;
export async function csvZipBlob(tables, { fflate } = {}) {
  if (!fflate) throw new Error('no zip engine');
  const chunks = []; let failed = null, formulas = 0;
  const zip = new fflate.Zip((err, dat) => { if (err) failed = err; else chunks.push(dat); });
  for (const t of tables) {
    const f = new fflate.ZipDeflate(csvName(t), { level: 6 }); zip.add(f);
    const x = csvBlob(t); formulas += x.formulas;
    f.push(new Uint8Array(await x.blob.arrayBuffer()), true);
    if (failed) throw failed;
  }
  zip.end();
  if (failed) throw failed;
  return { blob: new Blob(chunks, { type: 'application/zip' }), formulas };
}

// ---------- the readable archive: one HTML file, no script, nothing loaded ----------
// Posts in record-key order with their text; links only where a link facet covers part of the text and the address is
// https; a reply or quote of a post in this file links to it on the same page (#post-<record key>). Pictures and
// videos are not in an export: the archive gives their alt text and says so. The other kinds are tables.
const h = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const ARCHIVE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; form-action 'none'; base-uri 'none'";
const CSS = 'body{font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:0 auto;padding:1rem;color:#1a1a1a;background:#fff}h1{font-size:1.5rem}h2{font-size:1.2rem;margin-top:2rem;border-top:1px solid #ccc;padding-top:1rem}article{border-bottom:1px solid #e3e3e3;padding:.75rem 0}.meta,.uri,.note{color:#555;font-size:.85rem}.text{white-space:pre-wrap;overflow-wrap:anywhere;margin:.25rem 0}.card,.quote{border-left:3px solid #ccc;padding-left:.5rem;margin:.25rem 0}table{border-collapse:collapse;width:100%;font-size:.9rem}th,td{border-bottom:1px solid #e3e3e3;text-align:left;padding:.25rem;vertical-align:top;overflow-wrap:anywhere}a{color:#0645ad}';
const anchor = (rkey) => 'post-' + rkey.replace(/[^A-Za-z0-9._:~-]/g, '_');
export function archiveHtml(repo, sorted, { zone = 'local', zoneName = 'UTC', fileName = '', notes = [] } = {}) {
  const did = repo.info.did, out = [];
  const mine = `at://${did}/app.bsky.feed.post/`;
  const posts = new Set(sorted.groups.posts.map((i) => repo.records[i].rkey));
  const ref = (uri) => {
    if (uri.startsWith(mine) && posts.has(uri.slice(mine.length))) return `<a href="#${h(anchor(uri.slice(mine.length)))}">${h(uri)}</a>`;
    return h(uri);
  };
  const timeOf = (v) => {
    const raw = v && typeof v.createdAt === 'string' ? v.createdAt : '';
    if (!raw) return '<span class="meta">no time</span>';
    return timeOk(raw) ? `<time datetime="${h(raw)}">${h(timeText(parseTime(raw), zone))}</time>` : `<span class="meta">${h(raw)}</span>`;
  };
  const profile = sorted.groups.profile.map((i) => obj(repo.record(repo.records[i]).value)).find(Boolean);
  const name = str(profile?.displayName);
  out.push(`<!DOCTYPE html>\n<html lang="und">\n<head>\n<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${ARCHIVE_CSP}">\n<meta name="referrer" content="no-referrer">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${h(name ? `${name} (${did})` : did || 'Repository')}</title>\n<style>${CSS}</style>\n</head>\n<body>\n`);
  out.push(`<h1>${h(name || did || 'Repository')}</h1>\n<p class="meta">${h(did)}${repo.info.rev ? ' · revision ' + h(repo.info.rev) : ''}${fileName ? ' · from ' + h(fileName) : ''} · times in ${h(zone === 'UTC' ? 'UTC' : zoneName)}</p>\n`);
  if (notes.length) out.push(`<ul class="note">${notes.map((n) => `<li>${h(n)}</li>`).join('')}</ul>\n`);
  const shown = KINDS.filter((k) => sorted.groups[k.id].length);
  out.push(`<nav><ul>${shown.map((k) => `<li><a href="#${k.id}">${h(k.name)}</a> (${num(sorted.groups[k.id].length)})</li>`).join('')}</ul></nav>\n`);
  for (const k of shown) {
    out.push(`<h2 id="${k.id}">${h(k.name)} (${num(sorted.groups[k.id].length)})</h2>\n`);
    if (k.id === 'posts') {
      for (const i of sorted.groups.posts) {
        const r = repo.records[i], v = obj(repo.record(r).value) || {};
        const p = [`<article id="${h(anchor(r.rkey))}">`, `<p class="meta">${timeOf(v)}${obj(v.reply) ? ` · reply to ${ref(uriOf(obj(v.reply).parent))}` : ''}</p>`];
        const text = str(v.text);
        if (text) p.push(`<p class="text">${pieces(text, v.facets).parts.map((x) => { const u = webLink(x.uri); return u ? `<a href="${h(u)}" rel="nofollow noopener noreferrer">${h(x.text)}</a>` : h(x.text); }).join('')}</p>`);
        const e = embedOf(v);
        for (const im of e.images) p.push(`<p class="card">Picture${im.alt ? ': ' + h(im.alt) : ' without a description'} <span class="note">(${h(blobNote(im.blob))})</span></p>`);
        if (e.video) p.push(`<p class="card">Video${e.video.alt ? ': ' + h(e.video.alt) : ''} <span class="note">(${h(blobNote(e.video.blob))})</span></p>`);
        if (e.external) { const u = webLink(e.external.uri); p.push(`<p class="card">${u ? `<a href="${h(u)}" rel="nofollow noopener noreferrer">${h(e.external.title || e.external.uri)}</a>` : h(e.external.title || e.external.uri)}${e.external.description ? '<br>' + h(e.external.description) : ''}</p>`); }
        if (e.quote) p.push(`<p class="quote">Quotes ${ref(e.quote)}</p>`);
        const extra = [arr(v.langs).map(str).filter(Boolean).join(', '), labelsOf(v.labels).join(', ')].filter(Boolean);
        if (extra.length) p.push(`<p class="meta">${h(extra.join(' · '))}</p>`);
        p.push(`<p class="uri">${h(`at://${did}/${r.path}`)}</p></article>\n`);
        out.push(p.join('\n'));
      }
      continue;
    }
    const t = table(repo, sorted, k.id, { zone, zoneName });
    const skip = new Set(['Created as written', 'Record key']);
    const idx = t.header.map((x, j) => j).filter((j) => !skip.has(t.header[j]));
    out.push(`<table>\n<thead><tr>${idx.map((j) => `<th scope="col">${h(t.header[j])}</th>`).join('')}</tr></thead>\n<tbody>\n`);
    for (let i = 0; i < t.length; i++) {
      const cells = t.at(i);
      out.push(`<tr>${idx.map((j) => { const c = cells[j]; const s = typeof c === 'string' ? c : timeText(c.time, zone); return `<td>${/^at:\/\//.test(s) && t.header[j] !== 'AT URI' ? ref(s) : h(s)}</td>`; }).join('')}</tr>\n`);
    }
    out.push('</tbody>\n</table>\n');
  }
  out.push('</body>\n</html>\n');
  return new Blob(out.map((s) => enc.encode(s)), { type: 'text/html;charset=utf-8' });
}
