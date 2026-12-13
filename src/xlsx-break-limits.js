// The limits of Break Links in Excel, in a module of their own: the page says them in its sentences, and importing the
// engine (src/xlsx-break.js) for them would load it on the main thread, where it does not run (it runs in the worker).
// The engine imports them from here. The ones that are the link reader's or the shared readers' are written here as
// numbers; tests/xlsx-break.mjs checks that each equals the reader's own (src/xlsx-links.js LIMITS, ZIP_LIMITS of
// src/sheet-read/zip.js, XML_LIMITS of src/sheet-read/xml.js).
const MiB = 1048576;

// The link reader's (src/xlsx-links.js LIMITS): the file, ZIP entries, a part read whole, one sheet, places kept in its
// list.
export const READ = { bytes: 2000000000, entries: 20000, part: 64 * MiB, sheet: 2048 * MiB, rows: 200000 };

// The limits of one file, beyond the reader's (the file, entries, parts, one sheet).
// part: a part held whole (workbook, relationships, content types, a part searched for names) — the reader's 64 MiB;
// cell: characters of one cell's XML held while it is decided (set, not measured: 4 MiB. A cell Excel writes stays far
// below it, as Excel keeps a formula to 8,192 characters and a cell's text to 32,767, each at most 6 characters
// escaped; 2026-12-13: a cell of 13.5 MB of escaped text made the second read of the copy, by the shared XML reader,
// take 172 MiB); block: a rules block or the extension list of a sheet held while it is decided (set, not measured:
// 64 MiB); rows: rows kept for the report (cells turned into values; past it they are counted, not kept); text:
// characters of a formula or value kept in a report row; depth: elements inside one another in a held block (the
// shared reader's 256); tag: characters of one tag, comment, CDATA section or processing instruction (the shared
// reader's 64 KiB).
export const LIMITS = { bytes: READ.bytes, entries: READ.entries, part: READ.part, sheet: READ.sheet, cell: 4 * MiB, block: 64 * MiB, rows: 200000, text: 255, depth: 256, tag: 65536 };
