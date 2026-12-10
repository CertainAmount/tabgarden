// Hostile seed of sms-backup-xml-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small backup of its
// format with the hostile body put where its reader has to go through it.
import { te } from './common.mjs';
import { pageCode } from './limits.mjs';
import { LIMITS } from '../../src/sms-read.js';
import { fileNotes } from '../../src/sms-sheet.js';
// an SMS backup whose message text holds the body (its bytes read as Latin-1, written as an attribute value with & < "
// written as references) and an MMS whose picture holds it as attachment data, so the reader goes through it as text
// it keeps (references, pairs of halves) and as data it skips
export function backup(body) {
  let s = ''; for (let i = 0; i < body.length; i += 8192) s += String.fromCharCode(...body.subarray(i, i + 8192));
  const attr = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  return te.encode(`<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>\n<smses count="2">\n<sms address="+15550000001" date="1764547200000" type="1" body="${attr}" contact_name="${attr.slice(0, 70000)}" />\n` +
    `<mms date="1764547200000" msg_box="1" address="+15550000001"><parts><part seq="0" ct="text/plain" text="${attr.slice(0, 70000)}" /><part seq="0" ct="image/jpeg" cl="a.jpg" data="${attr.replace(/[^A-Za-z0-9+/=]/g, 'A')}" /></parts><addrs><addr address="+15550000001" type="137" /></addrs></mms>\n</smses>\n`);
}

// ---------- over each limit of src/sms-read.js (tests/hostile.mjs over), sizes from LIMITS ----------
const head = "<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>\n<smses count=\"1\">\n";
const sms = (body, more = '') => `<sms address="+15550000001" date="1764547200000" type="1" body="${body}"${more} />\n`;
// a backup of the record given, k times; an MMS of n text parts
const smses = (rec, k) => te.encode(head + rec.repeat(k) + '</smses>\n');
const mmsOf = (n) => te.encode(head + `<mms date="1764547200000" msg_box="1" address="+1555"><parts>${'<part seq="0" ct="text/plain" text="a" />'.repeat(n)}</parts></mms>\n</smses>\n`);
// the page's sentences (src/tools/sms-backup-xml-to-excel.js, run as the page has them): a refusal (why()) and the notes
// about the files read (notesFor(), each file's notes of src/sms-sheet.js fileNotes in the page's line)
const page = () => pageCode('sms-backup-xml-to-excel', ['ROWS', 'WHY', 'why', 'notesFor'], { fileNotes });
const refused = async (o) => (o.refused && o.error ? (await page()).why('a.xml', o.error) : null);
// the file's note that holds the words given (a count over a limit: cut or left out, and said)
const noted = (words) => async (o) => { if (o.refused || !o.value) return null; const n = (await page()).notesFor({ docs: [{ name: 'a.xml', read: o.value }] }); return [...n.first, ...n.rest].find((t) => t.includes(words)) || null; };
export const over = {
  limits: ['src/sms-read.js#LIMITS'],
  cases: {
    'LIMITS.records': { what: 'records, more than', code: 'too-many-records', make: () => te.encode(head + '<sms/>'.repeat(LIMITS.records + 1) + '</smses>\n'), says: refused },
    // (each cut case: two of them, counted; under: one at the limit; for keepBytes, a cell's characters of references,
    // the most the bytes kept are for)
    'LIMITS.keepBytes': { cut: true, count: 2, make: () => smses(sms('&#55357;'.repeat(LIMITS.keepBytes / 8 + 1)), 2), under: () => smses(sms('&#55357;'.repeat(LIMITS.cell)), 1), says: noted('Excel cell'),
      shows: '32,767 characters of an Excel cell', why: 'keepBytes is the bytes kept so that a cell of 32,767 characters can be filled (8 bytes for each &#55357; reference); past it the value is cut, said with the cell note' },
    'LIMITS.cell': { cut: true, what: 'characters of an Excel cell', count: 2, make: () => smses(sms('a'.repeat(LIMITS.cell + 1)), 2), under: () => smses(sms('a'.repeat(LIMITS.cell)), 1), says: noted('Excel cell') },
    'LIMITS.name': { cut: true, what: 'attribute names longer than', count: 2, make: () => smses(sms('a', ` ${'n'.repeat(LIMITS.name + 1)}="1"`), 2), under: () => smses(sms('a', ` ${'n'.repeat(LIMITS.name)}="1"`), 1), says: noted('attribute names') },
    'LIMITS.depth': { what: 'elements deep', code: 'too-deep', make: () => te.encode(head + '<x>'.repeat(LIMITS.depth + 1) + '</x>'.repeat(LIMITS.depth + 1) + '</smses>\n'), says: refused },
    'LIMITS.parts': { cut: true, what: 'in one MMS', count: 2, make: () => mmsOf(LIMITS.parts + 2), under: () => mmsOf(LIMITS.parts), says: noted('in one MMS') },
  },
};
