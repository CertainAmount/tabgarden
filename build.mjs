// Static site builder: one HTML page per tool per language, pre-rendered article text, sitemap with hreflang.
// Usage: node build.mjs            (local preview build)
//        node build.mjs --release  (requires SITE_URL and CONTACT_EMAIL; refuses placeholder text)
//        OUT_DIR=/tmp/x node build.mjs   (write somewhere other than dist/, used by tests/e2e.cjs)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { LANGS as PUBLIC_LANGS, ALL_LANGS, TOOLS, TOOLS_KO, GROUPS, UI, MEASURED, RESULTS, FILE_TYPES } from './tools.mjs';
import * as notices from './scripts/notices.mjs';
import { linesDate } from './scripts/line-dates.mjs';
import { gitAnswers } from './scripts/git-answers.mjs';
import { RECORD_ENV, readRecord, datePage } from './scripts/page-dates.mjs';
import { fileTypesJson } from './scripts/file-types.mjs';
import { esc, inline } from './scripts/md-inline.mjs';
import * as OWN from './scripts/own-engines.mjs';
import * as CALC from './src/car-residual.js'; // the calculator's first view is drawn here with the same code the page runs

const RELEASE = process.argv.includes('--release');
// TEST_LANGS=en,ko builds more languages than are public, for tests only (hreflang with two languages); never
// in a release and never into dist/, the folder that gets deployed.
const TEST_LANGS = (process.env.TEST_LANGS || '').split(',').filter(Boolean);
const LANGS = TEST_LANGS.length ? TEST_LANGS : PUBLIC_LANGS;
const SITE_URL = (process.env.SITE_URL || 'http://localhost:8080').replace(/\/$/, '');
const SITE_NAME = process.env.SITE_NAME || UI.en.siteName;
const ADSENSE = process.env.ADSENSE_CLIENT || ''; // ca-pub-…, ad mode (script + no CSP): only when ads are switched on
// adsense.json (committed): the publisher id for ownership verification during review. mode "verify" writes ads.txt
// and the google-adsense-account meta tag only; no ad script loads and the CSP stays.
const ADSENSE_CFG = (() => { try { return JSON.parse(fs.readFileSync(new URL('./adsense.json', import.meta.url), 'utf8')); } catch { return {}; } })();
const AD_PUB = ADSENSE ? ADSENSE.replace(/^ca-/, '') : (/^pub-\d{16}$/.test(ADSENSE_CFG.publisher || '') ? ADSENSE_CFG.publisher : '');
// indexnow.json (committed, public by design): the IndexNow key, published as /<key>.txt (see robots.txt below). A file
// that is there but unreadable or holds another kind of key stops the build; no file (a copy without it) writes no key file.
const INDEXNOW_KEY = (() => {
  const f = new URL('./indexnow.json', import.meta.url);
  if (!fs.existsSync(f)) return '';
  let k; try { k = JSON.parse(fs.readFileSync(f, 'utf8')).key; } catch { k = null; }
  if (typeof k !== 'string' || !/^[0-9a-f]{32}$/.test(k)) { console.error('indexnow.json: key must be 32 lowercase hexadecimal characters'); process.exit(1); }
  return k;
})();
const CONTACT = process.env.CONTACT_EMAIL || '';
if (RELEASE && (!process.env.SITE_URL || !CONTACT)) { console.error('release build needs SITE_URL and CONTACT_EMAIL'); process.exit(1); }

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const OUT = process.env.OUT_DIR ? path.resolve(process.env.OUT_DIR) : path.join(ROOT, 'dist'); // OUT_DIR: tests build release/ad variants elsewhere
if (TEST_LANGS.length && (RELEASE || OUT === path.join(ROOT, 'dist') || TEST_LANGS.some((l) => !ALL_LANGS.includes(l)) || !TEST_LANGS.includes('en'))) { console.error('TEST_LANGS: preview builds outside dist/ only, languages from ALL_LANGS including en'); process.exit(1); }
fs.rmSync(OUT, { recursive: true, force: true });
const write = (rel, s) => { const p = path.join(OUT, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
const copy = (from, to) => { const p = path.join(OUT, to); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.cpSync(path.join(ROOT, from), p, { recursive: true }); };

// --- content-hashed asset names ---
// Every script, the style sheet and the vendored libraries are also published under a name that holds the start
// of their SHA-256 followed by ".h" (assets/common.3f9a1c2b7d.h.js) and are cached for a year as immutable (the
// fixed ".h" lets one _headers rule per folder and extension cover every hashed file, see cacheRules); HTML is revalidated on
// every visit, so a deploy shows at once and a new page never runs with an old cached common.js.
// The hashed copies are byte-for-byte the files in src/: the import paths inside them are not rewritten.
// Instead each tool page carries an import map from the plain path to the hashed one, which the browser applies
// to static imports, dynamic import() and import.meta.resolve (used for the PDF.js worker and font data).
// So a published file can be compared with the repository by its checksum alone (verify-live.sh), and
// assets/manifest.json lists plain path -> hashed path and SHA-256 for that. The plain paths stay published
// with Cache-Control: no-cache for browsers without import maps (they then load modules by their plain paths).
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const HASH_LEN = 10;
const HASH_MARK = '.h'; // between the hash and the extension of hashed file names (not folder names): see cacheRules
const pkgVer = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', name, 'package.json'), 'utf8')).version;
const ASSET_FILES = [ // [file in this folder, published plain path, how the manifest names the source]
  ['src/common.js', '/assets/common.js'], ['src/nav.js', '/assets/nav.js'], ['src/zip-names.js', '/assets/zip-names.js'], ['src/csv-excel.js', '/assets/csv-excel.js'], ['src/pdf-pages.js', '/assets/pdf-pages.js'], ['src/pdf-used.js', '/assets/pdf-used.js'], ['src/pdf-preview.js', '/assets/pdf-preview.js'], ['src/reorder.js', '/assets/reorder.js'], ['src/page-size.js', '/assets/page-size.js'], ['src/long-page.js', '/assets/long-page.js'], ['src/long-page-worker.js', '/assets/long-page-worker.js'], ['src/pdf-stamp.js', '/assets/pdf-stamp.js'], ['src/page-numbers.js', '/assets/page-numbers.js'], ['src/pdf-crop.js', '/assets/pdf-crop.js'], ['src/compress-core.js', '/assets/compress-core.js'], ['src/location-meta.js', '/assets/location-meta.js'], ['src/photo-dates.js', '/assets/photo-dates.js'], ['src/heic-decode.js', '/assets/heic-decode.js'], ['src/wav-repair.js', '/assets/wav-repair.js'], ['src/ssim.js', '/assets/ssim.js'], ['src/style.css', '/assets/style.css'],
  ['src/hwp-read.js', '/assets/hwp-read.js'], // HWP Viewer's reader of HWP 5 and HWPX files
  ['src/heavy.js', '/assets/heavy.js'], ['src/safe-out.js', '/assets/safe-out.js'], // shared by tools: heavy work (worker jobs, progress, Stop, totals) and what may be written into a result file
  ['src/vcard.js', '/assets/vcard.js'], // VCF to Excel's reader of vCard files
  ['src/icalendar-read.js', '/assets/icalendar-read.js'], // ICS to CSV & Excel: the iCalendar reader, repeats, time zones, its .xlsx writer
  ['src/ics-merge.js', '/assets/ics-merge.js'], ['src/ics-merge-worker.js', '/assets/ics-merge-worker.js'], // Merge & Split ICS: reading, merging and splitting calendar files, and the worker that runs it
  ['src/name-dates.js', '/assets/name-dates.js'], ['src/name-dates-worker.js', '/assets/name-dates-worker.js'], ['src/name-dates-text.js', '/assets/name-dates-text.js'], // Photo Date from Filename: the date in a file name into the photo's Exif, and the worker that runs it
  ['src/rename-dates.js', '/assets/rename-dates.js'], ['src/rename-plan.js', '/assets/rename-plan.js'], ['src/rename-photos-worker.js', '/assets/rename-photos-worker.js'], // Rename Photos by Date Taken: the date reader, the names and the list, and the worker that runs the reader
  ['src/bookmarks-sheet.js', '/assets/bookmarks-sheet.js'], // Bookmarks to CSV & Excel: the table, its .xlsx and CSV
  ['src/bookmarks-firefox.js', '/assets/bookmarks-firefox.js'], // Bookmarks to CSV & Excel: Firefox's .jsonlz4 and .json backups and session files
  ['src/contacts-sheet.js', '/assets/contacts-sheet.js'], ['src/vcard-write.js', '/assets/vcard-write.js'], // Excel to VCF: columns and rows to contacts; writing vCard
  ['src/sheet-limits.js', '/assets/sheet-limits.js'], // Excel to CSV and Excel to VCF: the workbook reader's limit, in the page's words
  // Excel to VCF: the workbook reader, a copy of bets/webtools/engines/sheet-read/src, file names and contents unchanged (tests/excel-to-vcf.mjs compares them), fetched when a workbook is chosen
  ...fs.readdirSync(path.join(ROOT, 'src/sheet-read')).filter((f) => f.endsWith('.js')).sort().map((f) => [`src/sheet-read/${f}`, `/assets/sheet-read/${f}`]),
  // the bookmarks reader: a copy of bets/webtools/engines/bookmarks/src, file names and contents unchanged (tests/bookmarks.mjs compares them)
  ['src/bookmarks/index.js', '/assets/bookmarks/index.js'], ['src/bookmarks/guess.js', '/assets/bookmarks/guess.js'], ['src/bookmarks/entities.js', '/assets/bookmarks/entities.js'],
  ['src/word-comments-read.js', '/assets/word-comments-read.js'], ['src/word-comments-worker.js', '/assets/word-comments-worker.js'], ['src/word-comments-sheet.js', '/assets/word-comments-sheet.js'], ['src/word-pages.js', '/assets/word-pages.js'], // Word Comments to Excel: the reader, its worker, the table and its .xlsx and CSV; the page estimate, shared with Word Tracked Changes to Excel
  // Word Comments to Excel: the docx engine's ZIP and XML readers, a copy of bets/webtools/engines/docx/src/zip.js and xml.js, unchanged (tests/word-comments.mjs compares them)
  ['src/docx/zip.js', '/assets/docx/zip.js'], ['src/docx/xml.js', '/assets/docx/xml.js'],
  ['src/pdf-comments-read.js', '/assets/pdf-comments-read.js'], ['src/pdf-comments-sheet.js', '/assets/pdf-comments-sheet.js'], // PDF Comments to Excel: the reader (comments, the text under marks) and the table with its .xlsx
  ['src/pdf-forms-read.js', '/assets/pdf-forms-read.js'], ['src/pdf-forms-worker.js', '/assets/pdf-forms-worker.js'], ['src/pdf-forms-sheet.js', '/assets/pdf-forms-sheet.js'], // PDF Form Data to Excel: the reader of form fields, its worker, the table with its .xlsx and CSV
  ['src/pdf-forms-xfa.js', '/assets/pdf-forms-xfa.js'], // PDF Form Data to Excel: the values of an XFA form's data (its XML read by src/epub-xml.js)
  ['src/split-plan.js', '/assets/split-plan.js'], ['src/pdf-split.js', '/assets/pdf-split.js'], ['src/pdf-size-split.js', '/assets/pdf-size-split.js'], ['src/pdf-split-worker.js', '/assets/pdf-split-worker.js'], // Split PDF: which pages go into which file; opening, bookmarks and making one file; by file size, the parts found by saving; and the worker
  ['src/word-changes-read.js', '/assets/word-changes-read.js'], ['src/word-changes-worker.js', '/assets/word-changes-worker.js'], ['src/word-changes-sheet.js', '/assets/word-changes-sheet.js'], // Word Tracked Changes to Excel: the reader of revision marks, its worker, the table with its .xlsx and CSV (src/docx/ shared with Word Comments to Excel)
  ['src/sms-read.js', '/assets/sms-read.js'], ['src/sms-worker.js', '/assets/sms-worker.js'], ['src/sms-sheet.js', '/assets/sms-sheet.js'], // SMS Backup XML to Excel: the reader of the backup in pieces of bytes, its worker, the rows with their .xlsx and CSV
  ['src/xlsx-csv.js', '/assets/xlsx-csv.js'], ['src/xlsx-csv-worker.js', '/assets/xlsx-csv-worker.js'], // XLSX to CSV: the two passes over a workbook and the field rules, and its worker
  ['src/pdf-search.js', '/assets/pdf-search.js'], ['src/pdf-search-read.js', '/assets/pdf-search-read.js'], ['src/pdf-search-worker.js', '/assets/pdf-search-worker.js'], // Search Text in Multiple PDFs: the words and the text made comparable and the one-pass search, the reader of each page's text, and the worker that runs PDF.js and both
  ['src/xlsx-links.js', '/assets/xlsx-links.js'], ['src/xlsx-links-worker.js', '/assets/xlsx-links-worker.js'], ['src/xlsx-links-sheet.js', '/assets/xlsx-links-sheet.js'], // Find External Links in Excel: the reader of a workbook's links, its worker, the words of the list with its .xlsx and CSV
  ['src/epub-xml.js', '/assets/epub-xml.js'], ['src/epub-read.js', '/assets/epub-read.js'], ['src/epub-merge.js', '/assets/epub-merge.js'], ['src/epub-worker.js', '/assets/epub-worker.js'], // Merge EPUB: the XML reader of its parts, the reader of one book, the merge with its six checks, and the worker that runs them
  ['src/xml-table-read.js', '/assets/xml-table-read.js'], ['src/xml-table-worker.js', '/assets/xml-table-worker.js'], // XML to Excel: the stream reader of XML with the rows, columns, CSV and read-back, and the worker that runs it
  ['src/vcs-read.js', '/assets/vcs-read.js'], ['src/vcs-worker.js', '/assets/vcs-worker.js'], // VCS to ICS: reading vCalendar 1.0 and writing iCalendar with the read-back, and the worker that runs it
  ['src/epub-edit.js', '/assets/epub-edit.js'], ['src/epub-edit-worker.js', '/assets/epub-edit-worker.js'], // Edit EPUB Metadata: the editing of one book with its six checks, and the worker that runs it
  ['src/pdf-text.js', '/assets/pdf-text.js'], ['src/pdf-text-worker.js', '/assets/pdf-text-worker.js'], // PDF to Text: the page range, a page's lines and paragraphs and the text file's lines, and the worker that runs PDF.js and them
  ['src/trello-read.js', '/assets/trello-read.js'], ['src/trello-worker.js', '/assets/trello-worker.js'], ['src/trello-sheet.js', '/assets/trello-sheet.js'], // Trello JSON to Excel: the board reader, its worker, the tables with their .xlsx and CSV
  ['src/car-read.js', '/assets/car-read.js'], ['src/car-sheet.js', '/assets/car-sheet.js'], ['src/car-worker.js', '/assets/car-worker.js'], // AT Protocol CAR to CSV: the reader of the CAR file, the tables and copies, and the worker that runs both
  // Webarchive Viewer: the property list, archive and page readers, file names and sentences (src/webarchive/), its worker and the frame script
  ...fs.readdirSync(path.join(ROOT, 'src/webarchive')).filter((f) => f.endsWith('.js')).sort().map((f) => [`src/webarchive/${f}`, `/assets/webarchive/${f}`]),
  ['src/webarchive-worker.js', '/assets/webarchive-worker.js'], ['src/webarchive-frame.js', '/assets/webarchive-frame.js'],
  ['src/mkv-tracks.js', '/assets/mkv-tracks.js'], // MKV Default Track: the reader and writer of a Matroska file's track header (read in slices, changed in place, read back)
  ['src/mkv-remux.js', '/assets/mkv-remux.js'], ['src/mp4-write.js', '/assets/mp4-write.js'], ['src/mkv-to-mp4-worker.js', '/assets/mkv-to-mp4-worker.js'], // MKV to MP4: the Matroska reader and frame walker, the MP4 writer, and the worker that runs them
  // MP3 Volume Without Re-encoding: the frame walker and gain writer, the loudness check around the WebAssembly decoder
  // (built by research/mp3-volume-without-re-encoding/decoder/build.sh and committed, research/mp3-volume-without-re-encoding/decoder/README.md) and the worker that runs both
  ['src/mp3-gain.js', '/assets/mp3-gain.js'], ['src/mp3-peak.js', '/assets/mp3-peak.js'], ['src/mp3-gain-worker.js', '/assets/mp3-gain-worker.js'], ['src/mp3peak/mp3peak.wasm', '/assets/mp3peak/mp3peak.wasm'],
  ['src/mp3-frames.js', '/assets/mp3-frames.js'], // the frame walk shared by MP3 Volume Without Re-encoding and Join MP3 Without Re-encoding (taken out of src/mp3-gain.js)
  ['src/mp3-join.js', '/assets/mp3-join.js'], ['src/mp3-join-worker.js', '/assets/mp3-join-worker.js'], // Join MP3 Without Re-encoding: the engine and the worker that runs it
  ['src/unmerge-cells.js', '/assets/unmerge-cells.js'], ['src/unmerge-worker.js', '/assets/unmerge-worker.js'], // Unmerge Cells and Fill: the engine (merged ranges, a sheet's XML written again, the other parts copied) and its worker
  ['src/excel-comments-limits.js', '/assets/excel-comments-limits.js'], ['src/excel-comments-read.js', '/assets/excel-comments-read.js'], ['src/excel-comments-worker.js', '/assets/excel-comments-worker.js'], ['src/excel-comments-sheet.js', '/assets/excel-comments-sheet.js'], // Export Excel Comments: the reader (notes, threaded comments, people, the cells' values), its worker, and the table, CSV and .xlsx
  ['src/xlsx-break.js', '/assets/xlsx-break.js'], ['src/xlsx-break-limits.js', '/assets/xlsx-break-limits.js'], ['src/xlsx-break-worker.js', '/assets/xlsx-break-worker.js'], ['src/xlsx-break-words.js', '/assets/xlsx-break-words.js'], // Break Links in Excel: the engine (a copy of a workbook without its links: cells, names, rules, the list of linked files; the other parts copied), its worker, and the words of the page and its report
  ['src/pdf-sig.js', '/assets/pdf-sig.js'], ['src/pdf-sig-der.js', '/assets/pdf-sig-der.js'], ['src/pdf-sig-hash.js', '/assets/pdf-sig-hash.js'], ['src/pdf-sig-report.js', '/assets/pdf-sig-report.js'], ['src/pdf-sig-worker.js', '/assets/pdf-sig-worker.js'], // PDF Signature Check: the engine, its reader of CMS, X.509 and time-stamp tokens, its hashes, its limits and report, and its worker
  ['src/pdf-sig-find.js', '/assets/pdf-sig-find.js'], ['src/pdf-sig-notice.js', '/assets/pdf-sig-notice.js'], // finding signature dictionaries (PDF Signature Check's engine and the short look), and the line before Start on the PDF tools that save a new file
  ['src/xlsx-hyperlinks.js', '/assets/xlsx-hyperlinks.js'], ['src/xlsx-hyperlinks-worker.js', '/assets/xlsx-hyperlinks-worker.js'], ['src/xlsx-hyperlinks-sheet.js', '/assets/xlsx-hyperlinks-sheet.js'], // Extract Hyperlinks from Excel: the reader of a workbook's hyperlinks, its worker, and the words and outputs of the list
  ['src/xlsx-validation.js', '/assets/xlsx-validation.js'], ['src/xlsx-validation-worker.js', '/assets/xlsx-validation-worker.js'], ['src/xlsx-validation-sheet.js', '/assets/xlsx-validation-sheet.js'], // List Data Validation Rules in Excel: the reader of a workbook's data validation rules, its worker, and the words and outputs of the list
  ['src/xlsx-cfrules.js', '/assets/xlsx-cfrules.js'], ['src/xlsx-cfrules-worker.js', '/assets/xlsx-cfrules-worker.js'], ['src/xlsx-cfrules-sheet.js', '/assets/xlsx-cfrules-sheet.js'], // List Conditional Formatting Rules in Excel: the reader of a workbook's conditional formatting rules and its groups, its worker, and the words and outputs of the list
  ['src/xlsx-date-system.js', '/assets/xlsx-date-system.js'], ['src/xlsx-date-system-worker.js', '/assets/xlsx-date-system-worker.js'], // Convert Excel 1904 Date System to 1900: the engine (the date system, the date cells moved, the copy) and its worker
  ['src/xlsx-hyperstrip.js', '/assets/xlsx-hyperstrip.js'], ['src/xlsx-hyperstrip-worker.js', '/assets/xlsx-hyperstrip-worker.js'], // Remove Hyperlinks from Excel: the writer of the copy (links taken out, the rest kept) and its worker
  ['src/raw-pcm.js', '/assets/raw-pcm.js'], ['src/raw-pcm-worker.js', '/assets/raw-pcm-worker.js'], // Raw PCM to WAV: the readings, their scores and the WAV header, and the worker that reads the file in pieces
  ['src/wa-chat-read.js', '/assets/wa-chat-read.js'], ['src/wa-chat-sheet.js', '/assets/wa-chat-sheet.js'], ['src/wa-chat-worker.js', '/assets/wa-chat-worker.js'], // WhatsApp Chat to Excel: the reader of a chat's lines, the rows and copies with the reading of a file, and its worker
  ['src/json-read.js', '/assets/json-read.js'], ['src/json-table.js', '/assets/json-table.js'], ['src/json-worker.js', '/assets/json-worker.js'], // JSON to Excel: the reader of JSON and JSON Lines in pieces, the sheets and copies with the worker's jobs, and the worker
  ['src/bib-read.js', '/assets/bib-read.js'], ['src/bib-tex.js', '/assets/bib-tex.js'], ['src/bib-sheet.js', '/assets/bib-sheet.js'], ['src/bib-worker.js', '/assets/bib-worker.js'], // BibTeX to CSV or Excel: the reader of .bib files, LaTeX to text, the rows and copies, the worker
  ['src/md-table.js', '/assets/md-table.js'], ['src/xlsx-markdown.js', '/assets/xlsx-markdown.js'], ['src/xlsx-markdown-worker.js', '/assets/xlsx-markdown-worker.js'], // Excel to Markdown: the Markdown writing and the clipboard readers, the engine (the workbook read in one pass, the pasted table, the tables), and its worker
  ['src/xlsx-compare.js', '/assets/xlsx-compare.js'], ['src/xlsx-compare-worker.js', '/assets/xlsx-compare-worker.js'], ['src/xlsx-compare-sheet.js', '/assets/xlsx-compare-sheet.js'], // Compare Two Excel Files: the engine (reading both workbooks with their formulas, lining up sheets, columns and rows), its worker, and the words and saved files of the list
  ['src/car-residual.js', '/assets/car-residual.js'], // Korea Car Depreciation Chart: the residual-rate table and its chart, also drawn here at build time (calcBox)
  ['src/pdf-meta.js', '/assets/pdf-meta.js'], // Remove PDF Metadata: what a PDF holds about itself and taking it out
  ['src/pdf-meta-worker.js', '/assets/pdf-meta-worker.js'], ['src/pdf-reach.js', '/assets/pdf-reach.js'], // Remove PDF Metadata: the same work off the page, and which objects a PDF still points to
  ['src/pdf-password.js', '/assets/pdf-password.js'], // Unlock PDF and Protect PDF: reading a PDF's encryption, the owner-password check, one file's unlock or protect
  ['src/tiff-read.js', '/assets/tiff-read.js'], // TIFF to PDF: reading TIFF files (fields, strips and tiles, unpacking, fax codes)
  ['src/tiff-pdf.js', '/assets/tiff-pdf.js'], // TIFF to PDF: writing the PDF and the pictures for PNG and JPG
  ['src/csv-read.js', '/assets/csv-read.js'], ['src/text-encoding.js', '/assets/text-encoding.js'], // Fix CSV, Split CSV, Excel to VCF, VCF to Excel: reading and writing a CSV; the guess of an encoding (also XLS to XLSX)
  ['src/csv-split.js', '/assets/csv-split.js'], // Split CSV for Excel: where rows end and how parts are made (reads with src/csv-read.js)
  ['src/xls-xlsx-write.js', '/assets/xls-xlsx-write.js'], ['src/xls-xlsx-worker.js', '/assets/xls-xlsx-worker.js'], // XLS to XLSX: writing the .xlsx, and the worker that reads and writes (the reader is the sheet-read copy above)
  ['src/fake-xls-read.js', '/assets/fake-xls-read.js'], // XLS to XLSX: web pages (HTML tables) and Excel 2003 XML files with an .xls name, read in pieces in the same worker
  ['src/result-preview.js', '/assets/result-preview.js'], // the result preview under the download links (pictures, PDF pages, sound), loaded when a file is chosen
  ['src/xslt-read.js', '/assets/xslt-read.js'], // XML + XSLT Viewer: reading the chosen files (prolog, stylesheet references) without a parser
  ['src/xslt-worker.js', '/assets/xslt-worker.js'], ['src/xslt-frame.js', '/assets/xslt-frame.js'], // XML + XSLT Viewer: the worker that runs libxslt, and the one script of the result frame
  // the mail engine, a copy of bets/webtools/engines/mail/src, file names and contents unchanged (tests/mail-view.mjs compares them):
  // XML + XSLT Viewer uses its safeHtml; Email File Viewer all of it, in its worker
  ...fs.readdirSync(path.join(ROOT, 'src/mail')).filter((f) => f.endsWith('.js')).sort().map((f) => [`src/mail/${f}`, `/assets/mail/${f}`]),
  ['src/mail-worker.js', '/assets/mail-worker.js'], ['src/mail-view.js', '/assets/mail-view.js'], // Email File Viewer: the worker that reads the file, and what is shown and saved of a message
  // Sign PDF: the pdf-append engine (engines/pdf-append/src, copied unchanged), fetched when a file is chosen
  ...fs.readdirSync(path.join(ROOT, 'src/pdf-append')).filter((f) => f.endsWith('.js')).sort().map((f) => [`src/pdf-append/${f}`, `/assets/pdf-append/${f}`]),
  ['src/mp3-tags.js', '/assets/mp3-tags.js'], // Fix MP3 Tag Encoding: what is shown and written for each file
  ['src/zpl-engine.js', '/assets/zpl-engine.js'], ['src/zpl-barcodes.js', '/assets/zpl-barcodes.js'], ['src/zpl-worker.js', '/assets/zpl-worker.js'], // ZPL Viewer: the reader and drawing, the barcodes, and the worker that runs them
  // Fix MP3 Tag Encoding: the id3 engine (engines/id3/src, file names and contents unchanged; tests/mp3-tags.mjs compares them)
  ...fs.readdirSync(path.join(ROOT, 'src/id3')).filter((f) => f.endsWith('.js')).sort().map((f) => [`src/id3/${f}`, `/assets/id3/${f}`]),
  ...fs.readdirSync(path.join(ROOT, 'src/tools')).filter((f) => f.endsWith('.js')).sort().map((f) => [`src/tools/${f}`, `/assets/tools/${f}`]),
  // Crop & Rotate Image: the engine (also imported by the page), its worker, and the WebAssembly build of IJG
  // libjpeg's lossless transform, built by src/jpegtran/build.sh and committed (src/jpegtran/README.md)
  ['src/crop-engine.js', '/assets/crop-engine.js'], ['src/crop-worker.js', '/assets/crop-worker.js'], ['src/jpegtran/jpegtran.wasm', '/assets/jpegtran/jpegtran.wasm'],
  ['src/exif-orientation.js', '/assets/exif-orientation.js'], // Images to PDF and HEIC to JPG: the Exif orientation of a picture, read by Crop & Rotate Image's rule
  ['src/image-meta.js', '/assets/image-meta.js'], // HEIC to JPG and Convert Image: the Exif and colour profile writers of a JPG or PNG (no DOM)
  ['src/image-info.js', '/assets/image-info.js'], ['src/image-plan.js', '/assets/image-plan.js'], ['src/image-convert-worker.js', '/assets/image-convert-worker.js'], // Convert Image: the header reader, the plan shown before Convert, the worker that draws and writes
  ['src/resize-plan.js', '/assets/resize-plan.js'], ['src/resize-worker.js', '/assets/resize-worker.js'], // Resize Image: the size made and its halving steps, and the worker that draws and writes
  // Compress Image's two PNG formats, fetched only when one is chosen: module, worker, and the WebAssembly files
  // built from src/png/ (Rust) by src/png/build.sh and committed, so this build needs no Rust (src/png/README.md)
  ['src/png-compress.js', '/assets/png-compress.js'], ['src/png-worker.js', '/assets/png-worker.js'],
  ['src/png/png-same.wasm', '/assets/png/png-same.wasm'], ['src/png/png-fewer.wasm', '/assets/png/png-fewer.wasm'],
  ['node_modules/pdf-lib/dist/pdf-lib.esm.min.js', '/vendor/pdf-lib.esm.min.js', `npm pdf-lib@${pkgVer('pdf-lib')} dist/pdf-lib.esm.min.js`],
  ['node_modules/pdfjs-dist/build/pdf.min.mjs', '/vendor/pdfjs/pdf.min.mjs', `npm pdfjs-dist@${pkgVer('pdfjs-dist')} build/pdf.min.mjs`],
  ['node_modules/pdfjs-dist/build/pdf.worker.min.mjs', '/vendor/pdfjs/pdf.worker.min.mjs', `npm pdfjs-dist@${pkgVer('pdfjs-dist')} build/pdf.worker.min.mjs`],
  ['node_modules/fflate/esm/browser.js', '/vendor/fflate.mjs', `npm fflate@${pkgVer('fflate')} esm/browser.js`],
  // XML + XSLT Viewer: libxslt and libxml2 built to WebAssembly by xslt-polyfill (the module is inside this script)
  ['node_modules/xslt-polyfill/dist/xslt-wasm.js', '/vendor/xslt-wasm.js', `npm xslt-polyfill@${pkgVer('xslt-polyfill')} dist/xslt-wasm.js`],
  // a pdf-lib fork that can decrypt and encrypt, loaded by Unlock PDF and Protect PDF only (the other PDF pages keep pdf-lib)
  ['node_modules/@cantoo/pdf-lib/dist/pdf-lib.esm.min.js', '/vendor/cantoo-pdf-lib.esm.min.js', `npm @cantoo/pdf-lib@${pkgVer('@cantoo/pdf-lib')} dist/pdf-lib.esm.min.js`],
];
// folders PDF.js reads file by file; their hash covers every "relative name NUL sha256 LF" line, names sorted
const ASSET_DIRS = [
  ['node_modules/pdfjs-dist/cmaps', '/vendor/pdfjs/cmaps/', `npm pdfjs-dist@${pkgVer('pdfjs-dist')} cmaps/`],
  ['node_modules/pdfjs-dist/standard_fonts', '/vendor/pdfjs/standard_fonts/', `npm pdfjs-dist@${pkgVer('pdfjs-dist')} standard_fonts/`],
];
// A folder is served as notices.dirView sees it: the npm copy, with the files third-party.json "replaces" taken from
// this repository instead (Liberation Sans 2.1.5, OFL, in place of the 1.07.4 files pdfjs-dist ships)
const THIRD_PARTY = notices.loadDecl(ROOT);
const dirFiles = (src) => notices.dirView(ROOT, src, THIRD_PARTY);
const dirHash = (src) => sha256(dirFiles(src).map(([f, from]) => `${f}\0${sha256(fs.readFileSync(path.join(ROOT, from)))}\n`).join(''));
const replacedIn = (src) => Object.fromEntries([...(notices.overlays(THIRD_PARTY).get(src) || new Map())].map(([name, o]) => [name, { from: o.from, sha256: o.sha256 }]));
const ASSETS = Object.fromEntries(ASSET_FILES.map(([src, p, from]) => { const h = sha256(fs.readFileSync(path.join(ROOT, src))); return [p, { file: src, source: from || src, url: p.replace(/(\.[a-z0-9]+)$/, `.${h.slice(0, HASH_LEN)}${HASH_MARK}$1`), sha256: h }]; }));
const ASSET_DIR = Object.fromEntries(ASSET_DIRS.map(([src, p, from]) => { const h = dirHash(src); return [p, { file: src, source: from, url: p.replace(/\/$/, `.${h.slice(0, HASH_LEN)}/`), sha256: h }]; }));
const hashedUrl = (p) => { if (!ASSETS[p]) { console.error('no hashed asset for ' + p); process.exit(1); } return ASSETS[p].url; };
// the import map holds what code imports or resolves by path (not the tool scripts, which pages load by hashed name)
const IMPORT_MAP = JSON.stringify({ imports: Object.fromEntries([
  ...Object.entries(ASSETS).filter(([p]) => /\.(m?js|wasm)$/.test(p) && !p.startsWith('/assets/tools/')).map(([p, a]) => [p, a.url]),
  ...Object.entries(ASSET_DIR).map(([p, a]) => [p, a.url])]) });
const IMPORT_MAP_CSP = `'sha256-${crypto.createHash('sha256').update(IMPORT_MAP).digest('base64')}'`; // the inline map is allowed by its hash only
// static imports of a module, followed through src/ (vendored files import nothing): each becomes a modulepreload,
// so the browser fetches common.js together with the tool script instead of one after the other.
// Libraries (pdf-lib, 185 KB) are not preloaded: on the live site that preload took bandwidth from the first
// paint (Lighthouse mobile performance 91-92 with that preload, measured on the live site). Our own modules are
// preloaded after the style sheet, so the style sheet is asked for
// first. Measured locally with slow 4G (2026-11-28): merge-pdf load 1.77 s -> 1.51 s in Chromium;
// Lighthouse's simulation still counts the 185 KB pdf-lib before the first paint (merge-pdf 98 -> 97).
function staticDeps(p, seen = new Set()) {
  const a = ASSETS[p];
  if (!a || !a.file.startsWith('src/')) return seen;
  for (const m of fs.readFileSync(path.join(ROOT, a.file), 'utf8').matchAll(/^\s*(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/gm)) {
    const d = new URL(m[1], 'https://x' + p).pathname;
    if (!ASSETS[d]) { console.error(`${a.file} imports ${m[1]}, which is not a published asset`); process.exit(1); }
    if (!seen.has(d)) { seen.add(d); staticDeps(d, seen); }
  }
  return seen;
}

// --- tiny markdown: ## / ### headings, paragraphs, - lists, 1. lists, ``` blocks, **bold**, *emphasis*, `code`,
// [text](url). {ko:text} marks a few words of Korean inside an English page (WCAG 3.1.2, language of parts):
// <span lang="ko">. The inline part (and esc) is scripts/md-inline.mjs, tested without a build by tests/md-inline.test.mjs
// Tables: GitHub-style pipe tables. A line "Table: …" right before a table becomes its <caption>; the first
// row is the header (th scope=col), the first cell of each row is its row header (th scope=row), and cells that
// are only a number (with an optional unit) are right-aligned. The wrapper scrolls sideways on narrow screens;
// a captioned one is a named, focusable region so keyboard users can scroll it (axe scrollable-region-focusable).
// A table without a caption stops the build: its wrapper would have no name and no tabindex, which axe reports at
// 360 px once the table is wider than the screen (organize-pdf, 2026-11-30).
let tableNo = 0;
const NUM = /^[~≈<>]?\s?-?[\d.,]+(\s?(%|KB|MB|GB|dB|px|bytes|B|pt|ms|x|×))?$/;
function md(text) {
  const out = []; let para = []; let list = null; let table = null; let caption = null;
  const cells = (l) => l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const flush = () => {
    if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; }
    if (list) { out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; }
    if (table) { // first row is the header, the |---| row is skipped; the first cell of each row is its row header
      const [head, ...rows] = table.filter((r) => !/^\|[\s:|-]+\|$/.test(r)).map(cells);
      if (!caption) throw new Error(`table without a "Table: ..." caption line right before it: ${table[0]}`);
      const id = `tbl-${++tableNo}`;
      const wrap = caption ? `<div class="table-wrap" role="region" aria-labelledby="${id}" tabindex="0">` : '<div class="table-wrap">';
      out.push(`${wrap}<table>${caption ? `<caption id="${id}">${inline(caption)}</caption>` : ''}<thead><tr>${head.map((c, i) => `<th scope="col"${i && rows.every((r) => NUM.test(r[i] || '')) ? ' class="n"' : ''}>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => (i ? `<td${NUM.test(c) ? ' class="n"' : ''}>${inline(c)}</td>` : `<th scope="row">${inline(c)}</th>`)).join('')}</tr>`).join('')}</tbody></table></div>`);
      table = null; caption = null;
    }
  };
  // ``` fences: the lines between them as they are (a command, a sample of a file's text) in <pre><code>, escaped, not
  // read as markdown. They were read as paragraphs: the backticks showed as text and the sample's lines ran together
  // (pdf-to-text, mkv-default-track; 2026-12-11). A focusable box: it scrolls sideways when a line is longer than the screen
  let code = null;
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    let m;
    if (code) { if (/^```\s*$/.test(line)) { out.push(`<pre class="code" tabindex="0"><code>${esc(code.join('\n'))}</code></pre>`); code = null; } else code.push(line); continue; }
    if (/^```[\w-]*$/.test(line.trim())) { flush(); code = []; continue; }
    if (!line.trim()) { flush(); continue; }
    if (/^\|.*\|$/.test(line)) { if (!table) { const c = para.length === 1 && /^Table:\s+/.test(para[0]) ? para[0].replace(/^Table:\s+/, '') : null; if (c) para = []; flush(); caption = c; table = []; } table.push(line); continue; }
    if (table) flush();
    if ((m = line.match(/^(#{2,3})\s+(.*)$/))) { flush(); const lvl = m[1].length; out.push(`<h${lvl}>${inline(m[2])}</h${lvl}>`); continue; }
    if ((m = line.match(/^-\s+(.*)$/))) { if (para.length) flush(); if (!list || list.tag !== 'ul') { flush(); list = { tag: 'ul', items: [] }; } list.items.push(m[1]); continue; }
    if ((m = line.match(/^\d+\.\s+(.*)$/))) { if (para.length) flush(); if (!list || list.tag !== 'ol') { flush(); list = { tag: 'ol', items: [] }; } list.items.push(m[1]); continue; }
    if (list) flush();
    para.push(line.trim());
  }
  if (code) throw new Error('a ``` block without its closing ```');
  flush();
  return out.join('\n');
}

function readContent(lang, name) {
  const p = path.join(ROOT, 'content', lang, name + '.md');
  if (!fs.existsSync(p)) { if (RELEASE) { console.error('missing content ' + p); process.exit(1); } return null; }
  const raw = fs.readFileSync(p, 'utf8');
  // <!-- … --> notes for editors are removed from the page. A [CHECK] inside one does not block a release
  // (the visible text is what must be settled), but it is printed so it is not forgotten.
  for (const m of raw.matchAll(/<!--([\s\S]*?)-->/g)) if (/\[CHECK\]/.test(m[1])) console.warn(`note: open [CHECK] in a comment in ${path.relative(ROOT, p)}: ${m[1].trim().slice(0, 120)}`);
  const t = raw.replace(/<!--[\s\S]*?-->\n?/g, '');
  if (RELEASE && /TODO|lorem ipsum|\[CHECK\]/i.test(t)) { console.error('placeholder text in ' + p); process.exit(1); }
  return t.replace(/\{\{CONTACT_EMAIL\}\}/g, CONTACT ? `[${CONTACT}](mailto:${CONTACT})` : 'contact address pending').replace(/\{\{SITE_NAME\}\}/g, SITE_NAME)
    .replace(/\{\{M:(\w+)\}\}/g, (m, k) => { if (!(k in MEASURED)) { console.error(`unknown {{M:${k}}} in ${p}`); process.exit(1); } return MEASURED[k]; });
}

// English is served at the domain root: `/` is the English home, other pages live under /en/.
// There is no separate /en/ home: /en/ 301s to /.
const homePath = (lang) => (lang === 'en' ? '/' : `/${lang}/`);
const relPath = (lang, slug = '') => (slug ? `/${lang}/${slug}/` : homePath(lang));
const url = (lang, slug = '') => SITE_URL + relPath(lang, slug);
// Which language versions of a page exist: English has the home page, the guide list, the site map and each tool
// page; a legal page needs its label in UI[lang]; a guide needs content/<lang>/guides/<slug>.md.
// Another language (Korean, 2026-12-03) has only the pages written for it, page by page: the home page and a tool page
// when content/<lang>/_home.md or <id>.md exists, a legal page when its label and content/<lang>/_<slug>.md exist, the
// guide list when it has a guide, no site map page. Its other links go to the English page and say so (langLink).
const contentExists = (lang, name) => fs.existsSync(path.join(ROOT, 'content', lang, name + '.md'));
function hasVersion(lang, slug) {
  if (lang !== 'en') {
    if (slug === '') return contentExists(lang, '_home');
    if (TOOLS.some((x) => x.id === slug)) return contentExists(lang, slug);
    if (slug === 'sitemap') return false;
    if (slug === 'guides') return fs.existsSync(path.join(ROOT, 'content', lang, 'guides')) && fs.readdirSync(path.join(ROOT, 'content', lang, 'guides')).some((f) => f.endsWith('.md'));
    const key = { about: 'about', privacy: 'privacyPolicy', contact: 'contact', terms: 'terms', 'how-we-measure': 'howWeMeasure' }[slug];
    if (key) return !!UI[lang][key] && contentExists(lang, '_' + slug);
    const g = slug.match(/^guides\/(.+)$/);
    return !!g && contentExists(lang, 'guides/' + g[1]);
  }
  if (['', 'guides', 'sitemap'].includes(slug) || TOOLS.some((x) => x.id === slug)) return true;
  const legal = { about: 'about', privacy: 'privacyPolicy', contact: 'contact', terms: 'terms', 'how-we-measure': 'howWeMeasure' }[slug];
  if (legal) return !!UI[lang][legal];
  const g = slug.match(/^guides\/(.+)$/);
  return !!g && fs.existsSync(path.join(ROOT, 'content', lang, 'guides', g[1] + '.md'));
}
// hreflang only where a page really has two or more language versions: Google's
// page is about "multiple versions of a page for different languages or regions" (developers.google.com/search/
// docs/specialty/international/localized-versions); with English only, every page pointed at itself twice (en and
// x-default), which says nothing. The same list feeds the page's <head> and sitemap.xml, so the two cannot disagree
// ("The three methods are equivalent from Google's perspective"); each version lists itself and every other
// version, x-default is the English page. tests/e2e.cjs builds with TEST_LANGS=en,ko to check the two-language case.
const altList = (slug) => { const v = LANGS.filter((l) => hasVersion(l, slug)); return v.length < 2 ? [] : [...v.map((l) => [l, url(l, slug)]), ...(v.includes('en') ? [['x-default', url('en', slug)]] : [])]; };
// A link from a page in `lang` to `slug`: its own version when there is one, else the English page with hreflang="en"
// and "(English)" in the language of the page (UI[lang].inEnglish) in the link text, so a reader sees where it goes.
// For English pages both are what they always were: href="/en/<slug>/" (or "/") and no mark.
const langHref = (lang, slug) => (lang === 'en' || hasVersion(lang, slug) ? relPath(lang, slug) : relPath('en', slug));
const langAttr = (lang, slug) => `href="${langHref(lang, slug)}"${lang === 'en' || hasVersion(lang, slug) ? '' : ' hreflang="en"'}`;
const langMark = (lang, slug) => (lang === 'en' || hasVersion(lang, slug) ? '' : ` (${esc(UI[lang].inEnglish)})`);
// a tool's name in a language: its own name, else UI[lang].toolNames (tools whose entry has no name in that language), else English
// links written in an article of a page in another language that go to an English page (/en/… or /): hreflang="en", and
// "(English)" in that language at the end of the link text unless the text says it already
const enLinks = (lang, html) => (lang === 'en' ? html : html.replace(/<a href="(\/en\/[^"]*|\/)">([\s\S]*?)<\/a>/g, (m, u, t) => `<a href="${u}" hreflang="en">${t.endsWith(`(${esc(UI[lang].inEnglish)})`) ? t : `${t} (${esc(UI[lang].inEnglish)})`}</a>`));
const nameIn = (lang, x) => x.name[lang] || UI[lang].toolNames?.[x.id] || x.name.en;
function alternates(slug) {
  return altList(slug).map(([l, u]) => `<link rel="alternate" hreflang="${l}" href="${u}">\n`).join('');
}
const OG_IMAGE = `${SITE_URL}/assets/og.png`;
const SOURCE_URL = 'https://github.com/CertainAmount/tabgarden'; // public copy of src/, build.mjs, tools.mjs, tests/
const OG_ALT = 'TabGarden logo, a seedling inside a browser tab, with the words: PDF and image tools that run in your browser.';
const ORG = { '@type': 'Organization', name: SITE_NAME, url: SITE_URL + '/' };
// The home page's Organization (E-E-A-T bundle 2026-11-30, developers.google.com/search/docs/appearance/structured-data/
// organization: no required properties; logo at least 112 x 112 px, crawlable, a Google Images format). Only what the
// site shows: the name, the address, the public code repository (footer "Source code") and the contact address, which
// the home page and the contact page show. The logo is the 512 x 512 PNG icon the site already serves. No street
// address, phone, founding date or people.
const ORG_FULL = { ...ORG, logo: `${SITE_URL}/assets/icons/icon-512.png`, sameAs: [SOURCE_URL], ...(CONTACT ? { email: CONTACT } : {}) };
const ld = (obj) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...obj }).replace(/</g, '\\u003c')}</script>`;
const breadcrumbs = (items) => ({ '@type': 'BreadcrumbList', itemListElement: items.map(([name, u], i) => ({ '@type': 'ListItem', position: i + 1, name, item: u })) });

// --- page dates: sitemap <lastmod>, a guide's visible date and its JSON-LD dateModified are one value ---
// The value is the commit time of the last change to what the page is made from, exactly as git records it (git log
// %cI: to the second, with the committer's UTC offset), a W3C datetime (www.w3.org/TR/NOTE-datetime: "YYYY-MM-DD
// Thh:mm:ssTZD"; Google: lastmod "should reflect the date and time of the last significant update", build-sitemap).
// The visible date is the calendar day written in that value.
// "What it is made from" (Google, 2023 lastmod post: primary text, structured data or links count; sidebar and
// footer do not): the page's own Markdown, a tool's script and the shared scripts its entry lists in `uses`, and only
// the lines of tools.mjs that hold its own visible text (git log -L follows those lines through history; a commit
// that changed only comments there, or only keys the page does not show such as a tool's menu group, does not count:
// TOOL_LINES below), never the template in build.mjs.
// A page whose own text is the same as in the last deploy keeps the date it had there, whatever its sources' commits say
// (scripts/page-dates.mjs, putPage below): most commits to a tool's script change no word of its page (2026-12-23).
// A release build refuses dates it cannot vouch for: no git history, a shallow clone, or a source with
// uncommitted changes (its date would only be the build time). The test suite builds releases from a working tree
// into a temporary folder: SITEMAP_ALLOW_UNCOMMITTED=1 is honoured only when OUT_DIR is not dist/, the folder that
// gets deployed, so a deployable release can never carry such dates. A preview build dates them now.
const ALLOW_DIRTY = process.env.SITEMAP_ALLOW_UNCOMMITTED === '1' && path.resolve(OUT) !== path.join(ROOT, 'dist');
const isoUtc = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');
const NOW = isoUtc(Date.now());
const dateProblems = [];
// each question asked once in a build; answers of `git log` shared between builds only where the build cannot be deployed
const git = gitAnswers(ROOT, { dir: ALLOW_DIRTY ? process.env.GIT_ANSWERS_DIR || '' : '' });
process.on('exit', (code) => { if (code === 0) try { git.leave(); } catch { /* the next build asks git itself */ } });
const W3C_DT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(Z|[+-]\d\d:\d\d)$/;
const gitTimes = (out) => out.split('\n').filter((l) => W3C_DT.test(l));
const later = (a, b) => (!a ? b : !b ? a : Date.parse(b) > Date.parse(a) ? b : a);
// line ranges in tools.mjs, found by their text (1-based, inclusive); null when not there. A range never includes
// the brace lines around a block ("{", "},"): git log -L gives a commit that adds a neighbouring block right next
// to those shared lines to this range too (adding a tool block would date the block before it).
const lineRange = {
  block: (startRe, end) => (lines) => { const i = lines.findIndex((l) => startRe.test(l)); if (i < 0) return null; const j = lines.findIndex((l, k) => k > i && l === end); return j < 0 || j < i + 2 ? null : [i + 2, j]; },
  tool: (id) => (lines) => { const i = lines.findIndex((l) => l.includes(`id: '${id}'`)); if (i < 0) return null; const j = lines.findIndex((l, k) => k > i && l === '  },'); return j < 0 ? null : [i + 1, j]; },
  toolKey: (id, key) => (lines) => { const r = lineRange.tool(id)(lines); if (!r) return null; const k = lines.findIndex((l, n) => n >= r[0] - 1 && n < r[1] && new RegExp(`^\\s+${key}: `).test(l)); return k < 0 ? null : [k + 1, k + 1]; },
  ui: (lang, re) => (lines) => { const a = lines.indexOf(`  ${lang}: {`); if (a < 0) return null; const b = lines.findIndex((l, k) => k > a && (/^  [a-z]{2}: \{$/.test(l) || l === '};')); const k = lines.findIndex((l, n) => n > a && n < b && re.test(l)); return k < 0 ? null : [k + 1, k + 1]; },
  head: (n) => (lines) => [1, Math.min(n, lines.length)],
};
const MEASURED_LINES = lineRange.block(/^export const MEASURED = \{$/, '};');
// What a block of tools.mjs holds that its own page does not show (scripts/line-dates.mjs linesDate hidden): a commit
// that changed only that leaves the page's date alone (2026-12-21: moving 11 tools to a new menu group, one `group`
// value each, had moved 11 dates). A tool entry: `group` names the menu group, which only the site menu, the list
// above the footer and the home page show (the home page counts the groups by its own lines) and which picks the
// Related tools, a list of other tools' names and lines that does not date the page either (a new tool there does
// not). `uses` lists the shared scripts that date the page (their own commits count as whole files, below); the list
// itself is not on the page, the tool's script loads them. `search` is a robots tag in the head, no text. GROUPS on the
// home page: `near` only picks Related tools on tool pages. Every other key is on the page as text, an attribute or
// what its script is given: id, accept, multiple, name, short, title, description, limit, run, runAgain, startDisabled, credit, note, kind, measured, guides, next,
// strings, jsKeys (2026-12-21).
const withHidden = (fn, open, close, drop) => Object.assign((lines) => fn(lines), { hidden: { find: fn, open, close, drop } });
const TOOL_LINES = (id) => withHidden(lineRange.tool(id), '({', '})', ({ group, uses, search, ...rest }) => rest);
const GROUPS_LINES = withHidden(lineRange.block(/^export const GROUPS = \[$/, '];'), '[', ']', (gs) => gs.map(({ near, ...g }) => g));
// a tool's Korean texts (tools.mjs TOOLS_KO, an entry "  '<id>': {" … "  },"), the lines inside its braces
const koToolLines = (id) => (lines) => { const a = lines.indexOf('export const TOOLS_KO = {'); if (a < 0) return null; const i = lines.findIndex((l, k) => k > a && l === `  '${id}': {`); if (i < 0) return null; const j = lines.findIndex((l, k) => k > i && l === '  },'); return j < 0 ? null : [i + 2, j]; };
// sources: 'path' (whole file, renames followed), { file, ranges: [fn] } (only those lines), { set: 'dir' } (files
// added to or removed from a folder: a list page's links). Returns UTC times; published = the first commit.
// the rows of the About page's own-code table, once per build (scripts/own-engines.mjs)
let ownRows = null;
function ownEnginesRows() {
  try { return (ownRows ||= OWN.ownEngines({ root: ROOT, git, tools: TOOLS, noGit: (why) => dateProblems.push(why) })); } catch (e) { console.error(String(e.message)); process.exit(1); }
}
function sourceDates(sources) {
  let published = null, modified = null, dirty = false;
  const seen = (t) => { modified = later(modified, t); };
  for (const s of sources) {
    const rel = typeof s === 'string' ? s : s.file || s.set || s.spec;
    try {
      if (typeof s === 'string') {
        const log = gitTimes(git(['log', '--follow', '--format=%cI', '--', rel]));
        if (!log.length) { dateProblems.push(`${rel}: no git history`); dirty = true; continue; }
        if (!published || Date.parse(log[log.length - 1]) < Date.parse(published)) published = log[log.length - 1];
        // the latest change comes from plain log: --follow leaves out merge commits (a merge whose result differs from
        // both sides is a change too) and keeps a side branch's commit whose change a merge then dropped (the file is
        // as on the other side; plain log follows that side, as the e2e lastmod check does). --follow only for the
        // first commit (renames) and when plain log finds nothing.
        const latest = gitTimes(git(['log', '-1', '--format=%cI', '--', rel]))[0];
        seen(latest || log[0]);
        if (git(['status', '--porcelain', '--', rel]).trim()) { dateProblems.push(`${rel}: uncommitted changes`); dirty = true; }
        // a page that shows {{M:…}} figures changes when those figures change
        if (/\{\{M:\w+\}\}/.test(fs.readFileSync(path.join(ROOT, rel), 'utf8'))) sources.push({ file: 'tools.mjs', ranges: [MEASURED_LINES] });
      } else if (s.spec) {
        // files matched by a git pathspec (a tool's measured result files, research/<id>/*.csv): the newest commit of
        // any of them; none committed, or one changed and not committed, dates the page with the build time
        const t = gitTimes(git(['log', '-1', '--format=%cI', '--', s.spec]))[0];
        if (!t) { dateProblems.push(`${s.spec}: no git history`); dirty = true; continue; }
        seen(t);
        if (git(['status', '--porcelain', '--untracked-files=all', '--', s.spec]).trim()) { dateProblems.push(`${s.spec}: uncommitted changes`); dirty = true; }
      } else if (s.set) {
        seen(gitTimes(git(['log', '-1', '--format=%cI', '--diff-filter=ADR', '--', rel]))[0]);
        if (git(['status', '--porcelain', '--untracked-files=all', '--', rel]).split('\n').some((l) => /^(\?\?|A|D|R| D)/.test(l))) { dateProblems.push(`${rel}: files added or removed, not committed`); dirty = true; }
      } else {
        const head = git(['show', `HEAD:./${rel}`]).split('\n'), work = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        const found = s.ranges.map((r) => [r(head), r.hidden]).filter(([x]) => x);
        for (const r of s.ranges) { const h = r(head); if (!h ? r(work.split('\n')) : !work.includes(head.slice(h[0] - 1, h[1]).join('\n'))) { dateProblems.push(`${rel}: lines for this page changed, not committed`); dirty = true; } }
        // one log per range, the latest of them (as tests/e2e.cjs does). One log over several -L ranges gave the
        // merge commit of a --no-ff merge whose two sides changed different ranges, dating the page by the merge
        // although the merge changed none of its lines. In a script (tools.mjs), a commit that certainly changed
        // only comments in these lines is not an update of the page; one the reader is unsure about counts
        // (scripts/line-dates.mjs, the same function e2e checks the dates with; Markdown has no such comments, so
        // every commit counts there)
        for (const [[a, b], hidden] of found) { const t = linesDate(git, rel, [[a, b]], { hidden }); if (!t || !W3C_DT.test(t)) throw new Error('no commit time for these lines'); seen(t); }
      }
    } catch (e) { dateProblems.push(`${rel}: git not available (${String(e.message).split('\n')[0]})`); dirty = true; }
  }
  if (dirty) modified = NOW;
  return { published: published || modified || NOW, modified: modified || NOW };
}
const longDate = (d, lang) => new Date(d.slice(0, 10) + 'T00:00:00Z').toLocaleDateString(lang === 'ko' ? 'ko-KR' : 'en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

// Tool groups (tools.mjs GROUPS, ROADMAP.md): a tool whose group is not one of them stops the build, so a branch that
// still says 'file' (the group split on 2026-11-30) or a misspelt group cannot slip into a group of its own. A coming
// name that is already a tool (by name or address) stops it too: a released tool leaves the coming list.
{
  const ids = GROUPS.map((g) => g.id), slugOf = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  for (const x of TOOLS) if (!ids.includes(x.group)) { console.error(`tools.mjs: ${x.id} has group '${x.group}', which is not one of GROUPS: ${ids.map((i) => `'${i}'`).join(', ')}.` + (x.group === 'file' ? " The 'file' group was split on 2026-11-30: CSV, VCF and other spreadsheet data -> 'data', HWP and mail files -> 'doc', ZIP and WAV -> 'archive', calculators -> 'calc' (bets/webtools/ROADMAP.md)." : '')); process.exit(1); }
  for (const g of GROUPS) {
    if (!TOOLS.some((x) => x.group === g.id)) { console.error(`tools.mjs: the group '${g.id}' has no tool; leave it out of GROUPS until one is released (its coming names wait in ROADMAP.md)`); process.exit(1); }
    for (const n of g.near) if (!ids.includes(n)) { console.error(`tools.mjs: GROUPS ${g.id} near names an unknown group '${n}'`); process.exit(1); }
    for (const c of g.coming) { const hit = TOOLS.find((x) => Object.values(x.name).some((v) => v.toLowerCase() === c.toLowerCase()) || x.id === slugOf(c)); if (hit) { console.error(`tools.mjs: '${c}' is in GROUPS ${g.id} coming, but ${hit.id} is already a tool; take it out of the coming list`); process.exit(1); } }
  }
  for (const lang of ALL_LANGS) for (const g of ids) if (!UI[lang].navGroups?.[g]) { console.error(`tools.mjs: UI.${lang}.navGroups has no name for the tool group '${g}'`); process.exit(1); }
}
// Tools kept out of search results (tools.mjs `search: false`, 2026-12-23): the page has a noindex tag (page() below) and no
// line in sitemap.xml, and stays in the menus, the lists, the site map page and the page dates like every other. Nothing in
// robots.txt or _headers: a crawler must be able to open the page to read the tag, and the tag is said in one place. The
// whole list of pages, these included, goes into assets/manifest.json, so that what goes through the site's pages (the
// tests, verify-live.sh) does not lose them with sitemap.xml (tests/site-pages.cjs).
const OUT_OF_SEARCH = new Set(TOOLS.filter((x) => x.search === false).map((x) => x.id));
for (const x of TOOLS) if (x.search !== undefined && x.search !== false) { console.error(`tools.mjs: ${x.id} has search: ${JSON.stringify(x.search)}; write search: false (kept out of search results) or leave it out`); process.exit(1); }
// What each tool gives back and how its page shows it (tools.mjs RESULTS, 2026-12-01): every tool has one line with
// known values; preview 'none' needs its reason (previewWhyNone) on a tool that was not on the site on 2026-12-01.
// PREVIEW_NONE_2026_12_01 is the list of that day (bets/webtools/improve/2026-12-01-result-form-sweep.md): it may only
// get shorter, as tools gain a preview (tests/e2e.cjs checks it against the same list).
const PREVIEW_NONE_2026_12_01 = ['compress-pdf', 'unlock-pdf', 'protect-pdf', 'tiff-to-pdf', 'remove-location', 'resize-image'];
{
  const KINDS = ['pdf', 'image', 'table', 'text', 'document', 'audio', 'archive', 'chart', 'contacts'], PREVIEWS = ['pages', 'image', 'table', 'text', 'audio', 'frame', 'cards', 'none'], DELIVERS = ['single', 'links+zip', 'zip'];
  const stop = (m) => { console.error('tools.mjs RESULTS: ' + m); process.exit(1); };
  if (!RESULTS || typeof RESULTS !== 'object') stop('missing (export const RESULTS = { <tool id>: { kind, preview, deliver } })');
  for (const id of Object.keys(RESULTS)) if (!TOOLS.some((x) => x.id === id)) stop(`'${id}' is not a tool`);
  for (const x of TOOLS) {
    const r = RESULTS[x.id];
    if (!r) stop(`no line for ${x.id}: say what it gives back (kind), how its page shows the result (preview) and how several results are handed over (deliver)`);
    const extra = Object.keys(r).filter((k) => !['kind', 'preview', 'deliver', 'previewWhyNone'].includes(k));
    if (extra.length) stop(`${x.id}: unknown ${extra.join(', ')}`);
    if (!KINDS.includes(r.kind)) stop(`${x.id}: kind '${r.kind}' is not one of ${KINDS.join(', ')}`);
    if (!PREVIEWS.includes(r.preview)) stop(`${x.id}: preview '${r.preview}' is not one of ${PREVIEWS.join(', ')}`);
    if (!DELIVERS.includes(r.deliver)) stop(`${x.id}: deliver '${r.deliver}' is not one of ${DELIVERS.join(', ')}`);
    if (r.previewWhyNone !== undefined && (r.preview !== 'none' || typeof r.previewWhyNone !== 'string' || r.previewWhyNone.trim().length < 20)) stop(`${x.id}: previewWhyNone only with preview 'none', a sentence of at least 20 characters`);
    if (r.preview === 'none' && !PREVIEW_NONE_2026_12_01.includes(x.id) && !r.previewWhyNone) stop(`${x.id}: preview 'none' on a new tool needs previewWhyNone (why the result cannot be shown on the page); people searching for the tool expect to see the result first (docs/FLOW.md, the expected result comes first)`);
  }
}
// The file types the tools bring (tools.mjs FILE_TYPES), checked and put together (scripts/file-types.mjs, which says
// what stops the build); on every tool page whose scripts load src/common.js
let FILE_TYPES_JSON;
try { FILE_TYPES_JSON = fileTypesJson({ FILE_TYPES, TOOLS, toolsSource: fs.readFileSync(path.join(ROOT, 'tools.mjs'), 'utf8'), commonSource: fs.readFileSync(path.join(ROOT, 'src/common.js'), 'utf8') }); } catch (e) { console.error(e.message); process.exit(1); }
// [group, its tools in TOOLS order]: the order of the header menu, the home page sections and the list above the footer
const GROUPED = GROUPS.map((g) => [g, TOOLS.filter((x) => x.group === g.id)]);
const toolLink = (lang, slug) => (x) => `<li><a ${langAttr(lang, x.id)}${x.id === slug ? ' aria-current="page"' : ''}>${esc(nameIn(lang, x))}${langMark(lang, x.id)}</a></li>`;
const comingLine = (lang, g) => (g.coming.length ? `<p class="coming">${esc(UI[lang].comingNext)}: ${esc(g.coming.join(', '))}</p>` : '');

// Header menu (redesign 2026-11-30, regrouped the same day): "Tools", one disclosure that opens every tool under its
// group heading (tools.mjs GROUPS), plus Guides. Measured against group buttons (one per group on a wide screen,
// "Tools" on a narrow one): improve/data/2026-11-30-nav-groups/MEASURE.md. One structure at every width: one row with
// the site name from 320 px, every tool on screen after one tap, each link once in the page. <details> opens without
// JavaScript; src/nav.js adds Esc and closing on a tap outside. The current page's link carries aria-current="page"
// and on a tool page the Tools button is marked (.here); a guide marks Guides with aria-current="true" (the section
// it is in), the guide list with "page". The group names are <p> with ids that label their lists (not headings: the
// panel sits before the page's h1).
function siteNav(lang, slug) {
  const t = UI[lang], link = toolLink(lang, slug), here = TOOLS.some((x) => x.id === slug);
  const all = `<details class="nav-all${here ? ' here' : ''}" name="site-nav"><summary>${esc(t.navTools)}</summary><div class="nav-panel"><div class="nav-cols">${GROUPED.map(([g, tools]) => `<div class="nav-sec${tools.length > 10 ? ' nav-wide' : ''}"><p class="nav-h" id="nh-${g.id}">${esc(t.navGroups[g.id])}</p><ul aria-labelledby="nh-${g.id}">${tools.map(link).join('')}</ul></div>`).join('')}</div></div></details>`;
  const inGuides = slug === 'guides' || String(slug).startsWith('guides/');
  return `${all}<a class="nav-guides${inGuides ? ' here' : ''}" ${langAttr(lang, 'guides')}${slug === 'guides' ? ' aria-current="page"' : inGuides ? ' aria-current="true"' : ''}>${esc(t.guides)}${langMark(lang, 'guides')}</a>`;
}
// Every tool by group, above the footer of every page but the home page (whose cards are the same list), so a visitor
// who arrived on one page from search sees the other groups' tools without opening the header menu (research
// 2026-11-30, improve/2026-11-30-nav-desktop-research.md §7). Same groups and order as siteNav, plain links, no script.
// Its landmark name (t.toolIndex) differs from the header menu's (t.allTools): two navigation landmarks, two names.
function toolIndex(lang, slug) {
  const t = UI[lang];
  const groups = GROUPED.map(([g, tools]) => `<section><h3>${esc(t.navGroups[g.id])}</h3><ul>${tools.map(toolLink(lang, slug)).join('')}</ul></section>`).join('');
  return `<nav class="tool-index" aria-labelledby="tool-index-h"><h2 id="tool-index-h">${esc(t.toolIndex)}</h2>${lang === 'en' ? '' : `<p class="lang-note">${esc(t.inEnglishNote)}</p>`}${groups}</nav>`;
}

// AD_FREE: pages that never carry the ad script, even in ad mode: the site map is a list of links for finding pages,
// and an ad there would sit among them. Such a page keeps its CSP in ad mode. A page marked noindex (the 404 page) never
// carries ads either: AdSense does not allow ads on error pages or on pages without content of their own.
// The guide list is a list of links and the contact page holds only how to reach us: neither is a page of content.
const AD_FREE = new Set(['sitemap', 'guides', 'contact']);
function page({ lang, slug = '', title, description, body, script, type = 'website', jsonld = [], noindex = false }) {
  const ads = ADSENSE && !AD_FREE.has(slug) && !noindex;
  const t = UI[lang];
  const adHead = ads ? `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${esc(ADSENSE)}" crossorigin="anonymous"></script>\n<meta name="google-adsense-account" content="${esc(ADSENSE)}">` : '';
  const verifyHead = !ADSENSE && AD_PUB ? `<meta name="google-adsense-account" content="ca-${esc(AD_PUB)}">` : '';
  // CSP stays a <meta> tag, not a _headers header: the same policy then applies on the live host, on
  // *.pages.dev previews and on the local test server (tests/serve.cjs), and e2e checks it on every run.
  // A header copy would add frame-ancestors only, which <meta> cannot carry; not needed while nothing frames us.
  // Ad mode (ADSENSE_CLIENT set): the CSP is left out, as before. AdSense loads scripts, frames and beacons
  // from a list of Google hosts that Google does not publish as fixed, and a missing host breaks ads silently.
  // Before ads go live: build with a fake ca-pub value locally, record every host the ad script uses, and
  // decide whether a tool-page CSP that keeps connect-src 'self' can coexist with ads.
  // Also in ad mode: no manual ad slots are built. During the AdSense review only Auto ads (the script in
  // <head>) run; manual placements come after approval, away from the tool controls.
  // media-src blob: (2026-12-11): Repair WAV's Listen plays a copy from the Blob address of its download link, made on
  // this page (a blob: address belongs to the origin that made it); without it <audio src="blob:…"> is refused.
  const csp = ads ? '' : `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self'; script-src 'self' ${IMPORT_MAP_CSP} https://static.cloudflareinsights.com; worker-src 'self' blob:; connect-src 'self' blob: data: https://cloudflareinsights.com; object-src 'none'; base-uri 'none'">`;
  const nav = siteNav(lang, noindex ? null : slug);
  const cur = (s) => (!noindex && s === slug ? ' aria-current="page"' : ''); /* the one link to this very page carries aria-current */
  // language switcher only when there is something to switch to (an empty labelled span was an axe violation)
  const versions = LANGS.filter((l) => hasVersion(l, slug)); // a guide not yet translated links no other language
  const langLinks = noindex || versions.length < 2 ? '' : `<nav class="langs" aria-label="${esc(t.language)}">${versions.map((l) => l === lang ? `<strong>${l.toUpperCase()}</strong>` : `<a href="${relPath(l, slug)}" hreflang="${l}">${l.toUpperCase()}</a>`).join(' · ')}</nav>`;
  const canonical = url(lang, slug);
  const outOfSearch = OUT_OF_SEARCH.has(slug) ? '<meta name="robots" content="noindex">\n' : ''; // a tool page kept out of search: this line only, the rest of its head stays
  const seoHead = noindex ? '<meta name="robots" content="noindex">' : `${outOfSearch}<link rel="canonical" href="${canonical}">
${alternates(slug)}<meta property="og:type" content="${type}">
<meta property="og:site_name" content="${esc(SITE_NAME)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${canonical}">
<meta property="og:locale" content="${lang === 'ko' ? 'ko_KR' : 'en_US'}">
<meta property="og:image" content="${OG_IMAGE}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(OG_ALT)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${OG_IMAGE}">
<meta name="twitter:image:alt" content="${esc(OG_ALT)}">${jsonld.length ? '\n' + jsonld.map(ld).join('\n') : ''}`;
  return emailOff(`<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${csp}
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${seoHead}
<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#166534">
<link rel="stylesheet" href="${hashedUrl('/assets/style.css')}">${script ? `\n<script type="importmap">${IMPORT_MAP}</script>${[...staticDeps(script)].filter((d) => !d.startsWith('/vendor/')).map((d) => `\n<link rel="modulepreload" href="${hashedUrl(d)}">`).join('')}` : ''}
${adHead}${verifyHead}
</head>
<body>
<a class="skip" href="#main">${esc(t.skip)}</a>
<header class="top"><a class="brand" href="${homePath(lang)}"${cur('')}>${esc(SITE_NAME)}</a><nav class="tools-nav" aria-label="${esc(t.allTools)}">${nav}</nav>${langLinks}</header>
<main id="main" tabindex="-1">${body}</main>
${slug === '' && !noindex ? '' : toolIndex(lang, noindex ? null : slug) + '\n'}<footer><a ${langAttr(lang, 'about')}${cur('about')}>${t.about}${langMark(lang, 'about')}</a> · <a ${langAttr(lang, 'privacy')}${cur('privacy')}>${t.privacyPolicy}${langMark(lang, 'privacy')}</a> · <a ${langAttr(lang, 'contact')}${cur('contact')}>${t.contact}${langMark(lang, 'contact')}</a> · <a ${langAttr(lang, 'terms')}${cur('terms')}>${t.terms}${langMark(lang, 'terms')}</a>${t.howWeMeasure ? ` · <a ${langAttr(lang, 'how-we-measure')}${cur('how-we-measure')}>${t.howWeMeasure}${langMark(lang, 'how-we-measure')}</a>` : ''} · <a ${langAttr(lang, 'sitemap')}${cur('sitemap')}>${t.siteMap}${langMark(lang, 'sitemap')}</a> · <a href="${SOURCE_URL}">${t.sourceCode}</a><p>${esc(t.tagline)}</p></footer>
<script type="module" src="${hashedUrl('/assets/nav.js')}"></script>${script ? `\n<script type="module" src="${hashedUrl(script)}"></script>` : ''}
</body>
</html>
`);
}
// Cloudflare's Email Address Obfuscation (on for the zone) rewrites addresses into "[email protected]" plus a
// decoding script, so without JavaScript the contact address is invisible. email_off comments turn it off
// for these links and for code blocks that show an address (the sample email of Email File Viewer); an address anywhere
// else stops the build here, not half an hour into the release checks (developers.cloudflare.com/waf/tools/scrape-shield/email-address-obfuscation/).
const ADDRESS = /[a-z0-9._-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/i;
function emailOff(html) {
  const out = html.replace(/<a href="mailto:[^"]+">[^<]*<\/a>|<pre\b[^>]*>[\s\S]*?<\/pre>/g, (m) => (m.startsWith('<a') || ADDRESS.test(m) ? `<!--email_off-->${m}<!--/email_off-->` : m));
  const left = out.replace(/<!--email_off-->[\s\S]*?<!--\/email_off-->/g, '').replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, '').match(ADDRESS);
  if (left) { console.error(`email address outside email_off: ${left[0]} on ${(html.match(/<title>([^<]*)/) || [])[1]}`); process.exit(1); }
  return out;
}

// sitemap.xml entries by language and slug; written at the end in SITEMAP_ORDER (see there)
const sitemapDates = {}; // lang -> slug -> lastmod
function addUrl(lang, slug, lastmod) {
  if (!W3C_DT.test(lastmod) || Date.parse(lastmod) > Date.now() + 60e3) { console.error(`sitemap: bad lastmod ${lastmod} for /${lang}/${slug}`); process.exit(1); }
  (sitemapDates[lang] ||= {})[slug] = lastmod;
}
// Every page of the sitemap is written here: drawn with its git date, compared with the last deploy, and given the date
// that deploy recorded when its own text is the same (scripts/page-dates.mjs). render(date) -> the page's HTML; the page,
// its structured data, sitemap.xml and the site map page (through sitemapDates) all get the one date returned.
// render may run twice: Markdown is turned into HTML outside it (md() numbers tables across the site).
let RECORD; try { RECORD = readRecord(process.env[RECORD_ENV]); } catch (e) { console.error(e.message); process.exit(1); }
const datedHow = { kept: [], changed: [], new: [], git: [], listed: [] };
function putPage(lang, slug, gitDate, render) {
  const at = relPath(lang, slug), { html, date, how } = datePage(RECORD, at, gitDate, render);
  datedHow[how].push(at); write(`${at.slice(1)}index.html`, html); addUrl(lang, slug, date);
}

// Raw data behind the guides: research/<slug>/ holds the CSV files, the measuring scripts and SOURCES.md
// (credits and method). Those text files are published at /research/<slug>/; the test photos and generated
// test files (inputs/, crops/) are not, nor is anything over 200 KB. A guide links them with {{RESEARCH}}.
const RESEARCH_EXT = /\.(csv|md|cjs|mjs|py)$/;
const RESEARCH_MAX = 200 * 1024;
const kb = (n) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);
function researchFiles(slug) {
  const dir = path.join(ROOT, 'research', slug);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && RESEARCH_EXT.test(e.name))
    .map((e) => ({ name: e.name, size: fs.statSync(path.join(dir, e.name)).size })).filter((f) => f.size <= RESEARCH_MAX)
    .sort((a, b) => (a.name === 'SOURCES.md' ? -1 : b.name === 'SOURCES.md' ? 1 : a.name.localeCompare(b.name)));
}
const researchUsed = new Set();
const researchPage = {}; // research folder -> the first page that links its files (for /research/<slug>/ redirects)
const researchPagesOf = {}; // research folder -> every page that links its files (the About page counts its tools' own pages)
function researchLinks(slug, page) {
  const files = researchFiles(slug);
  if (!files.length) { console.error('{{RESEARCH}} but no research files for ' + slug); process.exit(1); }
  researchUsed.add(slug); researchPage[slug] ||= page; (researchPagesOf[slug] ||= new Set()).add(page);
  return files.map((f) => `[${f.name}](/research/${slug}/${f.name}) (${kb(f.size)})`).join(', ');
}

