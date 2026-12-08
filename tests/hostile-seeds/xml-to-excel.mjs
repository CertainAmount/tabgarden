// Hostile seed of xml-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
// XML: the body as the content of the first of two repeating elements (XML to Excel reads it as the text of a row)
export function xml(body) {
  const te = new TextEncoder(), head = te.encode('<?xml version="1.0" encoding="UTF-8"?>\n<rows><row id="1">'), tail = te.encode('</row><row id="2">x</row></rows>\n');
  const out = new Uint8Array(head.length + body.length + tail.length);
  out.set(head, 0); out.set(body, head.length); out.set(tail, head.length + body.length);
  return out;
}
