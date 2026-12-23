// Mail file reader: .eml (and .emlx), Outlook .msg, mbox, and HTML made safe for display.
// Plain ES modules, no dependencies; the same code runs in browsers and in Node.

import { openEml, detectFormat, toBytes } from './mime.js';
import { openMsg } from './msg.js';

export { openEml, openEntity, ofAttached, detectFormat, unflow, EML_LIMITS } from './mime.js';
export { openMsg, MSG_LIMITS } from './msg.js';
export { indexMbox, readMboxMessage, readMboxBytes, bytesSource, blobSource, fileHandleSource, MBOX_LIMITS } from './mbox.js';
export { safeHtml, safeCss, referencedCids, pictureDataUrl } from './safe-html.js';
export { safeFilename, safeMimeType, isRisky } from './names.js';
export { openCfb, CFB_LIMITS } from './cfb.js';
export { decodeText, charsetLabel, guessCharset } from './charset.js';
export { htmlToText } from './html.js';

/**
 * One call for a single-message file: picks the reader from the first bytes.
 * mbox files are refused here with code 'is-mbox' (use indexMbox, which reads them in pieces).
 */
export function openMail(input, options = {}) {
  let b;
  try { b = toBytes(input); } catch (e) { return { error: { code: 'bad-input', why: String(e.message) } }; }
  const f = detectFormat(b);
  if (f === 'cfb') return openMsg(b, options);
  if (f === 'mbox') {
    // a single message saved with its mbox "From " line is common; more than one is an mbox
    const s = new TextDecoder('latin1').decode(b.subarray(0, Math.min(b.length, 1 << 20)));
    if ((s.match(/\n\r?\nFrom [^\r\n]*\r?\n/g) || []).length === 0) return openEml(b, options);
    return { error: { code: 'is-mbox', why: 'more than one message: use indexMbox' } };
  }
  return openEml(b, options);
}
