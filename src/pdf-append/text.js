// Text for the standard Type 1 fonts with WinAnsiEncoding
// (ISO 32000-1 9.6.2.2 standard 14 fonts; Annex D.2 WIN column).

export const LATIN_FONTS = Object.freeze([
  'Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique',
  'Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic',
  'Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique',
]);

// Unicode code point -> WinAnsiEncoding code, for codes 0x80-0x9F.
const HIGH = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87,
  0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e,
  0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97,
  0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};

// Returns { bytes } or { bad: { char, index } } for the first character that
// WinAnsiEncoding cannot show.
export function encodeWinAnsi(str) {
  const out = [];
  let index = 0;
  for (const ch of str) {
    const cp = ch.codePointAt(0);
    let code = -1;
    if (cp >= 0x20 && cp <= 0x7e) code = cp;
    else if (cp >= 0xa0 && cp <= 0xff) code = cp;
    else if (HIGH[cp] !== undefined) code = HIGH[cp];
    if (code < 0) return { bad: { char: ch, codePoint: cp, index } };
    out.push(code);
    index++;
  }
  return { bytes: Uint8Array.from(out) };
}
