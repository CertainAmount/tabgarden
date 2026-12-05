// Hostile seed of sms-backup-xml-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small backup of its
// format with the hostile body put where its reader has to go through it.
import { te } from './common.mjs';
// an SMS backup whose message text holds the body (its bytes read as Latin-1, written as an attribute value with & < "
// written as references) and an MMS whose picture holds it as attachment data, so the reader goes through it as text
// it keeps (references, pairs of halves) and as data it skips
export function backup(body) {
  let s = ''; for (let i = 0; i < body.length; i += 8192) s += String.fromCharCode(...body.subarray(i, i + 8192));
  const attr = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  return te.encode(`<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>\n<smses count="2">\n<sms address="+15550000001" date="1764547200000" type="1" body="${attr}" contact_name="${attr.slice(0, 70000)}" />\n` +
    `<mms date="1764547200000" msg_box="1" address="+15550000001"><parts><part seq="0" ct="text/plain" text="${attr.slice(0, 70000)}" /><part seq="0" ct="image/jpeg" cl="a.jpg" data="${attr.replace(/[^A-Za-z0-9+/=]/g, 'A')}" /></parts><addrs><addr address="+15550000001" type="137" /></addrs></mms>\n</smses>\n`);
}
