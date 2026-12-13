// The limits of Export Excel Comments' reader (src/excel-comments-read.js), in a module of their own: the page needs
// them before a file is read (a file over the size limit is refused before the worker is asked), and importing the
// reader for them would load it and the workbook reader on the main thread. The reader imports them from here.
const MiB = 1048576;
// Set, not measured on a phone (research/export-excel-comments/limits.csv): the file, one part read whole (a comments,
// threaded comments or persons part, or a relationships part), all the comment parts of the file unpacked together, and
// notes plus threaded comments in the file.
export const LIMITS = { file: 256 * MiB, part: 64 * MiB, parts: 256 * MiB, items: 200000 };
