// Hostile seeds of vcf-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small card whose NOTE value goes
// on over one line for each byte of the body, so the reader joins millions of short lines into one value (2026-12-09:
// each line kept as a piece of its own took about 190 bytes of memory for 4 bytes of file). A CR or LF of the body
// becomes a space and, in the quoted-printable one, an = becomes x, so the shape of the lines stays; a NUL becomes x
// too (a NUL every few bytes makes the file look like UTF-16, a path the case nul already runs).
const te = new TextEncoder();
function lines(head, body, before, after) {
  const h = te.encode(head), tail = te.encode('\r\nEND:VCARD\r\n'), step = before.length + 1 + after.length;
  const out = new Uint8Array(h.length + body.length * step + tail.length);
  out.set(h, 0);
  let o = h.length;
  for (const b0 of body) {
    let b = b0 === 13 || b0 === 10 ? 32 : b0 === 0 ? 120 : b0;
    if (after.length && b === 61) b = 120;
    out.set(before, o); o += before.length; out[o++] = b; out.set(after, o); o += after.length;
  }
  out.set(tail, o);
  return out;
}
// folded: "NOTE:a", then CR LF, a space and one byte of the body for each byte
export const folded = (body) => lines('BEGIN:VCARD\r\nVERSION:3.0\r\nNOTE:a', body, te.encode('\r\n '), new Uint8Array(0));
// quoted-printable: "NOTE;ENCODING=QUOTED-PRINTABLE:a=", then one byte of the body and "=" (a soft line break) on each line
export const quotedPrintable = (body) => lines('BEGIN:VCARD\r\nVERSION:2.1\r\nNOTE;ENCODING=QUOTED-PRINTABLE:a=', body, te.encode('\r\n'), te.encode('='));
