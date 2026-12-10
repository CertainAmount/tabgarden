// pdf-append: draw images, pen strokes, short Latin text and check marks on PDF
// pages by appending one incremental update. The input bytes are never changed;
// the output starts with them, byte for byte.
import { PdfError } from './parse.js';
import { Doc, DEFAULT_LIMITS } from './doc.js';
import { buildUpdate } from './write.js';
import { canInflate, canDeflate } from './flate.js';
import { LATIN_FONTS } from './text.js';
import { contentState } from './content.js';

export { DEFAULT_LIMITS, LATIN_FONTS };

const INTERNAL = Symbol('pdf-append.doc');

function toError(e) {
  if (e instanceof PdfError) {
    const err = { code: e.code, message: e.message };
    if (e.detail) err.detail = e.detail;
    return { error: err };
  }
  if (e instanceof RangeError) return { error: { code: 'too-large', message: 'out of memory or a size limit was hit' } };
  return { error: { code: 'internal', message: String((e && e.message) || e) } };
}

const pageInfo = (p) => ({
  index: p.index,
  width: p.width,
  height: p.height,
  rotate: p.rotate,
  box: p.box.slice(),
  userUnit: p.userUnit,
  contentState: p.content ? p.content.state : 'unread',
  ...(p.content && p.content.reason ? { contentReason: p.content.reason } : {}),
  ...(p.problem ? { problem: p.problem } : {}),
});

/**
 * Reads the structure of a PDF.
 * @param {Uint8Array} bytes  the file; it must not be changed while the result is in use
 * @param {{limits?: object, scanContent?: boolean}} [options]
 *   scanContent (default true): read every page's content stack now, within
 *   limits.maxContentScanMs in total; pages not reached say 'unread' and are
 *   read when something is drawn on them.
 * @returns {Promise<object>} document summary, or { error: { code, message } }
 */
export async function open(bytes, options = {}) {
  options = options && typeof options === 'object' ? options : {};
  const limits = { ...DEFAULT_LIMITS, ...(options.limits && typeof options.limits === 'object' ? options.limits : {}) };
  const d = new Doc(bytes, limits);
  try {
    await d.load();
    if (d.encrypt) return { error: { code: 'encrypted', message: 'the file is encrypted; open it with its password in another tool first' }, encrypted: true };
    await d.loadStructure();
    if (options.scanContent !== false) {
      const until = Date.now() + limits.maxContentScanMs;
      for (const p of d.pages) {
        if (Date.now() > until) break;
        await contentState(d, p);
      }
    }
  } catch (e) {
    return toError(e);
  }
  const doc = {
    pages: d.pages.map(pageInfo),
    hasSignatures: d.signatures.signed > 0,
    signatures: { ...d.signatures },
    encrypted: false,
    version: Math.max(d.headerVersion, d.catalogVersion) / 10,
    xref: d.latestKind,
    hybrid: d.sections.some((s) => s.hybrid === true),
    updates: d.sections.length - 1,
    linearized: d.linearized,
    size: bytes.length,
  };
  Object.defineProperty(doc, INTERNAL, { value: d, enumerable: false });
  return doc;
}

/**
 * Signature facts of an opened document (also on the open() result).
 * @returns {{sigFlags:number, signed:number, unsignedFields:number, docMDP:(number|null),
 *   usageRights:boolean, xfa:boolean, lastSignatureCoversFile:(boolean|null), fieldsCut:boolean} | {error}}
 *   fieldsCut: form fields past limits.maxFields, or nested deeper than limits.maxTreeDepth, were not looked at
 */
export function signatureInfo(doc) {
  const d = doc && doc[INTERNAL];
  if (!d) return { error: { code: 'bad-doc', message: 'pass the result of open()' } };
  return { ...d.signatures };
}

/**
 * Appends one incremental update that draws the items.
 * Items (coordinates in the page's view space: origin top-left of the page as
 * displayed, y down, units of 1/72 inch times UserUnit):
 *  { page, kind: 'image', data: Uint8Array (PNG or JPEG), x, y, width, height }
 *  { page, kind: 'path', strokes: [[x0, y0, x1, y1, ...], ...], width, color?: [r, g, b] }
 *  { page, kind: 'text', text, x, y (baseline), size, font?: 'Helvetica', color? }
 *  { page, kind: 'check', x, y, width, height, color?, lineWidth? }
 * @returns {Promise<Uint8Array | {error}>}
 */
export async function append(doc, items, options = {}) {
  options = options && typeof options === 'object' ? options : {};
  const d = doc && doc[INTERNAL];
  if (!d) return { error: { code: 'bad-doc', message: 'pass the result of open()' } };
  let out;
  try {
    out = await buildUpdate(d, items, options);
  } catch (e) {
    return toError(e);
  }
  if (options.selfCheck !== false) {
    const back = await open(out, { limits: d.limits, scanContent: false });
    if (back.error || back.pages.length !== d.pages.length) {
      return { error: { code: 'self-check-failed', message: `the result did not read back${back.error ? ': ' + back.error.code : ''}` } };
    }
  }
  return out;
}

/**
 * Graphics state facts of one page's content, read on demand:
 * { contentState: 'ok' | 'fixed' | 'unknown', contentReason? } or { error }.
 * 'ok': q and Q balance. 'fixed': they do not, and append() compensates.
 * 'unknown': the content cannot be followed; append() refuses the page.
 */
export async function pageContentState(doc, index) {
  const d = doc && doc[INTERNAL];
  if (!d) return { error: { code: 'bad-doc', message: 'pass the result of open()' } };
  if (!Number.isInteger(index) || index < 0 || index >= d.pages.length) return { error: { code: 'bad-page', message: 'no such page' } };
  try {
    const c = await contentState(d, d.pages[index]);
    doc.pages[index].contentState = c.state;
    if (c.reason) doc.pages[index].contentReason = c.reason;
    return { contentState: c.state, ...(c.reason ? { contentReason: c.reason } : {}) };
  } catch (e) {
    return toError(e);
  }
}

export const capabilities = () => ({ inflate: canInflate(), deflate: canDeflate() });