// guides: content/<lang>/guides/<slug>.md, first line "# Title", second line "description: …"
function loadGuides(lang) {
  const dir = path.join(ROOT, 'content', lang, 'guides');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((x) => x.endsWith('.md')).sort().map((f) => {
    const slug = f.replace(/\.md$/, '');
    const [first, second, ...rest] = readContent(lang, 'guides/' + slug).replace(/\{\{RESEARCH\}\}/g, () => researchLinks(slug, `/${lang}/guides/${slug}/`)).split('\n');
    const title = first.replace(/^#\s*/, '').trim();
    const description = ((second || '').match(/^description:\s*(.*)$/) || [, ''])[1].trim();
    if (!title || !description) { console.error('guide needs "# Title" and "description:" lines: ' + f); process.exit(1); }
    return { slug, title, description, text: rest.join('\n'), ...sourceDates([`content/${lang}/guides/${f}`]) };
  });
}
// only the strings the browser code reads (src/common.js, src/tools/*.js) go into each tool page
// tools whose Start button sits in a band kept at the bottom of the screen (a tall grid or preview above it)
const RUN_BAR = new Set(['organize-pdf', 'crop-image', 'sign-pdf']);
const JS_KEYS = ['a4', 'letter', 'orientation', 'portrait', 'landscape', 'orientAuto', 'margin', 'marginNone', 'marginNarrow', 'marginWide', 'noEnlarge', 'warnNotEnlarged', 'warnAnimated', 'needFiles', 'needFile', 'needTwo', 'errWidth', 'errPercent', 'errRange', 'errRangeOut', 'errFirstPage', 'errFirstPageLow', 'errEngine', 'startDisabled', 'warnFontData', 'after', 'before', 'choose', 'chooseOne', 'done', 'download', 'downloadAll', 'eachPage', 'error', 'fit', 'format', 'height', 'keepRatio', 'moveDown', 'moveUp', 'pageSize', 'pages', 'percent', 'quality', 'remove', 'scale', 'selected', 'unit', 'width', 'working',
  'doneNotes', 'moreNotes', 'details', 'skippedPdf', 'skippedImage', 'warnTruncated', 'warnKeptOriginal', 'warnKeptFormat', 'errEmpty', 'errEncrypted', 'errPassword', 'errBadPdf', 'errBadImage', 'errMemory', 'errUnknownFile', 'errUnknown', 'errCanvas', 'hintCanvasImage', 'errCanvasTarget', 'errPageTooBig', 'tryDpi', 'noDpiFits', 'errTooMuch', 'errStopped', 'zipTooBig', 'zipNotLoaded', 'zipSameNames', 'pagesHint', 'autoSaved', 'errNoPages', 'autoSavedZip', 'zipFailed', 'errNoPagesInPdf', 'errMemoryAll', 'runAgain', 'doneAgain', 'doneNotesAgain',
  'targetSize', 'targetUnit', 'targetUsed', 'targetHelp', 'errTarget', 'namesMore', 'targetAlready', 'targetJpg', 'targetMissed', 'targetMissedKept', 'targetLossy',
  'pageTools', 'pagesLabel', 'rotateLeft', 'rotateRight', 'moveEarlier', 'moveLater', 'removePage', 'keepPage', 'pagesHelp', 'pageName', 'pageMoved', 'pageRotated', 'pageRemoved', 'removedShort', 'rotatePageN', 'removePageN', 'keepPageN',
  'saidRotated', 'saidMoved', 'saidRemoved', 'saidKept', 'pagesLoading', 'pagesReady', 'pagesReadyOne', 'previewFonts', 'pagesBig', 'errAllRemoved', 'errPreviewEngine',
  'cpLevel', 'cpSmaller', 'cpBalanced', 'cpBetter', 'cpOption', 'cpHint', 'cpRaised', 'cpSummary', 'cpQualityKept', 'cpKeptOriginal', 'errCompressEngine', 'cpSmallGain', 'cpKeptOriginalNoImages', 'cpKindSkipped', 'cpFailed', 'cpSigned', 'cpViewUnknown', 'cpViewLarge', 'cpViewLargeOne', 'cpViewLargeOnly', 'cpStill', 'cpOnPage', 'cpOnPages', 'cpHintFirst',
  'psKeep', 'psLegal', 'psA3', 'psA5', 'psFirst', 'psLargest', 'psMore', 'psScaling', 'psFit', 'psShrink', 'psOrientAuto', 'psUnit', 'psApply', 'psAll', 'psListed', 'psPages', 'psCount', 'psCountOne',
  'psErrPagesEmpty', 'psErrPagesBad', 'psErrPagesOut', 'psErrMargin', 'psDone', 'psOthers', 'psOthersOne', 'psWrong', 'psLost', 'psAnd', 'psBookmarks', 'psBookmarkOne', 'psFields', 'psFieldOne', 'psShared', 'psSharedOne', 'psOffBox', 'psOffBoxOne', 'psSigned', 'psSignedOne'];
// a tool can name its main button differently (Organize PDF Pages: Save PDF); the hint and the label after a run that name it go along
// a tool's own strings (`jsKeys` in its tools.mjs entry) go into its page only, so other tool pages do not grow;
// `strings` holds sentences of one tool that are not in UI at all (Compress Image's PNG labels)
// `next` in a tool's entry: tools named on one line under its results (src/common.js run option next), by their names and
// pages in this language; left out of a page whose language has no UI.nextLabel, so no English line on such a page
const nextOf = (t, tool, lang) => (tool.next && t.nextLabel ? { next: { label: t.nextLabel, links: tool.next.map((id) => {
  const x = TOOLS.find((y) => y.id === id);
  if (!x || x === tool) { console.error(`tools.mjs: ${tool.id} next names '${id}', which is not another tool`); process.exit(1); }
  return { href: langHref(lang, id), text: nameIn(lang, x) };
}) } } : {});
// A note a tool keeps in its options box from the first paint (tools.mjs `note`: an id and the keys of its strings for a
// title and a list), written by the build rather than drawn by the script, so nothing under it moves when the script
// runs (PDF Signature Check 2026-12-12: drawn by its script, its box moved the page 0.029 at 360 px); style.css hides it
// without JavaScript, when the options box keeps no space
const optionsNote = (tool, lang) => {
  if (!tool.note) return '';
  const s = tool.strings[lang] || tool.strings.en, id = tool.note.id;
  return `<div class="${id}" id="${id}" role="note" aria-labelledby="${id}-h"><p class="${id}-h" id="${id}-h">${esc(s[tool.note.title])}</p><ul>${s[tool.note.items].map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
};
const jsStrings = (t, tool, lang) => tool.kind === 'calc' ? (tool.strings[lang] || tool.strings.en) : ({ ...nextOf(t, tool, lang), ...Object.fromEntries([...JS_KEYS, ...(tool.jsKeys || [])].filter((k) => lang === 'en' || k in t).map((k) => { if (!(k in UI.en)) { console.error(`tools.mjs: ${tool.id} names a string ${k} that UI.en does not have`); process.exit(1); } return [k, t[k]]; })), ...(tool.startDisabled?.[lang] ? { startDisabled: tool.startDisabled[lang] } : {}), ...(tool.runAgain?.[lang] ? { runAgain: tool.runAgain[lang] } : {}), ...(tool.strings ? tool.strings[lang] || tool.strings.en : {}) });
// A tool page in another language than English (Korean, 2026-12-03) must not show an English sentence where the
// English page shows one of its strings. The build stops when, for that page:
// - its tools.mjs entry has no text in that language for name, short, title, description, limit, run, runAgain or
//   startDisabled where it has an English one, or its `strings` have no block in that language with exactly the
//   English keys;
// - a UI key of JS_KEYS or its jsKeys whose name appears in the page's scripts (its own and what they import, followed
//   as for modulepreload) has no value in UI[lang] (keys no script of the page names are left out of the page);
// - a value has other {placeholders} than the English one (the script fills in the English names).
const placeholders = (v) => [...String(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
function langStrings(lang, tool) {
  if (lang === 'en') return;
  const bad = [], t = UI[lang];
  for (const f of ['name', 'short', 'title', 'description', 'limit', 'run', 'runAgain', 'startDisabled']) if (tool[f]?.en && !tool[f][lang]) bad.push(`${f}.${lang} missing`);
  for (const f of ['run', 'runAgain', 'startDisabled']) if (tool[f]?.en && tool[f][lang] && placeholders(tool[f].en) !== placeholders(tool[f][lang])) bad.push(`${f}: placeholders differ`);
  if (tool.strings) {
    const en = tool.strings.en, own = tool.strings[lang];
    if (!own) bad.push(`strings.${lang} missing`);
    else {
      const a = Object.keys(en).sort().join(' '), b = Object.keys(own).sort().join(' ');
      if (a !== b) bad.push(`strings.${lang} keys differ from strings.en: missing ${Object.keys(en).filter((k) => !(k in own)).join(' ') || '-'}; extra ${Object.keys(own).filter((k) => !(k in en)).join(' ') || '-'}`);
      for (const k of Object.keys(en)) if (k in own && placeholders(en[k]) !== placeholders(own[k])) bad.push(`strings.${lang}.${k}: placeholders {${placeholders(own[k])}}, English {${placeholders(en[k])}}`);
    }
  }
  const script = `/assets/tools/${tool.id}.js`, text = [script, ...staticDeps(script)].map((p) => fs.readFileSync(path.join(ROOT, ASSETS[p].file), 'utf8')).join('\n');
  for (const k of [...JS_KEYS, ...(tool.jsKeys || [])]) {
    if (!(k in t)) { if (new RegExp(`\\b${k}\\b`).test(text)) bad.push(`UI.${lang}.${k} missing (the page's scripts name it)`); continue; }
    if (placeholders(UI.en[k]) !== placeholders(t[k])) bad.push(`UI.${lang}.${k}: placeholders {${placeholders(t[k])}}, English {${placeholders(UI.en[k])}}`);
  }
  if (bad.length) { console.error(`tools.mjs: the ${lang} page of ${tool.id} would show English or wrong text:\n  ` + bad.join('\n  ')); process.exit(1); }
}
// The guide list says under each guide what its test measured, with a link to the raw data.
// The lines live in content/<lang>/_guide-list.md ("slug: text", one per guide) and not in the guides, so a change
// to them dates the list page, not the guides. Every guide needs a line and every line a guide.
function guideListLines(lang, guides) {
  const c = readContent(lang, '_guide-list'); if (c == null) return {};
  const lines = Object.fromEntries(c.split('\n').filter((l) => l.trim()).map((l) => { const m = l.match(/^([a-z0-9-]+):\s+(.+)$/); if (!m) { console.error('_guide-list.md: line is not "slug: text": ' + l); process.exit(1); } return [m[1], m[2].trim()]; }));
  const missing = guides.filter((g) => !lines[g.slug]).map((g) => g.slug), extra = Object.keys(lines).filter((s) => !guides.some((g) => g.slug === s));
  if (missing.length || extra.length) { console.error(`_guide-list.md (${lang}): no line for ${missing.join(', ') || '-'}; no guide for ${extra.join(', ') || '-'}`); process.exit(1); }
  return lines;
}
const guideCards = (lang, list, measuredLines = {}) => list.map((g) => `<li class="card"><a href="/${lang}/guides/${g.slug}/"><strong>${esc(g.title)}</strong><span>${esc(g.description)}</span></a>${measuredLines[g.slug] ? `<p>${esc(UI[lang].guideMeasured)} ${esc(measuredLines[g.slug])}${researchUsed.has(g.slug) ? ` <a href="/research/${g.slug}/SOURCES.md">${esc(UI[lang].rawData)}</a>` : ''}</p>` : ''}</li>`).join('');
// One short line on tool and guide pages: who made the page and how, with the date it last changed
// (the about page said it, these pages did not). The same plain line everywhere, no long block; the
// details stay on the about and method pages. It goes before the date so the date is not fused with the lead.
// Where: a guide has it under its heading and lead, before the article; a tool page under the tool box (2026-12-11:
// between the heading and the lead it took 3 lines of a 360 px phone and pushed the tool down)
// "On this page": an article with three or more h2 gets ids on them and a list of links to them, which sits beside the
// text on a wide screen and is hidden on a narrow one (style.css .page-toc). It comes before the article, so it is
// also first in reading and Tab order. Only the page's own headings and the list's name.
function withToc(lang, html) {
  const heads = [...html.matchAll(/<h2>([\s\S]*?)<\/h2>/g)];
  if (heads.length < 3 || !UI[lang].onThisPage) return { html, toc: '' };
  const used = new Set(); const items = [];
  const out = html.replace(/<h2>([\s\S]*?)<\/h2>/g, (m, inner) => {
    const text = inner.replace(/<[^>]+>/g, '');
    let id = 's-' + (text.toLowerCase().replace(/&[a-z#0-9]+;/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'part');
    for (let n = 2; used.has(id); n++) id = id.replace(/-\d+$/, '') + '-' + n;
    used.add(id); items.push(`<li><a href="#${id}">${text}</a></li>`);
    return `<h2 id="${id}">${inner}</h2>`;
  });
  // the list's name is an attribute that style.css shows (with empty alternative text, so it is read once, as the
  // landmark's name): as page text it ran into the line before it ("raw data On this page") and added shared 7-grams
  return { html: out, toc: `<nav class="page-toc" aria-label="${esc(UI[lang].onThisPage)}"><ol>${items.join('')}</ol></nav>` };
}
// the list and its article in one box: from 1000 px the list is a column beside the article and follows the scroll (style.css
// .with-toc). The box ends with the article, so the list never runs over what comes after it (related lists, tool list)
// a table of 8 columns or more in the article (.toc-wide): with the list beside it, three such tables (Compress PDF, Split
// Long PDF Page, the car chart) were 8 to 132 px wider than the article's column from 1000 to 1200 px wide and scrolled
// sideways; style.css puts that page's list beside the text from 1280 px (improve/data/2026-12-12-cls-after-file)
const WIDE_TABLE = /<thead><tr>(?:<th\b[^>]*>(?:(?!<\/th>)[\s\S])*<\/th>){8,}<\/tr><\/thead>/;
const tocArticle = (a) => a.toc ? `<div class="with-toc${WIDE_TABLE.test(a.html) ? ' toc-wide' : ''}">${a.toc}<article class="article">${a.html}</article></div>` : `<article class="article">${a.html}</article>`;
const madeLine = (lang, modified) => { const t = UI[lang]; return `<p class="meta">${t.madeBy ? `${esc(t.madeBy)} <a ${langAttr(lang, 'about')}>${esc(t.madeByAbout)}${langMark(lang, 'about')}</a>${t.howWeMeasure ? `, <a ${langAttr(lang, 'how-we-measure')}>${esc(t.howWeMeasure.toLowerCase())}${langMark(lang, 'how-we-measure')}</a>` : ''}. ` : ''}${esc(t.updated)}: <time datetime="${modified}">${esc(longDate(modified, lang))}</time></p>`; };

// A calculator (tools.mjs kind 'calc', Korea Car Depreciation Chart): no file input, so not the file tool box. The form,
// the summary, the chart and the table are drawn here for the first row of the table with no price and no date, with
// the same code the page script runs (src/car-residual.js), so the page does not move when the script takes over;
// without JavaScript the rates are still there to read. The chart is drawn 640 units wide and redrawn at its real width.
function calcBox(lang, tool, t) {
  const S = tool.strings[lang] || tool.strings.en, v = CALC.compute({ kind: CALC.ROWS[0].id }), c = CALC.chartSvg(v, S, 640, 0);
  const n = v.points.length, read = CALC.readout(v, S, 0);
  return `<section class="tool calc" aria-label="${esc(tool.name[lang])}">
  <p class="privacy-note">🔒 ${esc(t.privacy)}</p>
  <form id="cd-form" class="cd-form" novalidate>
    <label class="cd-kind">${esc(S.cdKind)}<select id="cd-kind">${CALC.ROWS.map((r) => `<option value="${r.id}">${esc(S.cdKinds[r.id])}</option>`).join('')}</select></label>
    <label>${esc(S.cdPrice)}<input id="cd-price" type="text" inputmode="numeric" autocomplete="off" aria-describedby="cd-price-hint"></label>
    <p id="cd-price-hint" class="hint">${esc(S.cdPriceHint)}</p>
    <fieldset class="cd-reg"><legend>${esc(S.cdReg)}</legend><label>${esc(S.cdYear)}<input id="cd-year" type="text" inputmode="numeric" maxlength="4" autocomplete="off"></label><label>${esc(S.cdMonth)}<select id="cd-month"><option value="">—</option>${S.cdMonths.map((m, i) => `<option value="${i + 1}">${esc(m)}</option>`).join('')}</select></label></fieldset>
    <label>${esc(S.cdDate)}<input id="cd-date" type="date" min="1950-01-01" max="2099-12-31" aria-describedby="cd-date-hint"></label>
    <p id="cd-date-hint" class="hint">${esc(S.cdDateHint)}</p>
  </form>
  <p id="status" class="status" role="status" tabindex="-1"></p>
  <dl id="cd-sum" class="cd-sum">${CALC.summaryHtml(v, S)}</dl>
  <div id="cd-chart" class="cd-chart" role="slider" tabindex="0" aria-label="${esc(S.cdChartName)}" aria-valuemin="0" aria-valuemax="${n - 1}" aria-valuenow="0" aria-valuetext="${esc(read)}"><svg id="cd-svg" class="cd-svg" viewBox="${c.viewBox}" aria-hidden="true" focusable="false">${c.inner}</svg></div>
  <p id="cd-read" class="cd-read">${esc(read)}</p>
  <div class="cd-actions"><button type="button" id="cd-copy" class="btn">${esc(S.cdCopy)}</button><button type="button" id="cd-csv" class="btn">${esc(S.cdCsv)}</button><button type="button" id="cd-print" class="btn">${esc(S.cdPrint)}</button><button type="button" id="cd-link" class="btn">${esc(S.cdLink)}</button></div>
  <div id="output" class="output"></div>
  <div class="table-wrap cd-wrap" role="region" aria-labelledby="cd-cap" tabindex="0"><table id="cd-table" class="cd-table"><caption id="cd-cap">${esc(CALC.captionText(v, S))}</caption><thead><tr><th scope="col">${esc(S.cdColYears)}</th><th scope="col" class="n">${esc(S.cdColRate)}</th><th scope="col" class="n">${esc(S.cdColValue)}</th><th scope="col" class="n">${esc(S.cdColDrop)}</th></tr></thead><tbody id="cd-rows">${CALC.rowsHtml(v, S)}</tbody></table></div>
  <p class="cd-src">${esc(S.cdSrc)} <a href="${CALC.SOURCE.url}" hreflang="ko">${esc(S.cdSrcLink)}</a> ${esc(S.cdNotAffiliated)}</p>
  <noscript>${esc(t.noJs)}</noscript>
</section>`;
}

for (const lang of LANGS) {
  const t = UI[lang];
  const guides = loadGuides(lang);
  const guideBySlug = Object.fromEntries(guides.map((g) => [g.slug, g]));
  const homeCrumb = [t.home, url(lang)];
  // the site-wide measurements (offline, requests, page weight, Lighthouse, axe) have their own raw data folder; the
  // method page lists its files and the measured lines on the home and tool pages link its SOURCES.md
  const siteData = t.measuredData && t.howWeMeasure ? (researchLinks('site-measurements', `/${lang}/how-we-measure/`), ` · <a href="/research/site-measurements/SOURCES.md"${lang === 'en' ? '' : ' hreflang="en"'}>${esc(t.measuredData)}${lang === 'en' ? '' : ` (${esc(t.inEnglish)})`}</a>`) : '';
  // tool pages
  for (const tool of TOOLS) {
    if (!hasVersion(lang, tool.id)) continue; // a page in another language only where content/<lang>/<id>.md exists
    langStrings(lang, tool);
    // a tool article links its own measurement files with {{RESEARCH:slug}} (guides use {{RESEARCH}})
    const article = readContent(lang, tool.id)?.replace(/\{\{RESEARCH:([a-z0-9-]+)\}\}/g, (m, slug) => researchLinks(slug, `/${lang}/${tool.id}/`));
    const others = TOOLS.filter((x) => x.id !== tool.id);
    // Related tools: at most 4 tools of its group, the ones next to it in the group's order (2 after, 2 before, going
    // round), so every tool is still linked from its neighbours while a growing group does not put the same long list
    // of lines on each of its pages (the list of all tools is above the footer of every page). A group with fewer than
    // 3 others fills up to 3 from its GROUPS near groups, in that order, never from an unrelated one (a calculator
    // among file tools); none at all leaves it out
    const group = TOOLS.filter((x) => x.group === tool.group), gi = group.indexOf(tool);
    const ring = [1, -1, 2, -2].map((d) => group[(gi + d + group.length * 2) % group.length]).filter((x, i, arr) => x !== tool && arr.indexOf(x) === i);
    const same = group.length - 1 <= 4 ? others.filter((x) => x.group === tool.group) : ring, near = GROUPS.find((g) => g.id === tool.group).near.flatMap((n) => others.filter((x) => x.group === n));
    const related = [...same, ...near].slice(0, Math.max(3, same.length)).map((x) => `<li><a ${langAttr(lang, x.id)}>${esc(nameIn(lang, x))}${langMark(lang, x.id)}</a>${x.short[lang] ? ` — ${esc(x.short[lang])}` : ''}</li>`).join('');
    const tg = (tool.guides || []).map((s) => { if (guides.length && !guideBySlug[s]) { console.error(`tools.mjs: ${tool.id} links missing guide ${s}`); process.exit(1); } return guideBySlug[s]; }).filter(Boolean);
    const relatedGuides = tg.length ? `<aside class="related" aria-labelledby="related-guides"><h2 id="related-guides">${esc(t.relatedGuides)}</h2><ul>${tg.map((g) => `<li><a href="/${lang}/guides/${g.slug}/">${esc(g.title)}</a> — ${esc(g.description)}</li>`).join('')}</ul></aside>` : '';
    // a tool page's date (sitemap lastmod, the visible date and dateModified): its article, its script, the shared
    // scripts its entry declares in `uses` (src/pdf-pages.js for the three PDF page tools: what a saved file keeps),
    // its own entry in tools.mjs (name, lead, title, related guides) and its measured sentence; not the rest of
    // tools.mjs, so a new tool or a button label elsewhere does not move it
    for (const u of tool.uses || []) if (!fs.existsSync(path.join(ROOT, u))) { console.error(`tools.mjs: ${tool.id} uses missing ${u}`); process.exit(1); }
    const modified = sourceDates([`content/${lang}/${tool.id}.md`, `src/tools/${tool.id}.js`, ...(tool.uses || []), { file: 'tools.mjs', ranges: [TOOL_LINES(tool.id), ...(lang === 'ko' && TOOLS_KO[tool.id] ? [koToolLines(tool.id)] : []),
      lineRange.ui(lang, new RegExp(`^\\s+${tool.measured || 'toolMeasured'}: `)), lineRange.ui(lang, /^\s+measuredData: /), ...(tool.id === 'pdf-to-images' ? [lineRange.ui(lang, /^\s+toolMeasuredFonts: /)] : [])] }]).modified;
    const art = withToc(lang, article ? enLinks(lang, md(article)) : '');
    const body = (date) => `
<h1>${esc(tool.name[lang])}</h1>
<p class="lead">${esc(tool.short[lang])}</p>
${tool.limit?.[lang] ? `<p class="tool-limit">${esc(tool.limit[lang])}</p>\n` : ''}${tool.kind === 'calc' ? calcBox(lang, tool, t) : `<section class="tool" aria-label="${esc(tool.name[lang])}">
  <p class="privacy-note">🔒 ${esc(t.privacy)}</p>
  <div id="drop" class="drop"><label class="btn picker primary">${esc(tool.multiple ? t.choose : t.chooseOne)}<input id="file" class="vh" type="file" accept="${tool.accept}" ${tool.multiple ? 'multiple' : ''}></label> <span>${esc(tool.multiple ? t.drop : t.dropOne)}</span></div>
  <ul id="filelist" class="filelist"></ul>
  <div id="options" class="options" data-tool="${tool.id}">${optionsNote(tool, lang)}</div>
  ${RUN_BAR.has(tool.id) ? '<div class="run-bar">' : ''}<button id="run" class="btn primary" type="button" aria-disabled="true" aria-describedby="run-hint">${esc(tool.run?.[lang] || t.run)}</button>${RUN_BAR.has(tool.id) ? '</div>' : ''}
  <p id="run-hint" class="hint">${esc(tool.startDisabled?.[lang] || t.startDisabled)}</p>
  <p id="status" class="status" role="status" tabindex="-1"></p>
  <div id="progress" class="progress" aria-hidden="true" hidden><progress max="1" value="0"></progress> <span></span></div>
  <div id="output" class="output"></div>
  <noscript>${esc(t.noJs)}</noscript>
</section>`}
${madeLine(lang, date)}
${tool.credit?.ko ? `<p class="credit"><span lang="ko">${esc(tool.credit.ko)}</span>${lang === 'ko' ? '' : ' ' + esc(tool.credit[lang] || tool.credit.en)}</p>\n` : ''}${t.toolMeasured ? `<p class="measured">${esc(tool.measured ? t[tool.measured] : t.toolMeasured)}${tool.id === 'pdf-to-images' && t.toolMeasuredFonts ? ' ' + esc(t.toolMeasuredFonts) : ''} <a ${langAttr(lang, 'how-we-measure')}>${esc(t.howWeMeasure)}${langMark(lang, 'how-we-measure')}</a>${siteData}</p>` : ''}
${tocArticle(art)}
${relatedGuides}
${related ? `<aside class="related" aria-labelledby="related-tools"><h2 id="related-tools">${esc(t.related)}</h2><ul>${related}</ul></aside>` : ''}
<script id="ui-strings" type="application/json">${JSON.stringify(jsStrings(t, tool, lang)).replace(/</g, '\\u003c')}</script>
${staticDeps(`/assets/tools/${tool.id}.js`).has('/assets/common.js') ? `<script id="file-types" type="application/json">${FILE_TYPES_JSON.replace(/</g, '\\u003c')}</script>` : ''}`;
    putPage(lang, tool.id, modified, (date) => page({ lang, slug: tool.id, title: tool.title?.[lang] || `${tool.name[lang]} — ${SITE_NAME}`, description: tool.description?.[lang] || tool.short[lang], body: body(date), script: `/assets/tools/${tool.id}.js`,
      jsonld: [{ '@type': 'WebPage', name: tool.name[lang], url: url(lang, tool.id), dateModified: date, inLanguage: lang, isPartOf: { '@type': 'WebSite', name: SITE_NAME, url: url(lang) } },
        breadcrumbs([homeCrumb, [tool.name[lang], url(lang, tool.id)]])] }));
  }
  // home (English: the domain root)
  // home: one section per tool group (GROUPS order), its heading, its cards and its coming names
  const cards = GROUPED.map(([g, tools]) => `<section class="home-group" aria-labelledby="g-${g.id}"><h2 id="g-${g.id}">${esc(t.navGroups[g.id])}</h2><ul class="cards">${tools.map((x) => `<li class="card"><a href="/${lang}/${x.id}/"><strong>${esc(x.name[lang])}</strong><span>${esc(x.short[lang])}</span></a></li>`).join('')}</ul>${comingLine(lang, g)}</section>`).join('');
  const intro = readContent(lang, '_home');
  // the English home's short list over the group sections (tools.mjs UI.en.homeStart, test E4 2026-12-08): a fixed list,
  // the same tool links as in the cards under it (those stay), no script
  const startIds = lang === 'en' && t.homeStart ? t.homeStart.ids : [];
  for (const id of startIds) if (!TOOLS.some((x) => x.id === id)) { console.error(`tools.mjs: homeStart names '${id}', which is not a tool`); process.exit(1); }
  const start = startIds.length ? `<section class="home-start" aria-labelledby="start-h"><h2 id="start-h">${esc(t.homeStart.title)}</h2><ul>${startIds.map((id) => `<li><a href="/${lang}/${id}/">${esc(TOOLS.find((x) => x.id === id).name[lang])}</a></li>`).join('')}</ul></section>` : '';
  // the home page of another language (Korean, 2026-12-03): its own tool pages as cards, its intro, then every other tool
  // by group as a plain link to the English page, marked as such (no tool list above its footer, as on the English home)
  const ownTools = TOOLS.filter((x) => hasVersion(lang, x.id));
  const otherHome = lang === 'en' ? '' : `<h1>${esc(SITE_NAME)}</h1><p class="lead">${esc(t.tagline)}</p><section class="home-group" aria-labelledby="g-own"><h2 id="g-own">${esc(t.homeKoTools)}</h2><ul class="cards">${ownTools.map((x) => `<li class="card"><a href="/${lang}/${x.id}/"><strong>${esc(x.name[lang])}</strong><span>${esc(x.short[lang])}</span></a></li>`).join('')}</ul></section><div class="home-more"><article class="article">${intro ? enLinks(lang, md(intro)) : ''}</article></div><section class="home-other" aria-labelledby="g-other"><h2 id="g-other">${esc(t.homeOtherTools)}</h2><p>${esc(t.inEnglishNote)}</p>${GROUPED.map(([g, tools]) => [g, tools.filter((x) => !hasVersion(lang, x.id))]).filter(([, l]) => l.length).map(([g, l]) => `<h3>${esc(t.navGroups[g.id])}</h3><ul>${l.map((x) => `<li><a ${langAttr(lang, x.id)}>${esc(nameIn(lang, x))}${langMark(lang, x.id)}</a></li>`).join('')}</ul>`).join('')}</section>`;
  const introHtml = lang === 'en' && intro ? md(intro) : ''; // (once, as the guides)
  const homePage = () => page({ lang, slug: '', title: t.homeTitle || `${SITE_NAME} — ${t.tagline}`, description: t.homeDescription || t.tagline,
    body: lang !== 'en' ? otherHome : `<h1>${esc(SITE_NAME)}</h1><p class="lead">${esc(t.tagline)}</p>${start}${cards}${t.homeMeasured ? `<section class="measured" aria-labelledby="measured-h"><h2 id="measured-h">${esc(t.homeMeasured.title)}</h2><ul>${t.homeMeasured.items.map(([b, x]) => `<li><strong>${esc(b)}</strong> ${esc(x)}</li>`).join('')}</ul><p>${esc(t.homeMeasured.note)} <a href="/${lang}/how-we-measure/">${esc(t.howWeMeasure)}</a>${siteData}</p></section>` : ''}<div class="home-more"><article class="article">${introHtml}</article>${guides.length ? `<section class="home-guides"><h2>${esc(t.guides)}</h2><p>${esc(t.guidesIntro)}</p><ul>${guides.map((g) => `<li><a href="/${lang}/guides/${g.slug}/">${esc(g.title)}</a></li>`).join('')}</ul></section>` : ''}</div>`,
    jsonld: [{ '@type': 'WebSite', name: SITE_NAME, url: url(lang), inLanguage: lang }, ORG_FULL] });
  // the home page's lastmod: its intro, its own lines in tools.mjs (lead, measured block and the figures in it, each
  // tool card's name and line, the group headings and coming names over and under the cards: GROUPS and its UI names)
  // and the guide links it lists (each guide's title line, guides added or removed).
  // Google (2023 lastmod post) allows leaving lastmod out for a page that "just aggregates the other pages", but it
  // also counts changed links as significant, so the date of the last change to those links is a real date.
  if (hasVersion(lang, '')) putPage(lang, '', sourceDates([`content/${lang}/_home.md`, { set: `content/${lang}/guides` }, { set: 'src/tools' }, ...(lang === 'en' ? [] : [{ set: `content/${lang}` }, { file: 'tools.mjs', ranges: [lineRange.ui(lang, /^\s+inEnglish: /), lineRange.ui(lang, /^\s+homeTitle: /), lineRange.ui(lang, /^\s+homeKoTools: /), lineRange.ui(lang, /^\s+toolNames: /), ...(lang === 'ko' ? Object.keys(TOOLS_KO).map(koToolLines) : [])] }]),
    { file: 'tools.mjs', ranges: [lineRange.ui(lang, /^\s+siteName: .*tagline: /), GROUPS_LINES, lineRange.ui(lang, /^\s+navGroups: /), lineRange.ui(lang, /^\s+comingNext: /), lineRange.ui(lang, /^\s+homeStart: /), lineRange.block(new RegExp(`^ {4}homeMeasured: \\{$`), '    },'), lineRange.ui(lang, /^\s+measuredData: /), MEASURED_LINES, ...TOOLS.flatMap((x) => [lineRange.toolKey(x.id, 'name'), lineRange.toolKey(x.id, 'short')])] },
    ...guides.map((g) => ({ file: `content/${lang}/guides/${g.slug}.md`, ranges: [lineRange.head(1)] }))]).modified, homePage);
  // legal pages
  for (const [slug, key] of [['about', 'about'], ['privacy', 'privacyPolicy'], ['contact', 'contact'], ['terms', 'terms'], ['how-we-measure', 'howWeMeasure']]) {
    if (!t[key] || !hasVersion(lang, slug)) continue;
    let c = readContent(lang, '_' + slug)?.replace(/\{\{RESEARCH:([a-z0-9-]+)\}\}/g, (m, r) => researchLinks(r, `/${lang}/${slug}/`));
    // the About page's table of the tools whose file code was written for this site (scripts/own-engines.mjs): its
    // counts go in before the Markdown is read, the table after; the page is dated by its rows' sources too
    const own = c && /\{\{OWN_ENGINES/.test(c) ? ownEnginesRows() : null;
    if (own) c = OWN.fillCounts(c, own, (id) => !!researchPagesOf[id]?.has(`/${lang}/${id}/`)); // tool pages are built before this one
    let html = c ? md(c) : '';
    if (own) { if (html.split(OWN.PLACE).length !== 2) { console.error(`content/${lang}/_${slug}.md: {{OWN_ENGINES}} must stand once on a line of its own`); process.exit(1); } html = html.replace(OWN.PLACE, () => OWN.tableHtml(own, lang)); }
    const legalPage = () => page({ lang, slug, title: `${t[key]} — ${SITE_NAME}`, description: t.pageDescriptions?.[slug] || `${t[key]} — ${SITE_NAME}`, body: `<h1>${esc(t[key])}</h1>${tocArticle(withToc(lang, html))}` });
    putPage(lang, slug, sourceDates([`content/${lang}/_${slug}.md`, ...(own ? [OWN.OWN_FILE, ...own.map((r) => ({ spec: OWN.RESULT_SPEC(r.id) })), { file: 'tools.mjs', ranges: own.map((r) => lineRange.toolKey(r.id, 'name')) }] : [])]).modified, legalPage);
  }
  // guide pages and list
  for (const g of guides) {
    const gUrl = url(lang, `guides/${g.slug}`);
    const full = `${g.title} — ${SITE_NAME}`;
    const article = tocArticle(withToc(lang, md(g.text))); // once: the page may be drawn twice, and md() numbers the tables of the whole site
    putPage(lang, `guides/${g.slug}`, g.modified, (date) => page({ lang, slug: `guides/${g.slug}`, type: 'article', title: full.length <= 60 ? full : g.title, description: g.description,
      body: `<nav class="crumbs" aria-label="Breadcrumb"><a href="${homePath(lang)}">${esc(t.home)}</a> › <a href="/${lang}/guides/">${esc(t.guides)}</a></nav><h1>${esc(g.title)}</h1><p class="lead">${esc(g.description)}</p>${madeLine(lang, date)}${article}`,
      jsonld: [
        { '@type': 'Article', headline: g.title, description: g.description, datePublished: g.published, dateModified: date, inLanguage: lang, image: OG_IMAGE, author: ORG, publisher: ORG, mainEntityOfPage: gUrl },
        breadcrumbs([homeCrumb, [t.guides, url(lang, 'guides')], [g.title, gUrl]]),
      ] }));
  }
  const guideLines = hasVersion(lang, 'guides') ? guideListLines(lang, guides) : null;
  const guidesPage = () => page({ lang, slug: 'guides', title: t.guidesTitle ? `${t.guidesTitle} — ${SITE_NAME}` : `${t.guides} — ${SITE_NAME}`, description: t.guidesDescription ? t.guidesDescription.replace('{n}', guides.length) : t.guidesIntro, body: `<h1>${esc(t.guides)}</h1><p class="lead">${esc(t.guidesIntro)}</p><ul class="cards guide-cards">${guideCards(lang, guides, guideLines)}</ul>`,
    jsonld: [breadcrumbs([homeCrumb, [t.guides, url(lang, 'guides')]])] });
  // the guide list shows each guide's title and description (the first two lines of its file), its lead and the
  // "what we measured" lines (_guide-list.md) with their link label (rawData)
  if (guideLines) putPage(lang, 'guides', sourceDates([{ set: `content/${lang}/guides` }, ...(fs.existsSync(path.join(ROOT, `content/${lang}/_guide-list.md`)) ? [`content/${lang}/_guide-list.md`] : []), { file: 'tools.mjs', ranges: [lineRange.ui(lang, /^\s+.*guidesIntro: /), lineRange.ui(lang, /^\s+.*rawData: /), lineRange.ui(lang, /^\s+guidesTitle: /)] },
    ...guides.map((g) => ({ file: `content/${lang}/guides/${g.slug}.md`, ranges: [lineRange.head(2)] }))]).modified, guidesPage);
  // Site map for people. Browsers drop XSLT, so sitemap.xml cannot be styled into a
  // page: Chrome's deprecation page (developer.chrome.com/docs/web-platform/deprecating-xslt, 2025-10-29) says
  // "XSLT stops functioning on Stable releases" from Chrome 158 (2026-11-17). Google: an HTML sitemap "isn't a
  // sitemap format you can submit" but a page linking the important pages helps visitors (build-sitemap). So every
  // page is listed here with a one-line summary and the date it last changed (the same value as its lastmod), and
  // the footer links it. Its own lastmod is the latest of those dates, which it shows, and nothing else: a change of its few
  // own words has no date of its own to show (tests/e2e.cjs and tests/page-changes.mjs hold it to exactly that).
  if (!hasVersion(lang, 'sitemap')) continue; // (the pages after this one in the loop: the site map page only)
  const dates = sitemapDates[lang];
  const smItem = (slug, name, desc) => `<li><a href="${relPath(lang, slug)}">${esc(name)}</a><span>${esc(desc)}</span><span class="meta">${esc(t.updated)}: <time datetime="${dates[slug]}">${esc(longDate(dates[slug], lang))}</time></span></li>`;
  const legalOrder = [['how-we-measure', 'howWeMeasure'], ['about', 'about'], ['contact', 'contact'], ['terms', 'terms'], ['privacy', 'privacyPolicy']].filter(([, k]) => t[k]);
  const smSections = [
    [t.siteMapSite, [smItem('', t.home, t.homeDescription || t.tagline)]],
    [t.siteMapTools, TOOLS.map((x) => smItem(x.id, x.name[lang], x.description?.[lang] || x.short[lang]))],
    [t.guides, [smItem('guides', t.siteMapGuideList, t.guidesIntro), ...guides.map((g) => smItem(`guides/${g.slug}`, g.title, g.description))]],
    [t.siteMapAbout, legalOrder.map(([slug, k]) => smItem(slug, t[k], t.pageDescriptions?.[slug] || t[k]))],
  ];
  // dated by putPage: the newest of the dates it lists (scripts/page-dates.mjs)
  putPage(lang, 'sitemap', null, () => page({ lang, slug: 'sitemap', title: `${t.siteMap} — ${SITE_NAME}`, description: t.siteMapIntro,
    body: `<h1>${esc(t.siteMap)}</h1><p class="lead">${esc(t.siteMapIntro)}</p>${smSections.map(([h, items], i) => `<section aria-labelledby="sm-${i}"><h2 id="sm-${i}">${esc(h)}</h2><ul class="site-map">${items.join('')}</ul></section>`).join('')}<p>${esc(t.siteMapXml)} <a href="/sitemap.xml">sitemap.xml</a></p>`,
    jsonld: [breadcrumbs([homeCrumb, [t.siteMap, url(lang, 'sitemap')]])] }));
}
console.log(!RECORD ? `page dates: by git (no record of the last deploy given in ${RECORD_ENV})`
  : `page dates: ${datedHow.kept.length} pages say what the last deploy (${String(RECORD.commit).slice(0, 8)}) said and keep its date; by git: ${datedHow.changed.length} with other text${datedHow.changed.length ? ' (' + datedHow.changed.join(' ') + ')' : ''}, ${datedHow.new.length} new${datedHow.new.length ? ' (' + datedHow.new.join(' ') + ')' : ''}; by the dates it lists: ${datedHow.listed.join(' ') || 'none'}`);
let shallow = false;
try { shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: ROOT, encoding: 'utf8' }).trim() === 'true'; } catch { /* reported per file */ }
if (shallow) dateProblems.push('shallow git clone: commit dates may be missing');
if (dateProblems.length) {
  const msg = 'sitemap lastmod cannot be trusted:\n  ' + [...new Set(dateProblems)].join('\n  ');
  if (RELEASE && !ALLOW_DIRTY) { console.error(msg + '\n(commit the sources first)'); process.exit(1); }
  console.warn('note: ' + msg.split('\n')[0] + ` (${new Set(dateProblems).size} sources; their pages are dated with the build time)`);
}

// real 404 (Cloudflare Pages serves a top-level 404.html with status 404 instead of falling back to index.html)
{
  const t = UI.en;
  const tools = TOOLS.map((x) => `<li><a href="/en/${x.id}/">${esc(x.name.en)}</a> — ${esc(x.short.en)}</li>`).join('');
  write('404.html', page({ lang: 'en', noindex: true, title: `${t.notFoundTitle} — ${SITE_NAME}`, description: t.notFoundLead,
    body: `<h1>${esc(t.notFoundTitle)}</h1><p class="lead">${esc(t.notFoundLead)}</p><p>${esc(t.notFoundTools)}</p><ul>${tools}<li><a href="/en/guides/">${esc(t.guides)}</a> — ${esc(t.guidesIntro)}</li><li><a href="/">${esc(t.home)}</a></li></ul>` }));
}
// the English home moved from /en/ to /
// /research/ has files but no index page: the folder address
// goes to the method page, which explains the raw data and links it, and each research folder to the page that
// links its files. Exact addresses only, never a splat, so no published file is redirected.
write('_redirects', ['/en/ / 301', '/en / 301', '/research/ /en/how-we-measure/ 301', '/research /en/how-we-measure/ 301',
  ...Object.entries(researchPage).sort().flatMap(([slug, p]) => [`/research/${slug}/ ${p} 301`, `/research/${slug} ${p} 301`])].join('\n') + '\n');
// Cache rules, one per top folder and extension, not one per file (until 2026-11-30 each published file had two
// rules, 87 with 15 tools, near Pages' limit of 100 rules). What Pages documents and this relies on
// (developers.cloudflare.com/pages/configuration/headers/, read 2026-11-30): a request matching several rules gets
// all their headers; a header set twice is joined with a comma (so two Cache-Control rules on one path would
// conflict); rules apply in file order and "! Name" removes what earlier rules added, so a narrower rule placed after
// a broader one detaches Cache-Control and sets it again; one splat per pattern, as in "/static/*" and "/*.jpg".
// So: first "/assets/*.js" etc. give plain names no-cache, then "/assets/*.h.js" etc. (only hashed names hold ".h"
// before the extension) replace it with immutable, then one rule per hashed folder. Rules = 2 x (top folder,
// extension) pairs + 2 x hashed folders + 1 (manifest.json): 15 on 2026-11-30, and a new tool script adds none.
// checkCacheRules (end of the build) applies the written rules to every published file the way the page above
// describes and stops the build if any file would get a value it should not.
const IMMUTABLE = 'public, max-age=31536000, immutable';
const topExt = (p) => [p.match(/^\/[^/]+\//)[0], p.match(/\.[a-z0-9]+$/)[0]];
function cacheRules() {
  const pairs = [...new Set(Object.keys(ASSETS).map((p) => topExt(p).join('*')))].sort().map((s) => s.split('*'));
  const set = (v) => `  Cache-Control: ${v}`, swap = (v) => `  ! Cache-Control\n${set(v)}`;
  const rules = [...pairs.map(([top, ext]) => [`${top}*${ext}`, set('no-cache')]), ...Object.keys(ASSET_DIR).map((p) => [p + '*', set('no-cache')]),
    ['/assets/manifest.json', set('no-cache')],
    ...pairs.map(([top, ext]) => [`${top}*${HASH_MARK}${ext}`, swap(IMMUTABLE)]), ...Object.values(ASSET_DIR).map((a) => [a.url + '*', swap(IMMUTABLE)])];
  // Pages allows 100 rules in all; _headers has 5 others (/*, security.txt, /research/*, two pages.dev hosts). 30 cache
  // rules at most: room for 7 more folder/extension pairs or hashed folders, and a change that went back to rules per
  // file (37 src files on 2026-11-30) stops here at once.
  if (rules.length > 30) { console.error('too many _headers cache rules: ' + rules.length + ' (at most 30; Pages allows 100 in all)'); process.exit(1); }
  return rules.map(([p, v]) => `\n${p}\n${v}\n`).join('');
}
// Clickjacking: frame-ancestors works only as a response header (a <meta> CSP ignores it), so the header CSP
// carries that one directive and the full policy stays in <meta>; browsers apply both. X-Frame-Options covers
// older browsers. No page is meant to be shown inside another site's frame. COOP same-origin cuts the link to
// any window that opened us or that we open; the tools open no windows (downloads are links with "download").
// Response headers (Cloudflare Pages `_headers`, developers.cloudflare.com/pages/configuration/headers/).
// HSTS starts without includeSubDomains or preload (those are hard to undo); a year is the usual max-age.
// /research/ (raw CSV, scripts, notes) is served as plain text so every file opens in the browser instead of
// downloading, and is kept out of search results: the guides are the pages meant to be found.
// X-Content-Type-Options and Referrer-Policy repeat the values Pages already sends (measured with curl -I,
// 2026-11-28), so the site keeps them if the platform default changes. Permissions-Policy only turns off
// device features no tool uses; it names nothing ads might need. The pages.dev copies (production and every
// preview version) get noindex so search engines index tabgarden.com only (the two rules are Cloudflare's example).
// `! Link` drops the Link header Pages generates from <link rel=modulepreload> (Early Hints): it made the browser
// start loading modules before the inline import map, so Chromium rejected the map ("An import map is added after
// module script load was triggered", measured on the live site 2026-11-28).
write('_headers', `/*
  Strict-Transport-Security: max-age=31536000
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
  Content-Security-Policy: frame-ancestors 'none'
  X-Frame-Options: DENY
  Cross-Origin-Opener-Policy: same-origin
  ! Link

/.well-known/security.txt
  Content-Type: text/plain; charset=utf-8
${cacheRules()}
/research/*
  Content-Type: text/plain; charset=utf-8
  X-Robots-Tag: noindex
${INDEXNOW_KEY ? `\n/${INDEXNOW_KEY}.txt\n  Content-Type: text/plain; charset=utf-8\n  X-Robots-Tag: noindex\n` : ''}
https://:project.pages.dev/*
  X-Robots-Tag: noindex

https://:version.:project.pages.dev/*
  X-Robots-Tag: noindex
`);
write('manifest.webmanifest', JSON.stringify({
  name: SITE_NAME, short_name: SITE_NAME, description: UI.en.homeDescription, start_url: '/', scope: '/', display: 'browser', lang: 'en',
  background_color: '#ffffff', theme_color: '#166534',
  icons: [
    { src: '/assets/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/assets/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' },
  ],
}, null, 1) + '\n');
// sitemap.xml, laid out for people as well:
// - indented, one element per line, like sitemaps.org's own sitemap; a browser shows it as a tree (no XSLT, see
//   the site map page above), and a comment at the top points people to that page.
// - order: home, tools, guide list, guides, then the method, about, contact, terms, privacy and site map pages, the
//   order of the menu and footer. For Google it is only for reading: "You don't have to worry about the order of
//   the URLs in your sitemap, it doesn't matter to Google" (build-sitemap). Each language version follows the other.
// - without the tools kept out of search (OUT_OF_SEARCH): their pages are noindex. manifest.json has every page.
// - no changefreq or priority: "Google ignores <priority> and <changefreq> values" (build-sitemap).
// - the xhtml namespace and hreflang links only when a page has two or more language versions (see altList).
// - every value is escaped (sitemaps.org: entity-escape & ' " < >), though our URLs hold none of them.
const SITEMAP_ORDER = ['', ...TOOLS.map((x) => x.id), 'guides', ...loadGuideSlugs(), 'how-we-measure', 'about', 'contact', 'terms', 'privacy', 'sitemap'];
function loadGuideSlugs() { return [...new Set(LANGS.flatMap((l) => Object.keys(sitemapDates[l] || {}).filter((x) => x.startsWith('guides/')).map((x) => x.slice(7))))].sort().map((x) => 'guides/' + x); }
{
  const listed = LANGS.flatMap((l) => Object.keys(sitemapDates[l] || {}).map((x) => `${l} ${x}`));
  const placed = SITEMAP_ORDER.flatMap((x) => LANGS.filter((l) => sitemapDates[l]?.[x]).map((l) => `${l} ${x}`));
  if (listed.length !== placed.length) { console.error('sitemap: pages outside SITEMAP_ORDER: ' + listed.filter((x) => !placed.includes(x)).join(', ')); process.exit(1); }
  const multi = SITEMAP_ORDER.some((x) => altList(x).length);
  const entries = SITEMAP_ORDER.filter((x) => !OUT_OF_SEARCH.has(x)).flatMap((x) => LANGS.filter((l) => sitemapDates[l]?.[x]).map((l) => ['  <url>', `    <loc>${esc(url(l, x))}</loc>`, `    <lastmod>${sitemapDates[l][x]}</lastmod>`,
    ...altList(x).map(([h, u]) => `    <xhtml:link rel="alternate" hreflang="${h}" href="${esc(u)}"/>`), '  </url>'].join('\n')));
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<!-- ${SITE_NAME}: ${entries.length} pages. A list for people: ${url('en', 'sitemap')} -->\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${multi ? ' xmlns:xhtml="http://www.w3.org/1999/xhtml"' : ''}>\n${entries.join('\n')}\n</urlset>\n`;
  // limits: 50,000 URLs and 50 MB uncompressed per file (build-sitemap, sitemaps.org); split into an index before that
  if (entries.length > 50000 || Buffer.byteLength(xml) > 50 * 1024 * 1024) { console.error('sitemap over the 50,000 URL / 50 MB limit: use a sitemap index'); process.exit(1); }
  write('sitemap.xml', xml);
}
// RFC 9116 security.txt. Expires must be in the future and RFC 9116 recommends less than a year ahead, so it
// is set 364 days after the build; a deploy at least once a year keeps it valid (tests check the date).
{
  const exp = new Date(Date.now() + 364 * 864e5); exp.setUTCHours(0, 0, 0, 0);
  write('.well-known/security.txt', `Contact: ${CONTACT ? 'mailto:' + CONTACT : url('en', 'contact')}\nExpires: ${exp.toISOString().replace(/\.\d{3}Z$/, 'Z')}\nPreferred-Languages: en\nCanonical: ${SITE_URL}/.well-known/security.txt\n`);
}
write('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}/sitemap.xml\n`);
// IndexNow key file (indexnow.org/documentation, option 1): UTF-8 text at the site root whose name and only content is
// the key, no line end ("the text inside must exactly match your API key", indexnow.org/faq). Not in sitemap.xml and
// noindex in _headers: it is a check for search engines, not a page. URLs are sent by a separate script, not the build.
if (INDEXNOW_KEY) write(`${INDEXNOW_KEY}.txt`, INDEXNOW_KEY);
if (AD_PUB) write('ads.txt', `google.com, ${AD_PUB}, DIRECT, f08c47fec0942fa0\n`);

// assets and vendored libraries (licenses copied alongside)
for (const a of [...Object.entries(ASSETS), ...Object.entries(ASSET_DIR)]) { copy(a[1].file, a[0].slice(1)); copy(a[1].file, a[1].url.slice(1)); }
// replaced files of a folder over the npm copy, under both names; then every served copy must have the declared sha256
for (const [p, a] of Object.entries(ASSET_DIR)) for (const [name, o] of Object.entries(replacedIn(a.file))) {
  for (const base of [p, a.url]) {
    copy(o.from, base.slice(1) + name);
    if (sha256(fs.readFileSync(path.join(OUT, base.slice(1) + name))) !== o.sha256) { console.error(`replaced file ${base}${name} is not ${o.from} (sha256 ${o.sha256})`); process.exit(1); }
  }
}
for (const [p, a] of Object.entries(ASSETS)) if (sha256(fs.readFileSync(path.join(OUT, a.url))) !== a.sha256 || sha256(fs.readFileSync(path.join(OUT, p))) !== a.sha256) { console.error('hashed copy differs: ' + p); process.exit(1); }
// BUILD_COMMIT + BUILD_TIME (set by the deploy script): which commit this dist was built from and when, so the deploy
// can tell its own fresh build (and, on the live site, its own deployment) from an older one with the same files.
const BUILD = process.env.BUILD_COMMIT ? { commit: process.env.BUILD_COMMIT, time: process.env.BUILD_TIME || '' } : null;
if (BUILD && (!/^[0-9a-f]{40}$/.test(BUILD.commit) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(BUILD.time))) { console.error('BUILD_COMMIT must be a full commit hash and BUILD_TIME a UTC time like 2026-11-28T06:00:00Z'); process.exit(1); }
const PAGES = SITEMAP_ORDER.flatMap((x) => LANGS.filter((l) => sitemapDates[l]?.[x]).map((l) => [relPath(l, x), x, sitemapDates[l][x]])); // [address, slug, lastmod], in the sitemap's order
write('assets/manifest.json', `{
 "about": "Published path -> content-hashed path and SHA-256 of the bytes. The hashed file is the source file unchanged; pages map plain to hashed paths with an import map. A folder's sha256 is the SHA-256 of its lines 'relative name NUL sha256 LF', names sorted. pages: every page of the site with its lastmod; sitemap.xml has the same pages without the ones in outOfSearch, which are noindex.",${BUILD ? `\n "build": ${JSON.stringify(BUILD)},` : ''}
 "files": {
${Object.entries(ASSETS).map(([p, a]) => `  ${JSON.stringify(p)}: ${JSON.stringify({ url: a.url, sha256: a.sha256, source: a.source })}`).join(',\n')}
 },
 "dirs": {
${Object.entries(ASSET_DIR).map(([p, a]) => `  ${JSON.stringify(p)}: ${JSON.stringify({ url: a.url, sha256: a.sha256, source: a.source, files: dirFiles(a.file).length, ...(Object.keys(replacedIn(a.file)).length ? { replaced: replacedIn(a.file) } : {}) })}`).join(',\n')}
 },
 "pages": {
${PAGES.map(([p, , lm]) => `  ${JSON.stringify(p)}: ${JSON.stringify(lm)}`).join(',\n')}
 },
 "outOfSearch": ${JSON.stringify(PAGES.filter(([, x]) => OUT_OF_SEARCH.has(x)).map(([p]) => p))}
}
`);
copy('src/icons/favicon.ico', 'favicon.ico');
copy('src/icons/icon.svg', 'icon.svg');
copy('src/icons/apple-touch-icon.png', 'apple-touch-icon.png');
copy('src/icons/icon-192.png', 'assets/icons/icon-192.png');
copy('src/icons/icon-512.png', 'assets/icons/icon-512.png');
copy('src/icons/og.png', 'assets/og.png');
// third-party notices: third-party.json must match every file copied above, the site's own scripts and
// WebAssembly modules included (package-lock.json, source maps, license comments, embedded WebAssembly, strings of
// .wasm files, folder contents) and the lists on the about and terms pages; then every license text and NOTICES.txt
// go to /vendor/ (scripts/notices.mjs; the public repository gets the same files in third_party/)
{
  const problems = notices.check({ root: ROOT, served: { files: ASSET_FILES, dirs: ASSET_DIRS } });
  if (problems.length) { console.error('third-party notices do not match what is served:\n  ' + problems.join('\n  ')); process.exit(1); }
  for (const [name, text] of Object.entries(notices.licenseFiles(ROOT))) write(`vendor/${name}`, text);
}
// research files (see researchFiles) plus the shared harness the scripts load as ../_harness.cjs
for (const slug of researchUsed) for (const f of researchFiles(slug)) copy(`research/${slug}/${f.name}`, `research/${slug}/${f.name}`);
if (researchUsed.size) {
  copy('research/_harness.cjs', 'research/_harness.cjs');
  write('research/README.txt', `Raw data and scripts behind the guides on ${SITE_NAME} (${SITE_URL}/en/guides/).
Each folder holds the CSV results, the script that measured them and SOURCES.md (method, versions, credits).
Not published here: the test photos and generated test files (inputs/, crops/). The photos are CC0 or public
domain files from Wikimedia Commons; SOURCES.md links each file page and its license.
The scripts were run with headless Chromium 129 (Playwright build 1134). To run them, set PW_CORE to a
playwright-core folder and CHROME_BIN to a Chromium binary, and put the built site in ../dist/.
Text, data and scripts in this folder: (c) ${SITE_NAME}. The photos keep their own licenses.
`);
}
// Nothing private in what is published: no local paths, e-mail addresses, keys or tokens, no internal notes.
{
  // Word lists kept outside this code, one regex per line: PRIVATE_PATTERNS_FILE (blank lines ignored) and
  // INTERNAL_WORDS_FILE (default ../internal-words.txt; # lines ignored). A list that is named but missing, empty or
  // with a bad regex stops the build, so a broken list never means "nothing found"; a list that is not there at
  // all (an unset PRIVATE_PATTERNS_FILE, no ../internal-words.txt) skips only its own check.
  const wordList = (name, f, comments) => {
    const lines = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !(comments && l.startsWith('#'))) : [];
    if (!lines.length) { console.error(`${name} ${f} has no patterns (missing file or no pattern lines)`); process.exit(1); }
    return lines.map((l, i) => { try { return new RegExp(l, 'i'); } catch { console.error(`${name} line ${i + 1} is not a valid regular expression`); process.exit(1); } });
  };
  const WORDS = process.env.INTERNAL_WORDS_FILE || path.join(ROOT, '..', 'internal-words.txt');
  if (!process.env.INTERNAL_WORDS_FILE && !fs.existsSync(WORDS)) console.error(`note: no ${WORDS}, internal-word check of research files skipped`);
  const PRIVATE = [/\/home\/[a-z]/i, /\/Users\/[A-Za-z]/, /[A-Z]:\\Users\\/, /[a-z0-9._%+-]+@[a-z0-9-]+\.[a-z]{2,}/i,
    ...(process.env.PRIVATE_PATTERNS_FILE ? wordList('PRIVATE_PATTERNS_FILE', process.env.PRIVATE_PATTERNS_FILE, false) : []),
    ...(process.env.INTERNAL_WORDS_FILE || fs.existsSync(WORDS) ? wordList('INTERNAL_WORDS_FILE', WORDS, true) : []),
    /CLOUDFLARE_API|api[_-]?key\s*[:=]|secret\s*[:=]|token\s*[:=]\s*['"][^'"]{8,}/i, /gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY/];
  const bad = [];
  const dir = path.join(OUT, 'research');
  if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir, { recursive: true }).map(String)) {
    const p = path.join(dir, f);
    if (!fs.statSync(p).isFile()) continue;
    const txt = fs.readFileSync(p, 'utf8');
    for (const [i, re] of PRIVATE.entries()) { const m = txt.match(re); if (m) { const before = txt.slice(0, m.index).split('\n'); bad.push(`research/${f}: line ${before.length} column ${before.at(-1).length + 1}, check #${i + 1}`); } } // where, not what: the matched text may be a private word
  }
  if (bad.length) { console.error('private-looking text in published research files:\n  ' + bad.join('\n  ')); if (RELEASE) process.exit(1); }
}
// The written _headers, applied to every published file as Pages documents it (path rules in file order, values of
// a header joined with ", ", "! Name" removes what earlier rules added): plain asset names and manifest.json get
// no-cache, hashed names and hashed folders immutable, every other file no Cache-Control (the host default).
function checkCacheRules() {
  const blocks = fs.readFileSync(path.join(OUT, '_headers'), 'utf8').split('\n').reduce((a, l) => { if (!l.trim() || l.trim().startsWith('#')) return a; if (!/^\s/.test(l)) a.push({ pat: l.trim(), ops: [] }); else a.at(-1).ops.push(l.trim()); return a; }, []);
  const bad = [];
  if (blocks.length > 100) bad.push(`${blocks.length} rules (Pages allows 100)`);
  const rules = blocks.filter((b) => b.pat.startsWith('/')).map((b) => {
    if ((b.pat.match(/\*/g) || []).length > 1 || /:[A-Za-z]/.test(b.pat)) bad.push('pattern this check cannot read: ' + b.pat);
    return { re: new RegExp('^' + b.pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace('*', '.*') + '$'), ops: b.ops };
  });
  const cacheOf = (u) => { let v; for (const r of rules) if (r.re.test(u)) for (const op of r.ops) { const d = op.match(/^!\s*(.+)$/); if (d) { if (d[1].toLowerCase() === 'cache-control') v = undefined; continue; } const m = op.match(/^([^:]+):\s*(.*)$/); if (m && m[1].toLowerCase() === 'cache-control') v = v === undefined ? m[2] : v + ', ' + m[2]; } return v; };
  const hashed = new Set(Object.values(ASSETS).map((a) => a.url)), plain = new Set([...Object.keys(ASSETS), '/assets/manifest.json']);
  const under = (u, dirs) => dirs.some((d) => u.startsWith(d));
  let n = 0;
  for (const f of fs.readdirSync(OUT, { recursive: true }).map(String)) {
    if (!fs.statSync(path.join(OUT, f)).isFile() || f.startsWith('_')) continue;
    const u = '/' + f.split(path.sep).join('/');
    const want = hashed.has(u) || under(u, Object.values(ASSET_DIR).map((a) => a.url)) ? IMMUTABLE : plain.has(u) || under(u, Object.keys(ASSET_DIR)) ? 'no-cache' : undefined;
    const got = cacheOf(u); n++;
    if (got !== want) bad.push(`${u}: Cache-Control ${got ?? '(none)'}, expected ${want ?? '(none)'}`);
  }
  if (bad.length) { console.error('_headers cache rules:\n  ' + bad.slice(0, 20).join('\n  ') + (bad.length > 20 ? `\n  ... ${bad.length - 20} more` : '')); process.exit(1); }
  return n;
}
checkCacheRules();
if (RELEASE) { for (const f of fs.readdirSync(OUT, { recursive: true })) { if (String(f).endsWith('.html') && /contact address pending|\{\{[A-Z_]+\}\}/.test(fs.readFileSync(path.join(OUT, String(f)), 'utf8'))) { console.error('placeholder left in ' + f); process.exit(1); } } }
console.log(`built ${LANGS.map((l) => TOOLS.filter((x) => hasVersion(l, x.id)).length).reduce((a, b) => a + b, 0)} tool pages, ${LANGS.length} languages -> ${path.relative(ROOT, OUT) || '.'}/ (${RELEASE ? 'release' : 'preview'}${ADSENSE ? ', ads on' : ''})`);
