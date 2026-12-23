// End-to-end: serve dist/, run every tool in headless Chromium with generated fixtures,
// check outputs, and assert zero requests to any other host.
require('./python-again.cjs').handOn(); // a python3 call without an answer in time runs once more, here and in the Node processes started from here
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const { chromium } = require(require('./paths.cjs').pwCore);
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
// the builds these tests start at one commit share the answers of git log (scripts/git-answers.mjs), in this run's own folder
const GIT_ANSWERS_DIR = path.join(process.env.TG_TEST_TMP_ROOT, 'git-answers');
// Internal words that must not appear in published research files: INTERNAL_WORDS_FILE, default ../internal-words.txt
// (one regular expression per line, # lines ignored). The list is not part of this code: without the default file
// that one check is skipped (said once below); a named file that is missing, empty or invalid fails the run.
const INTERNAL_WORDS = (() => {
  const named = process.env.INTERNAL_WORDS_FILE, f = named || path.join(ROOT, '..', 'internal-words.txt');
  if (!named && !fs.existsSync(f)) { console.log(`note: no ${f}, internal-word check of research files skipped`); return []; }
  const lines = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')) : [];
  if (!lines.length) throw new Error(`INTERNAL_WORDS_FILE ${f}: no patterns (missing file or no pattern lines)`);
  return lines.map((l, i) => { try { return new RegExp(l, 'i'); } catch { throw new Error(`INTERNAL_WORDS_FILE line ${i + 1} is not a valid regular expression`); } });
})();
const DIST = path.join(ROOT, 'dist');
const FIX = path.join(ROOT, 'fixtures');
const ADS = !!require('fs').existsSync(path.join(ROOT, 'dist', 'ads.txt'));
const TOOL_IDS = ['images-to-pdf', 'pdf-to-images', 'merge-pdf', 'split-pdf', 'organize-pdf', 'compress-pdf', 'watermark-pdf', 'sign-pdf', 'add-page-numbers', 'split-long-pdf-page', 'crop-pdf', 'unlock-pdf', 'protect-pdf', 'tiff-to-pdf', 'remove-pdf-metadata', 'remove-location', 'shift-photo-dates', 'convert-image', 'heic-to-jpg', 'compress-image', 'resize-image', 'crop-image', 'add-photo-date-from-filename', 'rename-photos-by-date-taken', 'repair-wav', 'fix-zip-file-names', 'fix-mp3-tag-encoding', 'fix-csv-for-excel', 'hwp-viewer', 'xml-xslt-viewer', 'email-file-viewer', 'webarchive-viewer', 'zpl-viewer', 'word-comments-to-excel', 'word-tracked-changes-to-excel', 'pdf-comments-to-excel', 'pdf-form-data-to-excel', 'trello-json-to-excel', 'sms-backup-xml-to-excel', 'xml-to-excel', 'json-to-excel', 'vcf-to-excel', 'split-csv-for-excel', 'ics-to-csv', 'merge-split-ics', 'vcs-to-ics', 'bookmarks-to-csv', 'excel-to-vcf', 'xlsx-to-csv', 'atproto-car-to-csv', 'xls-to-xlsx', 'find-external-links-in-excel', 'search-multiple-pdfs', 'pdf-to-text', 'merge-epub', 'edit-epub-metadata', 'mkv-default-track', 'mkv-to-mp4', 'mp3-volume-without-re-encoding', 'join-mp3-without-re-encoding', 'unmerge-cells-and-fill', 'export-excel-comments', 'break-links-in-excel', 'pdf-signature-check', 'extract-hyperlinks-from-excel', 'list-data-validation-rules-in-excel', 'list-conditional-formatting-rules-in-excel', 'convert-excel-1904-date-system-to-1900', 'remove-hyperlinks-from-excel', 'raw-pcm-to-wav', 'whatsapp-chat-to-excel', 'bibtex-to-csv', 'excel-to-markdown', 'compare-excel-files'];
// pages whose article has a table of 8 columns or more: build.mjs gives them .toc-wide, the "On this page" list beside the
// text from 1280 px instead of 1000 (2026-12-11, improve/data/2026-12-12-cls-after-file); fixed here, a new one is added by hand
const TOC_WIDE = ['/en/car-depreciation/', '/en/compress-pdf/', '/en/crop-pdf/', '/en/export-excel-comments/']; // (export-excel-comments: its example table of 9 columns, 2026-12-18; without split-long-pdf-page since 2026-12-23: its table of 9 columns went to its research page)
// Calculators (tools.mjs kind 'calc'): tool pages without a file input. They are in every page-level check (sitemap,
// dates, header menu, tool list, measured line, layout shift) through PAGE_IDS, in TOOLS order after the file tools,
// and have their own checks (calcChecks) instead of the file runs that loop over TOOL_IDS.
const CALC_IDS = ['car-depreciation'];
const PAGE_IDS = [...TOOL_IDS, ...CALC_IDS];
// Korean pages (2026-12-03, tools.mjs LANGS): these tools have a Korean page (content/ko/<id>.md), and /ko/ is the Korean
// home. Every other page is English only; a Korean page links it as the English page, marked "(영어)" (build.mjs langMark).
const KO_IDS = ['fix-zip-file-names', 'fix-mp3-tag-encoding', 'fix-csv-for-excel', 'hwp-viewer'];
const KO_PAGES = ['/ko/', ...KO_IDS.map((id) => `/ko/${id}/`)];
// pages with both versions: the English one and its Korean one (hreflang pairs)
const PAIRED = ['/', '/ko/', ...KO_IDS.flatMap((id) => [`/en/${id}/`, `/ko/${id}/`])];
const langOf = (p) => (p.startsWith('/ko/') ? 'ko' : 'en');
// every page of the built site, the ones kept out of sitemap.xml included (tools.mjs `search: false`): the build's own list
const { pagesOf, builtPages } = require('./site-pages.cjs');
// where a page in a language links a page: its own version, or the English one (with hreflang="en" and the mark)
const hrefIn = (lang, slug) => { const l = lang === 'en' || slug === '' || KO_IDS.includes(slug) ? lang : 'en'; return slug === '' ? (l === 'en' ? '/' : `/${l}/`) : `/${l}/${slug}/`; };
// Title and description length on Korean pages: the English pages' limits (title 40 to 60, description 110 to 155
// characters) in display width, a Hangul or other full-width character counted as 2 (it takes about twice the width of
// an average Latin letter in a result line; an operating value, not a published limit, like the English one)
const koWidth = (s) => [...s].reduce((a, c) => a + (/[\u1100-\u11ff\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(c) ? 2 : 1), 0);
const { serve } = require('./serve.cjs'); // Pages-like: _redirects, 404.html, directory index
// A second ZIP reader that is not fflate (the site writes ZIPs with fflate; reading them back only with fflate
// would not catch a fault both sides share): Python's zipfile checks every CRC and returns names and SHA-256s.
// At most 60 s: under load a python3 child once sat at 0% CPU for 32 minutes and held the whole run
// (bets/webtools/improve/data/2026-11-30-compress-v3-fix/e2e-merged-4.log); past the limit it is ended and the run fails saying so.
const UNZIP_MS = 60000;
const otherUnzip = (buf) => {
  let out;
  try {
    out = require('child_process').execFileSync('python3', ['-I', '-c',
      'import sys,zipfile,io,json,hashlib\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\n' +
      'print(json.dumps({"bad":z.testzip(),"names":z.namelist(),"sha":{n:hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist()}}))'],
      { input: buf, maxBuffer: 1 << 20, timeout: UNZIP_MS, killSignal: 'SIGKILL' });
  } catch (e) {
    if (e.code === 'ETIMEDOUT' || e.signal === 'SIGKILL') throw new Error(`otherUnzip: python3 zipfile check gave no answer within ${UNZIP_MS / 1000} s (ZIP of ${buf.length} bytes); the test harness stopped, not the site`);
    throw e;
  }
  return JSON.parse(out.toString());
};
const sha256 = (b) => require('crypto').createHash('sha256').update(b).digest('hex');
// Several jobs at once (E2E_JOBS, default 4; tests/e2e-jobs.cjs): the parent makes the test files of fixtures(), hands
// the sections out to jobs and stops here; each job (E2E_CHILD=1) runs the rest of this file. E2E_JOBS=1 is one job
// under the same parent (2026-12-19: in one process nothing watched for a stall, the parent's no-progress watch could
// not run beside a synchronous call; one browser at a time still: the parent closes its own before the job starts)
const JOBS = process.env.E2E_CHILD === '1' ? null : require('./e2e-jobs.cjs');
if (JOBS) {
  try { JOBS.jobsAsked(); } catch (e) { console.error('E2E FAIL:', e.message); process.exitCode = 1; return; }
  return void JOBS.main({ file: __filename, fixtures, chromium, chromeBin: require('./paths.cjs').chromeBin, ROOT, refuse: () => require('./dirty-sources.cjs').refuseDirty(process.env.E2E_SCOPE, ROOT) });
}
// only a job gets here (E2E_CHILD=1, set by tests/e2e-jobs.cjs alone; the parent returned above): the parent took the
// machine slot, refused an unknown part or uncommitted sources, made the test files, and checks the totals at the end
// (the one-process branches below were removed 2026-12-20: no caller since 2026-12-19)
const JOB = require('./e2e-jobs.cjs').child();
const AXE = require('./paths.cjs').axeJs;
// What the loops over every file tool (360 px phone, offline, file chosen early, layout shift) need of each tool: one
// line per tool in TOOL_IDS, data only, read by those loops. A new tool adds its line here (and its id to TOOL_IDS).
//   mobile, offline, early  the files of its run on a 360 px phone, offline, and chosen while the scripts load; a name is
//            relative to FIX, or 'dev:<name>' in the tool's own test folder (below)
//   samples  a test helper (tests/<name>) whose samples() makes the tool's test files into a temporary folder at the
//            start: its folder is the tool's 'dev:'; or dev: that folder relative to FIX (generated files kept in the
//            repository); Repair WAV, HWP Viewer and TIFF to PDF: MADE_DEV below
//   setup    steps before Start (each run): ['fill', selector, text] | ['wait', selector] | ['visible', selector, ms] |
//            ['click', selector]
//   online   the offline run chooses the file before the network is cut and waits for this selector (Sign PDF fetches
//            its engines when a file is chosen; offline before choosing: tests/sign-e2e.cjs)
//   flags    'options-after-file': draws no options until a file is chosen (the layout-shift check does not wait for
//            them); 'one-result': several files give one result (its first link is not a ZIP); 'several-results': one
//            file gives several results (the first link is the ZIP)
//   heavy    the four rules for heavy files: { big: 'tests/<file>.cjs#<function>' } measured by tests/heavy-e2e.cjs
//            (section heavy-files), 'debt: <what is missing>' or 'none: <why>' (tests/tool-tests.mjs heavyProblem)
const TOOL_TESTS = {
  'images-to-pdf': { mobile: ['a.jpg', 'b.png'], offline: ['a.jpg', 'b.png'], early: ['a.jpg'], flags: ['one-result'], notes: 'none: its reader keeps no count of what it left out (search of 2026-12-02)', hostile: 'none: no reader of its own (the browser decodes the image)', indep: 'none: no reader of its own (the browser decodes the image)', heavy: 'debt: no Stop; large PNGs decoded on the page thread; progress per file; no size limit' },
  'pdf-to-images': { mobile: ['three.pdf'], offline: ['two.pdf'], early: ['three.pdf'], flags: ['several-results'], notes: 'none: its reader keeps no count of what it left out (search of 2026-12-02)', hostile: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', indep: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', heavy: 'debt: no Stop button or AbortSignal' },
  'merge-pdf': { mobile: ['two.pdf', 'three.pdf'], offline: ['three.pdf', 'two.pdf'], early: ['two.pdf', 'three.pdf'], flags: ['options-after-file', 'one-result'], notes: 'none: its reader keeps no count of what it left out (search of 2026-12-02)', hostile: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', indep: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', heavy: 'debt: no Stop; pdf-lib on the page thread; progress per file; no size limit' },
  'split-pdf': { mobile: ['three.pdf'], offline: ['three.pdf'], early: ['three.pdf'], flags: ['several-results'], notes: { from: ['src/pdf-split.js#leftOf:return'], said: ['src/split-plan.js#LEFT'] }, hostile: { read: 'tests/hostile-seeds/split-pdf.mjs#read', arg: 'bytes', rest: [1000000], errors: 'src/pdf-size-split.js#SizeSplitError', seed: 'tests/hostile-seeds/split-pdf.mjs#pdf', open: '%PDF-1.7\n', deep: '<<', lie: '%PDF-1.7\nxref\n0 99999999\n' }, indep: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', heavy: 'debt: the four rules are measured by tests/split-pdf-size-e2e.cjs and tests/split-pdf-ways-e2e.cjs, not by the shared check (the work starts with Start, not when a file is chosen)' },
  'organize-pdf': { mobile: ['three.pdf'], offline: ['sizes.pdf'], early: ['three.pdf'], notes: 'none: its reader keeps no count of what it left out (search of 2026-12-02)', hostile: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', indep: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', heavy: 'debt: no Stop; saving on the page thread; progress not counted; no size limit' },
  'compress-pdf': { mobile: ['cp-photo.pdf'], offline: ['cp-photo.pdf'], early: ['cp-photo.pdf'], notes: 'none: its reader keeps no count of what it left out (search of 2026-12-02)', hostile: { read: 'src/compress-core.js#storedJpeg', arg: 'bytes', rest: [8, 8], errors: 'src/compress-core.js#PictureError', seed: 'tests/hostile-seeds/compress-pdf.mjs#jpeg', open: 'hex:ffd8', deep: 'hex:ffe00002', lie: 'hex:ffd8ffe1ffff' }, indep: 'library:Pillow@unrecorded (JPEGs written by Pillow with each Exif orientation 1 to 8, and one whose frame size is not the PDF\'s, put in PDFs made by the test; the saved pages drawn by Poppler pdftoppm, which applies no Exif orientation, against the original pages: tests/e2e.cjs compress-pdf)', heavy: 'debt: no Stop; structure and saving on the page thread; no progress before the first picture' },
  'watermark-pdf': { mobile: ['three.pdf'], offline: ['sizes.pdf'], early: ['three.pdf'], notes: 'none: its reader keeps no count of what it left out (search of 2026-12-02)', hostile: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', indep: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', heavy: 'debt: no Stop; page thread with a yield every 100 pages; no size limit' },
  'sign-pdf': { mobile: ['three.pdf'], offline: ['sizes.pdf'], early: ['three.pdf'], setup: [['visible', '#sg-add-check', 30000], ['click', '#sg-add-check'], ['wait', '.sg-item']], online: '.sg-sheet.drawn', flags: ['options-after-file'], notes: { from: ['src/pdf-append/doc.js#info'], said: ['src/tools/sign-pdf.js#*'] }, hostile: { seed: 'tests/hostile-seeds/sign-pdf.mjs#pdf', read: 'src/pdf-append/index.js#open', arg: 'bytes', errors: 'src/pdf-append/parse.js#PdfError', open: '%PDF-1.7\n', deep: '<<', lie: '%PDF-1.7\nxref\n0 99999999\n' }, indep: 'library:pdfsig@unrecorded (Poppler; signatures it read checked apart from the engine)', heavy: 'debt: no Stop; progress not counted; limit sentence without its values' },
  'add-page-numbers': { mobile: ['three.pdf'], offline: ['sizes.pdf'], early: ['three.pdf'], notes: { from: ['src/page-numbers.js#addPageNumbers:return'], said: ['src/tools/add-page-numbers.js#*'], quiet: { 'addPageNumbers.dict': 'returned by an inner helper (a font resource), not a count', 'addPageNumbers.set': 'returned by an inner helper (a font resource), not a count' } }, hostile: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', indep: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', heavy: 'debt: no Stop; page thread with a yield every 100 pages; no size limit' },
  'split-long-pdf-page': { mobile: ['long.pdf'], offline: ['long.pdf'], early: ['long.pdf'], notes: 'none: its reader keeps no count of what it left out (search of 2026-12-02)', hostile: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', indep: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', heavy: { big: 'tests/split-long-pdf-page-heavy.cjs#heavyCase' } },
  'crop-pdf': { mobile: ['three.pdf'], offline: ['sizes.pdf'], early: ['three.pdf'], setup: [['fill', '#cp-top', '10']], notes: 'none: its reader keeps no count of what it left out (search of 2026-12-02)', hostile: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', indep: 'none: checked once on 4 PDFs shipped with macOS, not kept here', heavy: 'debt: no Stop; saving on the page thread; no size limit' },
  'unlock-pdf': { mobile: ['pw-open.pdf'], offline: ['pw-open.pdf'], early: ['pw-open.pdf'], setup: [['fill', '#pw', 'open-me']], notes: 'none: its reader keeps no count of what it left out (search of 2026-12-02)', hostile: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', indep: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', heavy: 'debt: no Stop; no progress; no size limit; all chosen files read at once' },
  'protect-pdf': { mobile: ['three.pdf'], offline: ['three.pdf'], early: ['three.pdf'], setup: [['fill', '#pw1', 'Prot3ct-me!'], ['fill', '#pw2', 'Prot3ct-me!']], notes: 'none: its reader keeps no count of what it left out (search of 2026-12-02)', hostile: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', indep: 'none: no reader of its own (pdf-lib or PDF.js reads the file)', heavy: 'debt: no Stop; no progress; no size limit' },
  'tiff-to-pdf': { mobile: ['dev:f01-g4-2pages.tif', 'dev:p01-rgb-lzw.tif'], offline: ['dev:f01-g4-2pages.tif', 'dev:p01-rgb-lzw.tif'], early: ['dev:f01-g4-2pages.tif', 'dev:p01-rgb-lzw.tif'], flags: ['one-result'], notes: { from: ['src/tools/tiff-to-pdf.js#notes', 'src/tiff-pdf.js#notes.push()', 'src/tiff-read.js#openTiff:return', 'src/tiff-pdf.js#toPdf:return'], said: ['src/tools/tiff-to-pdf.js#*'], quiet: { 'openTiff.le': 'byte order of the file, not a problem', 'openTiff.big': 'BigTIFF or not, not a problem', 'toPdf.total': 'pages read in all, not a problem' } }, hostile: { seed: 'tests/hostile-seeds/tiff-to-pdf.mjs#tiff', read: 'src/tiff-read.js#openTiff', arg: 'blob', errors: 'src/tiff-read.js#TiffError', open: 'hex:49492a00', lie: 'hex:49492a00ffffff7f' }, indep: 'library:Pillow@unrecorded', heavy: 'debt: no Stop; reading on the page thread' },
  'remove-pdf-metadata': { mobile: ['three.pdf', 'two.pdf'], offline: ['three.pdf'], early: ['three.pdf'], flags: ['options-after-file'], notes: { from: ['src/pdf-meta.js#parts', 'src/pdf-meta.js#keep'], said: ['src/tools/remove-pdf-metadata.js#partsText', 'src/tools/remove-pdf-metadata.js#keptNotes', 'src/tools/remove-pdf-metadata.js#table'] }, hostile: 'none: pdf-lib reads the file', indep: 'none: checked once on 45 PDFs shipped with macOS, not kept here', heavy: { big: 'tests/remove-pdf-metadata-heavy.cjs#heavyCase' } },
  'remove-location': { dev: '../../improve/data/round15-strip-location/dev/', mobile: ['dev:j01-basic.jpg', 'dev:m01-hevc-keys-faststart.mov'], offline: ['dev:h01-basic.heic'], early: ['a.jpg'], flags: ['options-after-file'], notes: { from: ['src/location-meta.js#warn.add()'], said: ['src/tools/remove-location.js#warnText', 'src/tools/remove-location.js#WARN_KEY'] }, hostile: { seed: 'tests/hostile-seeds/remove-location.mjs#jpeg', read: 'src/location-meta.js#stripLocation', arg: 'blob', rest: ['a.jpg'], errors: 'src/location-meta.js#LocError', open: 'hex:ffd8', lie: 'hex:ffd8ffe1ffff' }, indep: 'none: no check on record', heavy: 'debt: no Stop; progress per file' },
  'shift-photo-dates': { dev: '../../improve/data/2026-11-30-photo-dates/dev/', mobile: ['dev:j01-all3.jpg', 'dev:j09-xmp.jpg'], offline: ['dev:h01-from-j07.heic'], early: ['dev:j01-all3.jpg'], setup: [['fill', '#pd-hours', '9']], notes: { from: ['src/photo-dates.js#notes.add()'], said: ['src/tools/shift-photo-dates.js#line', 'src/tools/shift-photo-dates.js#draw'] }, hostile: { seed: 'tests/hostile-seeds/shift-photo-dates.mjs#jpeg', read: 'src/photo-dates.js#shiftDates', arg: 'blob', rest: ['a.jpg', { seconds: 3600 }], errors: 'src/photo-dates.js#DateError', open: 'hex:ffd8', lie: 'hex:ffd8ffe1ffff' }, indep: 'none: no check on record', heavy: 'debt: no Stop; progress per file' },
  'convert-image': { samples: 'image-convert-samples.cjs', mobile: ['dev:s03-alpha.png', 'dev:s11-photo.webp'], offline: ['dev:s02-p3.png'], early: ['dev:s03-alpha.png', 'dev:pair.webp'], flags: ['options-after-file'], notes: { from: ['src/image-plan.js#items.push()', 'src/image-convert-worker.js#extra.push()'], said: ['src/tools/convert-image.js#*'] }, hostile: { seed: ['tests/hostile-seeds/convert-image.mjs#png', 'tests/hostile-seeds/convert-image.mjs#webp', 'tests/hostile-seeds/convert-image.mjs#jpeg'], read: 'src/image-info.js#imageInfo', arg: 'bytes', errors: 'src/image-info.js#InfoError', open: 'hex:89504e470d0a1a0a', lie: 'hex:89504e470d0a1a0a7fffffff49484452' }, indep: 'library:Pillow@12.2.0 (Pillow 12.2.0 with its LittleCMS colour conversion, ExifTool 13.55, djpeg of libjpeg-turbo 3.1.0, dwebp 1.6.0 and macOS sips read every picture the page wrote and its original, nothing shared with the page: the size, the pixels as a viewer shows them (the first frame, the Exif orientation applied, the profile converted to sRGB, transparency over the chosen colour) against the original read the same way, the profile, the orientation tag, the GPS fields and the other Exif fields: research/convert-image/check.py; the made-up pictures and what each must give: research/convert-image/make_samples.py; mutations in research/convert-image/mutation.csv)', heavy: { big: 'tests/image-convert-heavy.cjs#heavyCase' } },
  'heic-to-jpg': { dev: '../../improve/data/2026-11-30-heic/dev/', mobile: ['dev:a-1000x750.avif', 'dev:w-1000x750.webp'], offline: ['dev:a-1000x750.avif'], early: ['dev:w-1000x750.webp'], notes: { from: ['src/heic-decode.js#notes.push()'], said: ['src/tools/heic-to-jpg.js#*'] }, hostile: 'none: its HEIF reader loads the page module src/common.js (needs a document); not loadable in Node', indep: 'public:heic', heavy: 'debt: no Stop; whole file decoded on the page thread; time limit sentence without the size' },
  'compress-image': { mobile: ['a.jpg', 'b.png'], offline: ['a.jpg'], early: ['a.jpg'], notes: 'none: its reader keeps no count of what it left out (search of 2026-12-02)', hostile: 'none: its PNG reader runs as WebAssembly in a worker', indep: 'none: no check on record', heavy: 'debt: no Stop; JPG and WebP on the page thread; progress per file' },
  'resize-image': { mobile: ['a.jpg', 'b.png'], offline: ['a.jpg'], early: ['a.jpg'], notes: 'none: its reader keeps no count of what it left out (search of 2026-12-02)', hostile: { read: 'src/exif-orientation.js#shownSize', arg: 'bytes', seed: ['tests/hostile-seeds/resize-image.mjs#jpeg', 'tests/hostile-seeds/resize-image.mjs#png'], open: 'hex:ffd8', deep: 'hex:ffe00002', lie: 'hex:ffd8ffe1ffff' }, indep: 'none: no reader of its own (the browser decodes the image)', heavy: { big: 'tests/resize-image-heavy.cjs#heavyCase' } },
  'crop-image': { mobile: ['a.jpg'], offline: ['a.jpg'], early: ['a.jpg'], notes: 'none: its reader keeps no count of what it left out (search of 2026-12-02)', hostile: { read: 'src/crop-engine.js#jpegFacts', arg: 'bytes', seed: ['tests/hostile-seeds/crop-image.mjs#jpeg', 'tests/hostile-seeds/crop-image.mjs#jpegBadOrientation'], open: 'hex:ffd8', deep: 'hex:ffe00002', lie: 'hex:ffd8ffe1ffff' }, indep: 'none: no check on record', heavy: 'debt: no Stop; progress not counted; no quiet timer on its worker' },
  'add-photo-date-from-filename': { samples: 'add-photo-date-from-filename-samples.cjs', mobile: ['dev:IMG-20230514-WA0007.jpg', 'dev:KakaoTalk_20230514_210312123.jpg'], offline: ['dev:Screenshot_20230514-210312.jpg'], early: ['dev:IMG_20230514_210312.jpg'], notes: { from: ['src/name-dates.js#photoDate:return', 'src/name-dates.js#dateFromName:return'], said: ['src/tools/add-photo-date-from-filename.js#*', 'src/name-dates-text.js#*'], quiet: { 'photoDate.has': 'said through action (has, same, xmp)', 'photoDate.xmp': 'said through action xmp', 'photoDate.blob': 'the copy itself, not a count', 'dateFromName.maybe': 'said through why maybe', 'dateFromName.date': 'the date itself, shown in its column' } }, hostile: { seed: 'tests/hostile-seeds/add-photo-date-from-filename.mjs#jpeg', read: 'src/name-dates.js#photoDate', arg: 'blob', rest: ['IMG-20230514-WA0007.jpg', { date: '2023:05:14 12:00:07', edit: 1 }], errors: 'src/photo-dates.js#DateError', open: 'hex:ffd8', lie: 'hex:ffd8ffe1ffff' }, indep: 'public:motion-photo', heavy: { big: 'tests/add-photo-date-from-filename-heavy.cjs#heavyCase' } },
  'rename-photos-by-date-taken': { samples: 'rename-photos-samples.cjs', mobile: ['dev:fields/j01-original.jpg', 'dev:pairs/IMG_2001.HEIC', 'dev:pairs/IMG_2001.MOV'], offline: ['dev:video/v04-apple.mov', 'dev:burst-a/IMG_0001.JPG'], early: ['dev:fields/j08-big-endian-offset.jpg'], flags: ['options-after-file'], notes: { from: ['src/rename-plan.js#counts'], said: ['src/tools/rename-photos-by-date-taken.js#countsLine'] }, hostile: { seed: ['tests/hostile-seeds/rename-photos-by-date-taken.mjs#jpeg', 'tests/hostile-seeds/rename-photos-by-date-taken.mjs#tiff', 'tests/hostile-seeds/rename-photos-by-date-taken.mjs#mp4'], read: 'src/rename-dates.js#readDates', arg: 'blob', errors: 'src/rename-dates.js#RenameError', open: 'hex:ffd8', lie: 'hex:ffd8ffe1ffff' }, indep: 'public:heic', heavy: { big: 'tests/rename-photos-heavy.cjs#heavyCase' } },
  'raw-pcm-to-wav': { samples: 'raw-pcm-samples.cjs', mobile: ['dev:s16le-mono-speech-16k.raw'], offline: ['dev:u8-mono-speech-8k.raw'], early: ['dev:s16le-stereo-music.raw'], flags: ['options-after-file'], notes: { from: ['src/raw-pcm.js#planWav:return'], said: ['src/tools/raw-pcm-to-wav.js#*'], quiet: { 'planWav.total': 'the size of the whole WAV; said through the too-big refusal (RawError info.total) when it is over the limit' } }, hostile: { seed: 'tests/hostile-seeds/raw-pcm-to-wav.mjs#sound', read: 'src/raw-pcm.js#lookAt', arg: 'blob', errors: 'src/raw-pcm.js#RawError', open: 'hex:00000000' }, indep: 'library:python@3.12.10 (its wave module) and ffmpeg@8.1.1 (a second WAV reader in Python written from the format descriptions checked every header field and the audio bytes of 51 WAV files against the raw files, and Python’s own wave module read the plain PCM ones; ffprobe gave the codec, channels and rate of all 51 and ffmpeg decoded 49 to the same sample values as the page; afinfo on macOS 26.5.2 opened all 51; mu-law and A-law decoding the same as Python audioop for all 256 bytes: research/raw-pcm-to-wav/check.py, tests/raw-pcm.mjs)', heavy: { big: 'tests/raw-pcm-heavy.cjs#heavyCase' } },
  'whatsapp-chat-to-excel': { samples: 'wa-chat-samples.cjs', mobile: ['dev:c01-brackets-dmy.txt'], offline: ['dev:c02-dash-mdy-12h.txt'], early: ['dev:c08-export.zip'], flags: ['options-after-file'], notes: { from: ['src/wa-chat-read.js#newCounts'], said: ['src/wa-chat-sheet.js#NOTE_COUNT', 'src/wa-chat-sheet.js#summaryRows', 'src/tools/whatsapp-chat-to-excel.js#*'], quiet: { 'newCounts.messages': 'the messages read; said as the count of messages (read.n)', 'newCounts.lines': 'the lines of the file, a total of what was read' } }, hostile: { seed: 'tests/hostile-seeds/whatsapp-chat-to-excel.mjs#chat', read: 'tests/hostile-seeds/whatsapp-chat-to-excel.mjs#read', arg: 'blob', errors: 'src/wa-chat-read.js#ChatError', open: '[01/02/2024, 10:00:00] ' }, indep: 'library:python@3.12.10 (a second reader of the chat lines written in Python from the rules on the page, with its own expressions, read every made-up file and the .xlsx and CSV the page saved (zipfile, ElementTree, csv): research/whatsapp-chat-to-excel/check.py, tests/wa-chat.mjs; no export made by WhatsApp itself, said under Not tested)', heavy: { big: 'tests/wa-chat-heavy.cjs#heavyCase' } },
  'bibtex-to-csv': { samples: 'bibtex-samples.cjs', mobile: ['dev:s01-references.bib'], offline: ['dev:s09-formula.bib'], early: ['dev:s03-crossref.bib'], flags: ['options-after-file'], notes: { from: ['src/bib-read.js#newCounts'], said: ['src/bib-sheet.js#NOTE_COUNT', 'src/bib-sheet.js#notesOf', 'src/bib-sheet.js#viewOf', 'src/bib-sheet.js#notesRows', 'src/tools/bibtex-to-csv.js#*'], quiet: { 'newCounts.entries': 'the entries read; said as the count of entries in the summary line and on the Notes sheet (res.entries.length)' } }, hostile: { seed: ['tests/hostile-seeds/bibtex-to-csv.mjs#bib', 'tests/hostile-seeds/bibtex-to-csv.mjs#between'], read: 'tests/hostile-seeds/bibtex-to-csv.mjs#read', arg: 'bytes', errors: 'src/bib-read.js#BibError', open: '@a', deep: '{' }, indep: 'library:python@3.12.10 (a second reader of .bib files written in Python from the rules on the page, with its own expressions, read every made-up file and the .xlsx and CSV the page saved (zipfile, ElementTree, csv): research/bibtex-to-csv/check.py, tests/bibtex.mjs; no .bib written by a reference manager, said under Not tested)', heavy: { big: 'tests/bibtex-heavy.cjs#heavyCase' } },
  'repair-wav': { mobile: ['dev:s16s-zero.wav', 'dev:u8m-cut.wav'], offline: ['dev:s24s-tail.wav'], early: ['dev:s16s-zero.wav'], notes: { from: ['src/wav-repair.js#problems.push()', 'src/wav-repair.js#notes.push()'], said: ['src/tools/repair-wav.js#*'] }, hostile: { seed: 'tests/hostile-seeds/repair-wav.mjs#wav', read: 'src/wav-repair.js#planRepair', arg: 'blob', errors: 'src/wav-repair.js#WavError', open: 'RIFF', lie: 'hex:52494646ffffffff57415645666d7420ffffffff' }, indep: 'none: no check on record', heavy: 'debt: Stop and counted progress since 2026-12-23; no heavy.big case yet' },
  'fix-zip-file-names': { dev: '../../improve/data/2026-11-30-zip-names/dev/', mobile: ['dev:z01-mac-ditto-nfd.zip'], offline: ['dev:z03-cp949.zip'], early: ['dev:z03-cp949.zip'], flags: ['options-after-file'], notes: { from: ['src/zip-names.js#why.push()', 'src/zip-names.js#out'], said: ['src/tools/fix-zip-file-names.js#*'] }, hostile: { seed: 'tests/hostile-seeds/fix-zip-file-names.mjs#zipNames', read: 'src/zip-names.js#readZip', arg: 'blob', source: 'src/zip-names.js#fileSource', errors: 'src/zip-names.js#ZipError', open: 'hex:504b0304', lie: 'hex:504b0506000000000000ffffffffffffffffffff0000' }, indep: 'none: no check on record', heavy: 'debt: no Stop; progress not counted' },
  'fix-mp3-tag-encoding': { samples: 'mp3-tags-e2e.cjs', mobile: ['dev:g-ko-v23-1.mp3', 'dev:g-ja-v24-1.mp3'], offline: ['dev:g-ru-v1+v23-1.mp3'], early: ['dev:g-ru-v1+v23-1.mp3'], flags: ['options-after-file'], notes: { from: ['src/id3/index.js#notes.push()', 'src/id3/tags.js#notes.push()', 'src/id3/write.js#notes.push()'], said: ['src/tools/fix-mp3-tag-encoding.js#openNotes', 'src/tools/fix-mp3-tag-encoding.js#NOTE'], quiet: { 'notes:guess-uncertain': 'read as confident (src/mp3-tags.js fileModel): an uncertain guess is not picked for the file' } }, hostile: { seed: ['tests/hostile-seeds/fix-mp3-tag-encoding.mjs#mp3', 'tests/hostile-seeds/fix-mp3-tag-encoding.mjs#url'], read: 'src/mp3-tags.js#open', arg: 'blob', open: 'ID3', deep: 'hex:49443303000000000000', lie: 'hex:4944330300007f7f7f7f' }, indep: 'none: no check on record', heavy: 'debt: no Stop; writing counted per file' },
  'fix-csv-for-excel': { samples: 'csv-e2e.cjs', mobile: ['dev:d05-cp949.csv'], offline: ['dev:d05-cp949.csv'], early: ['dev:d07-shift-jis.csv'], flags: ['options-after-file'], notes: { from: ['src/csv-read.js#noKinds', 'src/csv-read.js#points', 'src/csv-read.js#noQuotes'], said: ['src/tools/fix-csv-for-excel.js#*', 'src/csv-read.js#csvSays'] }, hostile: { read: 'src/csv-read.js#preview', arg: 'blob', errors: 'src/csv-excel.js#CsvError', open: '"' }, indep: 'none: no check on record', heavy: 'debt: not in the shared measure, which starts the work when a file is chosen; its counted line, Stop, frame gap and row limit are measured in tests/csv-e2e.cjs, from Start' },
  'hwp-viewer': { mobile: ['dev:tx-basic.hwpx'], offline: ['dev:t5-junk.hwp'], early: ['dev:tx-basic.hwpx'], flags: ['options-after-file'], notes: { from: ['src/hwp-read.js#newStats'], said: ['src/tools/hwp-viewer.js#*'] }, hostile: { seed: 'tests/hostile-seeds/hwp-viewer.mjs#hwpx', read: 'src/hwp-read.js#openBytes', arg: 'bytes', errors: 'src/hwp-read.js#HwpError', open: 'hex:d0cf11e0a1b11ae1' }, indep: 'public:hwp', heavy: 'debt: no Stop; progress not counted' },
  'xml-xslt-viewer': { samples: 'xslt-e2e.cjs', mobile: ['dev:c31-sitemap/d.xml', 'dev:c31-sitemap/s.xsl'], offline: ['dev:c31-sitemap/d.xml', 'dev:c31-sitemap/s.xsl'], early: ['dev:c31-sitemap/d.xml', 'dev:c31-sitemap/s.xsl'], flags: ['options-after-file', 'one-result'], notes: 'none: its reader keeps no count of what it left out (search of 2026-12-02)', hostile: { read: 'src/xslt-read.js#decodeXml', arg: 'bytes', rest: ['a.xml'], errors: 'src/xslt-read.js#XsltError', open: '<', deep: '<a>' }, indep: 'none: no check on record', heavy: 'debt: no Stop; progress not counted' },
  'email-file-viewer': { samples: 'eml-e2e.cjs', mobile: ['dev:grid/g014-utf-8-8bit-related.eml'], offline: ['dev:grid/g014-utf-8-8bit-related.eml'], early: ['dev:grid/g014-utf-8-8bit-related.eml'], flags: ['options-after-file'], notes: { from: ['src/mail/mime.js#notice()', 'src/mail/msg.js#notice()'], said: ['src/tools/email-file-viewer.js#NOTICE'] }, hostile: { seed: 'tests/hostile-seeds/email-file-viewer.mjs#eml', read: 'src/mail/index.js#openMail', arg: 'bytes', errors: 'src/mail/mime.js#MailError', open: 'From: a@example.org\r\n', deep: 'Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\n', lie: 'Content-Length: 99999999999\r\n' }, indep: 'none: no check on record', heavy: 'debt: no Stop; progress counted for mbox only' },
  'webarchive-viewer': { samples: 'webarchive-e2e.cjs', mobile: ['dev:s01-article.webarchive'], offline: ['dev:s04-table.mht'], early: ['dev:s06-pictures.webarchive'], flags: ['options-after-file'], notes: { from: ['src/webarchive/page.js#counts', 'src/webarchive/read.js#note()', 'src/webarchive/read.js#notices.push()'], said: ['src/webarchive/notes.js#pageNotes'], quiet: { 'counts.pictures': 'a total of what was drawn (said with the missing ones in waNoteMissing)', 'counts.styles': 'style sheets put in: nothing left out', 'counts.imports': 'imports put in: nothing left out', 'counts.scripts': 'said through blocked.scripts (safeHtml counts the same scripts, waNoteScripts)', 'counts.svgEmpty': 'drawings that only keep shapes for other drawings: they show nothing in the page as saved either' } }, hostile: { seed: 'tests/hostile-seeds/webarchive-viewer.mjs#webarchive', read: 'src/webarchive/read.js#openArchive', arg: 'bytes', errors: 'src/webarchive/read.js#ArchiveError', open: 'bplist00', deep: 'hex:a101', lie: 'hex:62706c69737430304f13ffffffffffffffff' }, indep: 'library:plistlib@3.12.10', heavy: 'debt: own worker runner and Stop, not src/heavy.js; no heavy.big case yet' },
  'word-comments-to-excel': { samples: 'word-comments-e2e.cjs', mobile: ['dev:c01-thread-headings.docx'], offline: ['dev:c04-ranges-stories.docx'], early: ['dev:c01-thread-headings.docx', 'dev:c05-odd-values.docx'], flags: ['options-after-file', 'one-result'], notes: { from: ['src/word-comments-read.js#flags.push()', 'src/word-comments-read.js#info'], said: ['src/tools/word-comments-to-excel.js#notesFor'], quiet: { 'flags:anchor-cut': 'written in the Notes column of every saved file (word-comments-sheet.js flag text)' } }, hostile: { seed: 'tests/hostile-seeds/word-comments-to-excel.mjs#docx', read: 'src/word-comments-read.js#open', arg: 'bytes', errors: 'src/docx/zip.js#DocxError', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'library:python-docx@1.2.0', heavy: 'debt: no Stop; table and .xlsx made on the page thread; progress not counted' },
  'word-tracked-changes-to-excel': { samples: 'word-changes-samples.cjs', mobile: ['dev:t01-body.docx'], offline: ['dev:t03-stories.docx'], early: ['dev:t01-body.docx', 'dev:t04-odd.docx'], flags: ['options-after-file', 'one-result'], notes: { from: ['src/word-changes-read.js#counts', 'src/word-changes-read.js#flags.push()'], said: ['src/word-changes-sheet.js#FLAG_TEXT', 'src/word-changes-sheet.js#FILE_NOTES', 'src/word-changes-sheet.js#fileNotes'] }, hostile: { seed: 'tests/hostile-seeds/word-tracked-changes-to-excel.mjs#docx', read: 'src/word-changes-read.js#open', arg: 'bytes', errors: 'src/docx/zip.js#DocxError', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'public:docx-tracked-changes', heavy: { big: 'tests/word-changes-heavy.cjs#heavyCase' } },
  'pdf-comments-to-excel': { samples: 'pdf-comments-e2e.cjs', mobile: ['dev:s01-kinds.pdf'], offline: ['dev:s04-rotated.pdf'], early: ['dev:s01-kinds.pdf', 'dev:s03-columns.pdf'], flags: ['options-after-file', 'one-result'], notes: { from: ['src/pdf-comments-read.js#counts', 'src/pdf-comments-read.js#flags.push()'], said: ['src/pdf-comments-sheet.js#SAY_FLAGS', 'src/pdf-comments-sheet.js#SAY_COUNTS', 'src/pdf-comments-sheet.js#fileNotes', 'src/tools/pdf-comments-to-excel.js#notesFor'], quiet: { 'counts.text': 'a running total for the comment-text limit (LIMITS.text): over it the file is refused in a sentence (pcTextLimit)', 'counts.letters': 'a running total for the letter limit (LIMITS.letters): over it the file is refused in a sentence (pcLettersLimit)' } }, hostile: { seed: 'tests/hostile-seeds/pdf-comments-to-excel.mjs#pdfMarked', read: 'tests/pdf-comments-node.mjs#readBytes', arg: 'bytes', open: '%PDF-1.7\n', deep: '<<', lie: '%PDF-1.7\nxref\n0 99999999\n' }, indep: 'library:pypdf@7.2.0 (Ghostscript 10.08.0 files marked by pypdf, judged by Poppler pdftotext 26.11.0: research/pdf-comments-to-excel/results-independent.csv; and the public test PDFs of pdfannots 0.6: results-pdfannots-public.csv)', heavy: { big: 'tests/pdf-comments-heavy.cjs#heavyCase' } },
  'pdf-form-data-to-excel': { samples: 'pdf-forms-samples.cjs', mobile: ['dev:f01-form.pdf'], offline: ['dev:f02-form.pdf'], early: ['dev:f01-form.pdf', 'dev:f03-form.pdf'], flags: ['options-after-file', 'one-result'], notes: { from: ['src/pdf-forms-read.js#counts', 'src/pdf-forms-read.js#flags.push()'], said: ['src/pdf-forms-sheet.js#FIELD_FLAGS', 'src/pdf-forms-sheet.js#FILE_NOTES', 'src/pdf-forms-sheet.js#fileTest', 'src/tools/pdf-form-data-to-excel.js#notesFor'] }, hostile: { seed: ['tests/hostile-seeds/pdf-form-data-to-excel.mjs#pdfForm', 'tests/hostile-seeds/pdf-form-data-to-excel.mjs#xfaForm', 'tests/hostile-seeds/pdf-form-data-to-excel.mjs#xfaDeepForm'], read: 'src/pdf-forms-read.js#readForm', arg: 'bytes', open: '%PDF-1.7\n', deep: '<<', lie: '%PDF-1.7\nxref\n0 99999999\n' }, indep: 'library:pypdf@7.2.0 filled forms drawn by reportlab 5.1.3 and the public IRS Form W-9 (research/pdf-form-data-to-excel/results-independent.csv); pdf-lib 1.17.1 reads and @cantoo/pdf-lib 2.11.1 encrypts in the Node test of this tool', heavy: { big: 'tests/pdf-forms-heavy.cjs#heavyCase' } },
  'trello-json-to-excel': { samples: 'trello-samples.cjs', mobile: ['dev:b01-product-launch.json'], offline: ['dev:b02-ops-board.json'], early: ['dev:b01-product-launch.json', 'dev:b03-odd-board.json'], flags: ['options-after-file', 'one-result'], notes: { from: ['src/trello-read.js#counts'], said: ['src/trello-sheet.js#NOTE_COUNT', 'src/trello-sheet.js#summary', 'src/tools/trello-json-to-excel.js#countsLine'] }, hostile: { seed: ['tests/hostile-seeds/trello-json-to-excel.mjs#board', 'tests/hostile-seeds/trello-json-to-excel.mjs#fieldIds', 'tests/hostile-seeds/trello-json-to-excel.mjs#oneCardIds', 'tests/hostile-seeds/trello-json-to-excel.mjs#sameLabel', 'tests/hostile-seeds/trello-json-to-excel.mjs#longList'], read: 'src/trello-read.js#readBoard', arg: 'bytes', open: '{"cards":[', deep: '[' }, indep: 'none: no Trello export is public or made by a library; made-up boards written from the official API schema and judged by a Python script apart from the page (research/trello-json-to-excel)', heavy: { big: 'tests/trello-heavy.cjs#heavyCase' } },
  'sms-backup-xml-to-excel': { samples: 'sms-backup-samples.cjs', mobile: ['dev:s01-sms.xml'], offline: ['dev:s02-mms.xml'], early: ['dev:s01-sms.xml', 'dev:s03-calls.xml'], flags: ['options-after-file', 'one-result'], notes: { from: ['src/sms-read.js#newCounts'], said: ['src/sms-sheet.js#NOTE_COUNT', 'src/sms-sheet.js#fileNotes', 'src/tools/sms-backup-xml-to-excel.js#countsLine'] }, hostile: { seed: 'tests/hostile-seeds/sms-backup-xml-to-excel.mjs#backup', read: 'src/sms-read.js#readBytes', arg: 'bytes', errors: 'src/sms-read.js#SmsError', open: '<smses>', deep: '<smses>' }, indep: 'library:xml.etree.ElementTree@3.12.10 (two backups written by Python\'s XML library with its own escaping of line ends, tabs, CRs, quotes and markup, read by the page\'s reader and compared with the values given to the library: tests/sms-backup.mjs; no backup made by the app itself, said under Not tested)', heavy: { big: 'tests/sms-backup-heavy.cjs#heavyCase' } },
  // xml-to-excel indep: the 5 public files of the W3C C14N 2.0 tests (W3C test suite license) and research/xml-to-excel/check.py,
  // a second reader in Python on expat (3,043 checks on 30 tables, 0 wrong; 1,200 random files, 0 wrong)
  'xml-to-excel': { samples: 'xml-to-excel-samples.cjs', mobile: ['dev:x01-catalog.xml'], offline: ['dev:x11-orders.xml'], early: ['dev:x01-catalog.xml'], notes: { from: ['src/xml-table-read.js#newCounts:return'], said: ['src/tools/xml-to-excel.js#*'] }, hostile: { seed: 'tests/hostile-seeds/xml-to-excel.mjs#xml', read: 'src/xml-table-read.js#csvOf', arg: 'file:h.xml', errors: 'src/xml-table-read.js#XmlTableError', open: '<', deep: '<a>' }, indep: 'public:xml', heavy: { big: 'tests/xml-to-excel-heavy.cjs#heavyCase' } },
  'json-to-excel': { samples: 'json-to-excel-samples.cjs', mobile: ['dev:d02-orders.json'], offline: ['dev:d04-log.jsonl'], early: ['dev:d02-orders.json'], notes: { from: ['src/json-table.js#newCounts', 'src/json-table.js#newPlanCounts', 'src/json-table.js#newWritten'], said: ['src/tools/json-to-excel.js#*'], quiet: { 'newPlanCounts.nullsLeft': 'said in the values\' account as its nulls (jeAccount): plan() and write() copy it into account.nulls' } }, hostile: { seed: ['tests/hostile-seeds/json-to-excel.mjs#json', 'tests/hostile-seeds/json-to-excel.mjs#lines'], read: 'tests/hostile-seeds/json-to-excel.mjs#read', arg: 'file:h.json', errors: 'src/json-read.js#JsonError', open: '[', deep: '[' }, indep: 'library:python@3.12.10 (a second implementation of the page\'s rules in Python, its json module reading the files with the numbers kept as written and the keys in order with their repeats; it read each made-up file, 155 files of random shape from 3 seeds and 120 broken copies, and 15 .json files of installed public packages, and compared each cell of the .xlsx and CSV the page saved (zipfile, ElementTree, csv): research/json-to-excel/check.py, tests/json-to-excel.mjs)', heavy: { big: 'tests/json-to-excel-heavy.cjs#heavyCase' } },
  'xlsx-to-csv': { samples: 'xlsx-csv-samples.cjs', mobile: ['dev:w01-dates.xlsx'], offline: ['dev:w08-sheets.xlsx'], early: ['dev:w01-dates.xlsx'], flags: ['options-after-file'], notes: { from: ['src/xlsx-csv.js#newCounts', 'src/xlsx-csv.js#cellCounts', 'src/xlsx-csv.js#writeSheet:return'], said: ['src/tools/xlsx-to-csv.js#notesFor', 'src/xlsx-csv.js#sizeOf', 'src/tools/xlsx-to-csv.js#*'], quiet: { 'cellCounts.cells': 'the cells with a value, a total of what was read, not a problem', 'writeSheet.blob': 'the CSV itself, not a count', 'writeSheet.bytes': 'the size of the CSV, a total kept for the output limit (said when over it)' } }, hostile: { seed: 'tests/hostile-seeds/xlsx-to-csv.mjs#xlsx', read: 'src/xlsx-csv.js#scanBook', arg: 'bytes', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'library:zipfile@3.12.10 (Python 3.12.10’s own zipfile wrote the made-up workbooks part by part, and its csv module read every CSV the page wrote, field by field against the generator’s values: research/xlsx-to-csv/make_samples.py, check.py; no workbook saved by Excel itself, said under Not tested)', heavy: { big: 'tests/xlsx-csv-heavy.cjs#heavyCase' } },
  'vcf-to-excel': { samples: 'vcf-e2e.cjs', mobile: ['dev:s01-v30-utf8.vcf'], offline: ['dev:s03-v21-cp949.vcf'], early: ['dev:s02-v21-android-qp.vcf'], flags: ['options-after-file'], notes: { from: ['src/vcard.js#stats', 'src/vcard.js#notes', 'src/vcard.js#left'], said: ['src/tools/vcf-to-excel.js#notesFor', 'src/tools/vcf-to-excel.js#list'], quiet: { 'stats.lines': 'the lines read, not a problem' } }, hostile: { seed: ['tests/hostile-seeds/vcf-to-excel.mjs#folded', 'tests/hostile-seeds/vcf-to-excel.mjs#quotedPrintable'], read: 'src/vcard.js#open', arg: 'blob', errors: 'src/vcard.js#VcfError', open: 'BEGIN:VCARD\r\n', deep: 'BEGIN:VCARD\r\nAGENT:', lie: 'BEGIN:VCARD\r\nPHOTO;ENCODING=QUOTED-PRINTABLE:=' }, indep: 'public:vcard', heavy: 'debt: no Stop; converting on the page thread in one piece; progress not counted' },
  'split-csv-for-excel': { samples: 'csv-split-e2e.cjs', mobile: ['dev:s01-multiline.csv'], offline: ['dev:s01-multiline.csv'], early: ['dev:s01-multiline.csv'], setup: [['wait', '#sc-per'], ['fill', '#sc-per', '4']], flags: ['options-after-file'], notes: { from: ['src/csv-read.js#noQuotes'], said: ['src/csv-read.js#csvSays'] }, hostile: { read: 'src/csv-split.js#split', arg: 'blob', rest: [{ encoding: 'utf-8', delimiter: ',' }], errors: 'src/csv-excel.js#CsvError', open: '"' }, indep: 'none: no check on record', heavy: 'debt: no Stop button or AbortSignal' },
  'ics-to-csv': { samples: 'ics-e2e.cjs', mobile: ['dev:g01-kinds.ics'], offline: ['dev:g02-repeating.ics'], early: ['dev:g01-kinds.ics'], flags: ['options-after-file'], notes: { from: ['src/icalendar-read.js#stats', 'src/icalendar-read.js#counts', 'src/icalendar-read.js#notes'], said: ['src/tools/ics-to-csv.js#notesFor', 'src/tools/ics-to-csv.js#list', 'src/tools/ics-to-csv.js#draw'], quiet: { 'stats.lines': 'the lines read, not a problem', 'counts.noStartAt': 'where noStart was counted; noStart is said', 'notes.thisAndFuture': 'said through notExpandedWhy (RANGE=THISANDFUTURE)' } }, hostile: { read: 'src/icalendar-read.js#readFile', arg: 'file:a.ics', errors: 'src/icalendar-read.js#IcsError', open: 'BEGIN:VCALENDAR\r\n', deep: 'BEGIN:VEVENT\r\n' }, indep: 'public:ics', heavy: 'debt: no Stop; whole file read on the page thread, again for each change of options; progress not counted' },
  'merge-split-ics': { samples: 'merge-split-ics-samples.cjs', mobile: ['dev:m01-work.ics', 'dev:m04-new-york.ics'], offline: ['dev:m10-years.ics'], early: ['dev:m01-work.ics', 'dev:m03-home.ics'], flags: ['options-after-file', 'one-result'], notes: { from: ['src/ics-merge.js#newStats:return', 'src/ics-merge.js#notes', 'src/ics-merge.js#skipped'], said: ['src/ics-merge.js#notesOf', 'src/tools/merge-split-ics.js#*'] }, hostile: { seed: 'tests/hostile-seeds/merge-split-ics.mjs#ics', read: 'src/ics-merge.js#readIcs', arg: 'bytes', rest: ['a.ics'], errors: 'src/ics-merge.js#MergeError', open: 'BEGIN:VCALENDAR\r\n', deep: 'BEGIN:VEVENT\r\nBEGIN:VALARM\r\n' }, indep: 'library:icalendar@7.3.2', heavy: { big: 'tests/merge-split-ics-heavy.cjs#heavyCase' } },
  'vcs-to-ics': { samples: 'vcs-to-ics-samples.cjs', mobile: ['dev:v01-basic.vcs'], offline: ['dev:v02-rules.vcs'], early: ['dev:v01-basic.vcs'], flags: ['options-after-file'], notes: { from: ['src/vcs-read.js#note()'], said: ['src/tools/vcs-to-ics.js#*'] }, hostile: { seed: 'tests/hostile-seeds/vcs-to-ics.mjs#vcs', read: 'src/vcs-read.js#readVcs', arg: 'bytes', rest: ['a.vcs'], errors: 'src/vcs-read.js#VcsError', open: 'BEGIN:VCALENDAR\r\nVERSION:1.0\r\n', deep: 'BEGIN:VEVENT\r\n' }, indep: 'library:python-dateutil@2.9.0 expanded the RRULE of each new file, and a second reader in Python written from vCalendar 1.0 and RFC 5545 (standard library) read each .vcs and .ics on its own: research/vcs-to-ics/check.py, 457 checks on 14 files, 0 wrong; 2 public files of the PDI library tests (MS-PL), bets/webtools/fixtures/public-samples/vcs', heavy: { big: 'tests/vcs-to-ics-heavy.cjs#heavyCase' } },
  'bookmarks-to-csv': { samples: 'bookmarks-e2e.cjs', mobile: ['dev:c01-dates-folders.html'], offline: ['dev:c05-firefox-shape.html'], early: ['dev:c02-kinds.html'], flags: ['options-after-file'], notes: { from: ['src/bookmarks/index.js#notes.push()', 'src/bookmarks-firefox.js#notes.push()'], said: ['src/tools/bookmarks-to-csv.js#notesFor'], quiet: { 'notes:duplicate-urls': 'said in the summary line (list(): rows marked duplicate) and the Duplicate column' } }, hostile: { seed: ['tests/hostile-seeds/bookmarks-to-csv.mjs#mozlz4', 'tests/hostile-seeds/bookmarks-to-csv.mjs#html'], read: 'src/bookmarks-sheet.js#openOne', arg: 'bytes', open: '<DT><A HREF="', deep: '<DL><p>', lie: 'hex:6d6f7a4c7a34300000000001' }, indep: 'library:liblz4@1.11.1 (Firefox .jsonlz4 files packed by the reference LZ4 library through ctypes, research/bookmarks-to-csv/make_firefox.py, its rows read by Python json; the .html reader has no check on record)', heavy: 'debt: no Stop; page thread in one piece (an .html read, a .jsonlz4 unpacked and its JSON parsed); progress not counted' },
  'atproto-car-to-csv': { samples: 'car-e2e.cjs', mobile: ['dev:s01-kinds.car'], offline: ['dev:s02-shuffled.car'], early: ['dev:s01-kinds.car'], flags: ['options-after-file'], notes: { from: ['src/car-read.js#notes', 'src/car-read.js#stats', 'src/car-sheet.js#c'], said: ['src/tools/atproto-car-to-csv.js#sentences', 'src/tools/atproto-car-to-csv.js#summaryLine'], quiet: { 'c.quotes': 'a count of the posts, not a problem', 'c.images': 'a count of the posts, not a problem', 'c.videos': 'a count of the posts, not a problem' } }, hostile: { read: 'src/car-read.js#openRepo', arg: 'bytes', errors: 'src/car-read.js#CarError', open: 'hex:3aa2', deep: 'hex:81', lie: 'hex:ffffffff0f' }, indep: 'library:@ipld/car@6.2.1', heavy: 'debt: no Stop; no progress from its worker' },
  'excel-to-vcf': { samples: 'excel-to-vcf-e2e.cjs', mobile: ['dev:x01-korean.xlsx'], offline: ['dev:c03-cp949.csv'], early: ['dev:x02-sheets.xlsx'], flags: ['options-after-file'], notes: { from: ['src/contacts-sheet.js#notes', 'src/contacts-sheet.js#skipped', 'src/vcard-write.js#stats', 'src/csv-read.js#noQuotes'], said: ['src/tools/excel-to-vcf.js#*', 'src/csv-read.js#csvSays'] }, hostile: { seed: 'tests/hostile-seeds/excel-to-vcf.mjs#xlsx', read: 'src/sheet-read/index.js#open', arg: 'bytes', errors: 'src/sheet-read/zip.js#ReadError', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'none: no check on record', heavy: 'debt: no Stop; 100,000 cards made on the page thread; progress not counted' },
  'xls-to-xlsx': { samples: 'xls-xlsx-e2e.cjs', mobile: ['dev:x05-layout.xls', 'dev:x04-formulas.xls'], offline: ['dev:x02-dates.xls'], early: ['dev:x01-values.xls'], flags: ['options-after-file'], notes: { from: ['src/sheet-read/xls-book.js#counts'], said: ['src/tools/xls-to-xlsx.js#sentences', 'src/tools/xls-to-xlsx.js#summary'] }, hostile: { seed: 'tests/hostile-seeds/xls-to-xlsx.mjs#xls', read: 'src/sheet-read/xls-book.js#readBook', arg: 'bytes', open: 'hex:d0cf11e0a1b11ae1' }, indep: 'library:xlrd@2.0.2 read the .xls files and openpyxl@3.1.5 the copies (research/xls-to-xlsx/check.py); xlwt@1.3.0 made 7 of them', heavy: 'debt: own worker runner without a quiet timer, not src/heavy.js; no heavy.big case yet' },
  'search-multiple-pdfs': { samples: 'pdf-search-samples.cjs', mobile: ['dev:s01-plain.pdf'], offline: ['dev:s01-plain.pdf'], early: ['dev:s01-plain.pdf', 'dev:s02-hyphen.pdf'], setup: [['wait', '#smp-words'], ['fill', '#smp-words', 'invoice']], flags: ['options-after-file'], notes: { from: ['src/pdf-search-read.js#searchFile:return', 'src/pdf-search.js#searchPage:return', 'src/pdf-search.js#prepareTerms:return'], said: ['src/tools/search-multiple-pdfs.js#*', 'src/pdf-search-worker.js#*'], quiet: { 'searchPage.units': 'the letters read, for the time measures of research/search-multiple-pdfs only', 'prepareTerms.blank': 'blank lines between the words typed: no word is left out or changed' } }, hostile: { seed: 'tests/hostile-seeds/search-multiple-pdfs.mjs#pdfText', read: 'tests/pdf-search-node.mjs#readBytes', arg: 'bytes', open: '%PDF-1.7\n', deep: '<<', lie: '%PDF-1.7\nxref\n0 99999999\n' }, indep: 'library:poppler@26.11.0 pdftotext counted the same words page by page on the made-up files, the hand-check files and a file Ghostscript 10.08.0 made (research/search-multiple-pdfs/results-pdftotext.csv); @cantoo/pdf-lib 2.11.1 encrypted two of them', heavy: { big: 'tests/pdf-search-heavy.cjs#heavyCase' } },
  'pdf-to-text': { samples: 'pdf-text-samples.cjs', mobile: ['dev:t01-plain.pdf'], offline: ['dev:t01-plain.pdf'], early: ['dev:t01-plain.pdf', 'dev:t02-mixed-scan.pdf'], flags: ['options-after-file'], notes: { from: ['src/pdf-text.js#textFile:return'], said: ['src/tools/pdf-to-text.js#*', 'src/pdf-text-worker.js#*'] }, hostile: { seed: 'tests/hostile-seeds/pdf-to-text.mjs#pdfText', read: 'tests/pdf-text-node.mjs#readBytes', arg: 'bytes', open: '%PDF-1.7\n', deep: '<<', lie: '%PDF-1.7\nxref\n0 99999999\n' }, indep: 'library:poppler@26.11.0 pdftotext gave the text of the made-up files page by page, with -raw and in its own reading order, compared with the text written and with this page (research/pdf-to-text/results-pdftotext.csv); @cantoo/pdf-lib 2.11.1 encrypted three of them', heavy: { big: 'tests/pdf-text-heavy.cjs#heavyCase' } },
  'find-external-links-in-excel': { samples: 'xlsx-links-samples.cjs', mobile: ['dev:s01-cells.xlsx'], offline: ['dev:s04-drawing.xlsx'], early: ['dev:s01-cells.xlsx', 'dev:s06-odd.xlsx'], flags: ['options-after-file'], notes: { from: ['src/xlsx-links.js#newCounts', 'src/xlsx-links.js#newPresent'], said: ['src/xlsx-links-sheet.js#NOTES', 'src/tools/find-external-links-in-excel.js#*'] }, hostile: { seed: 'tests/hostile-seeds/find-external-links-in-excel.mjs#xlsxLinks', read: 'src/xlsx-links.js#findLinks', arg: 'bytes', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'library:zipfile@3.12.10 (Python 3.12.10’s own zipfile wrote the made-up workbooks part by part with the places each must give written down, and a second reader in Python written from the format (xml.etree, re) gave the same places as the page’s CSV, field by field: research/find-external-links-in-excel/make_samples.py, check.py; 19 workbooks saved by Excel, Apache POI and XlsxWriter’s Excel files, bets/webtools/fixtures/public-samples/xlsx-external-links, the same in both)', heavy: { big: 'tests/xlsx-links-heavy.cjs#heavyCase' } },
  'merge-epub': { samples: 'epub-samples.cjs', mobile: ['dev:s01-nested.epub', 'dev:s02-epub2.epub'], offline: ['dev:s03-no-toc.epub', 'dev:s09-rtl.epub'], early: ['dev:s01-nested.epub', 'dev:s05-fixed.epub'], flags: ['options-after-file', 'one-result'], notes: { from: ['src/epub-read.js#newCounts', 'src/epub-merge.js#newSummary'], said: ['src/tools/merge-epub.js#*'] }, hostile: { seed: 'tests/hostile-seeds/merge-epub.mjs#epub', read: 'src/epub-read.js#readBook', arg: 'bytes', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'public:epub', heavy: { big: 'tests/epub-heavy.cjs#heavyCase' } },
  'edit-epub-metadata': { samples: 'epub-edit-samples.cjs', mobile: ['dev:e01-full.epub'], offline: ['dev:e02-epub2-svg.epub'], early: ['dev:e01-full.epub'], setup: [['wait', '#em-title'], ['fill', '#em-title', 'Edited Title']], flags: ['options-after-file'], notes: { from: ['src/epub-edit.js#newSummary'], said: ['src/tools/edit-epub-metadata.js#*'] }, hostile: { seed: 'tests/hostile-seeds/edit-epub-metadata.mjs#epub', read: 'src/epub-edit.js#readForEdit', arg: 'bytes', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'public:epub', heavy: { big: 'tests/epub-edit-heavy.cjs#heavyCase' } },
  'mkv-default-track': { samples: 'mkv-samples.cjs', mobile: ['dev:m01-plain.mkv'], offline: ['dev:m04-void-after.mkv'], early: ['dev:m01-plain.mkv'], setup: [['wait', '#mkt-0-3-default'], ['click', '#mkt-0-3-default']], flags: ['options-after-file'], notes: { from: ['src/mkv-tracks.js#modelOf:return', 'src/mkv-tracks.js#planEdit:return'], said: ['src/tools/mkv-default-track.js#*'], quiet: { 'modelOf.docType': 'matroska or webm, both read the same way', 'modelOf.reads': 'how many slices were read, a cost and not a problem (bytesRead is said)', 'modelOf._': 'the bytes held for writing, not a count', 'planEdit.mode': 'which way the new header fits (the bytes written and what was left out are said)', 'planEdit.level': 'the same as mode, as a number', 'planEdit.patches': 'the writes themselves (their total, written, is said)' } }, hostile: { seed: 'tests/hostile-seeds/mkv-default-track.mjs#mkvFile', read: 'src/mkv-tracks.js#readMkv', arg: 'blob', errors: 'src/mkv-tracks.js#MkvError', open: 'hex:1a45dfa3', lie: 'hex:1a45dfa30100000000ffffff' }, indep: 'library:ffmpeg@8.1.1 (ffprobe dispositions, languages and titles and framemd5 packet hashes of the changed copies of research/mkv-default-track/make_samples.sh, and the second reader research/mkv-default-track/check.py: tests/mkv-tracks.mjs)', heavy: { big: 'tests/mkv-heavy.cjs#heavyCase' } },
  'mkv-to-mp4': { samples: 'mkv-to-mp4-samples.cjs', mobile: ['dev:m01-full.mkv'], offline: ['dev:m02-bframes.mkv'], early: ['dev:m01-full.mkv'], flags: ['options-after-file'], notes: { from: ['src/mkv-remux.js#planMp4:return', 'src/mkv-remux.js#scanMkv:return'], said: ['src/tools/mkv-to-mp4.js#*', 'src/mkv-to-mp4-worker.js#*'], quiet: { 'planMp4.generated': 'the converted subtitle samples themselves, not a count (their lines and the marks taken off are said)', 'planMp4.spanStart': 'where the frames start in the file, for the quick MP4\'s slice, not a problem', 'planMp4.spanEnd': 'where the frames end in the file, for the quick MP4\'s slice, not a problem', 'planMp4.order': 'the frames in file order for the compact MP4, not a count (their total is said as the frames)', 'planMp4.timescale': 'the MP4\'s time unit, not a problem', 'scanMkv.table': 'the track table, drawn on the page as it is', 'scanMkv.clusters': 'how many clusters were walked, a cost and not a problem (how far into the file the walk has got is counted on the line)', 'scanMkv.bytesRead': 'the bytes read, a cost and not a problem (frames are passed over, so it is less than the position the progress line counts in MiB of the file)', 'scanMkv.reads': 'how many slices were read, a cost and not a problem' } }, hostile: { seed: ['tests/hostile-seeds/mkv-to-mp4.mjs#named', 'tests/hostile-seeds/mkv-to-mp4.mjs#subtitle'], read: 'src/mkv-remux.js#readToPlan', arg: 'blob', errors: 'src/mkv-remux.js#MkvError', open: 'hex:1a45dfa3', lie: 'hex:1a45dfa30100000000ffffff' }, indep: 'library:ffmpeg@8.1.1 (ffprobe read the codecs, packet sizes, times and key flags of every MP4 of tests/mkv-mp4.mjs, both layouts; the second reader research/mkv-to-mp4/check_mp4.py (Python standard library) matched every sample to its Matroska frame by SHA-256 and time; seven ffmpeg-made files played in headless Chrome 143 with the same picture as ffmpeg\'s own stream copy: research/mkv-to-mp4/playback-chrome.csv)', heavy: { big: 'tests/mkv-to-mp4-heavy.cjs#heavyCase' } },
  'mp3-volume-without-re-encoding': { samples: 'mp3-gain-samples.cjs', mobile: ['dev:c02-crc.mp3'], offline: ['dev:c03-mono.mp3'], early: ['dev:c02-crc.mp3'], setup: [['wait', '#mg-db'], ['fill', '#mg-db', '3']], flags: ['options-after-file'], notes: { from: ['src/mp3-gain.js#finish:return'], said: ['src/tools/mp3-volume-without-re-encoding.js#*'], quiet: { 'finish.gaps': 'the places where bytes that are not frames were found; the bytes themselves are said (skipped)', 'finish.heldFrames': 'the frames holding a value that stopped at 0 or 255; the values are said (held)', 'finish.min': 'the smallest gain, said through roomOf (how far the file can go down with none stopped)', 'finish.max': 'the largest gain, said through roomOf (how far the file can go up with none stopped)', 'finish.sumIn': 'a sum of the gains before, for reading the copy back, not a problem', 'finish.sumOut': 'a sum of the gains after, for reading the copy back, not a problem', 'finish.channels': 'the channels of the first frame; mono and stereo frames are said (mono, stereo)' } }, hostile: { seed: ['tests/hostile-seeds/mp3-volume-without-re-encoding.mjs#mp3', 'tests/hostile-seeds/mp3-volume-without-re-encoding.mjs#tagged'], read: 'src/mp3-gain.js#scanBlob', arg: 'blob', errors: 'src/mp3-gain.js#Mp3Error', open: 'hex:fffb9064', lie: 'hex:4944330300007f7f7f7f' }, indep: 'library:ffmpeg@8.1.1 (decoded peak and RMS ratios and CRC checks of the changed copies of research/mp3-volume-without-re-encoding/make_samples.sh, and the second readers research/mp3-volume-without-re-encoding/check.py and tests/mp3-gain-build.mjs readGains: tests/mp3-gain.mjs)', heavy: { big: 'tests/mp3-gain-heavy.cjs#heavyCase' } },
  'join-mp3-without-re-encoding': { samples: 'mp3-join-samples.cjs', mobile: ['dev:j01-lavc-v24.mp3', 'dev:j02-lame-v23.mp3'], offline: ['dev:c02-crc.mp3', 'dev:c04-vbr.mp3'], early: ['dev:j01-lavc-v24.mp3', 'dev:j03-lame-vbr-v1.mp3'], flags: ['options-after-file', 'one-result'], notes: { from: ['src/mp3-join.js#scanFile:return', 'src/mp3-join.js#tagFor:return'], said: ['src/tools/join-mp3-without-re-encoding.js#*', 'src/mp3-join-worker.js#*'], quiet: { 'scanFile.size': 'the file\'s size, said in the list beside its name', 'scanFile.range': 'where the audio starts and ends, for copying the frames, not a problem', 'scanFile.bytes': 'the bytes of audio frames, summed into the joined file\'s size (said)', 'scanFile.rate': 'said through the kind (kindText)', 'scanFile.version': 'said through the kind (kindText)', 'scanFile.channels': 'said through the kind (kindText)', 'scanFile.kinds': 'more than one: the file is left out as mixed (said)', 'scanFile.changeAt': 'the frame where the kind changes, said with mixed', 'scanFile.head': 'the first frame header, copied into the new Xing/Info frame', 'scanFile.info': 'the Xing/Info headers counted; those after the first are said (extraInfo)', 'scanFile.crc': 'frames with a CRC, copied as they are (no byte of an audio frame changes)', 'scanFile.reach': 'said through the seam sentence (brokenAfter)', 'scanFile.reachLast': 'said through the seam sentence (brokenAfter)', 'scanFile.sizes': 'the frame sizes, for the seek table and the read back, not a problem', 'scanFile.runs': 'the stretches of frames to copy, not a problem', 'scanFile.lame': 'the encoder delay and padding, said as the silence at each join', 'scanFile.marker': 'the file\'s own header, said as left out (mjNoteHeaders)', 'tagFor.bytes': 'the tag itself', 'tagFor.notes': 'the id3 writer\'s notes on frames it rewrote, not a problem for a copy of the first file\'s tag' } }, hostile: { seed: ['tests/hostile-seeds/join-mp3-without-re-encoding.mjs#mp3', 'tests/hostile-seeds/join-mp3-without-re-encoding.mjs#tagged'], read: 'src/mp3-join.js#scanFile', arg: 'blob', errors: 'src/mp3-join.js#Mp3Error', open: 'hex:fffb9064', lie: 'hex:4944330300007f7f7f7f' }, indep: 'library:ffmpeg@8.1.1 (ffmpeg decoded every joined file of tests/mp3-join.mjs with no message to the samples the frames and the new header say, ffprobe read its length and chapters; the second reader research/join-mp3-without-re-encoding/check.py found the audio frames byte for byte the inputs\' frames; research/join-mp3-without-re-encoding/seams.py measured the frames after a cut against the page\'s count, 28 of 28)', heavy: { big: 'tests/mp3-join-heavy.cjs#heavyCase' } },
  'unmerge-cells-and-fill': { samples: 'unmerge-samples.cjs', mobile: ['dev:basic.xlsx'], offline: ['dev:prefixed.xlsx'], early: ['dev:basic.xlsx', 'dev:formulas.xlsx'], flags: ['options-after-file'], notes: { from: ['src/unmerge-cells.js#newCounts'], said: ['src/tools/unmerge-cells-and-fill.js#*'] }, hostile: { seed: 'tests/hostile-seeds/unmerge-cells-and-fill.mjs#unmergeBook', read: 'src/unmerge-cells.js#unmergeBook', arg: 'bytes', rest: [{ mode: 'all', sheets: [0] }], open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'library:zipfile@3.12.10 (Python 3.12.10’s own zipfile wrote the made-up workbooks part by part, and a second reader in Python (zipfile, xml.etree) written from the format judged every result of the four modes against its input: no range left, each covered cell filled from its top-left cell or kept, every other cell, element and part the same, the counts the same: research/unmerge-cells-and-fill/make_samples.py, check.py; 32 of 32 results, 115 filled cells; two workbooks saved by Excel from Apache POI’s test files, bets/webtools/fixtures/public-samples/xlsx-external-links, 8 of 8)', heavy: { big: 'tests/unmerge-heavy.cjs#heavyCase' } },
  'export-excel-comments': { samples: 'export-excel-comments-samples.cjs', mobile: ['dev:mixed.xlsx'], offline: ['dev:threads-only.xlsx'], early: ['dev:mixed.xlsx', 'dev:notes-only.xlsx'], flags: ['options-after-file'], notes: { from: ['src/excel-comments-read.js#newCounts'], said: ['src/tools/export-excel-comments.js#*'] }, hostile: { seed: 'tests/hostile-seeds/export-excel-comments.mjs#commentsBook', read: 'src/excel-comments-read.js#readComments', arg: 'bytes', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'public:xlsx-comments', heavy: { big: 'tests/export-excel-comments-heavy.cjs#heavyCase' } },
  'break-links-in-excel': { samples: 'xlsx-break-samples.cjs', mobile: ['dev:b01-cells.xlsx'], offline: ['dev:b05-reported.xlsx'], early: ['dev:b03-names.xlsx'], flags: ['options-after-file'], notes: { from: ['src/xlsx-break.js#newCounts'], said: ['src/tools/break-links-in-excel.js#*', 'src/xlsx-break-words.js#*'] }, hostile: { seed: 'tests/hostile-seeds/break-links-in-excel.mjs#breakBook', read: 'src/xlsx-break.js#breakLinks', arg: 'bytes', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'library:zipfile@3.12.10 (Python 3.12.10’s own zipfile wrote the made-up workbooks part by part with what each copy must hold written down, and a second program in Python written from the format (zipfile, xml.etree) judged every copy against its original: well-formed parts, content types and relationships, every [n] in the list, each cell’s value kept, every untouched part the same bytes, the places left counted by kind: research/break-links-in-excel/make_samples.py, check.py; 29 made-up workbooks under 3 sets of choices and 22 public workbooks saved by Excel and other programs, bets/webtools/fixtures/public-samples/xlsx-break-links and xlsx-external-links; 30 of 30 wrong engines caught, research/break-links-in-excel/mutation.csv)', heavy: { big: 'tests/xlsx-break-heavy.cjs#heavyCase' } },
  'pdf-signature-check': { samples: 'pdf-sig-samples.cjs', mobile: ['dev:s01-rsa-sha256.pdf'], offline: ['dev:s15-timestamp.pdf'], early: ['dev:s11-two-signatures.pdf'], notes: { from: ['src/pdf-sig.js#checkPdf:return'], said: ['src/tools/pdf-signature-check.js#*', 'src/pdf-sig-report.js#report'], quiet: { 'checkPdf.detail': 'which limit a refusal is over (only the file size): the code says it', 'checkPdf.eofsCut': 'whether end-of-file markers past the limit were left unkept; their number is in eofs, which is said' } }, hostile: { seed: 'tests/hostile-seeds/pdf-signature-check.mjs#signedPdf', read: 'src/pdf-sig.js#checkPdf', arg: 'blob', open: '%PDF-1.7\n', deep: '/ByteRange [', lie: '%PDF-1.7\n1 0 obj\n<< /ByteRange [0 99999999 99999999 99999999] /Contents <' }, indep: 'library:openssl@3.6.2 (OpenSSL 3.6.2 signed the 23 made-up PDFs, and its cms -verify, x509, verify, ts and dgst gave the facts of each, compared with the page field by field: 166 of the 166 values OpenSSL gave the same, and 25 of 25 byte counts made by the script, research/pdf-signature-check/crosscheck.csv)', heavy: { big: 'tests/pdf-sig-heavy.cjs#heavyCase' } },
  'excel-to-markdown': { samples: 'xlsx-markdown-samples.cjs', mobile: ['dev:e05-links.xlsx'], offline: ['dev:e06-styles.xlsx'], early: ['dev:e01-characters.xlsx'], flags: ['options-after-file'], notes: { from: ['src/xlsx-markdown.js#newCounts', 'src/xlsx-markdown.js#newReadCounts'], said: ['src/tools/excel-to-markdown.js#*'], quiet: { 'newReadCounts.cells': 'the cells read: the size of the sheet, said in the line above the Markdown as rows and columns', 'newReadCounts.formulas': 'the formulas read; said as the formulas written as their saved result (newCounts.formulasIn)' } }, hostile: { seed: 'tests/hostile-seeds/excel-to-markdown.mjs#markdownBook', read: 'src/xlsx-markdown.js#readBook', arg: 'bytes', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'library:zipfile@3.12.10 (Python 3.12.10’s own zipfile wrote the made-up workbooks part by part with what each must give written down, and a second program in Python written from the GFM spec and the file format (zipfile, xml.etree, re), with its own reader of GFM tables and inline marks checked against 60 examples of the spec, read every Markdown table the page made back into cells and judged each cell’s text, bold, italic, strikethrough and link, the alignment row and the columns against the workbook: research/excel-to-markdown/make_samples.py, check.py; the links also against Extract Hyperlinks from Excel’s reader; the workbooks of fixtures/public-samples/xlsx-* (84 different files, 80 saved by Microsoft Excel by their app.xml) written sheet by sheet and judged by check.py real; mutations in research/excel-to-markdown/mutation.csv)', heavy: { big: 'tests/xlsx-markdown-heavy.cjs#heavyCase' } },
  'compare-excel-files': { samples: 'xlsx-compare-samples.cjs', mobile: ['dev:p03-rows-old.xlsx', 'dev:p03-rows-new.xlsx'], offline: ['dev:p05-sheets-old.xlsx', 'dev:p05-sheets-new.xlsx'], early: ['dev:p01-values-old.xlsx', 'dev:p01-values-new.xlsx'], flags: ['options-after-file', 'one-result'], notes: { from: ['src/xlsx-compare.js#newNotes', 'src/xlsx-compare.js#newOther'], said: ['src/xlsx-compare-sheet.js#*'] }, hostile: { seed: 'tests/hostile-seeds/compare-excel-files.mjs#compareBook', read: 'src/xlsx-compare.js#readBook', arg: 'bytes', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'library:zipfile@3.12.10 (Python 3.12.10’s own zipfile wrote the made-up pairs of workbooks part by part with each difference they must give written down, and a second program in Python (zipfile, xml.etree, re), with its own workbook reader, shared-formula spreading and formula mover, took from the page’s CSV only the rows, columns and sheets added, removed or renamed and compared every pair of cells itself: research/compare-excel-files/make_samples.py, check.py; the .xls workbooks of improve/data/2026-12-02-xls-xlsx compared with their .xlsx copies from XLS to XLSX’s writer; mutations in research/compare-excel-files/mutation.csv)', heavy: { big: 'tests/xlsx-compare-heavy.cjs#heavyCase' } },
  'extract-hyperlinks-from-excel': { samples: 'xlsx-hyperlinks-samples.cjs', mobile: ['dev:h01-web.xlsx'], offline: ['dev:h04-formulas.xlsx'], early: ['dev:h01-web.xlsx', 'dev:h05-merged.xlsx'], flags: ['options-after-file'], notes: { from: ['src/xlsx-hyperlinks.js#newCounts'], said: ['src/xlsx-hyperlinks-sheet.js#noteLines', 'src/xlsx-hyperlinks-sheet.js#overLine', 'src/xlsx-hyperlinks-sheet.js#overCharsLine', 'src/tools/extract-hyperlinks-from-excel.js#*'] }, hostile: { seed: 'tests/hostile-seeds/extract-hyperlinks-from-excel.mjs#hyperlinkBook', read: 'src/xlsx-hyperlinks.js#readHyperlinks', arg: 'bytes', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'library:zipfile@3.12.10 (Python 3.12.10’s own zipfile wrote the made-up workbooks part by part with the links each must give written down, and a second reader in Python written from the format (zipfile, xml.etree, re) gave the same links as the page, field by field: research/extract-hyperlinks-from-excel/make_samples.py, check.py; 69 workbooks saved by Excel from the XlsxWriter and Apache POI test files, fixtures/public-samples/xlsx-hyperlinks and fixtures/public-samples/xlsx-external-links, 100 links the same in both)', heavy: { big: 'tests/xlsx-hyperlinks-heavy.cjs#heavyCase' } },
  'list-data-validation-rules-in-excel': { samples: 'xlsx-validation-samples.cjs', mobile: ['dev:v01-types.xlsx'], offline: ['dev:v03-broken.xlsx'], early: ['dev:v01-types.xlsx', 'dev:v02-sources.xlsx'], flags: ['options-after-file'], notes: { from: ['src/xlsx-validation.js#newCounts'], said: ['src/xlsx-validation-sheet.js#noteLines', 'src/xlsx-validation-sheet.js#overLine', 'src/xlsx-validation-sheet.js#overCharsLine', 'src/tools/list-data-validation-rules-in-excel.js#*'] }, hostile: { seed: 'tests/hostile-seeds/list-data-validation-rules-in-excel.mjs#validationBook', read: 'src/xlsx-validation.js#readValidations', arg: 'bytes', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'library:zipfile@3.12.10 (Python 3.12.10’s own zipfile wrote the made-up workbooks part by part with the rules each must give written down, and a second reader in Python written from the format (zipfile, xml.etree, re) gave the same rules as the page, column by column: research/list-data-validation-rules-in-excel/make_samples.py, check.py; 3,073 rules of 9 made-up workbooks, and 83 rules of 30 workbooks saved by Excel and other programs from the XlsxWriter, Apache POI and ClosedXML test files, fixtures/public-samples/xlsx-data-validation, xlsx-external-links and xlsx-break-links; 42 of 42 wrong readers caught, research/list-data-validation-rules-in-excel/mutation.csv)', heavy: { big: 'tests/xlsx-validation-heavy.cjs#heavyCase' } },
  'list-conditional-formatting-rules-in-excel': { samples: 'xlsx-cfrules-samples.cjs', mobile: ['dev:c01-all.xlsx'], offline: ['dev:c02-formats.xlsx'], early: ['dev:c01-all.xlsx', 'dev:c06-names.xlsx'], flags: ['options-after-file'], notes: { from: ['src/xlsx-cfrules.js#newCounts'], said: ['src/xlsx-cfrules-sheet.js#noteLines', 'src/xlsx-cfrules-sheet.js#overLine', 'src/xlsx-cfrules-sheet.js#overCharsLine', 'src/xlsx-cfrules-sheet.js#groupLine', 'src/tools/list-conditional-formatting-rules-in-excel.js#*'] }, hostile: { seed: 'tests/hostile-seeds/list-conditional-formatting-rules-in-excel.mjs#cfBook', read: 'src/xlsx-cfrules.js#readRules', arg: 'bytes', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'library:zipfile@3.12.10 (Python 3.12.10’s own zipfile wrote the made-up workbooks part by part with the row each rule must give and the rules that are one rule written down, and a second reader in Python written from the format (zipfile, xml.etree, re), with its own test of which rules are one rule, gave the same rules and groups as the page, column by column: research/list-conditional-formatting-rules-in-excel/make_samples.py, check.py; 3,125 rules of 9 made-up workbooks, and 66 rules of 3 workbooks saved by Excel from the Apache POI test files, among 27 read in fixtures/public-samples/xlsx-conditional-formatting, fixtures/public-samples/xlsx-external-links and fixtures/public-samples/xlsx-data-validation; 59 of 59 wrong readers caught, research/list-conditional-formatting-rules-in-excel/mutation.csv)', heavy: { big: 'tests/xlsx-cfrules-heavy.cjs#heavyCase' } },
  'convert-excel-1904-date-system-to-1900': { samples: 'xlsx-date-system-samples.cjs', mobile: ['dev:d01-kinds.xlsx'], offline: ['dev:d05-charts.xlsx'], early: ['dev:d01-kinds.xlsx'], flags: ['options-after-file'], notes: { from: ['src/xlsx-date-system.js#newCounts'], said: ['src/tools/convert-excel-1904-date-system-to-1900.js#*'], quiet: { 'newCounts.chartsNoFlag': 'charts with no date1904 element of their own: the copy writes one when the workbook goes to 1904 and needs none for 1900; the charts changed are said (chartsFlagged, "{n} of {all}")' } }, hostile: { seed: 'tests/hostile-seeds/convert-excel-1904-date-system-to-1900.mjs#dateBook', read: 'src/xlsx-date-system.js#dateSystem', arg: 'bytes', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'library:zipfile@3.12.10 (Python 3.12.10’s own zipfile wrote the made-up workbooks part by part with the counts and the moved values each must give written down, and a second program in Python written from the file format (zipfile, xml.etree, re, datetime), with its own reading of number formats, judged every copy against its original: the text outside the values the same, each value the original or 1,462 more with its fraction as written, the date each moved cell shows in the 1904 system before and the 1900 system after the same, every other part the same stored bytes, the counts the same: research/convert-excel-1904-date-system-to-1900/make_samples.py, check.py; mutations in research/convert-excel-1904-date-system-to-1900/mutation.csv)', heavy: { big: 'tests/xlsx-date-system-heavy.cjs#heavyCase' } },
  'remove-hyperlinks-from-excel': { samples: 'xlsx-hyperstrip-samples.cjs', mobile: ['dev:k01-kinds.xlsx'], offline: ['dev:k02-keys.xlsx'], early: ['dev:k01-kinds.xlsx'], flags: ['options-after-file'], notes: { from: ['src/xlsx-hyperstrip.js#newCounts'], said: ['src/tools/remove-hyperlinks-from-excel.js#*'] }, hostile: { seed: 'tests/hostile-seeds/remove-hyperlinks-from-excel.mjs#hyperBook', read: 'src/xlsx-hyperstrip.js#removeHyperlinks', arg: 'bytes', open: 'hex:504b0304', lie: 'hex:504b03041400000008000000000000000000ffffffffffffffff0100000061' }, indep: 'library:zipfile@3.12.10 (Python 3.12.10’s own zipfile wrote the made-up workbooks part by part with the counts each copy must give written down, and a second program in Python written from the file format (zipfile, xml.etree, re), with its own reading of HYPERLINK calls, shared formulas and cell styles, judged every copy under five choices against its original: every part well-formed, every relationship id still found, content types matching the parts, each cell value, formula, style and attribute as the rules say, drawings the same but for their links, relationships nothing names taken out and the rest kept, every other part the same stored bytes, the counts the same; the workbooks Excel saved in fixtures/public-samples/xlsx-hyperlinks and xlsx-external-links judged the same way: research/remove-hyperlinks-from-excel/make_samples.py, check.py; mutations in research/remove-hyperlinks-from-excel/mutation.csv)', heavy: { big: 'tests/xlsx-hyperstrip-heavy.cjs#heavyCase' } },
  'zpl-viewer': { samples: 'zpl-viewer-samples.cjs', mobile: ['dev:labels-50.zpl'], offline: ['dev:s01-example.zpl'], early: ['dev:s01-example.zpl'], notes: { from: ['src/zpl-engine.js#note()'], said: ['src/tools/zpl-viewer.js#*'] }, hostile: { seed: ['tests/hostile-seeds/zpl-viewer.mjs#label', 'tests/hostile-seeds/zpl-viewer.mjs#picture'], read: 'src/zpl-engine.js#readZpl', arg: 'text', errors: 'src/zpl-engine.js#ZplError', open: '^XA', deep: '^FO', lie: '^XA^GFA,99999999,99999999,1,' }, indep: 'library:@zxing/library@0.23.0 read back 80 of 82 barcodes the engine drew (research/zpl-viewer/decode.csv); node-qrcode 1.5.4 made the same QR modules in 192 of 192 (research/zpl-viewer/qr-compare.csv)', heavy: { big: 'tests/zpl-viewer-heavy.cjs#heavyCase' } },
};
// Remove Location gives a copy only of files with a location field; its runs use the development test files of its test
// plan (generated, made-up positions). Shift Photo Dates: its generated test photos (research/shift-photo-dates/make_photos.py).
// HEIC to JPG: its generated test files (research/heic-to-jpg/make_dev.sh); the Chromium of these tests has no HEVC decoder, so the
// runs over every tool give it AVIF and WebP, which it converts (HEIC itself: heicChecks, and tests/heic-chrome.cjs in Google Chrome).
// Fix ZIP File Names: the development test ZIPs of its test plan (research/fix-zip-file-names/make-zips.py).
// Repair WAV test files: made at the start by research/repair-wav/make_cases.py (seed 1, the development set of
// improve/2026-11-30-repair-wav-prereg.md) into a temporary folder
const WAV_DIR = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tg-wav-e2e-'));
require('child_process').execFileSync('python3', [path.join(ROOT, 'research/repair-wav/make_cases.py'), '1', WAV_DIR], { stdio: 'ignore' });
// HWP Viewer: the generated test documents of research/hwp-viewer/make-files.mjs (with big.hwpx), in a temporary folder
const HWP_DIR = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tg-hwp-e2e-'));
require('child_process').execFileSync(process.execPath, [path.join(ROOT, 'research/hwp-viewer/make-files.mjs'), HWP_DIR, '--big'], { stdio: 'ignore' });
// TIFF to PDF: the generated TIFF files of research/tiff-to-pdf/make_samples.py, in a temporary folder
const TIFF_DIR = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tg-tiff-e2e-'));
require('child_process').execFileSync('python3', [path.join(ROOT, 'research/tiff-to-pdf/make_samples.py'), TIFF_DIR], { stdio: 'ignore' });
const MADE_DEV = { 'repair-wav': WAV_DIR, 'hwp-viewer': HWP_DIR, 'tiff-to-pdf': TIFF_DIR };
// each tool's 'dev:' folder relative to FIX (the samples of the other tools made here, in TOOL_TESTS order)
const DEV = Object.fromEntries(Object.entries(TOOL_TESTS).filter(([id, t]) => t.samples || t.dev || MADE_DEV[id]).map(([id, t]) => [id,
  t.dev || path.relative(FIX, MADE_DEV[id] || require(path.join(__dirname, t.samples)).samples()) + '/']));
// a file of a tool's lists: its path
const toolFile = (id, name) => { if (!name.startsWith('dev:')) return path.join(FIX, name); if (!DEV[id]) throw new Error(`TOOL_TESTS ${id}: ${name} but no samples or dev folder`); return path.join(FIX, DEV[id] + name.slice(4)); };
const toolFiles = (id, which) => { const l = TOOL_TESTS[id] && TOOL_TESTS[id][which]; if (!Array.isArray(l) || !l.length) throw new Error(`TOOL_TESTS has no ${which} files for ${id}`); return l.map((n) => toolFile(id, n)); };
const hasFlag = (id, f) => ((TOOL_TESTS[id] && TOOL_TESTS[id].flags) || []).includes(f);
// a tool's steps before Start (TOOL_TESTS setup)
const toolSetup = async (pg, id) => {
  for (const [op, sel, v] of (TOOL_TESTS[id] && TOOL_TESTS[id].setup) || []) {
    if (op === 'fill') await pg.fill(sel, v);
    else if (op === 'wait') await pg.waitForSelector(sel);
    else if (op === 'visible') await pg.waitForSelector(sel, { state: 'visible', timeout: v });
    else if (op === 'click') await pg.click(sel);
    else throw new Error(`TOOL_TESTS ${id}: unknown setup step ${op}`);
  }
};
// File pickers: Playwright turns on picker interception only when the first 'filechooser' listener is added, and it
// sends that switch without waiting for it (playwright-core 1.46 channelOwner._updateSubscription). With
// waitForEvent right before the key press, the key can reach Chromium first (read from the code, not observed): the event never
// comes (10 s timeout). Measured 2026-11-28 with the merge-pdf keyboard sequence (Space on a second page, then Enter):
// Enter timed out in 13 of 180 runs that way; with one listener added after the page had loaded, 2 of 200; with
// the listener added before the page loads, 0 of 220 (100 of them with all CPUs busy). So: one listener per page,
// added before goto and kept for the page's life; pickers are queued and taken with next().
function pickers(page, timeout = 10000) {
  const queue = [], waiting = [];
  page.on('filechooser', (c) => { const w = waiting.shift(); if (w) { clearTimeout(w.t); w.res(c); } else queue.push(c); });
  return { next: () => queue.length ? Promise.resolve(queue.shift()) : new Promise((res, rej) => { const w = { res, t: setTimeout(() => { waiting.splice(waiting.indexOf(w), 1); rej(new Error('no file picker within ' + timeout + ' ms')); }, timeout) }; waiting.push(w); }) };
}

async function fixtures(browser) {
  fs.mkdirSync(FIX, { recursive: true });
  const pg = await browser.newPage();
  const make = async (w, h, type, color) => {
    const b64 = await pg.evaluate(async ([w, h, type, color]) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const x = c.getContext('2d'); x.fillStyle = color; x.fillRect(0, 0, w, h);
      for (let i = 0; i < 400; i++) { x.fillStyle = `hsl(${i * 7 % 360},70%,50%)`; x.fillRect((i * 37) % w, (i * 53) % h, 12, 12); }
      const blob = await new Promise((r) => c.toBlob(r, type, 0.95));
      const buf = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (const v of buf) s += String.fromCharCode(v); return btoa(s);
    }, [w, h, type, color]);
    return Buffer.from(b64, 'base64');
  };
  fs.writeFileSync(path.join(FIX, 'a.jpg'), await make(800, 600, 'image/jpeg', '#336'));
  fs.writeFileSync(path.join(FIX, 'b.png'), await make(400, 900, 'image/png', '#963'));
  fs.writeFileSync(path.join(FIX, 'c.webp'), await make(640, 480, 'image/webp', '#393'));
  await pg.close();
  { // rot6.jpg: a.jpg with an EXIF orientation=6 tag inserted after SOI (displayed rotated 90° clockwise)
    const src = fs.readFileSync(path.join(FIX, 'a.jpg'));
    const tiff = Buffer.concat([Buffer.from('MM\x00\x2a', 'latin1'), Buffer.from([0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0])]);
    const app1 = Buffer.concat([Buffer.from('Exif\x00\x00', 'latin1'), tiff]);
    const len = Buffer.alloc(2); len.writeUInt16BE(app1.length + 2);
    fs.writeFileSync(path.join(FIX, 'rot6.jpg'), Buffer.concat([src.subarray(0, 2), Buffer.from([0xff, 0xe1]), len, app1, src.subarray(2)]));
  }
  { // robustness fixtures (small): cut-off files, broken EXIF, empty file, GIF/BMP
    const a = fs.readFileSync(path.join(FIX, 'a.jpg')), b = fs.readFileSync(path.join(FIX, 'b.png'));
    fs.writeFileSync(path.join(FIX, 'trunc.jpg'), a.subarray(0, a.length >> 1));
    fs.writeFileSync(path.join(FIX, 'trunc.png'), b.subarray(0, b.length >> 1));
    fs.writeFileSync(path.join(FIX, 'zero.jpg'), Buffer.alloc(0));
    // EXIF block whose IFD offset points far past the end of the file (browsers still show the image)
    const app1 = Buffer.concat([Buffer.from('Exif\x00\x00MM\x00\x2a', 'latin1'), Buffer.from([0x7f, 0xff, 0xff, 0xf0])]);
    const len = Buffer.alloc(2); len.writeUInt16BE(app1.length + 2);
    fs.writeFileSync(path.join(FIX, 'bad-exif.jpg'), Buffer.concat([a.subarray(0, 2), Buffer.from([0xff, 0xe1]), len, app1, a.subarray(2)]));
    fs.writeFileSync(path.join(FIX, 'tiny.gif'), Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64')); // 1x1 GIF
    { // anim.gif: 1x1, two frames (each: graphic control extension + image descriptor + LZW data)
      const frame = Buffer.from([0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00]);
      fs.writeFileSync(path.join(FIX, 'anim.gif'), Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff]), frame, frame, Buffer.from([0x3b])]));
    }
    const W = 64, H = 48, row = W * 3, pix = Buffer.alloc(row * H); // 24-bit BMP, bottom-up, blue left / red right
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) pix.set(x < W / 2 ? [200, 60, 20] : [20, 40, 220], y * row + x * 3);
    const bh = Buffer.alloc(54); bh.write('BM'); bh.writeUInt32LE(54 + pix.length, 2); bh.writeUInt32LE(54, 10); bh.writeUInt32LE(40, 14);
    bh.writeInt32LE(W, 18); bh.writeInt32LE(H, 22); bh.writeUInt16LE(1, 26); bh.writeUInt16LE(24, 28); bh.writeUInt32LE(pix.length, 34);
    fs.writeFileSync(path.join(FIX, 'pic.bmp'), Buffer.concat([bh, pix]));
  }
  const { PDFDocument, StandardFonts } = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
  const mk = async (n, label) => {
    const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
    for (let i = 1; i <= n; i++) d.addPage([400, 500]).drawText(`${label} page ${i}`, { x: 40, y: 400, size: 24, font: f });
    return Buffer.from(await d.save());
  };
  fs.writeFileSync(path.join(FIX, 'three.pdf'), await mk(3, 'Three'));
  fs.writeFileSync(path.join(FIX, 'two.pdf'), await mk(2, 'Two'));
  // Merge PDF's list (pictures, dragging): ml-01 ... ml-20, with 1 + (k mod 3) pages whose text is "ML<k> page <i>"
  for (let k = 1; k <= 20; k++) fs.writeFileSync(path.join(FIX, `ml-${String(k).padStart(2, '0')}.pdf`), await mk(1 + (k % 3), 'ML' + String(k).padStart(2, '0')));
  { // ml-big.pdf: one page that is one uncompressed 3500 x 3500 picture (36.75 MB), over Merge PDF's 32 MB worker restart size
    const L = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
    const d = await L.PDFDocument.create(), W = 3500;
    const ref = d.context.register(d.context.stream(require('crypto').randomBytes(W * W * 3), { Type: 'XObject', Subtype: 'Image', Width: W, Height: W, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }));
    const p = d.addPage([500, 500]); p.node.setXObject(L.PDFName.of('Im0'), ref);
    p.pushOperators(L.pushGraphicsState(), L.concatTransformationMatrix(500, 0, 0, 500, 0, 0), L.drawObject('Im0'), L.popGraphicsState());
    fs.writeFileSync(path.join(FIX, 'ml-big.pdf'), await d.save());
  }
  fs.copyFileSync(path.join(FIX, 'two.pdf'), path.join(FIX, 'two-pdf.txt')); // a real PDF with a .txt name
  { // Unlock PDF's run in the loops over every tool: three.pdf with the open password open-me, nothing restricted (AES-256)
    const C = await import(path.join(ROOT, 'node_modules/@cantoo/pdf-lib/dist/pdf-lib.esm.min.js'));
    const d = await C.PDFDocument.load(fs.readFileSync(path.join(FIX, 'three.pdf')));
    d.encrypt({ userPassword: 'open-me', ownerPassword: 'owner-pw', permissions: { printing: 'highResolution', modifying: true, copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true } });
    fs.writeFileSync(path.join(FIX, 'pw-open.pdf'), Buffer.from(await d.save()));
  }
  { // "encrypted" PDF: a plain file whose trailer names an /Encrypt dictionary (pdf-lib and viewers treat it as encrypted)
    const d = await PDFDocument.create(); d.addPage([200, 200]);
    const txt = Buffer.from(await d.save({ useObjectStreams: false })).toString('latin1');
    assert.ok(/trailer\s*<</.test(txt));
    fs.writeFileSync(path.join(FIX, 'enc.pdf'), Buffer.from(txt.replace(/trailer\s*<</, 'trailer\n<<\n/Encrypt << /Filter /Standard /V 1 /R 2 /O <00> /U <00> /P -4 >>'), 'latin1'));
  }
  { // cjk-nofont.pdf: Times-Roman and a Japanese CID font, neither embedded; the CID font uses the predefined
    // UniJIS-UCS2-H CMap, which PDF.js has to download from /vendor/pdfjs/cmaps/ (pdffonts: emb = no)
    const content = 'BT /F1 20 Tf 20 150 Td (Times text) Tj ET BT /F2 24 Tf 20 80 Td <65E5672C8A9E> Tj ET';
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>',
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>',
      '<< /Type /Font /Subtype /Type0 /BaseFont /KozMinPr6N-Regular /Encoding /UniJIS-UCS2-H /DescendantFonts [7 0 R] >>',
      '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /KozMinPr6N-Regular /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor 8 0 R >>',
      '<< /Type /FontDescriptor /FontName /KozMinPr6N-Regular /Flags 6 /FontBBox [-437 -340 1147 1317] /ItalicAngle 0 /Ascent 1317 /Descent -349 /CapHeight 742 /StemV 80 >>'];
    let out = '%PDF-1.7\n'; const offs = [];
    objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const x = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
    fs.writeFileSync(path.join(FIX, 'cjk-nofont.pdf'), Buffer.from(out, 'latin1'));
  }
  { const d = await PDFDocument.create(); d.addPage([14400, 14400]); fs.writeFileSync(path.join(FIX, 'poster.pdf'), Buffer.from(await d.save())); } // 200 x 200 inch page
  // broken PDFs (Split PDF once said only "Something unexpected happened."): a "%PDF-" header
  // followed by text (pdf-lib loads it and fails later reading the page tree), and the first half of a real PDF
  fs.writeFileSync(path.join(FIX, 'corrupt.pdf'), Buffer.from('%PDF-1.4 garbage not a real pdf\n', 'latin1'));
  { const t = fs.readFileSync(path.join(FIX, 'three.pdf')); fs.writeFileSync(path.join(FIX, 'half.pdf'), t.subarray(0, t.length >> 1)); }
  { const d = await PDFDocument.create(); fs.writeFileSync(path.join(FIX, 'nopages.pdf'), Buffer.from(await d.save({ addDefaultPage: false }))); } // valid file, 0 pages
  { // Organize PDF Pages: sizes.pdf has 6 pages told apart by width (300, 310, … 350 pt) and a title;
    // rot.pdf has pages whose own /Rotate is 90, -90, 45 and 450, and a fifth that inherits 180 from the page tree;
    // many.pdf has 520 small blank pages (previews drawn only near the screen, a note about long files)
    const { PDFName, PDFNumber } = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
    const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica); d.setTitle('Sizes test');
    for (let i = 0; i < 6; i++) d.addPage([300 + i * 10, 400]).drawText(`Page ${i + 1}`, { x: 30, y: 340, size: 40, font: f });
    fs.writeFileSync(path.join(FIX, 'sizes.pdf'), Buffer.from(await d.save()));
    const r = await PDFDocument.create(); r.catalog.Pages().set(PDFName.of('Rotate'), PDFNumber.of(180));
    for (const [i, v] of [90, -90, 45, 450, null].entries()) { const pg = r.addPage([300 + i * 10, 400]); pg.drawText(`R${i + 1}`, { x: 30, y: 340, size: 40, font: await r.embedFont(StandardFonts.Helvetica) }); if (v !== null) pg.node.set(PDFName.of('Rotate'), PDFNumber.of(v)); }
    fs.writeFileSync(path.join(FIX, 'rot.pdf'), Buffer.from(await r.save()));
    { // links.pdf: 4 pages (widths 300..330); page 1 has a /Dest link to page 3 and a /A GoTo link to page 4
      const L = await PDFDocument.create(); const ps = [0, 1, 2, 3].map((i) => L.addPage([300 + i * 10, 400]));
      const a1 = L.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 100, 50], Border: [0, 0, 0], Dest: [ps[2].ref, PDFName.of('Fit')] });
      const a2 = L.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 60, 100, 100], Border: [0, 0, 0], A: { S: 'GoTo', D: [ps[3].ref, PDFName.of('Fit')] } });
      ps[0].node.set(PDFName.of('Annots'), L.context.obj([L.context.register(a1), L.context.register(a2)]));
      fs.writeFileSync(path.join(FIX, 'links.pdf'), Buffer.from(await L.save()));
    }
    { // six ways a page can point at another page: each file has 4 pages whose text is
      // "Secret page N", and page 3 is the one left out / not extracted. pdf-lib alone copies page 3 as a hidden page.
      const { PDFString } = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
      const mkRefs = async (name, fn) => {
        const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
        const pg = [0, 1, 2, 3].map((i) => { const p = d.addPage([300 + i * 10, 400]); p.drawText(`Secret page ${i + 1}`, { x: 30, y: 300, size: 24, font: f }); return p; });
        const ctx = d.context;
        const annot = (p, o) => { const r = ctx.register(ctx.obj({ Type: 'Annot', Rect: [10, 10, 100, 50], Border: [0, 0, 0], ...o })); const an = p.node.Annots(); if (an) an.push(r); else p.node.set(PDFName.of('Annots'), ctx.obj([r])); return r; };
        fn(d, pg, ctx, annot);
        fs.writeFileSync(path.join(FIX, `refs-${name}.pdf`), Buffer.from(await d.save({ useObjectStreams: false })));
      };
      await mkRefs('own-p', (d, pg, ctx, annot) => pg.forEach((p) => annot(p, { Subtype: 'Link', P: p.ref, A: { S: 'URI', URI: PDFString.of('https://example.com/') } })));
      await mkRefs('field', (d, pg, ctx) => { const field = ctx.nextRef(); const w = [0, 2].map((i) => { const r = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [10, 10, 120, 30], Parent: field, P: pg[i].ref })); pg[i].node.set(PDFName.of('Annots'), ctx.obj([r])); return r; });
        ctx.assign(field, ctx.obj({ T: PDFString.of('name'), FT: 'Tx', Kids: w })); d.catalog.set(PDFName.of('AcroForm'), ctx.obj({ Fields: [field] })); });
      await mkRefs('reply', (d, pg, ctx, annot) => { const note = annot(pg[2], { Subtype: 'Text', Contents: PDFString.of('Note on page 3'), P: pg[2].ref }); annot(pg[0], { Subtype: 'Text', Contents: PDFString.of('Reply'), IRT: note, RT: 'R', P: pg[0].ref }); });
      await mkRefs('next', (d, pg, ctx, annot) => annot(pg[0], { Subtype: 'Link', A: { S: 'URI', URI: PDFString.of('https://example.com/'), Next: { S: 'GoTo', D: [pg[2].ref, PDFName.of('Fit')] } } }));
      await mkRefs('beads', (d, pg, ctx) => { const b1 = ctx.nextRef(), b2 = ctx.nextRef(), th = ctx.nextRef();
        ctx.assign(b1, ctx.obj({ Type: 'Bead', T: th, N: b2, V: b2, P: pg[0].ref, R: [0, 0, 100, 100] })); ctx.assign(b2, ctx.obj({ Type: 'Bead', T: th, N: b1, V: b1, P: pg[2].ref, R: [0, 0, 100, 100] }));
        ctx.assign(th, ctx.obj({ Type: 'Thread', F: b1 })); pg[0].node.set(PDFName.of('B'), ctx.obj([b1])); pg[2].node.set(PDFName.of('B'), ctx.obj([b2])); d.catalog.set(PDFName.of('Threads'), ctx.obj([th])); });
      await mkRefs('named', (d, pg, ctx, annot) => { // named destinations, as Word and LaTeX tables of contents write them
        d.catalog.set(PDFName.of('Names'), ctx.obj({ Dests: ctx.register(ctx.obj({ Names: [PDFString.of('sec2'), ctx.obj([pg[1].ref, PDFName.of('Fit')]), PDFString.of('sec3'), ctx.obj({ D: [pg[2].ref, PDFName.of('Fit')] }), PDFString.of('sec4'), ctx.obj([pg[3].ref, PDFName.of('Fit')])] })) }));
        annot(pg[0], { Subtype: 'Link', Dest: PDFString.of('sec2') }); annot(pg[0], { Subtype: 'Link', A: { S: 'GoTo', D: PDFString.of('sec3') } }); annot(pg[0], { Subtype: 'Link', A: { S: 'GoTo', D: PDFString.of('sec4') } }); });
    }
    { // annotations of a left-out page that a kept page points at without /P (for example a reply's /IRT to a note
      // on page 3, which must not leave the note's text in the file): leftout-<case>.pdf, built by tests/pdf-pages-leftout.mjs
      const PL = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
      const LO = await import(path.join(__dirname, 'pdf-pages-leftout.mjs'));
      for (const name of Object.keys(LO.CASES)) fs.writeFileSync(path.join(FIX, `leftout-${name}.pdf`), Buffer.from(await LO.makeCase(PL, name)));
      // Page size option of Organize PDF Pages: 8 pages of mixed sizes, turns, crop box, UserUnit, a link, a field, bookmarks
      fs.writeFileSync(path.join(FIX, 'pagesize-mixed.pdf'), Buffer.from(await (await import(path.join(__dirname, 'page-size.mjs'))).makeMixed(PL)));
      // 3 pages with content and annotations outside the crop box (tests/page-size.mjs makeOutside)
      // a 3000 pt tall page between an A4 and a US Letter page, with a link, a note, a bookmark (tests/long-page.mjs makeLong)
      fs.writeFileSync(path.join(FIX, 'long.pdf'), Buffer.from(await (await import(path.join(__dirname, 'long-page.mjs'))).makeLong(PL)));
      // long pages 1,440 pt wide (split) and 4,200 pt wide (refused for its width, not its length; fact check 2026-11-30)
      fs.writeFileSync(path.join(FIX, 'long-wide.pdf'), Buffer.from(await (await import(path.join(__dirname, 'long-page.mjs'))).makeLong(PL, { width: 1440, height: 4320 })));
      fs.writeFileSync(path.join(FIX, 'long-wider.pdf'), Buffer.from(await (await import(path.join(__dirname, 'long-page.mjs'))).makeLong(PL, { width: 4200, height: 12600 })));
      fs.writeFileSync(path.join(FIX, 'pagesize-outside.pdf'), Buffer.from(await (await import(path.join(__dirname, 'page-size.mjs'))).makeOutside(PL)));
    }
    { // signed.pdf: a form whose /SigFlags says the file has signatures (Watermark PDF warns that a change breaks them)
      const sd = await PDFDocument.create(); const f = await sd.embedFont(StandardFonts.Helvetica); sd.addPage([300, 300]).drawText('Signed text', { x: 20, y: 200, size: 20, font: f });
      sd.catalog.set(PDFName.of('AcroForm'), sd.context.obj({ Fields: [], SigFlags: 3 }));
      fs.writeFileSync(path.join(FIX, 'signed.pdf'), Buffer.from(await sd.save()));
    }
    const m = await PDFDocument.create(); for (let i = 0; i < 520; i++) m.addPage([200, 260]);
    fs.writeFileSync(path.join(FIX, 'many.pdf'), Buffer.from(await m.save()));
  }
  { // uneven.pdf: a tiny blank first page, then two large busy pages, so PDF to Images passes its first-page memory
    // estimate and reaches a (lowered) budget on page 2: the "stopped part way" path
    const { rgb } = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
    const d = await PDFDocument.create(); d.addPage([100, 100]);
    for (let k = 0; k < 2; k++) { const pg = d.addPage([800, 1000]); for (let i = 0; i < 2500; i++) pg.drawRectangle({ x: (i * 37) % 790, y: (i * 53) % 990, width: 9, height: 9, color: rgb(((i * 7) % 255) / 255, ((i * 13) % 255) / 255, ((i * 29) % 255) / 255) }); }
    fs.writeFileSync(path.join(FIX, 'uneven.pdf'), Buffer.from(await d.save()));
  }
  { // Compress PDF (pre-registered set, improve/2026-11-28-compress-pdf-prereg.md §3-2): a drawn "photo" (gradients,
    // shapes, fine noise) as JPEG and as PNG, text only, an already small JPEG, a page left behind by an earlier edit,
    // a CMYK picture stored without compression
    const L = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
    const { StandardFonts, PDFName, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } = L;
    const pg = await browser.newPage();
    const photo = (w, h, type, q) => pg.evaluate(async ([w, h, type, q]) => {
      let s = 42; const r = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
      const c = new OffscreenCanvas(w, h), x = c.getContext('2d');
      const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, '#2a5d8f'); g.addColorStop(0.5, '#e8c27a'); g.addColorStop(1, '#3d6b35'); x.fillStyle = g; x.fillRect(0, 0, w, h);
      for (let i = 0; i < 60; i++) { const rg = x.createRadialGradient(r() * w, r() * h, 0, r() * w, r() * h, 40 + r() * w / 5); rg.addColorStop(0, `hsla(${r() * 360},60%,60%,0.7)`); rg.addColorStop(1, 'hsla(0,0%,50%,0)'); x.fillStyle = rg; x.fillRect(0, 0, w, h); }
      const img = x.getImageData(0, 0, w, h), d = img.data; for (let i = 0; i < d.length; i += 4) { const n = (r() - 0.5) * 6; d[i] += n; d[i + 1] += n; d[i + 2] += n; } x.putImageData(img, 0, 0);
      const u = new Uint8Array(await (await c.convertToBlob({ type, quality: q })).arrayBuffer()); let t = ''; for (let i = 0; i < u.length; i += 0x8000) t += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(t);
    }, [w, h, type, q]).then((b) => new Uint8Array(Buffer.from(b, 'base64'))); // own ArrayBuffer: pdf-lib's JPEG reader ignores byteOffset (a small pooled Buffer gave "SOI not found")
    const doc = async (fill) => { const d = await PDFDocument.create(); await fill(d); return Buffer.from(await d.save()); };
    const big = await photo(2400, 1800, 'image/jpeg', 0.95);
    fs.writeFileSync(path.join(FIX, 'cp-photo.pdf'), await doc(async (d) => { for (let i = 0; i < 2; i++) { const im = await d.embedJpg(big); d.addPage([612, 792]).drawImage(im, { x: 36, y: 216, width: 540, height: 405 }); } }));
    fs.writeFileSync(path.join(FIX, 'cp-png.pdf'), await doc(async (d) => { const im = await d.embedPng(await photo(2400, 1800, 'image/png')); d.addPage([612, 792]).drawImage(im, { x: 36, y: 216, width: 540, height: 405 }); }));
    fs.writeFileSync(path.join(FIX, 'cp-small.pdf'), await doc(async (d) => { const im = await d.embedJpg(await photo(600, 450, 'image/jpeg', 0.4)); d.addPage([612, 792]).drawImage(im, { x: 36, y: 216, width: 540, height: 405 }); }));
    fs.writeFileSync(path.join(FIX, 'cp-text.pdf'), await doc(async (d) => { const f = await d.embedFont(StandardFonts.Helvetica); for (let k = 0; k < 5; k++) { const p = d.addPage([612, 792]); for (let y = 740; y > 60; y -= 16) p.drawText(`Page ${k + 1}, line ${y}: plain text that is already stored compactly in the file.`, { x: 60, y, size: 10, font: f }); } }));
    fs.writeFileSync(path.join(FIX, 'cp-orphan.pdf'), await doc(async (d) => { const f = await d.embedFont(StandardFonts.Helvetica); for (let k = 1; k <= 3; k++) d.addPage([300, 300]).drawText('Secret page ' + k, { x: 20, y: 150, size: 18, font: f }); d.removePage(1); }));
    fs.writeFileSync(path.join(FIX, 'cp-cmyk.pdf'), await doc(async (d) => {
      const w = 200, h = 150, px = new Uint8Array(w * h * 4); for (let i = 0; i < w * h; i++) { px[i * 4] = (i % w) & 255; px[i * 4 + 1] = (i / w) & 255; px[i * 4 + 2] = 80; px[i * 4 + 3] = 20; }
      const ref = d.context.register(d.context.stream(px, { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceCMYK', BitsPerComponent: 8 }));
      const p = d.addPage([612, 792]); p.node.setXObject(PDFName.of('Im1'), ref);
      p.pushOperators(pushGraphicsState(), concatTransformationMatrix(400, 0, 0, 300, 100, 300), drawObject('Im1'), popGraphicsState()); }));
    fs.writeFileSync(path.join(FIX, 'cp-zero.pdf'), Buffer.alloc(0));
    fs.writeFileSync(path.join(FIX, 'cp-signed.pdf'), await doc(async (d) => { // a signature field with a value (not a real signature)
      const im = await d.embedJpg(big); d.addPage([612, 792]).drawImage(im, { x: 36, y: 216, width: 540, height: 405 });
      const sig = d.context.register(d.context.obj({ FT: 'Sig', T: L.PDFString.of('Signature1'), V: d.context.obj({ Type: 'Sig', Filter: 'Adobe.PPKLite' }) }));
      d.catalog.set(PDFName.of('AcroForm'), d.context.obj({ Fields: [sig], SigFlags: 3 })); }));
    // v2 (improve/2026-11-28-compress-pdf-prereg-v2.md): a picture drawn through a form XObject inside nested
    // q / cm, after a string and an inline image whose bytes look like drawing operators: drawn 4 x 3 in,
    // so 2400 px = 600 ppi. And a grey "scan" page (1200 x 1500 px drawn 4 x 5 in = 300 ppi, text strokes and grain).
    fs.writeFileSync(path.join(FIX, 'cp-drawn.pdf'), await doc(async (d) => {
      const im = await d.embedJpg(big), f = await d.embedFont(StandardFonts.Helvetica);
      const form = d.context.register(d.context.flateStream('q 1 0 0 1 0 0 cm 144 0 0 108 10 20 cm /Im1 Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 612, 792], Resources: { XObject: { Im1: im.ref } } }));
      const p = d.addPage([612, 792]); p.node.setXObject(PDFName.of('Fm1'), form);
      p.drawText('Label', { x: 40, y: 740, size: 12, font: f }); // the page's own content stream, then ours after it
      // read wrongly, the string or the inline image data would scale the drawing 9 times (to 36 in: 67 ppi, no downscale)
      const raw = Buffer.from('/Span << /ActualText (a \\) 9 0 0 9 0 0 cm /Fm1 Do \\( b) >> BDC EMC\nBI /W 15 /H 1 /CS /G /BPC 8 ID 9 0 0 9 0 0 cm  EI\nq 2 0 0 2 0 0 cm /Fm1 Do Q\n', 'latin1');
      const cs = d.context.register(d.context.flateStream(raw));
      const c0 = p.node.get(PDFName.of('Contents')); p.node.set(PDFName.of('Contents'), d.context.obj([...(c0 instanceof L.PDFArray ? c0.asArray() : [c0]), cs]));
    }));
    const scan = await pg.evaluate(async () => {
      let s = 7; const r = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
      const c = new OffscreenCanvas(1200, 1500), x = c.getContext('2d'); x.fillStyle = '#efefea'; x.fillRect(0, 0, 1200, 1500); x.fillStyle = '#1b1b1b';
      for (let y = 120; y < 1400; y += 46) { x.font = '30px serif'; x.fillText('Invoice 4471 total amount due payment received thank you'.slice(0, 20 + (y % 37)), 90, y); }
      const img = x.getImageData(0, 0, 1200, 1500), dd = img.data; for (let i = 0; i < dd.length; i += 4) { const n = (r() - 0.5) * 10; dd[i] += n; dd[i + 1] = dd[i]; dd[i + 2] = dd[i]; } x.putImageData(img, 0, 0);
      const u = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 })).arrayBuffer()); let t = ''; for (let i = 0; i < u.length; i += 0x8000) t += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(t);
    }).then((b) => new Uint8Array(Buffer.from(b, 'base64')));
    // two different pictures (2400 and 1600 px wide), for the fault cases: a fault is injected for the 2400 px one only
    const mid = await photo(1600, 1200, 'image/jpeg', 0.95);
    fs.writeFileSync(path.join(FIX, 'cp-two.pdf'), await doc(async (d) => { for (const b of [big, mid]) { const im = await d.embedJpg(b); d.addPage([612, 792]).drawImage(im, { x: 36, y: 216, width: 540, height: 405 }); } }));
    // forms F0..F7 each drawing the next one 10 times, F8 drawing the picture: 10^8 drawings if followed to the end
    fs.writeFileSync(path.join(FIX, 'cp-bomb.pdf'), await doc(async (d) => {
      const im = await d.embedJpg(big); let inner = im.ref, name = 'Im1';
      for (let k = 8; k >= 0; k--) {
        const body = k === 8 ? `q 540 0 0 405 36 216 cm /${name} Do Q` : Array.from({ length: 10 }, () => `/${name} Do`).join(' ');
        inner = d.context.register(d.context.flateStream(body, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 612, 792], Resources: { XObject: { [name]: inner } } }));
        name = 'F' + k;
      }
      const p = d.addPage([612, 792]); p.node.setXObject(PDFName.of('F0'), inner);
      p.node.set(PDFName.of('Contents'), d.context.register(d.context.flateStream('/F0 Do')));
    }));
    fs.writeFileSync(path.join(FIX, 'cp-scan.pdf'), await doc(async (d) => { const im = await d.embedJpg(scan); d.addPage([288, 360]).drawImage(im, { x: 0, y: 0, width: 288, height: 360 }); }));
    // level order on more kinds (live site 2026-11-30: a textured 480 ppi photo came back unchanged at Smaller file and
    // Balanced, its page view at 120-165 dpi below their floor, while Better quality made it 65.7% smaller): textured photos,
    // and a mixed file (text page, textured photo, grey scan, small photo); drawn here, no outside pictures
    const texture = (spec) => pg.evaluate(async ([kind, w, h, seed, q]) => {
      let s = seed; const r = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
      const c = new OffscreenCanvas(w, h), x = c.getContext('2d');
      if (kind === 'rough') {
        // noise at several scales, each drawn small and stretched (smooth blobs), shapes on top, then fine sensor noise
        x.fillStyle = '#808080'; x.fillRect(0, 0, w, h);
        for (const [o, a] of [[240, 0.5], [80, 0.4], [24, 0.4], [8, 0.6]]) {
          const sw = Math.max(2, Math.round(w / o)), sh = Math.max(2, Math.round(h / o)), t = new OffscreenCanvas(sw, sh), tx = t.getContext('2d'), id = tx.createImageData(sw, sh);
          for (let i = 0; i < id.data.length; i += 4) { id.data[i] = r() * 255; id.data[i + 1] = r() * 255; id.data[i + 2] = r() * 255; id.data[i + 3] = 255; }
          tx.putImageData(id, 0, 0); x.globalAlpha = a; x.imageSmoothingQuality = 'high'; x.drawImage(t, 0, 0, w, h);
        }
        x.globalAlpha = 1;
        for (let i = 0; i < 14; i++) { const z = w / 12 + r() * w / 6; x.fillStyle = `rgb(${r() * 255},${r() * 255},${r() * 255})`; if (r() < 0.5) { x.beginPath(); x.ellipse(r() * w, r() * h, z / 2, z / 4, 0, 0, 7); x.fill(); } else x.fillRect(r() * w, r() * h, z, z / 2); }
        const img = x.getImageData(0, 0, w, h), d = img.data; for (let i = 0; i < d.length; i += 4) { const n = (r() + r() + r() - 1.5) * 7; d[i] += n; d[i + 1] += n; d[i + 2] += n; } x.putImageData(img, 0, 0);
      } else { // grey scan: lines of dark word boxes on paper with noise
        x.fillStyle = '#eeeeee'; x.fillRect(0, 0, w, h);
        for (let y = w * 0.09; y < h - w * 0.09; y += w * 0.03) for (let xx = w * 0.08; xx < w * 0.84;) { const ww = w * (0.03 + r() * 0.07); const v = 20 + r() * 50; x.fillStyle = `rgb(${v},${v},${v})`; x.fillRect(xx, y, ww, w * 0.014); xx += ww + w * 0.016; }
        const img = x.getImageData(0, 0, w, h), d = img.data; for (let i = 0; i < d.length; i += 4) { const n = (r() + r() + r() - 1.5) * 10; d[i] += n; d[i + 1] = d[i]; d[i + 2] = d[i]; } x.putImageData(img, 0, 0);
      }
      const u = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: q })).arrayBuffer()); let t = ''; for (let i = 0; i < u.length; i += 0x8000) t += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(t);
    }, spec).then((b) => new Uint8Array(Buffer.from(b, 'base64')));
    const rough1 = await texture(['rough', 3000, 2000, 101, 0.93]), rough2 = await texture(['rough', 3000, 2000, 102, 0.93]);
    const paper = await texture(['scan', 2480, 3508, 201, 0.88]), smallRough = await texture(['rough', 1200, 800, 301, 0.45]);
    fs.writeFileSync(path.join(FIX, 'cp-rough.pdf'), await doc(async (d) => { for (const b of [rough1, rough2]) d.addPage([612, 792]).drawImage(await d.embedJpg(b), { x: 81, y: 250, width: 450, height: 300 }); }));
    fs.writeFileSync(path.join(FIX, 'cp-mixed.pdf'), await doc(async (d) => {
      const f = await d.embedFont(StandardFonts.Helvetica);
      const t = d.addPage([612, 792]); for (let k = 0; k < 20; k++) t.drawText(`Line ${k}: the quick brown fox jumps over the lazy dog`, { x: 40, y: 740 - k * 18, size: 11, font: f });
      d.addPage([612, 792]).drawImage(await d.embedJpg(rough1), { x: 81, y: 250, width: 450, height: 300 });
      d.addPage([612, 792]).drawImage(await d.embedJpg(paper), { x: 0, y: 0, width: 612, height: 792 });
      d.addPage([612, 792]).drawImage(await d.embedJpg(smallRough), { x: 156, y: 300, width: 300, height: 200 });
    }));
    // a page at the largest PDF size (14400 pt = 200 in): a small picture stretched over all of it (368 million screen
    // pixels at 96 dpi: too large to check, left as it was) and a photo drawn at a usual size on the same page (checked)
    const small = await photo(300, 300, 'image/jpeg', 0.5);
    fs.writeFileSync(path.join(FIX, 'cp-giant.pdf'), await doc(async (d) => { const p = d.addPage([14400, 14400]); p.drawImage(await d.embedJpg(small), { x: 0, y: 0, width: 14400, height: 14400 }); p.drawImage(await d.embedJpg(big), { x: 36, y: 216, width: 540, height: 405 }); }));
    // v3 page check: pictures stored as uncompressed-then-Flate pixels (so the test can read them without a JPEG
    // decoder) drawn on turned pages, mirrored, turned a quarter, much larger than their pixels, larger in one
    // direction only, on a page whose media box does not start at 0, with numbers that have many decimals; and one
    // picture drawn at 30 degrees (not modelled: left as it is)
    fs.writeFileSync(path.join(FIX, 'cp-turned.pdf'), await doc(async (d) => {
      let sd = 99; const r = () => { sd = (sd * 1103515245 + 12345) & 0x7fffffff; return sd / 0x7fffffff; };
      const pic = (w, h, grey) => {
        const n = grey ? 1 : 3, px = new Uint8Array(w * h * n);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < n; c++) {
          const v = 128 + 90 * Math.sin((x * (c + 1)) / 7 + y / 11) * Math.cos(y / (5 + c)) + (((x >> 4) + (y >> 4)) & 1 ? 20 : -20) + (r() - 0.5) * 8;
          px[(y * w + x) * n + c] = Math.max(0, Math.min(255, Math.round(v)));
        }
        return d.context.register(d.context.flateStream(px, { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: grey ? 'DeviceGray' : 'DeviceRGB', BitsPerComponent: 8 }));
      };
      const A = pic(900, 600), B = pic(700, 500, true), S = pic(20, 15), Tt = pic(400, 10), E = pic(300, 200);
      const page = (box, rotate, ops, xo) => {
        const p = d.addPage([box[2] - box[0], box[3] - box[1]]);
        p.node.set(PDFName.of('MediaBox'), d.context.obj(box)); if (rotate) p.node.set(PDFName.of('Rotate'), d.context.obj(rotate));
        for (const [k, v] of Object.entries(xo)) p.node.setXObject(PDFName.of(k), v);
        p.node.set(PDFName.of('Contents'), d.context.register(d.context.flateStream(ops)));
      };
      page([0, 0, 600.2, 400.3], 90, 'q 300.45 0 0 200.123456789 37.77 81.1 cm /A Do Q', { A });
      page([0, 0, 612, 792], 0, 'q -250.5 0 0 180.25 300.3 500.7 cm /A Do Q q 200 0 0 -150 50 300 cm /B Do Q', { A, B });
      page([0, 0, 595.28, 841.89], 270, 'q 1 0 0 1 0.3333333 0.6666667 cm 0 210.5 -300.25 0 400.4 100.2 cm /A Do Q', { A });
      page([50, 60, 662, 852], 180, 'q 200 0 0 150 100 200 cm /S Do Q q 100 0 0 300 400 400 cm /T Do Q', { S, T: Tt });
      page([0, 0, 612, 792], 0, 'q 173.2 100 -100 173.2 250 200 cm /E Do Q', { E });
    }));
    await pg.close();
  }
}

(async () => {
  // a part run (E2E_SCOPE=only:…, tests/scope.mjs partPlan): unknown names are refused before anything starts
  const PART = /^only:/.test(process.env.E2E_SCOPE || '') ? await import(path.join(__dirname, 'scope.mjs')) : null;
  const server = await serve(DIST, 0, { keepAlive: false }); // no idle sockets: the sync builds below block this process's server (tests/serve.cjs)
  const base = `http://127.0.0.1:${server.address().port}`;
  { // a failed fetch says only "fetch failed": add the address and the low-level cause (code, message) to the message
    const raw = globalThis.fetch;
    globalThis.fetch = async (u, o) => {
      try { return await raw(u, o); } catch (e) {
        const c = e.cause || {};
        e.message += ` (${(o && o.method) || 'GET'} ${u}; cause ${c.code || c.name || '?'}: ${c.message || ''}; ${new Date().toISOString()})`;
        throw e;
      }
    };
  }
  const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
  const { PDFDocument } = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
  const { MEASURED, TOOLS, RESULTS } = await import(path.join(ROOT, 'tools.mjs')); // page-weight figures live in one place; RESULTS: what each tool gives back
  const results = [];
  const external = [], errors = [];
  let copyPagesWatched = 0;
  let pageDebts = null, adModeDeadEnds = null; // page checklist: debts listed in the summary; item 13 from the site-builds section

  // Run-time copy of the source check: pdf-lib is served through a wrapper module that records every copyPages call
  // whose stack has no frame from pdf-pages.js. Catches calls the text search cannot see (copyPages taken through a
  // variable, a computed name, a helper in another module).
  const PDF_LIB_WRAP = (real) => String.raw`export * from ${JSON.stringify(real)}; import { PDFDocument } from ${JSON.stringify(real)};
const orig = PDFDocument.prototype.copyPages;
PDFDocument.prototype.copyPages = function (...a) {
  const st = String(new Error().stack); globalThis.__cpCalls = (globalThis.__cpCalls || 0) + 1;
  if (!/\/pdf-pages(\.[0-9a-f]+\.h)?\.js/.test(st)) (globalThis.__cpOutside ||= []).push(st.split('\n').slice(1, 4).join(' | '));
  return orig.apply(this, a);
};`;
  // Tools that copy pages: a run of these must show at least one watched call, otherwise the watch itself is idle
  // (wrapper not served, a hashed name the route does not match) and "0 calls outside" would mean nothing.
  const COPIES_PAGES = /^(merge|split|organize)-pdf$/;
  const watchCopyPages = (ctx) => ctx.route(/\/vendor\/pdf-lib\.esm\.min(\.[0-9a-f]+\.h)?\.js$/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: PDF_LIB_WRAP(new URL(r.request().url()).pathname + '?real') }));
  const copyPagesRuns = {};
  const copyPagesSeen = async (pg, id, what = id) => {
    // (in the page and in the workers it has running: Split PDF copies its pages in one)
    const cp = { calls: 0, outside: [] };
    for (const x of [pg, ...pg.workers()]) { const c = await x.evaluate(() => ({ calls: globalThis.__cpCalls || 0, outside: globalThis.__cpOutside || [] })); cp.calls += c.calls; cp.outside.push(...c.outside); }
    assert.deepEqual(cp.outside, [], `${what}: copyPages called outside src/pdf-pages.js`);
    if (COPIES_PAGES.test(id)) assert.ok(cp.calls > 0, `${what}: the copyPages watch saw no call (wrapper not loaded?)`);
    copyPagesWatched += cp.calls; copyPagesRuns[id] = (copyPagesRuns[id] || 0) + 1;
    return cp.calls;
  };
  async function tool(lang, id, files, setup, check) {
    const ctx = await browser.newContext({ acceptDownloads: true });
    await watchCopyPages(ctx);
    const pg = await ctx.newPage();
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !r.url().startsWith('blob:') && !r.url().startsWith('data:')) external.push(r.url()); });
    pg.on('pageerror', (e) => errors.push(`${id}: ${e}`));
    pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${id}: ${m.text()}`); });
    await pg.goto(`${base}/${lang}/${id}/`, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', files.map((f) => path.join(FIX, f)));
    if (setup) await setup(pg);
    await pg.click('#run');
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
    const status = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
    assert.ok(status.includes('ok'), `${id}: ${status}`);
    const links = await pg.$$eval('#output a.dl', (as) => as.map((a) => ({ href: a.href, name: a.getAttribute('download') })));
    const blobs = [];
    for (const l of links) {
      const b64 = await pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (const v of buf) s += String.fromCharCode(v); return btoa(s); }, l.href);
      blobs.push({ name: l.name, buf: Buffer.from(b64, 'base64') });
    }
    // the notes that are not in the status line: Split PDF's list of what the new files do not hold, and the shared list of
    // the notes after the third (src/common.js run)
    const notes = await pg.evaluate(() => { const t = (q) => [...document.querySelectorAll(q)].map((e) => e.textContent); return { left: t('#sp-left li'), more: t('#output > ul.notes li') }; });
    await check(blobs, status, notes);
    await copyPagesSeen(pg, id);
    results.push(`${lang}/${id}: ok (${links.map((l) => l.name).join(', ')})${status.includes('notes') ? ' with note' : ''}`);
    await ctx.close();
  }

  // A run that must end in an error written for people: the message must match `expect`, name the file,
  // and carry no library internals. Library text may only appear in the "Technical details" box.
  const RAW = /ignoreEncryption|SOI not found|not a PNG|DataView|Cannot read properties|null|undefined|Overload resolution|Failed to parse|PasswordException|createObjectURL/;
  async function toolErr(lang, id, files, setup, expect) {
    const ctx = await browser.newContext();
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${id}: ${e}`));
    await pg.goto(`${base}/${lang}/${id}/`, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', files.map((f) => path.join(FIX, f)));
    if (setup) await setup(pg);
    await pg.click('#run');
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
    const [cls, msg] = await pg.$eval('#status', (e) => [e.className, e.textContent]);
    assert.ok(cls.includes('err'), `${id} ${files}: expected an error, got ${msg}`);
    assert.ok(expect.test(msg), `${id} ${files}: message ${JSON.stringify(msg)} does not match ${expect}`);
    assert.ok(!RAW.test(msg), `${id} ${files}: raw library text in ${JSON.stringify(msg)}`);
    results.push(`${lang}/${id} ${files.join('+')}: error as expected ("${msg.slice(0, 70)}…")`);
    await ctx.close();
  }


  // Compress Image with a target size (#target, unit #target-unit; 1 KB = 1024 bytes): the result fits and its line
  // names the quality and pixel size of the file; a target it cannot reach says how big the smallest result is
  // (and only then); bad entries stop with a sentence; an empty target leaves the Quality slider in use.
  async function targetChecks() {
    const jpgDim = (buf) => { let o = 2; while (o < buf.length) { const m = buf.readUInt16BE(o), l = buf.readUInt16BE(o + 2); if (m >= 0xffc0 && m <= 0xffc3) return [buf.readUInt16BE(o + 7), buf.readUInt16BE(o + 5)]; o += 2 + l; } };
    const webpDim = (buf) => { const i = buf.indexOf('VP8 '); return [buf.readUInt16LE(i + 14) & 0x3fff, buf.readUInt16LE(i + 16) & 0x3fff]; };
    const aSize = fs.statSync(path.join(FIX, 'a.jpg')).size, aKb = Math.floor(aSize / 1024 / 3); // a third: needs fewer pixels
    let label = '';
    const set = (v, unit) => async (pg) => { if (unit) await pg.selectOption('#target-unit', unit); await pg.fill('#target', v); assert.equal(await pg.$eval('#quality', (e) => e.disabled), true, 'Quality not in use with a target'); };
    const lineOf = async (pg) => { label = await pg.$eval('#output a.dl', (a) => a.textContent); };
    const shown = (buf, dim) => {
      const m = /\(quality (\d+), (\d+) × (\d+) px\): (\S+) \(([\d.]+) (KB|B|MB)\)$/.exec(label); assert.ok(m, 'result line: ' + label);
      assert.deepEqual([+m[2], +m[3]], dim, 'shown size = file: ' + label);
      const n = m[6] === 'B' ? buf.length : buf.length / 1024 / (m[6] === 'MB' ? 1024 : 1); assert.ok(Math.abs(+m[5] - n) < 0.06, 'shown bytes: ' + label);
      return +m[1];
    };
    // reached where quality 70 at full size does not fit: fewer pixels at 75 looked further from the original (SSIM,
    // src/ssim.js) than the full 800 x 600 at a quality under 70 that fits the same target, so that one is kept
    await toolWith('compress-image', ['a.jpg'], set(String(aKb)), lineOf, async (b, st) => {
      assert.equal(b.length, 1); assert.equal(b[0].name, 'a-small.jpg'); assert.ok(b[0].buf.length <= aKb * 1024, `${b[0].buf.length} > ${aKb} KB`);
      const d = jpgDim(b[0].buf); assert.deepEqual(d, [800, 600], 'more pixels at a lower quality: ' + d); assert.ok(shown(b[0].buf, d) < 70, label);
      assert.ok(!/could not be brought down|lost visible detail/.test(st), st);
    });
    // reached, with fewer pixels (a fifth of the file: the full size does not fit even at quality 30)
    const a5 = Math.floor(aSize / 1024 / 5);
    await toolWith('compress-image', ['a.jpg'], set(String(a5)), lineOf, async (b, st) => {
      assert.ok(b[0].buf.length <= a5 * 1024, `${b[0].buf.length} > ${a5} KB`);
      const d = jpgDim(b[0].buf); assert.ok(d[0] < 800 && d[0] > 320, 'fewer pixels: ' + d); shown(b[0].buf, d); assert.ok(!/could not be brought down/.test(st), st);
    });
    // reached only with much lost: the line after Done. says so, with the file name and what was used
    const a10 = Math.floor(aSize / 1024 / 10);
    await toolWith('compress-image', ['a.jpg'], set(String(a10)), lineOf, async (b, st) => {
      assert.ok(b[0].buf.length <= a10 * 1024, `${b[0].buf.length} > ${a10} KB`); const q = shown(b[0].buf, jpgDim(b[0].buf));
      assert.ok(st.includes(`To reach ${a10} KB, a.jpg lost visible detail (quality ${q}, 320 × 240 pixels). Small text and fine lines may be hard to read`), st);
      assert.ok(!/could not be brought down/.test(st), st);
    });
    // reached by quality alone at the full size (a little under the original)
    const k90 = Math.floor(aSize * 0.9 / 1024);
    await toolWith('compress-image', ['a.jpg'], set(String(k90)), lineOf, async (b, st) => {
      assert.ok(b[0].buf.length <= k90 * 1024); assert.deepEqual(jpgDim(b[0].buf), [800, 600]); assert.ok(shown(b[0].buf, [800, 600]) >= 70, label); assert.ok(!/could not/.test(st), st);
    });
    // MB unit: 0.01 MB = 10,485 bytes
    await toolWith('compress-image', ['a.jpg'], set('0.01', 'MB'), lineOf, async (b, st) => { assert.ok(b[0].buf.length <= 10485, String(b[0].buf.length)); shown(b[0].buf, jpgDim(b[0].buf)); assert.ok(!/could not/.test(st), st); });
    // WebP stays WebP
    await toolWith('compress-image', ['c.webp'], set('8'), lineOf, async (b) => { assert.equal(b[0].name, 'c-small.webp'); assert.ok(b[0].buf.length <= 8 * 1024, String(b[0].buf.length)); shown(b[0].buf, webpDim(b[0].buf)); });
    // not reachable: the smallest result, and its size in the sentence
    await toolWith('compress-image', ['a.jpg'], set('1'), lineOf, async (b, st) => {
      assert.ok(b[0].buf.length > 1024);
      const m = /a\.jpg could not be brought down to 1 KB: even at the lowest setting this tool tries \(quality 30 at 320 × 240 pixels\) it is ([\d.]+) KB\./.exec(st);
      assert.ok(m, st); assert.ok(Math.abs(+m[1] - b[0].buf.length / 1024) < 0.06, `${m[1]} KB vs ${b[0].buf.length} bytes`); assert.deepEqual(jpgDim(b[0].buf), [320, 240]); shown(b[0].buf, [320, 240]);
    });
    // already within the target: the original, unchanged; a huge number is just a large target
    await toolWith('compress-image', ['a.jpg'], set('1000000000000'), null, async (b, st) => { assert.ok(b[0].buf.equals(fs.readFileSync(path.join(FIX, 'a.jpg'))), 'original returned'); assert.ok(/a\.jpg is already [\d.]+ KB, within your target of 1000000000000 KB, so you get it back unchanged/.test(st), st); });
    // bad entries: a sentence that names the file, no file
    for (const v of ['0', '-5', '0.0001', '1e400']) await toolErr('en', 'compress-image', ['a.jpg'], (pg) => pg.fill('#target', v), /^The task did not finish\. Did not compress a\.jpg: enter the target size as a number above 0, such as 500 \(KB\) or 1\.5 \(MB\)/);
    for (const v of ['e', '1e']) await toolErr('en', 'compress-image', ['a.jpg'], async (pg) => { await pg.click('#target'); await pg.keyboard.type(v); }, /Did not compress a\.jpg: enter the target size as a number above 0/);
    { // pages in other languages are not built yet: their sentences carry the names the same way
      const { UI } = await import(path.join(ROOT, 'tools.mjs'));
      for (const [lang, t] of Object.entries(UI)) { assert.ok(t.errTarget.includes('{files}'), `${lang} errTarget names the files`); assert.ok(/\{files\}.*\{n\}/.test(t.namesMore), `${lang} namesMore`); }
    }
    { // every sentence a target entry can lead to (an error, or a note after Done) names the file, as it is shown in the
      // list under the picker: markup characters stay text, a long name is whole and wraps at 360 px, several files are
      // named up to three and then counted. Entries: the nine of the target-size check list plus 1e400.
      const os = require('os'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-names-'));
      const cp = (name) => { const f = path.join(dir, name); fs.copyFileSync(path.join(FIX, 'a.jpg'), f); return f; };
      const odd = cp('<img src=x onerror="window.__x=1">&amp; 1\'.jpg'), long = cp('L'.repeat(200) + '-photo.jpg');
      const entry = async (files, how, v, unit, width) => {
        const ctx = await browser.newContext(width ? { viewport: { width, height: 740 } } : {}); const pg = await ctx.newPage();
        pg.on('pageerror', (e) => errors.push(`compress-image target names: ${e}`));
        await pg.goto(`${base}/en/compress-image/`, { waitUntil: 'networkidle' });
        await pg.setInputFiles('#file', files);
        if (unit) await pg.selectOption('#target-unit', unit);
        if (how === 'type') { await pg.click('#target'); await pg.keyboard.type(v); } else await pg.fill('#target', v);
        await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
        const r = await pg.evaluate(() => { const s = document.getElementById('status'); return { cls: s.className, text: s.textContent, kids: s.childElementCount, links: document.querySelectorAll('#output a.dl').length, x: window.__x === 1, sw: document.documentElement.scrollWidth, iw: innerWidth, sr: s.getBoundingClientRect().right }; });
        await ctx.close(); return r;
      };
      const A = path.join(FIX, 'a.jpg'), seen = [];
      for (const [how, v, unit] of [['fill', '0'], ['fill', '-5'], ['type', 'e'], ['type', '1e'], ['type', 'abc'], ['fill', '1000000000000'], ['fill', '1000000000000', 'MB'], ['fill', ''], ['fill', '0.5'], ['fill', '1e400']]) {
        for (const f of [A, odd]) {
          const name = path.basename(f), r = await entry([f], how, v, unit);
          assert.ok(!/NaN|undefined|Infinity/.test(r.text), `${v}: ${r.text}`); assert.equal(r.kids, 0, 'status is text only'); assert.equal(r.x, false, 'file name ran as markup');
          const said = r.cls.includes('err') || r.cls.includes('notes');
          if (said) assert.ok(r.text.includes(name), `${JSON.stringify(v)} ${unit || 'KB'}: the sentence does not name ${name}: ${r.text}`);
          if (r.cls.includes('err')) assert.equal(r.links, 0, 'no file after an error'); else assert.ok(r.links >= 1, 'a result');
          if (f === A) seen.push(`${JSON.stringify(v)} ${unit || 'KB'}: ${r.cls.includes('err') ? 'error' : said ? 'note' : 'done'}`);
        }
      }
      // what each entry did is fixed: letters typed into the number field that it does not take ("abc") leave it empty
      assert.deepEqual(seen, ['"0" KB: error', '"-5" KB: error', '"e" KB: error', '"1e" KB: error', '"abc" KB: done', '"1000000000000" KB: note', '"1000000000000" MB: note', '"" KB: done', '"0.5" KB: note', '"1e400" KB: error'], seen.join('; '));
      const lr = await entry([long], 'fill', '0', null, 360);
      assert.ok(lr.text.includes(path.basename(long)), 'long name whole: ' + lr.text); assert.ok(lr.sw <= lr.iw && lr.sr <= lr.iw, `long name wraps at 360 px: page ${lr.sw}/${lr.iw}, status right ${lr.sr}`);
      const five = [A, path.join(FIX, 'b.png'), path.join(FIX, 'c.webp'), odd, long];
      const mr = await entry(five, 'fill', '-1');
      assert.ok(mr.text.includes(`Did not compress a.jpg, b.png, c.webp and 2 more: enter`), mr.text);
      const tr = await entry(five.slice(0, 3), 'fill', '-1');
      assert.ok(tr.text.includes(`Did not compress a.jpg, b.png, c.webp: enter`), tr.text);
      fs.rmSync(dir, { recursive: true, force: true });
      results.push(`en/compress-image target entries name the file (${seen.join('; ')}); markup name kept as text, 200-character name whole and wrapped at 360 px, 5 files: 3 named + "2 more"`);
    }
    { // the help names the units; emptying the field gives the slider back
      const ctx = await browser.newContext(); const pg = await ctx.newPage();
      await pg.goto(`${base}/en/compress-image/`, { waitUntil: 'networkidle' });
      assert.ok(/1 KB = 1024 bytes, 1 MB = 1024 KB\./.test(await pg.$eval('#target-help', (e) => e.textContent)));
      assert.equal(await pg.$eval('#target-unit', (e) => e.value), 'KB', 'KB is the default unit');
      await pg.fill('#target', '300'); assert.equal(await pg.$eval('#quality', (e) => e.disabled), true);
      assert.equal(await pg.$eval('#quality', (e) => e.getAttribute('aria-describedby')), 'target-help', 'dimmed Quality says why');
      await pg.fill('#target', ''); assert.equal(await pg.$eval('#quality', (e) => e.disabled), false, 'empty target: Quality in use again');
      assert.equal(await pg.$eval('#quality', (e) => e.getAttribute('aria-describedby')), null);
      await ctx.close();
    }
    { // a picture wider than a WebP holds (2026-12-20: Auto wrote a 20,000 x 100 PNG as a 16,383 x 100 WebP without a word):
      // Auto and WebP refuse it with the limit (src/image-plan.js overWebp), with and without a target; JPG keeps its size
      const os = require('os'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-cmp-wide-')), wide = path.join(dir, 'wide-20000.png');
      // noise from a fixed sequence (a flat picture came back as the original PNG under JPG: a JPG of it was not smaller)
      const W = 20000, H = 100, raw = Buffer.alloc((W * 3 + 1) * H); for (let i = 0, v = 1; i < raw.length; i++) { v = (Math.imul(v, 1103515245) + 12345) >>> 0; raw[i] = i % (W * 3 + 1) === 0 ? 0 : v >>> 24; }
      const chunk = (t, d) => { const tb = Buffer.from(t, 'latin1'), len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(d.length); crc.writeUInt32BE(require('zlib').crc32(Buffer.concat([tb, d])) >>> 0); return Buffer.concat([len, tb, d, crc]); };
      const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
      fs.writeFileSync(wide, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', require('zlib').deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
      const said = 'wide-20000.png is 20000 × 100 pixels, but a WebP holds at most 16,383 pixels on a side';
      for (const [format, target] of [['same', ''], ['image/webp', ''], ['same', '2']]) {
        const ctx = await browser.newContext(); const pg = await ctx.newPage();
        pg.on('pageerror', (e) => errors.push(`compress-image: ${e}`));
        await pg.goto(`${base}/en/compress-image/`, { waitUntil: 'networkidle' });
        await pg.selectOption('#format', format); if (target) await pg.fill('#target', target);
        await pg.setInputFiles('#file', wide); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
        const st = await pg.$eval('#status', (e) => e.className + ' | ' + e.textContent);
        assert.ok(/\berr\b/.test(st) && st.includes(said), `${format} ${target || 'no target'}: a picture past the WebP limit: ${st}`);
        assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, `${format}: no file for a picture past the WebP limit`);
        await ctx.close();
      }
      await toolWith('compress-image', [path.relative(FIX, wide)], async (pg) => { await pg.selectOption('#format', 'image/jpeg'); }, null, async (b) => {
        assert.ok(b[0].buf[0] === 0xff && b[0].buf[1] === 0xd8, `JPG chosen: a JPG came back (${b[0].buf.subarray(0, 4).toString('hex')})`);
        assert.deepEqual(jpgDim(b[0].buf), [W, H], 'JPG of the wide picture keeps its size');
      });
      // three pictures, the wide one first, in the middle or last (Auto, and WebP with a target): it is skipped, not written
      // at 16,383 px, its sentence where its link would be; the other two compressed and zipped
      assert.ok(W > 16383, 'the wide sample is past the WebP limit');
      for (const [format, target] of [['same', ''], ['image/webp', '2']]) for (const at of [0, 1, 2]) {
        const pick = [path.join(FIX, 'a.jpg'), path.join(FIX, 'b.png')]; pick.splice(at, 0, wide);
        const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true }); const pg = await ctx.newPage();
        pg.on('pageerror', (e) => errors.push(`compress-image: ${e}`));
        await pg.goto(`${base}/en/compress-image/`, { waitUntil: 'networkidle' });
        await pg.selectOption('#format', format); if (target) await pg.fill('#target', target);
        await pg.setInputFiles('#file', pick); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
        const st = await pg.$eval('#status', (e) => e.className + ' | ' + e.textContent);
        assert.ok(/\bok\b/.test(st) && st.includes('Not compressed: wide-20000.png (the reason is in the results below).'), `${format} ${target} wide at ${at}: the others done, the one skipped named: ${st}`);
        const r = await pg.evaluate(async () => {
          const o = document.getElementById('output'), kids = [...o.children].filter((k) => k.matches('.dl-row, .img-skip') && !k.querySelector('a[data-all]'));
          const files = await Promise.all([...o.querySelectorAll('a.dl:not([data-all])')].map(async (a) => { const bm = await createImageBitmap(await (await fetch(a.href)).blob()); const x = [a.getAttribute('download'), bm.width]; bm.close(); return x; }));
          const skips = [...o.querySelectorAll('.img-skip')].map((p) => [p.textContent, kids.indexOf(p), Math.round(p.getBoundingClientRect().right)]);
          return { files, skips, zip: !!o.querySelector('a.dl[data-all]'), width: innerWidth };
        });
        assert.deepStrictEqual(r.files.map((f) => f[0].replace(/\.\w+$/, '')), ['a-small', 'b-small'], `${format} wide at ${at}: the two others compressed (${JSON.stringify(r.files)})`);
        assert.ok(r.files.every((f) => f[1] !== 16383), `${format} wide at ${at}: nothing written at 16,383 px`);
        assert.ok(r.zip, `${format} wide at ${at}: the two zipped`);
        assert.equal(r.skips.length, 1, `${format} wide at ${at}: one line for the picture skipped`);
        assert.ok(r.skips[0][0].startsWith(said), `${format} wide at ${at}: the line says why: ${r.skips[0][0]}`);
        assert.equal(r.skips[0][1], at, `${format} wide at ${at}: the line where its link would be`);
        assert.ok(r.skips[0][2] <= r.width, `${format} wide at ${at}: the line inside a 360 px screen`);
        // the head of the results (the status line, which names the picture skipped) and the first result row in view
        const where = () => { const s = document.getElementById('status').getBoundingClientRect(), f = document.getElementById('output').firstElementChild, b = f && f.getBoundingClientRect(); return [Math.round(s.top), b ? Math.round(b.top) : null, b ? Math.round(b.bottom) : null, innerHeight]; };
        const head = await WAIT.poll(pg, () => { const s = document.getElementById('status').getBoundingClientRect(), f = document.getElementById('output').firstElementChild, b = f && f.getBoundingClientRect(); return s.top >= 0 && b && b.top >= 0 && b.bottom <= innerHeight ? 'in view' : null; }, null, 5000);
        assert.ok(head, `${format} wide at ${at}: the status line and the first result row in a 360 × 740 screen after the run (status top, row top, row bottom, screen): ${await pg.evaluate(where)}`);
        await ctx.close();
      }
      fs.rmSync(dir, { recursive: true, force: true });
      results.push('en/compress-image: a picture past 16,383 px refused for Auto (WebP), WebP and a target, with the limit and no file; JPG at its own size; with two others (first, middle, last): skipped with its sentence in its place, the others compressed and zipped');
    }
    { // a file that ends early (an interrupted download): until 2026-12-22 the canvas got nothing of such a JPEG, and the
      // result was white all over. Pictures are compared on 200 x 150 copies (white under them, so a blank one differs):
      // mean difference per channel of the first 25 rows from the whole picture, and of the last 25 rows from grey (128).
      const os = require('os'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-cmp-cut-')), read = (f) => fs.readFileSync(path.join(FIX, f));
      const look = (pg, whole) => pg.evaluate(async (b64) => {
        const small = async (blob) => { const bm = await createImageBitmap(blob), c = new OffscreenCanvas(200, 150), g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 200, 150); g.imageSmoothingQuality = 'high'; g.drawImage(bm, 0, 0, 200, 150); bm.close(); return g; };
        const rows = (g, y) => g.getImageData(0, y, 200, 25).data, mean = (d, of) => { let s = 0; for (let i = 0; i < d.length; i++) if (i % 4 < 3) s += Math.abs(d[i] - of(i)); return s / (d.length * 0.75); };
        const got = await small(await (await fetch(document.querySelector('#output a.dl').href)).blob()), src = rows(await small(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))])), 0);
        return { top: mean(rows(got, 0), (i) => src[i]), bottom: mean(rows(got, 125), () => 128) };
      }, whole.toString('base64'));
      // the comparison under the links: Before and After both drawn (a picture that drew nothing leaves its canvas empty)
      const bothDrawn = async (pg, what) => {
        const drawn = await WAIT.poll(pg, () => { const l = [...document.querySelectorAll('#output .rp-half canvas')]; return l.length === 2 ? l.map((c) => c.getContext('2d').getImageData(c.width >> 1, 2, 1, 1).data[3]) : null; }, null, 15000);
        assert.deepEqual(drawn, [255, 255], `${what}: Before and After both show the picture`);
      };
      const cut = read('trunc.jpg'), a = read('a.jpg'), said = [];
      for (const [what, setup, name] of [
        ['Auto', async () => {}, 'trunc-small.jpg'],
        ['WebP', async (pg) => { await pg.selectOption('#format', 'image/webp'); }, 'trunc-small.webp'],
        ['a target', set(String(Math.floor(cut.length / 1024 / 2))), 'trunc-small.jpg']]) {
        let r = null;
        await toolWith('compress-image', ['trunc.jpg'], setup, async (pg) => { r = await look(pg, a); await bothDrawn(pg, `cut JPG, ${what}`); }, async (b, st) => {
          assert.equal(b[0].name, name); assert.ok(b[0].buf.length < cut.length, `cut JPG, ${what}: compressed`);
          assert.ok(/trunc\.jpg ends early \(the JPG, PNG or WebP file looks cut off\)/.test(st), st);
          assert.ok(r.top <= 12 && r.bottom <= 12, `cut JPG, ${what}: its top as in the whole picture, its missing part grey: ${JSON.stringify(r)}`);
          said.push(`${what} top ${r.top.toFixed(1)} bottom ${r.bottom.toFixed(1)}`);
        });
      }
      // given back unchanged (within the target; a PNG format chosen): the chosen file's own bytes, without the marker
      for (const setup of [set('1000', 'MB'), async (pg) => { await pg.selectOption('#format', 'png-same'); }]) {
        await toolWith('compress-image', ['trunc.jpg'], setup, (pg) => bothDrawn(pg, 'cut JPG given back'), async (b) => { assert.ok(b[0].buf.equals(cut), 'cut JPG given back: its own bytes'); });
      }
      // cut in other places and kinds: the part that is there, or (a WebP, of which Chromium draws nothing) refused by name with
      // no file; which of the two is fixed below
      const how = {};
      const seg = (m) => { let o = 2; while (a[o + 1] !== m) o += 2 + a.readUInt16BE(o + 2); return o; }; // where a.jpg's segment FF m starts
      const files = { 'after-ff.jpg': [Buffer.concat([cut, Buffer.from([0xff])]), a], 'in-table.jpg': [Buffer.concat([cut, Buffer.from([0xff, 0xc4, 0xff, 0xff, 0, 0])]), a], 'no-scan.jpg': [a.subarray(0, seg(0xda)), a], 'half.webp': [read('c.webp').subarray(0, read('c.webp').length >> 1), read('c.webp')], 'half.png': [read('trunc.png'), read('b.png')] };
      for (const [name, [buf, whole]] of Object.entries(files)) {
        fs.writeFileSync(path.join(dir, name), buf);
        const ctx = await browser.newContext(); const pg = await ctx.newPage();
        pg.on('pageerror', (e) => errors.push(`compress-image cut ${name}: ${e}`));
        await pg.goto(`${base}/en/compress-image/`, { waitUntil: 'networkidle' });
        await pg.setInputFiles('#file', path.join(dir, name)); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
        const [cls, st, links] = await pg.evaluate(() => { const s = document.getElementById('status'); return [s.className, s.textContent, document.querySelectorAll('#output a.dl').length]; });
        if (/\berr\b/.test(cls)) { assert.ok(st.includes(`${name} could not be read as an image.`), `${name}: refused by name: ${st}`); assert.ok(!/ends early/.test(st), `${name}: refused, nothing said of a result there is not: ${st}`); assert.equal(links, 0, `${name}: refused, no file`); how[name] = 'refused'; }
        else {
          const r = await look(pg, whole); how[name] = 'drawn';
          assert.ok(st.includes(`${name} ends early`), `${name}: the note: ${st}`); assert.ok(r.top <= 12, `${name}: its top as in the whole picture: ${JSON.stringify(r)}`); said.push(`${name} drawn, top ${r.top.toFixed(1)}`);
        }
        await ctx.close();
      }
      assert.deepEqual(how, { 'after-ff.jpg': 'drawn', 'in-table.jpg': 'drawn', 'no-scan.jpg': 'refused', 'half.webp': 'refused', 'half.png': 'drawn' }, 'what comes of each cut file');
      { // a picture of which nothing is drawn does not stop the others: the one after it is still made
        const ctx = await browser.newContext(); const pg = await ctx.newPage();
        pg.on('pageerror', (e) => errors.push(`compress-image cut, two files: ${e}`));
        await pg.goto(`${base}/en/compress-image/`, { waitUntil: 'networkidle' });
        await pg.setInputFiles('#file', [path.join(dir, 'half.webp'), path.join(FIX, 'a.jpg')]); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
        const r = await pg.evaluate(() => ({ cls: document.getElementById('status').className, all: document.querySelector('main').textContent, names: [...document.querySelectorAll('#output a.dl')].map((l) => l.getAttribute('download')) }));
        assert.ok(/\bok\b/.test(r.cls) && r.all.includes('half.webp could not be read as an image.'), `cut WebP and a JPG: ${JSON.stringify([r.cls, r.names])}`); assert.deepEqual(r.names, ['a-small.jpg'], 'cut WebP and a JPG: the JPG is made');
        await ctx.close();
      }
      said.push('refused: ' + Object.keys(how).filter((k) => how[k] === 'refused').join(', '));
      fs.rmSync(dir, { recursive: true, force: true });
      // whole files: the bytes the browser writes for the picture drawn as it is, and no note
      const whole = ['a.jpg', 'rot6.jpg', 'b.png', 'c.webp']; let same = null;
      await toolWith('compress-image', whole, async () => {}, async (pg) => {
        same = await pg.evaluate(async (list) => {
          const links = [...document.querySelectorAll('#output a.dl:not([data-all])')], out = [];
          for (const [k, b64] of list.entries()) {
            const img = new Image(), url = URL.createObjectURL(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
            await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url; }); URL.revokeObjectURL(url);
            // (the original where the picture written again is not smaller, as the page says)
            const got = await (await fetch(links[k].href)).arrayBuffer(), src = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), type = src[0] === 0xff ? 'image/jpeg' : 'image/webp', c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
            const g = c.getContext('2d'); if (type === 'image/jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); } g.drawImage(img, 0, 0);
            const made = new Uint8Array(await (await new Promise((ok) => c.toBlob(ok, type, 0.75))).arrayBuffer()), want = made.length < src.length ? made : src, have = new Uint8Array(got);
            out.push(have.length === want.length && have.every((v, i) => v === want[i]));
          }
          return out;
        }, whole.map((f) => read(f).toString('base64')));
      }, async (b, st) => { assert.ok(!/ends early/.test(st), 'whole files: no note about an early end: ' + st); });
      assert.deepEqual(same, whole.map(() => true), 'whole files: the same bytes as the picture drawn and written by the browser: ' + whole.join(', '));
      results.push(`en/compress-image: a file that ends early (${said.join('; ')}); given back with its own bytes; whole files the same bytes as before`);
    }
    results.push('en/compress-image target size: reached (full size at a lower quality when it looks closer, fewer pixels, quality only, MB unit, WebP), a lost-detail note, unreachable said with its size, original kept when within, bad entries refused');
  }
  // tool() with a hook that reads the page after the run (the result line)
  async function toolWith(id, files, setup, after, check) {
    let read = null;
    await tool('en', id, files, async (pg) => { await setup(pg); read = pg; }, async (b, st) => { if (after) await after(read); await check(b, st); });
  }

  // HTTP behaviour that the Pages host relies on (404.html, _redirects, icons, manifest), and head metadata.
  async function siteChecks() {
    const get = async (p) => { const r = await fetch(base + p, { redirect: 'manual' }); return { status: r.status, type: r.headers.get('content-type') || '', location: r.headers.get('location'), text: await r.text() }; };
    const nf = await get('/this-page-does-not-exist-zz9');
    assert.equal(nf.status, 404, 'unknown URL should be 404'); assert.ok(/<meta name="robots" content="noindex">/.test(nf.text), '404 page noindex');
    assert.equal((await get('/ads.txt')).status, ADS ? 200 : 404, '/ads.txt');
    const en = await get('/en/'); assert.equal(en.status, 301); assert.equal(en.location, '/');
    const ico = await get('/favicon.ico'); assert.equal(ico.status, 200); assert.ok(/image/.test(ico.type), 'favicon type ' + ico.type);
    for (const p of ['/icon.svg', '/apple-touch-icon.png', '/assets/og.png', '/assets/icons/icon-192.png', '/assets/icons/icon-512.png']) assert.equal((await get(p)).status, 200, p);
    const man = JSON.parse((await get('/manifest.webmanifest')).text); assert.ok(man.name && man.icons.length >= 2, 'manifest');
    const sm = (await get('/sitemap.xml')).text; const locs = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
    assert.ok(locs.includes('/') && !locs.includes('/en/'), 'sitemap lists / as home, not /en/');
    // the pages every check below goes through; the ones kept out of search are the tools that say so in tools.mjs
    const siteList = pagesOf(JSON.parse((await get('/assets/manifest.json')).text), sm), pages = siteList.all;
    const OUT = PAGE_IDS.filter((id) => TOOLS.find((x) => x.id === id).search === false).flatMap((id) => [`/en/${id}/`, ...(KO_IDS.includes(id) ? [`/ko/${id}/`] : [])]);
    const home = (await get('/')).text;
    const sel = (html, re) => (html.match(re) || [, null])[1];
    assert.equal(new URL(sel(home, /<link rel="canonical" href="([^"]+)"/)).pathname, '/', 'home canonical is /');
    assert.ok(!/games/i.test(home), 'no games teaser on home');
    for (const p of pages) {
      const html = (await get(p)).text;
      const title = sel(html, /<title>([^<]*)<\/title>/); const desc = sel(html, /<meta name="description" content="([^"]*)"/);
      assert.ok(title && desc, p + ' title/description');
      for (const m of ['og:title', 'og:description', 'og:url', 'og:image', 'twitter:card']) assert.ok(html.includes(`"${m}"`), `${p} ${m}`);
      assert.ok(html.includes('rel="icon"') && html.includes('rel="manifest"'), p + ' icon/manifest links');
      const types = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])['@type']);
      assert.ok(!types.some((t) => /FAQPage|HowTo|AggregateRating|Review/.test(t)), p + ' unsupported JSON-LD');
      if (p === '/') { // E-E-A-T bundle 2026-11-30: WebSite + Organization, only what the site shows (no address, phone, people)
        assert.deepEqual(types, ['WebSite', 'Organization']);
        const org = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).find((o) => o['@type'] === 'Organization');
        const origin = new URL(sel(html, /<link rel="canonical" href="([^"]+)"/)).origin;
        assert.deepEqual(Object.keys(org).sort(), ['@context', '@type', 'logo', 'name', 'sameAs', 'url', ...(org.email ? ['email'] : [])].sort(), 'Organization: only name, url, logo, sameAs (and email)');
        assert.equal(org['@context'], 'https://schema.org'); assert.equal(org.name, 'TabGarden'); assert.equal(org.url, origin + '/');
        assert.equal(org.logo, origin + '/assets/icons/icon-512.png'); assert.equal((await get('/assets/icons/icon-512.png')).status, 200, 'Organization logo answers 200');
        assert.deepEqual(org.sameAs, ['https://github.com/CertainAmount/tabgarden']); assert.ok(html.includes(`<a href="${org.sameAs[0]}">`), 'sameAs = the footer source link');
        if (org.email) assert.ok(html.includes(`href="mailto:${org.email}"`), 'Organization email is shown on the home page');
      }
      if (p === '/en/guides/') assert.ok(/^PDF, Image and Other File Guides, Measured — TabGarden$/.test(title) && desc.length >= 110 && desc.length <= 155 && desc.startsWith(`${fs.readdirSync(path.join(ROOT, 'content/en/guides')).filter((f) => f.endsWith('.md')).length} guides on `), `guide list title/description: ${title} | ${desc}`);
      if (/^\/en\/guides\/[^/]+\/$/.test(p)) assert.deepEqual(types, ['Article', 'BreadcrumbList'], p);
      if (PAGE_IDS.some((id) => p === `/en/${id}/`)) {
        assert.deepEqual(types, ['WebPage', 'BreadcrumbList'], p);
        assert.ok(title.length >= 40 && title.length <= 60, `${p} title length ${title.length}`);
        assert.ok(desc.length >= 110 && desc.length <= 155, `${p} description length ${desc.length}`);
        /* calculators: no guide of their kind yet (none of the file guides is about them) */ if (!CALC_IDS.some((id) => p === `/en/${id}/`)) assert.ok((html.match(/href="\/en\/guides\/[^"]+\/"/g) || []).length >= 2, p + ' related guides');
      }
      if (KO_PAGES.includes(p)) { // Korean pages: html lang, og:locale, the same JSON-LD as their English page, lengths by display width (koWidth)
        assert.ok(/<html lang="ko">/.test(html) && html.includes('<meta property="og:locale" content="ko_KR">'), p + ': lang ko, og:locale ko_KR');
        assert.deepEqual(types, p === '/ko/' ? ['WebSite', 'Organization'] : ['WebPage', 'BreadcrumbList'], p);
        assert.ok(koWidth(title) >= 40 && koWidth(title) <= 60, `${p} title display width ${koWidth(title)}: ${title}`);
        assert.ok(koWidth(desc) >= 110 && koWidth(desc) <= 155, `${p} description display width ${koWidth(desc)}: ${desc}`);
      } else assert.ok(/<html lang="en">/.test(html) && html.includes('<meta property="og:locale" content="en_US">'), p + ': lang en, og:locale en_US');
    }
    { // sitemap: every loc answers 200 itself, is the page's canonical, not noindex, listed once; every public page
      // is listed (no orphans) but the ones kept out of search (OUT), which are noindex and in the list of pages;
      // laid out for reading (indented, fixed order); hreflang only with 2+ languages;
      // lastmod = the git commit time (W3C datetime with offset), the same as a guide's dateModified and visible date
      const urls = [...sm.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => m[1]);
      assert.ok(Buffer.byteLength(sm) < 50 * 1024 * 1024 && urls.length <= 50000 && /^<\?xml version="1.0" encoding="UTF-8"\?>\n/.test(sm), 'sitemap size, count, encoding');
      assert.equal(new Set(locs).size, locs.length, 'no duplicate loc');
      assert.ok(locs.includes('/en/split-pdf/'), 'a tool page in the sitemap');
      // layout: declaration, a comment pointing people to the HTML site map, urlset, then one element per line
      const lines = sm.split('\n');
      assert.ok(/^<!-- TabGarden: \d+ pages\. A list for people: https?:\/\/[^ ]+\/en\/sitemap\/ -->$/.test(lines[1]) && lines[1].includes(` ${urls.length} pages.`), 'comment line: ' + lines[1]);
      assert.equal(lines[2], '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">', 'urlset with the xhtml namespace (pages in two languages)');
      const LINE = [/^  <url>$/, /^  <\/url>$/, /^    <loc>[^<]+<\/loc>$/, /^    <lastmod>[^<]+<\/lastmod>$/, /^    <xhtml:link rel="alternate" hreflang="(en|ko|x-default)" href="[^"]+"\/>$/];
      const bad = lines.slice(3, -2).filter((l) => !LINE.some((re) => re.test(l)));
      assert.deepEqual(bad, [], 'sitemap lines not in the indented layout'); assert.deepEqual(lines.slice(-2), ['</urlset>', '']);
      assert.ok(!/changefreq|priority/.test(sm), 'no changefreq/priority (Google ignores them)');
      const guideSlugs = fs.readdirSync(path.join(ROOT, 'content/en/guides')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort();
      const order = ['/', '/ko/', ...PAGE_IDS.flatMap((id) => [`/en/${id}/`, ...(KO_IDS.includes(id) ? [`/ko/${id}/`] : [])]), '/en/guides/', ...guideSlugs.map((g) => `/en/guides/${g}/`), ...['how-we-measure', 'about', 'contact', 'terms', 'privacy', 'sitemap'].map((x) => `/en/${x}/`)];
      assert.deepEqual(pages, order, 'order of the pages: home, tools, guide list, guides, method, about, contact, terms, privacy, site map; a Korean page right after its English one');
      assert.deepEqual(siteList.out, order.filter((p) => OUT.includes(p)), 'manifest.json outOfSearch = the pages of the tools with search: false in tools.mjs');
      assert.deepEqual(locs, order.filter((p) => !OUT.includes(p)), 'sitemap.xml: every page in that order, without the ones kept out of search');
      // dates: W3C datetime to the second with a time zone; a commit time of a source (or the build time for
      // uncommitted sources); never before the last commit of the page's own files
      const { execFileSync: ex } = require('child_process');
      const W3C = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(Z|[+-]\d\d:\d\d)$/;
      // git answers are kept for the rest of this section: nothing commits or edits the sources while it runs, and many
      // pages ask the same (the shared tools.mjs lines, the shared scripts in `uses`, the own files asked twice below)
      const memo = new Map(), once = (k, f) => { if (!memo.has(k)) memo.set(k, f()); return memo.get(k); };
      let gitAsked = 0;
      const gitT = (...args) => { gitAsked++; return once('T' + JSON.stringify(args), () => ex('git', args, { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((l) => W3C.test(l))).slice(); };
      const commits = new Set(gitT('log', '--format=%cI', '--', '.'));
      const dirty = (f) => { gitAsked++; return once('D' + f, () => !!ex('git', ['status', '--porcelain', '--', f], { cwd: ROOT, encoding: 'utf8' }).trim()); };
      // a tool page's files include the shared scripts its tools.mjs entry declares in `uses` (checked against the
      // imports in sourceChecks), the same rule as build.mjs
      const usesOf = (id) => TOOLS.find((x) => x.id === id)?.uses || [];
      const ownFiles = (p) => p === '/' ? ['content/en/_home.md'] : p === '/ko/' ? ['content/ko/_home.md'] : PAGE_IDS.some((id) => p === `/${langOf(p)}/${id}/`) ? [`content/${langOf(p)}/${p.split('/')[2]}.md`, `src/tools/${p.split('/')[2]}.js`, ...usesOf(p.split('/')[2])]
        : /^\/en\/guides\/[^/]+\/$/.test(p) ? [`content/en/guides/${p.split('/')[3]}.md`] : /^\/en\/(how-we-measure|about|contact|terms|privacy)\/$/.test(p) ? [`content/en/_${p.split('/')[2]}.md`] : [];
      // upper bound, worked out here on its own: the newest commit of everything a page is made from (whole files,
      // folders whose files were added or removed, and the tools.mjs lines it shows, without the "{" / "}," lines
      // around a block). A lastmod later than that is wrong (for example, a date from the commit that added the next
      // tool block).
      const headT = ex('git', ['show', 'HEAD:./tools.mjs'], { cwd: ROOT, encoding: 'utf8' }).split('\n'), workT = fs.readFileSync(path.join(ROOT, 'tools.mjs'), 'utf8');
      const find = (re, from = 0) => headT.findIndex((l, i) => i >= from && re.test(l));
      const enAt = headT.indexOf('  en: {'), koAt = headT.indexOf('  ko: {');
      const R = {
        // 'missing': the lines are not in HEAD yet (a tool or text added and not committed), so the page counts as uncommitted
        // with the keys its page does not show (hidden, worked out here on its own: the menu group), see HIDDEN below
        tool: (id) => { const i = find(new RegExp(`id: '${id}'`)); return i < 0 ? 'missing' : Object.assign([i + 1, find(/^  \},$/, i)], { hidden: HIDDEN.tool(id) }); },
        key: (id, k) => { const i = find(new RegExp(`id: '${id}'`)); if (i < 0) return 'missing'; const n = find(new RegExp(`^\\s+${k}: `), i); return [n + 1, n + 1]; },
        ui: (re) => { const n = find(re, enAt); return n < 0 ? 'missing' : [n + 1, n + 1]; },
        uiKo: (re) => { const n = find(re, koAt); return n < 0 ? 'missing' : [n + 1, n + 1]; },
        inner: (re, end) => { const i = find(re); return [i + 2, find(end, i)]; },
        // a tool's entry in TOOLS_KO ("  '<id>': {" … "  },"), the lines inside its braces
        koTool: (id) => { const a = find(/^export const TOOLS_KO = \{$/); const i = a < 0 ? -1 : find(new RegExp(`^  '${id}': \\{$`), a); return i < 0 ? 'missing' : [i + 2, find(/^  \},$/, i)]; },
      };
      const MEAS = R.inner(/^export const MEASURED = \{$/, /^\};$/);
      // Keys of a tools.mjs block that its page does not show (2026-12-21): a commit that changed only those does not
      // date the page (scripts/line-dates.mjs linesDate hidden). A tool entry's group (the menu group: the site menu,
      // the list above the footer, which Related tools it picks), uses (the shared scripts dated as whole files in
      // bound; the list is not on the page) and search (a robots tag, no text) and GROUPS near (Related tools only); the home pages
      // count the groups by GROUPS ids and coming. The blocks are found here as in R, by their own text.
      const HIDDEN = {
        tool: (id) => ({ find: (ls) => { const i = ls.findIndex((l) => l.includes(`id: '${id}'`)); const j = i < 0 ? -1 : ls.findIndex((l, k) => k > i && /^  \},$/.test(l)); return j < 0 ? null : [i + 1, j]; }, open: '({', close: '})', drop: (v) => { const o = { ...v }; delete o.group; delete o.uses; delete o.search; return o; } }),
        groups: { find: (ls) => { const i = ls.findIndex((l) => /^export const GROUPS = \[$/.test(l)); const j = i < 0 ? -1 : ls.findIndex((l, k) => k > i && /^\];$/.test(l)); return j < 0 ? null : [i + 2, j]; }, open: '[', close: ']', drop: (gs) => gs.map((g) => { const o = { ...g }; delete o.near; return o; }) },
      };
      const GROUPS_R = Object.assign(R.inner(/^export const GROUPS = \[$/, /^\];$/), { hidden: HIDDEN.groups });
      // The same dates worked out with the build's rule (scripts/line-dates.mjs linesDate: in tools.mjs a commit that
      // certainly changed only comments in a page's lines is left out). The build's date must equal it, and it must
      // lie between the newest commit with no commit left out (upper bound, max) and that rule (lower bound, rule):
      // a date earlier than the rule would show a page older than its last change.
      const { linesDate } = await import(require('url').pathToFileURL(path.join(ROOT, 'scripts/line-dates.mjs')).href);
      const gitRun = (args) => { gitAsked++; return once('R' + JSON.stringify(args), () => ex('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 })); };
      const latest = (ts) => ts.reduce((x, y) => (Date.parse(y) > Date.parse(x) ? y : x));
      // specs: git pathspecs whose matched files date the page as whole files (the About page's own-code table counts the
      // result files research/<id>/*.csv of its tools, 2026-12-22)
      const bound = (files, sets, ranges, fileRanges = [], specs = []) => {
        let t = [], r = [], dirtyAny = false;
        for (const f of files) { t.push(...gitT('log', '-1', '--format=%cI', '--', f)); if (dirty(f)) dirtyAny = true; if (/\{\{M:/.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))) ranges = [...ranges, MEAS]; }
        for (const d of sets) t.push(...gitT('log', '-1', '--format=%cI', '--diff-filter=ADR', '--', d));
        for (const sp of specs) { const g = gitT('log', '-1', '--format=%cI', '--', sp); if (!g.length) dirtyAny = true; t.push(...g); if (ex('git', ['status', '--porcelain', '--untracked-files=all', '--', sp], { cwd: ROOT, encoding: 'utf8' }).trim()) dirtyAny = true; }
        r.push(...t); // whole files and folders: every commit counts under both rules
        if (ranges.includes('missing')) dirtyAny = true;
        // one log per range, as build.mjs: the newest commit (max), and the build's rule (linesDate) for the rule date
        for (const x of ranges.filter((y) => y && y !== 'missing')) { const [a, b] = x; if (!workT.includes(headT.slice(a - 1, b).join('\n'))) dirtyAny = true; t.push(...gitT('log', '-1', '--format=%cI', '-s', '-L', `${a},${b}:tools.mjs`)); r.push(linesDate(gitRun, 'tools.mjs', [[a, b]], { hidden: x.hidden || null })); }
        for (const [f, a, b] of fileRanges) { if (dirty(f)) dirtyAny = true; const g = gitT('log', '-1', '--format=%cI', '-s', '-L', `${a},${b}:${f}`); t.push(...g); r.push(...g); }
        if (!t.length) return { max: null, rule: null, dirty: true }; // no commit at all: a new, uncommitted page
        assert.ok(r.every((x) => W3C.test(x)), 'dates by the build rule: ' + r.join(' '));
        return { max: latest(t), rule: latest(r), dirty: dirtyAny };
      };
      const gfiles = guideSlugs.map((g) => `content/en/guides/${g}.md`);
      const sourcesOf = (p) => {
        if (p === '/') return bound(['content/en/_home.md'], ['content/en/guides', 'src/tools'], [R.ui(/^\s+siteName: .*tagline: /), GROUPS_R, R.ui(/^\s+navGroups: /), R.ui(/^\s+comingNext: /), R.ui(/^\s+homeStart: /), R.inner(/^ {4}homeMeasured: \{$/, /^ {4}\},$/), R.ui(/^\s+measuredData: /), MEAS, ...TOOLS.flatMap((x) => [R.key(x.id, 'name'), R.key(x.id, 'short')])], gfiles.map((f) => [f, 1, 1]));
        // the Korean home: its intro, the Korean lines it shows (build.mjs: the same sources as the English home, read in
        // UI.ko, and its own lines: the "(영어)" note, title, headings, tool names) and the Korean pages added or removed
        if (p === '/ko/') return bound(['content/ko/_home.md'], ['content/ko/guides', 'src/tools', 'content/ko'], [R.uiKo(/^\s+siteName: .*tagline: /), GROUPS_R, R.uiKo(/^\s+navGroups: /), R.uiKo(/^\s+comingNext: /), R.inner(/^ {4}homeMeasured: \{$/, /^ {4}\},$/), R.uiKo(/^\s+measuredData: /), MEAS, ...TOOLS.flatMap((x) => [R.key(x.id, 'name'), R.key(x.id, 'short')]), R.uiKo(/^\s+inEnglish: /), R.uiKo(/^\s+homeTitle: /), R.uiKo(/^\s+homeKoTools: /), R.uiKo(/^\s+toolNames: /), ...KO_IDS.map((id) => R.koTool(id))]);
        const koTool = TOOLS.find((x) => p === `/ko/${x.id}/`);
        if (koTool) return bound([`content/ko/${koTool.id}.md`, `src/tools/${koTool.id}.js`, ...usesOf(koTool.id)], [], [R.tool(koTool.id), R.koTool(koTool.id), R.uiKo(new RegExp(`^\\s+${koTool.measured || 'toolMeasured'}: `)), R.uiKo(/^\s+measuredData: /)]);
        if (p === '/en/guides/') return bound(['content/en/_guide-list.md'], ['content/en/guides'], [R.ui(/guidesIntro: /), R.ui(/rawData: /), R.ui(/^\s+guidesTitle: /)], gfiles.map((f) => [f, 1, 2]));
        const tool = TOOLS.find((x) => p === `/en/${x.id}/`);
        if (tool) return bound([`content/en/${tool.id}.md`, `src/tools/${tool.id}.js`, ...usesOf(tool.id)], [], [R.tool(tool.id), R.ui(new RegExp(`^\\s+${tool.measured || 'toolMeasured'}: `)), R.ui(/^\s+measuredData: /), tool.id === 'pdf-to-images' ? R.ui(/^\s+toolMeasuredFonts: /) : null]);
        // the About page with its own-code table: own-engines.json, the result files of its tools and their names
        if (p === '/en/about/' && /\{\{OWN_ENGINES\}\}/.test(fs.readFileSync(path.join(ROOT, 'content/en/_about.md'), 'utf8'))) {
          const oeIds = JSON.parse(fs.readFileSync(path.join(ROOT, 'own-engines.json'), 'utf8')).rows.map((x) => x.id);
          return bound([...ownFiles(p), 'own-engines.json'], [], oeIds.map((id) => R.key(id, 'name')), [], oeIds.map((id) => `research/${id}/*.csv`));
        }
        return bound(ownFiles(p), [], []);
      };
      // The last deploy's record (scripts/page-dates.mjs), when this run was given one, as the build of dist/ was: a page
      // that says what it said then has the recorded date, to the letter; every other page is held to its git dates below
      const PD = await import(require('url').pathToFileURL(path.join(ROOT, 'scripts/page-dates.mjs')).href);
      const record = PD.readRecord(process.env[PD.RECORD_ENV]), kept = [];
      const given = record ? `; this run was given the last deploy's record (${PD.RECORD_ENV}): was dist/ built with it?` : `; no record of the last deploy was given to this run (${PD.RECORD_ENV}): was dist/ built with one?`;
      const lastmods = {}; let exact = 0, bounded = 0, toolDated = 0;
      const origin = new URL(urls[0].match(/<loc>([^<]+)/)[1]).origin, urlOf = new Map(urls.map((u) => [new URL(u.match(/<loc>([^<]+)<\/loc>/)[1]).pathname, u]));
      for (const p of pages) { // the pages kept out of search too: their date is the one of manifest.json
        const out = OUT.includes(p), u = urlOf.get(p); assert.equal(!u, out, p + (out ? ': kept out of search, so not in sitemap.xml' : ': in sitemap.xml'));
        const loc = u ? u.match(/<loc>([^<]+)<\/loc>/)[1] : origin + p;
        assert.equal(new URL(loc).origin, origin, loc + ' same origin');
        const r = await fetch(base + p, { redirect: 'manual' }); const html = await r.text();
        assert.equal(r.status, 200, p + ' status'); assert.equal(r.headers.get('x-robots-tag'), null, p + ' X-Robots-Tag');
        assert.deepEqual(html.match(/<meta\b[^>]*name="[a-z-]*(?:robots|bot)[a-z-]*"[^>]*>/gi) || [], out ? ['<meta name="robots" content="noindex">'] : [], p + (out ? ': kept out of search: noindex, once' : ' noindex'));
        assert.equal(sel(html, /<link rel="canonical" href="([^"]+)"/), loc, p + ' canonical = loc');
        // hreflang links and the language menu only on a page with an English and a Korean version (PAIRED)
        assert.equal(/<link rel="alternate" hreflang=/.test(html) && /class="langs"/.test(html), PAIRED.includes(p), p + (PAIRED.includes(p) ? ': hreflang links and language menu (two versions)' : ': no hreflang links or language menu (one version)'));
        assert.ok(html.includes(p === '/en/sitemap/' ? '<a href="/en/sitemap/" aria-current="page">Site map</a>' : langOf(p) === 'ko' ? '<a href="/en/sitemap/" hreflang="en">사이트맵 (영어)</a>' : '<a href="/en/sitemap/">Site map</a>'), p + ': footer links the site map'); // on the site map itself, marked as the current page; from a Korean page, the English one marked
        const lm = u ? (u.match(/<lastmod>([^<]+)<\/lastmod>/) || [])[1] : siteList.lastmod[p]; lastmods[p] = lm;
        assert.ok(W3C.test(lm) && Date.parse(lm) <= Date.now() + 60e3, p + ' lastmod ' + lm);
        const own = ownFiles(p), was = PD.keptDate(record, p, html);
        if (was !== null) { assert.equal(lm, was, `${p}: the page says what it said in the last deploy, so its lastmod is the one recorded there${given}`); kept.push(p); }
        if (p === '/en/sitemap/') continue; // checked below: the newest date it shows
        const src = sourcesOf(p);
        if (was === null) { // dated by git (a page dated by the record is held to the recorded date above, and to its shown dates below)
          if (src.dirty) { assert.ok(Date.now() - Date.parse(lm) < 15 * 60e3, `${p}: uncommitted sources, lastmod ${lm} should be the build time`); continue; }
          assert.ok(Date.parse(lm) <= Date.parse(src.max), `${p}: lastmod ${lm} is later than the newest commit of its sources (${src.max})`);
          assert.ok(Date.parse(lm) >= Date.parse(src.rule), `${p}: lastmod ${lm} is EARLIER than the last change by the build's rule (${src.rule})`);
          assert.equal(lm, src.rule, `${p}: lastmod ${lm} = the date by the build's rule worked out here${given}`); bounded++;
          assert.ok(commits.has(lm) || Date.now() - Date.parse(lm) < 15 * 60e3, `${p}: lastmod ${lm} is neither a commit time nor this build`);
          for (const f of own) assert.ok(Date.parse(lm) >= Date.parse(gitT('log', '-1', '--format=%cI', '--', f)[0]), `${p}: lastmod ${lm} before the last commit of ${f}`);
        }
        if (/^\/en\/guides\/[^/]+\/$/.test(p)) {
          const ldm = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]).dateModified;
          const g = gitT('log', '-1', '--format=%cI', '--', own[0])[0];
          assert.ok((was !== null || lm === g) && lm === ldm && html.includes(`<time datetime="${lm}">`), `${p}: lastmod ${lm}, git ${g}, dateModified ${ldm}, visible date`); exact++;
        }
        if (PAGE_IDS.some((id) => p === `/${langOf(p)}/${id}/`)) { // tool pages show the same date as their lastmod (Korean: 마지막 수정, a ko-KR date)
          const ld0 = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
          assert.ok(ld0['@type'] === 'WebPage' && ld0.dateModified === lm && ld0.url === loc && ld0.inLanguage === langOf(p), `${p}: WebPage dateModified ${ld0.dateModified} = lastmod ${lm}, inLanguage ${ld0.inLanguage}`);
          const vis = html.match(langOf(p) === 'ko' ? /<p class="meta">[^]*?마지막 수정: <time datetime="([^"]+)">([^<]+)<\/time><\/p>/ : /<p class="meta">[^]*?Last updated: <time datetime="([^"]+)">([^<]+)<\/time><\/p>/);
          assert.ok(vis && vis[1] === lm && vis[2] === new Date(lm.slice(0, 10) + 'T00:00:00Z').toLocaleDateString(langOf(p) === 'ko' ? 'ko-KR' : 'en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }), `${p}: visible date = lastmod ${lm}`); toolDated++;
        }
      }
      // the site map page lists every other page once (the ones kept out of search too: it is for people), in the same
      // order, each with its lastmod as its date
      const smPage = (await get('/en/sitemap/')).text;
      const items = [...smPage.match(/<main[\s\S]*<\/main>/)[0].matchAll(/<li><a href="([^"]+)">([^<]+)<\/a><span>([^<]+)<\/span><span class="meta">[^<]*<time datetime="([^"]+)">[^<]+<\/time><\/span><\/li>/g)].map((m) => ({ p: m[1], name: m[2], desc: m[3], t: m[4] }));
      const enPages = pages.filter((p) => !KO_PAGES.includes(p));
      assert.deepEqual(items.map((x) => x.p), enPages.filter((p) => p !== '/en/sitemap/'), 'site map page lists the other English pages in order: ' + items.map((x) => x.p).join(' '));
      for (const x of items) { assert.equal(x.t, lastmods[x.p], x.p + ': date on the site map page = lastmod'); assert.ok(x.desc.length >= 40, x.p + ': one-line summary on the site map page'); }
      assert.equal(new Set(items.map((x) => x.desc)).size, items.length, 'site map summaries differ');
      const newest = items.map((x) => x.t).reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
      assert.equal(lastmods['/en/sitemap/'], newest, 'site map page lastmod is the newest date it shows');
      assert.ok(/<a href="\/sitemap\.xml">sitemap\.xml<\/a>/.test(smPage), 'site map page links sitemap.xml');
      const orphans = [];
      (function walk(dir, rel) { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(dir, e.name), rel + e.name + '/'); else if (e.name === 'index.html' && !locs.includes('/' + rel) && !OUT.includes('/' + rel) && !(rel === 'en/')) orphans.push('/' + rel); } })(DIST, '');
      assert.deepEqual(orphans, [], 'public pages missing from the sitemap (and not kept out of search)');
      const robots = (await get('/robots.txt')).text; assert.ok(robots.split('\n').includes(`Sitemap: ${new URL(sm.match(/<loc>([^<]+)/)[1]).origin}/sitemap.xml`), 'robots.txt Sitemap line');
      { // two languages (Korean pages since 2026-12-03, LANGS en and ko): hreflang on exactly the pages with both versions
        // (PAIRED); every set lists itself and the other version, one x-default = the English page, points only at pages
        // in the sitemap, is reciprocal and equals the page's <head> (Google: "Each language version must list itself as
        // well as all other language versions", developers.google.com/search/docs/specialty/international/localized-versions)
        const set = {}; const all = [];
        for (const u of urls) {
          const loc = u.match(/<loc>([^<]+)<\/loc>/)[1]; all.push(loc);
          set[loc] = [...u.matchAll(/^    <xhtml:link rel="alternate" hreflang="([^"]+)" href="([^"]+)"\/>$/gm)].map((m) => m[1] + ' ' + m[2]).sort();
          const head = [...(await get(new URL(loc).pathname)).text.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map((m) => m[1] + ' ' + m[2]).sort();
          assert.deepEqual(set[loc], head, loc + ': sitemap hreflang = page <head>');
        }
        let paired = 0;
        for (const [loc, alts] of Object.entries(set)) {
          const p = new URL(loc).pathname;
          assert.equal(alts.length > 0, PAIRED.includes(p), `${p}: hreflang ${alts.length ? 'on a page with one version' : 'missing on a page with two versions'}`);
          if (!alts.length) continue;
          paired++;
          assert.equal(alts.length, 3, p + ': en, ko and x-default');
          assert.ok(alts.some((a) => a.endsWith(' ' + loc)) && alts.filter((a) => a.startsWith('x-default ')).length === 1, loc + ': lists itself and one x-default');
          const xd = alts.find((a) => a.startsWith('x-default ')).split(' ')[1]; assert.ok(alts.includes('en ' + xd) && langOf(new URL(xd).pathname) === 'en', loc + ': x-default is the English page');
          assert.ok(alts.some((a) => a.startsWith('ko ') && langOf(new URL(a.split(' ')[1]).pathname) === 'ko'), loc + ': ko is the Korean page');
          for (const a of alts) { const h = a.split(' ')[1]; assert.ok(all.includes(h), `${loc}: alternate ${h} not in the sitemap`); assert.deepEqual(set[h], alts, `${loc} <-> ${h} not reciprocal`); }
          // the language menu: the other version linked with its hreflang, this one shown as text
          const html = (await get(p)).text, menu = html.match(/<nav class="langs" aria-label="([^"]+)">([\s\S]*?)<\/nav>/);
          const other = alts.find((a) => a.startsWith(langOf(p) === 'en' ? 'ko ' : 'en ')).split(' ')[1];
          assert.ok(menu && menu[1] === (langOf(p) === 'ko' ? '언어' : 'Language') && menu[2].includes(`<strong>${langOf(p).toUpperCase()}</strong>`) && menu[2].includes(`<a href="${new URL(other).pathname}" hreflang="${langOf(p) === 'en' ? 'ko' : 'en'}">`), p + ': language menu ' + (menu && menu[0]));
        }
        assert.equal(paired, PAIRED.length, 'pages with hreflang: the English and Korean home and the ' + KO_IDS.length + ' tools with a Korean page');
        assert.ok(set[all.find((l) => /\/en\/guides\/[^/]+\/$/.test(l))].length === 0, 'an untranslated guide carries no hreflang');
        results.push(`sitemap with two languages: ${paired} URLs with reciprocal hreflang (en, ko, x-default = English) equal to their <head> and a language menu, all other pages without`);
      }
      // a release build refuses commit dates it cannot vouch for (here: no git repository at all)
      const { spawnSync } = require('child_process'); const os = require('os');
      const r = spawnSync('node', [path.join(ROOT, 'build.mjs'), '--release'], { env: { ...process.env, SITE_URL: 'https://tabgarden.com', CONTACT_EMAIL: 'contact@example.com', OUT_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'tg-nogit-')), GIT_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'tg-nogitdir-')), SITEMAP_ALLOW_UNCOMMITTED: '' }, encoding: 'utf8' });
      assert.ok(r.status !== 0 && /sitemap lastmod cannot be trusted/.test(r.stderr), 'release without git history must fail: ' + r.status + ' ' + r.stderr.slice(0, 200));
      results.push(`sitemap dates: ${gitAsked} git questions, ${memo.size} asked of git (the rest answered from this section's own earlier answers)`);
      { // the same pages flagged, noindex and out of sitemap.xml, reached from every menu, the home page and the site map for
        // people, not shut by robots.txt; with copies of this build broken on purpose (tests/search-out.test.mjs)
        const so = spawnSync(process.execPath, [path.join(__dirname, 'search-out.test.mjs'), '--dist', DIST], { encoding: 'utf8', timeout: 120000 });
        assert.equal(so.status, 0, 'tests/search-out.test.mjs:\n' + so.stdout + so.stderr); results.push(so.stdout.trim().split('\n').pop());
      }
      results.push(`sitemap: ${pages.length} pages checked, ${urls.length} URLs in sitemap.xml and ${OUT.length} kept out of search (noindex); indented, in menu order, all 200 / canonical / indexable but those / unique, no orphan pages, hreflang only on the pages with two versions; lastmod W3C datetime on all, ${bounded} with committed sources = the date by the build's comment rule worked out here, between their own files' last commit and the newest commit of all their sources, ${exact} guides = git${record ? ' (or the record)' : ''} = dateModified = visible date, ${toolDated} tool pages lastmod = WebPage dateModified = visible date; ${record ? `${kept.length} pages say what they said in the last deploy and have exactly the date recorded there` : `no record of the last deploy given (${PD.RECORD_ENV})`}; site map page lists all with the same dates; robots.txt line; release without git history refused`);
    }
    const contact = (await get('/en/contact/')).text;
    if (!/contact address pending/.test(contact)) assert.ok(/href="mailto:/.test(contact), 'contact mailto link');
    // response headers from dist/_headers (tests/serve.cjs applies the path rules; host rules are checked as text)
    const hdr = fs.readFileSync(path.join(DIST, '_headers'), 'utf8');
    for (const line of ['/*', '  Strict-Transport-Security: max-age=31536000', '  X-Content-Type-Options: nosniff', '  Referrer-Policy: strict-origin-when-cross-origin', '  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()',
      'https://:project.pages.dev/*', 'https://:version.:project.pages.dev/*']) assert.ok(hdr.split('\n').includes(line), '_headers line: ' + line);
    // IndexNow key file (indexnow.json, build.mjs): body is exactly the key, plain text, noindex, not in the sitemap
    const IN_KEY = fs.existsSync(path.join(ROOT, 'indexnow.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, 'indexnow.json'), 'utf8')).key : '';
    assert.equal((hdr.match(/^\s+X-Robots-Tag: noindex$/gm) || []).length, IN_KEY ? 4 : 3, '_headers: noindex for both pages.dev rules, /research/ and the IndexNow key file');
    if (IN_KEY) {
      assert.match(IN_KEY, /^[0-9a-f]{32}$/, 'indexnow.json key');
      assert.ok(hdr.includes(`\n/${IN_KEY}.txt\n  Content-Type: text/plain; charset=utf-8\n  X-Robots-Tag: noindex\n`), '_headers: key file rule');
      const kr = await fetch(base + `/${IN_KEY}.txt`, { redirect: 'manual' }); const kt = await kr.text();
      assert.equal(kr.status, 200, 'IndexNow key file status'); assert.equal(kt, IN_KEY, 'IndexNow key file body = key, nothing else');
      assert.match(kr.headers.get('content-type') || '', /^text\/plain; charset=utf-8$/i, 'IndexNow key file type'); assert.equal(kr.headers.get('x-robots-tag'), 'noindex', 'IndexNow key file noindex');
      assert.ok(!fs.readFileSync(path.join(DIST, 'sitemap.xml'), 'utf8').includes(IN_KEY), 'IndexNow key file not in sitemap.xml');
      assert.deepEqual(fs.readdirSync(DIST).filter((f) => /^[0-9a-f]{32}\.txt$/.test(f)), [`${IN_KEY}.txt`], 'one key file at the root');
      results.push('IndexNow key file: 200 text/plain, body = key, noindex, not in sitemap.xml');
    }
    assert.ok(/^\/research\/\*\n  Content-Type: text\/plain; charset=utf-8\n  X-Robots-Tag: noindex$/m.test(hdr), '_headers: /research/ as plain text, noindex');
    assert.ok(!/includeSubDomains|preload/.test(hdr), 'HSTS starts without includeSubDomains/preload');
    const hres = await fetch(base + '/en/merge-pdf/');
    assert.equal(hres.headers.get('strict-transport-security'), 'max-age=31536000'); assert.equal(hres.headers.get('x-robots-tag'), null, 'no noindex on the main host');
    assert.ok(/http-equiv="Content-Security-Policy"/.test(await hres.text()), 'CSP stays in <meta>');
    // measured claims: home block, a line on every tool page, and the method page (in the sitemap, with its tables)
    assert.ok(/<section class="measured"[^>]*>[\s\S]*the 7 tools that were on the site then still finished[\s\S]*href="\/en\/how-we-measure\/"/.test(home), 'home measured block');
    for (const id of PAGE_IDS) assert.ok(/<p class="measured">[^<]*0 network requests[^<]*<a href="\/en\/how-we-measure\/">/.test((await get(`/en/${id}/`)).text), id + ' measured line');
    assert.ok(locs.includes('/en/how-we-measure/'), 'method page in sitemap');
    assert.ok((home.match(/local copy/g) || []).length === 1 && /tools added after that date were tested on a local copy first, and most of them on the live site later; each of their pages says where/.test(home) && /on the live site/.test(home) && /Five of the seven tool pages we measured on November 28 \(tools added later are not part of this count\)/.test(home) && /the 7 tools that were on the site then still finished/.test(home) && /on each of those 7 tools/.test(home) && !/all 7 tools/.test(home) && !/added after this test|six tools|6 tools/.test(home) && home.includes(MEASURED.toolKb) && home.includes(MEASURED.pdfToImagesKb) && home.includes(MEASURED.organizeKb) && home.includes(MEASURED.organizeRequests + ' requests'), 'home: live-site figures, PDF to Images and Organize PDF Pages with their own weight');
    assert.ok(/font data/.test((await get('/en/pdf-to-images/')).text.match(/<p class="measured">[^]*?<\/p>/)[0]), 'pdf-to-images line names the font-data exception');
    const hm = (await get('/en/how-we-measure/')).text;
    assert.ok(/before any advertising/.test(hm) && /7 of the 7 tools then on the site finished/.test(hm) && /Tools added after November 28, 2026 were measured on a local copy of this site before they were published\. Most of them were tested again on the live site on November 30, 2026, after they were published; each tool page says where its own figures come from\./.test(hm) && /Merge PDF loaded with 11 requests and 242\.3 KB and Organize PDF Pages with 14 requests and 758\.1 to 758\.2 KB/.test(hm) && !/all seven tools on the site|7 of 7 tools|local test|before publishing|added afterwards|23 pages/.test(hm) && /5 to 22/.test(hm) && /95 to 99/.test(hm) && /all 24 pages/.test(hm) && /11 Tab presses/.test(hm) && hm.includes(MEASURED.toolKb) && hm.includes(MEASURED.pdfToImagesKb) && hm.includes(MEASURED.organizeKb) && hm.includes(MEASURED.when) && !/\{\{M:/.test(hm) && (hm.match(/<table>/g) || []).length === 2 && /<th scope="row">/.test(hm), 'method page content');
    // source code link: footer of every page, about and method page, with the verify-live.sh note
    const SRC = 'href="https://github.com/CertainAmount/tabgarden"';
    for (const p of pages) assert.ok(/<footer>[\s\S]*href="https:\/\/github\.com\/CertainAmount\/tabgarden"[\s\S]*<\/footer>/.test((await get(p)).text), p + ' footer source link');
    const about = (await get('/en/about/')).text;
    for (const [n, h] of [['about', about], ['how-we-measure', hm]]) assert.ok(h.includes(SRC) && /verify-live\.sh/.test(h), n + ': source link and verify-live.sh');
    // the About page's table of the tools whose file code was written for this site (2026-12-22): rows, links, and counts of
    // result files and rows worked out again by git and Python's csv module (tests/own-engines.mjs)
    const oe = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'own-engines.mjs'), '--dist', DIST], { encoding: 'utf8', timeout: 120000 });
    assert.equal(oe.status, 0, 'tests/own-engines.mjs:\n' + oe.stdout + oe.stderr);
    results.push(oe.stdout.trim().split('\n').pop());
    assert.ok(!/iLovePDF|Smallpdf|PDF24|iLoveIMG/i.test(hm + home), 'other sites are not named on the site');
    // ``` blocks of a page's text (build.mjs md): drawn as a code box, the backticks not left as text (2026-12-11: the
    // pdf-to-text and mkv-default-track pages showed them, their sample lines run together into paragraphs)
    const fenced = [];
    for (const lang of ['en', 'ko']) for (const sub of ['', 'guides/']) {
      const dir = path.join(ROOT, 'content', lang, sub); if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md') && !x.startsWith('_'))) {
        const blocks = (fs.readFileSync(path.join(dir, f), 'utf8').match(/^```[\w-]*\s*$/gm) || []).length / 2; if (!blocks) continue;
        const p = `/${lang}/${sub}${f.slice(0, -3)}/`; const r = await get(p); if (r.status !== 200) continue; // a language not built
        const pres = [...r.text.matchAll(/<pre class="code" tabindex="0"><code>([^<]*)<\/code><\/pre>/g)].map((x) => x[1]);
        assert.equal(pres.length, blocks, `${p}: ${blocks} code blocks in its text, ${pres.length} drawn`);
        assert.ok(!/``/.test(r.text.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, '')), p + ': backticks of a ``` block left as text');
        fenced.push(p);
      }
    }
    assert.ok(fenced.length >= 2, 'pages with ``` blocks: ' + fenced.join(' '));
    { const wide = []; for (const p of pages) if (/<div class="with-toc toc-wide">/.test((await get(p)).text)) wide.push(p);
      assert.deepEqual(wide.sort(), [...TOC_WIDE].sort(), 'pages built with .toc-wide (the list beside the text from 1280 px): the fixed list TOC_WIDE');
      results.push(`.toc-wide: ${wide.length} pages, the fixed list (${wide.join(', ')})`); }
    results.push(`code blocks: ${fenced.length} pages (${fenced.join(', ')}), each block a <pre>, no \`\`\` left as text`);
  }
  // (out of siteChecks 2026-12-02 so the two halves can run in two jobs at once; both run in every scope)
  async function siteBuildChecks() {
    const pages = builtPages(DIST).all; // (the count in the line below)
    // release and ad-mode builds, written to a temp dir (dist/ stays the preview build that was tested)
    const { execFileSync } = require('child_process'); const os = require('os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-build-'));
    const env = { ...process.env, SITE_URL: 'https://tabgarden.com', CONTACT_EMAIL: 'contact@example.com', OUT_DIR: path.join(tmp, 'rel'), SITEMAP_ALLOW_UNCOMMITTED: '1', GIT_ANSWERS_DIR }; // tests run on a working tree; the real release builds a clean commit
    execFileSync('node', [path.join(ROOT, 'build.mjs'), '--release'], { env, stdio: 'pipe' });
    const relContact = fs.readFileSync(path.join(tmp, 'rel/en/contact/index.html'), 'utf8');
    assert.ok(/<!--email_off--><a href="mailto:contact@example\.com">contact@example\.com<\/a><!--\/email_off-->/.test(relContact), 'contact address wrapped in email_off');
    // Cloudflare would rewrite any address left outside email_off into "[email protected]" (needs JavaScript to read)
    let withMail = 0;
    for (const f of fs.readdirSync(path.join(tmp, 'rel'), { recursive: true }).map(String).filter((x) => x.endsWith('.html'))) {
      const h = fs.readFileSync(path.join(tmp, 'rel', f), 'utf8');
      if (/@[a-z0-9-]+\.[a-z]{2,}/i.test(h)) withMail++;
      // JSON-LD (home Organization email) is left out of this check: Cloudflare does not obfuscate addresses inside
      // <script> or <head> ("email addresses are not obfuscated when they appear in: … <script></script> … <head></head>",
      // developers.cloudflare.com/waf/tools/scrape-shield/email-address-obfuscation/, read 2026-11-30). The address
      // there must be the same one the page shows inside email_off.
      // Every address in any string of a JSON-LD block (email, contactPoint, description …) must be one the page shows.
      const shown = new Set([...h.matchAll(/<!--email_off--><a href="mailto:([^"]+)">/g)].map((m) => m[1].toLowerCase()));
      const strings = (v) => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);
      for (const m of h.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) for (const str of strings(JSON.parse(m[1]))) for (const e of str.match(/[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/gi) || []) assert.ok(shown.has(e.toLowerCase()), `${f}: JSON-LD address ${e} is not shown on the page`);
      const left = h.replace(/<!--email_off-->[\s\S]*?<!--\/email_off-->/g, '').replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, '').match(/[a-z0-9._-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/gi);
      assert.equal(left, null, `${f}: address outside email_off: ${left}`);
    }
    assert.ok(withMail >= 3, 'contact, privacy and about pages carry the address');
    const priv = fs.readFileSync(path.join(tmp, 'rel/en/privacy/index.html'), 'utf8');
    for (const h of ['Privacy contact', 'Retention', 'Destruction', 'Processors', 'Transfers outside Korea']) assert.ok(new RegExp(`<h2( id="s-[a-z0-9-]+")?>${h}</h2>`).test(priv), 'privacy section ' + h); /* id: the On this page list's anchor */
    assert.ok(!/\[CHECK\]|<!--(?!\/?email_off)/.test(priv), 'editor notes are not published');
    execFileSync('node', [path.join(ROOT, 'build.mjs')], { env: { ...env, ADSENSE_CLIENT: 'ca-pub-0000000000000000', OUT_DIR: path.join(tmp, 'ads') }, stdio: 'pipe' });
    const adTool = fs.readFileSync(path.join(tmp, 'ads/en/merge-pdf/index.html'), 'utf8');
    assert.ok(/adsbygoogle\.js\?client=ca-pub-0000000000000000/.test(adTool) && /google-adsense-account/.test(adTool), 'ad mode: Auto ads script and account meta');
    assert.ok(!/ad-slot/.test(adTool), 'ad mode: no manual ad slots during review');
    const adMap = fs.readFileSync(path.join(tmp, 'ads/en/sitemap/index.html'), 'utf8');
    assert.ok(!/adsbygoogle|google-adsense-account|googlesyndication/.test(adMap) && /http-equiv="Content-Security-Policy"/.test(adMap), 'ad mode: the site map page has no ad script and keeps its CSP');
    // page checklist item 13, judged in the page-checklist section: no ad script on a dead-end screen in ad mode
    adModeDeadEnds = /adsbygoogle|googlesyndication/.test(fs.readFileSync(path.join(tmp, 'ads/404.html'), 'utf8')) ? ['13-ads /404.html: the ad script is on the 404 page in ad mode'] : [];
    assert.equal(fs.readFileSync(path.join(tmp, 'ads/ads.txt'), 'utf8'), 'google.com, pub-0000000000000000, DIRECT, f08c47fec0942fa0\n');
    { // review (verify) mode from adsense.json: ads.txt + account meta for ownership, no ad script, CSP kept
      const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'adsense.json'), 'utf8'));
      assert.equal(fs.readFileSync(path.join(DIST, 'ads.txt'), 'utf8'), `google.com, ${cfg.publisher}, DIRECT, f08c47fec0942fa0\n`, 'verify mode: ads.txt');
      for (const f of ['index.html', 'en/merge-pdf/index.html', 'en/sitemap/index.html']) {
        const h = fs.readFileSync(path.join(DIST, f), 'utf8');
        assert.ok(h.includes(`<meta name="google-adsense-account" content="ca-${cfg.publisher}">`) && !/adsbygoogle|googlesyndication/.test(h) && /http-equiv="Content-Security-Policy"/.test(h), 'verify mode: ' + f);
      }
      results.push('adsense verify mode: ads.txt and account meta on every page, no ad script, CSP kept');
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    results.push('site checks: 404, redirects, icons, manifest, metadata, JSON-LD ok (' + pages.length + ' pages); _headers (HSTS, nosniff, referrer, permissions, pages.dev noindex); measured block, tool lines, method page; release build email_off and privacy sections; ad mode without manual slots, site map page without ads');
  }

  // axe-core (0 violations, light and dark) and a keyboard-only path to the file input and through a run.
  async function a11yChecks() {
    const axeSrc = fs.readFileSync(AXE, 'utf8');
    // Light and dark at the default desktop size, then light again as a 360 px phone: a wide table only overflows
    // (and needs a focusable scroll region, axe scrollable-region-focusable) on a narrow screen. That rule missed a
    // new uncaptioned table on organize-pdf at the default size (live 360 px run, improve/data/round13-pagesize/LIVE.md).
    const PHONE = { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 };
    for (const [scheme, phone] of [['light', false], ['dark', false], ['light', true]]) {
      const ctx = await browser.newContext({ colorScheme: scheme, ...(phone ? PHONE : {}) });
      // every built page (all tools, guides, legal pages) plus the 404 page
      const pages = ['/', '/this-page-does-not-exist-zz9'];
      (function walk(dir, rel) { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(dir, e.name), rel + e.name + '/'); else if (e.name === 'index.html' && (rel.startsWith('en/') && rel !== 'en/' || rel.startsWith('ko/'))) pages.push('/' + rel); } })(DIST, '');
      for (const p of pages) {
        const pg = await ctx.newPage();
        // every page opens (200; the 404 page 404) without a script error or console error before axe is put in (axe's
        // own tag is refused by the CSP and logs one): the light check of every tool page that runs in every scope
        const said = []; pg.on('pageerror', (e) => said.push(String(e))); pg.on('console', (m) => { if (m.type() === 'error') said.push(m.text()); });
        const res = await pg.goto(base + p, { waitUntil: 'load' });
        assert.equal(res && res.status(), p.startsWith('/this-page-does-not-exist') ? 404 : 200, `${p}: status`);
        const nf = p.startsWith('/this-page-does-not-exist'); // (Chromium logs the 404 of the page itself)
        assert.deepEqual(said.filter((x) => !(nf && /^Failed to load resource: the server responded with a status of 404/.test(x))), [], `${p} (${scheme}${phone ? ' 360px' : ''}): errors while the page opened`);
        pg.removeAllListeners('console'); pg.removeAllListeners('pageerror');
        await pg.addScriptTag({ content: axeSrc }).catch(async () => pg.evaluate(axeSrc));
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target.join(' ')}`)));
        assert.deepEqual(v, [], `axe ${scheme}${phone ? ' 360px' : ''} ${p}: ${v.join(" | ")}`);
        await pg.close();
      }
      await ctx.close();
    }
    const ctx = await browser.newContext({ acceptDownloads: true });
    const pg = await ctx.newPage();
    const pgPickers = pickers(pg);
    pg.on('pageerror', (e) => errors.push(`kbd: ${e}`));
    await pg.goto(`${base}/en/merge-pdf/`, { waitUntil: 'networkidle' });
    const active = () => pg.evaluate(() => { const e = document.activeElement; return e === document.body ? 'BODY' : `${e.tagName}#${e.id}.${e.className}|${e.getAttribute('aria-label') || e.textContent.trim().slice(0, 30)}`; });
    await pg.keyboard.press('Tab');
    assert.ok(/^A#\.skip/.test(await active()), 'first Tab is the skip link');
    await pg.keyboard.press('Enter');
    let reached = 0;
    for (let i = 1; i <= 5; i++) { await pg.keyboard.press('Tab'); if (/^INPUT#file/.test(await active())) { reached = i; break; } }
    assert.ok(reached, 'file input reachable by Tab after the skip link');
    // Both keys must open the native picker. Each key gets the first picker of a fresh page: right after a
    // cancelled picker, Chromium sometimes ignores the next one (2 of 8 runs timed out when Enter followed Space
    // on the same page), which made this test flaky without saying anything about the site.
    // (A second cause was found later: the race described at pickers() at the top of this file.)
    const openPicker = async (p, pk, key) => {
      await p.focus('#file');
      const chooser = pk.next();
      await p.keyboard.press(key);
      return chooser;
    };
    { const sp = await ctx.newPage(); const spPickers = pickers(sp); await sp.goto(`${base}/en/merge-pdf/`, { waitUntil: 'networkidle' }); await (await openPicker(sp, spPickers, 'Space')).setFiles([]); await sp.close(); }
    await (await openPicker(pg, pgPickers, 'Enter')).setFiles([path.join(FIX, 'two.pdf'), path.join(FIX, 'three.pdf')]);
    await pg.waitForSelector('#filelist li');
    assert.equal(await pg.locator('button', { hasText: 'Remove' }).first().getAttribute('aria-label'), 'Remove: two.pdf');
    await pg.getByRole('button', { name: 'Down: two.pdf' }).focus();
    await pg.keyboard.press('Enter');
    assert.equal(await pg.$eval('#filelist li:last-child .fname', (e) => e.textContent.split(' · ')[0]), 'two.pdf', 'moved down');
    assert.ok((await active()).includes('Down: two.pdf'), 'focus stays on the moved file\'s button');
    await pg.focus('#run');
    await pg.keyboard.press('Enter');
    await pg.waitForSelector('#status.ok', { timeout: 30000 });
    assert.ok(/^P#status/.test(await active()), 'focus on status after run, got ' + await active());
    await pg.keyboard.press('Tab');
    assert.ok(/^A#\.dl/.test(await active()), 'next Tab reaches the download link');
    const dl = pg.waitForEvent('download');
    await pg.keyboard.press('Enter');
    assert.equal((await dl).suggestedFilename(), 'three-merged.pdf', 'named after the first file in the list');
    await ctx.close();
    { // the shared file list with many files (src/common.js filePicker, 2026-12-03): rows are kept and changed one by one,
      // not drawn again as a whole; past the first 200 new rows the rest come in steps; Remove, Up and Down act on the
      // row's place when pressed; a name with a right-to-left mark (U+202E) is shown in <bdi>, apart from the size
      const lc = await browser.newContext(), lp = await lc.newPage();
      lp.on('pageerror', (e) => errors.push(`file list: ${e}`));
      await lp.goto(`${base}/en/merge-split-ics/`, { waitUntil: 'networkidle' });
      const ics = Buffer.from('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART:20260101T000000Z\r\nSUMMARY:x\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
      const N = 450, rtl = 'evil‮gpj.ics';
      const names0 = Array.from({ length: N }, (_, i) => (i === 7 ? rtl : `cal-${String(i).padStart(3, '0')}.ics`));
      await lp.setInputFiles('#file', names0.map((name) => ({ name, mimeType: 'text/calendar', buffer: ics })));
      const rowsNow = () => lp.$$eval('#filelist li', (l) => l.length);
      for (let k = 0; k < 400 && (await rowsNow()) < N; k++) await lp.waitForTimeout(50);
      const shown = () => lp.$$eval('#filelist .fname', (l) => l.map((e) => e.textContent.split(' · ')[0]));
      assert.deepEqual(await shown(), names0, `file list: all ${N} rows, in the order chosen`);
      assert.deepEqual(await lp.$eval('#filelist li:nth-child(8) .fname', (e) => { const b = e.querySelector('bdi'); return [!!b && b.textContent, b && getComputedStyle(b).unicodeBidi, e.lastChild.nodeType === 3 && e.lastChild.textContent.startsWith(' · ')]; }), [rtl, 'isolate', true], 'file list: a name with U+202E in <bdi> (isolated), the size outside it');
      await lp.click('#filelist li:nth-child(3) [data-action=remove]');
      const names1 = names0.filter((_, i) => i !== 2);
      assert.deepEqual(await shown(), names1, 'file list: Remove on row 3 takes out that file only');
      assert.ok((await lp.$eval('#status', (e) => e.textContent)).includes(`${N - 1}`), 'file list: the count after Remove');
      await lp.click('#filelist li:nth-child(300) [data-action=up]');
      const names2 = names1.slice(); [names2[298], names2[299]] = [names2[299], names2[298]];
      assert.deepEqual(await shown(), names2, 'file list: Up on row 300 moves that file to 299');
      assert.equal(await lp.evaluate(() => document.activeElement && document.activeElement.getAttribute('aria-label')), `Up: ${names2[298]}`, 'file list: focus stays on the moved file\'s Up');
      for (let k = 0; k < N && (await rowsNow()) > 1; k++) await lp.click('#filelist li:first-child [data-action=remove]');
      assert.deepEqual(await lp.$$eval('#filelist li button', (l) => l.map((b) => b.dataset.action)), ['remove'], 'file list: one file left, no Up or Down');
      await lp.setInputFiles('#file', [{ name: 'more.ics', mimeType: 'text/calendar', buffer: ics }]);
      assert.deepEqual(await lp.$$eval('#filelist li', (l) => l.map((li) => [...li.querySelectorAll('button')].map((b) => b.dataset.action).join(','))), ['up,down,remove', 'up,down,remove'], 'file list: two files, Up and Down on both again');
      await lc.close();
      results.push(`file list: ${N} files listed in order (the rows past 200 in steps), Remove and Up on rows 3 and 300 act there, U+202E name isolated in <bdi>, Up and Down only with two files or more`);
    }
    results.push(`a11y: every page opened with status 200 (404 page 404) and no script or console error, axe 0 violations (all pages x light/dark, and light at 360 px); keyboard: skip link, file input after ${reached} Tab(s), Enter/Space open picker, named row buttons, focus kept, status focused, download by Enter`);
  }


  // ---------- page options, paste, no-enlarge, offline, touch targets, Blob URLs, headers ----------
  const pageBoxes = async (buf) => (await PDFDocument.load(buf)).getPages().map((p) => [p.getWidth(), p.getHeight()].map((v) => Math.round(v * 100) / 100));
  // where the image was drawn on page i: the translate (1 0 0 1 x y cm) and scale (w 0 0 h 0 0 cm) operators
  const drawBox = async (buf, i = 0) => {
    const zlib = require('zlib');
    const d = await PDFDocument.load(buf);
    const node = d.getPage(i).node;
    let c = d.context.lookup(node.Contents());
    if (c.asArray) c = d.context.lookup(c.asArray()[c.asArray().length - 1]);
    const raw = Buffer.from(c.contents);
    const txt = (c.dict.toString().includes('FlateDecode') ? zlib.inflateSync(raw) : raw).toString('latin1');
    const nums = [...txt.matchAll(/(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) cm/g)].map((m) => m.slice(1).map(Number));
    const tr = nums.find((n) => n[0] === 1 && n[3] === 1 && (n[4] || n[5])) || [1, 0, 0, 1, 0, 0];
    const sc = nums.find((n) => n[0] !== 1 || n[3] !== 1);
    return [tr[4], tr[5], sc[0], sc[3]].map((v) => Math.round(v * 100) / 100);
  };
  const near = (got, want, what) => assert.ok(got.length === want.length && got.every((v, i) => Math.abs(v - want[i]) < 0.02), `${what}: got ${got}, want ${want}`);
  async function optionsOfflineChecks() {
    // page size, orientation and margin (points: A4 595.28 x 841.89, Letter 612 x 792; margins 24 / 54)
    if (runsTool('images-to-pdf')) await tool('en', 'images-to-pdf', ['a.jpg'], async (pg) => { await pg.selectOption('#pagesize', 'a4'); assert.equal(await pg.inputValue('#margin'), 'narrow', 'A4 keeps the old 24 pt margin by default'); assert.equal(await pg.inputValue('#orientation'), 'portrait'); },
      async (b) => { assert.deepEqual(await pageBoxes(b[0].buf), [[595.28, 841.89]]); near(await drawBox(b[0].buf), [24, 215.72, 547.28, 410.46], 'A4 narrow'); });
    if (runsTool('images-to-pdf')) await tool('en', 'images-to-pdf', ['a.jpg', 'b.png'], async (pg) => { await pg.selectOption('#pagesize', 'letter'); await pg.selectOption('#orientation', 'landscape'); await pg.selectOption('#margin', 'none'); },
      async (b) => { assert.deepEqual(await pageBoxes(b[0].buf), [[792, 612], [792, 612]]); near(await drawBox(b[0].buf, 0), [0, 9, 792, 594], 'Letter landscape p1'); near(await drawBox(b[0].buf, 1), [260, 0, 272, 612], 'Letter landscape p2'); });
    if (runsTool('images-to-pdf')) await tool('en', 'images-to-pdf', ['a.jpg', 'b.png'], async (pg) => { await pg.selectOption('#pagesize', 'a4'); await pg.selectOption('#orientation', 'auto'); await pg.selectOption('#margin', 'wide'); },
      async (b) => { assert.deepEqual(await pageBoxes(b[0].buf), [[841.89, 595.28], [595.28, 841.89]]); const [x, y, w, h] = await drawBox(b[0].buf, 1); assert.ok(Math.abs(h - (841.89 - 108)) < 0.02 && Math.abs(y - 54) < 0.02, `wide margin: ${[x, y, w, h]}`); });
    if (runsTool('images-to-pdf')) await tool('en', 'images-to-pdf', ['a.jpg'], async (pg) => { assert.ok(await pg.$eval('#orientation', (e) => e.closest('label').hidden), 'orientation hidden for image-sized pages'); await pg.selectOption('#margin', 'wide'); },
      async (b) => { assert.deepEqual(await pageBoxes(b[0].buf), [[908, 708]]); near(await drawBox(b[0].buf), [54, 54, 800, 600], 'fit wide'); });
    // default output unchanged: image-sized page, image at 0,0
    if (runsTool('images-to-pdf')) await tool('en', 'images-to-pdf', ['a.jpg'], null, async (b) => { assert.deepEqual(await pageBoxes(b[0].buf), [[800, 600]]); near(await drawBox(b[0].buf), [0, 0, 800, 600], 'default'); });
    // resize: do not enlarge
    if (runsTool('resize-image')) await tool('en', 'resize-image', ['b.png'], async (pg) => { await pg.fill('#width', '1200'); await pg.check('#noup'); }, async (b, st) => { assert.deepEqual(pngSize(b[0].buf), [400, 900]); assert.ok(/b\.png is already smaller than the size you chose, so it keeps its size of 400 × 900 pixels\./.test(st), st); });
    if (runsTool('resize-image')) await tool('en', 'resize-image', ['b.png'], (pg) => pg.fill('#width', '200'), async (b) => assert.deepEqual(pngSize(b[0].buf), [200, 450]));
    if (runsTool('images-to-pdf') || runsTool('split-pdf')) { // paste (Ctrl+V): an image from the clipboard, a PDF file from the clipboard, and plain text left alone
      const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`paste: ${e}`));
      await pg.goto(`${base}/en/images-to-pdf/`, { waitUntil: 'networkidle' });
      const pasteImage = () => pg.evaluate(async () => {
        const c = document.createElement('canvas'); c.width = 30; c.height = 20; c.getContext('2d').fillRect(0, 0, 30, 20);
        const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
        const dt = new DataTransfer(); dt.items.add(new File([blob], 'image.png', { type: 'image/png' }));
        document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      });
      await pasteImage(); await pasteImage();
      assert.deepEqual(await pg.$$eval('#filelist .fname', (l) => l.map((e) => e.textContent.split(' · ')[0])), ['pasted-1.png', 'pasted-2.png']);
      assert.equal(await pg.getAttribute('#run', 'aria-disabled'), null, 'Start available after paste');
      await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      await ctx.close();
      const ctx2 = await browser.newContext(); const p2 = await ctx2.newPage();
      await p2.goto(`${base}/en/split-pdf/`, { waitUntil: 'networkidle' });
      const b64 = fs.readFileSync(path.join(FIX, 'three.pdf')).toString('base64');
      await p2.focus('#ranges');
      await p2.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/plain', '1-2'); document.getElementById('ranges').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); });
      assert.equal(await p2.$$eval('#filelist li', (l) => l.length), 0, 'a text paste adds no file');
      await p2.evaluate((b) => { const u = Uint8Array.from(atob(b), (c) => c.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([u], 'three.pdf', { type: 'application/pdf' })); document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, b64);
      assert.deepEqual(await p2.$$eval('#filelist .fname', (l) => l.map((e) => e.textContent.split(' · ')[0])), ['three.pdf']);
      await ctx2.close();
      results.push('paste: 2 clipboard images named pasted-1/2.png and converted; clipboard PDF added on split-pdf; text paste ignored');
    }
    if (runsTool('compress-image')) { // Start is disabled until a file is chosen, with a visible reason that is also its description
      const ctx = await browser.newContext(); const pg = await ctx.newPage();
      await pg.goto(`${base}/en/compress-image/`, { waitUntil: 'networkidle' });
      assert.equal(await pg.getAttribute('#run', 'aria-disabled'), 'true'); assert.equal(await pg.isVisible('#run-hint'), true);
      assert.equal(await pg.getAttribute('#run', 'aria-describedby'), 'run-hint');
      assert.ok(await pg.$eval('.picker', (e) => e.classList.contains('primary')), 'choose button is the main button before a file');
      // still reachable by Tab; pressing it only repeats the hint
      await pg.focus('#file');
      for (let i = 0; i < 5 && await pg.evaluate(() => document.activeElement.id) !== 'run'; i++) await pg.keyboard.press('Tab'); // past the options
      assert.equal(await pg.evaluate(() => document.activeElement.id), 'run', 'Start is in the Tab order without a file');
      await pg.keyboard.press('Enter');
      assert.equal(await pg.$eval('#status', (e) => e.textContent), 'Start is available once you have chosen a file.');
      assert.equal(await pg.$$eval('#output > *', (l) => l.length), 0);
      await pg.setInputFiles('#file', [path.join(FIX, 'a.jpg')]);
      assert.equal(await pg.getAttribute('#run', 'aria-disabled'), null); assert.equal(await pg.getAttribute('#run', 'aria-describedby'), null, 'no description once ready');
      assert.equal(await pg.isVisible('#run-hint'), false);
      assert.ok(await pg.$eval('.picker', (e) => !e.classList.contains('primary')), 'Start is the main button once a file is chosen');
      await pg.click('button[data-action="remove"]');
      assert.equal(await pg.getAttribute('#run', 'aria-disabled'), 'true', 'unavailable again when the list is empty');
      await ctx.close();
      results.push('start button: aria-disabled with visible hint until a file is chosen, reachable by Tab, Enter repeats the hint');
    }
    if (runsTool('pdf-to-images')) { // the PDF engine's worker cannot be fetched (connection lost before the preload): a sentence, not an endless "Working…"; Start works again once it can load
      const ctx = await browser.newContext(); const pg = await ctx.newPage();
      const block = (r) => r.abort('internetdisconnected');
      const PDFJS_FILES = /\/pdf(\.worker)?\.min\.[0-9a-f]{10}\.h\.mjs/; // both PDF.js files: a failed module download must not stick (retry uses a new URL)
      await ctx.route(PDFJS_FILES, block);
      await pg.goto(`${base}/en/pdf-to-images/`, { waitUntil: 'load' });
      await pg.waitForTimeout(1500);
      await pg.setInputFiles('#file', [path.join(FIX, 'two.pdf')]);
      const t0 = Date.now();
      await pg.click('#run');
      await pg.waitForSelector('#status.ok, #status.err', { timeout: 10000 });
      const failMs = Date.now() - t0;
      const msg = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
      assert.ok(/err/.test(msg) && /The PDF engine of this page could not be loaded, so nothing was converted\. Check your internet connection, then press Start again/.test(msg), msg);
      assert.equal(await pg.isEnabled('#run'), true, 'Start usable again after the failure');
      await ctx.unroute(PDFJS_FILES, block);
      await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await pg.$$eval('#output a.dl', (a) => a.length), 3, 'retry converts (2 pages + ZIP)');
      await ctx.close();
      results.push(`pdf-to-images: worker fetch blocked -> sentence after ${failMs} ms, Start usable, retry after reconnect works`);
    }
    if (runsTool('pdf-to-images')) { // a PDF with a non-embedded CJK font: online it downloads CMap data and draws the text; offline it says some text may be missing
      const dark = (pg) => pg.evaluate(async () => { const bl = await (await fetch(document.querySelector('#output a.dl').href)).blob(); const bm = await createImageBitmap(bl); const c = new OffscreenCanvas(bm.width, bm.height); const x = c.getContext('2d'); x.drawImage(bm, 0, 0); const d = x.getImageData(0, 0, bm.width, bm.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 128) n++; return n; });
      const res = {};
      for (const offline of [false, true]) {
        const ctx = await browser.newContext(); const pg = await ctx.newPage();
        await pg.goto(`${base}/en/pdf-to-images/`, { waitUntil: 'networkidle' }); await pg.waitForTimeout(1000);
        const tried = [];
        if (offline) await ctx.setOffline(true);
        await ctx.route('**/*', (r) => { tried.push(new URL(r.request().url()).pathname); return offline ? r.abort('internetdisconnected') : r.continue(); });
        await pg.setInputFiles('#file', [path.join(FIX, 'cjk-nofont.pdf')]);
        await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
        const st = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
        res[offline ? 'offline' : 'online'] = { st, tried, dark: await dark(pg) };
        await ctx.close();
      }
      assert.ok(res.online.tried.some((p) => /\/cmaps\.[0-9a-f]{10}\/UniJIS-UCS2-H\.bcmap$/.test(p)) && !/notes/.test(res.online.st), 'online: CMap fetched, no note: ' + JSON.stringify(res.online));
      assert.ok(/\bok\b/.test(res.offline.st) && /Some text in cjk-nofont\.pdf uses a font that is not inside the PDF/.test(res.offline.st), 'offline note: ' + res.offline.st);
      assert.ok(res.online.dark > res.offline.dark * 2, `CJK text drawn online only (${res.online.dark} vs ${res.offline.dark} dark pixels)`);
      results.push(`pdf-to-images non-embedded CJK font: online fetches ${res.online.tried.length} CMap file(s) and draws the text; offline finishes with a "text may be missing" note`);
    }
    if (runsTool('split-pdf')) { // previous results are freed: a second run revokes the first run's Blob URLs
      const ctx = await browser.newContext(); const pg = await ctx.newPage();
      await pg.goto(`${base}/en/split-pdf/`, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', [path.join(FIX, 'three.pdf')]); await pg.check('#each');
      await pg.click('#run'); await pg.waitForSelector('#status.ok');
      const first = await pg.$$eval('#output a.dl', (as) => as.map((a) => a.href));
      assert.equal(await pg.evaluate((h) => fetch(h).then(() => 'ok', () => 'revoked'), first[0]), 'ok');
      // statuses announced during a run: start, about every 10 %, end; the n/N counter is aria-hidden
      await pg.evaluate(() => { window.__st = []; new MutationObserver(() => window.__st.push(document.getElementById('status').textContent)).observe(document.getElementById('status'), { childList: true, characterData: true, subtree: true }); });
      await pg.click('#run'); await pg.waitForSelector('#status.ok');
      const st = await pg.evaluate(() => window.__st);
      assert.ok(st.every((t) => /^(Working…( \d+%)?|Done again \(run 2\)\.( Your browser usually starts saving \S+\.zip now, one ZIP with all \d+ files; if it does not, use the link below\. Each file also has its own link\.)?)$/.test(t)) && st.length <= 12, 'status texts: ' + JSON.stringify(st));
      assert.ok(st.at(-1).startsWith('Done again (run 2).'), 'the second run ends with its own sentence: ' + st.at(-1));
      assert.equal(await pg.getAttribute('#progress', 'aria-hidden'), 'true');
      for (const h of first) assert.equal(await pg.evaluate((x) => fetch(x).then(() => 'ok', () => 'revoked'), h), 'revoked', 'old Blob URL revoked');
      const links = await pg.$$eval('#output a.dl', (as) => as.map((a) => a.getAttribute('download')));
      assert.equal(links.length, 4); assert.ok(links[0].endsWith('.zip'), 'ZIP is the first link: ' + links);
      await ctx.close();
      results.push(`results: old Blob URLs revoked on re-run (${first.length}), ZIP first, status announcements ${st.length}`);
    }
    if (runsTool('split-pdf')) { // only finished runs are counted: error -> success -> success says "Done." then "Done again (run 2)."
      const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage(); const got = [];
      await pg.goto(`${base}/en/split-pdf/`, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', [path.join(FIX, 'corrupt.pdf')]);
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      got.push(await pg.$eval('#status', (e) => e.className + ' ' + e.textContent));
      assert.ok(/\berr\b/.test(got[0]) && /corrupt\.pdf could not be read as a PDF/.test(got[0]), 'first run: error ' + got[0]);
      assert.equal(await pg.$eval('#run', (e) => e.textContent), 'Start', 'after an error the label stays Start');
      await pg.setInputFiles('#file', [path.join(FIX, 'three.pdf')]); await pg.fill('#ranges', '2');
      for (const want of [/^Done\. Your browser/, /^Done again \(run 2\)\. Your browser/]) {
        await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
        const st = await pg.$eval('#status', (e) => e.textContent); got.push(st);
        assert.ok(want.test(st), `run count after an error: ${JSON.stringify(st)} does not match ${want}`);
      }
      await ctx.close();
      results.push('run count: error -> "Done." -> "Done again (run 2)." (a failed run is not counted)');
    }
    { // touch targets 48 px at 360 px wide, no sideways page scroll, results scrolled into view
      // Controls a chosen file brings into the tool box that sit in a box scrolled sideways with their middle past the right
      // edge of the screen: the page itself had no sideways scroll while MKV Default Track's Default and Forced were off a
      // 360 px screen (2026-12-10). Frozen at the counts of 2026-12-11 (improve/data/2026-12-12-cls-after-file,
      // controls_off_right): a tool may have at most its count here, a tool not here none. MKV's 5 Name fields (mkt-0-1-name
      // to mkt-0-5-name) were the only ones; on a phone its rows are cards since 2026-12-12, so none is left
      const OFF_RIGHT_OK = {}, offRightSeen = {};
      // A select narrower than its longest choice cuts that choice's words when it is the one shown, and a closed select
      // has no scroll width to say so: each visible select of the tool box is measured against a copy of it without width
      // limits, before a file and after the phone files (Crop & Rotate Image and Unmerge Cells and Fill, 2026-12-03 and
      // 2026-12-12: the second time of this kind). Frozen at the cut selects of 2026-12-12 (ids, numbers as #): a tool may
      // have only these, and each must still be cut, so the list only shrinks (a select fixed is taken off it)
      const SELECT_CUT_OK = { 'fix-zip-file-names': ['zn-enc'], 'fix-csv-for-excel': ['cx-enc'], 'xml-to-excel': ['xe-row'], 'vcf-to-excel': ['vc-enc'], 'split-csv-for-excel': ['cx-enc'], 'excel-to-vcf': ['ev-col-#', 'ev-head'], 'merge-epub': ['me-cover'] }; // 2026-12-13: cx-out, vc-out, sc-out, ic-out, ic-rows, mt-format and ev-ver became round buttons (src/common.js pickOne)
      const cutSelects = () => { const bad = []; for (const s of document.querySelectorAll('main > .tool select')) { if (!s.checkVisibility()) continue; const c = s.cloneNode(true); c.removeAttribute('id'); c.removeAttribute('name'); c.style.cssText = 'position:absolute;left:0;top:0;max-width:none;min-width:0;width:auto;visibility:hidden'; s.parentElement.append(c); const need = c.getBoundingClientRect().width; c.remove(); if (need > s.getBoundingClientRect().width + 0.5) bad.push((s.id || s.name || s.className).replace(/\d+/g, '#')); } return [...new Set(bad)].sort(); };
      const selectCutSeen = {};
      const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }); const pg = await ctx.newPage();
      // While a task runs the results are hidden (src/common.js run, style.css .output.in-run); what says how far it has got
      // and what stops it must not be: every button named Stop or Cancel in #output, the live region beside it, and all of
      // a counted line (src/heavy.js progressLine, .live-line) are looked at each time #output changes during the run and
      // must be visible (review 2026-12-11: three tools' Stop could not be clicked). A line made by hand: class live-line
      await ctx.addInitScript(() => {
        window.__hiddenLive = [];
        const look = () => { const out = document.getElementById('output'); if (!out || !out.classList.contains('in-run')) return;
          const btns = [...out.querySelectorAll('button')].filter((b) => /^(stop|cancel)$/i.test(b.textContent.trim()) || b.closest('.live-line'));
          const live = [...out.querySelectorAll('.live-line [aria-live]'), ...btns.flatMap((b) => [...(b.parentElement ? b.parentElement.querySelectorAll(':scope > [aria-live]') : [])])];
          for (const e of [...live, ...btns]) if (getComputedStyle(e).visibility !== 'visible') { const n = e.id || e.tagName.toLowerCase() + (e.getAttribute('aria-live') ? '[aria-live]' : ''); if (!window.__hiddenLive.includes(n)) window.__hiddenLive.push(n); } };
        new MutationObserver(look).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
      });
      const hiddenLiveSeen = [];
      for (const id of TOOL_IDS) { if (!runsTool(id)) continue; // (a scope's tools only: E2E_SCOPE)
        await pg.goto(`${base}/en/${id}/`, { waitUntil: 'networkidle' });
        assert.deepEqual(await pg.evaluate(cutSelects), [], `${id} at 360 px before a file: a select narrower than its longest choice (its words cut)`);
        const f = toolFiles(id, 'mobile');
        await pg.setInputFiles('#file', f);
        if (id === 'split-pdf') await pg.check('#each');
        await toolSetup(pg, id);
        { // (each box scrolled back to its start first, as a person sees it: a setup click can scroll one)
          const off = await WAIT.settled(pg, () => { const vw = document.documentElement.clientWidth;
            for (const x of document.querySelectorAll('main > .tool *')) if (x.scrollLeft) x.scrollLeft = 0;
            const scroller = (e) => { for (let x = e.parentElement; x && !x.matches('main'); x = x.parentElement) { const o = getComputedStyle(x).overflowX; if ((o === 'auto' || o === 'scroll') && x.scrollWidth > x.clientWidth) return x; } return null; };
            return [...document.querySelectorAll('main > .tool :is(input:not([type=file]):not([type=hidden]), select, button, textarea)')].filter((e) => e.checkVisibility()).filter((e) => { const r = e.getBoundingClientRect(); return (r.left + r.right) / 2 > vw && scroller(e); }).map((e) => e.id || e.name || e.className || e.tagName); }, undefined, { minMs: 800 }); // (minMs: a tool that draws its options once it has read the file)
          assert.ok(off.length <= (OFF_RIGHT_OK[id] || 0), `${id}: ${off.length} controls past the right edge of a 360 px screen in a box scrolled sideways (${off.slice(0, 6).join(', ')}); allowed ${OFF_RIGHT_OK[id] || 0}`);
          offRightSeen[id] = off.length;
          const cut = await pg.evaluate(cutSelects), ok = (SELECT_CUT_OK[id] || []).slice().sort();
          assert.deepEqual(cut, ok, `${id} at 360 px after its file: selects narrower than their longest choice (words cut) ${JSON.stringify(cut)}, frozen ${JSON.stringify(ok)}: a new one is to be fixed (round buttons, a row of its own), one fixed is to come off SELECT_CUT_OK`);
          if (cut.length) selectCutSeen[id] = cut;
        }
        await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
        const hiddenLive = await pg.evaluate(() => window.__hiddenLive);
        assert.deepEqual(hiddenLive, [], `${id}: a live region or a Stop button in the results was hidden while the task ran`);
        hiddenLiveSeen.push(id);
        // the results are scrolled into view one frame after the status line (src/common.js run(), layout shift): poll up to 1 s
        for (let t = Date.now(); Date.now() - t < 1000 && !(await pg.$eval('#output a.dl', (a) => { const r = a.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }).catch(() => false)); await pg.waitForTimeout(50));
        const m = await pg.evaluate(() => {
          const small = [...document.querySelectorAll('.tools-nav a, .picker, #run, .options label, .options select, .options input:not([type=checkbox]), .filelist button, #output a.dl')]
            .filter((e) => e.getClientRects().length && e.checkVisibility()).map((e) => [e.tagName + '.' + e.className + ' ' + (e.getAttribute('aria-label') || e.textContent).trim().slice(0, 25), e.getBoundingClientRect()]).filter(([, r]) => r.height < 47.5 || r.width < 47.5).map(([n, r]) => `${n} ${Math.round(r.width)}x${Math.round(r.height)}`);
          const a = document.querySelector('#output a.dl').getBoundingClientRect();
          const where = { top: +a.top.toFixed(2), bottom: +a.bottom.toFixed(2), innerHeight, scrollY, outputHeight: document.getElementById('output').offsetHeight, pageCards: document.querySelectorAll('.pages > li').length, ms: Math.round(performance.now()) };
          return { small, hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, firstLinkVisible: a.top >= 0 && a.bottom <= innerHeight, where, first: document.querySelector('#output a.dl').getAttribute('download') };
        });
        assert.deepEqual(m.small, [], `${id}: targets under 48 px`);
        assert.equal(m.hscroll, 0, `${id}: sideways scroll`);
        assert.ok(m.firstLinkVisible, `${id}: first result link not in view after the run ${JSON.stringify(m.where)}`);
        if (f.length > 1 || hasFlag(id, 'several-results')) assert.ok(/\.zip$/.test(m.first) || hasFlag(id, 'one-result'), `${id}: first link ${m.first}`); // (TOOL_TESTS flags: one-result, Images to PDF, Merge PDF and TIFF to PDF make one PDF of several files, XML + XSLT Viewer one HTML of a document and its stylesheet; several-results, one file gives a ZIP first)
      }
      await ctx.close();
      results.push(`mobile 360 px: no live region or Stop in the results hidden while the task ran on ${hiddenLiveSeen.length} tools`);
      results.push(`mobile 360 px: every control and download link >= 48 px on ${TOOL_IDS.filter(runsTool).length} tools,`+' no sideways scroll, first result in view (ZIP first); controls past the right edge in a sideways box after the file: ' + (Object.entries(offRightSeen).filter(([, n]) => n).map(([i, n]) => `${i} ${n}`).join(', ') || 'none') + '; selects cut, none before a file, after it (frozen): ' + (Object.entries(selectCutSeen).map(([i, l]) => `${i} ${l.join(' ')}`).join(', ') || 'none'));
    }
    if (runsTool('organize-pdf')) { // organize-pdf, Save pressed before the page grid is ready (a slow phone): a grid put in above the result after
      // the result had been scrolled into view would push the download link off the screen. The PDF.js
      // module is held so the order is the same on every machine: Save must wait for the grid, then scroll.
      const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`organize late grid: ${e}`));
      let release; const gate = new Promise((r) => { release = r; }); let held = 0;
      await ctx.route(/\/vendor\/pdfjs\/pdf\.min(\.[0-9a-f]{10}\.h)?\.mjs(\?|$)/, async (r) => { held++; await gate; await r.continue(); });
      await pg.goto(`${base}/en/organize-pdf/`, { waitUntil: 'load' }); // not networkidle: the held module stays in flight
      await pg.setInputFiles('#file', [path.join(FIX, 'three.pdf')]);
      await pg.tap('#run'); await pg.waitForTimeout(1500);
      const before = await pg.evaluate(() => ({ st: document.getElementById('status').className, cards: document.querySelectorAll('.pages > li').length }));
      release();
      await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      await pg.waitForSelector('.pages > li:nth-child(3)', { timeout: 30000 });
      for (let t = Date.now(); Date.now() - t < 1000 && !(await pg.$eval('#output a.dl', (a) => { const r = a.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }).catch(() => false)); await pg.waitForTimeout(50)); // scrolled one frame after the status (src/common.js run())
      const m = await pg.evaluate(() => { const a = document.querySelector('#output a.dl').getBoundingClientRect(); return { top: +a.top.toFixed(2), bottom: +a.bottom.toFixed(2), innerHeight, scrollY, cards: document.querySelectorAll('.pages > li').length, st: document.getElementById('status').className }; });
      await ctx.close();
      assert.ok(held > 0 && before.cards === 0, `late grid: the PDF.js module was not held (${held}) or the grid came early (${JSON.stringify(before)})`);
      assert.ok(!/\bok\b/.test(before.st), `late grid: Save finished before the page grid was ready (${JSON.stringify(before)})`);
      assert.ok(/\bok\b/.test(m.st) && m.top >= 0 && m.bottom <= m.innerHeight, `late grid: first result link not in view once the grid is in ${JSON.stringify(m)}`);
      results.push(`organize-pdf Save before the grid is ready (PDF.js held ${held}): Save waits for the grid, link in view after (top ${m.top}, bottom ${m.bottom} of ${m.innerHeight})`);
    }
    { // offline: open the page online, cut the network, then run every tool (each of TOOL_IDS must finish, 0 requests tried)
      const ok = []; let offlineThumbs = 0;
      for (const id of TOOL_IDS) { if (!runsTool(id)) continue; // (a scope's tools only)
        const ctx = await browser.newContext({ serviceWorkers: 'block' }); const pg = await ctx.newPage();
        // serviceWorkers: 'block' adds Playwright's own init script to every frame (playwright-core 1.46.1
        // server/browserContext.js: navigator.serviceWorker.register = ...); in a sandboxed frame without
        // allow-same-origin (XML + XSLT Viewer's result frame) reading navigator.serviceWorker throws. That one error
        // comes from the test tool's script, not the page's, so it alone is not counted.
        pg.on('pageerror', (e) => { if (!/^SecurityError: Failed to read the 'serviceWorker' property from 'Navigator': Service worker is disabled because the context is sandboxed/.test(String(e))) errors.push(`offline ${id}: ${e}`); });
        await pg.goto(`${base}/en/${id}/`, { waitUntil: 'networkidle' });
        await pg.waitForTimeout(1500); // the idle-time preload (pdf-to-images) has a 4 s upper bound; networkidle usually covers it
        const tried = [];
        // a tool that fetches its engines when a file is chosen (TOOL_TESTS online: Sign PDF, not when the page opens): its file
        // is chosen online and drawn, then the network is cut (offline before choosing: tests/sign-e2e.cjs, a sentence and no pages)
        const early = TOOL_TESTS[id].online;
        if (early) { await pg.setInputFiles('#file', toolFiles(id, 'offline')); await pg.waitForSelector(early, { timeout: 30000 }); }
        await ctx.setOffline(true);
        await ctx.route('**/*', (r) => { if (/^https?:/.test(r.request().url())) tried.push(r.request().url()); r.abort('internetdisconnected'); });
        if (!early) await pg.setInputFiles('#file', toolFiles(id, 'offline'));
        if (id === 'merge-pdf') { // the PDF engine for the pictures was never fetched: the rows say so, the merge works the same
          // (the rows say it once the engine fetch has failed: waited for, then the same assert)
          await WAIT.until(pg, () => JSON.stringify([...document.querySelectorAll('#filelist .fmeta')].map((e) => e.textContent)) === '["No preview while offline","No preview while offline"]', 'the offline rows', 15000).catch(() => {});
          assert.deepEqual(await pg.$$eval('#filelist .fmeta', (l) => l.map((e) => e.textContent)), ['No preview while offline', 'No preview while offline'], 'offline merge-pdf: rows without pictures say why');
        }
        await toolSetup(pg, id);
        if (id === 'organize-pdf') { // the page previews are drawn offline too, then a page is turned before saving
          await pg.waitForSelector('.pages > li:nth-child(6) .pg-box.drawn', { timeout: 15000 });
          offlineThumbs = await pg.$$eval('.pg-box.drawn', (l) => l.length);
          await pg.click('.pages > li:nth-child(2) [data-act=rotate]');
        }
        await pg.click('#run');
        await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
        const st = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
        const n = await pg.$$eval('#output a.dl', (a) => a.length);
        assert.ok(/\bok\b/.test(st) && n > 0, `offline ${id}: ${st}`);
        assert.deepEqual(tried, [], `offline ${id}: requests tried during processing`);
        ok.push(id);
        await ctx.close();
      }
      assert.deepEqual(ok, TOOL_IDS.filter(runsTool), 'offline: every tool of the scope finished');
      results.push(`offline: ${ok.length}/${TOOL_IDS.length} tools finished (${TOOL_IDS.filter(runsTool).length} in this scope) after the network was cut, 0 requests tried (organize-pdf: ${offlineThumbs} previews drawn offline)`);
    }
  }

  // ---------- frame and window isolation headers, content-hashed assets, lazy ZIP writer, security.txt ----------
  async function isolationAssetChecks() {
    const get = async (p) => { const r = await fetch(base + p); return { status: r.status, h: r.headers, buf: Buffer.from(await r.arrayBuffer()) }; };
    const sha = (b) => require('crypto').createHash('sha256').update(b).digest('hex');
    { // headers on pages, assets and the 404 page
      for (const p of ['/', '/en/merge-pdf/', '/en/guides/', '/no-such-page', '/assets/common.js']) {
        const r = await get(p);
        assert.equal(r.h.get('content-security-policy'), "frame-ancestors 'none'", p + ' header CSP');
        assert.equal(r.h.get('x-frame-options'), 'DENY', p + ' X-Frame-Options');
        assert.equal(r.h.get('cross-origin-opener-policy'), 'same-origin', p + ' COOP');
      }
      assert.equal((await get('/en/merge-pdf/')).h.get('cache-control'), null, 'HTML keeps the host default (revalidated each visit)');
    }
    const man = JSON.parse((await get('/assets/manifest.json')).buf.toString());
    { // manifest: every hashed file is the source file byte for byte; cache rules: hashed immutable, plain no-cache
      let n = 0;
      for (const [plain, a] of Object.entries(man.files)) {
        const hr = await get(a.url), pr = await get(plain);
        assert.equal(hr.status, 200, a.url); assert.equal(pr.status, 200, plain);
        assert.equal(sha(hr.buf), a.sha256, a.url + ' sha256'); assert.equal(sha(pr.buf), a.sha256, plain + ' same bytes');
        assert.ok(a.url.endsWith('.' + a.sha256.slice(0, 10) + '.h' + plain.match(/\.[a-z0-9]+$/)[0]), a.url + ' name holds the hash and ".h" (what the immutable rules match)');
        if (a.source.startsWith('src/')) { assert.equal(sha(fs.readFileSync(path.join(ROOT, a.source))), a.sha256, a.source + ' unchanged'); n++; }
        assert.equal(hr.h.get('cache-control'), 'public, max-age=31536000, immutable', a.url);
        assert.equal(pr.h.get('cache-control'), 'no-cache', plain);
      }
      assert.equal(n, 314, 'src files in manifest'); // 314 = 3 with src/pdf-used.js, src/pdf-split.js and src/split-plan.js (2026-12-24); 311 = 1 with src/long-page-worker.js; 310 = 2 with src/csv-read.js and src/text-encoding.js (2026-12-23); 308 = 1 with src/sheet-read/xls-parts.js (2026-12-23); 307 = 3 with src/webarchive/elements.js, src/webarchive/css.js and src/webarchive/drawing.js (2026-12-23); 304 = 2 with src/pdf-meta-worker.js and src/pdf-reach.js (2026-12-23); 302 = 2 with src/resize-plan.js and src/resize-worker.js (2026-12-22); 300 = 4 with src/xlsx-compare.js, src/xlsx-compare-worker.js, src/xlsx-compare-sheet.js and the Compare Two Excel Files script (2026-12-22); 296 = 4 with src/md-table.js, src/xlsx-markdown.js, src/xlsx-markdown-worker.js and the Excel to Markdown Table script (2026-12-21); 292 = 3 with src/xlsx-hyperstrip.js, src/xlsx-hyperstrip-worker.js and the Remove Hyperlinks from Excel script (2026-12-20); 289 = 5 with src/image-meta.js (the Exif and ICC writers taken out of src/heic-decode.js), src/image-info.js, src/image-plan.js, src/image-convert-worker.js and the Convert Image script (2026-12-20); 284 = 3 with src/xlsx-date-system.js, src/xlsx-date-system-worker.js and the Convert Excel 1904 Date System to 1900 script (2026-12-19); 281 = 4 with src/xlsx-cfrules.js, src/xlsx-cfrules-worker.js, src/xlsx-cfrules-sheet.js and the List Conditional Formatting Rules in Excel script (2026-12-18); 277 = 4 with src/json-read.js, src/json-table.js, src/json-worker.js and the JSON to Excel script (2026-12-17); 273 = 4 with src/xlsx-validation.js, src/xlsx-validation-worker.js, src/xlsx-validation-sheet.js and the List Data Validation Rules in Excel script (2026-12-17); 269 = 5 with src/bib-read.js, src/bib-tex.js, src/bib-sheet.js, src/bib-worker.js and the BibTeX to CSV or Excel script (2026-12-17); 264 = 4 with src/wa-chat-read.js, src/wa-chat-sheet.js, src/wa-chat-worker.js and the WhatsApp Chat to Excel script (2026-12-16); 260 = 3 with src/raw-pcm.js, src/raw-pcm-worker.js and the Raw PCM to WAV script (2026-12-16); 257 = 4 with src/mkv-remux.js, src/mp4-write.js, src/mkv-to-mp4-worker.js and the MKV to MP4 script (2026-12-15); 253 = 4 with src/xlsx-hyperlinks.js, src/xlsx-hyperlinks-worker.js, src/xlsx-hyperlinks-sheet.js and the Extract Hyperlinks from Excel script (2026-12-15); 249 = 1 with src/word-pages.js (the page estimate shared by Word Comments to Excel and Word Tracked Changes to Excel, 2026-12-14); 248 = 1 with src/xlsx-break-limits.js (2026-12-13); 247 = 4 with src/xlsx-break.js, src/xlsx-break-worker.js, src/xlsx-break-words.js and the Break Links in Excel script (2026-12-13); 243 = 5 with src/excel-comments-limits.js, src/excel-comments-read.js, src/excel-comments-worker.js, src/excel-comments-sheet.js and the Export Excel Comments script (2026-12-13); 238 = 2 with src/pdf-sig-find.js and src/pdf-sig-notice.js (the line before Start about digital signatures, 2026-12-13); 236 = 6 with src/pdf-sig.js, src/pdf-sig-der.js, src/pdf-sig-hash.js, src/pdf-sig-report.js, src/pdf-sig-worker.js and the PDF Signature Check script (2026-12-12); 230 = 3 with src/unmerge-cells.js, src/unmerge-worker.js and the Unmerge Cells and Fill script (2026-12-12); 227 = 4 with src/mp3-frames.js, src/mp3-join.js, src/mp3-join-worker.js and the Join MP3 Without Re-encoding script (2026-12-12); 223 = 5 with src/mp3-gain.js, src/mp3-peak.js, src/mp3-gain-worker.js, src/mp3peak/mp3peak.wasm and the MP3 Volume Without Re-encoding script (2026-12-11); 218 = 2 with src/mkv-tracks.js and the MKV Default Track script (2026-12-10); 216 = 1 with src/sheet-limits.js (the workbook reader's limits in the words of Excel to CSV and Excel to VCF, 2026-12-10); 215 = 2 with src/pdf-size-split.js and src/pdf-size-split-worker.js (Split PDF by file size, 2026-12-10); 213 = 1 with src/pdf-forms-xfa.js (PDF Form Data to Excel: the values of an XFA form's data, 2026-12-09); 212 = 3 with src/xml-table-read.js, src/xml-table-worker.js and the XML to Excel script (2026-12-08); 209 = 3 with src/vcs-read.js, src/vcs-worker.js and the VCS to ICS script (2026-12-08); 206 = 3 with src/epub-edit.js, src/epub-edit-worker.js and the Edit EPUB Metadata script (2026-12-08); 203 = 5 with src/epub-xml.js, src/epub-read.js, src/epub-merge.js, src/epub-worker.js and the Merge EPUB script (2026-12-07); 198 = 4 with src/xlsx-links.js, src/xlsx-links-worker.js, src/xlsx-links-sheet.js and the Find External Links in Excel script (2026-12-07); 194 = 4 with src/zpl-engine.js, src/zpl-barcodes.js, src/zpl-worker.js and the ZPL Viewer script (2026-12-07); 190 = 3 with src/pdf-text.js, src/pdf-text-worker.js and the PDF to Text script (2026-12-07); 187 = 4 with src/pdf-search.js, src/pdf-search-read.js, src/pdf-search-worker.js and the Search Text in Multiple PDFs script (2026-12-06); 183 = 3 with src/xlsx-csv.js, src/xlsx-csv-worker.js and the XLSX to CSV script (2026-12-06); 180 = 1 with src/fake-xls-read.js (XLS to XLSX: web pages and Excel 2003 XML files with an .xls name, 2026-12-05); 179 = 4 with src/sms-read.js, src/sms-worker.js, src/sms-sheet.js and the SMS Backup XML to Excel script (2026-12-05); 175 = 4 with src/word-changes-read.js, src/word-changes-worker.js, src/word-changes-sheet.js and the Word Tracked Changes to Excel script (2026-12-04); 171 = 4 with src/rename-dates.js, src/rename-plan.js, src/rename-photos-worker.js and the Rename Photos by Date Taken script (2026-12-04); 167 = 4 with src/trello-read.js, src/trello-worker.js, src/trello-sheet.js and the Trello JSON to Excel script (2026-12-03); 163 = 4 with src/pdf-forms-read.js, src/pdf-forms-worker.js, src/pdf-forms-sheet.js and the PDF Form Data to Excel script (2026-12-03); 159 = 1 with src/exif-orientation.js (Images to PDF and HEIC to JPG: the Exif orientation by Crop & Rotate Image's rule, 2026-12-03) and 4 with src/name-dates.js, src/name-dates-worker.js, src/name-dates-text.js and the Photo Date from Filename script (2026-12-03); 154 = 1 with src/bookmarks-firefox.js (Bookmarks to CSV & Excel: Firefox's .jsonlz4 and .json files, 2026-12-03); 153 = 2 with src/heavy.js and src/safe-out.js, shared by the tools (2026-12-03); 151 = 6 with src/sheet-read/xls-book.js, xls-formula.js and xls-ftab.js (the sheet-read engine's whole-workbook reader), src/xls-xlsx-write.js, src/xls-xlsx-worker.js and the XLS to XLSX script (2026-12-02); 145 = 3 with src/ics-merge.js, src/ics-merge-worker.js and the Merge & Split ICS script (2026-12-03); 142 = 3 with src/pdf-comments-read.js, src/pdf-comments-sheet.js and the PDF Comments to Excel script (2026-12-02); 139 = 8 with the five files of src/webarchive/, src/webarchive-worker.js, src/webarchive-frame.js and the Webarchive Viewer script (2026-12-02); 131 = 6 with src/word-comments-read.js, src/word-comments-worker.js, src/word-comments-sheet.js, src/docx/zip.js and src/docx/xml.js (a copy of two files of the docx engine) and the Word Comments to Excel script (2026-12-02); 125 = 4 with src/car-read.js, src/car-sheet.js, src/car-worker.js and the AT Protocol CAR to CSV script (2026-12-02); 121 = 10 with src/contacts-sheet.js, src/vcard-write.js, the 7 files of src/sheet-read/ (a copy of the sheet-read engine) and the Excel to VCF script (2026-12-02); 111 = 12 with src/mp3-tags.js, the ten files of src/id3/ (a copy of the id3 engine) and the Fix MP3 Tag Encoding script (2026-12-02); 99 = 14 with the other 11 files of src/mail/ (the whole mail engine, copied unchanged), src/mail-worker.js, src/mail-view.js and the Email File Viewer script (2026-12-02); 85 = 6 with src/xslt-read.js, src/xslt-worker.js, src/xslt-frame.js, src/mail/safe-html.js, src/mail/html.js and the XML + XSLT Viewer script (2026-12-02); 79 = 10 with the 9 modules of src/pdf-append/ and the Sign PDF script (2026-12-02); 69 = 2 with src/pdf-meta.js and the Remove PDF Metadata script (2026-12-02); 67 = 5 with src/bookmarks-sheet.js, the three files of src/bookmarks/ (a copy of the bookmarks engine) and the Bookmarks to CSV & Excel script (2026-12-02); 62 = 2 with src/page-numbers.js and the Add Page Numbers script (2026-12-02); 60 = 2 with src/pdf-crop.js and the Crop PDF script (2026-12-02); 58 = 1 with src/result-preview.js, the result preview under the download links (2026-12-01); 57 = 2 with src/icalendar-read.js and the ICS to CSV & Excel script (2026-12-01) and 3 with src/tiff-read.js, src/tiff-pdf.js and the TIFF to PDF script (2026-12-01); 52 with src/pdf-password.js and the Unlock PDF and Protect PDF scripts (2026-11-30); 49 with src/csv-split.js and the Split CSV for Excel script (2026-12-01); 47 with src/vcard.js and the VCF to Excel script (2026-11-30); 45 with src/car-residual.js and the Korea Car Depreciation Chart script (2026-11-30); 43 with src/hwp-read.js and the HWP Viewer script (2026-11-30); 41 with src/heic-decode.js and the HEIC to JPG script (2026-11-30); 39 with src/csv-excel.js and the Fix CSV for Excel script (2026-11-30); 37 with src/photo-dates.js and the Shift Photo Dates script (2026-11-30); 35 with src/long-page.js and src/tools/split-long-pdf-page.js, Split Long PDF Page (2026-11-30); 33 with src/pdf-preview.js and src/reorder.js, Merge PDF's file pictures and dragging shared with Organize PDF Pages (2026-11-30); 31 with src/zip-names.js and the Fix ZIP File Names script (2026-11-30); 29 with src/wav-repair.js and the Repair WAV script (2026-11-30); 27 with src/ssim.js, how close Compress Image's target-size results look (2026-11-30); 26 with src/nav.js, the header menu's Esc and close-outside (2026-11-30); 25 with src/location-meta.js and the Remove Location script; 11 with src/page-size.js (2026-11-29); 13 with src/pdf-stamp.js and the Watermark PDF script (2026-11-30); 17 with the PNG module, worker and two WebAssembly files; 19 with src/compress-core.js and the Compress PDF script; 23 with Crop & Rotate Image (its tool script, src/crop-engine.js, src/crop-worker.js, src/jpegtran/jpegtran.wasm)
      for (const [plain, d] of Object.entries(man.dirs)) {
        const r = await get(d.url + (plain.includes('cmaps') ? 'UniJIS-UCS2-H.bcmap' : 'FoxitSerif.pfb'));
        assert.equal(r.status, 200, d.url); assert.equal(r.h.get('cache-control'), 'public, max-age=31536000, immutable', d.url);
        assert.equal((await get(plain + (plain.includes('cmaps') ? 'UniJIS-UCS2-H.bcmap' : 'FoxitSerif.pfb'))).h.get('cache-control'), 'no-cache', plain);
      }
      assert.equal((await get('/assets/manifest.json')).h.get('cache-control'), 'no-cache', 'manifest no-cache');
      // files in the same folders that are not scripts keep the host default, as before the rules per folder (2026-11-30)
      for (const p of ['/assets/icons/icon-192.png', '/assets/og.png', '/vendor/LICENSE-pdfjs.txt', '/vendor/LICENSE-pdf-lib.md']) { const r = await get(p); assert.equal(r.status, 200, p); assert.equal(r.h.get('cache-control'), null, p + ' keeps the host default'); }
      // rules per folder and extension, not per file: a new tool script adds no rule (Pages allows 100 rules)
      const hdrRules = fs.readFileSync(path.join(DIST, '_headers'), 'utf8').split('\n').filter((l) => l && !/^\s/.test(l) && !l.startsWith('#'));
      assert.ok(hdrRules.length <= 100, '_headers rules: ' + hdrRules.length);
      assert.ok(!hdrRules.some((l) => l.startsWith('/assets/tools/') || Object.keys(man.files).includes(l) || Object.values(man.files).some((a) => a.url === l)), '_headers: no rule names one script: ' + hdrRules.join(' '));
      const urls = new Set([...Object.values(man.files), ...Object.values(man.dirs)].map((a) => a.url));
      for (const id of PAGE_IDS) {
        const h = (await get(`/en/${id}/`)).buf.toString();
        const refs = [...h.matchAll(/(?:src|href)="(\/(?:assets|vendor)\/[^"]+\.(?:js|mjs|css))"/g)].map((m) => m[1]);
        assert.ok(refs.length >= 3 && refs.every((u) => urls.has(u)), `${id}: page loads hashed names only: ${refs}`);
        const im = h.match(/<script type="importmap">([^<]*)<\/script>/)[1];
        assert.ok(h.includes(`'sha256-${require('crypto').createHash('sha256').update(im).digest('base64')}'`), id + ': import map allowed by its hash in the CSP');
        assert.ok(h.indexOf('type="importmap"') < h.indexOf('rel="modulepreload"') && h.indexOf('rel="modulepreload"') < h.indexOf('type="module"'), id + ': import map before preloads and module');
        assert.ok(Object.entries(JSON.parse(im).imports).every(([k, v]) => (man.files[k] || man.dirs[k]).url === v), id + ': import map matches the manifest');
        const pre = [...h.matchAll(/rel="modulepreload" href="([^"]+)"/g)].map((m) => m[1]);
        assert.ok(pre.includes(man.files[CALC_IDS.includes(id) ? '/assets/car-residual.js' : '/assets/common.js'].url) && !pre.some((u) => u.startsWith('/vendor/')) /* libraries are not preloaded (live Lighthouse, build.mjs) */, `${id}: modulepreload ${pre}`);
      }
      results.push(`hashed assets: ${Object.keys(man.files).length} files + ${Object.keys(man.dirs).length} folders, hashed copies = src bytes (${n} src files), immutable vs no-cache, pages use hashed names, import map in CSP by hash`);
    }
    { // a page on another origin cannot frame the site (control: it can frame its own page); COOP cuts window.opener
      const other = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(q.url === '/inner' ? '<h1>inner</h1>' : `<iframe id="own" src="/inner"></iframe><iframe id="tg" src="${base}/en/merge-pdf/"></iframe>`); });
      await new Promise((res) => other.listen(0, '127.0.0.1', res));
      const ob = `http://localhost:${other.address().port}`;
      const ctx = await browser.newContext(); const pg = await ctx.newPage();
      await pg.goto(ob + '/', { waitUntil: 'load' }); await pg.waitForTimeout(800);
      const own = pg.frames().find((f) => f.url().endsWith('/inner')), tg = pg.frames().find((f) => f !== pg.mainFrame() && f !== own);
      assert.ok(own && await own.$('h1'), 'control frame loads');
      assert.ok(!tg.url().startsWith(base) && !(await tg.$('h1').catch(() => null)), 'tool page blocked inside a frame on another origin: ' + tg.url());
      const [pop] = await Promise.all([ctx.waitForEvent('page'), pg.evaluate((u) => { window.__w = window.open(u); }, `${base}/en/merge-pdf/`)]);
      await pop.waitForLoadState('load');
      assert.equal(await pop.evaluate(() => window.opener), null, 'opened tool page has no opener (COOP)');
      assert.equal(await pg.evaluate(() => window.__w.closed), true, 'opener lost its handle to the tool page (COOP)');
      await pop.close(); await ctx.close(); other.close();
      results.push('framing from another origin blocked (frame-ancestors + X-Frame-Options), own frame control loads; window.open -> no opener (COOP)');
    }
    { // downloads still work with COOP: the automatic save of a single result fires a download
      const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage();
      await pg.goto(`${base}/en/merge-pdf/`, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', ['two.pdf', 'three.pdf'].map((f) => path.join(FIX, f)));
      const [dl] = await Promise.all([pg.waitForEvent('download', { timeout: 15000 }), pg.click('#run')]);
      assert.equal(dl.suggestedFilename(), 'two-merged.pdf');
      const d2 = pg.waitForEvent('download', { timeout: 15000 }); await pg.click('#output a.dl'); assert.equal((await d2).suggestedFilename(), 'two-merged.pdf', 'link download');
      await ctx.close();
      results.push('downloads with COOP: automatic save and link click both download');
    }
    { // the ZIP writer: not fetched by tools that never make a ZIP, fetched after load by those that can, and a ZIP that cannot be made leaves the single files
      const seen = {};
      for (const id of ['merge-pdf', 'images-to-pdf', 'compress-image', 'pdf-to-images']) {
        const ctx = await browser.newContext(); const pg = await ctx.newPage(); const ev = [];
        pg.on('request', (r) => { if (/fflate/.test(r.url())) ev.push('fflate'); });
        pg.on('load', () => ev.push('load'));
        await pg.goto(`${base}/en/${id}/`, { waitUntil: 'networkidle' }); await pg.waitForTimeout(1500);
        seen[id] = ev.join(','); await ctx.close();
      }
      assert.equal(seen['merge-pdf'], 'load'); assert.equal(seen['images-to-pdf'], 'load');
      assert.equal(seen['compress-image'], 'load,fflate'); assert.equal(seen['pdf-to-images'], 'load,fflate');
      const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage();
      const dls = []; pg.on('download', (d) => dls.push(d.suggestedFilename()));
      await ctx.route(/\/fflate\.[0-9a-f]{10}\.h\.mjs/, (r) => r.abort('internetdisconnected'));
      await pg.goto(`${base}/en/compress-image/`, { waitUntil: 'networkidle' }); await pg.waitForTimeout(1500);
      await pg.setInputFiles('#file', ['a.jpg', 'b.png'].map((f) => path.join(FIX, f)));
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      const st = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
      assert.ok(/\bok\b/.test(st) && /No ZIP was made because the part of this page that writes ZIP files could not be loaded/.test(st), st);
      assert.equal(await pg.$$eval('#output a.dl', (a) => a.length), 2, 'both single files offered');
      assert.ok(!/usually starts saving/.test(st), 'no ZIP: nothing said to be saved ' + st);
      await pg.waitForTimeout(1000); assert.deepEqual(dls, [], 'no ZIP: nothing saved automatically');
      await ctx.unroute(/\/fflate\.[0-9a-f]{10}\.h\.mjs/); await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await pg.$$eval('#output a.dl', (a) => a.length), 3, 'ZIP made on the next run once it can load');
      await WAIT.untilNode(() => dls.length, 'the ZIP download', 30000).catch(() => {}); await pg.waitForTimeout(1000); assert.deepEqual(dls, ['compressed-images.zip'], 'next run saves the ZIP only'); // (then 1 s for any other download)
      await ctx.close();
      results.push(`ZIP writer: ${JSON.stringify(seen)}; blocked -> note + single files, next run makes the ZIP`);
    }
    { // every picked file left out (found by fuzzing: pdf-named.txt): pressing Start keeps saying why, not only "choose a file"
      const ctx = await browser.newContext(); const pg = await ctx.newPage();
      await pg.goto(`${base}/en/split-pdf/`, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', [{ name: 'notes.txt', mimeType: 'text/plain', buffer: fs.readFileSync(path.join(FIX, 'two.pdf')) }]);
      await pg.click('#run', { force: true });
      const st = await pg.$eval('#status', (e) => e.textContent);
      assert.ok(/^Start is available once you have chosen a file\.\nSkipped, not a PDF by its name or type: notes\.txt\./.test(st), st);
      await ctx.close();
      results.push('all picked files left out: Start repeats the reason');
    }
    { // security.txt (RFC 9116)
      const r = await get('/.well-known/security.txt'); const t = r.buf.toString();
      assert.equal(r.status, 200); assert.ok(/^text\/plain; charset=utf-8/.test(r.h.get('content-type')), r.h.get('content-type'));
      const exp = Date.parse(t.match(/^Expires: (.+)$/m)[1]);
      assert.ok(exp > Date.now() + 300 * 864e5 && exp < Date.now() + 365 * 864e5, 'Expires within a year: ' + t);
      assert.ok(/^Contact: \S+$/m.test(t) && /^Preferred-Languages: en$/m.test(t) && /^Expires: \d{4}-\d\d-\d\dT00:00:00Z$/m.test(t) && /^Canonical: \S+\/\.well-known\/security\.txt$/m.test(t), t);
      const { execFileSync } = require('child_process'); const os = require('os');
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-build-'));
      execFileSync('node', [path.join(ROOT, 'build.mjs'), '--release'], { env: { ...process.env, SITE_URL: 'https://tabgarden.com', CONTACT_EMAIL: 'contact@example.com', OUT_DIR: tmp, SITEMAP_ALLOW_UNCOMMITTED: '1', GIT_ANSWERS_DIR }, stdio: 'pipe' });
      const rel = fs.readFileSync(path.join(tmp, '.well-known/security.txt'), 'utf8');
      assert.ok(/^Contact: mailto:contact@example\.com$/m.test(rel) && /^Canonical: https:\/\/tabgarden\.com\/\.well-known\/security\.txt$/m.test(rel), rel);
      fs.rmSync(tmp, { recursive: true, force: true });
      results.push('security.txt: 200 text/plain, Expires ' + new Date(exp).toISOString().slice(0, 10) + ', release Contact mailto + Canonical');
    }
  }

  // ---------- research files, guide openings, tables, split default, auto-save, drop anywhere, names ----------
  async function researchGuideChecks() {
    const get = async (p) => { const r = await fetch(base + p); return { status: r.status, type: r.headers.get('content-type') || '', text: await r.text() }; };
    const guides = fs.readdirSync(path.join(DIST, 'en/guides'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    assert.equal(guides.length, 14, 'fourteen guides'); // 14 with edit-mp3-without-re-encoding (2026-12-12), 13 with which-date-is-the-date-taken and why-zip-file-names-break, 11 with wav-files-over-4-gb (2026-11-30)
    let links = 0, tables = 0;
    const PRIVATE = { test: (s) => [/\/home\/[a-z]|\/Users\/[A-Za-z]|[a-z0-9._%+-]+@[a-z0-9-]+\.[a-z]{2,}/i, ...INTERNAL_WORDS].some((re) => re.test(s)) };
    for (const g of guides) {
      const html = (await get(`/en/guides/${g}/`)).text;
      const art = html.match(/<article class="article">([\s\S]*?)<\/article>/)[1];
      // research links: each guide links its own files, every one answers 200 as plain text with nothing private in it
      const hrefs = [...new Set([...art.matchAll(/href="(\/research\/[^"]+)"/g)].map((m) => m[1]))];
      assert.ok(hrefs.some((h) => h === `/research/${g}/SOURCES.md`) && hrefs.some((h) => /\.csv$/.test(h)), `${g}: links its SOURCES.md and a CSV`);
      for (const h of hrefs) { const r = await get(h); assert.equal(r.status, 200, h); assert.ok(/^text\/plain/.test(r.type), h + ' ' + r.type); assert.ok(!PRIVATE.test(r.text), h + ': private-looking text'); links++; }
      // the first 100 words carry a measured number and no stock opening
      const words = art.replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ').split(/\s+/).filter(Boolean);
      const first = words.slice(0, 100).join(' ');
      assert.ok(/^Short answer:/.test(first) && /\d/.test(first.replace(/^Short answer:/, '')), `${g}: no measured number in the first 100 words: ${first.slice(0, 120)}`);
      assert.ok(/(November (28|30)|December 12), 2026,? \(?Korea time/.test(first), /* 30: wav-files-over-4-gb, which-date-is-the-date-taken; December 12: edit-mp3-without-re-encoding */ `${g}: date (Korea time) of the measurement in the first 100 words`);
      assert.ok(!/This guide (explains|shows|answers|walks|covers|compares|reports)|sounds like|sounds trivial/i.test(art), `${g}: stock phrase`);
      // tables: caption, column and row headers, a named focusable scroll region
      for (const t of art.matchAll(/<div class="table-wrap"([^>]*)><table>([\s\S]*?)<\/table>/g)) {
        tables++;
        assert.ok(/<caption id="tbl-\d+">/.test(t[2]) && /<th scope="col"/.test(t[2]) && /<th scope="row">/.test(t[2]), `${g}: table headers/caption`);
        assert.ok(/role="region" aria-labelledby="tbl-\d+" tabindex="0"/.test(t[1]), `${g}: table region`);
      }
    }
    assert.ok(tables >= 15, 'measured results shown as tables: ' + tables);
    assert.ok(/\(not in the tool\)/.test((await get('/en/guides/pdf-page-size-and-dpi/')).text), 'dpi guide: 300 dpi column marked as not in the tool');
    assert.ok(!/cannot tell the difference/.test((await get('/en/compress-image/')).text), 'compress: no unsupported "cannot tell" claim');
    assert.equal((await get('/research/README.txt')).status, 200);
    { // one short line on every tool and guide page says how the page was made, links the
      // about and method pages, and carries the date; the same line everywhere, not a long block
      const MADE = /<p class="meta">Built and measured by AI agents run by an independent developer: <a href="\/en\/about\/">about<\/a>, <a href="\/en\/how-we-measure\/">how we measure<\/a>\. Last updated: <time datetime="[^"]+">[^<]+<\/time><\/p>/;
      for (const p of [...PAGE_IDS.map((id) => `/en/${id}/`), ...guides.map((g) => `/en/guides/${g}/`)]) {
        const h = (await get(p)).text; const main = h.match(/<main[^>]*>([\s\S]*)<\/main>/)[1];
        assert.equal((main.match(new RegExp(MADE.source, 'g')) || []).length, 1, p + ': one made-by line with the date');
        // where (2026-12-11): a guide has it under its heading and lead, before the article; a tool page under the tool box,
        // so that on a phone the tool comes right after the heading and lead (it took 67 px of a 360 px screen above the tool)
        const at = main.indexOf('<p class="meta">'), art = main.indexOf('<article'), lead = main.indexOf('<p class="lead">');
        if (/^\/en\/guides\//.test(p)) assert.ok(lead < at && at < art, p + ': made-by line between the lead and the article');
        else assert.ok(main.indexOf('<section class="tool') < at && at < art && /<\/section>\s*<p class="meta">/.test(main), p + ': made-by line right under the tool box, before the article');
        assert.equal((main.match(/AI agents/g) || []).length, 1, p + ': the made-by text appears once');
      }
      // guide list: each guide says what its test measured and links its raw data, which answers 200
      const list = (await get('/en/guides/')).text;
      const cards = [...list.matchAll(/<li class="card"><a href="\/en\/guides\/([^/]+)\/">[\s\S]*?<\/a><p>What we measured: ([^<]{40,260}) <a href="(\/research\/[^"]+\/SOURCES\.md)">Sources and raw data<\/a><\/p><\/li>/g)];
      assert.deepEqual(cards.map((c) => c[1]).sort(), [...guides].sort(), 'guide list: a measured line for every guide');
      for (const c of cards) { assert.equal(c[3], `/research/${c[1]}/SOURCES.md`, c[1] + ': raw data link'); const r = await get(c[3]); assert.ok(r.status === 200 && /^text\/plain/.test(r.type), c[3]); }
      assert.equal(new Set(cards.map((c) => c[2])).size, cards.length, 'guide list: measured lines differ');
      // /research/ has no index page: the folder addresses redirect (301) instead of answering 404
      const hop = async (u) => { const r = await fetch(base + u, { redirect: 'manual' }); return [r.status, r.headers.get('location')]; };
      for (const u of ['/research/', '/research']) assert.deepEqual(await hop(u), [301, '/en/how-we-measure/'], u);
      for (const g of guides) { assert.deepEqual(await hop(`/research/${g}/`), [301, `/en/guides/${g}/`], g); assert.deepEqual(await hop(`/research/${g}`), [301, `/en/guides/${g}/`], g); }
      assert.deepEqual(await hop('/research/organize-pdf-pages/'), [301, '/en/organize-pdf/'], 'tool research folder');
      { // E-E-A-T bundle 2026-11-30: the site-wide measurements link their raw data from the method page, the home page
        // and every tool page's measured line; the folder goes to the method page
        assert.deepEqual(await hop('/research/site-measurements/'), [301, '/en/how-we-measure/'], 'site-measurements folder');
        const SM = ' · <a href="/research/site-measurements/SOURCES.md">Scripts and raw data</a></p>';
        for (const p of ['/', ...PAGE_IDS.map((id) => `/en/${id}/`)]) assert.ok((await get(p)).text.includes(SM), p + ': measured line links the site measurements');
        const hwm = (await get('/en/how-we-measure/')).text;
        const sm = [...new Set([...hwm.matchAll(/href="(\/research\/site-measurements\/[^"]+)"/g)].map((m) => m[1]))];
        for (const f of ['SOURCES.md', 'page-load.csv', 'offline.csv', 'lighthouse.csv']) assert.ok(sm.includes(`/research/site-measurements/${f}`), 'how-we-measure links ' + f);
        for (const h of sm) { const r = await get(h); assert.ok(r.status === 200 && /^text\/plain/.test(r.type), h); // the other sites appear only as A to D: every "site" column holds this-site or one letter, and every web
          // address in the published files, and every domain name in the data and SOURCES.md, is this site's (the scripts'
          // comments explain domain handling with a generic example, so only their addresses are checked)
          if (/\.csv$/.test(h)) { const [head, ...rows] = r.text.trim().split('\n').map((l) => l.split(',')); const c = head.indexOf('site'); if (c >= 0) for (const row of rows) assert.ok(/^(this-site|[A-D])$/.test(row[c]), `${h}: site value ${row[c]}`); }
          for (const u of r.text.match(/https?:\/\/[^\s/'"`)]+/gi) || []) assert.ok(/^https?:\/\/(…|tabgarden\.com)$/i.test(u), `${h}: address of another site: ${u}`);
          if (!/\.c?js$/.test(h)) for (const d of r.text.match(/\b[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|org|net|io|co|kr|de|eu|app|dev)\b/gi) || []) assert.equal(d.toLowerCase(), 'tabgarden.com', `${h}: domain other than this site: ${d}`);
        }
        assert.ok(/<h2( id="s-[a-z0-9-]+")?>Changes to the site<\/h2>/.test(hwm), 'how-we-measure: change history section');
      }
      assert.equal((await hop('/research/README.txt'))[0], 200, 'files under /research/ are not redirected');
      assert.ok(!/\*/.test(fs.readFileSync(path.join(DIST, '_redirects'), 'utf8')), '_redirects: exact addresses only');
      // US Letter beside A4 in the scanning guide (calculated widths) and both units on the tool pages
      const scan = (await get('/en/guides/scan-documents-to-pdf-with-phone-photos/')).text;
      assert.ok(/1275 pixels at 150 dpi and 1700 pixels at 200 dpi; we calculated/.test(scan) && /43\.7 × 61\.9 cm<\/strong> \(17\.2 × 24\.4 in\)/.test(scan), 'scan guide: Letter widths marked as calculated, inches beside cm');
      assert.ok(/16\.7 × 22\.2 inches \(42\.3 × 56\.4 cm\)/.test((await get('/en/images-to-pdf/')).text), 'images-to-pdf: cm beside inches');
      assert.ok(/8\.5 × 11 in, 215\.9 × 279\.4 mm/.test((await get('/en/merge-pdf/')).text), 'merge-pdf: mm beside inches');
      results.push(`trust: made-by line + date on ${PAGE_IDS.length + guides.length} pages, ${cards.length} guide-list measured lines with raw data 200, /research/ folders 301 (exact rules), Letter/inch/cm checks`);
    }
    assert.ok(/Do not enlarge smaller images<\/strong> is ticked from the start/.test((await get('/en/guides/resize-images-without-losing-quality/')).text), 'resize guide: no-enlarge default');
    assert.ok(/four of the most detailed photos came out larger as WebP than as JPG \(the sizes for every setting are in <a href="\/en\/guides\/image-quality-vs-file-size\/">/.test((await get('/en/guides/jpg-png-webp/')).text), 'jpg-png-webp FAQ links the quality guide');
    for (const id of PAGE_IDS) assert.ok(!/saves (it|the PDF|the result) (right|straight) away|is saved by your browser/.test((await get(`/en/${id}/`)).text), id + ': auto-save described without promising it');
    for (const f of fs.readdirSync(path.join(DIST, 'research'), { recursive: true }).map(String)) {
      if (/(^|\/)(inputs|crops)(\/|$)|\.(jpe?g|png|pdf)$/i.test(f)) assert.fail('test files published: research/' + f);
      if (fs.statSync(path.join(DIST, 'research', f)).isFile()) assert.ok(!PRIVATE.test(fs.readFileSync(path.join(DIST, 'research', f), 'utf8')), 'private text in research/' + f);
    }
    { // a guide with tables at 360 px: no sideways page scroll (the table scrolls inside its own box)
      const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true }); const pg = await ctx.newPage();
      for (const g of ['image-quality-vs-file-size', 'shrink-photos-for-upload-limits', 'pdf-page-size-and-dpi']) {
        await pg.goto(`${base}/en/guides/${g}/`, { waitUntil: 'load' });
        assert.equal(await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth), 0, g + ': sideways scroll at 360 px');
      }
      await ctx.close();
    }
    { // every built page at 360 and 320 px: no sideways page scroll (a long unbroken link is enough to cause it)
      const pages = ['/'];
      (function walk(dir, rel) { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(dir, e.name), rel + e.name + '/'); else if (e.name === 'index.html' && (rel.startsWith('en/') && rel !== 'en/' || rel.startsWith('ko/'))) pages.push('/' + rel); } })(DIST, '');
      for (const width of [360, 320]) {
        const ctx = await browser.newContext({ viewport: { width, height: 740 }, isMobile: true }); const pg = await ctx.newPage();
        for (const p of pages) {
          await pg.goto(`${base}${p}`, { waitUntil: 'load' });
          assert.equal(await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth), 0, `${p}: sideways scroll at ${width} px`);
        }
        await ctx.close();
      }
      results.push(`all ${pages.length} pages: no sideways scroll at 360 and 320 px`);
    }
    results.push(`guides: ${links} research links answer 200 as text/plain, nothing private; Short answer with a number and the date in the first 100 words (${guides.length}/${guides.length}); ${tables} captioned tables with th scope; 360 px no sideways scroll`);
    // split: nothing typed -> every page as its own PDF plus a ZIP (no copy of the whole file)
    await tool('en', 'split-pdf', ['three.pdf'], null, async (b) => {
      assert.deepEqual(b.map((x) => x.name), ['three-pages.zip', 'three-p001.pdf', 'three-p002.pdf', 'three-p003.pdf']);
      for (const x of b.slice(1)) assert.equal(await pdfPages(x.buf), 1);
    });
    // a typed list without the box: one PDF; the box with a typed list: one PDF per listed page
    await tool('en', 'split-pdf', ['three.pdf'], async (pg) => { await pg.fill('#ranges', '3, 1'); await pg.check('#each'); }, async (b) => assert.deepEqual(b.map((x) => x.name), ['three-pages.zip', 'three-p003.pdf', 'three-p001.pdf']));
    // names after the first file
    await tool('en', 'images-to-pdf', ['a.jpg', 'b.png', 'c.webp'], null, async (b) => assert.deepEqual(b.map((x) => x.name), ['a-images.pdf']));
    await tool('en', 'images-to-pdf', ['b.png'], null, async (b) => assert.deepEqual(b.map((x) => x.name), ['b.pdf']));
    await tool('en', 'merge-pdf', ['two.pdf', 'three.pdf'], null, async (b) => assert.deepEqual(b.map((x) => x.name), ['two-merged.pdf']));
    // resize: "Do not enlarge" is on by default, so a 400 px image stays 400 px at the default width 1200
    await tool('en', 'resize-image', ['b.png'], async (pg) => assert.equal(await pg.isChecked('#noup'), true), async (b, st) => { assert.deepEqual(pngSize(b[0].buf), [400, 900]); assert.ok(/b\.png is already smaller/.test(st), st); });
    { // one result is saved as soon as it is ready (a download event without clicking), and its link stays;
      // several results: only their ZIP is saved at once (one download event), the single files only have links
      const { unzipSync } = require(path.join(ROOT, 'node_modules/fflate'));
      const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`autosave: ${e}`));
      const seen = [];
      for (const [id, files, setup, want, zipOf] of [
        ['merge-pdf', ['three.pdf', 'two.pdf'], null, 'three-merged.pdf'], ['split-pdf', ['three.pdf'], (p) => p.fill('#ranges', '2'), 'three-extract.pdf'], ['compress-image', ['a.jpg'], null, 'a-small.jpg'],
        ['organize-pdf', ['three.pdf'], null, 'three-organized.pdf'], ['watermark-pdf', ['three.pdf'], null, 'three-watermarked.pdf'], ['add-page-numbers', ['three.pdf'], null, 'three-numbered.pdf'],
        ['pdf-to-images', ['three.pdf'], null, 'three-images.zip', ['three-001.png', 'three-002.png', 'three-003.png']],
        ['split-pdf', ['three.pdf'], null, 'three-pages.zip', ['three-p001.pdf', 'three-p002.pdf', 'three-p003.pdf']],
        ['compress-image', ['a.jpg', 'c.webp'], null, 'compressed-images.zip', ['a-small.jpg', 'c-small.webp']],
        ['resize-image', ['a.jpg', 'b.png'], (p) => p.fill('#width', '200'), 'resized-images.zip', ['a-200x150.jpg', 'b-200x450.png']]]) {
        await pg.goto(`${base}/en/${id}/`, { waitUntil: 'networkidle' });
        await pg.setInputFiles('#file', files.map((f) => path.join(FIX, f)));
        if (setup) await setup(pg);
        const dls = []; const onDl = (d) => dls.push(d); pg.on('download', onDl);
        assert.equal(await pg.$eval('#run', (e) => e.classList.contains('primary')), true, id + ': Start is the main button before the run');
        await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
        await WAIT.untilNode(() => dls.length, 'the automatic download', 30000).catch(() => {}); // the download event, then 1.5 s for any other
        await pg.waitForTimeout(1500);
        pg.off('download', onDl);
        const linkNames = await pg.$$eval('#output a.dl', (as) => as.map((a) => a.getAttribute('download')));
        assert.equal(dls.length, 1, `${id} ${files}: exactly one automatic download, got ${dls.map((d) => d.suggestedFilename())}`); assert.equal(dls[0].suggestedFilename(), want);
        const saved = fs.readFileSync(await dls[0].path());
        assert.ok(saved.length > 0, id + ': saved file not empty');
        const st = await pg.$eval('#status', (e) => e.textContent);
        if (zipOf) {
          assert.deepEqual(linkNames, [want, ...zipOf], id + ': ZIP first, every single file keeps its link');
          assert.deepEqual(Object.keys(unzipSync(new Uint8Array(saved))), zipOf, id + ': the saved ZIP holds every result');
          { const o = otherUnzip(saved); assert.equal(o.bad, null, id + ': CRC (python zipfile)'); assert.deepEqual(o.names, zipOf, id + ': names (python zipfile)'); }
          assert.equal(st, `Done. Your browser usually starts saving ${want} now, one ZIP with all ${zipOf.length} files; if it does not, use the link below. Each file also has its own link.`, id + ' status');
        } else {
          assert.deepEqual(linkNames, [want], id + ': link kept');
          assert.equal(st, `Done. Your browser usually starts saving ${want} now; if it does not, use the link below.`, id + ' status');
        }
        // after the results the download is the main button; Start (run again) is a plain one, until the files or an option change
        const prim = await pg.$$eval('#run.primary, label.picker.primary, #output a.dl.primary', (l) => l.map((e) => e.id || e.className));
        assert.deepEqual(prim, zipOf ? ['dl btn primary'] : [], id + ': main buttons after the run');
        // ...and its label says it runs again (a plain "Start" did not read as "run once more")
        assert.equal(await pg.$eval('#run', (e) => e.textContent), /^((organize|watermark)-pdf|add-page-numbers)$/.test(id) ? 'Save PDF again' : 'Start again', id + ': label after the run');
        if (id === 'organize-pdf') assert.equal(await pg.$eval('.pg-bar [data-act=save]', (e) => e.textContent), 'Save PDF again', 'the Save PDF copy in the page row follows');
        if (id === 'compress-image' && zipOf) { await pg.locator('#quality').fill('50'); assert.equal(await pg.$eval('#run', (e) => e.classList.contains('primary')), true, 'option changed: Start is the main button again'); assert.equal(await pg.$eval('#run', (e) => e.textContent), 'Start', 'option changed: label back to Start'); }
        seen.push(`${id}${zipOf ? ' x' + zipOf.length : ''}:${dls.length} (${dls[0].suggestedFilename()})`);
      }
      await ctx.close();
      results.push('auto-save: one download event per run, the result or the ZIP of several, single links kept, Start not a main button after results (' + seen.join(', ') + ')');
    }
    { // resize: only the fields of the chosen "Size by" are shown; values survive a switch
      const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage();
      await pg.goto(`${base}/en/resize-image/`, { waitUntil: 'networkidle' });
      const vis = () => pg.evaluate(() => Object.fromEntries(['width', 'height', 'keep', 'pct', 'noup', 'mode'].map((id) => [id, !!document.getElementById(id).closest('label').checkVisibility()])));
      assert.deepEqual(await vis(), { width: true, height: true, keep: true, pct: false, noup: true, mode: true }, 'px mode fields');
      await pg.selectOption('#mode', 'pct');
      assert.deepEqual(await vis(), { width: false, height: false, keep: false, pct: true, noup: true, mode: true }, 'percent mode fields');
      assert.equal(await pg.$eval('#pct', (e) => e.closest('label').textContent.trim()), 'Percent', 'percent field keeps its label');
      await pg.setInputFiles('#file', [path.join(FIX, 'a.jpg')]);
      await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.deepEqual(await pg.$$eval('#output a.dl', (as) => as.map((a) => a.getAttribute('download'))), ['a-400x300.jpg'], 'percent 50 used');
      await pg.selectOption('#mode', 'px');
      assert.equal(await pg.inputValue('#width'), '1200', 'width kept across the switch');
      assert.equal((await vis()).pct, false);
      await ctx.close();
      results.push('resize: Size by shows only its own fields (px: Width, Height, Keep ratio; percent: Percent), values kept');
    }
    { // touch targets outside the tool box: brand, footer, breadcrumb links and the header menu
      // buttons >= 44 px tall at 360 px; the drop sentence is left out on a narrow touch screen and kept whole (one line
      // of its own) on a desktop
      const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true }); const pg = await ctx.newPage();
      const low = [];
      for (const u of ['/en/', '/en/guides/jpg-png-webp/', '/en/merge-pdf/', '/en/about/']) {
        await pg.goto(base + u, { waitUntil: 'load' });
        const m = await pg.evaluate(() => ({
          low: [...document.querySelectorAll('.brand, footer a, .crumbs a, .tools-nav summary, .tools-nav > a, summary')].filter((e) => e.getClientRects().length).map((e) => [e.textContent.trim().slice(0, 20), e.getBoundingClientRect().height]).filter(([, h]) => h < 44).map(([t, h]) => `${t} ${Math.round(h)}`),
          drop: document.querySelector('#drop span') ? document.querySelector('#drop span').checkVisibility() : null,
          hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
        }));
        low.push(...m.low.map((x) => u + ' ' + x));
        if (m.drop !== null) assert.equal(m.drop, false, u + ': drop sentence hidden on a touch phone');
        assert.equal(m.hscroll, 0, u + ': sideways scroll');
      }
      assert.deepEqual(low, [], 'links under 44 px at 360 px');
      await ctx.close();
      const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } }); const p2 = await ctx2.newPage();
      await p2.goto(`${base}/en/merge-pdf/`, { waitUntil: 'load' });
      const d = await p2.evaluate(() => { const s = document.querySelector('#drop span'); return { vis: s.checkVisibility(), lines: s.getClientRects().length }; });
      assert.deepEqual(d, { vis: true, lines: 1 }, 'desktop: drop sentence shown on one line');
      await ctx2.close();
      results.push('touch targets: brand, footer, breadcrumb links, menu buttons and summaries >= 44 px at 360 px; drop sentence hidden on touch phones, whole on desktop');
    }
    { // header menu (redesign 2026-11-30, regrouped the same day): Tools (one <details>: every tool under its group name,
      // tools.mjs GROUPS) + Guides. At 360 px every tool link is on screen (scrolled into view inside the panel at most,
      // the page not scrolled) and is what a tap there hits after ONE tap on Tools, with and without JavaScript; the
      // header is one row with the site name (<= 60 px at 360; 101 px with three group buttons); no sideways scroll open;
      // every page has exactly one aria-current, on the link to itself (a guide: Guides, "true"); the
      // group of the current tool is marked; Esc closes the open group and puts focus back on its button; focus
      // leaving the group or a tap elsewhere closes it.
      const html = (u) => fetch(base + u).then((r) => r.text());
      const { all: pages, listed: locs } = pagesOf(JSON.parse(await html('/assets/manifest.json')), await html('/sitemap.xml'));
      assert.ok(pages.length >= PAGE_IDS.length + 5, 'pages: ' + pages.length);
      // tool list above the footer (2026-11-30): every page but the home page has one, outside <main> and before
      // <footer>, with each tool linked exactly once, in TOOL_IDS (header) order, grouped like the header; on a tool
      // page its own link there carries aria-current="page" too (checked here, then left out of the one-per-page count)
      const indexRe = /<nav class="tool-index" aria-labelledby="tool-index-h"><h2 id="tool-index-h">([^<]+)<\/h2>((?:(?!<\/nav>)[\s\S])*)<\/nav>/;
      const headerGroups = (h) => [...h.match(/<nav class="tools-nav"[\s\S]*?<\/nav>/)[0].matchAll(/<p class="nav-h" id="nh-([a-z]+)">([^<]+)<\/p><ul aria-labelledby="nh-\1">((?:(?!<\/ul>).)*)<\/ul>/g)].map((m) => [m[2], [...m[3].matchAll(/href="([^"]+)"/g)].map((x) => x[1])]);
      // groups (2026-11-30): GROUPS order, each tool in its own group (tools.mjs), the five tools moved out of the old
      // "File tools" in theirs; "Coming next" names as plain text (no link) after a group's list, exactly GROUPS coming
      const { TOOLS: TT, GROUPS: GG, UI: UU } = await import(path.join(ROOT, 'tools.mjs'));
      const NAV_IDS = GG.flatMap((g) => PAGE_IDS.filter((id) => TT.find((x) => x.id === id).group === g.id));
      assert.deepEqual([...NAV_IDS].sort(), [...PAGE_IDS].sort(), 'every page in PAGE_IDS is in one group');
      assert.deepEqual(Object.fromEntries(['fix-csv-for-excel', 'hwp-viewer', 'fix-zip-file-names', 'repair-wav', 'car-depreciation'].map((id) => [id, TT.find((x) => x.id === id).group])),
        { 'fix-csv-for-excel': 'data', 'hwp-viewer': 'doc', 'fix-zip-file-names': 'archive', 'repair-wav': 'archive', 'car-depreciation': 'calc' }, 'groups of the former file tools (ROADMAP.md)');
      const wantGroupsIn = (lang) => GG.map((g) => [UU[lang].navGroups[g.id].replace(/&/g, '&amp;'), NAV_IDS.filter((id) => TT.find((x) => x.id === id).group === g.id).map((id) => hrefIn(lang, id)), g.coming.length ? `${UU[lang].comingNext}: ${g.coming.join(', ')}`.replace(/&/g, '&amp;') : null]);
      const wantGroups = wantGroupsIn('en');
      { const home = await html('/'); // home page: a section per group, its h2, its cards, its coming line
        const secs = [...home.matchAll(/<section class="home-group" aria-labelledby="g-([a-z]+)"><h2 id="g-\1">([^<]+)<\/h2><ul class="cards">((?:(?!<\/ul>).)*)<\/ul>(?:<p class="coming">([^<]*)<\/p>)?<\/section>/g)];
        assert.deepEqual(secs.map((m) => [m[2], [...m[3].matchAll(/<li class="card"><a href="([^"]+)"/g)].map((x) => x[1]), m[4] ?? null]), wantGroups, 'home: one section per group, in GROUPS order, with its tools and coming names');
        assert.ok(!/<p class="coming">[^<]*<a /.test(home) && !/<p class="coming">[^<]*(soon|20\d\d)/i.test(home), 'home: coming lines are plain text, no link, no date');
        // the short list over the groups (test E4, 2026-12-08): right after the lead and before the first group, its h2, the
        // tools in tools.mjs UI.en.homeStart (each a tool page, at most 2 per group), still in their group cards below;
        // a heading that claims nothing that was not measured; not on the Korean home
        const S = UU.en.homeStart, st = home.match(/<\/p><section class="home-start" aria-labelledby="start-h"><h2 id="start-h">([^<]+)<\/h2><ul>((?:(?!<\/ul>).)*)<\/ul><\/section><section class="home-group"/);
        assert.ok(st && /<p class="lead">[^<]*$/.test(home.slice(0, home.indexOf(st[0]))), 'home: the short list sits between the lead and the first group section');
        assert.equal(st[1], S.title, 'home: short list heading from tools.mjs');
        assert.ok(!/\b(popular|most|best|top|trending|everyone|people|favou?rite|recommended)\b/i.test(S.title), 'home: short list heading claims nothing unmeasured: ' + S.title);
        const startLinks = [...st[2].matchAll(/<li><a href="([^"]+)">([^<]+)<\/a><\/li>/g)];
        assert.deepEqual(startLinks.map((x) => x[1]), S.ids.map((id) => `/en/${id}/`), 'home: short list links = homeStart ids, in order');
        assert.ok(S.ids.length >= 4 && S.ids.length <= 8 && new Set(S.ids).size === S.ids.length, 'home: 4 to 8 tools, each once');
        for (const [, href, name] of startLinks) { const id = href.slice(4, -1); assert.ok(PAGE_IDS.includes(id) && locs.includes(href), href + ': a tool page in the sitemap'); assert.equal(name, TT.find((x) => x.id === id).name.en.replace(/&/g, '&amp;'), href + ': its tool name'); }
        const perGroup = {}; for (const id of S.ids) { const g = TT.find((x) => x.id === id).group; perGroup[g] = (perGroup[g] || 0) + 1; }
        assert.ok(Object.values(perGroup).every((n) => n <= 2), 'home: at most 2 tools per group in the short list ' + JSON.stringify(perGroup));
        assert.ok(!/home-start/.test(await html('/ko/')), 'Korean home: no short list (English only)'); }
      let indexed = 0;
      for (const u of [...pages, '/404.html']) {
        const h = await html(u), m = h.match(indexRe);
        if (u === '/' || u === '/ko/') { assert.equal(m, null, u + ': home: no tool list above the footer'); continue; }
        assert.ok(m, u + ': tool list above the footer');
        const lang = langOf(u);
        if (lang === 'ko') { // a Korean page: one sentence says where the other links go; every link to an English page has hreflang="en" and ends in "(영어)", the others none
          assert.ok(m[2].startsWith(`<p class="lang-note">${UU.ko.inEnglishNote}</p>`), u + ': tool list says that links without a Korean page go to the English page');
          // (the language menu names the languages; links written in an article say "(영어)" in their text)
          const art = (h.match(/<article class="article">([\s\S]*?)<\/article>/) || [, ''])[1], rest = h.replace(/<nav class="langs"[\s\S]*?<\/nav>/, '').replace(art, '');
          for (const [, href, attrs, text] of rest.matchAll(/<a href="([^"]+)"([^>]*)>([^<]*)<\/a>/g)) if (href.startsWith('/en/') || href === '/') assert.ok(/hreflang="en"/.test(attrs) && text.endsWith(' (영어)'), `${u}: link to the English page ${href} marked: ${attrs} ${text}`); else if (href.startsWith('/ko/')) assert.ok(!/hreflang/.test(attrs) && !text.endsWith('(영어)'), `${u}: link ${href} to a Korean page not marked as English`);
          for (const [, href, attrs, text] of art.matchAll(/<a href="(\/en\/[^"]*|\/)"([^>]*)>([^<]*)<\/a>/g)) assert.ok(/hreflang="en"/.test(attrs) && /\(영어\)$/.test(text), `${u}: article link to the English page ${href} has hreflang="en" and says so: ${attrs} ${text}`);
        }
        assert.ok(h.indexOf('</main>') < h.indexOf(m[0]) && h.indexOf(m[0]) < h.indexOf('<footer>') && /<\/main>\s*$/.test(h.slice(0, h.indexOf(m[0]))) && /^\s*<footer>/.test(h.slice(h.indexOf(m[0]) + m[0].length)), u + ': tool list right after </main> and before <footer>');
        const hrefs = [...m[2].matchAll(/<a href="([^"]+)"/g)].map((x) => x[1]);
        assert.deepEqual(hrefs, NAV_IDS.map((id) => hrefIn(lang, id)), u + `: tool list links = the ${PAGE_IDS.length} tools once each, in group order (from a Korean page: the Korean page where there is one)`);
        const groups = [...m[2].matchAll(/<section><h3>([^<]+)<\/h3><ul>((?:(?!<\/ul>).)*)<\/ul>(?:<p class="coming">([^<]*)<\/p>)?<\/section>/g)].map((g) => [g[1], [...g[2].matchAll(/href="([^"]+)"/g)].map((x) => x[1]), g[3] ?? null]);
        assert.deepEqual(groups, wantGroupsIn(lang).map((g) => [g[0], g[1], null]), u + ': tool list groups = GROUPS; planned names are on the home page only');
        assert.deepEqual(groups.map((g) => g.slice(0, 2)), headerGroups(h), u + ': tool list groups = header menu groups');
        const own = [...m[2].matchAll(/<a href="([^"]+)" aria-current="page">/g)].map((x) => x[1]);
        assert.deepEqual(own, PAGE_IDS.some((id) => u === `/${lang}/${id}/`) ? [u] : [], u + ': aria-current in the tool list only on its own link');
        const names = [...h.matchAll(/<nav [^>]*aria-label(?:ledby)?="([^"]+)"/g)].map((x) => x[1] === 'tool-index-h' ? m[1] : x[1]);
        assert.equal(new Set(names).size, names.length, u + ': navigation landmark names unique ' + JSON.stringify(names));
        indexed++;
      }
      for (const u of pages) {
        const h0 = await html(u), h = h0.replace(indexRe, ''), cur = [...h.matchAll(/<a [^>]*aria-current="(page|true)"[^>]*>/g)];
        assert.equal(cur.length, 1, `${u}: aria-current ${cur.length}`);
        const href = (cur[0][0].match(/href="([^"]+)"/) || [])[1];
        if (u.startsWith('/en/guides/') && u !== '/en/guides/') assert.deepEqual([href, cur[0][1]], ['/en/guides/', 'true'], u + ': guide marks Guides');
        else assert.deepEqual([href, cur[0][1]], [u, 'page'], u + ': aria-current on its own link');
        const tool = PAGE_IDS.find((id) => u === `/${langOf(u)}/${id}/`);
        if (tool) assert.ok(new RegExp(`<details class="nav-all here"[^>]*><summary>(?:(?!</summary>).)+</summary><div class="nav-panel">(?:(?!</details>).)*href="${u}" aria-current="page"`).test(h), u + ': Tools is marked');
        else assert.ok(!/nav-all here/.test(h), u + ': Tools not marked');
      }
      for (const js of [true, false]) {
        const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, javaScriptEnabled: js }); const pg = await ctx.newPage();
        const off = [];
        for (const id of [...PAGE_IDS, 'guides']) {
          await pg.goto(`${base}/en/${id === 'guides' ? 'merge-pdf' : id}/`, { waitUntil: 'load' });
          const sel = `.tools-nav a[href="/en/${id}/"]`;
          const s = await pg.$(`.tools-nav details:has(a[href="/en/${id}/"]) > summary`);
          if (s) await s.tap(); else assert.equal(id, 'guides', id + ': link outside a group');
          const m = await pg.evaluate((sel) => { const a = document.querySelector(sel), p = a.closest('.nav-panel'); if (p) { const r = a.getBoundingClientRect(), q = p.getBoundingClientRect(); if (r.bottom > q.bottom) p.scrollTop += r.bottom - q.bottom + 8; }
            const b = a.getBoundingClientRect(), e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
            return { ok: b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight && (e === a || a.contains(e)), h: b.height, hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, scrollY,
              header: document.querySelector('header.top').getBoundingClientRect().height, open: document.querySelectorAll('.tools-nav details[open]').length }; }, sel);
          if (!m.ok || m.h < 48 || m.hscroll || m.scrollY || m.header > 60 || m.open > 1) off.push(`${id} ${JSON.stringify(m)}`);
        }
        assert.deepEqual(off, [], `360 px, JavaScript ${js ? 'on' : 'off'}: a tool link not on screen after one tap on Tools`);
        await ctx.close();
      }
      // review 2026-11-30: 320 px with the WCAG 1.4.12 text spacing, no sideways scroll with a group closed or open and
      // every menu button on screen (bypassCSP only to add the spacing style: the page's own CSP refuses inline styles);
      // with JavaScript off, focus moved into the page hides the open panel (it would cover the focused element); in
      // print the menu is not shown; the dark panel edge is 3:1 on the page
      for (const js of [true, false]) { // addStyleTag runs a script in the page, so the spacing pass is with JavaScript on (nav.js only adds a class)
        const ctx = await browser.newContext({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, javaScriptEnabled: js, bypassCSP: true }); const pg = await ctx.newPage();
        const bad = [];
        for (const id of js ? ['remove-location', 'organize-pdf', 'guides', 'repair-wav'] : []) { /* repair-wav: its 4 GiB select ran 34 px past 320 px with this spacing (review 2026-11-30) */
          await pg.goto(`${base}/en/${id}/`, { waitUntil: 'load' });
          await pg.addStyleTag({ content: '* { letter-spacing: .12em !important; word-spacing: .16em !important; line-height: 1.5 !important; } p { margin-bottom: 2em !important; }' });
          for (const g of [null, 0]) {
            if (g !== null) await (await pg.$$('.tools-nav summary'))[g].tap();
            const m = await pg.evaluate(() => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
              off: [...document.querySelectorAll('.tools-nav summary, .nav-guides, .tools-nav details[open] a, .tools-nav details[open] .nav-h')].map((e) => e.getBoundingClientRect()).filter((b) => b.left < 0 || b.right > 320).length }));
            if (m.hscroll || m.off) bad.push(`${id} group ${g} ${JSON.stringify(m)}`);
          }
        }
        assert.deepEqual(bad, [], '320 px with wider text spacing');
        if (!js) {
          await pg.goto(`${base}/en/remove-location/`, { waitUntil: 'load' }); await (await pg.$$('.tools-nav summary'))[0].tap();
          const shown = () => pg.$eval('.tools-nav details[open] .nav-panel', (u) => getComputedStyle(u).display !== 'none');
          assert.equal(await shown(), true, 'JavaScript off: the tapped group shows its panel');
          await pg.focus('main a'); assert.equal(await shown(), false, 'JavaScript off: focus in the page hides the open panel');
          await pg.focus('.tools-nav summary'); assert.equal(await shown(), true, 'JavaScript off: focus back in the menu shows it again');
        }
        await ctx.close();
      }
      { const ctx = await browser.newContext({ viewport: { width: 768, height: 900 }, colorScheme: 'dark' }); const pg = await ctx.newPage();
        await pg.goto(`${base}/en/remove-location/`, { waitUntil: 'load' }); await pg.click('.tools-nav details.here > summary');
        assert.equal(await pg.$eval('.tools-nav details[open] .nav-panel', (u) => getComputedStyle(u).borderTopColor), 'rgb(111, 122, 144)', 'dark panel edge: --control, 4.2:1 on --bg (contrast.txt)');
        await pg.emulateMedia({ media: 'print' });
        assert.equal(await pg.$eval('.tools-nav', (n) => n.getBoundingClientRect().height), 0, 'print: header menu hidden');
        assert.equal(await pg.$eval('.tool-index', (n) => n.getBoundingClientRect().height), 0, 'print: tool list hidden');
        await pg.emulateMedia({ media: 'screen' });
        assert.equal(await pg.$eval('.tool-index', (n) => new Set([...n.querySelectorAll('section')].map((s) => Math.round(s.getBoundingClientRect().left))).size), 3, '768 px: tool list groups side by side, 3 columns');
        assert.equal(await pg.$eval('.nav-cols', (n) => new Set([...n.querySelectorAll('.nav-h')].map((s) => Math.round(s.getBoundingClientRect().left))).size), 3, '768 px: the Tools panel shows the groups in 3 columns');
        await pg.setViewportSize({ width: 1280, height: 800 });
        assert.deepEqual(await WAIT.settled(pg, () => { const n = document.querySelector('.nav-panel'); const r = n.getBoundingClientRect(); return { cols: new Set([...n.querySelectorAll('.nav-h')].map((s) => Math.round(s.getBoundingClientRect().left))).size, inner: n.scrollHeight - n.clientHeight, fits: r.bottom <= innerHeight }; }), { cols: GG.length, inner: 0, fits: true }, '1280 px: the Tools panel shows every group in its own column, all tools at once');
        await pg.setViewportSize({ width: 768, height: 900 });
        await ctx.close(); }
      { const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true }); const pg = await ctx.newPage();
        await pg.goto(`${base}/en/merge-pdf/`, { waitUntil: 'load' });
        const m = await pg.$eval('.tool-index', (n) => ({ low: [...n.querySelectorAll('a')].filter((a) => a.getBoundingClientRect().height < 48).length,
          lefts: new Set([...n.querySelectorAll('section')].map((s) => Math.round(s.getBoundingClientRect().left))).size, hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth }));
        assert.deepEqual(m, { low: 0, lefts: 1, hscroll: 0 }, '360 px: tool list in one column, links >= 48 px, no sideways scroll');
        await ctx.close(); }
      { // the home's short list at 360 x 740: every link on the first screen, 48 x 48 px or more, no sideways scroll, no layout
        // shift; Tab after the header reaches its links in screen order, before the first group card
        const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true }); const pg = await ctx.newPage();
        await pg.addInitScript(() => { window.__ls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__ls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
        await pg.goto(`${base}/`, { waitUntil: 'load' });
        const m = await WAIT.settled(pg, () => ({ links: [...document.querySelectorAll('.home-start a')].map((a) => { const b = a.getBoundingClientRect(), e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return b.width >= 48 && b.height >= 48 && b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight && (e === a || a.contains(e)); }),
          before: document.querySelector('.home-start').compareDocumentPosition(document.querySelector('.home-group')) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : 0, hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
          shift: window.__ls }));
        assert.deepEqual(m, { links: UU.en.homeStart.ids.map(() => true), before: 1, hscroll: 0, shift: 0 }, '360 px home: short list links on the first screen, >= 48 x 48 px, before the groups, no sideways scroll, no layout shift');
        const order = []; await pg.focus('header.top a.brand');
        for (let i = 0; i < 40 && order.length < UU.en.homeStart.ids.length + 1; i++) { await pg.keyboard.press('Tab'); const f = await pg.evaluate(() => { const a = document.activeElement; return a.closest('.home-start') ? a.getAttribute('href') : a.closest('.home-group') ? 'group' : null; }); if (f) order.push(f); }
        assert.deepEqual(order, [...UU.en.homeStart.ids.map((id) => `/en/${id}/`), 'group'], '360 px home: Tab reaches the short list in screen order, then the group cards');
        await ctx.close(); }
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }); const pg = await ctx.newPage();
      await pg.goto(`${base}/en/crop-image/`, { waitUntil: 'load' });
      const openList = () => pg.$$eval('.tools-nav details', (ds) => ds.map((d) => d.open));
      await pg.focus('.tools-nav summary'); await pg.keyboard.press('Enter');
      assert.deepEqual(await openList(), [true], 'Enter opens Tools');
      await pg.keyboard.press('Tab');
      assert.equal(await pg.evaluate(() => document.activeElement.getAttribute('href')), '/en/images-to-pdf/', 'Tab goes into the open list');
      await pg.keyboard.press('Escape');
      assert.deepEqual([await openList(), await pg.evaluate(() => document.activeElement.textContent)], [[false], 'Tools'], 'Esc closes and returns focus to the button');
      await pg.keyboard.press('Enter'); for (let i = 0; i <= PAGE_IDS.length; i++) await pg.keyboard.press('Tab'); // past every tool link
      assert.deepEqual([await openList(), await pg.evaluate(() => document.activeElement.textContent)], [[false], 'Guides'], 'Tab past the list closes it');
      // a point outside the open list: with 27 tools the list reached y 700 at 1280 x 800 (the fixed point 640, 700 landed on it)
      await pg.focus('.tools-nav summary'); await pg.keyboard.press('Enter');
      const away = await pg.$eval('.tools-nav details', (d) => { const r = [...d.querySelectorAll('*')].reduce((a, e) => { const b = e.getBoundingClientRect(); return b.width ? { l: Math.min(a.l, b.left), r: Math.max(a.r, b.right), b: Math.max(a.b, b.bottom) } : a; }, { l: 1e9, r: 0, b: 0 }); return r.r + 20 < innerWidth ? [r.r + 10, Math.min(innerHeight - 5, 400)] : r.l > 20 ? [r.l - 10, 400] : [innerWidth / 2, Math.min(innerHeight - 5, r.b + 10)]; });
      await pg.mouse.click(away[0], away[1]);
      assert.deepEqual(await openList(), [false], 'a click elsewhere closes Tools');
      assert.ok(await pg.$eval('.tools-nav details.here > summary', (e) => e.textContent === 'Tools' && getComputedStyle(e).borderBottomColor !== 'rgba(0, 0, 0, 0)'), 'on a tool page the Tools button is underlined');
      await ctx.close();
      results.push(`groups: ${GG.length} (${GG.map((g) => `${g.id} ${NAV_IDS.filter((id) => TT.find((x) => x.id === id).group === g.id).length}`).join(', ')}), home sections and coming lines as text; tool list above the footer: ${indexed} pages (all but home, 404 included) with the ${PAGE_IDS.length} tools once each in header order and groups, own link aria-current, unique navigation landmark names; one column and links >= 48 px at 360, groups side by side at 768, hidden in print`);
      results.push(`header menu: ${pages.length} pages with one aria-current each; at 360 px all ${PAGE_IDS.length} tool links + Guides on screen after one tap on Tools, with and without JavaScript, header one row <= 60 px; Tools panel 3 columns at 768, a column per group at 1280; Enter/Tab/Esc, Tab out and click outside close the group; 320 px with WCAG 1.4.12 spacing no sideways scroll; JavaScript off: focus in the page hides the panel; print hides the menu; dark panel edge 3.2:1`);
    }
    // a note and the automatic save in the same status line
    await tool('en', 'compress-image', ['trunc.jpg'], null, async (b, st) => { assert.ok(/Done\. Please note: trunc\.jpg ends early.*Your browser usually starts saving trunc-small\.jpg now/.test(st), st); assert.equal(st.split('trunc.jpg ends early').length, 2, 'one note, said once: ' + st); });
    // output names: characters that file systems refuse become _, long stems are cut to 100 characters
    { const buf = fs.readFileSync(path.join(FIX, 'two.pdf'));
      const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage();
      await pg.goto(`${base}/en/merge-pdf/`, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', [{ name: 'a:b*c?"d<e>f|g\u0001.pdf', mimeType: 'application/pdf', buffer: buf }, { name: 'two.pdf', mimeType: 'application/pdf', buffer: buf }]);
      await pg.click('#run'); await pg.waitForSelector('#status.ok');
      assert.equal(await pg.getAttribute('#output a.dl', 'download'), 'a_b_c__d_e_f_g_-merged.pdf');
      await pg.goto(`${base}/en/split-pdf/`, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', [{ name: 'x'.repeat(150) + '.pdf', mimeType: 'application/pdf', buffer: buf }]);
      await pg.fill('#ranges', '1'); await pg.click('#run'); await pg.waitForSelector('#status.ok');
      assert.equal(await pg.getAttribute('#output a.dl', 'download'), 'x'.repeat(100) + '-extract.pdf');
      await pg.goto(`${base}/en/compress-image/`, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', [{ name: '???.jpg', mimeType: 'image/jpeg', buffer: fs.readFileSync(path.join(FIX, 'a.jpg')) }, { name: '...jpg', mimeType: 'image/jpeg', buffer: fs.readFileSync(path.join(FIX, 'a.jpg')) }]);
      await pg.click('#run'); await pg.waitForSelector('#status.ok');
      const names = await pg.$$eval('#output a.dl', (as) => as.map((a) => a.getAttribute('download')));
      assert.ok(names.includes('___-small.jpg') && names.includes('file-small.jpg'), 'names ' + names);
      await ctx.close();
      results.push('file names: forbidden characters -> _, stem cut to 100, empty stem -> file');
    }
    // split: a list with no page (only commas) is an error in words, not an empty PDF
    await toolErr('en', 'split-pdf', ['three.pdf'], (pg) => pg.fill('#ranges', ' , ,'), /^The task did not finish\. The page list ", ," names no pages\. Type page numbers such as 1-3, 5, or leave the field empty to save every page\.$/);
    { // split hint names the ZIP only for files of more than one page; a wrong file dropped on a single-file tool keeps the chosen PDF
      const ctx = await browser.newContext(); const pg = await ctx.newPage();
      await pg.goto(`${base}/en/split-pdf/`, { waitUntil: 'networkidle' });
      assert.equal(await pg.$eval('#pages-hint', (e) => e.textContent), 'Leave Pages empty to save every page as its own PDF (with a ZIP of all of them when the PDF has more than one page). Put ; between ranges to get one PDF for each range: 1-3; 4-10; 11-. With the box ticked, each listed page is its own PDF and ; counts like a comma.');
      assert.equal(await pg.getAttribute('#ranges', 'aria-describedby'), 'pages-hint');
      await pg.setInputFiles('#file', [path.join(FIX, 'three.pdf')]);
      await pg.setInputFiles('#file', [path.join(FIX, 'a.jpg')]);
      assert.deepEqual(await pg.$$eval('#filelist .fname', (l) => l.map((e) => e.textContent.split(' · ')[0])), ['three.pdf'], 'chosen PDF kept');
      assert.ok(/^Files selected: 1\nSkipped, not a PDF.*a\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)));
      assert.equal(await pg.getAttribute('#run', 'aria-disabled'), null, 'Start still available');
      await ctx.close();
      results.push('split: hint conditional on page count; a wrong file keeps the chosen PDF');
    }
    await tool('en', 'split-pdf', ['two.pdf'], (pg) => pg.evaluate(() => 0), async (b) => { assert.ok(b.length === 3, 'two pages: 2 + zip'); });
    { // files dropped anywhere on the page are taken (not opened by the browser); a text drag is left alone
      const ctx = await browser.newContext(); const pg = await ctx.newPage();
      await pg.goto(`${base}/en/compress-image/`, { waitUntil: 'networkidle' });
      const b64 = fs.readFileSync(path.join(FIX, 'a.jpg')).toString('base64');
      const r = await pg.evaluate((b64) => {
        const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer(); dt.items.add(new File([bin], 'a.jpg', { type: 'image/jpeg' }));
        const over = new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true });
        document.querySelector('h1').dispatchEvent(over);
        const lit = document.getElementById('drop').classList.contains('over');
        const ev = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
        document.querySelector('footer').dispatchEvent(ev);
        const t = new DataTransfer(); t.setData('text/plain', 'x');
        const tev = new DragEvent('drop', { dataTransfer: t, bubbles: true, cancelable: true });
        document.querySelector('h1').dispatchEvent(tev);
        return { overPrevented: over.defaultPrevented, lit, dropPrevented: ev.defaultPrevented, textPrevented: tev.defaultPrevented };
      }, b64);
      assert.deepEqual(r, { overPrevented: true, lit: true, dropPrevented: true, textPrevented: false });
      assert.deepEqual(await pg.$$eval('#filelist .fname', (l) => l.map((e) => e.textContent.split(' · ')[0])), ['a.jpg']);
      assert.equal(await pg.$eval('#drop', (e) => e.classList.contains('over')), false, 'highlight removed after the drop');
      await ctx.close();
      results.push('drop anywhere: a file dropped on the footer is listed (dragover and drop prevented, box highlighted); a text drop is left alone');
    }
    { // phone: after choosing files, Start is on screen without scrolling
      const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true }); const pg = await ctx.newPage(); const pk = pickers(pg);
      const out = [];
      for (const [id, f] of [['images-to-pdf', ['a.jpg', 'b.png', 'c.webp']], ['compress-image', ['a.jpg', 'b.png', 'c.webp']], ['resize-image', ['a.jpg']], ['watermark-pdf', ['three.pdf']], ['add-page-numbers', ['three.pdf']], ['crop-image', ['a.jpg']]]) {
        await pg.goto(`${base}/en/${id}/`, { waitUntil: 'networkidle' });
        const [fc] = await Promise.all([pk.next(), pg.tap('label.picker')]);
        await fc.setFiles(f.map((x) => path.join(FIX, x)));
        const r = await WAIT.settled(pg, () => { const b = document.getElementById('run').getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; }, null, { minMs: 300 });
        assert.ok(r, id + ': Start below the fold after choosing files');
        out.push(id);
      }
      await ctx.close();
      results.push('mobile: Start in view right after choosing files (' + out.join(', ') + ')');
    }
  }


  // ---------- Remove Location (2026-11-30): the development test files of the test plan through the page ----------
  // (bets/webtools/improve/data/round15-strip-location/dev, generated files with made-up positions; tests/location-meta.mjs
  // checks the same files in Node in more depth). Here: one batch of all 19, the line per file, the saved copies read
  // with exiftool, refusals in words, phone width, axe with results shown, keyboard only, the page text.
  async function locChecks() {
    const DEV = path.join(ROOT, '../improve/data/round15-strip-location/dev');
    const { execFileSync } = require('child_process'); const os = require('os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-loc-e2e-'));
    const LOCTAG = /^(GPS\w*|City|State|Province-State|Country|Country-Primary\w+|Sub-?location|Location\w*|\w*ISO6709|\w*Coordinates|Latitude|Longitude|\w*LocationShown\w*|\w*LocationCreated\w*)$/i;
    const locLeft = (f) => Object.keys(JSON.parse(execFileSync('exiftool', ['-a', '-G1', '-s', '-j', f], { encoding: 'utf8' }))[0]).filter((k) => !/^(Composite|File|System|ExifTool):/.test(k) && k.includes(':') && LOCTAG.test(k.split(':')[1]) && !/GPSVersionID$/.test(k));
    const good = fs.readdirSync(DEV).filter((x) => /^[jphwmv]\d\d/.test(x)).sort();
    const bad = { 'x01-truncated.jpg': /x01-truncated\.jpg looks cut off/, 'x02-text-named.jpg': /x02-text-named\.jpg could not be read as a JPG, PNG, WebP, HEIC, MOV or MP4 file/, 'x03-empty.png': /x03-empty\.png is empty \(0 bytes\)/,
      'x04-jpeg-named.heic': /x04-jpeg-named\.heic is a JPG file with a \.heic name, so it was not changed\. Rename it to end in \.jpg/, 'x05-truncated.mov': /x05-truncated\.mov looks cut off/ };
    const out = [];
    const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`remove-location: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`remove-location: ${m.text()}`); });
      pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
      await pg.goto(`${base}/en/remove-location/`, { waitUntil: 'networkidle' }); return [ctx, pg]; };
    const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
    { // the whole batch, plus the 5 broken files: 19 copies, 5 sentences, a ZIP, nothing requested while working
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [...good, ...Object.keys(bad)].map((x) => path.join(DEV, x)));
      assert.equal(await pg.$$eval('#filelist li', (l) => l.length), 24, 'remove-location: 24 files listed (HEIC, MOV, MP4 accepted)');
      const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
      const st = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
      assert.ok(/\bok\b/.test(st), 'remove-location batch: ' + st);
      const shown = await pg.$$eval('#output .notes li', (l) => l.map((e) => e.textContent));
      for (const [f, re] of Object.entries(bad)) assert.ok(shown.some((t) => re.test(t)) || re.test(st), `remove-location batch: no sentence for ${f}: ${st} ${shown.join(' | ')}`);
      const rows = await pg.$$eval('#output .dl-row', (l) => l.map((r) => ({ name: (r.querySelector('a.dl') || {}).getAttribute?.('download'), href: (r.querySelector('a.dl') || {}).href, line: (r.querySelector('.sl-result') || {}).textContent || '' })));
      const zip = rows.find((r) => r.name === 'location-removed.zip'); assert.ok(zip, 'remove-location: ZIP of all copies');
      const files = rows.filter((r) => r.name && r.name !== 'location-removed.zip');
      assert.equal(files.length, good.length - 2, 'remove-location: one copy per file with a location, none for j04, m04 and the broken ones');
      const lines = await pg.$$eval('#output .sl-result', (l) => l.map((e) => e.textContent));
      assert.ok(shown.some((t) => t === 'No copy for 2 files: they had none of the location fields this tool reads (see the line for each file).') || st.includes('No copy for 2 files'), 'remove-location: note about files without a copy: ' + st);
      for (const f of good) {
        if (/^(j04|m04)/.test(f)) { // no location field: no copy, only the line
          assert.ok(!files.some((x) => x.name.startsWith(f.replace(/\.\w+$/, ''))), f + ': no copy without a location');
          assert.ok(lines.includes(`${f}: none of the location fields this tool reads were in the file to begin with, so no copy was made; your original is unchanged. Places this tool does not read (see the list on this page) were not checked.`), f + ': line ' + lines.join(' | '));
          continue;
        }
        const r = files.find((x) => x.name === f.replace(/\.(\w+)$/, '-location-removed.$1')); assert.ok(r, 'copy of ' + f);
        const buf = await blobOf(pg, r.href), dst = path.join(tmp, f); fs.writeFileSync(dst, buf);
        assert.deepEqual(locLeft(dst), [], `remove-location ${f}: exiftool location tags in the copy`);
        const orig = fs.readFileSync(path.join(DEV, f));
        assert.match(r.line, new RegExp(`^${f.replace('.', '\\.')}: removed \\d+ location fields? \\(.+\\)\\. Read back from the new copy: 0 of the location fields this tool reads are left\\.$`)); assert.ok(!buf.equals(orig), f + ': copy changed');
        if (/\.(heic|mov|mp4|png|webp)$/.test(f)) assert.equal(buf.length, orig.length, f + ': same size');
      }
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], 'remove-location: requests while working');
      // axe with the results and notes on screen, light and dark
      const axeSrc = fs.readFileSync(AXE, 'utf8');
      for (const scheme of ['light', 'dark']) {
        await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${scheme} remove-location with results: ${v.join(' | ')}`);
      }
      await ctx.close();
      out.push(`batch of 24: 17 copies named -location-removed with 0 exiftool location tags (HEIC/MOV/MP4/PNG/WebP same size), j04 and m04 no copy and their line, 5 refusals in words, ZIP, 0 requests; axe 0 light/dark with results`);
    }
    for (const [f, re] of Object.entries(bad)) { // alone: the run ends in that sentence and offers no file
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [path.join(DEV, f)]); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      const [cls, msg] = await pg.$eval('#status', (e) => [e.className, e.textContent]);
      assert.ok(/err/.test(cls) && re.test(msg) && !RAW.test(msg), `remove-location ${f}: ${msg}`);
      assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, f + ': no download');
      await ctx.close();
    }
    out.push('5 broken files alone: error sentence with the file name, no download');
    { // review cases (tests/location-cases): a part this tool does not read is named before the line; a location in
      // a top-level box is removed; a hostile file ends in a sentence quickly
      const CASES = path.join(__dirname, 'location-cases');
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', ['j11-makernote-only.jpg', 'tl-meta.mp4', 'v05-texttrack.mp4'].map((x) => path.join(CASES, x)));
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      const lines = await pg.$$eval('#output .sl-result', (l) => l.map((e) => [e.className, e.textContent]));
      assert.ok(lines.some(([c, t]) => /sl-warn/.test(c) && t.startsWith('Note: j11-makernote-only.jpg has parts this tool does not read (a camera maker note') && t.includes('j11-makernote-only.jpg: this tool found none of the location fields it reads, but the file has parts it could not read')), 'maker note warning: ' + JSON.stringify(lines));
      assert.ok(lines.some(([c, t]) => t.startsWith('Note: v05-texttrack.mp4 has parts this tool does not read (a data, text or subtitle track in the video).')), 'track warning: ' + JSON.stringify(lines));
      assert.ok(lines.some(([, t]) => t.startsWith('tl-meta.mp4: removed 1 location field')), 'top-level meta: ' + JSON.stringify(lines));
      await ctx.close();
      const [c2, p2] = await open(); const t0 = Date.now();
      await p2.setInputFiles('#file', [path.join(CASES, 'hc-iloc-huge-v2.heic')]); await p2.click('#run'); await p2.waitForSelector('#status.ok, #status.err', { timeout: 10000 });
      const msg = await p2.$eval('#status', (e) => e.textContent);
      assert.ok(/^The task did not finish\. hc-iloc-huge-v2\.heic has a structure this tool does not handle \(an item list longer than its box\), so no copy was made\.$/.test(msg) && Date.now() - t0 < 10000, 'hostile HEIC: ' + msg);
      await c2.close();
      { // a place name left in another field: a copy with a note; a coordinate left: no copy, a sentence with what to do
        const [c3, p3] = await open();
        await p3.setInputFiles('#file', ['f1-iptc-caption-city.jpg', 'f5-bytes-in-icc.jpg'].map((x) => path.join(CASES, x)));
        await p3.click('#run'); await p3.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
        const l3 = await p3.$$eval('#output .sl-result', (l) => l.map((e) => e.textContent)), st3 = await p3.$eval('#status', (e) => e.textContent);
        assert.ok(l3.some((t) => t.startsWith('Note: the place name "Seoul" from a removed field of f1-iptc-caption-city.jpg is also written in another field')), 'place note: ' + JSON.stringify(l3));
        assert.ok(/f5-bytes-in-icc\.jpg: after removing, the stored latitude or longitude was still found elsewhere in the file .*so no copy was made\. A photo editor that shows every metadata field can remove it/.test(st3), 'coordinate left: ' + st3);
        await c3.close();
      }
      out.push('notes for a maker note and a data track before the line, top-level meta box cleaned, hostile HEIC refused in words, place name note, coordinate-left refusal');
    }
    { // the file name is shown as text, never as markup
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(1)>.jpg', mimeType: 'image/jpeg', buffer: fs.readFileSync(path.join(DEV, 'j01-basic.jpg')) }]);
      await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await pg.$$eval('#output img, #filelist img', (l) => l.length), 0, 'file name became markup');
      assert.ok((await pg.$eval('#output .sl-result', (e) => e.textContent)).startsWith('<img src=x onerror=alert(1)>.jpg: removed 12 location fields'), 'file name as text');
      await ctx.close();
    }
    { // keyboard only: Tab to the picker, Enter, choose; Tab to Start, Enter; the next Tab reaches the download
      const [ctx, pg] = await open(); const pk = pickers(pg);
      let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 40, 'keyboard: picker not reached');
      const [fc] = await Promise.all([pk.next(), pg.keyboard.press('Enter')]);
      await fc.setFiles([path.join(DEV, 'h01-basic.heic'), path.join(DEV, 'v01-h264-udta-faststart.mp4')]);
      tabs = 0; while (tabs++ < 20 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 20, 'keyboard: Start not reached');
      await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 10, 'keyboard: download not reached');
      await ctx.close();
      out.push('keyboard only: choose (Enter), Start (Enter), download link reached by Tab');
    }
    { // 360 and 320 px: Start on screen after choosing 3 files, no sideways scroll before and after (long names too); header
      for (const [w, h] of [[360, 740], [320, 640]]) {
        const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
        const long = 'a-very-long-file-name-without-spaces-from-a-messaging-app-' + 'x'.repeat(120) + '.mov';
        const asBuf = (f, type) => ({ name: f, mimeType: type, buffer: fs.readFileSync(path.join(DEV, f)) }); /* Playwright takes paths or buffers, not both */
        await pg.setInputFiles('#file', [asBuf('j01-basic.jpg', 'image/jpeg'), asBuf('h02-orient6.heic', 'image/heic'), { name: long, mimeType: 'video/quicktime', buffer: fs.readFileSync(path.join(DEV, 'm01-hevc-keys-faststart.mov')) }]);
        const m1 = await WAIT.settled(pg, () => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, run: (() => { const r = document.getElementById('run').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })() }), null, { minMs: 300 });
        assert.deepEqual(m1, { hscroll: 0, run: true }, `remove-location ${w} px after choosing: ${JSON.stringify(m1)}`);
        await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
        const m2 = await pg.evaluate(() => { const hd = document.querySelector('header.top').getBoundingClientRect(), nav = document.querySelector('.tools-nav');
          return { hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, header: Math.round(hd.height), navScrolls: nav.scrollWidth > nav.clientWidth, navLinks: nav.querySelectorAll('a').length }; });
        assert.equal(m2.hscroll, 0, `remove-location ${w} px after the run: ${JSON.stringify(m2)}`);
        assert.ok(m2.header <= 120, `header at ${w} px is ${m2.header} px tall`);
        out.push(`${w} px: Start on screen after choosing, no sideways scroll (long name too); header ${m2.header} px, ${m2.navLinks} nav links${m2.navScrolls ? ' in a sideways-scrolling row' : ''}`);
        await ctx.close();
      }
    }
    { // page text: the list of fields read and the limits are there; claims the tests do not back are not
      const html = await (await fetch(`${base}/en/remove-location/`)).text();
      const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
      assert.ok(html.includes('<p class="tool-limit">Removes only the fields listed under What it removes; it can miss other places a location is stored.</p>'), 'remove-location: one-line limit above the tool');
      for (const must of ['cannot promise the file holds no location anywhere', 'street sign', 'already sent or uploaded are not changed', 'What it removes', 'Exif GPS', 'LocationShown', 'IPTC', '©xyz', 'loci', 'com.apple.quicktime.location.ISO6709', 'What it does not read', 'maker note', 'files we generated', 'not with files straight from a phone or camera', 'does not decode or re-save'])
        assert.ok(text.includes(must), `remove-location page: missing "${must}"`);
      const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|without (any )?limit|100 ?%|completely anonymous|fully anonymous|safe to share|iPhone|Galaxy|other tools (can't|cannot|do not)|patent)/i;
      assert.ok(!banned.test(text), 'remove-location page: claim not backed by the tests: ' + (text.match(banned) || [])[0]);
      for (const id of ['compress-image', 'resize-image']) assert.ok((await (await fetch(`${base}/en/${id}/`)).text()).includes('href="/en/remove-location/"'), id + ' links Remove Location');
      out.push('page: field list and limits present, no banned claims; Compress Image and Resize Image link to it');
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    results.push('remove-location: ' + out.join('; '));
  }
  // ---------- Repair WAV (2026-11-30): the development files of the test plan through the page ----------
  // (improve/2026-11-30-repair-wav-prereg.md; made by research/repair-wav/make_cases.py seed 1 into WAV_DIR;
  // tests/wav-repair.mjs checks the engine on the same files in Node). Here: what the page says after choosing and
  // after Start, the copies read back with ffprobe and ffmpeg, refusals in words, no copy of correct files, 0
  // requests, axe with results shown, keyboard only, phone width, the page text.
  async function wavChecks() {
    const { execFileSync, spawnSync } = require('child_process'); const os = require('os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-wav-out-'));
    const { cases } = JSON.parse(fs.readFileSync(path.join(WAV_DIR, 'cases.json'), 'utf8'));
    const names = Object.keys(cases).sort(), fix = names.filter((n) => cases[n].expect === 'repaired'), fine = names.filter((n) => cases[n].expect === 'unchanged'), bad = names.filter((n) => cases[n].expect.startsWith('refused'));
    const REFUSE = { empty: /is empty \(0 bytes\)/, notwav: /does not start like a WAV file \(RIFF, RF64 or BW64\), so it was not changed/, nofmt: /has no readable format chunk \(fmt\) before the audio.*This tool does not guess them/, codec: /holds audio in a format this tool does not repair \(format code 0x0055\)/, bigendian: /is a big-endian RIFX file/, noaudio: /has no audio after its header/ };
    const out = [], sp = (t) => String(t).replace(/\u00a0/g, ' '); // (a number and its unit are held together by a no-break space, asserted below)
    const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`repair-wav: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`repair-wav: ${m.text()}`); });
      pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
      await pg.goto(`${base}/en/repair-wav/`, { waitUntil: 'networkidle' }); return [ctx, pg]; };
    const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
    const planLines = async (pg, n) => { let l = []; for (let i = 0; i < 300 && l.length < n; i++) { l = (await pg.$$eval('#wav-plan > li', (x) => x.map((e) => e.textContent))).map(sp); if (l.length < n) await pg.waitForTimeout(100); } return l; }; /* CSP: no waitForFunction */
    // sentences about the files that can be read at two places (shown, and so read out twice): the lines above Start against the status and the results
    const twice = (pg) => pg.evaluate(() => { const shown = (e) => e.checkVisibility(), below = [...document.querySelectorAll('#status, #output')].filter(shown).map((e) => e.innerText.replace(/\s+/g, ' ')).join(' ');
      return [...document.querySelectorAll('#wav-plan .wav-points > li, #wav-plan .wav-len, #wav-plan > li')].filter(shown).map((e) => e.innerText.replace(/\s+/g, ' ').replace('Start makes a copy with', 'The copy has')).filter((t) => below.includes(t)); });
    const linesUp = (pg) => pg.$$eval('#wav-plan > li', (l) => l.filter((e) => e.checkVisibility()).map((e) => e.textContent.split(':')[0]));
    const frames = (f) => Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration_ts', '-of', 'csv=p=0', f], { encoding: 'utf8' }).trim());
    const audio = (f) => sha256(spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-map', '0:a', '-c', 'copy', '-f', 'data', '-'], { maxBuffer: 1 << 28 }).stdout);
    { // every file at once: a line per file before Start, then copies of the broken ones, sentences for the rest, a ZIP
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', names.map((n) => path.join(WAV_DIR, n)));
      assert.equal(await pg.$$eval('#filelist li', (l) => l.length), names.length, 'repair-wav: every .wav listed');
      const before = await planLines(pg, names.length);
      assert.equal(before.length, names.length, 'repair-wav: a line per file after choosing');
      for (const n of fix) { const t = before.find((x) => x.startsWith(n + ': ')); assert.ok(t && /Start makes a copy with new sizes in its header and the same [\d,]+ audio bytes: [\d.]+ s of (PCM|float) audio, [\d,]+ Hz, \d+-bit, (mono|stereo)\./.test(t), `repair-wav before Start, ${n}: ${t}`); }
      { // the length before and after, first in the line of each broken file (2026-12-23), on screen
        const len = await pg.$$eval('#wav-plan li .wav-len', (l) => l.filter((e) => e.getClientRects().length && e === e.parentElement.firstElementChild).map((e) => e.textContent.replace(/\u00a0/g, ' ')));
        assert.equal(len.length, fix.length, 'repair-wav: a length line for each broken file');
        for (const n of fix) assert.ok(len.some((x) => x.startsWith(n + ': ') && /: (Length [\d.]+ s → [\d.]+ s|Length [\d.]+ s, as its old header said|No usable length → [\d.]+ s)$/.test(x)), `repair-wav length line, ${n}: ${len.filter((x) => x.startsWith(n))}`);
        for (const w of ['s16s-zero.wav: Length 0.000 s → 0.751 s', 's16s-ff.wav: No usable length → 0.751 s', 's16s-cut.wav: Length 0.751 s → 0.501 s', 's16s-riff.wav: Length 0.751 s, as its old header said']) assert.ok(len.includes(w), `repair-wav length line "${w}": ${len.filter((x) => x.startsWith(w.split(':')[0]))}`);
      }
      { // under that line a list, one sentence a point: what is wrong, what Start will do, what is kept or left out (2026-12-24)
        const pts = await pg.$$eval('#wav-plan > li', (l) => l.map((e) => ({ first: e.textContent, len: !!e.querySelector(':scope > .wav-len'), points: [...e.querySelectorAll(':scope > ul.wav-points:last-child > li')].map((x) => x.textContent) })));
        for (const n of fix) { const p = pts.find((x) => x.len && x.first.startsWith(n + ': ')); assert.ok(p && p.points.length >= 3 && p.points.every((t) => /^[A-Z].*\.$/.test(t)) && p.points.findIndex((t) => t.startsWith('Start makes a copy')) >= 1, `repair-wav: the points under ${n}: ${JSON.stringify(p)}`); }
      }
      for (const n of fine) assert.ok(before.some((x) => x.startsWith(n + ': nothing to fix.')), `repair-wav before Start, ${n}`);
      for (const n of bad) assert.ok(before.some((x) => x.includes(n) && REFUSE[cases[n].expect.split(':')[1]].test(x)), `repair-wav before Start, ${n}: ${before.filter((x) => x.includes(n))}`);
      assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, 'repair-wav: nothing saved before Start');
      const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
      const st = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
      assert.ok(/\bok\b/.test(st), 'repair-wav batch: ' + st);
      const notes = st + ' ' + (await pg.$$eval('#output .notes li', (l) => l.map((e) => e.textContent).join(' ')));
      for (const n of bad) assert.ok(notes.includes(n), `repair-wav batch: no sentence for ${n}`);
      assert.ok(notes.includes(`No copy for ${fine.length} files: they had nothing to fix`), 'repair-wav batch: no-copy note: ' + st);
      const rows = await pg.$$eval('#output .dl-row', (l) => l.map((r) => ({ name: (r.querySelector('a.dl') || {}).getAttribute?.('download'), href: (r.querySelector('a.dl') || {}).href, line: ((r.querySelector('.wav-len') || {}).textContent || '').replace(/\u00a0/g, ' '), points: [...r.querySelectorAll('.wav-points > li')].map((x) => x.textContent), order: [...r.children].map((e) => e.matches('a.dl') ? 'link' : e.matches('button') ? 'button' : e.classList[0]).join(' ') })));
      assert.ok(rows.some((r) => r.name === 'repaired-wav.zip'), 'repair-wav: ZIP of all copies');
      const copies = rows.filter((r) => r.name && r.name !== 'repaired-wav.zip');
      assert.equal(copies.length, fix.length, 'repair-wav: one copy per broken file, none for correct or refused ones');
      for (const n of fix) {
        const r = copies.find((x) => x.name === n.replace(/\.wav$/, '-repaired.wav')); assert.ok(r, 'repair-wav: copy of ' + n);
        assert.ok(r.line.startsWith(n + ': ') && /: (Length|No usable length → )/.test(r.line) && r.points.length >= 3 && r.points.findIndex((t) => t.startsWith('The copy has new sizes in its header and the same')) >= 1 && r.points.every((t) => /^[A-Z].*\.$/.test(t)), `repair-wav ${n}: line ${r.line} ${r.points}`);
        assert.equal(r.order, 'wav-len link button wav-noplay wav-points', `repair-wav ${n}: the length, the download, Listen, then the points`);
        const dst = path.join(tmp, n); fs.writeFileSync(dst, await blobOf(pg, r.href));
        assert.equal(frames(dst), cases[n].frames, `repair-wav ${n}: ffprobe sample frames of the copy`);
        assert.equal(audio(dst), cases[n].audio_sha256, `repair-wav ${n}: audio bytes of the copy (SHA-256 of what ffmpeg copies out)`);
      }
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], 'repair-wav: requests while working');
      assert.deepEqual(await twice(pg), [], 'repair-wav: after a batch each sentence is on the page once');
      { // Listen under each copy's link (2026-12-11): a button labelled with the copy's name and no <audio> yet (Chromium
        // reads a blob: address at once whatever preload says, so nothing is opened before a press); pressed, it becomes
        // an <audio> on the link's own Blob address and plays: a copy this browser plays reaches canplay, one it does not
        // play gets its sentence in place of the player (Chromium 128 has no decoder for 64-bit float WAV)
        const rows = await pg.$$eval('#output .dl-row', (l) => l.map((r) => { const a = r.querySelector('a.dl'), b = r.querySelectorAll('button.wav-listen');
          return a && !a.dataset.all ? { name: a.getAttribute('download'), buttons: b.length, text: b[0] && b[0].textContent, label: b[0] && b[0].getAttribute('aria-label'), audio: r.querySelectorAll('audio').length, mark: r.dataset.resultPreview } : null; }).filter(Boolean));
        assert.equal(rows.length, fix.length, 'repair-wav: a row per copy');
        for (const r of rows) assert.deepEqual(r, { name: r.name, buttons: 1, text: 'Listen', label: `Listen to ${r.name}`, audio: 0, mark: 'audio' }, 'repair-wav: Listen of ' + r.name);
        await pg.evaluate(() => { window.__heard = []; for (const ev of ['canplay', 'error']) document.addEventListener(ev, (e) => { const au = e.target; if (!au.matches || !au.matches('audio.wav-play')) return;
          const a = au.closest('.dl-row').querySelector('a.dl'); window.__heard.push({ name: a.getAttribute('download'), ev, same: au.src === a.href, focused: document.activeElement === au }); }, true); });
        const heard = [];
        for (const r of rows) { // a real press each (a user gesture, as the page's play() needs), one at a time
          await pg.click(`#output .dl-row button.wav-listen[aria-label="Listen to ${r.name}"]`);
          heard.push(await WAIT.until(pg, (n) => window.__heard.find((x) => x.name === n), `canplay or error after Listen to ${r.name}`, 15000, r.name));
          heard[heard.length - 1].after = await pg.evaluate(() => { const e = document.activeElement; return e && e.matches('#output a.dl') ? e.getAttribute('download') : e && e.matches('#output audio.wav-play') ? 'player' : 'lost'; });
          await pg.evaluate(() => { for (const au of document.querySelectorAll('#output audio')) au.pause(); });
        }
        for (const h of heard) assert.equal(h.after, /^f64/.test(h.name) ? h.name : 'player', 'repair-wav: after Listen the focus is on the player, or on the download link of a copy that did not play: ' + h.name);
        const NOPLAY = /^f64/; // the copies this browser does not play (measured 2026-12-11; the page says so)
        const said = Object.fromEntries(await pg.$$eval('#output .dl-row', (l) => l.filter((r) => r.querySelector('.wav-noplay')).map((r) => [r.querySelector('a.dl').getAttribute('download'), [r.querySelector('.wav-noplay').textContent, (() => { const au = r.querySelector('audio.wav-play'); return !!au && au.hidden && au.getClientRects().length === 0; })()]]))); // (gone from view, not only marked hidden: style.css sets the player's display)
        for (const h of heard) {
          if (NOPLAY.test(h.name)) assert.deepEqual([h.ev, h.same, said[h.name]], ['error', true, [`This browser could not play ${h.name}. That alone does not mean the copy is wrong: browsers do not play some kinds of WAV audio that audio programs open. Save it and open it in your audio program, or check it with ffprobe or afinfo.`, true]], 'repair-wav: the no-play sentence for ' + h.name);
          else assert.deepEqual([h.ev, h.same, h.focused, said[h.name]], ['canplay', true, true, ['', false]], 'repair-wav: Listen to ' + h.name);
        }
        const nPlayed = heard.filter((h) => h.ev === 'canplay').length, nNot = heard.filter((h) => h.ev === 'error').length;
        assert.ok(nNot >= 1 && nPlayed >= 1, 'repair-wav: both kinds of copy among the test files');
        out.push(`Listen per copy, no <audio> before a press; pressed, an <audio> on the link's Blob: ${nPlayed} reached canplay, ${nNot} 64-bit float copies said they cannot be played here`);
      }
      const axeSrc = fs.readFileSync(AXE, 'utf8');
      for (const scheme of ['light', 'dark']) {
        await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${scheme} repair-wav with results: ${v.join(' | ')}`);
      }
      await ctx.close();
      out.push(`batch of ${names.length}: a line per file before Start; ${fix.length} copies with the expected ffprobe sample count and the same audio SHA-256, ${fine.length} correct files no copy, ${bad.length} refusals in words, ZIP, 0 requests; axe 0 light/dark with results`);
    }
    for (const n of bad) { // alone: the run ends in that sentence and offers no file
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [path.join(WAV_DIR, n)]); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      const [cls, msg] = await pg.$eval('#status', (e) => [e.className, e.textContent]);
      assert.ok(/err/.test(cls) && msg.includes(n) && REFUSE[cases[n].expect.split(':')[1]].test(msg), `repair-wav ${n}: ${msg}`);
      assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, n + ': no download');
      // a file with no header or no format chunk: the page that writes a new header, linked from the refusal
      const links = await pg.$$eval('#output .err-link a', (l) => l.filter((a) => a.getClientRects().length).map((a) => a.getAttribute('href')));
      assert.deepEqual(links, ['notwav', 'nofmt'].includes(cases[n].expect.split(':')[1]) ? ['/en/raw-pcm-to-wav/'] : [], `repair-wav ${n}: link to Raw PCM to WAV`);
      assert.equal(/first rename a copy to end in \.raw\./.test(msg), links.length === 1, `repair-wav ${n}: what to do before that page takes it: ${msg}`);
      await ctx.close();
    }
    { // the example file (2026-12-23): made in the tab, taken as a chosen file, its button gone, repaired; 0 requests
      const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
      await pg.click('#wav-sample');
      { const l = await planLines(pg, 1); assert.ok(l.length === 1 && l[0].startsWith('example-recording.wav: Length 0.000 s → 2.500 s The data chunk says it holds 0 bytes'), 'repair-wav: the example read: ' + l); }
      assert.equal(await pg.$eval('#wav-sample', (e) => e.getClientRects().length), 0, 'repair-wav: the example button gone once a file is there');
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      const r = await pg.$$eval('#output .dl-row', (l) => l.map((x) => ({ name: x.querySelector('a.dl').getAttribute('download'), href: x.querySelector('a.dl').href, len: (x.querySelector('.wav-len') || {}).textContent })));
      assert.deepEqual(r.map((x) => [x.name, sp(x.len)]), [['example-recording-repaired.wav', 'example-recording.wav: Length 0.000 s → 2.500 s']], 'repair-wav: the example repaired');
      const dst = path.join(tmp, 'example.wav'); fs.writeFileSync(dst, await blobOf(pg, r[0].href));
      assert.equal(frames(dst), 20000, 'repair-wav: ffprobe sample frames of the repaired example');
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], 'repair-wav: requests for the example');
      await ctx.close();
    }
    { // two files of one name give two names; a chunk after the audio cut short, and a tag after it, are not sound
      const [ctx, pg] = await open(), tail = fs.readFileSync(path.join(WAV_DIR, 's16s-tail.wav')), whole = fs.readFileSync(path.join(WAV_DIR, 's16s-ok.wav'));
      await pg.setInputFiles('#file', [{ name: 'take.wav', mimeType: 'audio/wav', buffer: tail }, { name: 'take.wav', mimeType: 'audio/wav', buffer: tail.subarray(0, -10) }, { name: 'tagged.wav', mimeType: 'audio/wav', buffer: Buffer.concat([whole, Buffer.from('TAG'.padEnd(128, '\0'), 'latin1')]) }]);
      const l = await planLines(pg, 3);
      assert.ok(/ The LIST chunk after the audio is cut short/.test(l[1]), 'repair-wav: a cut chunk said: ' + l[1]);
      assert.ok(l[2].startsWith('tagged.wav: nothing to fix.') && l[2].includes('The last 128 bytes of the file are an ID3 tag: they are not counted as audio'), 'repair-wav: a tag said: ' + l[2]);
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      const r = await pg.$$eval('#output .dl-row a.dl', (x) => x.filter((a) => !a.dataset.all).map((a) => [a.getAttribute('download'), a.href]));
      assert.deepEqual(r.map((x) => x[0]), ['take-repaired.wav', 'take-repaired (2).wav'], 'repair-wav: two files of one name');
      for (const [name, href] of r) { const dst = path.join(tmp, name); fs.writeFileSync(dst, await blobOf(pg, href)); assert.equal(audio(dst), cases['s16s-tail.wav'].audio_sha256, `repair-wav ${name}: the audio bytes of the original`); }
      await ctx.close();
    }
    { // Stop while a file is read: 24 MiB of zeros, each read of the page held back 30 ms so that the line shows
      const [ctx, pg] = await open(), f = path.join(tmp, 'zeros.wav'), head = Buffer.from(fs.readFileSync(path.join(WAV_DIR, 's16s-zero.wav')).subarray(0, 44));
      assert.equal(head.toString('latin1', 36, 40), 'data', 'the header of the made file'); fs.writeFileSync(f, Buffer.concat([head, Buffer.alloc(24 << 20)]));
      await pg.setInputFiles('#file', [path.join(WAV_DIR, 's16s-ok.wav')]); await planLines(pg, 1);
      await pg.evaluate(() => { const read = Blob.prototype.arrayBuffer; Blob.prototype.arrayBuffer = async function () { await new Promise((r) => setTimeout(r, 30)); return read.call(this); }; });
      const stop = await WAIT.pressWhen(pg, '#wav-stop', () => { const p = document.getElementById('wav-progress'); return p && p.getClientRects().length && /[1-9][\d.]* of 24\.0 MiB/.test(p.textContent) ? { text: p.textContent, lines: document.querySelectorAll('#wav-plan > li').length } : null; });
      await pg.setInputFiles('#file', [f]);
      const { text: seen, lines } = await stop.done();
      assert.equal(lines, 0, 'repair-wav: the line of the file chosen before is gone while the files are read');
      assert.ok(/^Looking for zeros at the end of zeros\.wav: [\d.]+ of 24\.0 MiB/.test(seen), 'repair-wav: the counted line: ' + seen);
      const said = await WAIT.until(pg, () => { const e = document.getElementById('wav-stopped') || document.querySelector('#wav-plan .wav-len'); return e && !document.getElementById('wav-progress') ? e.closest('li').textContent.replace(/\u00a0/g, ' ') : null; }, 'repair-wav: a line after Stop', 15000);
      assert.ok(/^Stopped after [01] of 2 files\. Start reads the rest\.$|At least the last [\dhmins. ]+ of the audio are zeros/.test(said), 'repair-wav: after Stop: ' + said);
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
      assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 1, 'repair-wav: Start after Stop gives the copy');
      await ctx.close();
      out.push('length before and after per file; the example made in the tab and repaired; two files of one name; a cut chunk and a tag not taken for sound; Stop while reading, then Start');
    }
    { // Stop while the ZIP is made (2026-12-24): each read held back 30 ms so that the line shows; no ZIP, the copies keep their links
      const [ctx, pg] = await open(), head = Buffer.from(fs.readFileSync(path.join(WAV_DIR, 's16s-zero.wav')).subarray(0, 44)), body = Buffer.alloc(6 << 20, 7);
      const two = ['one.wav', 'two.wav'].map((n) => { const f = path.join(tmp, n); fs.writeFileSync(f, Buffer.concat([head, body])); return f; });
      await pg.setInputFiles('#file', two); await planLines(pg, 2);
      await pg.evaluate(() => { const read = Blob.prototype.arrayBuffer; Blob.prototype.arrayBuffer = async function () { await new Promise((r) => setTimeout(r, 30)); return read.call(this); }; });
      const stop = await WAIT.pressWhen(pg, '#wav-stop', WAIT.onScreen, ['#wav-stop', '#wav-progress', '^Making the ZIP: [1-9][\\d.]* of 12\\.0 MiB'], { what: 'Stop while the ZIP is made' });
      await pg.click('#run'); await stop.done();
      const said = await WAIT.until(pg, () => (document.getElementById('wav-progress') ? null : [...document.querySelectorAll('#status, #output .notes')].map((e) => e.textContent).join(' ')), 'repair-wav: the end after Stop in the ZIP', 15000);
      assert.ok(said.includes('The ZIP was stopped: save the copies one by one.'), 'repair-wav: Stop in the ZIP: ' + said);
      const left = await pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), !!a.dataset.all, a.href]));
      assert.deepEqual(left.map((x) => x.slice(0, 2)), [['one-repaired.wav', false], ['two-repaired.wav', false]], 'repair-wav: no ZIP after Stop, both copies with their links');
      const dst = path.join(tmp, 'after-stop.wav'), copy = await blobOf(pg, left[1][2]); fs.writeFileSync(dst, copy);
      assert.deepEqual([frames(dst), copy.subarray(44).equals(body)], [body.length / 4, true], 'repair-wav: a copy saved after Stop holds the sound');
      assert.deepEqual([await linesUp(pg), await twice(pg)], [[], []], 'repair-wav: Stop in the ZIP: both files have their result, their lines above Start are away');
      await ctx.close();
      out.push('Stop while the ZIP is made: its sentence, no ZIP, both copies still to be saved');
    }
    { // the lines above Start (2026-12-24): away once a run has said the same below, back for files a run did not get to, drawn anew with other files or the other choice; not a live region while they are put away or back
      const [ctx, pg] = await open(), at = (n) => path.join(WAV_DIR, n), live = () => pg.$eval('#wav-plan', (e) => e.getAttribute('aria-live'));
      await pg.setInputFiles('#file', [at('s16s-tail.wav')]); await planLines(pg, 1);
      assert.deepEqual([await linesUp(pg), await live()], [['s16s-tail.wav'], 'polite'], 'repair-wav: the line of the file after choosing');
      const start = async () => { await pg.click('#run'); await WAIT.until(pg, () => /\b(ok|err)\b/.test(document.getElementById('status').className), 'repair-wav: the end of a run', 30000); };
      for (const k of ['first run', 'Start again']) { await start(); assert.deepEqual([await linesUp(pg), await twice(pg), await live(), await pg.$$eval('#output .wav-points > li', (l) => l.length)], [[], [], 'off', 5], `repair-wav, ${k}: the five points once, with the copy`); }
      await pg.setInputFiles('#file', [at('s16s-ok.wav'), at('bad-no-fmt.wav')]); await planLines(pg, 3);
      assert.deepEqual([(await linesUp(pg)).length, await live()], [3, 'polite'], 'repair-wav: other files: a line for each again');
      await start(); assert.deepEqual([await linesUp(pg), await twice(pg)], [[], []], 'repair-wav: a copy, a right file and a refused one: each said once, below');
      await pg.selectOption('#wav-big', 'split'); await planLines(pg, 3); assert.equal((await linesUp(pg)).length, 3, 'repair-wav: the other 4 GiB choice draws the lines anew');
      await ctx.close();
      // files that are all refused: their sentences stay the list above Start, one line each with its link, and the status points there
      const [c2, p2] = await open(); const none = ['bad-no-fmt.wav', 'bad-rifx.wav'];
      await p2.setInputFiles('#file', none.map(at)); await planLines(p2, 2); await p2.click('#run'); await p2.waitForSelector('#status.err', { timeout: 30000 });
      const st = await p2.$eval('#status', (e) => e.textContent);
      assert.ok(st.includes('2 files were not repaired: the line for each one, above, says why.'), 'repair-wav: two refused files: ' + st);
      assert.deepEqual([(await linesUp(p2)).length, await twice(p2), await p2.$$eval('#wav-plan a', (l) => l.filter((a) => a.checkVisibility()).length)], [2, [], 1], 'repair-wav: two refused files: a line each, once, with the link of the one without a format chunk');
      await c2.close();
      // Stop during a run: the file repaired has its result, the ones not reached have their line again. On a phone, where the
      // lines are longer than the screen: Stop and the count are on it during the run (they were 407 px above it, 2026-12-24)
      const [c3, p3] = await open({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true }), head = Buffer.from(fs.readFileSync(at('s16s-zero.wav')).subarray(0, 44)), many = [['one.wav', Buffer.concat([head, Buffer.alloc(4000, 7)])], ['two.wav', Buffer.concat([head, Buffer.alloc(3 << 20, 7)])], ['three.wav', Buffer.concat([head, Buffer.alloc(4000, 7)])]];
      await p3.setInputFiles('#file', many.map(([name, buffer]) => ({ name, mimeType: 'audio/wav', buffer }))); await planLines(p3, 3);
      await p3.evaluate(() => { const read = Blob.prototype.arrayBuffer; Blob.prototype.arrayBuffer = async function () { await new Promise((r) => setTimeout(r, 150)); return read.call(this); }; });
      const stop = await WAIT.pressWhen(p3, '#wav-stop', WAIT.onScreen, ['#wav-stop', '#wav-progress', '^Repairing file 2 of 3'], { what: 'Stop at the second file' });
      await p3.evaluate(() => { window.__seen = []; new MutationObserver(() => { const b = document.getElementById('wav-stop'); if (b) { const r = b.getBoundingClientRect(); window.__seen.push([r.top >= 0 && r.bottom <= innerHeight, [...document.querySelectorAll('#wav-plan > li')].filter((e) => e.checkVisibility()).length]); } }).observe(document.body, { childList: true, subtree: true, characterData: true }); });
      await p3.tap('#run'); await stop.done(); await WAIT.until(p3, () => /\b(ok|err)\b/.test(document.getElementById('status').className), 'repair-wav: the end after Stop', 30000);
      assert.ok((await p3.$eval('#status', (e) => e.textContent)).includes('Stopped after 1 of 3 files.'), 'repair-wav: Stop in a run said');
      { const seen = await p3.evaluate(() => window.__seen); assert.ok(seen.length && seen.every(([on, lines]) => on && !lines), 'repair-wav at 360 px: Stop on the screen during a run, no line above Start: ' + JSON.stringify(seen)); }
      // (each file at one place: the results name one.wav, the lines the other two; different files can have the same sentence)
      assert.deepEqual([await linesUp(p3), await p3.$$eval('#output .wav-len', (l) => l.map((e) => e.textContent.split(':')[0])), await p3.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download')))], [['two.wav', 'three.wav'], ['one.wav'], ['one-repaired.wav']], 'repair-wav: after Stop the files not reached have their line, the repaired one its result');
      await c3.close();
      out.push('the lines above Start go away once the results say the same (one file, again, several, refused ones), stay for files a Stop left out, come back with other files or the other choice');
    }
    for (const [w, h, touch] of [[1440, 900, false], [768, 1024, true], [390, 844, true], [360, 740, true], [320, 640, true]]) { // the room kept for the options is their height, and the first result is on screen at Done
      const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: touch, hasTouch: touch });
      const room = await WAIT.settled(pg, () => { const o = document.querySelector('#options'); return [o.getBoundingClientRect().height, parseFloat(getComputedStyle(o).getPropertyValue('--o'))]; });
      assert.ok(Math.abs(room[0] - room[1]) < 0.1, `repair-wav ${w} px: the options are ${room[0]} px high, the room kept for them ${room[1]}`);
      await pg.setInputFiles('#file', [path.join(WAV_DIR, 's16s-tail.wav')]); await planLines(pg, 1);
      await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      const seen = await WAIT.settled(pg, () => ['#status', '#output .wav-len', '#output a.dl', '#output .wav-listen'].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight ? 'on screen' : `${s} ${Math.round(r.top)}-${Math.round(r.bottom)} of ${innerHeight}`; }));
      assert.deepEqual(seen, Array(4).fill('on screen'), `repair-wav ${w} px: Done, the length, the download and Listen on one screen`);
      await ctx.close();
    }
    out.push('1440 to 320 px: the room for the options is their height; Done, the length before and after, the download and Listen on one screen');
    { // a correct file alone: no copy, its line; the choice for files over 4 GiB redraws the lines
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [path.join(WAV_DIR, 's16s-ok.wav'), path.join(WAV_DIR, 's16s-zero.wav')]);
      const l1 = await planLines(pg, 2);
      await pg.selectOption('#wav-big', 'split'); await pg.waitForTimeout(300);
      assert.deepEqual(await planLines(pg, 2), l1, 'repair-wav: small files read the same with either 4 GiB choice');
      await ctx.close();
      const [c2, p2] = await open();
      await p2.setInputFiles('#file', [path.join(WAV_DIR, 's16s-ok.wav')]); await p2.click('#run'); await p2.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      assert.equal(await p2.$$eval('#output a.dl', (l) => l.length), 0, 'repair-wav: no copy of a correct file');
      assert.ok((await p2.$eval('#output .wav-result', (e) => e.textContent)).startsWith('s16s-ok.wav: nothing to fix. The sizes in its header match the file ('), 'repair-wav: nothing-to-fix line');
      assert.ok(/\bok\b/.test(await p2.$eval('#status', (e) => e.className)), 'repair-wav: nothing to fix is not an error');
      await c2.close();
      out.push(`${bad.length} refused files alone: error sentence with the name, no download; a correct file alone: its line, no copy`);
    }
    { // two copies: playing the second pauses the first; one playing when the next run starts stops and lets go of the copy,
      // its Blob address is revoked (src/common.js clearOutput) and the new copy gets a new Listen; choosing the next file
      // alone keeps the results. (Its own page: the revoked address is fetched on purpose below, which the browser logs.)
      const ctx = await browser.newContext(); const pg = await ctx.newPage(); const said = [];
      pg.on('pageerror', (e) => errors.push(`repair-wav: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') said.push(m.text()); });
      await pg.goto(`${base}/en/repair-wav/`, { waitUntil: 'networkidle' });
      await pg.evaluate(() => document.addEventListener('play', (e) => { e.target.loop = true; }, true)); // (the test files are under a second long)
      await pg.setInputFiles('#file', ['s16s-zero.wav', 'u8m-cut.wav'].map((n) => path.join(WAV_DIR, n))); await planLines(pg, 2);
      await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      const playing = (n) => WAIT.until(pg, (n) => { const au = document.querySelector(`#output audio[aria-label="Listen to ${n}"]`); return au && !au.paused && au.currentTime > 0; }, `repair-wav: ${n} playing after Listen`, 15000, n);
      await pg.click('#output button.wav-listen[aria-label="Listen to s16s-zero-repaired.wav"]');
      await playing('s16s-zero-repaired.wav');
      await pg.click('#output button.wav-listen[aria-label="Listen to u8m-cut-repaired.wav"]');
      await playing('u8m-cut-repaired.wav');
      const old = await pg.evaluate(() => { const [a, b] = document.querySelectorAll('#output audio.wav-play'); window.__old = b; return { firstPaused: a.paused, href: b.src }; });
      assert.equal(old.firstPaused, true, 'repair-wav: playing the second copy pauses the first');
      await pg.setInputFiles('#file', [path.join(WAV_DIR, 'u8s-zero.wav')]); await planLines(pg, 1);
      assert.deepEqual(await pg.evaluate(() => [window.__old.isConnected, window.__old.paused]), [true, false], 'repair-wav: choosing the next file keeps the results until Start');
      await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      const after = await pg.evaluate(() => { const o = window.__old; // (the list now holds the two files and the new one: three copies)
        return { connected: o.isConnected, paused: o.paused, src: o.getAttribute('src'), net: o.networkState, audio: document.querySelectorAll('#output audio').length, listen: document.querySelectorAll('#output button.wav-listen').length, added: !!document.querySelector('#output button.wav-listen[aria-label="Listen to u8s-zero-repaired.wav"]') }; });
      assert.deepEqual(after, { connected: false, paused: true, src: null, net: 0, audio: 0, listen: 3, added: true }, 'repair-wav: the old player let go at the next Start');
      assert.deepEqual(said, [], 'repair-wav: console errors while playing and running again');
      assert.equal(await pg.evaluate((h) => fetch(h).then(() => 'ok', () => 'revoked'), old.href), 'revoked', 'repair-wav: the Blob address of the played copy revoked');
      await ctx.close();
      out.push('Listen on two copies: the second pauses the first; at the next Start the playing one is stopped and emptied, its Blob address revoked, a new Listen for the new copy');
    }
    { // the file name is shown as text, never as markup
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(1)>.wav', mimeType: 'audio/wav', buffer: fs.readFileSync(path.join(WAV_DIR, 's16m-zero.wav')) }]);
      await planLines(pg, 1);
      await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await pg.$$eval('#output img, #filelist img, #wav-plan img', (l) => l.length), 0, 'file name became markup');
      assert.ok(/^<img src=x onerror=alert\(1\)>\.wav: Length 0\.000 s → [\d.]+ s$/.test(sp(await pg.$eval('#output .dl-row > .wav-len', (e) => e.textContent))), 'file name as text');
      assert.ok((await pg.$eval('#output .dl-row > .wav-points', (e) => e.textContent)).startsWith('The data chunk says it holds 0 bytes'), 'what was wrong, under it');
      await ctx.close();
    }
    { // keyboard only: Tab to the picker, Enter, choose; Tab to the 4 GiB choice and Start, Enter; then the download
      const [ctx, pg] = await open(); const pk = pickers(pg);
      let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 40, 'keyboard: picker not reached');
      const [fc] = await Promise.all([pk.next(), pg.keyboard.press('Enter')]);
      await fc.setFiles([path.join(WAV_DIR, 'f32s-cut.wav')]);
      const seen = [];
      tabs = 0; while (tabs++ < 20 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
      assert.ok(tabs < 20 && seen.includes('wav-big'), 'keyboard: 4 GiB choice and Start reached ' + seen);
      await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 10, 'keyboard: download not reached');
      await pg.keyboard.press('Tab');
      assert.ok(await pg.evaluate(() => document.activeElement.matches('#output button.wav-listen[aria-label="Listen to f32s-cut-repaired.wav"]')), 'keyboard: Listen after the download not reached');
      await pg.keyboard.press('Enter'); // the player takes the button's place and the focus
      await WAIT.until(pg, () => { const au = document.activeElement; return au && au.matches('#output audio.wav-play[aria-label="Listen to f32s-cut-repaired.wav"]') && au.readyState >= 3; }, 'keyboard: Enter on Listen gives a focused player that can play', 15000);
      await ctx.close();
      out.push('keyboard only: choose (Enter), the 4 GiB choice, Start (Enter), download and Listen reached by Tab, Enter plays with the player focused');
    }
    for (const [w, h] of [[360, 740], [320, 640]]) { // phone widths: Start on screen after choosing, no sideways scroll with a long name
      const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
      const long = 'a-very-long-recording-name-without-spaces-from-a-field-recorder-' + 'x'.repeat(120) + '.wav';
      await pg.setInputFiles('#file', [{ name: long, mimeType: 'audio/wav', buffer: fs.readFileSync(path.join(WAV_DIR, 's24s-tail.wav')) }, { name: 'b.wav', mimeType: 'audio/x-wav', buffer: fs.readFileSync(path.join(WAV_DIR, 'bad-no-fmt.wav')) }]);
      await planLines(pg, 2);
      const m1 = await pg.evaluate(() => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth }));
      assert.deepEqual(m1, { hscroll: 0 }, `repair-wav ${w} px after choosing: ${JSON.stringify(m1)}`);
      await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      const m2 = await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(m2, 0, `repair-wav ${w} px after the run`);
      // a number and its unit are on one line, in the lines above Start and in the results: "1.305 s", "48,000 Hz", "1 MiB"
      await pg.setInputFiles('#file', [path.join(WAV_DIR, 's24s-cut.wav'), path.join(WAV_DIR, 's16s-ok.wav')]); await planLines(pg, 4);
      const units = () => pg.evaluate(() => { let pairs = 0; const cut = []; for (const box of ['#wav-plan', '#output']) { const walk = document.createTreeWalker(document.querySelector(box), NodeFilter.SHOW_TEXT);
        for (let t; (t = walk.nextNode());) for (const m of t.data.matchAll(/[\d.,]+[ \u00a0](?:h|min|s|Hz|MiB|GiB)\b/g)) { const r = document.createRange(); r.setStart(t, m.index); r.setEnd(t, m.index + m[0].length); const tops = new Set([...r.getClientRects()].filter((x) => x.width).map((x) => Math.round(x.top))); if (!tops.size) continue; pairs++; if (tops.size > 1) cut.push(m[0]); } } return [pairs, cut]; });
      { const [n, cut] = await units(); assert.ok(n >= 6, `repair-wav ${w} px: numbers with units in the lines above Start: ${n}`); assert.deepEqual(cut, [], `repair-wav ${w} px: a number and its unit cut apart above Start`); }
      await pg.tap('#run'); await WAIT.until(pg, () => /\bok\b/.test(document.getElementById('status').className) && document.querySelectorAll('#output a.dl:not([data-all])').length === 2, 'repair-wav: the second run', 30000);
      { const top = await WAIT.until(pg, () => { const r = document.getElementById('output').getBoundingClientRect(); return r.top > -2 && r.top < innerHeight ? [Math.round(r.top)] : null; }, `repair-wav ${w} px: the results are shown from their top`, 5000); assert.ok(top); }
      { const [n, cut] = await units(); assert.ok(n >= 6, `repair-wav ${w} px: numbers with units in the results: ${n}`); assert.deepEqual(cut, [], `repair-wav ${w} px: a number and its unit cut apart in the results`); }
      const inside = (sel) => pg.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return [r.left >= 0 && r.right <= document.documentElement.clientWidth, r.height]; });
      assert.deepEqual(await inside('#output button.wav-listen'), [true, 48], `repair-wav ${w} px: Listen inside the screen, 48 px high`);
      await pg.tap('#output button.wav-listen'); await pg.waitForSelector('#output audio.wav-play', { timeout: 10000 });
      assert.deepEqual(await inside('#output audio.wav-play'), [true, 48], `repair-wav ${w} px: the player in its place, inside the screen, 48 px high`);
      assert.equal(await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth), 0, `repair-wav ${w} px with the player`);
      await ctx.close();
    }
    out.push('360 and 320 px: no sideways scroll with a long name, before and after Start (audio/x-wav type accepted), Listen and its player inside the screen');
    { // page text: what it changes, the limits, the measured lines; no claims the tests do not back
      const html = await (await fetch(`${base}/en/repair-wav/`)).text();
      const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
      assert.ok(html.includes('<p class="tool-limit">Rewrites sizes in the header only; it cannot bring back audio the recorder did not write, or a lost format chunk.</p>'), 'repair-wav: one-line limit above the tool');
      for (const must of ['Audio over 4 GiB', 'One RF64 file', 'WAV files under 4 GiB each', 'RF64', 'ds64', 'EBU Tech 3306', 'compressed', 'ffprobe 8.1.1', 'afinfo', 'Chromium 128', 'files we generated', 'not recordings from a recorder or a phone', 'we tried no other audio programs', 'Press Listen under a copy', 'did not play our copies with 64-bit float sound', 'does not mean the copy is wrong', 'Sound that was not written to the file does not come back', 'noise or clicks inside the sound stay', 'The format chunk is lost. It is not rebuilt', 'big-endian (RIFX)', '16 MiB of chunks before the sound', '10,000 chunks', 'in the last 1 MiB of the file', 'We have not tested this page on a phone'])
        assert.ok(text.includes(must), `repair-wav page: missing "${must}"`);
      const banned = /\b(never|always|best|guarantee[sd]?|safe(ly)?|100 ?%|only tool|the only|the first (tool|site|browser|way)|unique|unlimited|no (file )?size limit|popular|most people|everyone)\b/i;
      const art = html.match(/<article class="article">([\s\S]*?)<\/article>/), body = (art ? art[1] : '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      assert.ok(body.startsWith(' Repair WAV rewrites') || body.startsWith('Repair WAV rewrites'), 'repair-wav: article found');
      assert.ok(!banned.test(body), 'repair-wav page: claim not backed by the tests: ' + (body.match(banned) || [])[0]);
      out.push('page: buttons, option names, limits and measured tools named; no banned words');
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    results.push('repair-wav: ' + out.join('; '));
  }
  // ---------- Fix ZIP File Names (2026-11-30): the development test ZIPs of the test plan through the page ----------
  // (bets/webtools/improve/2026-11-30-zip-names-prereg.md; tests/zip-names.mjs checks the same files in Node). Here:
  // every ZIP with the default settings, the copy read back with research/fix-zip-file-names/check.py (Python zipfile,
  // unzip -t, bsdtar, ditto), refusals in words, the encoding choice and the macOS extras box, phone width, axe with
  // the preview and the result shown, keyboard only, a hostile file name, the page text.
  async function zipNameChecks() {
    const DEV = path.join(ROOT, '../improve/data/2026-11-30-zip-names/dev'), EXP = path.join(DEV, 'expected.json');
    const exp = JSON.parse(fs.readFileSync(EXP, 'utf8'));
    const { execFileSync } = require('child_process'); const os = require('os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-zn-e2e-'));
    const check = (a, b) => JSON.parse(execFileSync('python3', [path.join(ROOT, 'research/fix-zip-file-names/check.py'), a, b, EXP], { encoding: 'utf8', timeout: UNZIP_MS, killSignal: 'SIGKILL' }));
    const out = [];
    const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`fix-zip-file-names: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`fix-zip-file-names: ${m.text()}`); });
      pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
      await pg.goto(`${base}/en/fix-zip-file-names/`, { waitUntil: 'networkidle' }); return [ctx, pg]; };
    const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
    const choose = async (pg, file) => { await pg.setInputFiles('#file', file); await pg.waitForSelector('#options .zn-summary, #options .zn-err', { timeout: 30000 }); };
    const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
    const saved = async (pg, f) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
    const WANT = { 'b01-truncated.zip': /looks cut off/, 'b02-empty.zip': /is empty \(0 bytes\)/, 'b03-not-a-zip.zip': /is not a ZIP file/, 'b04-bad-offset.zip': /could not be read as a ZIP \(the central directory runs past/,
      'b05-overlap.zip': /could not be read as a ZIP \(two entries share/, 'b06-split.zip': /one part of a ZIP split/, 'b07-huge-count.zip': /could not be read as a ZIP \(more entries counted/, 'b08-bad-local.zip': /could not be read as a ZIP \(an entry runs into/,
      'z13-traversal.zip': /Names in z13-traversal\.zip that point outside the folder it would be unpacked into: 3, such as "\.\.\/위로\.txt"/, 'z25-only-mac-extras.zip': /z25-only-mac-extras\.zip holds only macOS extras .* No copy was made; untick the box to keep them\./, 'z15-ascii-only.zip': /nothing to fix with these settings/, 'z16-utf8-flagged-nfc.zip': /nothing to fix with these settings/ };
    { // every development ZIP alone, default settings; 0 requests from choosing to saving
      const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url())); let copies = 0, refused = 0;
      for (const [f, x] of Object.entries(exp)) {
        await pg.goto(`${base}/en/fix-zip-file-names/`, { waitUntil: 'networkidle' }); reqs.length = 0;
        await choose(pg, path.join(DEV, f));
        if (x.guess_known_wrong) { // a known miss of the automatic guess (said on the page): the encoding is chosen by hand
          assert.equal(await pg.$eval('#zn-enc', (e) => e.options[0].textContent), 'Automatic: UTF-8 where it fits, otherwise Japanese (Shift_JIS, CP932)', f + ': the known miss');
          await pg.selectOption('#zn-enc', x.encoding); }
        const [cls, st] = await start(pg);
        const links = await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download')));
        assert.deepEqual(reqs, [], f + ': requests while working');
        if (WANT[f]) {
          assert.ok(WANT[f].test(st) && !RAW.test(st) && st.includes(f), `${f}: ${cls} ${st}`); assert.deepEqual(links, [], f + ': no copy');
          assert.ok(x.nothing_to_fix ? /\bok\b/.test(cls) && st.startsWith('No copy made. ') : /\berr\b/.test(cls), f + ': ' + cls + ' ' + st); refused++; continue;
        }
        assert.ok(/\bok\b/.test(cls), `${f}: ${st}`); assert.deepEqual(links, [f.replace(/\.zip$/, '-names-fixed.zip')], f + ': one copy, named -names-fixed');
        const line = await pg.$eval('#output .sl-result', (e) => e.textContent);
        assert.match(line, new RegExp(`^${f.replace('.', '\\.')}: names fixed: \\d+; macOS extras left out: ${x.junk}\\. The compressed data was copied without being unpacked\\. Read back from the new ZIP, entries with the same CRC-32 and sizes as in the original: ${x.out_names.length} of ${x.out_names.length}\\.$`), f + ': ' + line);
        const c = check(path.join(DEV, f), await saved(pg, f));
        for (const k of ['names_as_expected', 'data_same', 'crc_same', 'unzip_t', 'zipfile_testzip', 'bsdtar']) assert.equal(c[k], true, `${f}: ${k} ${JSON.stringify(c)}`);
        if (c.ditto !== 'not run') assert.ok(c.ditto === true && c.ditto_names === true, `${f}: ditto ${JSON.stringify(c)}`);
        assert.ok(c.junk_out === 0 && c.nfc_flagged_out === c.non_ascii_out && c.entries_out === x.out_names.length, `${f}: ${JSON.stringify(c)}`);
        copies++;
      }
      await ctx.close();
      out.push(`${copies} copies: names as expected, stored data and CRC-32 the same, opened by zipfile, unzip -t, bsdtar and ditto, 0 macOS extras, every non-ASCII name NFC with bit 11; ${refused} refused or nothing to fix, in words; 0 requests`);
    }
    { // nothing to fix, twice on the same page: the second line names the run, so it is read out again (review 2026-11-30)
      const [ctx, pg] = await open();
      await choose(pg, path.join(DEV, 'z15-ascii-only.zip'));
      const [c1, s1] = await start(pg);
      await pg.click('#run'); /* the status class is already ok: wait for the line to change instead */
      for (let t = Date.now(); Date.now() - t < 10000 && !/^No copy made \(run|^The task did not finish/.test(await pg.$eval('#status', (e) => e.textContent)); await pg.waitForTimeout(50));
      const [c2, s2] = await pg.$eval('#status', (e) => [e.className, e.textContent]);
      assert.ok(/\bok\b/.test(c1) && s1.startsWith('No copy made. ') && /\bok\b/.test(c2) && s2.startsWith('No copy made (run 2). ') && s2.includes('z15-ascii-only.zip'), s1 + ' / ' + s2);
      await ctx.close();
      out.push('nothing to fix twice: "No copy made." then "No copy made (run 2)."');
    }
    { // the preview: Korean guessed for z03; Japanese chosen -> names cannot be read -> Start refuses; extras kept when unticked
      const [ctx, pg] = await open();
      await choose(pg, path.join(DEV, 'z03-cp949.zip'));
      assert.equal(await pg.$eval('#zn-enc', (s) => s.options[s.selectedIndex].textContent), 'Automatic: UTF-8 where it fits, otherwise Korean (CP949, EUC-KR)', 'z03: guess');
      const rows = await pg.$$eval('.zn-table tbody tr', (r) => r.map((x) => [...x.cells].map((c) => c.textContent)));
      assert.ok(rows.some(([, a, w]) => a === '결과 보고서/1분기 매출.xlsx' && w === 'Guessed: read as Korean (CP949, EUC-KR), saved as UTF-8'), 'z03 preview: ' + JSON.stringify(rows.slice(0, 3)));
      assert.equal(await pg.$eval('#status', (e) => e.textContent), 'Files selected: 1', 'the preview does not touch the status line');
      await pg.focus('#zn-enc'); await pg.$eval('#zn-enc', (e) => { e.dataset.mark = 'same'; }); await pg.selectOption('#zn-enc', 'utf-8');
      assert.deepEqual(await pg.evaluate(() => [document.activeElement.id, document.activeElement.dataset.mark]), ['zn-enc', 'same'], 'the encoding choice is not drawn again (focus stays on it) when the list is');
      assert.ok((await pg.$eval('#options .zn-err', (e) => e.textContent)).startsWith('Names in z03-cp949.zip that cannot be read as UTF-8: 6.'), 'utf-8 on CP949 names: warned');
      let [cls, st] = await start(pg); assert.ok(/err/.test(cls) && /cannot be read as UTF-8: 6\. No copy was made; choose another encoding\./.test(st), st);
      await pg.selectOption('#zn-enc', 'auto'); [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), 'after choosing Automatic again: ' + st);
      await choose(pg, path.join(DEV, 'z01-mac-ditto-nfd.zip'));
      assert.equal(await pg.$eval('#zn-enc', (s) => s.value), 'auto', 'a new file starts from Automatic');
      await pg.uncheck('#zn-junk'); [cls, st] = await start(pg);
      const back = otherUnzip(fs.readFileSync(await saved(pg, 'z01-kept.zip')));
      assert.ok(back.bad === null && back.names.filter((n) => n.startsWith('__MACOSX/')).length > 0 && back.names.length === 19, 'extras kept when unticked: ' + back.names.length);
      // axe with the preview table and the result on screen, light and dark
      const axeSrc = fs.readFileSync(AXE, 'utf8');
      for (const scheme of ['light', 'dark']) {
        await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${scheme} fix-zip-file-names with the preview and a result: ${v.join(' | ')}`);
      }
      await ctx.close();
      out.push('preview: Korean guessed, UTF-8 chosen -> 6 names cannot be read, Start refuses; focus kept on the choice; macOS extras kept when unticked (19 entries); axe 0 light/dark with the table and a result');
    }
    { // collisions: the second café.txt gets a number, the second folder entry goes, and the notes say so
      const [ctx, pg] = await open();
      await choose(pg, path.join(DEV, 'z14-nfc-collision.zip')); const [, st] = await start(pg);
      assert.ok(st.includes('Entries that got a number added to their name, because another entry had the same name after fixing: 1 (such as "café (2).txt"). Nothing was overwritten.') && st.includes('Folder entries listed twice after fixing, of which one was kept: 1.'), 'collision notes: ' + st);
      await ctx.close(); out.push('name collision: renamed with a number and said so');
    }
    { // a hostile file name and entry names are shown as text
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(1)>.zip', mimeType: 'application/zip', buffer: fs.readFileSync(path.join(DEV, 'z03-cp949.zip')) }]);
      await pg.waitForSelector('#options .zn-summary'); await start(pg);
      assert.ok((await pg.$eval('#output .sl-result', (e) => e.textContent)).startsWith('<img src=x onerror=alert(1)>.zip: names fixed: 6;'), 'file name as text');
      assert.equal(await pg.$$eval('#options img, #output img', (l) => l.length), 0, 'no element from the name');
      await ctx.close(); out.push('file name shown as text');
    }
    { // keyboard only: picker, choose, the encoding choice and the box are reachable, Start, then the download
      const [ctx, pg] = await open(); const pk = pickers(pg);
      let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 40, 'keyboard: picker not reached');
      const [fc] = await Promise.all([pk.next(), pg.keyboard.press('Enter')]);
      await fc.setFiles([path.join(DEV, 'z04-shift-jis.zip')]); await pg.waitForSelector('#options .zn-summary');
      const seen = []; tabs = 0;
      while (tabs++ < 20 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
      assert.ok(tabs < 20 && seen.includes('zn-enc') && seen.includes('zn-junk'), 'keyboard: ' + seen.join(','));
      await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 10, 'keyboard: download not reached');
      await ctx.close(); out.push('keyboard only: choose, encoding and box, Start, download');
    }
    { // 360 and 320 px: no sideways scroll with the preview of long names and after the run; Start on screen
      for (const [w, h] of [[360, 740], [320, 640]]) {
        const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
        await choose(pg, path.join(DEV, 'z01-mac-ditto-nfd.zip'));
        const m = () => pg.evaluate(() => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth }));
        assert.equal((await m()).hscroll, 0, `${w} px with the preview`);
        await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
        assert.equal((await m()).hscroll, 0, `${w} px after the run`);
        await ctx.close();
      }
      out.push('360 and 320 px: no sideways scroll with the preview and the result');
    }
    { // page text: what it does, limits; no claims the tests do not back
      const html = await (await fetch(`${base}/en/fix-zip-file-names/`)).text();
      const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
      assert.ok(html.includes('<p class="tool-limit">The encoding of old names is a guess; check the new names in the list before you press Start.</p>'), 'fix-zip-file-names: one-line limit above the tool');
      for (const must of ['__MACOSX', 'NFC', 'bit 11', 'CP949', 'Shift_JIS', 'compressed data', 'What it does not do', 'split', 'Windows', 'files we generated', 'guess'])
        assert.ok(text.includes(must), `fix-zip-file-names page: missing "${must}"`);
      const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|without (any )?limit|100 ?%|always|never|best|guarantee[ds]?|safe|any (OS|system|computer)|every (OS|system|computer)|other tools (can't|cannot|do not))\b/i;
      // the words of this page (lead, limit line, article, the measured line), not the site-wide header and footer
      const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<p class="tool-limit">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ');
      assert.ok(own.length > 3000, 'fix-zip-file-names: page text found');
      assert.ok(!banned.test(own), 'fix-zip-file-names page: claim not backed by the tests: ' + (own.match(banned) || [])[0]);
      out.push('page: limits present, no banned words');
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    results.push('fix-zip-file-names: ' + out.join('; '));
  }

  // ---------- Shift Photo Dates (2026-11-30): the development test files through the page ----------
  // (bets/webtools/improve/data/2026-11-30-photo-dates/dev, made by research/shift-photo-dates/make_photos.py; tests/photo-dates.mjs
  // checks the engine on the same files with seven settings). Here: one batch with the preview table, the saved copies
  // judged by research/shift-photo-dates/check.py (exiftool, Pillow, djpeg, sips, Python datetime, byte ranges), the ZIP's
  // entry dates, one photo's real time, time zones, refusals in words, field errors, phone width, keyboard, axe, page text.
  async function datesChecks() {
    const DEV = path.join(ROOT, '../improve/data/2026-11-30-photo-dates/dev');
    const { execFileSync } = require('child_process'); const os = require('os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-dates-e2e-'));
    const out = [];
    const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`shift-photo-dates: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`shift-photo-dates: ${m.text()}`); });
      pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
      await pg.goto(`${base}/en/shift-photo-dates/`, { waitUntil: 'networkidle' }); return [ctx, pg]; };
    const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
    const rowsOf = (pg) => pg.$$eval('#output .dl-row', (l) => l.map((r) => ({ name: (r.querySelector('a.dl') || {}).getAttribute?.('download'), href: (r.querySelector('a.dl') || {}).href, line: (r.querySelector('.pd-result') || {}).textContent || '' })));
    const preview = async (pg, n) => { let rows = []; for (let t = Date.now(); Date.now() - t < 15000; await pg.waitForTimeout(100)) { rows = await pg.$$eval('.pd-preview tbody tr', (l) => l.map((r) => [...r.children].map((c) => c.textContent))); if (rows.length === n && rows.every((r) => r[2])) break; } return rows; };
    const exifDate = (f, tag) => execFileSync('exiftool', ['-s3', '-' + tag, f], { encoding: 'utf8' }).trim();
    const plus = (d, s) => new Date(Date.parse(d.replace(/^(\d+):(\d+):(\d+) /, '$1-$2-$3T') + 'Z') + s * 1000).toISOString().replace(/^(\d+)-(\d+)-(\d+)T([\d:]+)\..*$/, '$1:$2:$3 $4');
    const judge = (runs) => { const j = path.join(tmp, `runs-${Date.now()}.json`); fs.writeFileSync(j, JSON.stringify(runs));
      const r = require('child_process').spawnSync('python3', [path.join(ROOT, 'research/shift-photo-dates/check.py'), j, j + '.csv'], { encoding: 'utf8', timeout: 300000 });
      assert.equal(r.status, 0, 'check.py: ' + r.stdout + r.stderr); return r.stdout.trim(); };
    const good = fs.readdirSync(DEV).filter((x) => /^[jphw]\d\d/.test(x)).sort();
    const bad = { 'x01-cut-short.jpg': /x01-cut-short\.jpg looks cut off/, 'x02-text-named.jpg': /x02-text-named\.jpg could not be read as a JPG, PNG, WebP or HEIC file/, 'x03-empty.jpg': /x03-empty\.jpg is empty \(0 bytes\)/,
      'x04-bad-directory.jpg': /x04-bad-directory\.jpg has metadata this tool cannot read safely \(an Exif directory that does not fit in its block\)/, 'x05-png-named.jpg': /x05-png-named\.jpg is a PNG file with a \.jpg name, so it was not changed\. Rename it to end in \.png/ };
    const NONE = ['j05-no-dates.jpg', 'j06-no-exif.jpg', 'j23-gps-utc-only.jpg'];
    { // the whole batch plus the broken files, +9 hours: the preview, a copy per file with dates, sentences, a ZIP, 0 requests
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [...good, ...Object.keys(bad)].map((x) => path.join(DEV, x)));
      const all = good.length + Object.keys(bad).length;
      assert.equal(await pg.$$eval('#filelist li', (l) => l.length), all, 'shift-photo-dates: every file listed (HEIC accepted)');
      await pg.fill('#pd-hours', '9');
      assert.equal(await pg.$eval('#pd-shift', (e) => e.textContent), 'Shift: +9 hours. Every date moves that much later.');
      const pv = await preview(pg, all);
      assert.deepEqual(pv.find((r) => r[0] === 'j01-all3.jpg'), ['j01-all3.jpg', '2024-05-01 10:20:30', '2024-05-01 19:20:30', '3'], 'preview row: ' + JSON.stringify(pv.slice(0, 3)));
      assert.deepEqual(pv.find((r) => r[0] === 'j13-month-end.jpg').slice(1, 3), ['2024-01-31 23:30:00', '2024-02-01 08:30:00'], 'preview: month end');
      assert.equal(pv.find((r) => r[0] === 'j05-no-dates.jpg')[2], 'No date to move'); assert.ok(/looks cut off/.test(pv.find((r) => r[0] === 'x01-cut-short.jpg')[2]), 'preview names the cut file');
      const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
      const st = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
      assert.ok(/\bok\b/.test(st), 'shift-photo-dates batch: ' + st);
      const shown = await pg.$$eval('#output .notes li', (l) => l.map((e) => e.textContent));
      for (const [f, re] of Object.entries(bad)) assert.ok(shown.some((t) => re.test(t)) || re.test(st), `shift-photo-dates batch: no sentence for ${f}: ${st}`);
      assert.ok(shown.some((t) => t.startsWith('Each saved copy usually gets the date of saving as its file date')) || st.includes('Each saved copy usually gets the date of saving as its file date'), 'file date note');
      const rows = await rowsOf(pg), zip = rows.find((r) => r.name === 'dates-shifted.zip'); assert.ok(zip, 'ZIP of all copies');
      const files = rows.filter((r) => r.name && r.name !== 'dates-shifted.zip');
      assert.equal(files.length, good.length - NONE.length, 'one copy per file with a date to move');
      const lines = await pg.$$eval('#output .pd-result', (l) => l.map((e) => e.textContent));
      assert.ok(lines.includes('j05-no-dates.jpg: none of the dates this tool reads are in it, so there is nothing to move and no copy was made; your original is unchanged.'), 'no-date line: ' + lines.join(' | '));
      assert.ok(lines.includes('j23-gps-utc-only.jpg: its only date is the GPS date and time, which you chose to leave, so no copy was made.'), 'GPS-only line');
      const runs = [];
      for (const f of good.filter((x) => !NONE.includes(x))) {
        const r = files.find((x) => x.name === f.replace(/\.(\w+)$/, '-shifted.$1')); assert.ok(r, 'copy of ' + f);
        const dst = path.join(tmp, r.name); fs.writeFileSync(dst, await blobOf(pg, r.href));
        runs.push({ label: 'e2e plus 9 h', file: f, orig: path.join(DEV, f), out: dst, seconds: 9 * 3600, offsets: false, gps: false });
      }
      assert.ok(lines.some((t) => t.startsWith('j01-all3.jpg: moved 3 dates; date taken 2024-05-01 10:20:30 → 2024-05-01 19:20:30 (ModifyDate, DateTimeOriginal, CreateDate).')), 'j01 line');
      assert.ok(lines.some((t) => t.startsWith('j18-blank-original.jpg: moved 1 date') && t.includes('DateTimeOriginal was left blank by the camera (an unknown date), so it stays blank.')), 'blank date line');
      assert.ok(lines.some((t) => t.startsWith('j20-iptc-dates.jpg') && t.includes('IPTC date and time fields, which this tool does not change')), 'IPTC note');
      assert.ok(lines.some((t) => t.startsWith('j08-gps-time.jpg') && t.includes('The GPS date and time (UTC) were left as they were.')), 'GPS left note');
      const said = judge(runs);
      // the ZIP: the copies by name and bytes (another reader than fflate), each entry dated with its new date taken
      const zb = await blobOf(pg, zip.href), z = otherUnzip(zb);
      assert.equal(z.bad, null, 'ZIP CRC'); assert.deepEqual(z.names.sort(), files.map((x) => x.name).sort(), 'ZIP names');
      for (const x of files) assert.equal(z.sha[x.name], sha256(fs.readFileSync(path.join(tmp, x.name))), x.name + ' in the ZIP = its own link');
      fs.writeFileSync(path.join(tmp, 'all.zip'), zb);
      const ent = JSON.parse(execFileSync('python3', ['-I', '-c', 'import sys,zipfile,json\nprint(json.dumps({i.filename:"%04d:%02d:%02d %02d:%02d:%02d"%i.date_time for i in zipfile.ZipFile(sys.argv[1]).infolist()}))', path.join(tmp, 'all.zip')], { encoding: 'utf8' }));
      // the entry's date is the copy's date taken: the first real date of DateTimeOriginal, CreateDate, ModifyDate (Exif), then XMP
      for (const x of files) { const f = path.join(tmp, x.name), d = [exifDate(f, 'ExifIFD:DateTimeOriginal'), exifDate(f, 'ExifIFD:CreateDate'), exifDate(f, 'IFD0:ModifyDate'), exifDate(f, 'XMP:CreateDate')].map((v) => v.replace(/[+-]\d\d:\d\d$|Z$/, '')).find((v) => /^\d{4}:\d\d:\d\d \d\d:\d\d:\d\d$/.test(v));
        if (d) assert.equal(ent[x.name], d.replace(/(\d\d)$/, (m) => String(+m - (+m % 2)).padStart(2, '0')), x.name + ': ZIP entry date'); }
      // two cameras, one name: both photos are in the ZIP, under names of their own, and the page says so (2026-12-24)
      { const [c2, p2] = await open(); const two = ['j01-all3.jpg', 'j13-month-end.jpg'].map((f) => ({ name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: fs.readFileSync(path.join(DEV, f)) }));
        await p2.setInputFiles('#file', two); await preview(p2, 2); await p2.fill('#pd-hours', '9'); await p2.click('#run'); await p2.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
        const said2 = await p2.$eval('#status', (e) => e.textContent), r2 = await rowsOf(p2), z2 = otherUnzip(await blobOf(p2, r2.find((r) => r.name === 'dates-shifted.zip').href));
        assert.deepEqual(z2.names.sort(), ['IMG_0001-shifted (2).jpg', 'IMG_0001-shifted.jpg'], 'two photos with one name: ZIP names');
        const own = []; for (const r of r2.filter((x) => x.name && x.name !== 'dates-shifted.zip')) own.push(sha256(await blobOf(p2, r.href)));
        assert.equal(new Set(own).size, 2, 'the two copies differ'); assert.deepEqual([z2.sha['IMG_0001-shifted.jpg'], z2.sha['IMG_0001-shifted (2).jpg']], own, 'two photos with one name: each in the ZIP as its own link has it');
        assert.ok(said2.includes('Files with the same name got a number in the ZIP'), 'two photos with one name: said: ' + said2); await c2.close(); }
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], 'shift-photo-dates: requests while working');
      const axeSrc = fs.readFileSync(AXE, 'utf8');
      for (const scheme of ['light', 'dark']) {
        await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${scheme} shift-photo-dates with the preview and results: ${v.join(' | ')}`);
      }
      await ctx.close();
      out.push(`batch of ${all}: preview table, ${files.length} copies -shifted judged by check.py (${said}), 3 without a date no copy and their line, 5 refusals in words, ZIP entries dated with the new date taken, 0 requests; axe 0 light/dark`);
    }
    { // one photo's real time; time zones moved with the dates; Z left in XMP
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', ['j01-all3.jpg', 'j07-offsets-subsec.jpg', 'j10-xmp-utc.jpg'].map((x) => path.join(DEV, x)));
      await pg.selectOption('#pd-mode', 'ref');
      for (let t = Date.now(); Date.now() - t < 10000 && (await pg.$$eval('#pd-ref option', (l) => l.length)) < 3; await pg.waitForTimeout(100));
      await pg.selectOption('#pd-ref', { label: 'j07-offsets-subsec.jpg (2024-05-01 10:20:30)' });
      await pg.fill('#pd-real', '2024-05-01T01:20'); await pg.check('#pd-zones'); // (Chromium keeps no :00 seconds in the value)
      for (let t = Date.now(); Date.now() - t < 5000 && !/−9 hours 30 seconds/.test(await pg.$eval('#pd-shift', (e) => e.textContent)); await pg.waitForTimeout(100));
      assert.equal(await pg.$eval('#pd-shift', (e) => e.textContent), 'Shift: −9 hours 30 seconds. Every date moves that much earlier.');
      await pg.click('#run'); await pg.waitForSelector('#status.err', { timeout: 30000 }); // a zone shift needs whole minutes
      assert.ok((await pg.$eval('#status', (e) => e.textContent)).includes('Time zone fields hold whole minutes only, and this shift has seconds in it.'), 'zone seconds refused');
      await pg.fill('#pd-real', '2024-05-01T01:20:30'); await pg.waitForTimeout(400);
      await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      const rows = (await rowsOf(pg)).filter((r) => r.name && r.name.endsWith('.jpg')), runs = [];
      for (const r of rows) { const dst = path.join(tmp, 'tz-' + r.name); fs.writeFileSync(dst, await blobOf(pg, r.href)); runs.push({ label: 'e2e minus 9 h, zones', file: r.name.replace('-shifted', ''), orig: path.join(DEV, r.name.replace('-shifted', '')), out: dst, seconds: -9 * 3600, offsets: true, gps: false }); }
      assert.equal(rows.length, 3, 'three copies');
      assert.equal(exifDate(path.join(tmp, 'tz-j07-offsets-subsec-shifted.jpg'), 'OffsetTimeOriginal'), '+00:00', 'zone moved');
      assert.ok((await pg.$$eval('#output .pd-result', (l) => l.map((e) => e.textContent))).some((t) => t.startsWith('j10-xmp-utc.jpg') && t.includes('XMP xmp:CreateDate ("2024-05-01T10:20:30Z") would need a longer or shorter text after the shift')), 'Z left, said');
      judge(runs);
      await ctx.close();
      out.push("one photo's real time: −9 h 30 s shown, refused with zones (seconds), −9 h with zones: +09:00 → +00:00, XMP Z left and said; check.py passed");
    }
    { // field errors: a shift of 0, a fraction, nothing in the reference list
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [path.join(DEV, 'j01-all3.jpg')]);
      await pg.click('#run'); await pg.waitForSelector('#status.err');
      assert.ok((await pg.$eval('#status', (e) => e.textContent)).includes('The shift is 0, so no date would change.'), 'zero shift');
      await pg.fill('#pd-hours', '1.5'); await pg.click('#run'); await pg.waitForSelector('#status.err');
      assert.ok((await pg.$eval('#status', (e) => e.textContent)).includes('Days, Hours and Minutes take whole numbers of 0 or more'), 'fraction');
      assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, 'no download after a field error');
      await ctx.close();
      out.push('field errors: a shift of 0 and 1.5 hours refused in words, no download');
    }
    for (const [f, re] of Object.entries(bad)) { // alone: the run ends in that sentence and offers no file
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [path.join(DEV, f)]); await pg.fill('#pd-hours', '1'); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      const [cls, msg] = await pg.$eval('#status', (e) => [e.className, e.textContent]);
      assert.ok(/err/.test(cls) && re.test(msg), `shift-photo-dates ${f}: ${msg}`);
      assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, f + ': no download');
      await ctx.close();
    }
    out.push('5 broken files alone: error sentence with the file name, no download');
    { // the file name is shown as text, never as markup (list, preview, line)
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(1)>.jpg', mimeType: 'image/jpeg', buffer: fs.readFileSync(path.join(DEV, 'j01-all3.jpg')) }]);
      await pg.fill('#pd-hours', '2'); await preview(pg, 1);
      await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await pg.$$eval('#output img, #filelist img, .pd-preview img', (l) => l.length), 0, 'file name became markup');
      assert.ok((await pg.$eval('#output .pd-result', (e) => e.textContent)).startsWith('<img src=x onerror=alert(1)>.jpg: moved 3 dates'), 'file name as text');
      await ctx.close();
    }
    { // keyboard only: picker (Enter), Hours (type), Start (Enter), then the download by Tab
      const [ctx, pg] = await open(); const pk = pickers(pg);
      let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 40, 'keyboard: picker not reached');
      const [fc] = await Promise.all([pk.next(), pg.keyboard.press('Enter')]);
      await fc.setFiles([path.join(DEV, 'j01-all3.jpg'), path.join(DEV, 'h02-orientation6.heic')]);
      tabs = 0; while (tabs++ < 30 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'pd-hours'))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 30, 'keyboard: Hours not reached');
      await pg.keyboard.press('Control+A'); await pg.keyboard.type('3');
      tabs = 0; while (tabs++ < 30 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 30, 'keyboard: Start not reached');
      await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 10, 'keyboard: download not reached');
      await ctx.close();
      out.push('keyboard only: choose (Enter), Hours, Start (Enter), download link reached by Tab');
    }
    for (const [w, h] of [[360, 740], [320, 640]]) { // phone width: Start on screen after choosing, no sideways scroll with the preview (long names too)
      const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
      const long = 'a-very-long-file-name-without-spaces-from-a-messaging-app-' + 'x'.repeat(120) + '.jpg';
      await pg.setInputFiles('#file', [{ name: 'j01-all3.jpg', mimeType: 'image/jpeg', buffer: fs.readFileSync(path.join(DEV, 'j01-all3.jpg')) }, { name: long, mimeType: 'image/jpeg', buffer: fs.readFileSync(path.join(DEV, 'j09-xmp.jpg')) }]);
      const m1 = await WAIT.settled(pg, () => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, run: (() => { const r = document.getElementById('run').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })() }), null, { minMs: 300 });
      assert.deepEqual(m1, { hscroll: 0, run: true }, `shift-photo-dates ${w} px after choosing: ${JSON.stringify(m1)}`);
      await pg.fill('#pd-hours', '9'); await preview(pg, 2);
      // the file names stay readable: the preview scrolls sideways instead of folding a name to one letter per line
      // (2026-11-30: the File column was 34 px wide at 360 px, j01-all3.jpg 237 px tall)
      const pv = await pg.evaluate(() => { const w = document.querySelector('.pd-preview'), th = w.querySelector('tbody th'); return { file: Math.round(th.getBoundingClientRect().width), tall: Math.round(th.getBoundingClientRect().height), scrolls: w.scrollWidth > w.clientWidth }; });
      assert.ok(pv.file >= 100 && pv.tall <= 60 && pv.scrolls, `shift-photo-dates ${w} px: preview File column ${JSON.stringify(pv)}`);
      await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      const hs = await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(hs, 0, `shift-photo-dates ${w} px after the run: sideways scroll ${hs}`);
      await ctx.close();
      out.push(`${w} px: Start on screen after choosing, no sideways scroll with the preview table and a long name`);
    }
    { // page text: what moves, the file-date trap and the limits are there; claims the tests do not back are not
      const html = await (await fetch(`${base}/en/shift-photo-dates/`)).text();
      const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
      assert.ok(html.includes('<p class="tool-limit">Changes the dates inside the file, not its date on your disk: a saved copy usually gets the date of saving there.</p>'), 'one-line limit above the tool');
      for (const must of ['DateTimeOriginal', 'CreateDate', 'ModifyDate', 'OffsetTime', 'GPSDateStamp', 'xmp:CreateDate', 'photoshop:DateCreated', 'maker note', 'IPTC', 'MOV', 'generated by our script', 'none came from a real phone or camera', 'is not decoded or saved again', 'unzip'])
        assert.ok(text.includes(must), `shift-photo-dates page: missing "${must}"`);
      const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|never|always|best|guarantee[ds]?|100 ?%|safe|first tool|iPhone|Galaxy|Google Photos|Apple Photos|Lightroom|other tools (can't|cannot|do not))\b/i;
      // this page's own words: its article, lead, one-line limit, title and description, and the strings its script shows
      // (the shared header and footer are not this page's claims: the footer tagline says files "never leave")
      const { TOOLS: TT, UI: UU } = await import(path.join(ROOT, 'tools.mjs')); const me = TT.find((x) => x.id === 'shift-photo-dates');
      const own = [html.match(/<article class="article">([\s\S]*?)<\/article>/)[1].replace(/<[^>]+>/g, ' '), me.short.en, me.limit.en, me.title.en, me.description.en, ...me.jsKeys.map((k) => UU.en[k])].join(' ');
      assert.ok(!banned.test(own), 'shift-photo-dates page: claim not backed by the tests: ' + (own.match(banned) || [])[0]);
      out.push('page: fields, file-date trap and limits present, no banned claims');
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    results.push('shift-photo-dates: ' + out.join('; '));
  }
  // ---------- HEIC to JPG (2026-11-30) ----------
  // The Chromium 128 of these tests has no HEVC decoder (VideoDecoder.isConfigSupported is false for hvc1), so here HEIC
  // must be refused in words with no file, while AVIF, WebP and PNG convert; the decoding of HEIC itself is tested in
  // Google Chrome by tests/heic-chrome.cjs. Test files: bets/webtools/improve/data/2026-11-30-heic/dev, made by
  // research/heic-to-jpg/make_dev.sh (generated, no phone). Also: the engine's geometry against Pillow's transposes,
  // container reading, Exif kept/located, refusals, phone width, axe, page text, links from the four image tools.
  async function heicChecks() {
    const DEV = path.join(ROOT, '../improve/data/2026-11-30-heic/dev');
    const out = [];
    const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`heic-to-jpg: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`heic-to-jpg: ${m.text()}`); });
      pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
      await pg.goto(`${base}/en/heic-to-jpg/`, { waitUntil: 'networkidle' });
      // the ZIP writer is fetched once the page is idle (at most 4 s after load); a run's requests are counted after it
      for (let t = Date.now(); Date.now() - t < 8000 && !(await pg.evaluate(() => performance.getEntriesByType('resource').some((e) => /fflate/.test(e.name)))); await pg.waitForTimeout(100));
      return [ctx, pg]; };
    const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
    const rowsOf = (pg) => pg.$$eval('#output .dl-row', (l) => l.map((r) => ({ name: (r.querySelector('a.dl') || {}).getAttribute?.('download'), href: (r.querySelector('a.dl') || {}).href, line: (r.querySelector('.sl-result') || {}).textContent || '' })));
    // the corner colours of a result as the browser decodes it: [top left, top right, bottom left, bottom right]
    const corners = (pg, href) => pg.evaluate(async (h) => { const bm = await createImageBitmap(await (await fetch(h)).blob()); const c = new OffscreenCanvas(bm.width, bm.height), g = c.getContext('2d'); g.drawImage(bm, 0, 0);
      const at = (x, y) => { const d = g.getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2]].map((v) => (v > 160 ? 1 : v < 90 ? 0 : '?')).join(''); };
      return [at(10, 10), at(bm.width - 11, 10), at(10, bm.height - 11), at(bm.width - 11, bm.height - 11)]; }, href);
    const RED = '100', GREEN = '010', BLUE = '001', WHITE = '111';
    // Exif in a JPG (APP1) or PNG (eXIf): orientation, GPS pointer (0x8825) in IFD0, Make; size from SOF / IHDR; ICC bytes
    const metaOf = (buf) => {
      let tiff = null, w = 0, h = 0, icc = 0;
      if (buf[0] === 0xff) { for (let o = 2; o + 4 < buf.length;) { const m = buf[o + 1], l = buf.readUInt16BE(o + 2); if (m === 0xe1 && buf.toString('latin1', o + 4, o + 10) === 'Exif\0\0') tiff = buf.subarray(o + 10, o + 2 + l); if (m === 0xe2 && buf.toString('latin1', o + 4, o + 16) === 'ICC_PROFILE\0') icc += l - 16; if (m >= 0xc0 && m <= 0xc2) { h = buf.readUInt16BE(o + 5); w = buf.readUInt16BE(o + 7); break; } o += 2 + l; } }
      else { w = buf.readUInt32BE(16); h = buf.readUInt32BE(20); for (let o = 8; o + 12 <= buf.length;) { const n = buf.readUInt32BE(o), t = buf.toString('latin1', o + 4, o + 8); if (t === 'eXIf') tiff = buf.subarray(o + 8, o + 8 + n); if (t === 'iCCP') icc = n; o += 12 + n; } }
      const r = { w, h, exif: !!tiff, orientation: 0, gps: false, make: '', icc };
      if (tiff) { const le = tiff[0] === 0x49, r16 = (o) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o)), r32 = (o) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o)), ifd = r32(4);
        for (let i = 0; i < r16(ifd); i++) { const e = ifd + 2 + 12 * i, tag = r16(e); if (tag === 0x0112) r.orientation = r16(e + 8); if (tag === 0x8825) r.gps = true; if (tag === 0x010f) r.make = tiff.toString('latin1', r32(e + 8), r32(e + 8) + r32(e + 4) - 1); } }
      return r;
    };
    const heics = fs.readdirSync(DEV).filter((f) => /^[ht]-.*\.heic$/.test(f)).sort();
    const others = ['a-1000x750.avif', 'a-corners.avif', 't-a-mir0.avif', 'w-1000x750.webp', 'w-corners-o6-gps.webp', 'p-corners-o6-gps.png', 'p-p3.png'];
    const bad = { 'x-empty.heic': /x-empty\.heic is empty \(0 bytes\)/, 'x-garbage.heic': /x-garbage\.heic could not be read as a HEIC, AVIF, WebP or PNG picture/,
      'x-jpeg-named.heic': /x-jpeg-named\.heic is a JPG inside \(only its name says otherwise\), so there is nothing to convert/, 'x-no-meta.heic': /x-no-meta\.heic holds no still picture this tool can read/ };
    const noDecoder = (f) => new RegExp(`${f.replace(/[.]/g, '\\.')} is a HEIC picture, and this browser cannot decode HEIC, neither by itself nor with a video decoder of this device\\. This page does not upload files, so it was not converted\\. Safari 17 or later opens HEIC by itself\\. According to MDN`);
    { // the engine in the page: geometry against Pillow's transposes, Exif orientations, container reading, codec string
      const [ctx, pg] = await open();
      const dev = Object.fromEntries([...heics, ...others, ...Object.keys(bad)].map((f) => [f, fs.readFileSync(path.join(DEV, f)).toString('base64')]));
      const r = await pg.evaluate(async (dev) => {
        const m = await import('/assets/heic-decode.js'); // through the page's import map: the hashed file
        const u8 = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0)), bad = [];
        // Pillow's transpose of pixel (x, y) in a W x H picture, written out by hand (Image.Transpose)
        const PIL = { 2: (x, y, W, H) => [W - 1 - x, y], 3: (x, y, W, H) => [W - 1 - x, H - 1 - y], 4: (x, y, W, H) => [x, H - 1 - y], 5: (x, y) => [y, x],
          6: (x, y, W, H) => [H - 1 - y, x], 7: (x, y, W, H) => [H - 1 - y, W - 1 - x], 8: (x, y, W, H) => [y, W - 1 - x] };
        const at = (M, x, y) => [Math.floor(M[0] * (x + 0.5) + M[2] * (y + 0.5) + M[4]), Math.floor(M[1] * (x + 0.5) + M[3] * (y + 0.5) + M[5])];
        for (const [o, f] of Object.entries(PIL)) { const W = 5, H = 3, g = m.geometry({ w: W, h: H, ops: m.EXIF_OPS[o] });
          for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const a = at(g.M, x, y), b = f(x, y, W, H); if (a[0] !== b[0] || a[1] !== b[1]) bad.push(`orientation ${o} (${x},${y}) -> ${a} not ${b}`); } }
        // irot k (anti-clockwise) = Pillow ROTATE_90 k times; imir 0 = FLIP_TOP_BOTTOM, 1 = FLIP_LEFT_RIGHT
        const same = (a, b, what) => { for (let y = 0; y < 3; y++) for (let x = 0; x < 5; x++) { const p = at(a.M, x, y), q = at(b.M, x, y); if (p[0] !== q[0] || p[1] !== q[1]) { bad.push(what); return; } } };
        same(m.geometry({ w: 5, h: 3, ops: [{ op: 'rot', k: 1 }] }), m.geometry({ w: 5, h: 3, ops: m.EXIF_OPS[8] }), 'irot 1');
        same(m.geometry({ w: 5, h: 3, ops: [{ op: 'rot', k: 3 }] }), m.geometry({ w: 5, h: 3, ops: m.EXIF_OPS[6] }), 'irot 3');
        same(m.geometry({ w: 5, h: 3, ops: [{ op: 'mir', axis: 0 }] }), m.geometry({ w: 5, h: 3, ops: m.EXIF_OPS[4] }), 'imir 0');
        same(m.geometry({ w: 5, h: 3, ops: [{ op: 'mir', axis: 1 }] }), m.geometry({ w: 5, h: 3, ops: m.EXIF_OPS[2] }), 'imir 1');
        const kinds = Object.fromEntries(Object.entries(dev).map(([f, b]) => [f, m.kindOf(u8(b).subarray(0, 4096))]));
        const plan = (f) => { const h = m.readHeif(u8(dev[f])), p = m.planOf(h), g = m.geometry(p); return { cols: p.cols, rows: p.rows, tile: `${p.tileW}x${p.tileH}`, size: `${g.W}x${g.H}`, codec: m.hevcCodec(p.hvcC), tiles: p.tiles.length, alpha: !!p.alpha, icc: !!p.colour.icc }; };
        const plans = Object.fromEntries(['h-1024x768.heic', 'h-2001x1333.heic', 'h-4032x3024.heic', 'h-8064x6048.heic', 'h-1000x750.heic', 'h-alpha.heic', 'h-p3.heic', 't-rot1.heic', 't-mir0_rot1.heic', 't-clap_400x300p10p-20.heic', 't-clap_400x300p10p-20_rot1.heic'].map((f) => [f, plan(f)]));
        const errs = {}; for (const f of ['x-no-meta.heic', 'x-garbage.heic']) { try { m.planOf(m.readHeif(u8(dev[f]))); errs[f] = 'none'; } catch (e) { errs[f] = e.code; } }
        const ex = m.exifOf('webp', u8(dev['w-corners-o6-gps.webp']), null), fixed = m.fixExif(ex, 480, 640);
        return { bad, kinds, plans, errs, o: [m.orientationOf(ex), m.orientationOf(fixed), m.orientationOf(null)] };
      }, dev);
      await ctx.close();
      assert.deepEqual(r.bad, [], 'heic engine geometry: ' + r.bad.slice(0, 5).join('; '));
      for (const f of heics) assert.equal(r.kinds[f], 'heic', f + ' kind');
      assert.deepEqual([r.kinds['a-1000x750.avif'], r.kinds['w-1000x750.webp'], r.kinds['p-corners-o6-gps.png'], r.kinds['x-jpeg-named.heic'], r.kinds['x-garbage.heic']], ['avif', 'webp', 'png', 'jpeg', ''], 'kinds');
      const P = r.plans;
      assert.deepEqual([P['h-1024x768.heic'].cols, P['h-1024x768.heic'].rows, P['h-1024x768.heic'].tile, P['h-1024x768.heic'].codec], [2, 2, '512x512', 'hvc1.3.E.L90.B0'], 'grid 1024 x 768 (codec as the 2026-11-30 probe)');
      assert.deepEqual([P['h-2001x1333.heic'].cols, P['h-2001x1333.heic'].rows, P['h-2001x1333.heic'].size], [4, 3, '2001x1333'], 'grid with tiles past the edges');
      assert.deepEqual([P['h-4032x3024.heic'].cols, P['h-4032x3024.heic'].rows, P['h-4032x3024.heic'].tile, P['h-4032x3024.heic'].size], [8, 6, '512x512', '4032x3024'], 'grid 4032 x 3024 (as the page says: 48 tiles of 512)');
      assert.deepEqual([P['h-8064x6048.heic'].cols, P['h-8064x6048.heic'].rows, P['h-8064x6048.heic'].tile, P['h-8064x6048.heic'].tiles], [9, 6, '896x1024', 54], 'grid 8064 x 6048');
      assert.deepEqual([P['h-1000x750.heic'].tiles, P['h-1000x750.heic'].size], [1, '1000x750'], 'one coded picture');
      assert.deepEqual([P['h-alpha.heic'].alpha, P['h-p3.heic'].icc, P['h-1024x768.heic'].icc], [true, true, false], 'alpha item and ICC profile found');
      assert.deepEqual([P['t-rot1.heic'].size, P['t-mir0_rot1.heic'].size, P['t-clap_400x300p10p-20.heic'].size, P['t-clap_400x300p10p-20_rot1.heic'].size], ['480x640', '480x640', '400x300', '300x400'], 'transformed sizes');
      assert.deepEqual(r.errs, { 'x-no-meta.heic': 'nostill', 'x-garbage.heic': 'cut' }, 'container refusals (garbage: its first "box" says it is longer than the file)');
      assert.deepEqual(r.o, [6, 1, 1], 'Exif orientation read and set to 1');
      out.push(`engine: 7 Exif orientations and irot/imir = Pillow transposes pixel by pixel, ${Object.keys(P).length} containers read (grids 2x2, 4x3, 9x6 of 896x1024, codec hvc1.3.E.L90.B0, clap), refusals coded`);
    }
    { // everything at once in Chromium 128: HEIC refused in words (no HEVC decoder), the others converted, Exif and orientation
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [...heics, ...others, ...Object.keys(bad)].map((x) => path.join(DEV, x)));
      const all = heics.length + others.length + Object.keys(bad).length;
      assert.equal(await pg.$$eval('#filelist li', (l) => l.length), all, 'heic-to-jpg: every file listed');
      const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
      const st = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
      assert.ok(/\bok\b/.test(st), 'heic-to-jpg batch: ' + st);
      const shown = [st, ...await pg.$$eval('#output .notes li', (l) => l.map((e) => e.textContent))].join(' ');
      for (const f of heics) assert.ok(noDecoder(f).test(shown), `heic-to-jpg batch: no refusal for ${f}`);
      for (const [f, re] of Object.entries(bad)) assert.ok(re.test(shown), `heic-to-jpg batch: no sentence for ${f}`);
      const rows = await rowsOf(pg), zip = rows.find((r) => r.name === 'heic-to-jpg.zip'), files = rows.filter((r) => r.name && r.name !== 'heic-to-jpg.zip');
      assert.ok(zip, 'ZIP of all results');
      assert.deepEqual(files.map((r) => r.name).sort(), others.map((f) => f.replace(/\.\w+$/, '.jpg')).sort(), 'one JPG per AVIF, WebP and PNG, none for HEIC');
      const z = otherUnzip(await blobOf(pg, zip.href)); assert.equal(z.bad, null, 'ZIP CRC');
      for (const r of files) assert.equal(z.sha[r.name], sha256(await blobOf(pg, r.href)), r.name + ' in the ZIP = its own link');
      for (const f of ['w-corners-o6-gps.webp', 'p-corners-o6-gps.png']) { // Exif orientation 6: upright pixels, tag 1, GPS out by default, Make kept
        const r = files.find((x) => x.name === f.replace(/\.\w+$/, '.jpg')), mt = metaOf(await blobOf(pg, r.href));
        assert.deepEqual([mt.w, mt.h, mt.orientation, mt.gps, mt.make], [480, 640, 1, false, 'TestMaker'], f + ' result ' + JSON.stringify(mt));
        assert.deepEqual(await corners(pg, r.href), [BLUE, RED, WHITE, GREEN], f + ' corners (upright)');
        assert.ok(/: 480 × 640 px, decoded by this browser\. Exif copied without the location \(4 fields removed\)\.$/.test(r.line), f + ' line: ' + r.line);
      }
      // a PNG with a Display P3 profile is drawn by the browser in sRGB: its result must not carry that profile again
      const p3 = metaOf(await blobOf(pg, files.find((x) => x.name === 'p-p3.jpg').href)); assert.deepEqual([p3.w, p3.h, p3.icc], [512, 512, 0], 'P3 PNG: no profile on sRGB pixels');
      const mir = files.find((x) => x.name === 't-a-mir0.jpg');
      assert.deepEqual(await corners(pg, mir.href), [BLUE, WHITE, RED, GREEN], 'AVIF with imir 0: top and bottom exchanged by the browser');
      assert.deepEqual(await corners(pg, files.find((x) => x.name === 'a-corners.jpg').href), [RED, GREEN, BLUE, WHITE], 'AVIF corners');
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], 'heic-to-jpg: requests while working');
      const axeSrc = fs.readFileSync(AXE, 'utf8');
      for (const scheme of ['light', 'dark']) {
        await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${scheme} heic-to-jpg with results and refusals: ${v.join(' | ')}`);
      }
      await ctx.close();
      out.push(`batch of ${all} in Chromium 128: ${heics.length} HEIC refused in words, ${Object.keys(bad).length} broken files in words, ${files.length} JPG + ZIP (python zipfile), orientation 6 upright with tag 1, GPS out, 0 requests; axe 0 light/dark`);
    }
    { // published phone and camera files (bets/webtools/fixtures/public-samples/heic): in Chromium 128 every HEIC is refused
      // in words, and the AVIF that is only named .heic is converted by the browser (read by its first bytes, not its name)
      const PUB = path.join(ROOT, '../fixtures/public-samples/heic');
      const pub = fs.readdirSync(PUB).filter((f) => /\.(heic|hif)$/.test(f)).sort();
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', pub.map((f) => path.join(PUB, f)));
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
      const shown = [await pg.$eval('#status', (e) => e.className + ' ' + e.textContent), ...await pg.$$eval('#output .notes li', (l) => l.map((e) => e.textContent))].join(' ');
      const rows = await rowsOf(pg), avif = rows.find((r) => r.name === 'sample-500kb.jpg');
      assert.ok(avif && /: 656 × 369 px, decoded by this browser\./.test(avif.line), 'AVIF named .heic converted: ' + (avif && avif.line));
      for (const f of pub.filter((x) => x !== 'sample-500kb.heic')) assert.ok(noDecoder(f).test(shown), `camera file ${f} not refused in words: ${shown.slice(0, 300)}`);
      assert.equal(rows.filter((r) => r.name && /\.jpg$/.test(r.name)).length, 1, 'only the AVIF gives a file');
      await ctx.close();
      out.push(`published camera files: ${pub.length - 1} HEIC refused in words in Chromium 128, the AVIF named .heic converted`);
    }
    { // PNG, keep everything: eXIf with GPS, upright
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [path.join(DEV, 'p-corners-o6-gps.png')]);
      await pg.selectOption('#hj-format', 'image/png'); assert.ok(await pg.$eval('#quality', (e) => e.closest('label').hidden), 'Quality hidden for PNG');
      await pg.selectOption('#hj-meta', 'all');
      await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      const [r] = await rowsOf(pg), mt = metaOf(await blobOf(pg, r.href));
      assert.equal(r.name, 'p-corners-o6-gps.png');
      assert.deepEqual([mt.w, mt.h, mt.orientation, mt.gps, mt.make], [480, 640, 1, true, 'TestMaker'], 'PNG keep all: ' + JSON.stringify(mt));
      assert.ok(r.line.endsWith('Exif copied as it was, location included.'), r.line);
      await ctx.close();
      out.push('PNG with Keep all: eXIf kept with its GPS, orientation 1, upright');
    }
    for (const [f, re] of [['h-1024x768.heic', noDecoder('h-1024x768.heic')], ...Object.entries(bad)]) { // alone: the run ends in that sentence and offers no file
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [path.join(DEV, f)]); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      const [cls, msg] = await pg.$eval('#status', (e) => [e.className, e.textContent]);
      assert.ok(/err/.test(cls) && re.test(msg), `heic-to-jpg ${f}: ${msg}`);
      assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, f + ': no download');
      await ctx.close();
    }
    out.push('HEIC and 4 broken files alone: error sentence with the file name, no download');
    { // a JPG is skipped with a sentence; a file name is text, never markup
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [path.join(FIX, 'a.jpg')]);
      assert.ok((await pg.$eval('#status', (e) => e.textContent)).includes('Skipped, not a HEIC, HEIF, AVIF, WebP or PNG file by its name or type: a.jpg. A JPG needs no converting'), 'JPG skipped in words');
      await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(1)>.webp', mimeType: 'image/webp', buffer: fs.readFileSync(path.join(DEV, 'w-1000x750.webp')) }]);
      await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await pg.$$eval('#output img, #filelist img', (l) => l.length), 0, 'file name became markup');
      assert.ok((await pg.$eval('#output .sl-result', (e) => e.textContent)).startsWith('<img src=x onerror=alert(1)>.webp: 1000 × 750 px'), 'file name as text');
      await ctx.close();
      out.push('JPG skipped in words; file name shown as text');
    }
    for (const [w, h] of [[360, 740], [320, 640]]) { // phone width: Start on screen after choosing, no sideways scroll with a long name and a refusal
      const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
      const long = 'a-very-long-file-name-without-spaces-from-a-messaging-app-' + 'x'.repeat(120) + '.heic';
      await pg.setInputFiles('#file', [{ name: 'w-1000x750.webp', mimeType: 'image/webp', buffer: fs.readFileSync(path.join(DEV, 'w-1000x750.webp')) }, { name: long, mimeType: 'image/heic', buffer: fs.readFileSync(path.join(DEV, 'h-64x48.heic')) }]);
      const m1 = await WAIT.settled(pg, () => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, run: (() => { const r = document.getElementById('run').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })() }), null, { minMs: 300 });
      assert.deepEqual(m1, { hscroll: 0, run: true }, `heic-to-jpg ${w} px after choosing: ${JSON.stringify(m1)}`);
      await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      const hs = await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(hs, 0, `heic-to-jpg ${w} px after the run: sideways scroll ${hs}`);
      await ctx.close();
      out.push(`${w} px: Start on screen after choosing, no sideways scroll with a long name and a refusal`);
    }
    { // page text; the four image tools that do not take HEIC link here
      const html = await (await fetch(`${base}/en/heic-to-jpg/`)).text();
      const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
      assert.ok(html.includes('<p class="tool-limit">Needs a browser that can decode HEIC: Safari, or a browser that can use the HEVC video decoder of your device. Others get a message instead.</p>'), 'one-line limit above the tool');
      for (const must of ['WebCodecs', 'Chromium 128', 'Most Compatible', 'Live Photo', 'depth map', 'not tested', 'generated', 'sips', 'GPS', 'ICC'])
        assert.ok(text.includes(must), `heic-to-jpg page: missing "${must}"`);
      const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|never|always|best|guarantee[ds]?|100 ?%|safe|lossless|no quality loss|without (any )?quality loss|all browsers|every browser|any browser|patent[- ]free|royalty[- ]free|Live Photos? (are|is) (converted|supported)|other tools (can't|cannot|do not))\b/i;
      const { TOOLS: TT, UI: UU } = await import(path.join(ROOT, 'tools.mjs')); const me = TT.find((x) => x.id === 'heic-to-jpg');
      const own = [html.match(/<article class="article">([\s\S]*?)<\/article>/)[1].replace(/<[^>]+>/g, ' '), me.short.en, me.limit.en, me.title.en, me.description.en, ...me.jsKeys.map((k) => UU.en[k])].join(' ');
      assert.ok(own.length > 3000, 'heic-to-jpg: page text found');
      assert.ok(!banned.test(own), 'heic-to-jpg page: claim not backed by the tests: ' + (own.match(banned) || [])[0]);
      for (const id of ['compress-image', 'resize-image', 'crop-image', 'images-to-pdf']) assert.ok((await (await fetch(`${base}/en/${id}/`)).text()).match(/<article class="article">[\s\S]*href="\/en\/heic-to-jpg\/"[\s\S]*<\/article>/), id + ': its HEIC sentence links HEIC to JPG');
      out.push('page: limit line, decoder and test facts present, no banned claims; Compress, Resize, Crop and Images to PDF link here');
    }
    results.push('heic-to-jpg: ' + out.join('; '));
  }
  // ---------- Compress PDF (2026-11-28, v2): the e2e set and its expected ranges ----------
  // improve/2026-11-28-compress-pdf-prereg-v2.md: resolution as declared (pdfimages ppi), page views at 96 dpi
  // (Poppler, grey, SSIM with the same definition as the tool's own check: src/compress-core.js), text per page.
  async function compressChecks() {
    const os = require('os'), { spawnSync } = require('child_process');
    const { PDFDict, PDFName } = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
    const CORE = await import(path.join(ROOT, 'src/compress-core.js'));
    const SRC = fs.readFileSync(path.join(ROOT, 'src/tools/compress-pdf.js'), 'utf8');
    const LV = Object.fromEntries([...SRC.matchAll(/^\s+(smaller|balanced|better): \{ dpi: (\d+), q: \[([\d, ]+)\], start: (\d+),/gm)].map((m) => [m[1], { dpi: +m[2], q: m[3].split(',').map(Number), start: +m[4] }]));
    assert.deepEqual(Object.keys(LV), ['smaller', 'balanced', 'better'], 'LEVELS read from src/tools/compress-pdf.js');
    const DEFAULT = (SRC.match(/^const DEFAULT_LEVEL = '(\w+)'/m) || [])[1];
    assert.ok(TOOLS.find((t) => t.id === 'compress-pdf').description.en.includes(`${LV.smaller.dpi}, ${LV.balanced.dpi} or ${LV.better.dpi} dpi`), 'page description names the dpi of LEVELS');
    const tmp = (b, n) => { const f = path.join(os.tmpdir(), `tg-cp-${process.pid}-${n}.pdf`); fs.writeFileSync(f, b); return f; };
    const pgm = (f, page, dpi) => { const o = f + '-p'; spawnSync('pdftoppm', ['-r', String(dpi), '-gray', '-f', String(page), '-l', String(page), '-singlefile', f, o]); const b = fs.readFileSync(o + '.pgm'); fs.rmSync(o + '.pgm'); const m = b.toString('latin1', 0, 64).match(/^P5\s+(\d+)\s+(\d+)\s+255\s/); return { w: +m[1], h: +m[2], px: new Uint8Array(b.subarray(m[0].length)) }; };
    const ppiList = (f) => String(spawnSync('pdfimages', ['-list', f], { encoding: 'utf8' }).stdout).split('\n').slice(2).map((l) => l.trim().split(/\s+/)).filter((c) => c.length >= 14 && c[2] === 'image').map((c) => ({ w: +c[3], h: +c[4], ppi: +c[12] }));
    const inspect = async (buf, src) => {
      const d = await PDFDocument.load(buf, { updateMetadata: false }); let objs = 0;
      for (const [, o] of d.context.enumerateIndirectObjects()) if (o instanceof PDFDict && o.get(PDFName.of('Type')) === PDFName.of('Page')) objs++;
      const fo = tmp(buf, 'o'), fi = src && tmp(fs.readFileSync(path.join(FIX, src)), 'i');
      const txt = (f) => (spawnSync('pdftotext', [f, '-'], { encoding: 'utf8' }).stdout || '');
      const r = { objs, shown: d.getPageCount(), text: txt(fo), view: [], ppi: ppiList(fo) };
      if (fi) {
        r.textSame = txt(fi).replace(/\s+/g, '') === r.text.replace(/\s+/g, '');
        for (let p = 1; p <= r.shown; p++) { const a = pgm(fi, p, 96), b = pgm(fo, p, 96); assert.deepEqual([a.w, a.h], [b.w, b.h], 'page drawn at the same size'); r.view.push(CORE.compareGrey(a.px, b.px, a.w, a.h)); }
        fs.rmSync(fi);
      }
      fs.rmSync(fo); return r;
    };
    // V96, Balanced / Better floors of the plan: every page SSIM >= 0.90, mean >= 0.93, detail mean >= 0.88
    const viewOk = (v) => Math.min(...v.map((x) => x.ssim)) >= 0.90 && v.reduce((t, x) => t + x.ssim, 0) / v.length >= 0.93 && v.filter((x) => !Number.isNaN(x.detail)).every((x, _, l) => l.reduce((t, y) => t + y.detail, 0) / l.length >= 0.88);
    const fmtView = (v) => v.map((x) => `${x.ssim.toFixed(3)}/${Number.isNaN(x.detail) ? '-' : x.detail.toFixed(3)}`).join(' ');
    // ppi as declared: above the setting it ends within 0.90 to 1.05 times it
    const ppiOk = (list, dpi) => list.length > 0 && list.every((i) => i.ppi <= dpi * 1.05 && i.ppi >= dpi * 0.9);
    const runCp = async (file, level, { scheme = 'light', width, setup } = {}) => {
      const ctx = await browser.newContext({ acceptDownloads: true, colorScheme: scheme, ...(width ? { viewport: { width, height: 740 } } : {}) });
      await watchCopyPages(ctx);
      const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`compress-pdf: ${e}`));
      pg.on('console', (m) => { if (m.type() === 'error') errors.push(`compress-pdf: ${m.text()}`); });
      await pg.goto(`${base}/en/compress-pdf/`, { waitUntil: 'networkidle' });
      const reqs = []; ctx.on('request', (q) => { if (/^https?:/.test(q.url())) reqs.push(q.url()); });
      await pg.setInputFiles('#file', [path.join(FIX, file)]);
      if (level) await pg.selectOption('#level', level);
      if (setup) await setup(pg); // the size limit field (2026-11-30)
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
      const [cls, status] = await pg.$eval('#status', (e) => [e.className, e.textContent]);
      assert.ok(/\bok\b/.test(cls), `compress-pdf ${file}: ${status}`);
      const summary = await pg.$eval('#cp-summary', (e) => e.textContent);
      const [name, b64] = await pg.$eval('#output a.dl', async (a) => { const u = new Uint8Array(await (await fetch(a.href)).arrayBuffer()); let t = ''; for (let i = 0; i < u.length; i += 0x8000) t += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return [a.getAttribute('download'), btoa(t)]; });
      assert.deepEqual(reqs, [], `compress-pdf ${file}: requests from choosing the file to the result`);
      assert.equal(await copyPagesSeen(pg, 'compress-pdf'), 0, 'compress-pdf copies no pages');
      return { ctx, pg, status, summary, name, buf: Buffer.from(b64, 'base64'), size: fs.statSync(path.join(FIX, file)).size, workers: pg.workers().map((w) => w.url()) };
    };
    const out = [];
    { // default level, as the page opens; the setting names show their real dpi and JPEG quality
      const r = await runCp('cp-photo.pdf');
      assert.equal(DEFAULT, 'balanced', 'default level (pre-registered rule section 4 on the development set, research/compress-pdf)');
      assert.equal(await r.pg.inputValue('#level'), DEFAULT, 'the page opens at the default level');
      const names = { smaller: 'Smaller file', balanced: 'Balanced', better: 'Better quality' };
      assert.deepEqual(await r.pg.$$eval('#level option', (o) => o.map((x) => [x.value, x.textContent])), Object.entries(LV).map(([k, v]) => [k, `${names[k]}: ${v.dpi} dpi, JPEG ${v.q[0]}`]), 'setting names carry the dpi and JPEG quality of LEVELS');
      const hintOf = (k) => `${names[k]}: pictures keep at most ${LV[k].dpi} dpi${LV[k].start < LV[k].dpi ? ` (first tried at ${LV[k].start} dpi)` : ''} and are saved as JPEG at quality ${LV[k].q[0]} (0 to 100), or higher, up to ${LV[k].q.at(-1)}, where that would lose too much detail in the picture or on its page at 100% zoom; if even that would, ${k !== 'better' ? 'they are tried with the gentler settings, and stay as they were only if none of those keeps the detail' : 'they stay as they were'}.`;
      assert.equal(await r.pg.$eval('#level-hint', (e) => e.textContent), hintOf(DEFAULT), 'hint repeats the chosen setting in a line that wraps');
      for (const k of ['better', 'smaller', DEFAULT]) { await r.pg.selectOption('#level', k); assert.equal(await r.pg.$eval('#level-hint', (e) => e.textContent), hintOf(k), `hint follows the select (${k})`); }
      assert.ok(r.workers.filter((u) => /\/assets\/compress-core(\.[0-9a-f]+\.h)?\.js$/.test(u)).length >= 1, 'pictures worked on in workers: ' + r.workers);
      const i = await inspect(r.buf, 'cp-photo.pdf');
      assert.equal(r.name, 'cp-photo-compressed.pdf');
      assert.ok(r.buf.length <= 0.5 * r.size, `cp-photo: ${r.buf.length} of ${r.size} bytes, expected at most half`);
      assert.ok(/Pictures saved again: 2 of 2\./.test(r.summary), r.summary);
      assert.deepEqual([i.objs, i.shown], [2, 2], 'cp-photo page objects = pages');
      assert.ok(i.textSame, 'cp-photo text the same');
      assert.ok(ppiOk(i.ppi, LV[DEFAULT].dpi), `cp-photo ppi ${JSON.stringify(i.ppi)} for ${LV[DEFAULT].dpi} dpi`);
      assert.ok(viewOk(i.view), 'cp-photo pages at 96 dpi (SSIM/detail) ' + fmtView(i.view));
      out.push(`photo JPEG ${(100 * (1 - r.buf.length / r.size)).toFixed(1)}% smaller, ${i.ppi.map((x) => x.ppi).join('/')} ppi, 96 dpi view ${fmtView(i.view)}`);
      // axe on the finished page (summary, notes, download link), light and dark, and 360 / 320 px layout
      const AXE_SRC = fs.readFileSync(AXE, 'utf8');
      const ax = async (pg) => { await pg.evaluate(AXE_SRC); return pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((x) => x.violations.map((v) => `${v.id}(${v.nodes.length})`))); };
      assert.deepEqual(await ax(r.pg), [], 'axe light compress-pdf after a run');
      await r.ctx.close();
      for (const [scheme, width] of [['dark', 360], ['light', 320], ['light', 360], ['dark', 320]]) {
        const q = await runCp('cp-cmyk.pdf', null, { scheme, width });
        assert.deepEqual(await ax(q.pg), [], `axe ${scheme} ${width} px compress-pdf after a run with a note`);
        const m = await q.pg.evaluate(() => ({ hscroll: document.scrollingElement.scrollWidth - innerWidth,
          small: [...document.querySelectorAll('.picker, #run, .options label, .options select, #output a.dl')].filter((e) => e.getClientRects().length).map((e) => [e.id || e.className, e.getBoundingClientRect()]).filter(([, b]) => b.height < 44 || b.width < 44).map(([n]) => n) }));
        // the closed select shows the whole setting name, dpi and JPEG quality: it is as wide as it would be with no
        // width limit (the browser sizes a select to its longest option; narrower means the shown text is cut)
        const cut = await q.pg.evaluate(() => { const s = document.getElementById('level'), w = s.getBoundingClientRect().width; s.style.maxWidth = 'none'; s.style.width = 'auto'; const free = s.getBoundingClientRect().width; s.style.maxWidth = ''; s.style.width = ''; return free - w > 0.5 ? [w, free] : []; });
        assert.deepEqual(cut, [], `compress-pdf ${width} px: setting names cut in the closed select`);
        assert.equal(m.hscroll, 0, `compress-pdf ${width} px: sideways scroll`); assert.deepEqual(m.small, [], `compress-pdf ${width} px: targets under 44 px`);
        await q.ctx.close();
      }
      out.push('axe 0 after a run (light; light and dark at 360 and 320 px), no sideways scroll, targets >= 44 px, setting names not cut');
    }
    { // the three levels: Smaller file <= Balanced <= Better quality, each at its own dpi
      const sz = [];
      for (const lv of ['smaller', 'balanced', 'better']) {
        const r = await runCp('cp-photo.pdf', lv); sz.push(r.buf.length);
        const p = ppiList(tmp(r.buf, 'lv')); assert.ok(ppiOk(p, LV[lv].dpi), `${lv}: ppi ${JSON.stringify(p)}`); await r.ctx.close();
      }
      assert.ok(sz[0] <= sz[1] && sz[1] <= sz[2], 'level order by size ' + sz);
      out.push('levels ' + sz.join(' <= ') + ' bytes, ppi as declared');
    }
    { // drawn size read through a form XObject and nested q / cm, past a string and inline image data that look like operators
      const r = await runCp('cp-drawn.pdf'); const i = await inspect(r.buf, 'cp-drawn.pdf');
      const big = i.ppi.filter((x) => x.w > 15);
      assert.equal(big.length, 1, 'one picture besides the inline image ' + JSON.stringify(i.ppi));
      assert.ok(ppiOk(big, LV[DEFAULT].dpi) && [LV[DEFAULT].start, LV[DEFAULT].dpi].map((d) => Math.round(2400 * d / 600)).includes(big[0].w), `cp-drawn: drawn 4 in wide, 2400 px -> ${JSON.stringify(big)}`);
      assert.ok(viewOk(i.view) && i.textSame, 'cp-drawn view ' + fmtView(i.view));
      out.push(`picture drawn through a form: ${big[0].w} px = ${big[0].ppi} ppi`); await r.ctx.close();
    }
    { // a grey scan page at 300 ppi, at every level: ppi as declared, view at 96 dpi for Balanced and Better
      const sz = [];
      for (const lv of ['smaller', 'balanced', 'better']) {
        const r = await runCp('cp-scan.pdf', lv); const i = await inspect(r.buf, 'cp-scan.pdf'); sz.push(r.buf.length);
        if (Buffer.compare(r.buf, fs.readFileSync(path.join(FIX, 'cp-scan.pdf'))) !== 0) {
          if (LV[lv].dpi < 300) assert.ok(ppiOk(i.ppi, LV[lv].dpi), `cp-scan ${lv} ppi ${JSON.stringify(i.ppi)}`); else assert.deepEqual(i.ppi.map((x) => x.ppi), [300], 'cp-scan at or below the setting keeps its ppi');
          if (lv !== 'smaller') assert.ok(viewOk(i.view), `cp-scan ${lv} view ${fmtView(i.view)}`); else assert.ok(Math.min(...i.view.map((x) => x.ssim)) >= 0.85, `cp-scan smaller view ${fmtView(i.view)}`);
        }
        await r.ctx.close();
      }
      assert.ok(sz[0] <= sz[1] && sz[1] <= sz[2], 'cp-scan level order by size ' + sz);
      out.push('grey scan ' + sz.join(' <= ') + ' bytes');
    }
    { // more kinds: a smaller setting never gives a larger file than a gentler one; a picture that misses the chosen
      // setting's floors is saved with a gentler setting's steps (and the result line says how many), not left as it was
      for (const f of ['cp-rough.pdf', 'cp-mixed.pdf']) {
        const sz = [], said = [];
        for (const lv of ['smaller', 'balanced', 'better']) { const r = await runCp(f, lv); sz.push(r.buf.length); said.push(r.summary); await r.ctx.close(); }
        assert.ok(sz[0] <= sz[1] && sz[1] <= sz[2], `${f} level order by size ${sz}`);
        assert.ok(/Saved with a gentler setting, because at this one they would have fallen below its quality floor: \d+\./.test(said[0]), `${f} smaller: gentler setting said: ${said[0]}`);
        assert.ok(sz[0] < fs.statSync(path.join(FIX, f)).size * 0.85, `${f} smaller: made smaller (${sz[0]})`);
        out.push(`${f} ${sz.join(' <= ')} bytes`);
      }
    }
    { // v3: the model of a page view (src/compress-core.js placement, drawView) against Poppler's own drawing of the
      // same pages, at 96 and 192 dpi: inside every picture, at most 2 grey levels apart (research/compress-pdf/view-model.csv)
      const zlib = require('zlib'), L = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
      const f = path.join(FIX, 'cp-turned.pdf'), d = await L.PDFDocument.load(fs.readFileSync(f));
      const sb = async (st) => (st.dict.get(PDFName.of('Filter')) ? new Uint8Array(zlib.inflateSync(st.contents)) : st.contents);
      const { pages } = await CORE.drawnSizes(L, d, sb);
      const grey = (ref) => { const o = d.context.lookup(L.PDFRef.of(+ref.split(' ')[0], 0)), w = o.dict.get(PDFName.of('Width')).asNumber(), h = o.dict.get(PDFName.of('Height')).asNumber(), px = new Uint8Array(zlib.inflateSync(o.contents)); const n = o.dict.get(PDFName.of('ColorSpace')) === PDFName.of('DeviceGray') ? 1 : 3; const rgba = new Uint8Array(w * h * 4); if (n === 1) return { g: px, w, h }; for (let i = 0; i < w * h; i++) { rgba[i * 4] = px[i * 3]; rgba[i * 4 + 1] = px[i * 3 + 1]; rgba[i * 4 + 2] = px[i * 3 + 2]; rgba[i * 4 + 3] = 255; } return { g: CORE.viewGrey(rgba, 4, w * h), w, h }; };
      const worst = [];
      for (const [pi, pg] of pages.entries()) for (const dpi of [96, 192]) {
        const pls = pg.draws.map((x) => ({ ref: x.ref, p: CORE.placement(x, pg, dpi) }));
        if (pi === 4) { assert.ok(pls.every((x) => x.p === null), 'a picture at 30 degrees is not modelled'); continue; }
        const real = pgm(f, pi + 1, dpi), W = pls[0].p.W, H = pls[0].p.H;
        assert.deepEqual([real.w, real.h], [W, H], `cp-turned page ${pi + 1} at ${dpi} dpi: page size`);
        let max = 0;
        for (const { ref, p } of pls) {
          const sx = Math.max(0, p.x0), sy = Math.max(0, p.y0), sw = Math.min(W, p.x0 + p.dw) - sx, sh = Math.min(H, p.y0 + p.dh) - sy, g = grey(ref);
          const part = CORE.drawView({ sx, sy, sw, sh, draws: [p] }, g.g, g.w, g.h);
          for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) max = Math.max(max, Math.abs(part[y * sw + x] - real.px[(sy + y) * W + sx + x]));
        }
        worst.push(max);
        assert.ok(max <= 2, `cp-turned page ${pi + 1} at ${dpi} dpi: model and Poppler differ by ${max} grey levels`);
      }
      // the tool on the same file: the turned picture stays with its note, the others are saved and every page keeps
      // the Balanced page floors when Poppler draws it
      const r = await runCp('cp-turned.pdf'); const i = await inspect(r.buf, 'cp-turned.pdf');
      assert.ok(/could not check how their pages would look \(for example a picture drawn at an angle or inside a pattern\): 1 of 5\./.test(r.status), r.status);
      assert.ok(/Pictures saved again: [1-4] of 5\./.test(r.summary), r.summary);
      assert.ok(viewOk(i.view) && i.textSame, 'cp-turned view ' + fmtView(i.view));
      out.push(`page view model vs Poppler on turned, mirrored and enlarged pictures: at most ${Math.max(...worst)} grey levels apart; tool keeps the page floors (${fmtView(i.view)})`); await r.ctx.close();
    }
    { // a picture drawn over a 200-inch page: its page check would need too much memory, so it stays as it was with a
      // note naming the page, at every level, without a long stall; a usual-size picture on the same page is still saved
      // (v3 before this check: no answer within 150 s on this page, bets/webtools/improve/data/2026-11-30-compress-v3-fix)
      const a0 = Math.ceil(2384 * 96 / 72) * Math.ceil(3370 * 96 / 72), a0x2 = Math.ceil(2384 * 192 / 72) * Math.ceil(3370 * 192 / 72);
      assert.ok(CORE.VIEW_MAX >= a0 + a0x2 && CORE.VIEW_MAX < 19200 * 19200, `VIEW_MAX ${CORE.VIEW_MAX}: a whole A0 page at 96 and 192 dpi (${a0 + a0x2}) fits, a 14400 pt page at 96 dpi does not`);
      const src = await PDFDocument.load(fs.readFileSync(path.join(FIX, 'cp-giant.pdf')));
      const imgs = (d) => { const m = new Map(); for (const [ref, o] of d.context.enumerateIndirectObjects()) if (o.dict && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) m.set(ref.toString(), [o.dict.get(PDFName.of('Width')).asNumber(), Buffer.from(o.contents)]); return m; };
      const before = imgs(src), giantRef = [...before].find(([, [w]]) => w === 300)[0];
      for (const lv of ['smaller', 'balanced', 'better']) {
        const t0 = Date.now(); const r = await runCp('cp-giant.pdf', lv); const secs = (Date.now() - t0) / 1000;
        assert.ok(/1 of the 2 pictures in cp-giant\.pdf is drawn so large on its page \(page 1\) that checking how the page would look needs more memory than this tool uses at once, so it was left as it was\./.test(r.status), `cp-giant ${lv}: ${r.status}`);
        assert.ok(/Pictures saved again: 1 of 2\./.test(r.summary), `cp-giant ${lv}: ${r.summary}`);
        const after = imgs(await PDFDocument.load(r.buf));
        assert.ok(Buffer.compare(after.get(giantRef)[1], before.get(giantRef)[1]) === 0, `cp-giant ${lv}: the stretched picture keeps its bytes`);
        assert.ok(secs < 30, `cp-giant ${lv}: ${secs} s`);
        await r.ctx.close();
      }
      out.push('picture over a 14400 pt page: left as it was with a note naming the page, the other picture saved, at every level');
    }
    { // the picture code cannot be loaded: a sentence, no result; once it loads again, the next Start works
      const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage();
      let block = true; await ctx.route(/\/assets\/compress-core(\.[0-9a-f]+\.h)?\.js(\?retry=\d+)?$/, (q) => (block ? q.abort() : q.continue()));
      pg.on('pageerror', (e) => errors.push(`compress-pdf core blocked: ${e}`));
      await pg.goto(`${base}/en/compress-pdf/`, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', [path.join(FIX, 'cp-photo.pdf')]); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
      const st = await pg.$eval('#status', (e) => [e.className, e.textContent]);
      assert.ok(/\berr\b/.test(st[0]) && /^The task did not finish\. The picture code of this page could not be loaded, so nothing was compressed\./.test(st[1]) && (await pg.$$('#output a.dl')).length === 0, 'core blocked: ' + st[1]);
      block = false; await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 60000 });
      assert.equal((await pg.$$('#output a.dl')).length, 1, 'after the code loads again, Start works');
      out.push('picture code blocked: sentence, then works on the next Start'); await ctx.close();
    }
    { // faults while working on a picture (injected into src/compress-core.js for the 2400 px picture only)
      const INJECT = {
        worker: "if (job.w === 2400 && typeof WorkerGlobalScope !== 'undefined') throw new Error('injected fault');",
        everywhere: "if (job.w === 2400) throw new Error('injected fault');",
        stop: "if (job.w === 2400 && typeof WorkerGlobalScope !== 'undefined') { globalThis.close(); return new Promise(() => {}); }",
      };
      const runFault = async (mode) => {
        const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage();
        if (mode) await ctx.route(/\/assets\/compress-core(\.[0-9a-f]+\.h)?\.js(\?retry=\d+)?$/, async (q) => { const r = await q.fetch(); const body = (await r.text()).replace('export async function processPicture(job) {', '$&\n  ' + INJECT[mode]); assert.ok(body.includes('injected') || mode === 'stop', 'fault injected'); await q.fulfill({ response: r, body }); });
        pg.on('pageerror', (e) => errors.push(`compress-pdf fault ${mode}: ${e}`));
        await pg.goto(`${base}/en/compress-pdf/`, { waitUntil: 'networkidle' });
        await pg.waitForTimeout(500); // the workers have started (idle after load)
        if (mode === 'stop') await pg.clock.install(); // the page's timers from here on: the worker deadline is moved forward below
        await pg.setInputFiles('#file', [path.join(FIX, 'cp-two.pdf')]); await pg.click('#run');
        let still = '';
        for (let i = 0; !(await pg.$('#status.ok, #status.err')); i++) {
          assert.ok(i < 240, `fault ${mode}: no end`);
          if (mode === 'stop' && i > 4) await pg.clock.fastForward('00:30');
          await new Promise((r) => setTimeout(r, 250));
          const t = await pg.$eval('#status', (e) => e.textContent).catch(() => '');
          if (/the current one has taken \d+ s so far/.test(t)) still = t;
        }
        if (mode === 'stop') assert.ok(/^Working… [01] of 2 pictures done; the current one has taken \d+ s so far/.test(still), `fault stop: the status line says the tab is still working while a picture hangs (${still})`);
        const [cls, status] = await pg.$eval('#status', (e) => [e.className, e.textContent]);
        const summary = await pg.$eval('#cp-summary', (e) => e.textContent).catch(() => '');
        const buf = /\bok\b/.test(cls) ? Buffer.from(await pg.$eval('#output a.dl', async (a) => { const u = new Uint8Array(await (await fetch(a.href)).arrayBuffer()); let t = ''; for (let i = 0; i < u.length; i += 0x8000) t += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(t); }), 'base64') : null;
        await ctx.close(); return { cls, status, summary, buf };
      };
      const ok = await runFault(null);
      assert.ok(/Pictures saved again: 2 of 2\./.test(ok.summary), ok.summary);
      for (const mode of ['worker', 'stop']) { // the picture is done again in the page: same result, no note
        const r = await runFault(mode);
        assert.ok(/\bok\b/.test(r.cls) && r.buf && Buffer.compare(r.buf, ok.buf) === 0 && !/could not be worked on/.test(r.status), `fault ${mode}: ${r.status} ${r.summary}`);
      }
      const ev = await runFault('everywhere'); // fails in the page too: kept, and said as an error, not as a kind of picture
      assert.ok(/\bok\b/.test(ev.cls) && /1 of the 2 pictures in cp-two\.pdf could not be worked on because of an error in this browser, so they were left as they were\./.test(ev.status) && !/does not re-encode/.test(ev.status) && /Pictures saved again: 1 of 2\./.test(ev.summary), `fault everywhere: ${ev.status} ${ev.summary}`);
      out.push('picture fault in a worker or a stopped worker: done again in the page, same bytes; fault everywhere: kept with its own note');
    }
    { // nested forms that would draw the picture 10^8 times: the page is given up after a cap. v3: where the picture is
      // drawn is then unknown, so its page cannot be checked and the picture stays as it was, with a note (v2 resized it
      // for the page's long side without a page check)
      const t0 = Date.now(); const r = await runCp('cp-bomb.pdf'); const ms = Date.now() - t0;
      const d = await PDFDocument.load(r.buf, { updateMetadata: false }); const ws = [];
      for (const [, o] of d.context.enumerateIndirectObjects()) if (o.dict && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) ws.push(o.dict.get(PDFName.of('Width')).asNumber());
      assert.deepEqual(ws, [2400], `cp-bomb: picture left as it was: ${ws}`);
      assert.ok(/Pictures in cp-bomb\.pdf left as they were because this tool could not check how their pages would look \(for example a picture drawn at an angle or inside a pattern\): 1 of 1\./.test(r.status), r.status);
      assert.ok(ms < 30000, `cp-bomb took ${ms} ms`);
      out.push(`nested forms (10^8 drawings): capped, picture left as it was with the note, ${(ms / 1000).toFixed(1)} s`); await r.ctx.close();
    }
    { // without workers (they fail to start) the same file comes out byte for byte, worked on in the page itself
      const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage();
      let n = 0; await ctx.route(/\/assets\/compress-core(\.[0-9a-f]+\.h)?\.js$/, (q) => (++n > 1 ? q.abort() : q.continue())); // the page's own import loads, the workers' do not
      pg.on('pageerror', (e) => errors.push(`compress-pdf no workers: ${e}`));
      await pg.goto(`${base}/en/compress-pdf/`, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', [path.join(FIX, 'cp-photo.pdf')]); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
      const b64 = await pg.$eval('#output a.dl', async (a) => { const u = new Uint8Array(await (await fetch(a.href)).arrayBuffer()); let t = ''; for (let i = 0; i < u.length; i += 0x8000) t += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(t); });
      const w = await runCp('cp-photo.pdf');
      assert.ok(n > 1, 'the workers tried to load'); assert.equal(Buffer.compare(Buffer.from(b64, 'base64'), w.buf), 0, 'same result with and without workers');
      out.push('same bytes without workers'); await w.ctx.close(); await ctx.close();
    }
    { const r = await runCp('cp-png.pdf'); assert.ok(r.buf.length <= 0.5 * r.size, `cp-png: ${r.buf.length} of ${r.size}`); out.push(`photo PNG ${(100 * (1 - r.buf.length / r.size)).toFixed(1)}% smaller`); await r.ctx.close(); }
    { // a camera JPEG kept whole in a PDF, with its Exif orientation (2026-12-20: asked with imageOrientation 'none' the
      // browser still turned it, so a picture tagged 2, 3 or 4 was saved mirrored or upside down, and one tagged 5 to 8 was
      // left out with the sentence of the kinds not re-encoded): a PDF draws the samples as stored (pdftoppm), and so must
      // the saved picture, at a level and with a size limit. A JPEG whose frame is not the PDF's size, and one over the
      // limit of pixels (its header alone: 16,385 x 16,385 in a few bytes), are left as they were with their own sentences.
      const PY = process.platform === 'darwin' && /Apple/.test((os.cpus()[0] || {}).model || '') ? ['/usr/bin/arch', ['-arm64', 'python3']] : ['python3', []];
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-cp-orient-'));
      const made = spawnSync(PY[0], [...PY[1], '-I', '-c', [
        'import sys, random', 'from io import BytesIO', 'from PIL import Image',
        'random.seed(7); W, H = 800, 600; im = Image.new("RGB", (W, H))',
        'for k, c in enumerate([(255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 0)]): im.paste(c, ((k % 2) * W // 2, (k // 2) * H // 2, (k % 2 + 1) * W // 2, (k // 2 + 1) * H // 2))',
        'noise = Image.frombytes("L", (W, H), bytes(random.randrange(256) for _ in range(W * H))).convert("RGB"); im = Image.blend(im, noise, 0.3)',
        'def pdf(name, jpg, w, h):',
        '  objs = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>", b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>",',
        '    b"<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length %d >>\\nstream\\n" % (w, h, len(jpg)) + jpg + b"\\nendstream", b"<< /Length 31 >>\\nstream\\nq 400 0 0 300 0 0 cm /Im0 Do Q\\nendstream"]',
        '  out = bytearray(b"%PDF-1.4\\n"); offs = []',
        '  for i, x in enumerate(objs, 1): offs.append(len(out)); out += b"%d 0 obj\\n" % i + x + b"\\nendobj\\n"',
        '  at = len(out); out += b"xref\\n0 6\\n0000000000 65535 f \\n" + b"".join(b"%010d 00000 n \\n" % f for f in offs) + b"trailer\\n<< /Size 6 /Root 1 0 R >>\\nstartxref\\n%d\\n%%%%EOF\\n" % at',
        '  open(f"{sys.argv[1]}/{name}", "wb").write(out)',
        'for o in range(1, 9):', '  ex = Image.Exif(); ex[0x0112] = o; b = BytesIO(); im.save(b, "JPEG", quality=95, exif=ex.tobytes()); pdf(f"exif-o{o}.pdf", b.getvalue(), W, H)',
        'b = BytesIO(); im.save(b, "JPEG", quality=95); pdf("frame-other-size.pdf", b.getvalue(), H, W)',
        'S = 16385; sof = bytes([0xff, 0xc0, 0, 11, 8, S >> 8, S & 255, S >> 8, S & 255, 1, 1, 0x11, 0]); sos = bytes([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0])',
        'com = bytes([0xff, 0xfe, 0x0b, 0xba]) + b"x" * 3000', // (a comment segment: the file over the 1 KB limit below, so a size-limit run reads it)
        'pdf("over-pixels.pdf", bytes([0xff, 0xd8]) + com + sof + sos + bytes([0, 0, 0xff, 0xd9]), S, S)'].join('\n'), dir], { encoding: 'utf8' });
      assert.equal(made.status, 0, 'the PDFs with Exif JPEGs: ' + made.stderr);
      // the colour at the middle of each quarter of page 1, drawn by pdftoppm (R G / B Y as stored)
      const quarters = (f) => { const b = spawnSync('pdftoppm', ['-r', '24', '-f', '1', '-l', '1', '-singlefile', f], { maxBuffer: 1 << 24 }).stdout; // (written to stdout: no file name put together)
        const head = b.toString('latin1', 0, 32).split(/\s+/), w = +head[1], h = +head[2], start = b.length - w * h * 3;
        const at = (x, y) => { const i = start + (Math.floor(y) * w + Math.floor(x)) * 3; return b[i] > 128 ? (b[i + 1] > 128 ? 'Y' : 'R') : b[i + 1] > 128 ? 'G' : 'B'; };
        return at(w / 4, h / 4) + at(3 * w / 4, h / 4) + at(w / 4, 3 * h / 4) + at(3 * w / 4, 3 * h / 4); };
      // (the words of the sentence of kinds not re-encoded, and of a picture that failed: neither is the reason here)
      const S = TOOLS.find((t) => t.id === 'compress-pdf').strings.en, KIND = 'that this tool does not re-encode', FAILED = 'could not be worked on';
      const seen = [], limitOf = (bytes) => async (pg) => { await pg.fill('#cp-target', String(Math.round(bytes / 2000))); await pg.selectOption('#cp-target-unit', 'KB'); };
      for (const [o, target] of [...[1, 2, 3, 4, 5, 6, 7, 8].map((o) => [o, false]), [6, true], [3, true]]) {
        const f = path.join(dir, `exif-o${o}.pdf`), size = fs.statSync(f).size;
        const r = await runCp(path.relative(FIX, f), null, target ? { setup: limitOf(size) } : {}); await r.ctx.close();
        const g = path.join(dir, `out-o${o}.pdf`); fs.writeFileSync(g, r.buf);
        const [before, after] = [quarters(f), quarters(g)];
        assert.deepEqual([before, after], ['RGBY', 'RGBY'], `Exif orientation ${o}${target ? ' with a size limit' : ''}: page drawn ${before} before, ${after} after`);
        assert.ok(r.buf.length < 0.75 * size && !r.status.includes(KIND) && !r.status.includes(FAILED), `Exif orientation ${o}${target ? ' with a size limit' : ''}: the picture saved again (${r.buf.length} of ${size} bytes): ${r.status}`);
        seen.push(`${o}${target ? ' (limit)' : ''} ${Math.round(100 * r.buf.length / size)}%`);
      }
      for (const [file, key, v] of [['frame-other-size.pdf', 'cpSizeOdd', {}], ['over-pixels.pdf', 'cpTooLarge', { most: CORE.PICTURE_MAX_PIXELS.toLocaleString('en-US') }]]) for (const target of [false, true]) {
        const leftPdf = path.join(dir, file), r = await runCp(path.relative(FIX, leftPdf), null, target ? { setup: async (pg) => { await pg.fill('#cp-target', '1'); await pg.selectOption('#cp-target-unit', 'KB'); } } : {}); await r.ctx.close();
        const want = S[key].replace(/\{(\w+)\}/g, (m, k) => String({ file, n: 1, total: 1, ...v }[k] ?? m));
        assert.ok(r.status.includes(want) && !r.status.includes(KIND) && !r.status.includes(FAILED), `${file}${target ? ' with a size limit' : ''}: ${r.status}`);
        const orig = fs.readFileSync(leftPdf), at = orig.indexOf(Buffer.from([0xff, 0xd8, 0xff])), jpg = orig.subarray(at, orig.indexOf('\nendstream', at));
        assert.ok(jpg.length > 20 && r.buf.includes(jpg), `${file}${target ? ' with a size limit' : ''}: the picture left as it was (its ${jpg.length} bytes in the result)`);
      }
      fs.rmSync(dir, { recursive: true, force: true });
      out.push(`JPEGs with Exif orientation 1 to 8 in a PDF saved as stored, drawn R G / B Y before and after (${seen.join(', ')}); a frame of another size and one over ${CORE.PICTURE_MAX_PIXELS.toLocaleString('en-US')} pixels left as they were, each with its own sentence, at a level and with a size limit`);
    }
    { // text only: nothing to re-encode; the original comes back byte for byte (or smaller and drawn the same) and the note says so
      const r = await runCp('cp-text.pdf'); const orig = fs.readFileSync(path.join(FIX, 'cp-text.pdf'));
      assert.equal(Buffer.compare(r.buf, orig), 0, 'cp-text: the original back, byte for byte (no gain of 15% or more)');
      assert.ok((/cp-text\.pdf has no pictures that this tool can save again/.test(r.status) || /Compressing cp-text\.pdf would have saved only [\d.]+% \(less than 15%\)/.test(r.status)) && /Pictures saved again: 0 of 0\./.test(r.summary), r.status);
      // the original given back keeps its name and is not called done (live site 2026-11-30: cp-text-compressed.pdf, "Done.")
      assert.ok(r.name === 'cp-text.pdf' && /^Not changed\. Please note: /.test(r.status) && !/^Done/.test(r.status), r.name + ' / ' + r.status);
      out.push('text only: original returned unchanged, with the note'); await r.ctx.close();
    }
    { // already small: never bigger, the picture is kept and that is said
      const r = await runCp('cp-small.pdf'); assert.ok(r.buf.length <= r.size, 'cp-small not bigger');
      assert.ok(/did not make it smaller, so you get the original file back unchanged/.test(r.status) || /Left as they were: 1,/.test(r.summary), r.status + ' / ' + r.summary);
      // when the original comes back, the reason for its one picture is said too (live site 2026-11-30: only "would have saved only 0%")
      if (/original file back unchanged/.test(r.status)) assert.ok(/The picture in cp-small\.pdf would have lost too much detail at this setting and every gentler one, or would not have got smaller, so it was left as it was\./.test(r.status), 'cp-small reason: ' + r.status);
      assert.ok(r.buf.equals(fs.readFileSync(path.join(FIX, 'cp-small.pdf'))) ? r.name === 'cp-small.pdf' && /^Not changed/.test(r.status) : r.name === 'cp-small-compressed.pdf' && /^Done/.test(r.status), 'cp-small name and status: ' + r.name + ' / ' + r.status);
      out.push('already small: not bigger, picture kept'); await r.ctx.close();
    }
    { // a page object left behind by an earlier edit is not in the result: page objects = pages shown
      const r = await runCp('cp-orphan.pdf'); const i = await inspect(r.buf);
      const before = await (async () => { const d = await PDFDocument.load(fs.readFileSync(path.join(FIX, 'cp-orphan.pdf'))); let n = 0; for (const [, o] of d.context.enumerateIndirectObjects()) if (o instanceof PDFDict && o.get(PDFName.of('Type')) === PDFName.of('Page')) n++; return n; })();
      assert.equal(before, 3, 'cp-orphan.pdf holds a hidden page object'); assert.deepEqual([i.objs, i.shown], [2, 2], 'cp-orphan: page objects = pages shown');
      assert.deepEqual([...i.text.matchAll(/Secret page (\d)/g)].map((m) => +m[1]), [1, 3], 'cp-orphan: the removed page text is gone');
      out.push('hidden page left by an earlier edit removed (3 page objects -> 2 = pages shown)'); await r.ctx.close();
    }
    { const r = await runCp('cp-signed.pdf'); assert.ok(r.buf.length < r.size && /cp-signed\.pdf has a digital signature\. Saving the file again means that signature is no longer valid/.test(r.status), r.status); out.push('signed file: smaller, with the signature note'); await r.ctx.close(); }
    { const r = await runCp('cp-cmyk.pdf'); assert.ok(r.buf.length <= r.size && /that this tool does not re-encode, so they were left as they were: 1 of 1/.test(r.status), r.status); out.push('CMYK picture left as it was, with the note'); await r.ctx.close(); }
    { // size limit (2026-11-30, improve/2026-11-30-pdf-target-prereg.md): the parts without a page in Node (tests/pdf-target.mjs),
      // then the page: a result said to be within the limit is within it (bytes), text the same, no request; a limit under
      // what the file needs without its pictures is said before and after, and the result is said to be over; a limit
      // the file already keeps gives it back byte for byte; a field typed in and emptied again gives the bytes of a run
      // without a limit; the help names the steps of src/compress-core.js
      const u = spawnSync(process.execPath, [path.join(__dirname, 'pdf-target.mjs')], { encoding: 'utf8' });
      assert.equal(u.status, 0, 'tests/pdf-target.mjs:\n' + u.stdout + u.stderr);
      const lim = (text, unit) => async (pg) => { await pg.fill('#cp-target', text); await pg.selectOption('#cp-target-unit', unit); };
      const photoIn = fs.readFileSync(path.join(FIX, 'cp-photo.pdf'));
      { // within: about a third of the file, typed with a decimal comma in KB
        const kb = Math.floor(photoIn.length * 0.3 / 100) / 10, bytes = Math.round(kb * 1000);
        const r = await runCp('cp-photo.pdf', null, { setup: lim(String(kb).replace('.', ','), 'KB') });
        assert.ok(r.buf.length <= bytes, `cp-photo limit ${kb} KB: ${r.buf.length} bytes`);
        const said = `within your limit of ${String(kb).replace('.', ',')} KB (${bytes.toLocaleString('en-US')} bytes). Pictures saved again: `;
        assert.ok(r.summary.includes(said) && /Pictures saved again: [12] of 2\. Step used: up to \d+ dpi, JPEG \d+; pairs tried: \d+\.$/.test(r.summary), r.summary);
        assert.ok(r.buf.length >= bytes * 0.5, `cp-photo limit ${kb} KB: at least half of the limit used (${r.buf.length})`);
        const i = await inspect(r.buf, 'cp-photo.pdf');
        assert.ok(i.textSame && i.objs === 2 && i.shown === 2, 'cp-photo limit: text and pages the same');
        assert.equal(await r.pg.$eval('#level', (e) => e.disabled), true, 'Compression off while a limit is typed');
        assert.equal(await r.pg.$eval('#level-hint', (e) => e.textContent), 'Not used while a size limit is typed: the limit decides the resolution and JPEG quality.', 'the setting hint says it is not used');
        out.push(`limit ${kb} KB: ${r.buf.length} bytes`); await r.ctx.close();
      }
      { // a typed unit wins over the select; a grey scan; text kept
        const r = await runCp('cp-scan.pdf', null, { setup: lim(' 0.2 mb ', 'KB') });
        assert.ok(r.buf.length <= 200000 && /within your limit of 0\.2 MB \(200,000 bytes\)/.test(r.summary), r.summary);
        assert.ok((await inspect(r.buf, 'cp-scan.pdf')).textSame, 'cp-scan limit: text the same'); await r.ctx.close();
      }
      { // a limit below the size without pictures: said, the original back unchanged (not every picture made blurry and
        // still over), never called within. cp-photo without its pictures is about 1.3 KB; cp-text has none at all
        for (const [f, l] of [['cp-photo.pdf', ['0.5', 'KB']], ['cp-text.pdf', ['1', 'KB']]]) {
          const r = await runCp(f, null, { setup: lim(...l) });
          assert.ok(r.buf.equals(fs.readFileSync(path.join(FIX, f))), f + ': the original back');
          assert.ok(r.status.includes(`Even with no pictures at all, ${f} would be about `) && r.status.includes('you get the original back unchanged'), r.status);
          assert.ok(r.summary.includes(`over your limit of ${l[0]} KB`) && !/within your limit/.test(r.summary + r.status), r.summary + ' / ' + r.status);
          assert.ok(r.name === f && /^Not changed\. Please note: /.test(r.status), 'original back under its own name, not called done: ' + r.name + ' / ' + r.status);
          await r.ctx.close();
        }
        out.push('limit under the size without pictures: said, original back');
      }
      { // already within: the original, byte for byte
        const r = await runCp('cp-photo.pdf', null, { setup: lim(String(Math.ceil(photoIn.length / 1000) + 1), 'KB') });
        assert.ok(r.buf.equals(photoIn) && /already within your limit/.test(r.status) && /, within your limit of \d+ KB \([\d,]+ bytes\); you get it back unchanged\.$/.test(r.summary), r.status + ' / ' + r.summary);
        assert.ok(r.name === 'cp-photo.pdf' && /^Not changed\. Please note: /.test(r.status), 'already within: own name, not called done: ' + r.name + ' / ' + r.status); await r.ctx.close();
      }
      { // typed and emptied: the run without a limit, the same bytes; Compression back on
        const a = await runCp('cp-photo.pdf'), b = await runCp('cp-photo.pdf', null, { setup: async (pg) => { await pg.fill('#cp-target', '2'); await pg.fill('#cp-target', ''); assert.equal(await pg.$eval('#level', (e) => e.disabled), false, 'Compression on again'); } });
        assert.ok(a.buf.equals(b.buf), 'emptied limit field: same bytes as without a limit');
        assert.equal(await a.pg.$eval('#level', (e) => e.getAttribute('aria-describedby')), 'level-hint');
        assert.ok((await b.pg.$eval('#level-hint', (e) => e.textContent)).startsWith('Balanced: pictures keep at most'), 'setting hint back');
        await a.ctx.close(); await b.ctx.close();
      }
      { // files that cannot be read are refused with the sentence of the run without a limit, also when they are small
        // enough for the limit (they came back as "already within your limit" before, review 2026-11-30)
        fs.writeFileSync(path.join(FIX, 'cp-lim-broken.pdf'), Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(23, 7)])); // 32 bytes
        fs.writeFileSync(path.join(FIX, 'cp-lim-text.pdf'), 'This is a text file with a .pdf name.\n');
        const msgOf = async (f, setup) => {
          const ctx = await browser.newContext(); const pg = await ctx.newPage();
          pg.on('pageerror', (e) => errors.push(`compress-pdf limit ${f}: ${e}`));
          await pg.goto(`${base}/en/compress-pdf/`, { waitUntil: 'networkidle' });
          await pg.setInputFiles('#file', [path.join(FIX, f)]); if (setup) await setup(pg);
          await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
          const r = await pg.$eval('#status', (e) => [e.className, e.textContent]); const links = await pg.$$eval('#output a.dl', (a) => a.length); await ctx.close(); return [...r, links];
        };
        for (const f of ['cp-zero.pdf', 'cp-lim-broken.pdf', 'enc.pdf', 'cp-lim-text.pdf']) {
          const [c0, m0] = await msgOf(f);
          assert.ok(/\berr\b/.test(c0) && /^The task did not finish\./.test(m0), `${f} without a limit: ${m0}`);
          for (const l of [['100', 'MB'], ['4', 'MB'], ['500', 'KB'], ['1', 'KB']]) {
            const [c, m, links] = await msgOf(f, lim(...l));
            assert.ok(/\berr\b/.test(c) && m === m0 && links === 0, `${f} at ${l.join(' ')}: ${m} (without a limit: ${m0})`);
          }
        }
        out.push('unreadable files (empty, 32 bytes, encrypted, text named .pdf) x 4 limits: refused as without a limit');
      }
      for (const bad of ['abc', '0', '-1', '4,5,6']) await toolErr('en', 'compress-pdf', ['cp-photo.pdf'], (pg) => pg.fill('#cp-target', bad), /^The task did not finish\. Did not compress cp-photo\.pdf: enter the size limit as a number above 0/);
      const help = (await import(path.join(ROOT, 'tools.mjs'))).UI.en.cpTargetHelp, steps = CORE.LIMIT_STEPS;
      assert.ok(help.includes(`from ${steps[0][0]} dpi, JPEG ${steps[0][1]} down to ${steps.at(-1)[0]} dpi, JPEG ${steps.at(-1)[1]} (up to ${CORE.LIMIT_TRIES} tries)`), 'help names the steps: ' + help);
      out.push('limit: under the floor said, already within unchanged, emptied field = no limit, bad input refused');
    }
    for (const [f, re] of [['enc.pdf', /^The task did not finish\. enc\.pdf is encrypted/], ['cp-zero.pdf', /^The task did not finish\. cp-zero\.pdf is empty \(0 bytes\)\.$/]]) await toolErr('en', 'compress-pdf', [f], null, re);
    results.push('compress-pdf: ' + out.join('; '));
  }

  // ---------- Organize PDF Pages (2026-11-28): previews, rotate / remove / reorder by mouse and by keyboard ----------

  // ---------- Crop & Rotate Image (2026-11-30) ----------
  // The engine in Node (tests/crop.mjs: development set of round 16 against libjpeg-turbo's jpegtran and the round's
  // judge), then the page on the same files: every crop typed into the number fields and every turn pressed on the
  // buttons gives the same bytes as the engine in Node (so the Node checks hold for the page), the line under the
  // preview shows the saved size, the grid and the dropped edge before saving, the EXIF thumbnail is gone, PNG keeps
  // its pixels, WebP is said to be encoded again, a 64-megapixel JPG finishes, damaged files stop with a sentence,
  // the selection works from the keyboard, axe 0 with a picture chosen, and the phone layout holds.
  async function cropChecks() {
    const { execFileSync, spawnSync } = require('child_process'); const os = require('os');
    const R16 = path.join(ROOT, '../improve/data/round16-lossless-crop'), DEV = path.join(R16, 'dev');
    const PY = process.platform === 'darwin' && /Apple/.test((os.cpus()[0] || {}).model || '') ? ['/usr/bin/arch', ['-arm64', 'python3']] : ['python3', []];
    const python = (args, opts = {}) => execFileSync(PY[0], [...PY[1], ...args], { encoding: 'utf8', ...opts });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-crop-e2e-'));
    const out = [];
    const node = spawnSync(process.execPath, [path.join(__dirname, 'crop.mjs')], { encoding: 'utf8', maxBuffer: 1 << 24 });
    assert.equal(node.status, 0, 'tests/crop.mjs:\n' + node.stdout.slice(-3000) + node.stderr.slice(-3000));
    out.push('engine in Node: ' + node.stdout.trim().split('\n').pop());
    const E = await import(path.join(ROOT, 'src/crop-engine.js'));
    const mod = await WebAssembly.compile(fs.readFileSync(path.join(ROOT, 'src/jpegtran/jpegtran.wasm')));
    const man = JSON.parse(fs.readFileSync(path.join(DEV, 'MANIFEST.json'), 'utf8'));
    const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`crop-image: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`crop-image: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(`${base}/en/crop-image/`, { waitUntil: 'networkidle' });
    const info = () => pg.$eval('#crop-info', (e) => e.textContent);
    const choose = async (file, W, H) => { await pg.setInputFiles('#file', file); await pg.waitForSelector(`#crop-info:has-text("No crop: the whole picture, ${W} × ${H} px.")`, { timeout: 30000 }); };
    const setNum = async (k, v) => { await pg.fill('#crop-' + k, String(v)); await pg.$eval('#crop-' + k, (e) => e.dispatchEvent(new Event('change', { bubbles: true }))); };
    // the result is read from its link (Chromium stops starting downloads by itself after about ten from one page)
    const linkBytes = async (page) => { const [name, b64] = await page.$eval('#output a.dl', async (a) => { const buf = new Uint8Array(await (await fetch(a.href)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000)); return [a.getAttribute('download'), btoa(s)]; }); const p = path.join(tmp, name); fs.writeFileSync(p, Buffer.from(b64, 'base64')); return p; };
    const save = async (timeout = 60000) => {
      await pg.click('#run');
      await pg.waitForSelector('#status.ok, #status.err', { timeout }); const st = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
      assert.ok(/\bok\b/.test(st), 'crop-image: ' + st); const p = await linkBytes(pg); return { p, st, buf: fs.readFileSync(p) };
    };
    const shownSize = (t) => { const m = /(?:will be|Saved size:) (\d+) × (\d+) px/.exec(t); return m && [+m[1], +m[2]]; };
    const jpgDim = (buf) => { let o = 2; while (o < buf.length) { const m = buf.readUInt16BE(o), l = buf.readUInt16BE(o + 2); if (m >= 0xffc0 && m <= 0xffc3) return [buf.readUInt16BE(o + 7), buf.readUInt16BE(o + 5)]; o += 2 + l; } };
    // crops by the number fields (L1-L4): same bytes as the engine in Node; the saved size is the one shown before
    let nCrop = 0, nGrid = 0, nHid = 0;
    for (const [name, m] of Object.entries(man.files)) {
      if (!name.endsWith('.jpg') || !m.crops) continue;
      const src = path.join(DEV, name); const b = new Uint8Array(fs.readFileSync(src));
      await choose(src, m.display_w, m.display_h);
      for (const c of m.crops) {
        for (const k of ['w', 'h', 'x', 'y']) await setNum(k, c[k]);
        const t = await info(); assert.ok(t.startsWith(`Selected: ${c.w} × ${c.h} px from ${c.x}, ${c.y}.`), `${name} ${JSON.stringify(c)}: ${t}`);
        const want = await E.cropJpeg(mod, b, { rect: c });
        assert.deepEqual(shownSize(t), [want.w, want.h], `${name} ${JSON.stringify(c)}: shown ${t}`);
        if (!c.aligned) { const g = /start on its (\d+) × (\d+) px block grid, so the saved picture will be (\d+) × (\d+) px from (\d+), (\d+): (\d+) px more on the left and (\d+) px more at the top/.exec(t); assert.ok(g && +g[5] === c.x - (c.x % +g[1]) && +g[6] === c.y - (c.y % +g[2]) && +g[7] === c.x % +g[1] && +g[8] === c.y % +g[2], `${name} unaligned: ${t}`); nGrid++; }
        // F4: the pixels left in the file's last blocks beyond the right and bottom edges are given in numbers
        const hd = want.plan.hidden, hc = want.plan.hiddenColour;
        assert.equal(/Hidden in the file/.test(t), [...hd, ...hc].some(Boolean), `${name} ${JSON.stringify(c)}: hidden note ${t}`);
        const colour = hc[0] > hd[0] || hc[1] > hd[1], colourText = `colour (at half size) of up to ${hc[0]} px beyond the right edge and ${hc[1]} px below the bottom edge`;
        if ([...hd, ...hc].some(Boolean)) { assert.ok(t.includes(`still hold ${hd[0]} px beyond the right edge and ${hd[1]} px below the bottom edge`) && t.includes(colourText) === colour, `${name}: hidden numbers ${t}`); nHid++; }
        const r = await save();
        // after saving, the same numbers in the same roles (live check 2026-11-30: the note gave only the larger one)
        if ([...hd, ...hc].some(Boolean)) { const body = await pg.$eval('.tool', (e) => e.innerText);
          assert.ok(body.includes(`still holds picture data up to ${hd[0]} px beyond the right edge and ${hd[1]} px below the bottom edge in its last blocks`) && body.includes(colourText) === colour, `${name}: hidden note after saving ${body}`); }
        assert.ok(r.buf.equals(Buffer.from(want.bytes)), `${name} ${JSON.stringify(c)}: page result differs from the engine in Node`);
        assert.deepEqual(jpgDim(r.buf), [want.w, want.h], `${name}: file size vs shown`);
        if (!c.aligned) assert.ok(/kept \d+ px more on the left and \d+ px more at the top/.test(r.st), r.st);
        nCrop++;
      }
    }
    out.push(`${nCrop} crops typed into the fields: page bytes = engine bytes, saved size = shown size, ${nGrid} grid moves shown with their numbers, ${nHid} hidden-pixel notes with the engine's numbers`);
    // a spot check against the reference outside the engine: two page results with libjpeg-turbo's jpegtran
    for (const [name, c, args] of [['c02-q75-420-orient6.jpg', man.files['c02-q75-420-orient6.jpg'].crops[4], ['-rotate', '90']], ['c01-q90-420.jpg', man.files['c01-q90-420.jpg'].crops[4], []]]) {
      await choose(path.join(DEV, name), man.files[name].display_w, man.files[name].display_h); for (const k of ['w', 'h', 'x', 'y']) await setNum(k, c[k]);
      const r = await save(); const ref = path.join(tmp, 'ref.jpg'); execFileSync('jpegtran', ['-copy', 'all', ...args, '-crop', `${c.w}x${c.h}+${c.x}+${c.y}`, '-outfile', ref, path.join(DEV, name)]); execFileSync('exiftool', ['-q', '-overwrite_original', '-IFD0:Orientation#=1', ref]);
      const j = JSON.parse(python([path.join(R16, 'scripts/judge_crop.py'), 'cmpref', ref, r.p])); assert.ok(j.diff_vs_ref_nosmooth && j.diff_vs_ref_nosmooth[0] === 0, `${name} page vs jpegtran: ${JSON.stringify(j)}`);
    }
    // turns and flips by the buttons (L1, L5): same bytes as the engine; the dropped edge is announced with its numbers
    const BTN = { rotRight: ['#rot-right'], rot180: ['#rot-right', '#rot-right'], rotLeft: ['#rot-left'], flipH: ['#flip-h'], flipV: ['#flip-v'] };
    let nTurn = 0; const drops = [];
    for (const name of ['c01-q90-420.jpg', 'c04-q95-422.jpg', 'c05-q85-gray.jpg', 'c06-q85-420-progressive.jpg', 'c07-q90-420-odd-size.jpg']) {
      const src = path.join(DEV, name); const b = new Uint8Array(fs.readFileSync(src)); const m = man.files[name];
      for (const [op, btns] of Object.entries(BTN)) {
        await choose(src, m.display_w, m.display_h); for (const x of btns) await pg.click(x);
        const want = await E.cropJpeg(mod, b, { op: E.OPS[op] }); const t = await info();
        assert.deepEqual(shownSize(t), [want.w, want.h], `${name} ${op}: ${t}`);
        if (want.plan.dropped[0] || want.plan.dropped[1]) { assert.ok(t.includes(`${want.plan.dropped[0]} px of the width and ${want.plan.dropped[1]} px of the height are dropped`), `${name} ${op}: ${t}`); drops.push(`${op} ${want.plan.dropped.join('/')}`); }
        const r = await save(); assert.ok(r.buf.equals(Buffer.from(want.bytes)), `${name} ${op}: page result differs from the engine`);
        nTurn++;
      }
    }
    out.push(`${nTurn} turns/flips by the buttons: page bytes = engine bytes; c07 dropped edge shown before saving (${drops.join(', ')})`);
    // "Keep only what is inside the selection"
    { const name = 'c01-q90-420.jpg', c = man.files[name].crops[4]; await choose(path.join(DEV, name), 1600, 1200); await pg.check('#crop-fit-shrink'); for (const k of ['w', 'h', 'x', 'y']) await setNum(k, c[k]);
      const want = await E.cropJpeg(mod, new Uint8Array(fs.readFileSync(path.join(DEV, name))), { rect: c, fit: 'shrink' }); const t = await info();
      const k = want.plan.cut; assert.ok(t.includes(`${k[0]} px on the left, ${k[1]} px at the top, ${k[2]} px on the right and ${k[3]} px at the bottom of your selection are left out`) && shownSize(t)[0] === want.w && !/Hidden in the file/.test(t), t);
      const r = await save(); assert.ok(r.buf.equals(Buffer.from(want.bytes)), 'shrink: page = engine'); await pg.check('#crop-fit-grow');
      out.push(`keep-inside: ${want.w} × ${want.h} from ${want.plan.x}, ${want.plan.y}, numbers shown`); }
    // aspect ratios on JPG (live check 2026-11-30: 1:1 on 1000 x 750 saved 763 x 750, on 800 x 600 with orientation 6
    // 600 x 604): the selection is put on the block grid so the saved picture has exactly the chosen ratio; where the
    // grid allows none, the line says "Not exactly" with the real size ("Not exactly the picture's shape" for Same as the
    // picture, not two large numbers). Saved files: the shown size, the engine's bytes.
    { const fx = path.join(tmp, 'r1000x750.jpg'), fx6 = path.join(tmp, 'r800x600-o6.jpg');
      python(['-c', 'import sys\nfrom PIL import Image\nim = Image.effect_noise((1000, 750), 40).convert("RGB")\nim.save(sys.argv[1], quality=90, subsampling=2)\nex = Image.Exif(); ex[0x0112] = 6\nim.resize((800, 600)).save(sys.argv[2], quality=90, subsampling=2, exif=ex)', fx, fx6]);
      let exact = 0, off = 0, saved = 0; const offs = [];
      for (const [file, W, H] of [[fx, 1000, 750], [fx6, 600, 800], [path.join(DEV, 'c07-q90-420-odd-size.jpg'), 1601, 1199], [path.join(DEV, 'c03-q90-444-orient8.jpg'), 1200, 1600]]) {
        const b = new Uint8Array(fs.readFileSync(file));
        for (const fitv of ['grow', 'shrink']) for (const turn of [null, 'rotRight']) {
          await choose(file, W, H); await pg.check('#crop-fit-' + fitv); if (turn) await pg.click('#rot-right');
          for (const q of ['1:1', '4:3', '3:4', '3:2', '16:9', '9:16', 'orig']) {
            await pg.selectOption('#crop-ratio', 'free'); await pg.selectOption('#crop-ratio', q);
            const t = await info(), s = shownSize(t), v = await pg.evaluate(() => ['x', 'y', 'w', 'h'].map((k) => +document.getElementById('crop-' + k).value));
            const [a, c] = q === 'orig' ? (turn ? [H, W] : [W, H]) : q.split(':').map(Number);
            const label = `${path.basename(file)} ${fitv} ${turn || 'no turn'} ${q}: ${t}`;
            if (s[0] * c === s[1] * a) { exact++; assert.ok(!/Not exactly/.test(t), label); }
            else { off++; offs.push(`${path.basename(file)} ${turn || ''} ${q} ${s.join('x')}`); assert.ok(new RegExp(`Not exactly ${q === 'orig' ? "the picture's shape" : '\\d+:\\d+'}: on this picture the JPG block grid leaves no selection of that shape, so the saved picture will be ${s[0]} × ${s[1]} px\\.`).test(t), label); }
            if (q === '1:1' || q === '16:9' || (q === 'orig' && s[0] * c !== s[1] * a)) {
              const r = await save(); const rect = { x: v[0], y: v[1], w: v[2], h: v[3] };
              const want = await E.cropJpeg(mod, b, { op: turn ? E.OPS.rotRight : undefined, rect: v[2] === (turn ? H : W) && v[3] === (turn ? W : H) ? null : rect, fit: fitv });
              assert.deepEqual([jpgDim(r.buf), r.buf.equals(Buffer.from(want.bytes))], [s, true], label + ' (saved)'); saved++;
            }
          }
          await pg.selectOption('#crop-ratio', 'free');
        }
      }
      await pg.check('#crop-fit-grow');
      // the two cases of the live check
      // (orientation 6: the 8 px partly filled block strip that turning upright drops leaves 592 px of width, so 592 x 592)
      for (const [file, W, H, want] of [[fx, 1000, 750, [750, 750]], [fx6, 600, 800, [592, 592]]]) { await choose(file, W, H); await pg.selectOption('#crop-ratio', '1:1'); assert.deepEqual(shownSize(await info()), want, path.basename(file) + ' 1:1: ' + await info()); await pg.selectOption('#crop-ratio', 'free'); }
      assert.ok(exact > 0 && off > 0, `ratio cases exact ${exact}, not exact ${off}`);
      out.push(`aspect ratios on JPG: ${exact} cases saved at exactly the ratio (1000 x 750 1:1 -> 750 x 750, 800 x 600 orientation 6 -> 592 x 592), ${off} without an exact grid size say "Not exactly" with the real size (${offs.join('; ')}); ${saved} saved: shown size, engine bytes`); }
    // EXIF thumbnail (L8)
    { await choose(path.join(DEV, 't01-thumb.jpg'), 1600, 1200); for (const [k, v] of [['w', 400], ['h', 300], ['x', 96], ['y', 64]]) await setNum(k, v);
      const r = await save(); assert.equal(execFileSync('exiftool', ['-b', '-ThumbnailImage', r.p]).length, 0, 't01: thumbnail left in the file'); assert.ok(/Left out of the new file: the EXIF thumbnail \(a small copy of the whole picture\)/.test(r.st), r.st);
      out.push('t01: no EXIF thumbnail in the result, named in the status line'); }
    // PNG every pixel, WebP encoded again (L9)
    { await choose(path.join(DEV, 'p01.png'), 1200, 900); for (const [k, v] of [['w', 501], ['h', 333], ['x', 7], ['y', 11]]) await setNum(k, v); await pg.click('#flip-h');
      const r = await save(); const v = python(['-c', 'import sys, numpy as np\nfrom PIL import Image\no = np.array(Image.open(sys.argv[1]))[:, ::-1]; r = np.array(Image.open(sys.argv[2])); x, y = 1200 - 7 - 501, 11\nprint(int((o[y:y+333, x:x+501].astype(int) - r).__abs__().max()) if o[y:y+333, x:x+501].shape == r.shape else "shape " + str(r.shape))', path.join(DEV, 'p01.png'), r.p]).trim();
      assert.equal(v, '0', 'p01 crop + flip: pixel difference ' + v);
      await choose(path.join(DEV, 'w01.webp'), 1200, 900); await pg.click('#rot-left'); const w = await save();
      assert.ok(/WebP pictures are encoded again/.test(w.st), w.st); const wd = python(['-c', 'import sys\nfrom PIL import Image\nprint(Image.open(sys.argv[1]).format, Image.open(sys.argv[1]).size)', w.p]).trim();
      assert.equal(wd, 'WEBP (900, 1200)', 'w01 turned: ' + wd);
      out.push('p01 crop + flip: pixel difference 0; w01 turned left: WebP 900 × 1200, "encoded again" note'); }
    // damaged and wrong files (L11): a sentence with the file name, no download
    for (const [f, re] of [['x01-truncated.jpg', /^The task did not finish\. x01-truncated\.jpg could not be read as a JPG: it may be damaged, end early/], ['x02-text-named.jpg', /^The task did not finish\. x02-text-named\.jpg is not a JPG, PNG or WebP picture\./]]) {
      await pg.setInputFiles('#file', path.join(DEV, f)); await pg.waitForTimeout(500); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      const msg = await pg.$eval('#status', (e) => e.textContent); assert.ok(re.test(msg), f + ': ' + msg); assert.equal(await pg.$$eval('#output a.dl', (a) => a.length), 0, f + ': a download was offered');
    }
    out.push('x01 (cut off), x02 (text named .jpg): sentence with the file name, nothing to download');
    // keyboard (L13): Tab to the selection, arrows move it by a block, Shift+arrows change its size, the numbers follow
    { await choose(path.join(DEV, 'c01-q90-420.jpg'), 1600, 1200); for (const [k, v] of [['w', 400], ['h', 300], ['x', 160], ['y', 160]]) await setNum(k, v);
      await pg.focus('#crop-box'); await pg.keyboard.press('ArrowRight'); await pg.keyboard.press('ArrowDown'); await pg.keyboard.press('Shift+ArrowLeft'); await pg.keyboard.press('Control+ArrowRight');
      const v = await pg.evaluate(() => ['x', 'y', 'w', 'h'].map((k) => +document.getElementById('crop-' + k).value));
      assert.deepEqual(v, [177, 176, 384, 300], 'keyboard: ' + v); assert.ok((await info()).startsWith('Selected: 384 × 300 px from 177, 176.'), await info());
      assert.ok(/1 px more on the left/.test(await info()), 'keyboard: grid note ' + await info());
      await pg.focus('#run'); await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 }); const p = await linkBytes(pg);
      assert.deepEqual(jpgDim(fs.readFileSync(p)), [385, 300], 'keyboard run');
      const axeSrc = fs.readFileSync(AXE, 'utf8'); await pg.evaluate(axeSrc);
      for (const scheme of ['light', 'dark']) { await pg.emulateMedia({ colorScheme: scheme });
        const a = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(a, [], `axe ${scheme} crop-image with a picture: ${a.join(' | ')}`); }
      out.push('keyboard: arrows move by the 16 px block, Shift+arrows resize, Ctrl+arrow by 1 px, numbers and grid note follow, Enter on Start saves; axe 0 with a picture (light, dark)'); }
    // Shift+arrows with a fixed aspect ratio (review 2026-11-30): on 1601 x 1199 with Same as the picture the only exact
    // whole-number size was the whole picture, so every smaller selection snapped back and the keys did nothing. Now the
    // selection shrinks with the shape rounded, and the line says "Close to the picture's shape but not exact" (a ratio of
    // two large numbers is not shown), and "Close to 16:9 but not exact" on PNG, where 16:9 at
    // 1188 px wide is 1188 x 668; the saved JPG has the size the line gives.
    { const nums = () => pg.evaluate(() => ['x', 'y', 'w', 'h'].map((k) => +document.getElementById('crop-' + k).value));
      await choose(path.join(DEV, 'c07-q90-420-odd-size.jpg'), 1601, 1199); await pg.selectOption('#crop-ratio', 'orig');
      await pg.focus('#crop-box'); await pg.keyboard.press('Shift+ArrowLeft');
      let v = await nums(), t = await info();
      assert.ok(v[2] < 1601 && v[3] < 1199 && Math.abs(v[2] / v[3] - 1601 / 1199) < 0.002, 'odd JPG, Same as the picture, Shift+Left: ' + v);
      assert.ok(/Close to the picture's shape but not exact: \d+ × \d+ px, rounded to whole pixels\./.test(t) && !/Not exactly|1601:1199/.test(t), t);
      const r = await save(); assert.deepEqual(jpgDim(r.buf), shownSize(t), 'odd JPG rounded shape saved: ' + t);
      await pg.selectOption('#crop-ratio', 'free');
      await choose(path.join(DEV, 'p01.png'), 1200, 900); await pg.selectOption('#crop-ratio', '16:9');
      await pg.focus('#crop-box'); await pg.keyboard.press('Shift+ArrowLeft'); v = await nums(); t = await info();
      assert.deepEqual([v[2], v[3]], [1188, 668], 'PNG 16:9 Shift+Left: ' + v); assert.ok(t.includes('Close to 16:9 but not exact: 1188 × 668 px, rounded to whole pixels.'), t);
      await pg.keyboard.press('Shift+ArrowRight'); t = await info(); assert.ok(!/Close to/.test(t), 'PNG back at 1200 x 675: ' + t);
      await pg.selectOption('#crop-ratio', 'free');
      out.push(`Shift+arrows with a fixed ratio: 1601 x 1199 Same as the picture shrinks (was stuck), "Close to the picture's shape but not exact" on JPG (no 1601:1199), "Close to 16:9 but not exact" on PNG (16:9 -> 1188 x 668)`); }
    { // a JPG whose orientation tag is against the TIFF rules (3 SHORTs at an offset outside its EXIF block): before
      // 2026-12-03 choosing it threw on the page and nothing was said; now the line says the tag could not be read and
      // Start saves the picture as stored, with the same note
      const src = fs.readFileSync(path.join(DEV, 'c01-q90-420.jpg'));
      const tf = Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 3, 0, 0, 0, 0x00, 0xff, 0xff, 0xff, 0, 0, 0, 0]);
      const exif = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tf]);
      const bad = path.join(tmp, 'bad-orientation.jpg');
      fs.writeFileSync(bad, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, (exif.length + 2) >> 8, exif.length + 2 & 255]), exif, src.subarray(2)]));
      const [W, H] = jpgDim(src);
      await choose(bad, W, H);
      assert.ok((await info()).includes('orientation tag could not be read (it is damaged), so the picture is shown and saved as stored'), 'bad orientation tag, said on choosing: ' + await info());
      const r = await save(); const all = r.st + ' ' + await pg.$eval('#output', (e) => e.textContent);
      assert.ok(all.includes('orientation tag could not be read'), 'bad orientation tag, said after saving: ' + all);
      assert.deepEqual(jpgDim(r.buf), [W, H], 'bad orientation tag: saved as stored');
      out.push(`a JPG whose orientation tag points outside its EXIF block: said on choosing and after saving, saved as stored (${W} x ${H})`);
    }
    await ctx.close();
    // the preview is not squeezed (review 2026-11-30: the stage was a third of the canvas, the lower handles cut off),
    // and dragging the lower-right handle changes the selection, at 1280 x 900 and 360 x 740
    for (const [w, h] of [[1280, 900], [360, 740]]) {
      const c4 = await browser.newContext({ viewport: { width: w, height: h }, ...(w < 400 ? { isMobile: true, hasTouch: true } : {}) }); const p4 = await c4.newPage();
      await p4.goto(`${base}/en/crop-image/`, { waitUntil: 'networkidle' }); await p4.setInputFiles('#file', path.join(DEV, 'c01-q90-420.jpg')); await p4.waitForSelector('#crop-info:has-text("whole picture")');
      const g = await p4.evaluate(() => { const st = document.querySelector('.crop-stage').getBoundingClientRect(), cv = document.querySelector('.crop-canvas').getBoundingClientRect(), se = document.querySelector('.crop-h.se').getBoundingClientRect(); return { stage: Math.round(st.height), canvas: Math.round(cv.height), seInside: se.bottom <= st.bottom + 0.5 && se.right <= st.right + 0.5, cw: cv.width }; });
      assert.ok(g.canvas > 100 && Math.abs(g.stage - g.canvas) <= 1 && g.seInside, `crop-image ${w} px: stage ${g.stage} vs canvas ${g.canvas}, handle inside ${g.seInside}`);
      const se = await p4.$eval('.crop-h.se', (e) => { e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
      await p4.mouse.move(se[0], se[1]); await p4.mouse.down(); await p4.mouse.move(se[0] - g.cw * 0.3, se[1] - g.canvas * 0.4, { steps: 5 }); await p4.mouse.up();
      const v = await p4.evaluate(() => ['x', 'y', 'w', 'h'].map((k) => +document.getElementById('crop-' + k).value));
      assert.ok(v[0] === 0 && v[1] === 0 && v[2] < 1600 * 0.8 && v[2] > 1600 * 0.6 && v[3] < 1200 * 0.7 && v[3] > 1200 * 0.5, `crop-image ${w} px: drag of the lower-right handle gave ${v}`);
      out.push(`${w} x ${h}: stage ${g.stage} px = canvas ${g.canvas} px, lower-right handle dragged to ${v[2]} x ${v[3]}`);
      await c4.close();
    }
    // At 360 x 800 with the picture's decoding held 700 ms (a big photo on a phone): the preview's box is on screen at its
    // own size once the header is read, the picture fills it without moving anything (layout shift), and no empty band is
    // left between the line under it and the number fields: what is left of the room kept from the choice is the last thing
    // in the box and ends at the Start band's top edge (2026-12-12: the room stood under the line and stayed as a band
    // under a picture wider than its shape: 319 px for a 1600 x 400 picture; src/tools/crop-image.js
    // keepRoom, fillRoom). Then two files refused (not a picture; a header saying 20000 x 20000) after a saved one: the
    // controls and the line under the preview go, the earlier download link goes with the choice, the reason is said.
    // And no choice's words are cut at 360 px (selects, labels, legends).
    { const c5 = await browser.newContext({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1, acceptDownloads: true }); const p5 = await c5.newPage();
      p5.on('pageerror', (e) => errors.push(`crop-image 360 band: ${e}`));
      await p5.addInitScript(() => {
        let open = true; window.__bmp = 0; addEventListener('change', (e) => { if (e.target.id === 'file') { open = false; setTimeout(() => { open = true; }, 700); } }, true);
        const cib = window.createImageBitmap; window.createImageBitmap = function (...a) { if (open) return cib.apply(this, a); window.__bmp++; return new Promise((ok, no) => setTimeout(() => cib.apply(this, a).then(ok, no), 700)); };
        window.__ls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__ls += e.value; }).observe({ type: 'layout-shift', buffered: true });
        // a file whose name starts slow- is read 600 ms late (slow-throw-: the read then fails), for a slower earlier choice
        window.__slow = 0; const sl = File.prototype.slice; File.prototype.slice = function (...a) { const b = sl.apply(this, a); if (this.name.startsWith('slow-')) b.__slow = this.name.startsWith('slow-throw-') ? 2 : 1; return b; };
        const ab = Blob.prototype.arrayBuffer; Blob.prototype.arrayBuffer = function () { if (!this.__slow) return ab.call(this); const t = this.__slow; return new Promise((ok, no) => setTimeout(() => { window.__slow++; if (t === 2) no(new Error('read failed (test)')); else ab.call(this).then(ok, no); }, 600)); };
      });
      await p5.goto(`${base}/en/crop-image/`, { waitUntil: 'networkidle' });
      const GEO = () => { const r = (s) => { const e = document.querySelector(s); return e && e.checkVisibility() ? e.getBoundingClientRect() : null; }, st = r('.crop-stage'), inf = r('#crop-info'), nums = r('.crop-nums'), room = r('.crop-room'), bar = r('.run-bar');
        const c = document.querySelector('.crop-canvas');
        return { stage: st && Math.round(st.height), drawn: window.__bmp > 0 && c.width > 1 && c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data[3] > 0, gap: inf && nums ? Math.round(nums.top - inf.bottom) : null, roomPastBar: room && bar ? Math.round(room.bottom - bar.top) : null, ls: window.__ls }; };
      const ls0 = (await WAIT.settled(p5, GEO)).ls;
      await p5.setInputFiles('#file', path.join(DEV, 'c01-q90-420.jpg'));
      await WAIT.until(p5, () => document.querySelector('.crop-stage').checkVisibility() && !document.querySelector('.crop').inert, 'crop-image 360: the preview box after the header', 5000);
      const mid = await WAIT.settled(p5, GEO);
      const DRAWN = () => { const c = document.querySelector('.crop-canvas'); return window.__bmp > 0 && c.width > 1 && c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data[3] > 0; };
      await WAIT.until(p5, DRAWN, 'crop-image 360: the held picture drawn', 10000).catch(() => {}); // (the assert below says what was seen)
      const end = await WAIT.settled(p5, GEO);
      assert.ok(mid.stage > 100 && !mid.drawn && mid.stage === end.stage && end.gap !== null && end.gap <= 9 && (end.roomPastBar === null || end.roomPastBar <= 1), `crop-image 360 x 800: the preview's box at its size before the picture is decoded, no empty band under the line, what is left of the room ends at the Start band: ${JSON.stringify({ mid, end })}`);
      assert.ok(end.drawn && end.ls - ls0 <= 0.01, `crop-image 360 x 800: the held picture drawn without a layout shift: ${JSON.stringify(end)}`);
      // no choice's words cut: each select as wide as its longest choice needs (a copy without the width limits), each label
      // and legend as wide as its words (the JPG block grid was a select whose longer choice needs 326 px, cut to 294)
      const cut = await p5.evaluate(() => { const o = document.querySelector('.options[data-tool="crop-image"]'), bad = [];
        for (const s of o.querySelectorAll('select')) { if (!s.checkVisibility()) continue; const c = s.cloneNode(true); c.removeAttribute('id'); c.style.cssText = 'position:absolute;left:0;top:0;max-width:none;min-width:0;width:auto;visibility:hidden'; o.append(c); const need = c.getBoundingClientRect().width; c.remove(); if (need > s.getBoundingClientRect().width + 0.5) bad.push(`select ${s.id} ${Math.round(s.getBoundingClientRect().width)} px for ${Math.round(need)}`); }
        for (const l of o.querySelectorAll('label, legend')) { if (!l.checkVisibility()) continue; if (l.scrollWidth > l.clientWidth + 1 || l.getBoundingClientRect().right > o.getBoundingClientRect().right + 0.5) bad.push(`${l.tagName.toLowerCase()} "${l.textContent.trim().slice(0, 30)}" ${l.scrollWidth} > ${l.clientWidth}`); }
        return [bad, o.querySelectorAll('input[name="crop-fit"]').length]; });
      assert.deepEqual(cut, [[], 2], 'crop-image 360 x 800: a choice\'s words cut, or the block grid without its two choices');
      await p5.tap('#run'); await p5.waitForSelector('#status.ok', { timeout: 30000 }); assert.equal(await p5.$$eval('#output a.dl', (a) => a.length), 1, 'crop-image 360: saved');
      const big = path.join(tmp, 'says-20000.jpg'); { const b = Buffer.from(fs.readFileSync(path.join(DEV, 'c01-q90-420.jpg'))); for (let i = 2; i < b.length;) { const m = b[i + 1], L = b.readUInt16BE(i + 2); if (m >= 0xc0 && m <= 0xc2) { b.writeUInt16BE(20000, i + 5); b.writeUInt16BE(20000, i + 7); break; } i += 2 + L; } fs.writeFileSync(big, b); }
      for (const [f, re] of [[path.join(DEV, 'x02-text-named.jpg'), /^x02-text-named\.jpg is not a JPG, PNG or WebP picture\./], [big, /^says-20000\.jpg says it is 20000 × 20000 pixels, more than the 100 million/]]) {
        await p5.setInputFiles('#file', f);
        const s = await WAIT.until(p5, () => { const st = document.getElementById('status'); return /\berr\b/.test(st.className) && document.querySelector('.crop').hidden && { crop: document.querySelector('.crop').checkVisibility(), info: document.getElementById('crop-info').checkVisibility(), links: document.querySelectorAll('#output a.dl').length, st: st.textContent }; }, `crop-image 360: ${path.basename(f)} refused`, 10000);
        assert.ok(!s.crop && !s.info && s.links === 0 && re.test(s.st), `crop-image 360, ${path.basename(f)} after a saved picture: nothing of the picture before (controls, preview, line, download), the reason said: ${JSON.stringify(s)}`);
      }
      // a slow earlier choice: a file refused (or whose read fails) 600 ms after the choice, and a good picture chosen right
      // after it: the earlier file's reason is not put on the good one, its controls stay, Start saves it (review
      // 2026-12-12: readHead wrote refused and the status line, and the choice's catch hid the controls, without asking
      // whether a later file had been chosen; Start then refused the good picture with the earlier file's reason)
      for (const [name, from] of [['slow-text.jpg', path.join(DEV, 'x02-text-named.jpg')], ['slow-throw-photo.jpg', path.join(DEV, 'c01-q90-420.jpg')]]) {
        const slow = path.join(tmp, name); fs.copyFileSync(from, slow);
        const n0 = await p5.evaluate(() => window.__slow);
        await p5.setInputFiles('#file', slow); await p5.setInputFiles('#file', path.join(DEV, 'c01-q90-420.jpg'));
        await WAIT.until(p5, (n) => window.__slow > n && document.querySelector('.crop').checkVisibility() && !document.querySelector('.crop').inert, `crop-image 360: ${name} read, the good picture in`, 10000, n0);
        const s = await WAIT.settled(p5, () => { const st = document.getElementById('status'); return { st: st.textContent, err: /\berr\b/.test(st.className), crop: document.querySelector('.crop').checkVisibility(), info: document.getElementById('crop-info').checkVisibility() }; });
        assert.ok(!s.err && s.crop && s.info && !/slow-/.test(s.st), `crop-image 360: ${name} chosen, then a good picture before its read ended: the good picture's controls and no reason of the earlier file: ${JSON.stringify(s)}`);
        await p5.tap('#run'); await WAIT.until(p5, () => /\b(ok|err)\b/.test(document.getElementById('status').className) && document.getElementById('status').className, `crop-image 360: Start after ${name}`, 30000);
        const st = await p5.$eval('#status', (e) => e.className + ' ' + e.textContent);
        assert.ok(/\bok\b/.test(st), `crop-image 360: Start on the good picture chosen after ${name}: ${st}`);
      }
      await c5.close();
      out.push(`360 x 800, the picture's decoding held 700 ms: the preview's box ${end.stage} px before the picture, the line and the number fields ${end.gap} px apart (no empty band), layout shift ${(end.ls - ls0).toFixed(4)}, no choice's words cut; a text file and a 20000 x 20000 header refused after a saved picture: no controls, the earlier download gone, the reason said; a slow refused file and a slow failed read, each followed by a good picture: the good one kept and saved`); }
    // after choosing a picture the turn buttons, the aspect ratio and the whole preview are on screen above the Start band
    // without scrolling by the user (live check 2026-11-30: the preview began at 743 px on a 360 x 740 phone); a drag
    // inside the whole-picture selection (the start) draws a new selection
    for (const [w, h] of [[1280, 800], [360, 740], [320, 640]]) {
      const c6 = await browser.newContext({ viewport: { width: w, height: h }, ...(w < 400 ? { isMobile: true, hasTouch: true } : {}) }); const p6 = await c6.newPage();
      await p6.goto(`${base}/en/crop-image/`, { waitUntil: 'networkidle' });
      for (const [file, W, H] of [['c01-q90-420.jpg', 1600, 1200], ['c03-q90-444-orient8.jpg', 1200, 1600]]) {
        await p6.evaluate(() => scrollTo(0, 0)); await p6.setInputFiles('#file', path.join(DEV, file)); await p6.waitForSelector(`#crop-info:has-text("whole picture, ${W} × ${H} px")`);
        const g = await p6.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), bar = r('.run-bar');
          return { turn: Math.round(r('.crop-turn').top), ratio: Math.round(r('#crop-ratio').bottom), stage: Math.round(r('.crop-stage').bottom), bar: Math.round(Math.min(innerHeight, bar.top)), focus: document.activeElement.id || document.activeElement.tagName }; });
        assert.ok(g.turn >= 0 && g.ratio <= g.bar && g.stage <= g.bar + 0.5, `crop-image ${w} x ${h} ${file}: not on screen after choosing ${JSON.stringify(g)}`);
        out.push(`${w} x ${h} ${file}: turn buttons at ${g.turn}, aspect ratio to ${g.ratio}, preview to ${g.stage} px, Start band from ${g.bar}`);
      }
      const cv = await p6.$eval('.crop-canvas', (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
      await p6.mouse.move(cv[0] + cv[2] * 0.25, cv[1] + cv[3] * 0.25); await p6.mouse.down(); await p6.mouse.move(cv[0] + cv[2] * 0.75, cv[1] + cv[3] * 0.5, { steps: 5 }); await p6.mouse.up();
      const v = await p6.evaluate(() => ['x', 'y', 'w', 'h'].map((k) => +document.getElementById('crop-' + k).value));
      assert.ok(Math.abs(v[0] - 300) < 30 && Math.abs(v[1] - 400) < 30 && Math.abs(v[2] - 600) < 30 && Math.abs(v[3] - 400) < 30, `crop-image ${w} px: a drag inside the whole picture gave ${v}`);
      await c6.close();
    }
    // a header that declares 16000 x 16000 is refused as soon as it is chosen, before any decoding
    { const big = Buffer.from(fs.readFileSync(path.join(DEV, 'x01-truncated.jpg'))); let o = 2; while (!(big[o + 1] >= 0xC0 && big[o + 1] <= 0xC2)) o += 2 + big.readUInt16BE(o + 2); big.writeUInt16BE(16000, o + 5); big.writeUInt16BE(16000, o + 7);
      const bp = path.join(tmp, 'huge-header.jpg'); fs.writeFileSync(bp, big);
      const c5 = await browser.newContext(); const p5 = await c5.newPage(); await p5.goto(`${base}/en/crop-image/`, { waitUntil: 'networkidle' });
      await p5.setInputFiles('#file', bp); await p5.waitForSelector('#status.err'); await p5.click('#run'); await p5.waitForSelector('#status.err');
      const msg = await p5.$eval('#status', (e) => e.textContent); assert.ok(/huge-header\.jpg says it is 16000 × 16000 pixels, more than the 100 million this tool handles\./.test(msg) && !(await p5.$$('#output a.dl')).length, 'huge header: ' + msg);
      await c5.close(); out.push('16000 x 16000 header: refused with its size, nothing decoded or saved'); }
    // phone: no sideways scroll, Start on screen and on top with a tall picture chosen (320 and 360 px)
    for (const [w, h] of [[360, 740], [320, 640]]) {
      const c2 = await browser.newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true }); const p2 = await c2.newPage();
      await p2.goto(`${base}/en/crop-image/`, { waitUntil: 'networkidle' }); await p2.setInputFiles('#file', path.join(DEV, 'c03-q90-444-orient8.jpg')); await p2.waitForSelector('#crop-info:has-text("whole picture")');
      const m = await p2.evaluate(() => { const r = document.getElementById('run').getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, run: r.top >= 0 && r.bottom <= innerHeight && e && e.id === 'run',
          small: [...document.querySelectorAll('.options label, .options select, .options input, .crop-turn button')].filter((x) => x.getClientRects().length && x.getBoundingClientRect().height < 43.5).map((x) => x.id || x.textContent.slice(0, 20)) }; });
      assert.deepEqual(m, { hscroll: 0, run: true, small: [] }, `crop-image ${w} px: ${JSON.stringify(m)}`);
      await c2.close();
    }
    out.push('320 and 360 px with a tall picture: no sideways scroll, Start on screen and not covered, controls >= 44 px');
    // 64 megapixels (L10): the tab does not die, the status shows work, the result is the engine's
    { const big = path.join(tmp, 'mp64.jpg'); const gen = path.join(tmp, 'gen'); fs.mkdirSync(gen);
      python([path.join(R16, 'scripts/mkextra.py'), '1', gen, big], { stdio: ['ignore', 'pipe', 'pipe'] });
      const hash = sha256(fs.readFileSync(big)); const lock = fs.readFileSync(path.join(R16, 'big-SHA256.txt'), 'utf8').includes(hash);
      const c3 = await browser.newContext({ acceptDownloads: true }); const p3 = await c3.newPage(); let crashed = false;
      p3.on('crash', () => { crashed = true; }); p3.on('pageerror', (e) => errors.push(`crop-image 64 MP: ${e}`));
      await p3.goto(`${base}/en/crop-image/`, { waitUntil: 'networkidle' });
      const t0 = Date.now(); await p3.setInputFiles('#file', big); await p3.waitForSelector('#crop-info:has-text("whole picture, 8000 × 8000 px")', { timeout: 120000 });
      for (const [k, v] of [['w', 5000], ['h', 3000], ['x', 1000], ['y', 2000]]) { await p3.fill('#crop-' + k, String(v)); await p3.$eval('#crop-' + k, (e) => e.dispatchEvent(new Event('change', { bubbles: true }))); }
      await p3.click('#rot-right');
      await p3.click('#run');
      const working = await p3.$eval('#status', (e) => e.textContent); await p3.waitForSelector('#status.ok, #status.err', { timeout: 300000 });
      const st = await p3.$eval('#status', (e) => e.className + ' ' + e.textContent); assert.ok(/\bok\b/.test(st) && !crashed, '64 MP: ' + st);
      const p = await linkBytes(p3); const ms = Date.now() - t0;
      const want = await E.cropJpeg(mod, new Uint8Array(fs.readFileSync(big)), { op: E.OPS.rotRight, rect: { x: 3000, y: 1000, w: 3000, h: 5000 } });
      assert.ok(fs.readFileSync(p).equals(Buffer.from(want.bytes)), '64 MP: page result = engine');
      await c3.close();
      out.push(`64 MP (8000 × 8000${lock ? ', same SHA-256 as the round-16 lock' : ', generated here (SHA-256 differs from the lock: other tool versions)'}): status "${working}" while working, done in ${(ms / 1000).toFixed(1)} s from choosing to saving, no crash, result = engine`); }
    { // the preview = the saved file, for Exif orientations 1 to 8 (2026-12-20: asked with imageOrientation 'none', Chromium
      // 128 and Chrome 143 still turned a JPEG by its Exif, and the page turned it once more, so a photo tagged 3 was
      // previewed upside down and a crop of its top-left corner saved the bottom-right one; Chrome 143 did the same to a
      // PNG by an eXIf chunk before its data, whose saved file keeps the stored pixels). A picture of four colour quarters:
      // the preview's corners are the corners of the picture as Pillow turns it (JPEG, ImageOps.exif_transpose) or as stored
      // (PNG: this page leaves a PNG's eXIf out and does not turn it), and the saved file's corners are the same
      const gen = path.join(tmp, 'orient'); fs.mkdirSync(gen);
      const want = JSON.parse(python(['-I', '-c', [
        'import sys, json', 'from PIL import Image, ImageOps', 'd = sys.argv[1]', 'im = Image.new("RGB", (300, 200)); px = im.load()',
        'for y in range(200):', '  for x in range(300): px[x, y] = [(255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 0)][(x >= 150) + 2 * (y >= 100)]',
        'lab = lambda p: "Y" if p[0] > 128 and p[1] > 128 else "R" if p[0] > 128 else "G" if p[1] > 128 else "B"',
        'corners = lambda i: "".join(lab(i.getpixel((int(i.size[0] * a), int(i.size[1] * b)))) for a, b in ((.1, .1), (.9, .1), (.1, .9), (.9, .9)))', 'out = {}',
        'for o in range(1, 9):', '  ex = Image.Exif(); ex[0x0112] = o', '  im.save(f"{d}/o{o}.jpg", quality=95, exif=ex.tobytes()); out[f"o{o}.jpg"] = corners(ImageOps.exif_transpose(Image.open(f"{d}/o{o}.jpg")))',
        '  if o in (3, 6): im.save(f"{d}/o{o}.png", exif=ex.tobytes()); out[f"o{o}.png"] = corners(im)', 'print(json.dumps(out))'].join('\n'), gen]));
      const savedCorners = (p) => python(['-I', '-c', 'import sys\nfrom PIL import Image\ni = Image.open(sys.argv[1]).convert("RGB")\nlab = lambda p: "Y" if p[0] > 128 and p[1] > 128 else "R" if p[0] > 128 else "G" if p[1] > 128 else "B"\nprint("".join(lab(i.getpixel((int(i.size[0] * a), int(i.size[1] * b)))) for a, b in ((.1, .1), (.9, .1), (.1, .9), (.9, .9))))', p]).trim();
      const co = await browser.newContext({ acceptDownloads: true }), po = await co.newPage(); // its own page (the one above is closed by now)
      po.on('pageerror', (e) => errors.push(`crop-image orientations: ${e}`));
      await po.goto(`${base}/en/crop-image/`, { waitUntil: 'networkidle' });
      const rows = [];
      for (const [name, corners] of Object.entries(want)) {
        await po.setInputFiles('#file', path.join(gen, name)); await po.waitForSelector('#crop-info:has-text("whole picture")', { timeout: 30000 });
        let pv = null;
        for (let t = 0; t < 300 && !pv; t++) { // the preview, once decoded (drawn after the header's numbers)
          pv = await po.evaluate(() => { const c = document.querySelector('.crop-canvas'), g = c.getContext('2d'), W = c.width, H = c.height; const d = g.getImageData(0, 0, W, H).data; if (!d.some((v, i) => i % 4 === 3 && v)) return null;
            const at = (x, y) => { const p = g.getImageData(Math.floor(x), Math.floor(y), 1, 1).data; return p[3] < 128 ? '.' : p[0] > 128 ? (p[1] > 128 ? 'Y' : 'R') : p[1] > 128 ? 'G' : 'B'; };
            return [W, H, at(W * 0.1, H * 0.1) + at(W * 0.9, H * 0.1) + at(W * 0.1, H * 0.9) + at(W * 0.9, H * 0.9)]; });
          if (!pv) await new Promise((r) => setTimeout(r, 50));
        }
        assert.ok(pv, `${name}: the preview was drawn`);
        await po.click('#run'); await po.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
        const st = await po.$eval('#status', (e) => e.className + ' ' + e.textContent); assert.ok(/\bok\b/.test(st), `${name}: ${st}`);
        const saved = savedCorners(await linkBytes(po));
        assert.deepEqual([pv[2], saved], [corners, corners], `${name}: preview corners ${pv[2]} (${pv[0]} × ${pv[1]}), saved ${saved}, want ${corners}`);
        rows.push(`${name} ${corners}`);
      }
      await co.close();
      out.push(`preview = saved file = Pillow, by the corners of a four-colour picture: ${rows.join(', ')}`);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    results.push('crop-image: ' + out.join('; '));
  }

  // Watermark PDF: the saved file has the words as text on the chosen pages (pdftotext), nothing else changed (pages,
  // /Rotate as stored, document information, no image added), refusals in words, the live note under the text field
  async function wmChecks() {
    const { execFileSync } = require('child_process'); const os = require('os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-wm-e2e-'));
    const pdfText = (buf, page) => { const f = path.join(tmp, 'x.pdf'); fs.writeFileSync(f, buf); return execFileSync('pdftotext', ['-layout', '-f', String(page), '-l', String(page), f, '-'], { encoding: 'utf8' }); };
    const imgs = (buf) => { const f = path.join(tmp, 'y.pdf'); fs.writeFileSync(f, buf); return execFileSync('pdfimages', ['-list', f], { encoding: 'utf8' }).trim().split('\n').length - 2; };
    const { PDFName: N, PDFDict: D } = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
    const facts = async (buf) => { const d = await PDFDocument.load(buf, { updateMetadata: false }); const ctx = d.context; const info = ctx.lookupMaybe(ctx.trailerInfo.Info, D);
      return { n: d.getPageCount(), rot: d.getPages().map((p) => String(p.node.get(N.of('Rotate')) ?? '-')).join(' '), size: d.getPages().map((p) => p.getWidth() + 'x' + p.getHeight()).join(' '), info: info ? info.entries().map(([k, v]) => `${k}=${ctx.lookup(v)}`).sort().join('|') : '' }; };
    const out = [];
    // defaults (CONFIDENTIAL, diagonal, every page) on three.pdf
    await tool('en', 'watermark-pdf', ['three.pdf'], null, async (b, st) => {
      const src = fs.readFileSync(path.join(FIX, 'three.pdf'));
      assert.deepEqual(b.map((x) => x.name), ['three-watermarked.pdf']);
      assert.deepEqual(await facts(b[0].buf), await facts(src), 'watermark: pages, /Rotate, sizes and document information unchanged');
      for (let p = 1; p <= 3; p++) { const t = pdfText(b[0].buf, p); assert.ok(/\bCONFIDENTIAL\b/.test(t) && new RegExp(`Three page ${p}`).test(t), `watermark page ${p}: text ${JSON.stringify(t)}`); }
      assert.equal(imgs(b[0].buf), imgs(src), 'watermark: no image added');
      assert.ok(b[0].buf.length - src.length <= 5120, `watermark: grew by ${b[0].buf.length - src.length} bytes`);
      assert.ok(!/notes/.test(st), st);
      out.push(`three.pdf +${b[0].buf.length - src.length} bytes, CONFIDENTIAL on 3/3 pages`);
    });
    // turned pages (90, -90, 45, 450 and 180 from the page tree), level, pages 2-4 only, red, 100 %, repeated
    await tool('en', 'watermark-pdf', ['rot.pdf'], async (pg) => { await pg.fill('#wm-text', 'DRAFT'); await pg.selectOption('#wm-angle', 'horizontal'); await pg.selectOption('#wm-layout', 'tile'); await pg.selectOption('#wm-color', 'red'); await pg.selectOption('#wm-opacity', '1'); await pg.fill('#ranges', '2-4'); }, async (b) => {
      const src = fs.readFileSync(path.join(FIX, 'rot.pdf'));
      assert.deepEqual(await facts(b[0].buf), await facts(src), 'watermark rot.pdf: /Rotate values kept as stored');
      const got = [1, 2, 3, 4, 5].map((p) => (pdfText(b[0].buf, p).match(/\bDRAFT\b/g) || []).length);
      assert.ok(got[0] === 0 && got[4] === 0 && got.slice(1, 4).every((x) => x > 1), 'watermark rot.pdf pages 2-4 only, repeated: ' + got);
      out.push(`rot.pdf pages 2-4 repeated: DRAFT copies per page ${got.join(',')}`);
    });
    await tool('en', 'watermark-pdf', ['signed.pdf'], null, async (b, st) => { assert.ok(/notes/.test(st) && /signed\.pdf has a digital signature/.test(st), st); out.push('signed.pdf: note about the signature'); });
    await toolErr('en', 'watermark-pdf', ['three.pdf'], (pg) => pg.fill('#wm-text', '비밀문서 DRAFT'), /^The task did not finish\. The watermark text has characters this tool cannot write as text yet: 비 밀 문 서\. Use Western European letters, digits and punctuation, then press Save PDF again\.$/);
    // white space of other kinds (em space, tab, U+2028, no-break space) is written as ordinary spaces, not called a broken file
    await tool('en', 'watermark-pdf', ['three.pdf'], (pg) => pg.fill('#wm-text', 'DRAFT\u2003COPY\tONE\u2028TWO\u00a0END'), async (b, st) => { const t = pdfText(b[0].buf, 1); assert.ok(/DRAFT COPY ONE TWO END/.test(t), 'white space as spaces: ' + JSON.stringify(t)); out.push('em space, tab, U+2028, no-break space written as spaces'); });
    // an invisible character the font cannot write is named by its code
    await toolErr('en', 'watermark-pdf', ['three.pdf'], (pg) => pg.fill('#wm-text', 'DR\u200bAFT'), /^The task did not finish\. The watermark text has characters this tool cannot write as text yet: U\+200B\. /);
    await toolErr('en', 'watermark-pdf', ['three.pdf'], (pg) => pg.fill('#wm-text', '   '), /^The task did not finish\. Type the watermark text, then press Save PDF\.$/);
    await toolErr('en', 'watermark-pdf', ['three.pdf'], (pg) => pg.fill('#ranges', '2-9'), /The page range "2-9" is outside this PDF, which has pages 1 to 3\./);
    { // the note under the text field names characters it cannot write while typing, in the error colour; axe 0 in that state
      const axeSrc = fs.readFileSync(AXE, 'utf8');
      for (const scheme of ['light', 'dark']) {
        const ctx = await browser.newContext({ colorScheme: scheme }); const pg = await ctx.newPage();
        pg.on('pageerror', (e) => errors.push(`watermark hint: ${e}`));
        await pg.goto(`${base}/en/watermark-pdf/`, { waitUntil: 'networkidle' });
        await pg.setInputFiles('#file', [path.join(FIX, 'three.pdf')]);
        await pg.fill('#wm-text', 'Тест DRAFT');
        await pg.waitForSelector('#wm-text-hint.warn', { timeout: 5000 });
        assert.equal(await pg.$eval('#wm-text-hint', (e) => e.textContent), 'These characters cannot be written as text yet: Т е с т. Use Western European letters, digits and punctuation instead.');
        assert.equal(await pg.getAttribute('#wm-text', 'aria-describedby'), 'wm-text-hint');
        await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${scheme} watermark-pdf with the character note: ${v.join(' | ')}`);
        await pg.fill('#wm-text', 'DRAFT');
        await pg.waitForSelector('#wm-text-hint:not(.warn)', { timeout: 5000 });
        await ctx.close();
      }
      out.push('character note while typing, axe 0 with it (light, dark)');
    }
    { // 320 and 360 px with a file chosen: no sideways scroll, every option at least 48 px tall, Save PDF on screen
      for (const [w, h] of [[360, 740], [320, 640]]) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true }); const pg = await ctx.newPage();
        await pg.goto(`${base}/en/watermark-pdf/`, { waitUntil: 'networkidle' });
        await pg.setInputFiles('#file', [path.join(FIX, 'three.pdf')]);
        const m = await WAIT.settled(pg, () => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
          small: [...document.querySelectorAll('.options label, .options select, .options input')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 47.5).map((e) => e.id || e.textContent.slice(0, 20)),
          run: (() => { const r = document.getElementById('run').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })() }), null, { minMs: 300 });
        assert.deepEqual(m, { hscroll: 0, small: [], run: true }, `watermark ${w} px: ${JSON.stringify(m)}`);
        await ctx.close();
      }
      out.push('320 and 360 px: no sideways scroll, options >= 48 px, Save PDF on screen after choosing');
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    results.push('watermark-pdf: ' + out.join('; '));
  }

  // Split Long PDF Page: the long page of long.pdf (3000 pt between an A4 and a US Letter page) becomes A4 pieces with
  // every line once and in order (pdftotext), the short pages stay; the preview shows the cut lines before saving and
  // follows the options; refusals in words; axe 0 with the preview; 360 and 320 px without sideways scroll
  async function lpChecks() {
    const { execFileSync } = require('child_process'); const os = require('os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-lp-e2e-'));
    const text = (buf) => { const f = path.join(tmp, 'x.pdf'); fs.writeFileSync(f, buf); return execFileSync('pdftotext', [f, '-'], { encoding: 'utf8' }); };
    const lines = (buf) => [...text(buf).matchAll(/Line (\d+) of the long page/g)].map((m) => +m[1]);
    const want = lines(fs.readFileSync(path.join(FIX, 'long.pdf')));
    const sizes = async (buf) => (await PDFDocument.load(buf)).getPages().map((p) => `${Math.round(p.getWidth())}x${Math.round(p.getHeight())}`);
    const out = [];
    // the results: the line on the pages, the download, then the rest as a list, no sentence of it on the status line too;
    // all the words in their order come back, to be compared whole (one paragraph of up to eight sentences until 2026-12-23)
    const resultWords = async (pg) => {
      const r = await pg.evaluate(() => ({ kids: [...document.querySelectorAll('#output > *')].map((e) => (e.matches('.dl-row') ? 'download' : e.className)), line: [...document.querySelectorAll('#output .lp-summary')].map((e) => e.textContent), list: [...document.querySelectorAll('#output > ul.lp-notes > li')].map((e) => e.textContent), marks: [...document.querySelectorAll('#output ul.lp-notes')].map((e) => getComputedStyle(e).listStyleType), status: document.getElementById('status').textContent }));
      assert.deepEqual(r.kids.slice(0, 3), ['lp-summary', 'download', ...(r.list.length ? ['lp-notes'] : [])], 'the line, the download, the list: ' + r.kids);
      assert.ok(r.line.length === 1 && /^(The( long)? page|\d+ (long )?pages) became [^.;]+; the new file has \d+ pages\.( (1 other page was|\d+ other pages were) kept as (it is|they are)\.)?$/.test(r.line[0]), 'the line says what became of the pages, no more: ' + r.line);
      assert.ok(r.marks.every((m) => m === 'disc') && !r.list.some((s) => r.status.includes(s)), 'a list with marks, nothing in it said on the status line too: ' + JSON.stringify([r.list, r.status]));
      return [...r.line, ...r.list].join(' ');
    };
    // a file with no page long enough: a plain line with the button Cut into a grid, no error; pressed, the grid with the
    // focus on Pieces across. before: where the words are before Save PDF is pressed, after: once it is
    const offer = (pg) => pg.evaluate(() => { const b = document.getElementById('lp-to-grid'), s = document.getElementById('status'), n = document.getElementById('lp-preview-note'); return { note: n.textContent, status: s.textContent, plain: !/\b(err|ok)\b/.test(s.className), button: b && b.getClientRects().length ? [b.textContent, b.closest('#lp-preview, #output').id] : null, links: document.querySelectorAll('#output a.dl').length }; });
    const NONE = 'No page here is long enough to cut by height. To cut each page into 2, 4 or more equal parts:';
    await tool('en', 'split-long-pdf-page', ['long.pdf'], async (pg) => {
      await pg.waitForSelector('#lp-preview figure', { timeout: 20000 });
      const f = await pg.$eval('#lp-preview figure', (e) => ({ kinds: e.dataset.kinds, cap: e.querySelector('figcaption').textContent, canvas: !!e.querySelector('.lp-scroll[role=region][tabindex="0"] canvas') }));
      assert.ok(f.kinds === 'bbb' && f.canvas && /^Page 2 \(210 × 1,058 mm\) becomes 4 pages, A4\. Cut lines, in mm from the top of that page: \d+, \d+, \d+\.$/.test(f.cap), 'preview: ' + JSON.stringify(f));
    }, async (b, st) => {
      assert.deepEqual(b.map((x) => x.name), ['long-a4.pdf']);
      assert.deepEqual(await sizes(b[0].buf), ['595x842', '595x842', '595x842', '595x842', '595x842', '612x792'], 'pieces are A4, the Letter page stays');
      assert.ok(want.length > 150 && JSON.stringify(lines(b[0].buf)) === JSON.stringify(want), 'every line once and in order');
      assert.ok(/\bok\b/.test(st) && !/\bnotes\b/.test(st), 'no warning on long.pdf: ' + st);
    });
    { // the line under the result
      const ctx = await browser.newContext(); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`split-long-pdf-page summary: ${e}`));
      await pg.goto(`${base}/en/split-long-pdf-page/`, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', [path.join(FIX, 'long.pdf')]);
      await pg.waitForSelector('#lp-preview figure', { timeout: 20000 });
      await pg.selectOption('#lp-size', 'letter');
      let cap = ''; for (let t = Date.now(); Date.now() - t < 10000 && !/US Letter/.test(cap); await pg.waitForTimeout(100)) cap = await pg.$eval('#lp-preview', (e) => e.textContent);
      assert.ok(/becomes 4 pages, US Letter\./.test(cap), 'preview follows the page size: ' + cap);
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      assert.equal(await resultWords(pg), 'The long page became 4 pages, US Letter; the new file has 6 pages. 2 other pages were kept as they are.');
      assert.equal(await pg.$eval('#output a.dl', (e) => e.getAttribute('download')), 'long-letter.pdf');
      await ctx.close();
      out.push('preview before saving, follows the page size; summary line');
    }
    await tool('en', 'split-long-pdf-page', ['long.pdf'], async (pg) => { await pg.selectOption('#lp-size', 'custom'); await pg.fill('#lp-height', '100'); }, async (b) => {
      assert.deepEqual(b.map((x) => x.name), ['long-split.pdf']);
      const s = await sizes(b[0].buf);
      assert.ok(s.length > 12 && s.every((x) => /^(595|612)x283$/.test(x)), 'custom 100 mm: ' + s);
      assert.ok(JSON.stringify(lines(b[0].buf)) === JSON.stringify(want), 'custom: every line once and in order');
    });
    out.push('A4, US Letter and 100 mm pieces');
    await toolErr('en', 'split-long-pdf-page', ['long.pdf'], async (pg) => { await pg.selectOption('#lp-size', 'custom'); await pg.fill('#lp-height', '20'); }, /^The task did not finish\. Type a page height in millimetres from 50 to 5000, then press Save PDF\.$/);
    { // nothing long enough: said with its button as soon as the file is chosen, then by Save PDF; both lead to the grid. The first file saved after it is not "Done again"
      const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true }); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`split-long-pdf-page nothing long: ${e}`));
      await pg.goto(`${base}/en/split-long-pdf-page/`, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', [path.join(FIX, 'three.pdf')]);
      await pg.waitForSelector('#lp-to-grid', { timeout: 20000 });
      const seen = await offer(pg); assert.deepEqual([seen.note, seen.button, seen.links], [NONE, ['Cut into a grid', 'lp-preview'], 0], 'said where the preview would be: ' + JSON.stringify(seen));
      assert.ok(!(await pg.$('#status.err')) && /^Files selected: 1$/.test(seen.status), 'no error: ' + JSON.stringify(seen));
      await pg.evaluate(fs.readFileSync(AXE, 'utf8'));
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe with the button: ${v.join(' | ')}`);
      const tall = () => pg.$eval('#lp-to-grid', (e) => e.getBoundingClientRect().height); assert.ok(await tall() >= 47.5, `the button is ${await tall()} px high at 360 px`);
      const chosen = () => pg.evaluate(() => [document.getElementById('lp-mode-grid').checked, document.activeElement.id, document.getElementById('status').textContent.includes('No page here'), document.querySelectorAll('#output > *').length, !!document.getElementById('lp-to-grid') && document.getElementById('lp-to-grid').getClientRects().length > 0]);
      await pg.click('#lp-to-grid'); assert.deepEqual(await chosen(), [true, 'lg-cols', false, 0, false], 'the button chooses the grid, the focus on Pieces across');
      await pg.waitForSelector('#lg-preview figure', { timeout: 20000 });
      await pg.check('#lp-mode-height'); await pg.waitForSelector('#lp-to-grid', { timeout: 20000 });
      await pg.click('#run'); const pressed = await offer(pg);
      assert.deepEqual([pressed.note, pressed.status, pressed.button, pressed.plain, pressed.links], ['', NONE, ['Cut into a grid', 'output'], true, 0], 'Save PDF: the same words and button, once, not as an error: ' + JSON.stringify(pressed));
      await pg.click('#lp-to-grid'); assert.deepEqual(await chosen(), [true, 'lg-cols', false, 0, false], 'the button under the status line does the same');
      await pg.waitForSelector('#lg-preview figure', { timeout: 20000 });
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      assert.ok(/^Done\./.test(await pg.$eval('#status', (e) => e.textContent)), 'the first file saved: ' + await pg.$eval('#status', (e) => e.textContent));
      // Save PDF pressed while the file is still being read: the words come from the run
      const p3 = await ctx.newPage(); p3.on('pageerror', (e) => errors.push(`split-long-pdf-page nothing long, pressed early: ${e}`));
      await p3.goto(`${base}/en/split-long-pdf-page/`, { waitUntil: 'networkidle' });
      await p3.evaluate(() => { const s = document.getElementById('status'); window.__said = []; new MutationObserver(() => __said.push(s.textContent)).observe(s, { childList: true, characterData: true, subtree: true });
        new MutationObserver((m, o) => { if (document.querySelector('.filelist > *')) { o.disconnect(); document.getElementById('run').click(); } }).observe(document.querySelector('.tool'), { childList: true, subtree: true }); });
      await p3.setInputFiles('#file', [path.join(FIX, 'three.pdf')]);
      await WAIT.until(p3, () => document.getElementById('status').textContent.startsWith('No page here') && !document.getElementById('output').classList.contains('in-run'), 'the words of a run started before the file was read', 20000);
      const early = await offer(p3); assert.deepEqual([early.note, early.button, early.plain, await p3.evaluate(() => __said.some((x) => x.startsWith('Working')))], ['', ['Cut into a grid', 'output'], true, true], 'pressed early: ' + JSON.stringify(early));
      await ctx.close();
      out.push('nothing long enough: said with the button Cut into a grid when the file is chosen and by Save PDF, not as an error');
    }
    await toolErr('en', 'split-long-pdf-page', ['corrupt.pdf'], null, /corrupt\.pdf could not be read as a PDF/);
    await toolErr('en', 'split-long-pdf-page', ['enc.pdf'], null, /^The task did not finish\. enc\.pdf is encrypted/);
    await tool('en', 'split-long-pdf-page', ['long-wide.pdf'], null, async (b) => { const s = await sizes(b[0].buf); assert.ok(s.length > 3 && s.slice(1, -1).every((x) => x === '595x842'), 'a 1,440 pt wide long page is split: ' + s); });
    await toolErr('en', 'split-long-pdf-page', ['long-wider.pdf'], null, /^The task did not finish\. Page 2 of long-wider\.pdf is 1,481\.7 mm wide, wider than the 1,411\.1 mm this tool can look through in a browser tab\. Nothing was saved\.$/);
    out.push('refusals: height, nothing to split, damaged, encrypted, a page too wide (by its width); a 1,440 pt wide page split');
    { // what the pieces do not get, or get whole, in words: a page of three with labels, tags, a picture, a link that is
      // too tall for a cut to miss, a note outside the crop box and a stored small picture (the engine's own
      // checks: tests/long-page-pieces.mjs); the frames and the named cut in the preview; the words of a page shown wide
      const { PDFName, PDFNumber, PDFString, StandardFonts } = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js')), N = (s) => PDFName.of(s);
      const make = async (turn) => {
        const d = await PDFDocument.create({ updateMetadata: false }), font = await d.embedFont(StandardFonts.Helvetica), c = d.context;
        const p = d.addPage([595.28, 2400]); for (let y = 2360, k = 1; y > 30; y -= 16) p.drawText(`Line ${k++}`, { x: 60, y, size: 11, font });
        p.setCropBox(20, 0, 555, 2400); if (turn) p.node.set(N('Rotate'), PDFNumber.of(turn));
        p.drawRectangle({ x: 300, y: 2000, width: 100, height: 100 });
        // a word in a soft mask, level with a line: it cannot be divided, and the page says so
        const G = c.register(c.flateStream('1 g BT /F 11 Tf 450 2104 Td (masked) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 595, 2400], Group: { S: 'Transparency', CS: 'DeviceGray' }, Resources: { Font: { F: font.ref } } }));
        p.node.setExtGState(N('Masked'), c.obj({ SMask: { S: 'Luminosity', G } })); p.node.addContentStream(c.register(c.flateStream('q /Masked gs 440 2098 80 16 re f Q')));
        const link = c.register(c.obj({ Type: 'Annot', Subtype: 'Link', Border: [0, 0, 0], Rect: [60, 300, 200, 1900], A: { S: 'URI', URI: PDFString.of('https://example.com/') } }));
        const note = c.register(c.obj({ Type: 'Annot', Subtype: 'Square', Rect: [2, 2200, 12, 2210], Contents: PDFString.of('outside') }));
        p.node.set(N('Annots'), c.obj([link, note])); p.node.set(N('Thumb'), c.register(c.flateStream(new Uint8Array(12), { Width: 2, Height: 2, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 })));
        d.addPage([595.28, 841.89]).drawText('After', { x: 60, y: 700, size: 11, font });
        d.catalog.set(N('PageLabels'), c.obj({ Nums: [0, { S: 'r', St: 4 }, 1, { S: 'D' }] })); d.catalog.set(N('StructTreeRoot'), c.register(c.obj({ Type: 'StructTreeRoot' })));
        return d.save();
      };
      const said = path.join(tmp, 'said.pdf'), wide = path.join(tmp, 'wide.pdf'); fs.writeFileSync(said, await make(0)); fs.writeFileSync(wide, await make(90));
      const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`split-long-pdf-page words: ${e}`));
      await pg.goto(`${base}/en/split-long-pdf-page/`, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', [said]); await pg.waitForSelector('#lp-preview figure', { timeout: 20000 });
      assert.equal(await pg.$eval('#lp-preview-note', (e) => e.textContent), 'Blue frames show links, notes and form fields.');
      assert.ok(/ Cuts through a link, a note or a form field: 1, 2\.$/.test(await pg.$eval('#lp-preview figcaption', (e) => e.textContent)), 'the cut through the link is named: ' + await pg.$eval('#lp-preview figcaption', (e) => e.textContent));
      const blue = await pg.$eval('#lp-preview canvas', (c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let k = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 90 && d[i + 1] > 60 && d[i + 1] < 150 && d[i + 2] > 170) k++; return k; });
      assert.ok(blue > 100, `the link's frame is drawn (${blue} blue pixels)`);
      // the whole page in view with both its cuts (until 2026-12-23 the second was below the edge of the box); five cuts of a
      // narrow page too; 14,000 points in A4 pages, too thin to show whole: the top, said so, with an arrow until its end
      const view = (on = pg) => on.$eval('#lp-preview .lp-scroll', (e) => { const c = e.querySelector('canvas'), r = c.getBoundingClientRect(), w = e.getBoundingClientRect(), d = c.getContext('2d').getImageData(3, 0, 1, c.height).data, reds = []; for (let y = 0, on = false; y < c.height; y++) { const q = d[y * 4] > 180 && d[y * 4 + 1] < 60 && d[y * 4 + 2] < 60; if (q && !on) reds.push(r.top + (y / c.height) * r.height); on = q; } const m = e.querySelector('.lp-more');
        return { cuts: JSON.parse(e.closest('figure').dataset.cuts).length, reds: reds.length, inBox: reds.filter((y) => y > w.top && y < w.bottom).length, scrolls: e.scrollHeight > e.clientHeight + 1, thick: (r.height / c.height) * d.filter((x, i) => i % 4 === 0 && x > 180 && d[i + 1] < 60).length / Math.max(1, reds.length), arrow: m ? getComputedStyle(m).visibility : 'none', says: /The preview shows the top of this page; scroll it to see the rest\./.test(e.closest('figure').textContent) }; });
      const v2 = await view(); assert.ok(v2.thick >= 1.4 && v2.thick <= 3, 'the lines keep their thickness: ' + JSON.stringify(v2)); delete v2.thick;
      assert.deepEqual(v2, { cuts: 2, reds: 2, inBox: 2, scrolls: false, arrow: 'none', says: false }, 'both cuts of a page of three in view');
      const narrow = path.join(tmp, 'narrow.pdf'), tall = path.join(tmp, 'tall.pdf');
      { const d = await PDFDocument.create(), font = await d.embedFont(StandardFonts.Helvetica), p = d.addPage([120, 2400]); for (let y = 2380; y > 20; y -= 16) p.drawText('line', { x: 30, y, size: 9, font }); fs.writeFileSync(narrow, await d.save()); }
      fs.writeFileSync(tall, require('./split-long-pdf-page-heavy.cjs').longPage(14000));
      const other = await ctx.newPage(); await other.goto(`${base}/en/split-long-pdf-page/`, { waitUntil: 'networkidle' });
      const viewOf = async (file, mm) => { if (mm) { await other.selectOption('#lp-size', 'custom'); await other.fill('#lp-height', String(mm)); } else await other.selectOption('#lp-size', 'a4'); await other.setInputFiles('#file', [file]); await other.waitForSelector('#lp-preview figure', { timeout: 30000 }); return view(other); };
      const v5 = await viewOf(narrow, 150); assert.deepEqual({ ...v5, thick: 0 }, { cuts: 5, reds: 5, inBox: 5, scrolls: false, thick: 0, arrow: 'none', says: false }, 'five cuts of a narrow page in view: ' + JSON.stringify(v5));
      const v16 = await viewOf(tall); assert.ok(v16.cuts > 10 && v16.inBox < v16.cuts, 'a page too long to show whole: ' + JSON.stringify(v16)); assert.deepEqual([v16.scrolls, v16.arrow, v16.says], [true, 'visible', true], 'the top of it, said so, with an arrow: ' + JSON.stringify(v16));
      await other.$eval('#lp-preview .lp-scroll', (e) => { e.scrollTop = e.scrollHeight; }); await WAIT.until(other, () => getComputedStyle(document.querySelector('.lp-more')).visibility === 'hidden', 'no arrow at the end', 5000);
      await other.close();
      const dl = pg.waitForEvent('download', { timeout: 30000 });
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      assert.equal(await resultWords(pg), 'The long page became 3 pages, A4; the new file has 4 pages. 1 other page was kept as it is. Each new page still holds all the pictures and drawings of the long page: what lies outside it is hidden, not removed. Some text could not be divided, because it is slanted across a cut or sits in a mask, a pattern or another part that new pages share: a new page may still hold text of the others, out of sight. 1 link, note or form field was outside the visible part of the page and stays hidden. Page labels were written again: the pieces of page 1 are “iv”, “iv-2” and so on, and pages that were not cut keep theirs. Screen-reader tags still point to the first piece of each cut page. Left out of the pieces: the small picture stored with the page.');
      const status = await pg.$eval('#status', (e) => e.textContent);
      assert.ok(status.includes('1 link, note or form field lies across a cut: it is on one new page only, and the page on the other side of the cut does not show the rest of it.'), 'the cut link on the status line: ' + status);
      const back = await PDFDocument.load(fs.readFileSync(await (await dl).path()), { updateMetadata: false });
      assert.deepEqual([back.getPageCount(), back.getPage(0).node.has(N('Thumb'))], [4, false], 'saved: four pages, no small picture of the whole page');
      await pg.setInputFiles('#file', [wide]);
      await WAIT.until(pg, () => /lying on its side/.test(document.getElementById('lp-preview-note').textContent), 'the words for a page shown wide', 20000);
      const WIDE = 'Shown lying on its side by its rotation setting, so it is wide, not tall, and kept as it is: page 1. ' + NONE;
      assert.equal(await pg.$eval('#lp-preview-note', (e) => e.textContent), WIDE);
      await pg.click('#run'); const sideways = await offer(pg);
      assert.deepEqual([sideways.status, sideways.button, sideways.plain], [WIDE, ['Cut into a grid', 'output'], true], 'a page shown wide, Save PDF: ' + JSON.stringify(sideways));
      await ctx.close();
      out.push('in words: a link across a cut (framed and named in the preview), a hidden note, text in a mask, page labels, tags, the small picture; a page shown wide');
    }
    { // the example on the page: the file of its list cut by the page itself, read back, gives the words of the list
      const { makeExample, exampleLines, exampleOnPage, NAME } = await import('./long-page-example.mjs');
      const { PDFName, PDFArray } = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js')), N = (s) => PDFName.of(s);
      const file = path.join(tmp, NAME), saved = path.join(tmp, 'trip-out.pdf'); fs.writeFileSync(file, await makeExample(await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'))));
      let cuts = null;
      await tool('en', 'split-long-pdf-page', [path.relative(FIX, file)], async (pg) => {
        await pg.waitForSelector('#lp-preview figure', { timeout: 20000 });
        cuts = (await pg.$eval('#lp-preview figcaption', (e) => e.textContent)).match(/Cut lines, in mm from the top of that page: ([\d, ]+)\./)[1].split(', ').map(Number);
      }, async (b) => {
        fs.writeFileSync(saved, b[0].buf);
        const doc = await PDFDocument.load(b[0].buf, { updateMetadata: false }), pages = doc.getPages();
        const held = JSON.parse(execFileSync('python3', ['-I', path.join(ROOT, 'research/split-long-pdf-page/pieces.py'), saved, '--find', 'x'], { encoding: 'utf8' }));
        const pdfjs = await import(path.join(ROOT, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')), d = await pdfjs.getDocument({ data: new Uint8Array(b[0].buf), verbosity: 0 }).promise, labels = await d.getPageLabels(); await d.destroy();
        const lines = pages.map((_, i) => [...execFileSync('pdftotext', ['-f', String(i + 1), '-l', String(i + 1), saved, '-'], { encoding: 'utf8' }).matchAll(/Line (\d+) of the trip/g)].map((m) => +m[1]));
        const mark = doc.catalog.lookup(N('Outlines')).lookup(N('First')).lookup(N('Dest'));
        assert.deepEqual(exampleOnPage(), exampleLines({ name: b[0].name, pages: pages.length, labels, lines, cuts, pictures: held.map((g) => g.pictures), bookmark: pages.findIndex((q) => q.ref === mark.get(0)) + 1,
          link: pages.findIndex((q) => { const a = q.node.lookup(N('Annots')); return a instanceof PDFArray && a.size() > 0; }) + 1 }), 'the example on the page is what the page makes of that file');
      });
      out.push('the example on the page made by the page itself');
    }
    { // both ways of cutting with the network cut after the page has loaded, and no request for a file (the sentence under
      // the tool, toolMeasuredLongPage); then a browser that cannot fetch the worker says so and takes the next file
      const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage(); const asked = [];
      pg.on('pageerror', (e) => errors.push(`split-long-pdf-page offline: ${e}`));
      await pg.goto(`${base}/en/split-long-pdf-page/`, { waitUntil: 'networkidle' });
      pg.on('request', (r) => { if (!/^(blob|data):/.test(r.url())) asked.push(r.url()); });
      await ctx.setOffline(true);
      for (const [mode, name] of [['#lp-mode-height', 'long-a4.pdf'], ['#lp-mode-grid', 'long-2x2.pdf']]) {
        await pg.check(mode); await pg.setInputFiles('#file', [path.join(FIX, 'long.pdf')]);
        await pg.waitForSelector(mode === '#lp-mode-grid' ? '#lg-preview figure' : '#lp-preview figure', { timeout: 20000 });
        const dl = pg.waitForEvent('download', { timeout: 30000 }); await pg.click('#run');
        assert.equal((await dl).suggestedFilename(), name, `offline: ${mode} saves`);
        await pg.waitForSelector('#status.ok', { timeout: 30000 });
      }
      assert.deepEqual(asked, [], 'no request while the file was cut, by height or into a grid');
      await ctx.close();
      const cx = await browser.newContext(); const p2 = await cx.newPage();
      await cx.route(/long-page-worker/, (r) => r.abort());
      await p2.goto(`${base}/en/split-long-pdf-page/`, { waitUntil: 'load' });
      await p2.setInputFiles('#file', [path.join(FIX, 'long.pdf')]);
      await WAIT.until(p2, () => /could not be loaded\. Check your internet connection/.test(document.getElementById('lp-preview-note').textContent), 'the words when the worker cannot be fetched', 30000);
      await cx.unroute(/long-page-worker/);
      await p2.setInputFiles('#file', [path.join(FIX, 'long.pdf')]);
      await p2.waitForSelector('#lp-preview figure', { timeout: 30000 });
      await cx.close();
      out.push('offline, no request: by height and into a grid; a worker that cannot be fetched said, the next file taken');
    }
    { // axe 0 with the preview, light and dark; 360 and 320 px: no sideways scroll, options >= 48 px (>= 40 px with a mouse
      // on a wide screen, the query of style.css read back from the page: 2026-12-15, operator "버튼 크기가 좀 너무 크고 좀
      // 올드"; 1280 px with a touch screen keeps 48 px)
      const axeSrc = fs.readFileSync(AXE, 'utf8');
      const MQ = '(hover: hover) and (pointer: fine) and (min-width: 768px) and (not (any-pointer: coarse))';
      for (const [scheme, w, h, mob, touch] of [['light', 1280, 800, false, false], ['dark', 1280, 800, false, false], ['light', 1280, 800, false, true], ['light', 360, 740, true, true], ['dark', 320, 640, true, true]]) {
        const ctx = await browser.newContext({ colorScheme: scheme, viewport: { width: w, height: h }, isMobile: mob, hasTouch: touch }); const pg = await ctx.newPage();
        pg.on('pageerror', (e) => errors.push(`split-long-pdf-page axe: ${e}`));
        await pg.goto(`${base}/en/split-long-pdf-page/`, { waitUntil: 'networkidle' });
        await pg.setInputFiles('#file', [path.join(FIX, 'long.pdf')]);
        await pg.waitForSelector('#lp-preview figure', { timeout: 20000 });
        await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${scheme} ${w} px split-long-pdf-page with the preview: ${v.join(' | ')}`);
        const m = await pg.evaluate((MQ) => { const fine = matchMedia(MQ).matches, lim = fine ? 39.5 : 47.5; return { hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, fine,
          sheetMq: [...new Set([...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r instanceof CSSMediaRule && /pointer: fine/.test(r.conditionText)).map((r) => r.conditionText))],
          small: [...document.querySelectorAll('.options label, .options select, .options input:not([type=checkbox])')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < lim).map((e) => `${e.id || e.textContent.slice(0, 20)} (want ${lim})`) }; }, MQ);
        const at = `split-long-pdf-page ${w} px${touch && !mob ? ' touch' : ''}`;
        assert.deepEqual(m.sheetMq, [MQ], `${at}: style.css has its mouse-and-wide-screen rules under the query tried here`);
        assert.equal(m.fine, w >= 768 && !touch, `${at}: the mouse-and-wide-screen query ${w >= 768 && !touch ? 'matches' : 'does not match'} (so both limits are tried)`);
        assert.deepEqual({ hscroll: m.hscroll, small: m.small }, { hscroll: 0, small: [] }, `${at}: ${JSON.stringify(m)}`);
        await ctx.close();
      }
      out.push('axe 0 with the preview (light, dark; 1280, 360, 320 px; 1280 px with touch), no sideways scroll, options >= 48 px (>= 40 px with a mouse at 1280 px)');
    }
    { // Cut into a grid (src/long-page.js, its last part; the engine's own checks: tests/pdf-grid.mjs): chosen with the arrow key at 360 px,
      // a page turned 90° and an ordinary page, the preview's cut lines and words, axe and no sideways scroll; 2 × 2 saved
      // and read back (the boxes the preview names are the boxes in the file, the turn kept); 3 × 2 on page 1 only;
      // 1 × 1 refused in words
      const { degrees, StandardFonts } = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
      const d = await PDFDocument.create({ updateMetadata: false });
      const font = await d.embedFont(StandardFonts.Helvetica);
      const p1 = d.addPage([400, 300]); p1.drawText('Turned page', { x: 30, y: 150, size: 30, font }); p1.setRotation(degrees(90));
      d.addPage([595.28, 841.89]).drawText('Second page', { x: 50, y: 700, size: 20, font });
      const gridFile = path.join(tmp, 'grid.pdf'); fs.writeFileSync(gridFile, await d.save());
      const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, acceptDownloads: true }); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`split-long-pdf-page grid: ${e}`));
      pg.on('console', (m) => { if (m.type() === 'error') errors.push(`split-long-pdf-page grid: ${m.text()}`); });
      // PDF.js held until the arrow key is pressed: the mode changes while the file is still being read, and the preview
      // must still come (it never came before the fix of 2026-12-12)
      let letGo; const gate = new Promise((ok) => { letGo = ok; }); let held = 0;
      await ctx.route(/\/vendor\/pdfjs\/pdf\.min(\.[0-9a-f]{10}\.h)?\.mjs(\?|$)/, async (r) => { held++; await gate; await r.continue(); });
      await pg.goto(`${base}/en/split-long-pdf-page/`, { waitUntil: 'load' });
      assert.ok(await pg.isChecked('#lp-mode-height') && !(await pg.isVisible('#lg-cols')), 'Cut by height is the first choice');
      await pg.setInputFiles('#file', [gridFile]);
      await WAIT.until(pg, () => /^Reading |^Finding /.test(document.getElementById('lp-preview-note').textContent), 'the file being read', 10000);
      await pg.focus('#lp-mode-height'); await pg.keyboard.press('ArrowDown');
      letGo();
      assert.ok(await pg.isChecked('#lp-mode-grid') && await pg.isVisible('#lg-cols') && !(await pg.isVisible('#lp-size')), 'the arrow key chooses Cut into a grid and shows its options');
      await pg.waitForSelector('#lg-preview figure', { timeout: 20000 });
      assert.ok(held > 0, 'PDF.js was held while the mode changed (the test would prove nothing)');
      const noteNow = () => pg.$eval('#lp-preview-note', (e) => e.textContent);
      await WAIT.until(pg, () => /^Save PDF cuts/.test(document.getElementById('lp-preview-note').textContent), 'the grid preview line', 10000);
      assert.equal(await noteNow(), 'Save PDF cuts 2 pages into 8 pages.');
      const figs = await pg.$$eval('#lg-preview figure', (fs) => fs.map((f) => ({ page: f.dataset.page, cells: JSON.parse(f.dataset.cells), cap: f.querySelector('figcaption').textContent, canvas: !!f.querySelector('.lp-scroll[role=region][tabindex="0"] canvas') })));
      assert.equal(figs.length, 2, 'both pages in the preview');
      assert.equal(figs[0].cap, 'Page 1 (105.8 × 141.1 mm) becomes 4 pieces of 52.9 × 70.6 mm, numbered left to right, then top to bottom. The page is shown turned 90° by its rotation setting: the pieces follow it as shown, and each keeps that turn.');
      assert.ok(figs[0].canvas, 'the page is drawn with its lines');
      // turned 90°, the shown top left is the page's own bottom left: piece 1 is x 0..200, y 0..150
      assert.deepEqual(figs[0].cells, [[0, 0, 200, 150], [0, 150, 200, 300], [200, 0, 400, 150], [200, 150, 400, 300]], 'pieces of the turned page in reading order');
      const axeSrc = fs.readFileSync(AXE, 'utf8');
      await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe 360 px split-long-pdf-page grid preview: ${v.join(' | ')}`);
      const m = await pg.evaluate(() => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
        small: [...document.querySelectorAll('.options label, .options select, .options input:not([type=checkbox])')].filter((e) => e.getClientRects().length && e.checkVisibility()).filter((e) => { const r = e.getBoundingClientRect(); return r.height < 47.5 || r.width < 47.5; }).map((e) => e.id || e.textContent.slice(0, 20)) })); // the How to cut round buttons too (48 px targets)
      assert.deepEqual(m, { hscroll: 0, small: [] }, `split-long-pdf-page grid 360 px: ${JSON.stringify(m)}`);
      const saveRun = async () => {
        const dl = pg.waitForEvent('download', { timeout: 30000 }).catch(() => null);
        await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
        const st = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
        assert.ok(/\bok\b/.test(st), 'grid run: ' + st);
        const got = await dl; const buf = got ? fs.readFileSync(await got.path()) : null;
        return { name: got && got.suggestedFilename(), buf, summary: await resultWords(pg), hscroll: await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth) };
      };
      const r1 = await saveRun();
      assert.equal(r1.name, 'grid-2x2.pdf');
      assert.equal(r1.summary, '2 pages became 8 pages, 2 across × 2 down; the new file has 8 pages. Each new page shows only its piece, but still holds all the text, pictures and drawings of the whole page: the rest is hidden, not removed.');
      assert.equal(r1.hscroll, 0, 'no sideways scroll with the result at 360 px');
      const back = await PDFDocument.load(r1.buf);
      const boxOf = (p) => { const b = p.getMediaBox(); return [b.x, b.y, b.x + b.width, b.y + b.height]; };
      assert.deepEqual(back.getPages().slice(0, 4).map(boxOf), figs[0].cells, 'the saved pieces are the boxes the preview named, in its order');
      assert.deepEqual(back.getPages().map((p) => p.getRotation().angle), [90, 90, 90, 90, 0, 0, 0, 0], 'the turn kept on the pieces of the turned page');
      assert.deepEqual(back.getPages().slice(4).map((p) => p.getSize()).map((s) => `${Math.round(s.width * 100) / 100}x${Math.round(s.height * 100) / 100}`), Array(4).fill('297.64x420.95'), 'A4 in 2 × 2: pieces of 297.64 × 420.95 pt');
      await pg.selectOption('#lg-cols', '3'); await pg.fill('#lg-pages', '1');
      await WAIT.until(pg, () => /1 page into 6/.test(document.getElementById('lp-preview-note').textContent), 'the grid preview line after 3 across, page 1', 10000);
      assert.equal(await noteNow(), 'Save PDF cuts 1 page into 6 pages.');
      const r2 = await saveRun();
      assert.equal(r2.name, 'grid-3x2.pdf');
      assert.equal(r2.summary, 'The page became 6 pages, 3 across × 2 down; the new file has 7 pages. 1 other page was kept as it is. Each new page shows only its piece, but still holds all the text, pictures and drawings of the whole page: the rest is hidden, not removed.');
      const back2 = await PDFDocument.load(r2.buf);
      // turned 90°: shown 300 wide and 400 tall; 3 across of 100, 2 down of 200: across runs along y, down along x
      assert.deepEqual(back2.getPages().slice(0, 6).map(boxOf), [[0, 0, 200, 100], [0, 100, 200, 200], [0, 200, 200, 300], [200, 0, 400, 100], [200, 100, 400, 200], [200, 200, 400, 300]], '3 across × 2 down of the turned page');
      // Stop, pressed as soon as its counted line is there (before the first page is cut): nothing saved, said in words,
      // and the next run saves
      await pg.selectOption('#lg-cols', '2'); await pg.fill('#lg-pages', '');
      await pg.evaluate(() => { new MutationObserver((ms, o) => { const b = document.getElementById('lg-stop'); if (b) { o.disconnect(); b.click(); } }).observe(document.body, { childList: true, subtree: true }); });
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      assert.equal(await pg.$eval('#status', (e) => e.textContent), 'Stopped before the file was finished, so nothing was saved. Press Save PDF to start again.');
      assert.equal(await pg.$$eval('#output a.dl', (a) => a.length), 0, 'no file after Stop');
      const r3 = await saveRun();
      assert.ok(r3.name === 'grid-2x2.pdf' && (await PDFDocument.load(r3.buf)).getPageCount() === 8, 'the run after Stop saves');
      // Overlap (mm): 10 mm on the turned page, the shared strips in the preview's words and boxes and in the saved file;
      // a value that is not a number and one wider than a piece refused in the sentence under the box (aria-invalid,
      // aria-describedby), the preview line left empty, Save PDF saying it on the status line; axe and 48 px at 360 px
      assert.equal(await pg.$eval('#lg-overlap', (e) => e.value), '0', 'Overlap starts at 0');
      const capNow = () => pg.$eval('#lg-preview figure figcaption', (e) => e.textContent);
      await pg.fill('#lg-overlap', '10');
      await WAIT.until(pg, () => { const f = document.querySelector('#lg-preview figure figcaption'); return !!f && /share 10 mm/.test(f.textContent); }, 'the preview with a 10 mm overlap', 10000);
      assert.equal(await capNow(), 'Page 1 (105.8 × 141.1 mm) becomes 4 pieces of 52.9 × 70.6 mm, numbered left to right, then top to bottom. Pieces next to each other share 10 mm, shaded, so the largest piece is 57.9 × 75.6 mm. The page is shown turned 90° by its rotation setting: the pieces follow it as shown, and each keeps that turn.');
      const r2c = (b) => b.map((v) => Math.round(v * 100) / 100);
      const ovCells = (await pg.$eval('#lg-preview figure', (f) => JSON.parse(f.dataset.cells))).map(r2c);
      // turned 90°: across runs along y (0..300), down along x (0..400); 10 mm = 28.35 pt, half on each shared side
      assert.deepEqual(ovCells, [[0, 0, 214.17, 164.17], [0, 135.83, 214.17, 300], [185.83, 0, 400, 164.17], [185.83, 135.83, 400, 300]], 'the turned page with a 10 mm overlap: each shared side moves 5 mm, the outer edges stay');
      const mo = await pg.evaluate(() => { const e = document.getElementById('lg-overlap'), l = e.closest('label'), r = e.getBoundingClientRect(), lr = l.getBoundingClientRect(); return { label: l.textContent.trim(), w: r.width, h: Math.min(r.height, lr.height), desc: e.getAttribute('aria-describedby'), hint: document.getElementById('lg-overlap-hint').textContent, hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth }; });
      assert.ok(mo.label === 'Overlap (mm)' && mo.h >= 47.5 && mo.w >= 47.5 && mo.desc === 'lg-overlap-hint' && /^How much two pieces next to each other share/.test(mo.hint) && mo.hscroll === 0, 'Overlap (mm): its label, 48 px at 360 px, its hint, no sideways scroll: ' + JSON.stringify(mo));
      const vo = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(vo, [], `axe 360 px split-long-pdf-page grid with an overlap: ${vo.join(' | ')}`);
      const r4 = await saveRun();
      const back4 = await PDFDocument.load(r4.buf);
      assert.deepEqual(back4.getPages().slice(0, 4).map(boxOf).map(r2c), ovCells, 'the saved pieces with the overlap are the boxes the preview named');
      assert.deepEqual(back4.getPages().slice(0, 4).map((p) => { const b = p.getCropBox(); return r2c([b.x, b.y, b.x + b.width, b.y + b.height]); }), ovCells, 'and so are their crop boxes');
      const refusal = async (typed, want) => {
        await pg.fill('#lg-overlap', typed);
        await WAIT.until(pg, () => !document.getElementById('lg-overlap-error').hidden, `the sentence under Overlap for ${typed}`, 10000);
        const st = await pg.evaluate(() => { const e = document.getElementById('lg-overlap'), er = document.getElementById('lg-overlap-error'); return { invalid: e.getAttribute('aria-invalid'), desc: e.getAttribute('aria-describedby'), text: er.textContent, next: er.previousElementSibling && er.previousElementSibling.id, note: document.getElementById('lp-preview-note').textContent, figs: document.querySelectorAll('#lg-preview figure').length }; });
        assert.deepEqual(st, { invalid: 'true', desc: 'lg-overlap-hint lg-overlap-error', text: want, next: 'lg-overlap-hint', note: '', figs: 0 }, `Overlap ${typed}: the sentence under the box`);
        const va = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(va, [], `axe 360 px with Overlap ${typed} refused: ${va.join(' | ')}`);
        await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
        assert.equal(await pg.$eval('#status', (e) => e.textContent), 'The task did not finish. ' + want, `Overlap ${typed}: Save PDF says it`);
      };
      await refusal('-3', 'Overlap takes a number of millimetres, 0 or more, such as 5 or 7.5.');
      await refusal('80', 'An overlap of 80 mm is as wide as a piece of page 1 or wider (each piece is 52.9 × 70.6 mm before the overlap). Choose a smaller overlap or fewer pieces. Nothing was saved.');
      await refusal('1,000', 'Overlap (mm): “1,000” could be read two ways. Write the number with no thousands separator and a point or a comma for decimals, such as 1000 or 7.5.');
      // a refusal does not stay on the box once it is hidden: Cut by height clears it, Cut into a grid says it again
      await pg.check('#lp-mode-height');
      assert.deepEqual(await pg.evaluate(() => ({ invalid: document.getElementById('lg-overlap').getAttribute('aria-invalid'), desc: document.getElementById('lg-overlap').getAttribute('aria-describedby'), err: document.getElementById('lg-overlap-error').hidden })), { invalid: null, desc: 'lg-overlap-hint', err: true }, 'Cut by height: no aria-invalid left on the hidden Overlap box');
      await pg.check('#lp-mode-grid');
      await WAIT.until(pg, () => document.getElementById('lg-overlap').getAttribute('aria-invalid') === 'true' && !document.getElementById('lg-overlap-error').hidden, 'Cut into a grid again: the refusal said again', 10000);
      // typing clears it at once (the preview says it again if it still holds)
      await pg.type('#lg-overlap', '0');
      assert.equal(await pg.$eval('#lg-overlap', (e) => e.getAttribute('aria-invalid')), null, 'a change to Overlap clears aria-invalid');
      await pg.fill('#lg-overlap', '0');
      await WAIT.until(pg, () => document.getElementById('lg-overlap-error').hidden && !document.getElementById('lg-overlap').hasAttribute('aria-invalid') && /^Save PDF cuts/.test(document.getElementById('lp-preview-note').textContent), 'Overlap 0 again: the sentence gone, the preview back', 10000);
      out.push('overlap: 10 mm in the preview (words, boxes) and the saved file (media and crop boxes), -3, 80 and 1,000 mm refused under the box and on Save PDF, the refusal cleared by Cut by height and by typing, axe 0 and 48 px at 360 px');
      await pg.selectOption('#lg-cols', '1'); await pg.selectOption('#lg-rows', '1');
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      assert.equal(await pg.$eval('#status', (e) => e.textContent), 'The task did not finish. 1 piece across and 1 piece down leaves each page whole, so there is nothing to cut. Choose 2 or more in Pieces across or Pieces down.');
      await ctx.close();
      out.push('grid: arrow key to Cut into a grid, preview of a turned page (boxes, words), axe 0 and no sideways scroll at 360 px, 2 × 2 and 3 × 2 saved and read back, Stop then a run that saves, 1 × 1 refused');
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    results.push('split-long-pdf-page: ' + out.join('; '));
  }

  // Merge PDF's file list (2026-11-30): a picture of each file's first page and its page count, drawn on this device
  // with PDF.js (fetched from this site when the first file is added) as rows come near the screen; rows dragged by
  // mouse anywhere but the buttons or by a finger on the picture, or moved with Up and Down (keyboard), the status line
  // saying the new place; the merged file's pages (read back with pdftotext) come in the order the list shows.
  async function mergeListChecks() {
    const AXE_SRC = fs.readFileSync(AXE, 'utf8');
    const ML = (k) => `ml-${String(k).padStart(2, '0')}.pdf`, pagesOf = (k) => 1 + (k % 3);
    const names = (pg) => pg.$$eval('#filelist .fname', (l) => l.map((e) => e.textContent.split(' · ')[0]));
    const metas = (pg) => pg.$$eval('#filelist .fmeta', (l) => l.map((e) => e.textContent));
    const status = (pg) => pg.$eval('#status', (e) => e.textContent);
    const settled = async (pg, ms = 20000) => { // every row has its page count or its reason (a poll: no unsafe-eval for waitForFunction)
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { if ((await metas(pg)).every((t) => t)) return Date.now() - t0; await pg.waitForTimeout(50); }
      throw new Error('merge list: rows without a page count after ' + ms + ' ms: ' + JSON.stringify(await metas(pg)));
    };
    const geometry = (pg) => pg.evaluate(() => ({ rows: [...document.querySelectorAll('#filelist li')].map((li) => { const r = li.getBoundingClientRect(); return [Math.round(r.top * 100), Math.round(r.height * 100)]; }), thumbs: [...document.querySelectorAll('#filelist .fthumb')].map((e) => `${e.offsetWidth}x${e.offsetHeight}`), run: Math.round(document.getElementById('run').getBoundingClientRect().top * 100) }));
    const textOrder = (buf) => { // the page labels of the merged file, page by page
      const f = path.join(require('os').tmpdir(), `ml-${process.pid}-${Date.now()}.pdf`); fs.writeFileSync(f, buf);
      try { return (require('child_process').execFileSync('pdftotext', ['-raw', f, '-'], { encoding: 'utf8' }).match(/ML\d\d page \d/g) || []); } finally { fs.rmSync(f, { force: true }); }
    };
    const want = (order) => order.flatMap((n) => { const k = Number(n.slice(3, 5)); return [...Array(pagesOf(k)).keys()].map((i) => `ML${n.slice(3, 5)} page ${i + 1}`); });
    const merged = async (pg) => {
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      const st = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent); assert.ok(/\bok\b/.test(st), 'merge list: ' + st);
      const b64 = await pg.$eval('#output a.dl', async (a) => { const u = new Uint8Array(await (await fetch(a.href)).arrayBuffer()); let s = ''; for (const v of u) s += String.fromCharCode(v); return btoa(s); });
      return Buffer.from(b64, 'base64');
    };
    const page = async (ctx) => {
      const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`merge list: ${e}`));
      pg.on('console', (m) => { if (m.type() === 'error') errors.push(`merge list: ${m.text()}`); });
      await pg.goto(`${base}/en/merge-pdf/`, { waitUntil: 'networkidle' });
      return pg;
    };
    const out = [];
    { // pictures and page counts; the PDF engine comes from this site when the first file is added, and nothing else
      // is fetched for the pictures; the rows keep their place while the pictures arrive
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const reqs = []; ctx.on('request', (r) => { if (/^https?:/.test(r.url())) reqs.push(r.url()); });
      const pg = await page(ctx);
      assert.ok(!reqs.some((u) => /pdfjs/.test(u)), 'merge list: PDF engine fetched before a file was added: ' + reqs.filter((u) => /pdfjs/.test(u)));
      const atLoad = reqs.length;
      await pg.setInputFiles('#file', [ML(1), ML(2), ML(3), 'enc.pdf', 'corrupt.pdf'].map((f) => path.join(FIX, f)));
      await pg.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const g0 = await geometry(pg), drawn0 = await pg.$$eval('#filelist .fthumb.drawn', (l) => l.length);
      const ms = await settled(pg);
      assert.deepEqual(await metas(pg), ['2 pages', '3 pages', '1 page', 'Encrypted: cannot be merged', 'No preview for this file'], 'merge list: page counts and reasons');
      assert.deepEqual(await pg.$$eval('#filelist .fthumb', (l) => l.map((e) => !!e.querySelector('canvas'))), [true, true, true, false, false], 'merge list: a picture for each readable file');
      assert.deepEqual(await pg.$$eval('#filelist .fthumb canvas', (l) => l.map((c) => Math.max(c.offsetWidth, c.offsetHeight))), [56, 56, 56], 'merge list: pictures 56 px on their longer side');
      const g1 = await geometry(pg);
      assert.ok(drawn0 === 0 && JSON.stringify(g0) === JSON.stringify(g1) && g1.thumbs.every((t) => t === '60x60'), `merge list: rows moved while the pictures arrived (${drawn0} drawn at first) ${JSON.stringify([g0, g1])}`);
      const engine = reqs.slice(atLoad);
      assert.ok(engine.length === 2 && engine.every((u) => u.startsWith(base + '/vendor/pdfjs/pdf')), 'merge list: requests for the pictures: ' + engine);
      await pg.setInputFiles('#file', [ML(4), ML(5)].map((f) => path.join(FIX, f)));
      await settled(pg); await pg.waitForTimeout(1500);
      await WAIT.until(pg, () => JSON.stringify([...document.querySelectorAll('#filelist .fthumb')].map((e) => !!e.querySelector('canvas'))) === '[true,true,true,false,false,true,true]', 'the pictures after adding more files', 30000).catch(() => {}); // (drawn a frame or more later on a busy machine; the assert below says what it is)
      // the rows already there keep their pictures when files are added (review R1: the list is drawn again then, and
      // its pictures were released for good); settled() reads the page counts only, so the canvases are counted here
      assert.deepEqual(await pg.$$eval('#filelist .fthumb', (l) => l.map((e) => !!e.querySelector('canvas'))), [true, true, true, false, false, true, true], 'merge list: pictures after adding more files');
      assert.equal(reqs.length, atLoad + 2, 'merge list: more files, more requests: ' + reqs.slice(atLoad + 2));
      assert.equal(await pg.$eval('#filelist .fmeta.warn', (e) => getComputedStyle(e).color === getComputedStyle(document.querySelector('#filelist .fmeta:not(.warn)')).color), false, 'merge list: the encrypted row stands out');
      await ctx.close();
      out.push(`pictures and page counts in ${ms} ms for 5 rows (encrypted and unreadable rows named), rows did not move, pictures kept when 2 files were added, PDF engine = ${engine.length} requests to this site on the first file, 0 after`);
    }
    { // a file of 32 MB or more: after its picture the PDF.js worker is ended (its memory is given back) and a new one
      // draws the next file; the engine module is not fetched again
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const reqs = []; ctx.on('request', (r) => { if (/^https?:/.test(r.url())) reqs.push(new URL(r.url()).pathname); });
      const pg = await page(ctx);
      const workers = []; pg.on('worker', (w) => { const x = { closed: false }; workers.push(x); w.on('close', () => { x.closed = true; }); });
      const atLoad = reqs.length;
      assert.ok(fs.statSync(path.join(FIX, 'ml-big.pdf')).size >= 32 << 20, 'ml-big.pdf is over the restart size');
      await pg.setInputFiles('#file', ['ml-big.pdf', ML(1)].map((f) => path.join(FIX, f)));
      await settled(pg, 30000); await pg.waitForTimeout(300);
      await WAIT.until(pg, () => document.querySelectorAll('#filelist .fthumb canvas').length === 2, 'both pictures drawn', 30000).catch(() => {});
      assert.deepEqual(await metas(pg), ['1 page', '2 pages'], 'merge list: big file and the one after it');
      assert.equal(await pg.$$eval('#filelist .fthumb canvas', (l) => l.length), 2, 'merge list: both pictures drawn');
      assert.ok(workers.length === 2 && workers[0].closed && !workers[1].closed, 'merge list: worker ended after the big file, a new one for the next: ' + JSON.stringify(workers));
      const after = reqs.slice(atLoad);
      assert.ok(after.filter((u) => /\/pdf\.min\./.test(u)).length === 1 && after.every((u) => /^\/vendor\/pdfjs\/pdf(\.worker)?\.min\.[0-9a-f]{10}\.h\.mjs$/.test(u)), 'merge list: requests with a worker restart: ' + after);
      await ctx.close();
      out.push(`file over 32 MB: worker ended after its picture and started again (${workers.length} workers, requests ${after.length}: engine once, worker script ${after.length - 1}x from this site)`);
    }
    { // mouse: drag rows (drop mark shown while dragging), the status line says where; the merged pages follow the list
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const pg = await page(ctx);
      await pg.setInputFiles('#file', [1, 2, 3, 4, 5].map((k) => path.join(FIX, ML(k))));
      await settled(pg);
      const drag = async (from, to, frac) => {
        const a = await pg.locator(`#filelist li:nth-child(${from}) .fname`).boundingBox(), b = await pg.locator(`#filelist li:nth-child(${to})`).boundingBox();
        await pg.mouse.move(a.x + 10, a.y + a.height / 2); await pg.mouse.down();
        await pg.mouse.move(b.x + 120, b.y + b.height * frac, { steps: 12 });
        const marks = await pg.$$eval('#filelist .drop-before, #filelist .drop-after', (l) => l.map((e) => e.className));
        await pg.mouse.up();
        return marks;
      };
      { // Esc while dragging: the row stays, no mark is left, and the release that follows does nothing
        const a = await pg.locator('#filelist li:nth-child(5) .fname').boundingBox(), b = await pg.locator('#filelist li:nth-child(2)').boundingBox();
        const st0 = await status(pg);
        await pg.mouse.move(a.x + 10, a.y + a.height / 2); await pg.mouse.down();
        await pg.mouse.move(b.x + 120, b.y + b.height * 0.2, { steps: 12 });
        await pg.keyboard.press('Escape');
        const left = await pg.$$eval('#filelist .drop-before, #filelist .drop-after, #filelist .dragging', (l) => l.length);
        await pg.mouse.up();
        assert.deepEqual([await names(pg), left, await status(pg)], [[1, 2, 3, 4, 5].map(ML), 0, st0], 'merge list: Esc cancels a drag');
      }
      assert.deepEqual(await drag(5, 2, 0.2), ['drop-before'], 'merge list: drop mark while dragging');
      assert.deepEqual(await names(pg), [ML(1), ML(5), ML(2), ML(3), ML(4)], 'merge list: row 5 dropped before row 2');
      assert.equal(await status(pg), `${ML(5)} moved to position 2 of 5.`);
      assert.deepEqual(await drag(1, 5, 0.8), ['drop-after'], 'merge list: drop mark below the last row');
      assert.equal(await pg.$eval('#filelist-touch', (e) => e.getClientRects().length), 0, 'merge list: the touch hint is not shown with a mouse');
      const order = await names(pg);
      assert.deepEqual(order, [ML(5), ML(2), ML(3), ML(4), ML(1)], 'merge list: row 1 dropped after the last row');
      assert.equal(await status(pg), `${ML(1)} moved to position 5 of 5.`);
      assert.deepEqual(await metas(pg), [5, 2, 3, 4, 1].map((k) => (pagesOf(k) === 1 ? '1 page' : `${pagesOf(k)} pages`)), 'merge list: counts move with their rows');
      // a plain click on a row (no drag) moves nothing; a click on Up after the drag still works
      await pg.click('#filelist li:nth-child(3) .fname'); assert.deepEqual(await names(pg), order, 'merge list: a click is not a drag');
      const t = textOrder(await merged(pg));
      assert.deepEqual(t, want(order), 'merge list: merged pages in the order of the list after dragging');
      await ctx.close();
      out.push(`mouse drag: Esc cancels, 2 moves, drop mark, status "moved to position", merged pages ${t.length} in list order (pdftotext)`);
    }
    { // keyboard only: Up and Down keep the focus on the moved file's button; the status says where it went
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const pg = await page(ctx);
      await pg.setInputFiles('#file', [1, 2, 3, 4].map((k) => path.join(FIX, ML(k))));
      await pg.getByRole('button', { name: `Down: ${ML(1)}` }).focus();
      await pg.keyboard.press('Enter'); await pg.keyboard.press('Enter');
      assert.equal(await pg.evaluate(() => document.activeElement.getAttribute('aria-label')), `Down: ${ML(1)}`, 'merge list: focus stays on the moved file');
      assert.equal(await status(pg), `${ML(1)} moved to position 3 of 4.`);
      assert.equal(await pg.$eval('#status', (e) => e.getAttribute('role')), 'status', 'merge list: the status line is announced');
      await pg.getByRole('button', { name: `Up: ${ML(4)}` }).focus(); for (let i = 0; i < 3; i++) await pg.keyboard.press('Space');
      const order = await names(pg);
      assert.deepEqual(order, [ML(4), ML(2), ML(3), ML(1)], 'merge list: keyboard order');
      assert.equal(await status(pg), `${ML(4)} moved to position 1 of 4.`);
      const t = textOrder(await merged(pg));
      assert.deepEqual(t, want(order), 'merge list: merged pages in the order of the list after keyboard moves');
      await ctx.close();
      out.push('keyboard: Down x2, Up x3 (Enter, Space), focus kept, status announced, merged pages in list order');
    }
    { // a finger: dragging a row by its picture moves it; a swipe on the name scrolls instead; then 20 files on a phone:
      // only rows near the screen get their picture until the list is scrolled, and nothing is wider than the screen
      const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      const pg = await page(ctx);
      const cdp = await ctx.newCDPSession(pg);
      const swipe = async (x0, y0, x1, y1) => {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
        for (let i = 1; i <= 10; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + ((x1 - x0) * i) / 10, y: y0 + ((y1 - y0) * i) / 10 }] }); await pg.waitForTimeout(16); }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await pg.waitForTimeout(100);
      };
      await pg.setInputFiles('#file', [1, 2, 3].map((k) => path.join(FIX, ML(k))));
      await settled(pg);
      assert.equal(await pg.$eval('#filelist-touch', (e) => e.getClientRects().length ? e.textContent : ''), 'On a touch screen, drag a file by its picture.', 'merge list: touch hint on a touch screen');
      await pg.evaluate(() => document.querySelector('#filelist').scrollIntoView({ block: 'center' }));
      const a = await pg.locator('#filelist li:nth-child(3) .fthumb').boundingBox(), b = await pg.locator('#filelist li:nth-child(1)').boundingBox();
      await swipe(a.x + 30, a.y + 30, a.x + 30, b.y + 6);
      assert.deepEqual(await names(pg), [ML(3), ML(1), ML(2)], 'merge list: finger drag by the picture');
      const n = await pg.locator('#filelist li:nth-child(2) .fname').boundingBox();
      await swipe(n.x + 20, n.y + n.height / 2, n.x + 20, n.y + n.height / 2 - 120);
      assert.deepEqual(await names(pg), [ML(3), ML(1), ML(2)], 'merge list: a swipe on the name does not move the row');
      const t = textOrder(await merged(pg));
      assert.deepEqual(t, want([ML(3), ML(1), ML(2)]), 'merge list: merged pages after the finger drag');
      await pg.close();
      const p2 = await page(ctx);
      await p2.setInputFiles('#file', [...Array(20).keys()].map((i) => path.join(FIX, ML(i + 1))));
      await p2.waitForTimeout(2500);
      // (the pictures near the screen are drawn one after another: on a busy machine not all in 2.5 s; waited for, then the same assert)
      await WAIT.until(p2, () => { const e = [...document.querySelectorAll('#filelist .fthumb')].map((x) => { const r = x.getBoundingClientRect(); return [x.classList.contains('drawn'), r.bottom > -400 && r.top < innerHeight + 400]; }); return e.some(([d]) => d) && e.some(([d]) => !d) && e.every(([d, near]) => d === near); }, 'the pictures near the screen drawn', 30000).catch(() => {});
      // (adding files scrolls Start, under the list, into view: the rows near it are drawn, the first ones wait)
      const early = await p2.$$eval('#filelist .fthumb', (l) => l.map((e) => { const r = e.getBoundingClientRect(); return [e.classList.contains('drawn'), r.bottom > -400 && r.top < innerHeight + 400]; }));
      assert.ok(early.some(([d]) => d) && early.some(([d]) => !d) && early.every(([d, near]) => d === near), 'merge list: 20 files, pictures only near the screen first (drawn, near): ' + JSON.stringify(early));
      await p2.evaluate(() => document.querySelector('#filelist li:first-child').scrollIntoView({ block: 'start' }));
      await settled(p2);
      const m = await p2.evaluate(() => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, drawn: document.querySelectorAll('#filelist .fthumb.drawn').length,
        cut: [...document.querySelectorAll('#filelist .fmeta')].filter((e) => e.scrollWidth > e.clientWidth).length,
        small: [...document.querySelectorAll('#filelist button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width < 44 || r.height < 44; }).length }));
      assert.deepEqual(m, { hscroll: 0, drawn: 20, cut: 0, small: 0 }, 'merge list at 360 px: ' + JSON.stringify(m));
      await ctx.close();
      out.push(`finger: drag by the picture moves, a swipe on the name does not; 20 files at 360 px: ${early.filter(([d]) => d).length} pictures before scrolling, 20 after, no sideways scroll, buttons >= 44 px`);
    }
    { // 320 px: the longest reason fits on its line
      const ctx = await browser.newContext({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });
      const pg = await page(ctx);
      await pg.setInputFiles('#file', [ML(1), 'enc.pdf', 'corrupt.pdf'].map((f) => path.join(FIX, f)));
      await settled(pg);
      const m = await pg.evaluate(() => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, cut: [...document.querySelectorAll('#filelist .fmeta')].filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent) }));
      assert.deepEqual(m, { hscroll: 0, cut: [] }, 'merge list at 320 px: ' + JSON.stringify(m));
      await ctx.close();
    }
    for (const [scheme, w] of [['light', 1280], ['dark', 1280], ['light', 360]]) { // axe with the list open, an encrypted row among them
      const ctx = await browser.newContext({ colorScheme: scheme, viewport: { width: w, height: 800 }, ...(w < 500 ? { isMobile: true, hasTouch: true } : {}) });
      const pg = await page(ctx);
      await pg.setInputFiles('#file', [ML(1), ML(2), 'enc.pdf'].map((f) => path.join(FIX, f)));
      await settled(pg);
      await pg.getByRole('button', { name: `Down: ${ML(1)}` }).click();
      await pg.evaluate(AXE_SRC);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${w} px merge-pdf with the list: ${v.join(' | ')}`);
      await ctx.close();
    }
    out.push('axe 0 with the list open (light, dark at 1280 px; light at 360 px)');
    results.push('merge-pdf list: ' + out.join('; '));
  }

  // ---------- Organize PDF Pages: previews, rotate / remove / reorder by mouse and by keyboard ----------
  async function orgChecks() {
    const AXE_SRC = fs.readFileSync(AXE, 'utf8');
    const read = async (buf) => { const d = await PDFDocument.load(buf); return { title: d.getTitle(), w: d.getPages().map((p) => Math.round(p.getWidth())), rot: d.getPages().map((p) => p.getRotation().angle) }; };
    const watched = new WeakSet(); // each context of these checks serves the watching pdf-lib wrapper too
    // (in the page) the cards whose ↻ and ✕ are less than 8 px apart, with the gap
    const actsApart = () => [...document.querySelectorAll('.pages > li')].map((li, i) => { const b = [...li.querySelectorAll('.pg-acts button')].map((x) => x.getBoundingClientRect()); return [i + 1, b.length === 2 ? Math.round((b[1].left - b[0].right) * 10) / 10 : -1]; }).filter(([, g]) => g < 7.5).map(([i, g]) => `card ${i}: ${g}`);
    const open = async (ctx, file, opts = {}) => {
      if (!watched.has(ctx)) { watched.add(ctx); await watchCopyPages(ctx); }
      const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`organize: ${e}`));
      if (!opts.offlineOk) pg.on('console', (m) => { if (m.type() === 'error') errors.push(`organize: ${m.text()}`); }); // offline: the browser logs the refused font fetch itself
      await pg.goto(`${base}/en/organize-pdf/`, { waitUntil: 'networkidle' }); await pg.waitForTimeout(opts.wait || 300);
      if (file) { await pg.setInputFiles('#file', [path.join(FIX, file)]); await pg.waitForSelector('.pages > li .pg-box.drawn', { timeout: 15000 }); }
      return pg;
    };
    const save = async (pg) => {
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      const st = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
      assert.ok(/\bok\b/.test(st), 'organize save: ' + st);
      const [name, b64] = await pg.$eval('#output a.dl', async (a) => { const u = new Uint8Array(await (await fetch(a.href)).arrayBuffer()); let s = ''; for (const v of u) s += String.fromCharCode(v); return [a.getAttribute('download'), btoa(s)]; });
      await copyPagesSeen(pg, 'organize-pdf', 'organize save');
      return { name, ...(await read(Buffer.from(b64, 'base64'))) };
    };
    const labels = (pg) => pg.$$eval('.pg-thumb', (l) => l.map((e) => e.getAttribute('aria-label')));
    const status = (pg) => pg.$eval('#status', (e) => e.textContent);
    const active = (pg) => pg.evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.id);
    const out = [];
    { // nothing changed: the same pages in the same order, title kept; no request from choosing the file to the saved result
      const ctx = await browser.newContext({ acceptDownloads: true });
      const pg = await open(ctx, null, { wait: 1500 });
      const reqs = []; ctx.on('request', (r) => { if (/^https?:/.test(r.url())) reqs.push(r.url()); });
      await pg.setInputFiles('#file', [path.join(FIX, 'sizes.pdf')]);
      await pg.waitForSelector('.pages > li:nth-child(6) .pg-box.drawn', { timeout: 15000 });
      assert.equal(await pg.$eval('#pages-info', (e) => e.textContent), 'sizes.pdf: 6 pages. Previews are drawn as they come into view.');
      assert.deepEqual(await labels(pg), [1, 2, 3, 4, 5, 6].map((i) => `Page ${i} of 6`));
      assert.equal(await pg.$eval('#run', (e) => e.textContent), 'Save PDF');
      const r = await save(pg);
      assert.deepEqual(r, { name: 'sizes-organized.pdf', title: 'Sizes test', w: [300, 310, 320, 330, 340, 350], rot: [0, 0, 0, 0, 0, 0] }, 'unchanged save');
      assert.deepEqual(reqs, [], 'requests while drawing previews and saving: ' + reqs);
      await ctx.close(); out.push('unchanged save = same 6 pages, title kept, 0 requests from pick to saved file');
    }
    { // mouse: card buttons rotate page 2 twice and remove page 1; page 6 is dragged in front of page 3
      const ctx = await browser.newContext({ acceptDownloads: true });
      const pg = await open(ctx, 'sizes.pdf');
      await pg.click('.pages > li:nth-child(2) [data-act=rotate]'); await pg.click('.pages > li:nth-child(2) [data-act=rotate]');
      assert.equal(await status(pg), 'Page 2 is now rotated 180°.');
      await pg.click('.pages > li:nth-child(1) [data-act=toggle]');
      assert.equal(await status(pg), 'Page 1 will be left out: 5 of 6 pages will be saved.');
      const src = await pg.locator('.pages > li:nth-child(6) .pg-thumb').boundingBox(), dst = await pg.locator('.pages > li:nth-child(3) .pg-thumb').boundingBox();
      await pg.mouse.move(src.x + src.width / 2, src.y + src.height / 2); await pg.mouse.down();
      await pg.mouse.move(dst.x + dst.width * 0.2, dst.y + dst.height / 2, { steps: 12 });
      assert.equal(await pg.$$eval('.drop-before', (l) => l.length), 1, 'drop mark shown while dragging');
      await pg.mouse.up();
      assert.equal(await status(pg), 'Page 6 moved to position 3 of 6.');
      assert.deepEqual(await labels(pg), ['Page 1 of 6, will be left out', 'Page 2 of 6, rotated 180°', 'Page 6 of 6, now at position 3', 'Page 3 of 6, now at position 4', 'Page 4 of 6, now at position 5', 'Page 5 of 6, now at position 6']);
      const r = await save(pg);
      assert.deepEqual([r.w, r.rot], [[310, 350, 320, 330, 340], [180, 0, 0, 0, 0]], 'mouse result');
      // the toolbar works on the chosen page as well: page 4 moved later with the button, turned left
      await pg.click('.pages > li:nth-child(5) .pg-thumb');
      await pg.click('.pg-bar [data-act=later]'); await pg.click('.pg-bar [data-act=left]');
      assert.equal(await status(pg), 'Page 4 is now rotated 270°.');
      assert.ok(await pg.$eval('#run', (e) => e.classList.contains('primary')), 'a change after saving makes Save PDF the main button again');
      assert.deepEqual(await pg.$$eval('#run, .pg-bar [data-act=save]', (l) => l.map((e) => e.textContent)), ['Save PDF', 'Save PDF'], 'a change after saving: label back to Save PDF');
      const r2 = await save(pg);
      assert.deepEqual([r2.w, r2.rot], [[310, 350, 320, 340, 330], [180, 0, 0, 0, 270]], 'toolbar result');
      await ctx.close(); out.push('mouse: rotate x2, remove, drag 6 before 3 -> widths ' + r.w.join('/') + ' rotations ' + r.rot.join('/') + '; toolbar Move later + Rotate left');
    }
    { // keyboard only: Tab reaches the chosen page, arrows move between pages, R / Shift+R rotate, Shift+arrow moves, Delete removes
      const ctx = await browser.newContext({ acceptDownloads: true });
      const pg = await open(ctx, 'sizes.pdf');
      await pg.focus('.pg-bar button:last-child'); await pg.keyboard.press('Tab'); // the last button of the row is Save PDF
      assert.equal(await active(pg), 'Page 1 of 6', 'Tab from the toolbar reaches the chosen page');
      assert.equal(await pg.$$eval('.pg-thumb[tabindex="0"]', (l) => l.length), 1, 'one page in the Tab order (roving)');
      await pg.keyboard.press('ArrowRight'); assert.equal(await active(pg), 'Page 2 of 6');
      assert.equal(await pg.$eval('.pages > li:nth-child(2) .pg-thumb', (e) => e.getAttribute('aria-current')), 'true');
      await pg.keyboard.press('r'); await pg.keyboard.press('r');
      assert.equal(await active(pg), 'Page 2 of 6, rotated 180°');
      await pg.keyboard.press('Shift+R'); await pg.keyboard.press('R'); // left then right again: 180
      await pg.keyboard.press('Home'); await pg.keyboard.press('Delete');
      assert.equal(await status(pg), 'Page 1 will be left out: 5 of 6 pages will be saved.');
      await pg.keyboard.press('End');
      for (let i = 0; i < 3; i++) await pg.keyboard.press('Shift+ArrowLeft');
      assert.equal(await active(pg), 'Page 6 of 6, now at position 3', 'focus stays on the moved page');
      assert.equal(await status(pg), 'Page 6 moved to position 3 of 6.');
      let reached = false;
      for (let i = 0; i < 4 && !reached; i++) { await pg.keyboard.press('Tab'); reached = (await active(pg)) === 'run'; }
      assert.ok(reached, 'Tab goes on from the grid to Save PDF');
      await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      const [b64] = await pg.$$eval('#output a.dl', async (as) => { const u = new Uint8Array(await (await fetch(as[0].href)).arrayBuffer()); let s = ''; for (const v of u) s += String.fromCharCode(v); return [btoa(s)]; });
      const r = await read(Buffer.from(b64, 'base64'));
      assert.deepEqual([r.w, r.rot], [[310, 350, 320, 330, 340], [180, 0, 0, 0, 0]], 'keyboard gives the same result as the mouse');
      await ctx.close(); out.push('keyboard: same result as the mouse (Tab, arrows, R, Shift+R, Delete, Shift+Left, Enter on Save PDF)');
    }
    { // the page's own /Rotate: kept as it is when untouched, and the turn is added to it (read the way PDF.js reads it)
      const ctx = await browser.newContext({ acceptDownloads: true });
      const pg = await open(ctx, 'rot.pdf');
      const r0 = await save(pg);
      assert.deepEqual(r0.rot, [90, -90, 45, 450, 180], 'untouched pages keep their /Rotate (also the inherited one)');
      for (let i = 1; i <= 5; i++) await pg.click(`.pages > li:nth-child(${i}) [data-act=rotate]`);
      const r1 = await save(pg);
      assert.deepEqual(r1.rot, [180, 0, 90, 180, 270], 'turn added to the own rotation: 90, -90, 45 (shown as 0), 450, inherited 180');
      await ctx.close(); out.push('own /Rotate kept ' + r0.rot.join('/') + ', +90 -> ' + r1.rot.join('/'));
    }
    { // a long PDF: a note, previews only near the screen, far ones given back; saving keeps every page
      const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 800 } });
      const pg = await open(ctx, 'many.pdf');
      await pg.waitForTimeout(800); // (time for more previews to be drawn than the screen needs, if the page drew them all)
      await WAIT.until(pg, () => !document.getElementById('pages-big').hidden, 'the many-pages note', 15000).catch(() => {}); // the assert below
      assert.equal(await pg.$eval('#pages-big', (e) => (e.hidden ? '' : e.textContent.slice(0, 27))), 'This PDF has 520 pages. The');
      const first = await pg.$$eval('.pg-box.drawn', (l) => l.length);
      assert.ok(first > 0 && first < 80, 'previews drawn at first: ' + first);
      for (let y = 0; y < 6; y++) { await pg.evaluate(() => scrollBy(0, innerHeight * 4)); await pg.waitForTimeout(150); }
      await pg.evaluate(() => document.querySelector('.pages > li:last-child').scrollIntoView({ block: 'end' }));
      // wait for the condition (the last card drawn), not a fixed time: a slow CPU only makes it later. The site CSP has
      // no unsafe-eval, so waitForFunction cannot run there; poll with evaluate. Upper bound 30 s; the wait goes in the log.
      const t0 = Date.now(); let lastMs = -1;
      while (Date.now() - t0 < 30000) {
        if (await pg.evaluate(() => document.querySelector('.pages > li:last-child .pg-box').classList.contains('drawn'))) { lastMs = Date.now() - t0; break; }
        await pg.waitForTimeout(50);
      }
      const end = await pg.evaluate(() => ({ drawn: document.querySelectorAll('.pg-box.drawn').length, canvases: document.querySelectorAll('.pages canvas').length, firstDrawn: document.querySelector('.pages > li .pg-box').classList.contains('drawn'), lastDrawn: document.querySelector('.pages > li:last-child .pg-box').classList.contains('drawn') }));
      assert.ok(end.lastDrawn && !end.firstDrawn && end.canvases < 150 && end.canvases === end.drawn, 'lazy previews: ' + JSON.stringify({ ...end, waitedMs: Date.now() - t0 }));
      const r = await save(pg);
      assert.equal(r.w.length, 520);
      await ctx.close(); out.push(`520 pages: ${first} previews at first, ${end.canvases} canvases after scrolling to the end (first ones released), last card drawn after ${lastMs} ms, 520 pages saved`);
    }
    { // files it cannot open: a sentence at once, the grid stays hidden, and Save PDF gives the same sentence
      const ctx = await browser.newContext();
      const want = { 'corrupt.pdf': 'corrupt.pdf could not be read as a PDF. It may be damaged or cut off, or it may not be a PDF despite its name.', 'half.pdf': 'half.pdf could not be read as a PDF. It may be damaged or cut off, or it may not be a PDF despite its name.', 'nopages.pdf': 'nopages.pdf has no pages, so there is nothing to take from it.', 'enc.pdf': /^enc\.pdf is encrypted \(it has a password/ };
      for (const [f, w] of Object.entries(want)) {
        const pg = await open(ctx, null);
        await pg.setInputFiles('#file', [path.join(FIX, f)]);
        let msg = '';
        for (let i = 0; i < 60 && !/\.pdf (could|has|is)/.test(msg); i++) { await pg.waitForTimeout(100); msg = await pg.$eval('#pages-info', (e) => e.textContent); }
        if (w instanceof RegExp) assert.ok(w.test(msg), f + ': ' + msg); else assert.equal(msg, w, f);
        assert.ok(!RAW.test(msg), f + ': raw text ' + msg);
        assert.equal(await pg.$eval('.organizer', (e) => e.hidden), true, f + ': no grid');
        await pg.close();
      }
      await ctx.close(); out.push('pick-time sentences: corrupt, cut off, no pages, encrypted');
    }
    { // every page left out: a sentence instead of an empty PDF
      const ctx = await browser.newContext();
      const pg = await open(ctx, 'three.pdf');
      for (let i = 1; i <= 3; i++) await pg.click(`.pages > li:nth-child(${i}) [data-act=toggle]`);
      await pg.click('#run'); await pg.waitForSelector('#status.err', { timeout: 30000 });
      assert.equal(await status(pg), 'The task did not finish. Every page is marked to be left out, so there is nothing to save. Press Keep page on at least one page.');
      await ctx.close();
    }
    for (const scheme of ['light', 'dark']) { // axe with the grid open: a turned page, a left-out page, a moved page
      const ctx = await browser.newContext({ colorScheme: scheme });
      const pg = await open(ctx, 'sizes.pdf');
      await pg.click('.pages > li:nth-child(2) [data-act=rotate]'); await pg.click('.pages > li:nth-child(3) [data-act=toggle]'); await pg.click('.pages > li:nth-child(4) .pg-thumb'); await pg.click('.pg-bar [data-act=earlier]');
      await pg.evaluate(AXE_SRC); // evaluated through the test driver: an added <script> would be refused by the page's CSP (and logged)
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} organize-pdf with pages: ${v.join(' | ')}`);
      await ctx.close();
    }
    out.push('axe 0 with the page grid open (light, dark)');
    for (const width of [360, 320]) { // phone widths: no sideways scroll, every page control at least 44 px
      const ctx = await browser.newContext({ viewport: { width, height: 740 }, isMobile: true, hasTouch: true });
      const pg = await open(ctx, 'sizes.pdf');
      const m = await pg.evaluate(() => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
        small: [...document.querySelectorAll('.pg-bar button, .pg-acts button, .pg-thumb, #run')].map((e) => [e.getAttribute('aria-label') || e.textContent.trim(), e.getBoundingClientRect()]).filter(([, r]) => r.width < 44 || r.height < 44).map(([t, r]) => `${t} ${Math.round(r.width)}x${Math.round(r.height)}`) }));
      assert.equal(m.hscroll, 0, `organize ${width} px: sideways scroll`);
      assert.deepEqual(m.small, [], `organize ${width} px: targets under 44 px`);
      assert.deepEqual(await pg.evaluate(actsApart), [], `organize ${width} px: a card's ↻ and ✕ less than 8 px apart`);
      await pg.tap('.pages > li:nth-child(2) [data-act=rotate]');
      assert.equal(await status(pg), 'Page 2 is now rotated 90°.', 'tap on a card button');
      await ctx.close();
    }
    { // and with a mouse at 1440 px (40 px buttons): ↻ and ✕ of each card 8 px apart or more (2026-12-16: 4 px)
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const pg = await open(ctx, 'sizes.pdf');
      assert.deepEqual(await pg.evaluate(actsApart), [], 'organize 1440 px: a card\'s ↻ and ✕ less than 8 px apart');
      await ctx.close();
    }
    out.push('360 and 320 px with pages: no sideways scroll, page controls >= 44 px, tap rotates; ↻ and ✕ 8 px apart or more (also 1440 px)');
    { // keyboard focus is never hidden under the row of page tools (sticky on large screens only): arrows down and up
      const seen = [];
      for (const [w, h, sticky] of [[1280, 800, true], [360, 740, false], [320, 640, false]]) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, ...(w < 500 ? { isMobile: true, hasTouch: true } : {}) });
        const pg = await open(ctx, 'many.pdf');
        assert.equal(await pg.$eval('.pg-bar', (e) => getComputedStyle(e).position), sticky ? 'sticky' : 'static', `${w} px: row of page tools sticky only on a large screen`);
        assert.equal(await pg.$eval('.run-bar', (e) => getComputedStyle(e).position), 'sticky', `${w} px: the Save PDF band stays at the bottom`);
        await pg.focus('.pages > li:first-child .pg-thumb');
        let worst = Infinity;
        for (const k of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'End', 'Home']) {
          await pg.keyboard.press(k);
          const m = await pg.evaluate(() => { const r = document.activeElement.closest('li').getBoundingClientRect(), b = document.querySelector('.pg-bar').getBoundingClientRect(); const stuck = getComputedStyle(document.querySelector('.pg-bar')).position === 'sticky' && b.top <= 0.5; const band = document.querySelector('.run-bar').getBoundingClientRect(); return { gap: r.top - (stuck ? b.bottom : 0), bottom: Math.min(innerHeight, band.top) - r.bottom }; });
          assert.ok(m.gap >= 0 && m.bottom >= 0, `${w} px after ${k}: focused card overlaps the row, the Save PDF band or the screen edge ${JSON.stringify(m)}`);
          worst = Math.min(worst, m.gap);
        }
        seen.push(`${w}px min gap ${Math.round(worst)}`);
        await ctx.close();
      }
      out.push('focused page clear of the sticky row and the Save PDF band (' + seen.join(', ') + ')');
    }
    { // font data: a PDF whose fonts are not inside it makes the previews fetch character maps from this site only;
      // offline the line above the grid says preview text may be missing
      const tried = {};
      for (const offline of [false, true]) {
        const ctx = await browser.newContext(); const pg = await open(ctx, null, { wait: 1500, offlineOk: offline });
        const reqs = [];
        if (offline) await ctx.setOffline(true);
        await ctx.route('**/*', (r) => { reqs.push(r.request().url()); return offline ? r.abort('internetdisconnected') : r.continue(); });
        await pg.setInputFiles('#file', [path.join(FIX, 'cjk-nofont.pdf')]);
        await pg.waitForSelector('.pages > li .pg-box.drawn', { timeout: 15000 });
        if (offline) await WAIT.until(pg, () => /Some text in the previews may be missing/.test(document.getElementById('pages-info').textContent), 'the offline note', 15000).catch(() => {}); // said after the font fetch fails; the assert below
        await pg.waitForTimeout(500);
        tried[offline ? 'offline' : 'online'] = { reqs, info: await pg.$eval('#pages-info', (e) => e.textContent) };
        await ctx.close();
      }
      const on = tried.online.reqs;
      assert.ok(on.length === 2 && on.every((u) => u.startsWith(base + '/') && /\/cmaps\.[0-9a-f]{10}\/[^/]+\.bcmap$/.test(u)), 'online font requests: ' + on);
      assert.ok(!/Some text in the previews may be missing/.test(tried.online.info), tried.online.info);
      assert.ok(/Some text in the previews may be missing/.test(tried.offline.info), 'offline note: ' + tried.offline.info);
      out.push(`non-embedded CJK font: previews fetched ${on.length} character maps from this site only; offline note shown`);
    }
    { // links to other pages: a left-out target is not carried along hidden, a kept target is followed to its new place
      const { PDFName: N, PDFDict: D } = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
      const inspect = async (buf) => {
        const d = await PDFDocument.load(buf); let objs = 0;
        for (const [, o] of d.context.enumerateIndirectObjects()) if (o instanceof D && o.get(N.of('Type')) === N.of('Page')) objs++;
        const pages = d.getPages(), idx = new Map(pages.map((p, i) => [p.ref.toString(), i]));
        const first = pages.find((p) => Math.round(p.getWidth()) === 300); // the original page 1, which has the links
        const links = (first.node.Annots() ? first.node.Annots().asArray() : []).map((r) => { const a = d.context.lookup(r); const dest = a.lookup(N.of('Dest')) || a.lookup(N.of('A')).lookup(N.of('D')); return idx.get(dest.get(0).toString()); });
        return { shown: pages.length, objs, w: pages.map((p) => Math.round(p.getWidth())), links };
      };
      const ctx = await browser.newContext(); const pg = await open(ctx, 'links.pdf');
      await pg.click('.pages > li:nth-child(3) [data-act=toggle]');
      const a = await inspect(await (async () => { await pg.click('#run'); await pg.waitForSelector('#status.ok'); const b64 = await pg.$eval('#output a.dl', async (x) => { const u = new Uint8Array(await (await fetch(x.href)).arrayBuffer()); let s = ''; for (const v of u) s += String.fromCharCode(v); return btoa(s); }); return Buffer.from(b64, 'base64'); })());
      assert.deepEqual(a, { shown: 3, objs: 3, w: [300, 310, 330], links: [2] }, 'page 3 left out: its link removed, no hidden page, link to page 4 follows it');
      await pg.click('.pages > li:nth-child(3) [data-act=toggle]');
      await pg.click('.pages > li:nth-child(4) .pg-thumb'); for (let i = 0; i < 3; i++) await pg.click('.pg-bar [data-act=earlier]');
      const b = await inspect(await (async () => { await pg.click('#run'); await pg.waitForSelector('#status.ok'); const b64 = await pg.$eval('#output a.dl', async (x) => { const u = new Uint8Array(await (await fetch(x.href)).arrayBuffer()); let s = ''; for (const v of u) s += String.fromCharCode(v); return btoa(s); }); return Buffer.from(b64, 'base64'); })());
      // order now 4,1,2,3: page 1 (index 1) links to page 3 (index 3) and page 4 (index 0)
      assert.deepEqual(b, { shown: 4, objs: 4, w: [330, 300, 310, 320], links: [3, 0] }, 'reordered: one page object per page, links follow their pages');
      await ctx.close();
      out.push(`links: left-out target -> ${a.objs} page objects for ${a.shown} pages, link removed; reordered -> ${b.objs}/${b.shown}`);
    }
    { // every way of pointing at a page: Organize (page 3 left out), Split (page 1 only, and each page), Merge
      const { PDFName: N, PDFDict: D, PDFArray: A } = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
      const os = require('os'), { spawnSync } = require('child_process');
      const check = async (buf, what) => {
        const d = await PDFDocument.load(buf); let objs = 0;
        for (const [, o] of d.context.enumerateIndirectObjects()) if (o instanceof D && o.get(N.of('Type')) === N.of('Page')) objs++;
        const f = path.join(os.tmpdir(), `tg-refs-${process.pid}.pdf`); fs.writeFileSync(f, buf);
        const txt = spawnSync('pdftotext', [f, '-'], { encoding: 'utf8' }).stdout || ''; fs.rmSync(f);
        return { d, objs, shown: d.getPageCount(), txt: [...txt.matchAll(/Secret page (\d)/g)].map((m) => +m[1]).join(',') };
      };
      const named = (d) => { const pages = d.getPages(), idx = new Map(pages.map((p, i) => [p.ref.toString(), i])); const an = pages[0].node.Annots(); return an ? an.asArray().map((r) => { const a = d.context.lookup(r); const x = a.lookup(N.of('Dest')) || a.lookup(N.of('A')).lookup(N.of('D')); return x instanceof A ? idx.get(x.get(0).toString()) : 'name'; }) : []; };
      const kinds = ['own-p', 'field', 'reply', 'next', 'beads', 'named'];
      const ctx = await browser.newContext(); const rows = [];
      for (const k of kinds) {
        const pg = await open(ctx, `refs-${k}.pdf`);
        await pg.click('.pages > li:nth-child(3) [data-act=toggle]');
        await pg.click('#run'); await pg.waitForSelector('#status.ok');
        const b64 = await pg.$eval('#output a.dl', async (x) => { const u = new Uint8Array(await (await fetch(x.href)).arrayBuffer()); let s = ''; for (const v of u) s += String.fromCharCode(v); return btoa(s); });
        const r = await check(Buffer.from(b64, 'base64'));
        assert.deepEqual([r.objs, r.shown, r.txt], [3, 3, '1,2,4'], `organize refs-${k}: page objects, pages shown, text in the file`);
        await copyPagesSeen(pg, 'organize-pdf', `organize refs-${k}`);
        if (k === 'named') assert.deepEqual(named(r.d), [1, 2], 'named links resolved: page 2 -> position 2, page 4 -> position 3; the one to page 3 removed');
        await pg.close(); rows.push(k);
      }
      await ctx.close();
      for (const k of kinds) {
        await tool('en', 'split-pdf', [`refs-${k}.pdf`], (pg) => pg.fill('#ranges', '1'), async (b) => { const r = await check(b[0].buf); assert.deepEqual([r.objs, r.shown, r.txt], [1, 1, '1'], `split refs-${k} page 1`); });
        await tool('en', 'split-pdf', [`refs-${k}.pdf`], null, async (b) => { for (const x of b.filter((y) => y.name.endsWith('.pdf'))) { const r = await check(x.buf); assert.deepEqual([r.objs, r.shown, r.txt.split(',').length], [1, 1, 1], `split each refs-${k} ${x.name}`); } });
        await tool('en', 'merge-pdf', [`refs-${k}.pdf`, 'two.pdf'], null, async (b) => { const r = await check(b[0].buf); assert.deepEqual([r.objs, r.shown, r.txt], [6, 6, '1,2,3,4'], `merge refs-${k}`); if (k === 'named') assert.deepEqual(named(r.d), [1, 2, 3], 'merge keeps named links working'); });
      }
      out.push(`pages pointing at pages (${rows.join(', ')}): Organize, Split (page 1 and each page) and Merge save exactly the pages shown, no hidden page text, named links resolved`);
    }
    { // annotations of a left-out page (reply-no-p, reply-wrong-p, popup-parent, irt-chain,
      // irt-through, field-no-p; kept: what must stay): no text of a left-out page's annotation or page in the saved
      // file (decompressed), every text of a kept one still there; a radio button or check box in the saved file is on
      // exactly when it was on in the source (buttons-gap: the value of a left-out button must not move to a kept one
      // whose state name was renumbered). tests/pdf-pages-leftout.mjs runs the same in Node.
      const LO = await import(path.join(__dirname, 'pdf-pages-leftout.mjs'));
      const PLo = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
      const both = async (srcBuf, outBuf, name, kept) => [...LO.check(srcBuf, outBuf, name, kept), ...await LO.buttonsMoved(PLo, srcBuf, outBuf)];
      const names = Object.keys(LO.CASES), ctx = await browser.newContext();
      const srcOf = (name) => fs.readFileSync(path.join(FIX, `leftout-${name}.pdf`));
      const none = (bad, what) => assert.deepEqual(bad, [], what);
      for (const name of names) {
        const pg = await open(ctx, `leftout-${name}.pdf`);
        await pg.click('.pages > li:nth-child(3) [data-act=toggle]');
        await pg.click('#run'); await pg.waitForSelector('#status.ok');
        const b64 = await pg.$eval('#output a.dl', async (x) => { const u = new Uint8Array(await (await fetch(x.href)).arrayBuffer()); let s = ''; for (const v of u) s += String.fromCharCode(v); return btoa(s); });
        none(await both(srcOf(name), Buffer.from(b64, 'base64'), name, [1, 2, 4]), `organize leftout-${name} (page 3 left out)`);
        // a radio button or check box whose chosen button was on the removed page is said (src/pdf-pages.js copied.cleared)
        const said = await pg.$eval('#status', (e) => e.textContent);
        if (name === 'buttons') assert.ok(said.includes('In 2 form fields (b491523, b03), the option that was chosen is on a page you removed, so the saved file has no option chosen there.'), `organize leftout-buttons: cleared choices said: ${said}`);
        else if (name === 'kept') assert.ok(!said.includes('option that was chosen'), `organize leftout-kept: no cleared choice to say: ${said}`);
        await copyPagesSeen(pg, 'organize-pdf', `organize leftout-${name}`);
        await pg.close();
      }
      await ctx.close();
      for (const name of names) {
        await tool('en', 'split-pdf', [`leftout-${name}.pdf`], (pg) => pg.fill('#ranges', '1'), async (b, said, { left, more }) => {
          none(await both(srcOf(name), b[0].buf, name, [1]), `split leftout-${name} page 1`);
          // said in the list under the result, the whole sentence once, and the status line counts that list's lines
          // (2026-12-24; in the status line itself before): looked for in all three places, so "nothing to say" is not
          // true only because one of them is empty
          const where = [said, ...left, ...more].filter((t) => t.includes('option that was chosen')), all = JSON.stringify({ said, left, more });
          if (name === 'buttons') {
            assert.deepEqual(where, ['In 2 form fields (b491523, b03), the option that was chosen is on a page that a saved file leaves out, so that file has no option chosen there.'], `split leftout-buttons page 1: cleared choices said: ${all}`);
            assert.ok(left.includes(where[0]) && more.length === 0 && said.includes(` ${left.length} notes about the new files are listed under the links.`), `split leftout-buttons page 1: in the list, and the status line points to it: ${all}`);
          } else if (name === 'kept') assert.deepEqual(where, [], `split leftout-kept page 1: no cleared choice to say: ${all}`);
        });
        await tool('en', 'split-pdf', [`leftout-${name}.pdf`], null, async (b) => { const pdfs = b.filter((y) => y.name.endsWith('.pdf')); assert.equal(pdfs.length, 4, `split each leftout-${name}`); for (const x of pdfs) none(await both(srcOf(name), x.buf, name, [+x.name.match(/-p(\d+)\.pdf$/)[1]]), `split each leftout-${name} ${x.name}`); });
        await tool('en', 'merge-pdf', [`leftout-${name}.pdf`, 'two.pdf'], null, async (b) => none(await both(srcOf(name), b[0].buf, name, [1, 2, 3, 4]), `merge leftout-${name}: everything stays`));
      }
      out.push(`left-out pages' annotations (${names.join(', ')}): Organize, Split (page 1, each page) and Merge keep the text of kept pages' annotations only, radio buttons and check boxes on as in the source`);
    }
    { // Page size (2026-11-29): hidden until a file is chosen, then A4 for every page, or only listed pages; the saved
      // file read here (pdf-lib) has the sizes, the status line says what it read back and how many bookmarks and
      // fields were not carried over; field errors name the field, an example and the page count; Keep = as before
      const PS = await import(path.join(ROOT, 'src/page-size.js'));
      const PLm = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
      const shownSizes = async (b64) => (await PS.readBack(PLm, Buffer.from(b64, 'base64'))).map(([w, h]) => `${Math.round(w)}x${Math.round(h)}`);
      const saveB64 = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 }); const st = await status(pg); const b64 = (await pg.$('#output a.dl')) ? await pg.$eval('#output a.dl', async (x) => { const u = new Uint8Array(await (await fetch(x.href)).arrayBuffer()); let s = ''; for (const v of u) s += String.fromCharCode(v); return btoa(s); }) : null; return { st, b64 }; };
      const ctx = await browser.newContext({ acceptDownloads: true });
      const pg0 = await open(ctx, null);
      assert.equal(await pg0.$eval('.ps', (e) => e.hidden), true, 'page size row hidden before a file is chosen');
      await pg0.close();
      const pg = await open(ctx, 'pagesize-mixed.pdf');
      assert.equal(await pg.$eval('.ps', (e) => e.hidden), false, 'page size row shown with a file');
      assert.equal(await pg.$eval('.ps-more', (e) => e.hidden), true, 'more settings hidden while the size is kept');
      await pg.selectOption('#ps-size', 'a4');
      assert.equal(await pg.$eval('.ps-more', (e) => e.hidden || e.open), false, 'more settings offered, closed');
      let r = await saveB64(pg);
      assert.ok(/^Done\. Please note: Page size: 8 pages resized\. Read back from the saved file: 4 pages 595\.28 × 841\.89 pt \(A4 portrait\), 4 pages 841\.89 × 595\.28 pt \(A4 landscape\)\. Not carried into the new file, as with every save here: 2 bookmarks and 1 form field/.test(r.st), 'A4 status: ' + r.st);
      assert.deepEqual(await shownSizes(r.b64), ['595x842', '842x595', '842x595', '595x842', '595x842', '842x595', '842x595', '595x842'], 'A4, each page by its own orientation');
      await copyPagesSeen(pg, 'organize-pdf', 'organize page size');
      // only pages 1 and 3, shrink only, landscape; the user turned page 1
      await pg.click('.pages > li:nth-child(1) [data-act=rotate]');
      await pg.click('.ps-more summary');
      await pg.selectOption('#ps-mode', 'shrink'); await pg.selectOption('#ps-orient', 'landscape'); await pg.selectOption('#ps-which', 'list');
      for (const [v, re] of [['', /The Page numbers field under Page size is empty\. .*such as 1-3, 5 \(this PDF has 8 pages\)/], ['1,,2', /has "1,,2", which is not a page number or a range\. .*such as 1-3, 5 \(this PDF has 8 pages\)/], ['9', /has "9", past the end of this PDF, which has 8 pages\. Use pages 1 to 8, such as 1-3, 5\./]]) {
        await pg.fill('#ps-pages', v); r = await saveB64(pg);
        assert.ok(/^The task did not finish\. /.test(r.st) && re.test(r.st) && !r.b64 && !/undefined|NaN/.test(r.st), `page list "${v}": ${r.st}`);
        assert.equal(await pg.$eval('#ps-pages', (e) => e.getAttribute('aria-invalid')), 'true', 'the field is marked');
      }
      await pg.fill('#ps-pages', '1, 3');
      for (const [v, re] of [['-5', /The Margin field under Page size has "-5"\. Enter a number from 0 to 52\.5 mm for this page size, such as 10 mm \(this PDF has 8 pages\)\./], ['60', /has "60"\. Enter a number from 0 to 52\.5 mm/]]) {
        await pg.fill('#ps-margin', v); r = await saveB64(pg);
        assert.ok(re.test(r.st) && !r.b64, `margin "${v}": ${r.st}`);
      }
      await pg.fill('#ps-margin', '10');
      r = await saveB64(pg);
      assert.ok(/Page size: 2 pages resized\. Read back from the saved file: 2 pages 841\.89 × 595\.28 pt \(A4 landscape\)\. The other 6 pages keep their size\./.test(r.st), 'listed pages: ' + r.st);
      assert.deepEqual(await shownSizes(r.b64), ['842x595', '792x612', '842x595', '450x700', '600x800', '300x200', '792x612', '612x792'], 'pages 1 and 3 on landscape A4, the rest as they were');
      { // annotations wholly outside the visible box are left out, and the status line gives their number: the same
        // number as the annotations (pop-ups not counted) that are on the source pages and not on the saved ones
        const po = await open(ctx, 'pagesize-outside.pdf');
        await po.selectOption('#ps-size', 'a4'); await po.click('.ps-more summary'); await po.fill('#ps-margin', '10');
        const ro = await saveB64(po);
        const notPopup = async (bytes) => { const d = await PLm.PDFDocument.load(bytes); let n = 0; for (const pg of d.getPages()) { const an = pg.node.Annots(); if (an) for (let j = 0; j < an.size(); j++) if (an.lookup(j, PLm.PDFDict).lookup(PLm.PDFName.of('Subtype')) !== PLm.PDFName.of('Popup')) n++; } return n; };
        const lostN = (await notPopup(fs.readFileSync(path.join(FIX, 'pagesize-outside.pdf')))) - (await notPopup(Buffer.from(ro.b64, 'base64')));
        const m = ro.st.match(/(\d+) annotations \(links, comments or form boxes\) lay wholly outside the visible part of their pages, so they were not shown\. Moved with the pages they would have become visible, so they were left out of the new file\./);
        assert.ok(m && Number(m[1]) === lostN && lostN === 9, `annotations outside the box: status says ${m && m[1]}, really left out ${lostN} (want 9): ${ro.st}`);
        await po.close();
      }
      // keep: no note, the same sizes as without the option
      await pg.selectOption('#ps-size', 'keep'); await pg.click('.pages > li:nth-child(1) [data-act=rotate]'); await pg.click('.pages > li:nth-child(1) [data-act=rotate]'); await pg.click('.pages > li:nth-child(1) [data-act=rotate]');
      r = await saveB64(pg);
      assert.ok(/^Done again \(run 3\)\. Your browser/.test(r.st), 'keep: plain status ' + r.st);
      assert.deepEqual(await shownSizes(r.b64), ['420x595', '792x612', '842x595', '450x700', '600x800', '300x200', '792x612', '612x792'], 'keep: sizes as in the file');
      await ctx.close();
      for (const scheme of ['light', 'dark']) { // axe with the settings open
        const c2 = await browser.newContext({ colorScheme: scheme }); const p2 = await open(c2, 'pagesize-mixed.pdf');
        await p2.selectOption('#ps-size', 'letter'); await p2.click('.ps-more summary'); await p2.selectOption('#ps-which', 'list');
        await p2.evaluate(AXE_SRC);
        const v = await p2.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((x) => x.violations.map((y) => `${y.id}(${y.nodes.length}): ${y.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${scheme} page size settings: ${v.join(' | ')}`);
        await c2.close();
      }
      const seen = [];
      for (const width of [360, 320]) { // phones: no sideways scroll, controls >= 44 px, the page size row (menu, and the settings link under it once a size is picked: 2 rows of 48 px) seen whole right after choosing
        // the file (the row of page tools is not sticky on phones, style.css, so it is not measured here)
        const c3 = await browser.newContext({ acceptDownloads: true, viewport: { width, height: 740 }, isMobile: true, hasTouch: true }); const p3 = await open(c3, 'pagesize-mixed.pdf');
        await p3.selectOption('#ps-size', 'first');
        const m = await p3.evaluate(() => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, ps: [document.querySelector('.ps').getBoundingClientRect().top, document.querySelector('.ps').getBoundingClientRect().bottom], h: innerHeight,
          small: [...document.querySelectorAll('.ps select, .ps-more summary')].map((e) => [e.id || e.textContent.trim(), e.getBoundingClientRect()]).filter(([, r]) => r.width < 44 || r.height < 44).map(([t, r]) => `${t} ${Math.round(r.width)}x${Math.round(r.height)}`) }));
        assert.ok(m.hscroll === 0 && !m.small.length && m.ps[0] >= 0 && m.ps[1] <= m.h && m.ps[1] - m.ps[0] <= 104, `page size ${width} px: ${JSON.stringify(m)}`);
        await p3.click('.ps-more summary');
        const m2 = await p3.evaluate(() => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, small: [...document.querySelectorAll('.ps-set select, .ps-set input')].filter((e) => e.offsetParent).map((e) => [e.id, e.getBoundingClientRect()]).filter(([, r]) => r.height < 44).map(([t]) => t) }));
        assert.ok(m2.hscroll === 0 && !m2.small.length, `page size settings open ${width} px: ${JSON.stringify(m2)}`);
        // every settings combination with the settings open (pre-registered row 17: "Shrink only (…)"
        // made the scaling select ~420 px and the page 506-507 px wide). With isMobile the layout viewport grows to the
        // content, so innerWidth grew with it and "scrollWidth - innerWidth" stayed 0: compare with the device width.
        // Focus goes into the field that is showing (page list or margin): focus must not shift the page sideways either.
        for (const which of ['list', 'all']) for (const mode of ['shrink', 'fit']) for (const unit of ['in', 'mm']) {
          await p3.selectOption('#ps-mode', mode); await p3.selectOption('#ps-orient', 'landscape'); await p3.selectOption('#ps-unit', unit); await p3.selectOption('#ps-which', which);
          if (which === 'list') await p3.fill('#ps-pages', '1-3, 5'); else await p3.focus('#ps-margin');
          const k = await p3.evaluate(() => { const r = document.querySelector('#run').getBoundingClientRect();
            return { sw: document.scrollingElement.scrollWidth, iw: innerWidth, sx: scrollX, pagesShown: !!document.querySelector('#ps-pages').offsetParent,
              run: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)], hit: (document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) || {}).id, h: innerHeight }; });
          const at = `settings open ${width} px ${which}/${mode}/${unit}: ${JSON.stringify(k)}`;
          assert.ok(k.sw <= width && k.iw === width && k.sx === 0, `no sideways scroll, ${at}`);
          assert.equal(k.pagesShown, which === 'list', `page list field shown only for listed pages, ${at}`);
          assert.ok(k.run[0] >= 0 && k.run[2] <= width && k.run[1] >= 0 && k.run[3] <= k.h && k.hit === 'run', `Save PDF on the screen and not covered, ${at}`);
        }
        { const r = await p3.evaluate(() => { const b = document.querySelector('#run').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; });
          await p3.mouse.click(r[0], r[1]); await p3.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
          assert.ok(/^Done\. .*Page size: \d+ pages? resized/.test(await status(p3)), `settings open ${width} px: Save PDF pressed in place saves: ${await status(p3)}`); }
        seen.push(`${width}px page size row ${Math.round(m.ps[0])}-${Math.round(m.ps[1])} of ${m.h}`);
        await c3.close();
      }
      out.push(`page size: hidden before a file, A4 on 8 mixed pages (4 portrait, 4 landscape, read back), pages 1 and 3 only with shrink + landscape + 10 mm, 3 page-list and 2 margin errors with the page count, Keep = plain save; axe 0 light/dark; ${seen.join(', ')}`);
    }
    { // Save PDF without a scroll (pre-registered row 16, 2026-11-30): with 7 and 14 pages the grid pushed Save PDF below
      // the screen. Choose the file, pick a size, then Save PDF must be on the screen and not covered (the point at its
      // middle is the button), the size menu and the settings link under it not under the Save PDF band, and a mouse
      // press at those coordinates (no scrolling by the test) must save. 1280x800, 360x740 and 320x640 phones.
      const os = require('os'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-runbar-'));
      const SZ = [[595.28, 841.89], [612, 792], [841.89, 595.28], [420, 595], [600, 800], [792, 612], [300, 200]];
      const files = {};
      for (const [name, sizes] of [['seven.pdf', Array(7).fill([595.28, 841.89])], ['fourteen-mixed.pdf', [...SZ, ...SZ]]]) {
        const d = await PDFDocument.create(); for (const s of sizes) d.addPage(s); files[name] = path.join(dir, name); fs.writeFileSync(files[name], await d.save());
      }
      const seen = [];
      for (const [w, h] of [[1280, 800], [360, 740], [320, 640]]) for (const [f, size, n] of [['seven.pdf', 'letter', 7], ['fourteen-mixed.pdf', 'first', 14]]) {
        const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: w, height: h }, ...(w < 500 ? { isMobile: true, hasTouch: true } : {}) });
        const pg = await open(ctx, null, { wait: 1500 });
        await pg.setInputFiles('#file', [files[f]]); await pg.waitForSelector(`.pages > li:nth-child(${n}) .pg-thumb`, { timeout: 15000 });
        await pg.selectOption('#ps-size', size);
        const m = await WAIT.settled(pg, () => {
          const box = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom), r.left + r.width / 2, r.top + r.height / 2]; };
          const run = box('#run'), band = document.querySelector('.run-bar'), bandTop = Math.round(band.getBoundingClientRect().top);
          return { run: run.slice(0, 2), hit: (document.elementFromPoint(run[2], run[3]) || {}).id, x: run[2], y: run[3], h: innerHeight, scrollY: Math.round(scrollY), sticky: getComputedStyle(band).position, bandTop,
            menu: box('#ps-size').slice(0, 2), more: box('.ps-more summary').slice(0, 2), below: document.documentElement.scrollHeight - scrollY - innerHeight };
        }, null, { minMs: 200 });
        const where = `${w}x${h} ${f}: ${JSON.stringify(m)}`;
        assert.ok(m.below > 0, `${where}: the page goes on below the screen (otherwise this checks nothing)`);
        assert.ok(m.run[0] >= 0 && m.run[1] <= m.h && m.hit === 'run', `Save PDF on the screen and not covered without a scroll, ${where}`);
        assert.ok(m.menu[0] >= 0 && m.more[0] >= 0 && m.more[1] <= m.bandTop, `size menu and settings link on the screen, clear of the Save PDF band, ${where}`);
        await pg.mouse.click(m.x, m.y); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
        assert.ok(/^Done\. .*Page size: \d+ pages? resized/.test(await status(pg)), `${where}: saved with the size: ${await status(pg)}`);
        seen.push(`${w}x${h} ${n} pages Save PDF ${m.run[0]}-${m.run[1]} of ${m.h}`);
        await ctx.close();
      }
      fs.rmSync(dir, { recursive: true, force: true });
      out.push(`Save PDF on the screen after choosing a file and a size, pressed without a scroll (${seen.join(', ')})`);
    }
    results.push('organize-pdf: ' + out.join('; '));
  }

  const pdfPages = async (buf) => (await PDFDocument.load(buf)).getPageCount();
  const pngSize = (buf) => [buf.readUInt32BE(16), buf.readUInt32BE(20)];

  // Static: pdf-lib copyPages also copies every other page a link, note or form field points at (hidden pages that
  // keep what the user left out). Only src/pdf-pages.js may call it; every tool goes through copyPagesClean().
  // Limit: a text search; it misses a call through a variable or a computed name (o['copy' + 'Pages']). The run-time
  // watch in tool() (PDF_LIB_WRAP) covers those for the tool runs.
  function sourceChecks() {
    const SRC = path.join(ROOT, 'src'), ALLOWED = path.join(SRC, 'pdf-pages.js'), found = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(m?js|cjs|html)$/.test(e.name) && p !== ALLOWED) fs.readFileSync(p, 'utf8').split('\n').forEach((l, i) => { if (/\.\s*copyPages\s*\(|\[\s*['"`]copyPages['"`]\s*\]/.test(l)) found.push(`${path.relative(ROOT, p)}:${i + 1}`); }); } };
    walk(SRC);
    assert.deepEqual(found, [], 'direct copyPages call outside src/pdf-pages.js (use copyPagesClean): ' + found.join(', '));
    results.push('source: no copyPages call outside src/pdf-pages.js');
    // `uses` in tools.mjs (what dates a tool page besides its own script) names exactly the declared shared scripts
    // each tool script imports: a tool that starts or stops importing src/pdf-pages.js must say so there. Imports
    // counted: static `import … from '…'` / `import '…'` / `export … from '…'`, and import('…') or importAgain('…')
    // with a written-out path; a dynamic import whose path is not a plain string fails the check (it cannot be read)
    const declared = [...new Set(TOOLS.flatMap((x) => x.uses || []))];
    // Compress Image's PNG formats: importAgain('../png-compress.js') is counted below; that module starts the worker,
    // which runs the WebAssembly built from src/png/rust, so those files are reached through it
    const PNG_EXTRA = ['src/png-worker.js', 'src/png/rust/lib.rs', 'src/png/rust/png.rs', 'src/png/rust/enc.rs', 'src/png/rust/quant.rs'];
    // every Rust file is either dated (PNG_EXTRA) or named here with why not: deflate.rs only changes how compactly
    // the same data is stored, not what the formats keep, drop or refuse (what the page says); the page's measured
    // sizes come from research/png-compression
    const PNG_NOT_DATED = ['src/png/rust/deflate.rs'];
    const rustFiles = fs.readdirSync(path.join(SRC, 'png/rust')).filter((f) => f.endsWith('.rs')).map((f) => `src/png/rust/${f}`).sort();
    assert.deepEqual(rustFiles, [...PNG_EXTRA.filter((u) => u.endsWith('.rs')), ...PNG_NOT_DATED].sort(), 'src/png/rust files = the dated ones in tools.mjs uses + PNG_NOT_DATED');
    assert.deepEqual(declared, ['src/pdf-preview.js', 'src/reorder.js', 'src/result-preview.js', 'src/exif-orientation.js', 'src/pdf-pages.js', 'src/pdf-used.js', 'src/pdf-reach.js', 'src/pdf-sig-notice.js', 'src/pdf-sig-find.js', 'src/pdf-append/parse.js', 'src/pdf-sig-report.js', 'src/heavy.js', 'src/split-plan.js', 'src/pdf-split.js', 'src/pdf-size-split.js', 'src/pdf-split-worker.js', 'src/safe-out.js', 'src/csv-excel.js', 'src/page-size.js', 'src/compress-core.js', 'src/crop-engine.js', 'src/pdf-stamp.js', ...['index', 'doc', 'flate', 'filters', 'write', 'image', 'text', 'content'].map((f) => `src/pdf-append/${f}.js`), 'src/page-numbers.js', 'src/long-page.js', 'src/long-page-worker.js', 'src/pdf-crop.js', 'src/pdf-password.js', 'src/tiff-read.js', 'src/tiff-pdf.js', 'src/pdf-meta-worker.js', 'src/pdf-meta.js', 'src/location-meta.js', 'src/photo-dates.js', 'src/image-info.js', 'src/image-plan.js', 'src/image-convert-worker.js', 'src/image-meta.js', 'src/heic-decode.js', 'src/png-compress.js', ...PNG_EXTRA, 'src/ssim.js', 'src/resize-plan.js', 'src/resize-worker.js', 'src/name-dates.js', 'src/name-dates-worker.js', 'src/name-dates-text.js', 'src/rename-dates.js', 'src/rename-plan.js', 'src/rename-photos-worker.js', 'src/wav-repair.js', 'src/zip-names.js', 'src/mp3-tags.js', ...['index', 'source', 'sha256', 'tags', 'genres', 'text', 'mpeg', 'diagnose', 'guess', 'write'].map((f) => `src/id3/${f}.js`), 'src/csv-read.js', 'src/text-encoding.js', 'src/bookmarks/guess.js', 'src/hwp-read.js', 'src/xslt-read.js', 'src/xslt-worker.js', 'src/xslt-frame.js', 'src/mail/safe-html.js', ...['html', 'index', 'mime', 'msg', 'mbox', 'header', 'charset', 'bytes', 'names', 'cfb', 'rtf', 'der'].map((f) => `src/mail/${f}.js`), 'src/mail-worker.js', 'src/mail-view.js', 'src/webarchive/plist.js', 'src/webarchive/read.js', 'src/webarchive/page.js', 'src/webarchive/elements.js', 'src/webarchive/css.js', 'src/webarchive/drawing.js', 'src/webarchive/names.js', 'src/webarchive/notes.js', 'src/webarchive-worker.js', 'src/webarchive-frame.js', 'src/zpl-engine.js', 'src/zpl-barcodes.js', 'src/zpl-worker.js', 'src/word-comments-sheet.js', 'src/word-comments-worker.js', 'src/word-comments-read.js', 'src/word-pages.js', 'src/docx/zip.js', 'src/docx/xml.js', 'src/word-changes-read.js', 'src/word-changes-worker.js', 'src/word-changes-sheet.js', 'src/pdf-comments-read.js', 'src/pdf-comments-sheet.js', 'src/md-table.js', 'src/pdf-forms-read.js', 'src/pdf-forms-worker.js', 'src/pdf-forms-sheet.js', 'src/pdf-forms-xfa.js', 'src/epub-xml.js', 'src/trello-read.js', 'src/trello-worker.js', 'src/trello-sheet.js', 'src/sms-read.js', 'src/sms-worker.js', 'src/sms-sheet.js', 'src/xml-table-read.js', 'src/xml-table-worker.js', ...['index', 'zip', 'xml', 'xlsx', 'numfmt', 'cfb', 'xls'].map((f) => `src/sheet-read/${f}.js`), 'src/json-read.js', 'src/json-table.js', 'src/json-worker.js', 'src/vcard.js', 'src/csv-split.js', 'src/icalendar-read.js', 'src/ics-merge.js', 'src/ics-merge-worker.js', 'src/vcs-read.js', 'src/vcs-worker.js', 'src/bookmarks-sheet.js', 'src/bookmarks/index.js', 'src/bookmarks/entities.js', 'src/bookmarks-firefox.js', 'src/contacts-sheet.js', 'src/vcard-write.js', 'src/xlsx-csv.js', 'src/xlsx-csv-worker.js', 'src/car-read.js', 'src/car-sheet.js', 'src/car-worker.js', 'src/xls-xlsx-worker.js', 'src/xls-xlsx-write.js', ...['xls-book', 'xls-formula', 'xls-ftab', 'xls-parts'].map((f) => `src/sheet-read/${f}.js`), 'src/fake-xls-read.js', 'src/xlsx-links.js', 'src/xlsx-links-worker.js', 'src/xlsx-links-sheet.js', 'src/pdf-search.js', 'src/pdf-search-read.js', 'src/pdf-search-worker.js', 'src/pdf-text.js', 'src/pdf-text-worker.js', 'src/epub-read.js', 'src/epub-merge.js', 'src/epub-worker.js', 'src/epub-edit.js', 'src/epub-edit-worker.js', 'src/mkv-tracks.js', 'src/mkv-remux.js', 'src/mp4-write.js', 'src/mkv-to-mp4-worker.js', 'src/mp3-gain.js', 'src/mp3-frames.js', 'src/mp3-peak.js', 'src/mp3-gain-worker.js', 'src/mp3peak/mp3peak.wasm', 'src/mp3-join.js', 'src/mp3-join-worker.js', 'src/unmerge-cells.js', 'src/unmerge-worker.js', 'src/excel-comments-limits.js', 'src/excel-comments-read.js', 'src/excel-comments-worker.js', 'src/excel-comments-sheet.js', 'src/xlsx-break.js', 'src/xlsx-break-limits.js', 'src/xlsx-break-worker.js', 'src/xlsx-break-words.js', 'src/pdf-sig.js', 'src/pdf-sig-der.js', 'src/pdf-sig-hash.js', 'src/pdf-sig-worker.js', 'src/xlsx-hyperlinks.js', 'src/xlsx-hyperlinks-worker.js', 'src/xlsx-hyperlinks-sheet.js', 'src/xlsx-validation.js', 'src/xlsx-validation-worker.js', 'src/xlsx-validation-sheet.js', 'src/xlsx-cfrules.js', 'src/xlsx-cfrules-worker.js', 'src/xlsx-cfrules-sheet.js', 'src/xlsx-date-system.js', 'src/xlsx-date-system-worker.js', 'src/xlsx-hyperstrip.js', 'src/xlsx-hyperstrip-worker.js', 'src/raw-pcm.js', 'src/raw-pcm-worker.js', 'src/wa-chat-read.js', 'src/wa-chat-sheet.js', 'src/wa-chat-worker.js', 'src/bib-read.js', 'src/bib-tex.js', 'src/bib-sheet.js', 'src/bib-worker.js', 'src/xlsx-markdown.js', 'src/xlsx-markdown-worker.js', 'src/xlsx-compare.js', 'src/xlsx-compare-worker.js', 'src/xlsx-compare-sheet.js', 'src/car-residual.js'], 'shared scripts declared in tools.mjs uses');
    const importsOf = (code) => {
      const q = `(?:'([^'\\n]+)'|"([^"\\n]+)"|\`([^\`$\\n]+)\`)`;
      const paths = [
        ...code.matchAll(new RegExp(`^\\s*(?:import|export)\\b[^'"\`;]*?\\bfrom\\s*${q}`, 'gm')),
        ...code.matchAll(new RegExp(`^\\s*import\\s*${q}`, 'gm')),
        ...code.matchAll(new RegExp(`\\b(?:import|importAgain|import\\.meta\\.resolve)\\s*\\(\\s*${q}`, 'g')), // import.meta.resolve: a module started as a worker (Compress PDF)
      ].map((m) => m[1] || m[2] || m[3]);
      const calls = [...code.matchAll(/\b(?:import|importAgain)\s*\(/g)].length, literal = [...code.matchAll(new RegExp(`\\b(?:import|importAgain)\\s*\\(\\s*${q}`, 'g'))].length;
      return { paths, unread: calls - literal };
    };
    { // the check itself: a dynamic import is seen, a computed one is refused
      const t = importsOf("import { a } from '../common.js';\nimport '../x.js';\nconst m = await import('../pdf-pages.js');\nimportAgain(\"../y.js\", import.meta, 0);\nexport { b } from `../z.js`;\nnew Worker(import.meta.resolve('../w.js'), { type: 'module' });");
      assert.deepEqual(t.paths.sort(), ['../common.js', '../pdf-pages.js', '../w.js', '../x.js', '../y.js', '../z.js'], 'importsOf sees static and dynamic imports and worker modules: ' + t.paths);
      assert.equal(t.unread, 0); assert.equal(importsOf('import(base + "pdf-pages.js")').unread, 1, 'importsOf refuses a computed import');
    }
    for (const x of TOOLS) {
      const found = importsOf(fs.readFileSync(path.join(SRC, 'tools', `${x.id}.js`), 'utf8'));
      assert.equal(found.unread, 0, `${x.id}: an import() whose path is not written out (cannot check tools.mjs uses)`);
      const imports = found.paths.map((m) => path.relative(ROOT, path.resolve(SRC, 'tools', m)));
      // shared scripts that a shared script imports count too (src/long-page.js uses src/page-size.js and src/pdf-pages.js)
      for (let i = 0; i < imports.length; i++) {
        const f = imports[i];
        // (also below src/, except the tool scripts: src/bookmarks/ holds the bookmarks engine's files under their own names)
        if (!/^src\/(pdf-append\/|sheet-read\/)?(?!tools\/).+\.js$/.test(f) || f === 'src/common.js' || !fs.existsSync(path.join(ROOT, f))) continue; // (src/pdf-append/: Sign PDF's engine, imported by src/pdf-append/index.js)
        for (const m of importsOf(fs.readFileSync(path.join(ROOT, f), 'utf8')).paths) { const r = path.relative(ROOT, path.resolve(ROOT, path.dirname(f), m)); if (!imports.includes(r)) imports.push(r); }
      }
      const reached = imports.includes('src/png-compress.js') ? [...imports, ...PNG_EXTRA] : imports;
      // compared as sets: the order of `declared` is the order of first use across TOOLS, so a tool early in the list that
      // starts using a script (Images to PDF and the result preview, 2026-12-01) would otherwise force other tools' entries
      // to be reordered, which moves their pages' dates for nothing
      assert.deepEqual(declared.filter((u) => reached.includes(u)).sort(), [...(x.uses || [])].sort(), `${x.id}: tools.mjs uses = the declared shared scripts it imports`);
    }
    { // tools.mjs RESULTS: build.mjs lets a tool without a result preview through only when it was on the 2026-12-01 list
      // (bets/webtools/improve/2026-12-01-result-form-sweep.md) or says why; that list may only get shorter
      const m = /^const PREVIEW_NONE_2026_12_01 = \[([^\]]*)\];$/m.exec(fs.readFileSync(path.join(ROOT, 'build.mjs'), 'utf8'));
      assert.ok(m, 'build.mjs: no PREVIEW_NONE_2026_12_01 list');
      const listed = [...m[1].matchAll(/'([a-z0-9-]+)'/g)].map((x) => x[1]);
      const DAY = ['images-to-pdf', 'pdf-to-images', 'split-pdf', 'compress-pdf', 'watermark-pdf', 'unlock-pdf', 'protect-pdf', 'tiff-to-pdf', 'remove-location', 'heic-to-jpg', 'compress-image', 'resize-image', 'repair-wav'];
      assert.deepEqual(listed.filter((id) => !DAY.includes(id)), [], 'build.mjs PREVIEW_NONE_2026_12_01 may only lose tools, never gain them');
      assert.deepEqual(TOOLS.map((x) => x.id).filter((id) => !RESULTS[id]), [], 'every tool has a RESULTS line');
      results.push(`source: RESULTS for ${TOOLS.length} tools, ${listed.length} tools still on the no-preview list of 2026-12-01`);
    }
    results.push(`source: tools.mjs uses matches the imports (${TOOLS.filter((x) => x.uses).map((x) => x.id).join(', ')} use ${declared.join(', ')})`);
  }
  function pdfPagesNodeChecks() { // (split out of sourceChecks so each runs with its tool's sections)
    // the same left-out-annotation cases in Node, with more page choices and structure checks than the tool runs
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'pdf-pages-leftout.mjs')], { encoding: 'utf8', env: { ...process.env, PDF_LIB: path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js') } });
    assert.equal(r.status, 0, 'tests/pdf-pages-leftout.mjs:\n' + r.stdout + r.stderr);
    results.push('pdf-pages (node): ' + r.stdout.trim().split('\n').pop());
  }
  function pdfChainsNodeChecks() { // files whose objects point on and on (20,000 bookmarks, 2,000 pages linked one to the next), by each PDF page tool's own calls
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'pdf-chains.mjs')], { encoding: 'utf8', env: { ...process.env, PDF_LIB: path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js') } });
    assert.equal(r.status, 0, 'tests/pdf-chains.mjs:\n' + r.stdout + r.stderr);
    results.push(r.stdout.trim().split('\n').pop());
  }
  function pageNumbersNodeChecks() { // Add Page Numbers: the engine in Node, judged by Poppler (tests/page-numbers.mjs)
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'page-numbers.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000, env: { ...process.env, PDF_LIB: path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js') } });
    assert.equal(r.status, 0, 'tests/page-numbers.mjs:\n' + r.stdout + r.stderr);
    results.push(r.stdout.trim().split('\n').pop());
  }
  function watermarkNodeChecks() { // (split out of sourceChecks so each runs with its tool's sections)
    // the watermark engine in Node, read back with Poppler (tests/watermark.mjs)
    const w = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'watermark.mjs')], { encoding: 'utf8', env: { ...process.env, PDF_LIB: path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js') } });
    assert.equal(w.status, 0, 'tests/watermark.mjs:\n' + w.stdout + w.stderr);
    results.push('pdf-stamp (node): ' + w.stdout.trim().split('\n').pop());
  }
  function pageSizeNodeChecks() { // (split out of sourceChecks so each runs with its tool's sections)
    // the Page size option of Organize PDF Pages in Node: sizes, turns, crop and UserUnit, annotations, page lists
    const rs = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'page-size.mjs')], { encoding: 'utf8', env: { ...process.env, PDF_LIB: path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js') } });
    assert.equal(rs.status, 0, 'tests/page-size.mjs:\n' + rs.stdout + rs.stderr);
    results.push(rs.stdout.trim().split('\n').pop());
  }
  function longPageNodeChecks() { // (split out of sourceChecks so each runs with its tool's sections)
    // the Split Long PDF Page engine in Node, gaps from pdftoppm, read back with Poppler (tests/long-page.mjs)
    const rlp = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'long-page.mjs')], { encoding: 'utf8', env: { ...process.env, PDF_LIB: path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js') } });
    assert.equal(rlp.status, 0, 'tests/long-page.mjs:\n' + rlp.stdout + rlp.stderr);
    results.push(rlp.stdout.trim().split('\n').pop());
    // what each new page holds, taken out by itself; annotations, page labels, turned pages, the worker, the page's example
    const rpp = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'long-page-pieces.mjs')], { encoding: 'utf8', env: { ...process.env, PDF_LIB: path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js') } });
    assert.equal(rpp.status, 0, 'tests/long-page-pieces.mjs:\n' + rpp.stdout + rpp.stderr);
    results.push(rpp.stdout.trim().split('\n').pop());
  }
  function pdfGridNodeChecks() { // (split out of sourceChecks so each runs with its tool's sections)
    // Split Long PDF Page, Cut into a grid: the engine in Node, read back with PDF.js and Poppler (tests/pdf-grid.mjs)
    const rg = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'pdf-grid.mjs')], { encoding: 'utf8', env: { ...process.env, PDF_LIB: path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js') } });
    assert.equal(rg.status, 0, 'tests/pdf-grid.mjs:\n' + rg.stdout + rg.stderr);
    results.push(rg.stdout.trim().split('\n').pop());
  }
  function ssimNodeChecks() { // (split out of sourceChecks so each runs with its tool's sections)
    // Compress Image's look-alike measure (src/ssim.js) against scikit-image numbers
    const rq = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'ssim.mjs')], { encoding: 'utf8' });
    assert.equal(rq.status, 0, 'tests/ssim.mjs:\n' + rq.stdout + rq.stderr);
    results.push(rq.stdout.trim().split('\n').pop());
  }
  function exifOrientationNodeChecks() {
    // the Exif orientation of Images to PDF and HEIC to JPG (src/exif-orientation.js) = Crop & Rotate Image's own copy
    // (src/crop-engine.js), on the same damaged and plain blocks (tests/exif-orientation.mjs)
    const ro = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'exif-orientation.mjs')], { encoding: 'utf8' });
    assert.equal(ro.status, 0, 'tests/exif-orientation.mjs:\n' + ro.stdout + ro.stderr);
    results.push(ro.stdout.trim().split('\n').pop());
  }
  function locationNodeChecks() { // (split out of sourceChecks so each runs with its tool's sections)
    // the Remove Location engine in Node on the development test files, read back with exiftool, Pillow, djpeg, sips, ffmpeg
    const rl = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'location-meta.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26 });
    assert.equal(rl.status, 0, 'tests/location-meta.mjs:\n' + rl.stdout + rl.stderr);
    results.push(rl.stdout.trim().split('\n').pop());
  }
  function wavNodeChecks() { // (split out of sourceChecks so each runs with its tool's sections)
    // the Repair WAV engine in Node on its development files, read back with ffprobe, ffmpeg and (macOS) afinfo
    const rw = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'wav-repair.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26 });
    assert.equal(rw.status, 0, 'tests/wav-repair.mjs:\n' + rw.stdout + rw.stderr);
    results.push(rw.stdout.trim().split('\n').pop());
  }
  function zipNamesNodeChecks() { // (split out of sourceChecks so each runs with its tool's sections)
    // the Fix ZIP File Names engine in Node on its development test ZIPs, each copy read with Python zipfile, unzip -t, bsdtar, ditto
    const rz = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'zip-names.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 300000 });
    assert.equal(rz.status, 0, 'tests/zip-names.mjs:\n' + rz.stdout + rz.stderr);
    results.push(rz.stdout.trim().split('\n').pop());
  }
  function csvNodeChecks() { // (split out of sourceChecks so each runs with its tool's sections)
    // the Fix CSV for Excel engine in Node on its test files, each copy judged by research/fix-csv-for-excel/check.py (Python csv, zipfile, ElementTree)
    const rc = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'csv-excel.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 300000 });
    assert.equal(rc.status, 0, 'tests/csv-excel.mjs:\n' + rc.stdout + rc.stderr);
    results.push(rc.stdout.trim().split('\n').pop());
    // the parts it shares with Split CSV, Excel to VCF and VCF to Excel (the encoding guess, sep=, the sentences), and no character lost without a word;
    // first the guess against the answers of the versions before it, on 15,411 tables
    for (const f of ['encoding-answers.test.mjs', 'csv-read.test.mjs', 'csv-kept.mjs']) {
      const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, f)], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 300000 });
      assert.equal(r.status, 0, `tests/${f}:\n` + r.stdout + r.stderr);
      results.push(r.stdout.trim().split('\n').pop());
    }
  }
  function pdfPasswordNodeChecks() {
    // Unlock PDF and Protect PDF in Node: MD5, RC4, the owner-password check on every sample, unlock and protect read back by poppler
    const rpw = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'pdf-password.mjs')], { encoding: 'utf8', maxBuffer: 1 << 24, timeout: 600000 });
    assert.equal(rpw.status, 0, 'tests/pdf-password.mjs:\n' + rpw.stdout + rpw.stderr);
    results.push(rpw.stdout.trim().split('\n').pop());
    // files with edited encryption entries, from the test data outside the published engine (skipped where it is absent)
    const TAMPER = path.join(ROOT, '../improve/data/2026-11-30-pdf-password/tamper-check.mjs');
    if (fs.existsSync(TAMPER)) {
      const rt = require('child_process').spawnSync(process.execPath, [TAMPER], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 24, timeout: 600000 });
      assert.equal(rt.status, 0, 'tamper-check.mjs:\n' + rt.stdout + rt.stderr);
      results.push(rt.stdout.trim().split('\n').pop());
    } else results.push('pdf-password: edited-file check not here (test data outside the published engine)');
  }
  function cropPdfNodeChecks() {
    // the Crop PDF engine in Node, read back with Poppler (tests/crop-pdf.mjs)
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'crop-pdf.mjs')], { encoding: 'utf8', env: { ...process.env, PDF_LIB: path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js') } });
    assert.equal(r.status, 0, 'tests/crop-pdf.mjs:\n' + r.stdout + r.stderr);
    results.push(r.stdout.trim().split('\n').pop());
  }
  function tiffNodeChecks() {
    // the TIFF to PDF engine in Node on research/tiff-to-pdf/make_samples.py's files, judged by research/tiff-to-pdf/check.py (Poppler and Pillow)
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'tiff.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
    assert.equal(r.status, 0, 'tests/tiff.mjs:\n' + r.stdout + r.stderr);
    results.push(r.stdout.trim().split('\n').pop());
  }
  function vcardNodeChecks() { // (its own section, so it runs with the VCF to Excel sections)
    // the VCF to Excel engine in Node on its made-up contact files and the 18 public samples, each copy judged by research/vcf-to-excel/check.py
    const rv = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'vcard.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 300000 });
    assert.equal(rv.status, 0, 'tests/vcard.mjs:\n' + rv.stdout + rv.stderr);
    results.push(rv.stdout.trim().split('\n').pop());
  }
  function xsltNodeChecks() { // XML + XSLT Viewer
    // file reading, the engine on the test set and its attack files, the safeHtml copy (tests/xslt-read.mjs)
    const rx = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'xslt-read.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 600000 });
    assert.equal(rx.status, 0, 'tests/xslt-read.mjs:\n' + rx.stdout + rx.stderr);
    results.push(rx.stdout.trim().split('\n').pop());
    // every notice and count of the mail engine is said by the page, or has a reason (Email File Viewer's too: this section runs for both)
    const cs = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'counts-said.test.mjs')], { encoding: 'utf8', timeout: 300000 });
    assert.equal(cs.status, 0, 'tests/counts-said.test.mjs:\n' + cs.stdout + cs.stderr);
    results.push(cs.stdout.trim().split('\n').pop());
  }
  function emailNodeChecks() { // Email File Viewer
    // the engine copy, the values the page shows (and their time on built inputs), the worker on the test and bad emails (tests/mail-view.mjs)
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'mail-view.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 600000 });
    assert.equal(r.status, 0, 'tests/mail-view.mjs:\n' + r.stdout + r.stderr);
    results.push(r.stdout.trim().split('\n').pop());
    // files with one kind of thing each, read again by an independent reader: each thing is shown, counted in a note or has a reason
    const rd = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'mail-dropped.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 300000 });
    assert.equal(rd.status, 0, 'tests/mail-dropped.mjs:\n' + rd.stdout + rd.stderr);
    results.push(...rd.stdout.trim().split('\n').slice(-2));
  }
  function pdfMetaNodeChecks() { // Remove PDF Metadata
    // its engine in Node on the test files of research/remove-pdf-metadata/make-samples.mjs: removed values found nowhere in the copies
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'pdf-meta.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 300000 });
    assert.equal(r.status, 0, 'tests/pdf-meta.mjs:\n' + r.stdout + r.stderr);
    results.push(r.stdout.trim().split('\n').pop());
  }
  function icsNodeChecks() { // ICS to CSV & Excel
    // the ICS to CSV & Excel engine in Node on its made-up calendar files and the public samples, several settings, each copy judged by research/ics-to-csv/check.py
    const ri = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'icalendar.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
    assert.equal(ri.status, 0, 'tests/icalendar.mjs:\n' + ri.stdout + ri.stderr);
    results.push(ri.stdout.trim().split('\n').pop());
  }
  function mp3TagsNodeChecks() { // Fix MP3 Tag Encoding
    // the reader copy = the engine's files; the made-up files and the engine's samples through the page's steps, judged by research/fix-mp3-tag-encoding/check.py; worst-case inputs
    const rm = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'mp3-tags.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
    assert.equal(rm.status, 0, 'tests/mp3-tags.mjs:\n' + rm.stdout + rm.stderr);
    results.push(rm.stdout.trim().split('\n').pop());
  }
  function carCsvNodeChecks() { // AT Protocol CAR to CSV
    // the reader, tables and copies in Node on the made-up repositories, every table and copy judged by research/atproto-car-to-csv/check.py
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'car-read.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
    assert.equal(r.status, 0, 'tests/car-read.mjs:\n' + r.stdout + r.stderr);
    results.push(r.stdout.trim().split('\n').pop());
  }
  function wordCommentsNodeChecks() { // Word Comments to Excel: tests/word-comments.mjs (copies of the docx engine's readers, every made-up document under four settings judged by research/word-comments-to-excel/check.py)
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'word-comments.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
    assert.equal(r.status, 0, 'tests/word-comments.mjs:\n' + r.stdout + r.stderr);
    results.push('word-comments-to-excel (Node): ' + r.stdout.trim().split('\n').join('; '));
  }
  function bookmarksNodeChecks() { // Bookmarks to CSV & Excel
    // the reader copy = the engine's files; the table, .xlsx and CSV in Node on the made-up files and the engine's samples, four choices each, judged by research/bookmarks-to-csv/check.py
    const rb = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'bookmarks.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
    assert.equal(rb.status, 0, 'tests/bookmarks.mjs:\n' + rb.stdout + rb.stderr);
    results.push(rb.stdout.trim().split('\n').pop());
  }
  function splitCsvNodeChecks() { // Split CSV for Excel
    // the Split CSV for Excel engine in Node, with 1,200,000 rows, each set of parts judged by research/split-csv-for-excel/check.py
    const rsc = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'csv-split.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 600000 });
    assert.equal(rsc.status, 0, 'tests/csv-split.mjs:\n' + rsc.stdout + rsc.stderr);
    results.push(rsc.stdout.trim().split('\n').pop());
  }
  function datesNodeChecks() { // (split out of sourceChecks so each runs with its tool's sections)
    // the Shift Photo Dates engine in Node on its development test files, seven settings, judged by research/shift-photo-dates/check.py
    const rd = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'photo-dates.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26 });
    assert.equal(rd.status, 0, 'tests/photo-dates.mjs:\n' + rd.stdout + rd.stderr);
    results.push(rd.stdout.trim().split('\n').pop());
  }
  // (out of datesNodeChecks 2026-12-01: there a change to the calculator or the notices ran them only with Shift Photo
  // Dates' sections, tests/scope.mjs reads which section names a test)
  // every tool's own reader on the shared hostile inputs (tests/hostile.mjs, TOOL_TESTS hostile), and the shared
  // helpers' own test (tests/harness.test.mjs: time ratios, counts said, declarations, live-site browsers block ads), and
  // the ad and statistics block in Chromium on a local page (tests/ad-block.test.cjs: its own browser, local hosts only),
  // and the words of the tool pages (tests/page-claims.test.mjs: limits against limits.csv, strong words with a basis),
  // and the string tables of tools.mjs (tests/tool-strings.test.mjs: no key written twice in one object), and the pattern
  // literals of src/ through a checker for time that grows faster than the text (tests/regex-scan.test.mjs), and the
  // functions that replaced such patterns: the same results, time in step (tests/linear-text.test.mjs)
  function toolHarnessChecks() {
    for (const t of ['harness.test.mjs', 'hostile.mjs', 'ad-block.test.cjs', 'page-claims.test.mjs', 'tool-strings.test.mjs', 'registration.test.mjs', 'regex-scan.test.mjs', 'linear-text.test.mjs']) {
      const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, t)], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 600000 });
      assert.equal(r.status, 0, `tests/${t}:\n` + r.stdout + r.stderr);
      results.push(r.stdout.trim().split('\n').pop());
    }
  }
  function noticesNodeChecks() {
    // third-party notices (scripts/notices.mjs, also enforced by build.mjs): the drift cases, then the built files
    const nt = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'notices.test.mjs')], { encoding: 'utf8' });
    assert.equal(nt.status, 0, 'tests/notices.test.mjs:\n' + nt.stdout + nt.stderr);
    const decl = JSON.parse(fs.readFileSync(path.join(ROOT, 'third-party.json'), 'utf8'));
    for (const f of [...decl.components.map((c) => c.publish), 'NOTICES.txt']) assert.ok(fs.statSync(path.join(DIST, 'vendor', f)).size > 0, `dist/vendor/${f}`);
    results.push(`notices (node): ${nt.stdout.trim().split('\n').pop()}; ${decl.components.length} license files + NOTICES.txt in dist/vendor/`);
  }
  function carNodeChecks() {
    // Korea Car Depreciation Chart in Node: every cell against the directive's PDF and the Busan CSV, years, rows, amounts, CSV, #
    const rcd = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'car-residual.mjs')], { encoding: 'utf8' });
    assert.equal(rcd.status, 0, 'tests/car-residual.mjs:\n' + rcd.stdout + rcd.stderr);
    results.push(rcd.stdout.trim().split('\n').pop());
  }

  // ---------- HWP Viewer (2026-11-30): the generated documents of research/hwp-viewer/make-files.mjs through the page ----------
  // (tests/hwp-read.mjs checks the reader in Node on the same files, against research/hwp-viewer/count.py). Here: what
  // the page says after choosing, the drawn text and tables against expected.json, document text that looks like
  // HTML stays text, the TXT, the CSV of a table and the ZIP of all tables (read back with Python zipfile), refusals in
  // words, a ZIP of documents, Copy text, printing, 0 requests, axe, keyboard only, phone widths, a document of 400
  // tables, the page text and the sentence Hancom's terms ask for.
  // HWP Viewer pages (2026-12-01): the styled test documents (one HWP 5, one HWPX, the same look) at four widths: the
  // pages come first, no sideways page scroll, no layout shift while opening, the look the file gives (landscape A5,
  // a page break and "page break before", character and paragraph shapes, cell lines and fill, a picture's size), a
  // font name with quotes and braces kept out of the CSS, the two columns on a wide screen, switching views.
  async function hwpPageChecks(open, said, runIt, out, blobOf) {
    const seen = [];
    for (const [w, h] of [[360, 740], [768, 1024], [1280, 800], [1920, 1080]]) for (const name of ['t5-styled.hwp', 'tx-styled.hwpx']) {
      const mob = w < 600;
      const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: mob, hasTouch: mob });
      await pg.evaluate(() => { window.__ls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__ls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
      await pg.setInputFiles('#file', path.join(HWP_DIR, name)); await said(pg);
      const ls0 = await pg.evaluate(() => window.__ls);
      assert.ok(/\bok\b/.test(await runIt(pg)), `${name} ${w} px`);
      const m = await WAIT.settled(pg, () => {
        const q = (sel) => document.querySelector(sel), cs = (e) => getComputedStyle(e);
        const pages = [...document.querySelectorAll('.hv-paper .hv-page')], r0 = pages[0].getBoundingClientRect();
        const span = (t) => [...document.querySelectorAll('.hv-paper span')].find((e) => e.textContent === t);
        const it = cs(span('italic red')), st = cs(span(' struck')), sup = cs(span('2'));
        const td = (t) => [...document.querySelectorAll('.hv-paper td')].find((e) => e.textContent === t);
        const filled = cs(td('filled')), wideCell = cs(td('wide cell')), table = q('.hv-paper .hv-table').getBoundingClientRect(), body = pages[0].querySelector('.hv-body').getBoundingClientRect();
        const img = q('.hv-paper img.hv-pic').getBoundingClientRect(), title = [...document.querySelectorAll('.hv-paper .hv-p')].find((e) => e.textContent === 'Styled title');
        const right = [...document.querySelectorAll('.hv-paper .hv-p')].find((e) => e.textContent === 'Right side');
        const hang = [...document.querySelectorAll('.hv-paper .hv-p')].find((e) => e.textContent.startsWith('Third page'));
        return { hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, ls: window.__ls, pages: pages.length, firsts: pages.map((p) => p.querySelector('.hv-p:not(:empty)').textContent.slice(0, 11)),
          landscape: Math.round(r0.width / r0.height * 1000) / 1000, fits: r0.right <= q('.hv-paper').getBoundingClientRect().right + 0.5,
          italic: [it.fontStyle, it.color, it.textDecorationLine], struck: st.textDecorationLine, sup: [sup.verticalAlign, sup.fontFamily], title: [cs(title).textAlign, cs(title).fontWeight], right: cs(right).textAlign,
          hang: ((c) => [c.textIndent, c.paddingLeft, c.lineHeight].map((v) => Math.round(parseFloat(v) / parseFloat(c.fontSize) * 100) / 100))(cs(hang)), /* lengths over the font size: the same with the sheet drawn smaller (zoom) */ filled: [filled.borderTopStyle, filled.borderTopColor, filled.backgroundColor, filled.verticalAlign, filled.borderBottomStyle], wide: [wideCell.verticalAlign, wideCell.borderLeftStyle, Math.round(parseFloat(wideCell.paddingLeft) / parseFloat(wideCell.fontSize) * 100) / 100],
          centred: Math.abs((table.left - body.left) - (body.right - table.right)) < 2, picture: Math.round(img.width / img.height * 100) / 100,
          wideLayout: q('.hv-doc').getBoundingClientRect().left > q('#run').getBoundingClientRect().right, rules: [...document.adoptedStyleSheets].flatMap((x) => [...x.cssRules]).map((r) => r.cssText).join('\n') };
      }, null, { minMs: 700 });
      const tag = `${name} at ${w} px`;
      assert.equal(m.hscroll, 0, `${tag}: sideways page scroll`);
      assert.ok(m.ls - ls0 < 0.001, `${tag}: layout shift ${m.ls - ls0} while opening`);
      assert.deepEqual(m.firsts, ['Styled titl', 'Second page', 'Third page,'], `${tag}: a sheet for the title page, the page break and the "page break before"`);
      assert.ok(Math.abs(m.landscape - 210 / 148) < 0.01 && m.fits, `${tag}: a landscape A5 sheet within the box (${m.landscape})`);
      assert.deepEqual(m.italic, ['italic', 'rgb(192, 0, 0)', 'underline'], tag); assert.equal(m.struck, 'line-through', tag);
      assert.equal(m.sup[0], 'super', tag);
      assert.ok(m.sup[1].startsWith('"Times New Roman", ') && m.sup[1].includes('BadFont/stylex') && !/[<>{};]/.test(m.sup[1].replace(/, /g, ' ')), `${tag}: font names, cleaned: ${m.sup[1]}`);
      assert.ok(!/<\/style|\{x/.test(m.rules) && !m.rules.includes('BadFont;'), `${tag}: the file's font name added nothing to the CSS`);
      assert.deepEqual(m.title, ['center', '700'], tag); assert.equal(m.right, 'right', tag);
      assert.deepEqual(m.hang, [-1, 3, 2], `${tag}: hanging indent 10 pt, left 20 pt + 10 pt, 200 % line spacing, at 10 pt type: ${JSON.stringify(m.hang)}`);
      assert.deepEqual(m.filled, ['double', 'rgb(255, 0, 0)', 'rgb(255, 242, 204)', 'top', 'solid'], `${tag}: cell lines and fill`);
      assert.deepEqual(m.wide, ['bottom', 'solid', 0.51], `${tag}: cell alignment, line, margin 510 HWPUNIT at 10 pt type: ${JSON.stringify(m.wide)}`);
      assert.ok(m.centred, `${tag}: table centred`); assert.equal(m.picture, 2, `${tag}: the picture at the document's 2:1`);
      assert.equal(m.wideLayout, w >= 1000, `${tag}: two columns from 1000 px`);
      if (w === 1280) { // Text only and back
        await pg.click('input[name=hv-view][value=text]'); await pg.waitForSelector('.hv-flow:not([hidden])');
        assert.ok(await pg.evaluate(() => document.querySelector('.hv-paper').hidden && document.querySelector('.hv-flow').textContent.includes('plain italic red struck x2')), `${tag}: Text only`);
        await pg.click('input[name=hv-view][value=pages]');
        assert.ok(await pg.evaluate(() => !document.querySelector('.hv-paper').hidden && document.querySelector('.hv-flow').hidden), `${tag}: back to the pages`);
      }
      seen.push(`${w}:${(m.ls - ls0).toFixed(4)}`);
      await ctx.close();
    }
    { // white text: kept white on a dark fill the page draws (a table's own fill, a cell's); shown black where the ground
      // drawn is the paper or a light colour under a picture fill the page does not draw; the count in the status line
      const exp = JSON.parse(fs.readFileSync(path.join(HWP_DIR, 'expected.json'), 'utf8'))['tx-ink.hwpx'].ink;
      const [ctx, pg] = await open({ viewport: { width: 1280, height: 800 } });
      await pg.setInputFiles('#file', path.join(HWP_DIR, 'tx-ink.hwpx')); await said(pg);
      const st = await runIt(pg);
      assert.ok(st.includes(`shown in black on the pages, because the dark ground behind them (such as a picture) is not drawn: ${exp.count}.`), 'white text note: ' + st);
      const c = await pg.evaluate((names) => Object.fromEntries(names.map((n) => { const e = [...document.querySelectorAll('.hv-paper .hv-p')].find((x) => x.textContent === n); return [n, getComputedStyle(e).color]; })), [...exp.black, ...exp.white]);
      for (const n of exp.black) assert.equal(c[n], 'rgb(0, 0, 0)', `"${n}" shown in black`);
      for (const n of exp.white) assert.equal(c[n], 'rgb(255, 255, 255)', `"${n}" stays white on its drawn dark fill`);
      const tables = await pg.$$eval('.hv-paper table.hv-table', (l) => l.map((t) => [getComputedStyle(t).backgroundColor, getComputedStyle(t).borderTopStyle]));
      assert.deepEqual(tables.slice(0, 2), [['rgb(31, 56, 100)', 'solid'], ['rgb(255, 231, 102)', 'solid']], 'a table\'s own lines and fill: ' + JSON.stringify(tables));
      // the PNG picture fill drawn as the table's background (a blob: URL), stretched; the WMF one not drawn
      const bg = await pg.evaluate((n) => { const p = [...document.querySelectorAll('.hv-paper .hv-p')].find((x) => x.textContent === n); const t = p.closest('table'), c = getComputedStyle(t); return [c.backgroundImage.slice(0, 10), c.backgroundSize, c.backgroundRepeat, [...document.querySelectorAll('.hv-paper td, .hv-paper table')].filter((e) => getComputedStyle(e).backgroundImage !== 'none').length]; }, exp.drawnFill);
      assert.deepEqual(bg, ['url("blob:', '100% 100%', 'no-repeat', 1], 'picture fill: ' + JSON.stringify(bg));
      // tables measured from the paper: on the paper (the wider one drawn smaller), nothing scrolls sideways
      const pl = await pg.evaluate((ends) => ends.map((n) => { const p = [...document.querySelectorAll('.hv-paper .hv-p')].find((x) => x.textContent.endsWith(n)); const w = p.closest('.hv-wrap'), page = p.closest('.hv-page').getBoundingClientRect(), r = w.querySelector('table').getBoundingClientRect(), tr = p.getBoundingClientRect();
        const sheet = p.closest('.hv-page');
        return { inside: r.left >= page.left - 0.5 && r.right <= page.right + 0.5, atEdge: Math.abs(r.left - page.left) < 2, scroll: w.scrollWidth - w.clientWidth, sheet: sheet.scrollWidth - sheet.clientWidth, textIn: tr.right <= r.right + 0.5, zoom: +getComputedStyle(w.querySelector('table')).zoom }; }), exp.paperTables);
      assert.ok(pl.every((x) => x.inside && x.atEdge && x.scroll <= 1 && x.sheet <= 0 && x.textIn) /* the box around a table does not scroll (overflow visible); 1 px is the table's outer line, drawn past its columns */ && pl[0].zoom > 0.99 && pl[1].zoom < 0.98, 'tables measured from the paper: ' + JSON.stringify(pl));
      assert.ok(st.includes('One table is drawn smaller to fit the page.'), 'drawn-smaller note: ' + st);
      assert.equal(await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth), 0, 'no sideways page scroll');
      await ctx.close();
    }
    { // a title and a long table: split between rows over the sheets, the first rows on the first sheet under the title,
      // every row once, the rows of a cell merged down kept together, the title row drawn again (aria-hidden copies),
      // the text of the pages (without those copies) = the TXT
      const exp = JSON.parse(fs.readFileSync(path.join(HWP_DIR, 'expected.json'), 'utf8'))['tx-long.hwpx'].long;
      for (const [w, h] of [[1280, 800], [360, 740]]) {
        const mob = w < 600, [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: mob, hasTouch: mob });
        await pg.setInputFiles('#file', path.join(HWP_DIR, 'tx-long.hwpx')); await said(pg);
        assert.ok(/\bok\b/.test(await runIt(pg)));
        const txt = (await blobOf(pg, await pg.$eval('#output a.dl', (a) => a.href))).toString('utf8');
        const m = await pg.evaluate((n) => {
          const sheets = [...document.querySelectorAll('.hv-paper .hv-page')];
          const rowSheet = {}; sheets.forEach((p, i) => { for (const tr of p.querySelectorAll('tr:not(.hv-repeat)')) { const k = tr.cells[0] && tr.cells[0].textContent; if (/^Row \d+$/.test(k)) (rowSheet[k] ||= []).push(i); } });
          const shown = (e) => { const c = e.cloneNode(true); for (const x of c.querySelectorAll('[aria-hidden="true"]')) x.remove(); return c.textContent; };
          return { sheets: sheets.length, first: sheets[0].textContent.includes('Line 3 of the title') && rowSheet['Row 1'] && rowSheet['Row 1'][0] === 0, rows: Array.from({ length: n }, (_, i) => (rowSheet[`Row ${i + 1}`] || []).length), rowSheet,
            heads: sheets.map((p) => [...p.querySelectorAll('tr')].filter((tr) => tr.cells[0] && tr.cells[0].textContent === 'Head A').map((tr) => tr.getAttribute('aria-hidden') || 'first')), text: shown(document.querySelector('.hv-paper')) };
        }, exp.rows);
        const tag = `tx-long.hwpx at ${w} px`;
        assert.ok(m.sheets >= 3 && m.first, `${tag}: the table starts on the first sheet under the title (${m.sheets} sheets)`);
        assert.ok(m.rows.every((k) => k === 1), `${tag}: every row once ${JSON.stringify(m.rows)}`);
        assert.ok(new Set(exp.merged.map((r) => m.rowSheet[`Row ${r}`][0])).size === 1, `${tag}: rows ${exp.merged} (a merged cell) on one sheet`);
        const withTable = m.heads.filter((x, i) => Object.values(m.rowSheet).some((v) => v[0] === i));
        assert.ok(withTable[0][0] === 'first' && withTable.slice(1).every((x) => x.length === 1 && x[0] === 'true'), `${tag}: title row drawn again on each sheet as an aria-hidden copy ${JSON.stringify(m.heads)}`);
        assert.equal(m.text.replace(/\s/g, ''), txt.replace(/\s/g, ''), `${tag}: the text of the pages without the copies = the TXT`);
        await ctx.close();
      }
    }
    { // HWP 5: a picture fill in a cell, and a table measured from the paper wider than it
      const [ctx, pg] = await open({ viewport: { width: 1280, height: 800 } });
      await pg.setInputFiles('#file', path.join(HWP_DIR, 't5-fill.hwp')); await said(pg);
      assert.ok(/\bok\b/.test(await runIt(pg)));
      const m = await pg.evaluate(() => { const cell = [...document.querySelectorAll('.hv-paper td')].find((x) => x.textContent === 'over a picture'); const p = [...document.querySelectorAll('.hv-paper .hv-p')].find((x) => x.textContent.endsWith('END3')); const page = p.closest('.hv-page').getBoundingClientRect(), r = p.closest('table').getBoundingClientRect();
        return [getComputedStyle(cell).backgroundImage.slice(0, 10), getComputedStyle(cell).backgroundSize, r.left >= page.left - 0.5 && r.right <= page.right + 0.5, p.getBoundingClientRect().right <= r.right + 0.5]; });
      assert.deepEqual(m, ['url("blob:', '100% 100%', true, true], 't5-fill.hwp: ' + JSON.stringify(m));
      await ctx.close();
    }
    { // choosing Text only while a long document's pages are still being drawn (review 2026-12-01: an exception), then Pages
      const [ctx, pg] = await open({ viewport: { width: 1280, height: 800 } });
      await pg.setInputFiles('#file', path.join(HWP_DIR, 'big.hwpx')); await said(pg);
      await pg.click('#run'); await pg.waitForSelector('input[name=hv-view][value=text]', { timeout: 60000 });
      await pg.click('input[name=hv-view][value=text]');
      await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
      assert.ok(await pg.$eval('#status', (e) => e.className.includes('ok')), 'big.hwpx with Text only chosen while drawing');
      await pg.waitForSelector('.hv-flow:not([hidden])', { timeout: 60000 });
      await pg.click('input[name=hv-view][value=pages]');
      const m = await pg.evaluate(() => ({ sheets: document.querySelectorAll('.hv-paper .hv-page').length, stage: document.querySelectorAll('.hv-stage').length, paper: !document.querySelector('.hv-paper').hidden }));
      assert.ok(m.sheets >= 300 && m.stage === 0 && m.paper, 'pages after switching while drawing (the page breaks still made, not one long sheet): ' + JSON.stringify(m));
      await ctx.close();
      out.push(`white text black on the paper and on fills not drawn, white on drawn dark fills and drawn picture fills, a table's own lines and fill; PNG picture fills drawn (HWPX table, HWP 5 cell), WMF not; tables measured from the paper kept on it, one wider drawn smaller; a long table under a title split between rows at 1280 and 360 px, every row once, a merged block kept together, its title row repeated as an aria-hidden copy, page text = TXT; Text only chosen while 400 tables were drawn: no error, ${m.sheets} sheets`);
    }
    out.push(`pages of the styled HWP 5 and HWPX documents at 360, 768, 1280 and 1920 px: no sideways scroll, layout shift while opening ${seen.join(' ')}, landscape A5, 3 sheets, shapes, cell lines and fill, picture size, clean font names, two columns from 1000 px, Text only and back`);
  }
  async function hwpChecks() {
    const { spawnSync, execFileSync } = require('child_process'); const os = require('os');
    const EXP = JSON.parse(fs.readFileSync(path.join(HWP_DIR, 'expected.json'), 'utf8'));
    const REFUSE = { password: /is protected with a password\. This tool has no password field/, distribution: /is a distribution document/, 'not-hwp': /is not an HWP or HWPX document/, 'not-hwpx': /is a ZIP file with no HWP or HWPX document in it/, hwp3: /is in the older HWP 3 format/, empty: /is empty \(0 bytes\)/, 'cut|damaged': /looks cut off|could not be read/, 'cfb-other': /is a compound file of another program \(such as an old \.doc or \.xls file\), not an HWP document/ };
    const out = [], tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-hwp-out-'));
    const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`hwp-viewer: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`hwp-viewer: ${m.text()}`); });
      pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
      await pg.goto(`${base}/en/hwp-viewer/`, { waitUntil: 'networkidle' }); return [ctx, pg]; };
    const said = async (pg) => { for (let i = 0; i < 300; i++) { const t = await pg.$eval('#options', (e) => (e.querySelector('.hv-info, .hv-err') || {}).textContent || ''); if (t) return t; await pg.waitForTimeout(50); } return ''; }; /* CSP: no waitForFunction */
    const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
    const runIt = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => e.className + ' ' + e.textContent); };
    { // the reader in Node (with the public samples when HWP_SAMPLES is set)
      const r = spawnSync(process.execPath, [path.join(__dirname, 'hwp-read.mjs')], { encoding: 'utf8' });
      assert.equal(r.status, 0, 'tests/hwp-read.mjs:\n' + r.stdout + r.stderr);
      out.push(r.stdout.trim().split('\n').pop());
    }
    const docCheck = async (pg, name, exp) => {
      const d = await pg.evaluate(() => { const doc = document.querySelector('.hv-doc'); const size = (re) => { const p = [...doc.querySelectorAll('.hv-p')].find((e) => re.test(e.textContent)); return p ? parseFloat(getComputedStyle(p.querySelector('span') || p).fontSize) : 0; };
        return { paper: doc.classList.contains('hv-paper') && !doc.hidden && document.querySelectorAll('.hv-page').length > 0 && document.querySelector('input[name=hv-view][value=pages]').checked && !document.querySelector('.hv-flow'), text: doc.textContent, tables: doc.querySelectorAll('.hv-table').length - doc.querySelectorAll('.hv-cont > .hv-table').length, tds: doc.querySelectorAll('.hv-table td').length - doc.querySelectorAll('.hv-repeat td').length, /* a table split over sheets is one table; its title rows drawn again are copies */ titleRatio: size(/^Report title/) / (size(/^Filler paragraph 1 /) || 1), imgs: [...document.querySelectorAll('#output img, #filelist img, #options img')].map((i) => [i.className, i.src.slice(0, 5), i.alt]), bad: document.querySelectorAll('#output script, #output iframe, #output object, #output [onerror]').length + [...document.querySelectorAll('#output [style*="url"]')].filter((e) => e.getAttribute('style').replace(/url\("blob:[^"\s]+"\)/g, '').includes('url')).length, /* a url in a style only as a picture fill's object URL */ lang: doc.lang }; });
      assert.ok(d.paper, `${name}: the pages are the first view`);
      assert.equal(d.tables, exp.tables.length, `${name}: tables drawn`);
      assert.equal(d.tds, exp.tables.reduce((s, t) => s + t[2], 0), `${name}: table cells drawn`);
      for (const x of exp.has) assert.ok(d.text.includes(x), `${name}: page lacks ${JSON.stringify(x)}`);
      for (const x of exp.hasNot) assert.ok(!d.text.includes(x), `${name}: page shows ${JSON.stringify(x)}`);
      assert.equal(d.imgs.length, exp.picturesShown, `${name}: pictures ${JSON.stringify(d.imgs)}`);
      assert.ok(d.imgs.every(([c, src, alt]) => c === 'hv-pic' && src === 'blob:' && /^Picture \d+ from the document$/.test(alt)), `${name}: only the document's pictures are images ${JSON.stringify(d.imgs)}`);
      assert.equal(d.bad, 0, `${name}: markup from the document`);
      if (exp.heading) assert.ok(d.titleRatio > 1.9, `${name}: the 20 pt title is drawn twice the 10 pt body size on the pages (${d.titleRatio})`);
      return d;
    };
    for (const [name, exp] of Object.entries(EXP)) { // every file alone, with the default settings
      if (name === 'big.hwpx' || name === 'big-rows.hwpx') continue;
      const [ctx, pg] = await open();
      const reqs = []; pg.on('request', (r) => { if (/^https?:/.test(r.url())) reqs.push(r.url()); });
      await pg.setInputFiles('#file', path.join(HWP_DIR, name));
      const line = await said(pg);
      if (exp.refuse) {
        assert.ok(line.includes(name) && REFUSE[exp.refuse].test(line), `${name} after choosing: ${line}`);
        const st = await runIt(pg);
        assert.ok(/\berr\b/.test(st) && st.includes(name) && REFUSE[exp.refuse].test(st), `${name}: ${st}`);
        assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, `${name}: no download`);
        await ctx.close(); continue;
      }
      if (exp.kind === 'zip') {
        assert.ok(line.startsWith(`${name} is a ZIP file with 2 HWP or HWPX documents in it.`), `${name}: ${line}`);
        assert.deepEqual(await pg.$$eval('#hv-doc option', (l) => l.map((o) => o.textContent)), exp.docs, `${name}: documents listed`);
        let st = await runIt(pg);
        assert.ok(/\bok\b/.test(st), `${name} first: ${st}`);
        await docCheck(pg, name + ' (first)', exp.first);
        await pg.selectOption('#hv-doc', '1'); st = await runIt(pg);
        assert.ok(/\bok\b/.test(st) && (await pg.$eval('.hv-summary', (e) => e.textContent)).startsWith('둘째 서식.hwp: HWP 5 document (format version 5.1.0.1), '), `${name} second: ${st}`);
        assert.equal(await pg.$$eval('#output a.dl', (l) => l[0].getAttribute('download')), '둘째 서식.txt', `${name}: TXT named after the document in the ZIP`);
        assert.deepEqual(reqs, [], `${name}: requests`);
        await ctx.close(); continue;
      }
      assert.ok(line.startsWith(`${name}: ${exp.kind === 'hwp5' ? 'an HWP document (the binary HWP 5 format).' : 'an HWPX document.'}`), `${name} after choosing: ${line}`);
      if (name === 't5-misnamed.hwpx') assert.ok(line.endsWith('Its name ends in .hwpx, but it is an HWP 5 file; it opens all the same.'), line);
      const st = await runIt(pg);
      assert.ok(/\bok\b/.test(st), `${name}: ${st}`);
      if (exp.equations.length) assert.ok(st.includes(`Equations: ${exp.equations.length}, shown as the script they are written in, not drawn.`), `${name}: ${st}`);
      if (exp.pictures > exp.picturesShown) assert.ok(/Pictures not shown: 1, in a format browsers do not draw/.test(st) || /Pictures not shown: 1/.test(await pg.$eval('#output', (e) => e.textContent)), `${name}: ${st}`);
      await docCheck(pg, name, exp);
      const links = await pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
      const stem = name.replace(/\.[^.]+$/, '');
      assert.equal(links[0][0], `${stem}.txt`, `${name}: TXT first`);
      const txt = (await blobOf(pg, links[0][1])).toString('utf8');
      for (const x of exp.has) assert.ok(txt.includes(x), `${name}: TXT lacks ${JSON.stringify(x)}`);
      for (const x of exp.hasNot) assert.ok(!txt.includes(x), `${name}: TXT has ${JSON.stringify(x)}`);
      if (exp.csv) { // the CSV of table 1 (its button), and every table's CSV in the ZIP (read with Python zipfile)
        assert.equal(links[1][0], `${stem}-tables.zip`, `${name}: ZIP of the tables`);
        const z = otherUnzip(await blobOf(pg, links[1][1]));
        assert.ok(!z.bad && z.names.length === exp.tables.length, `${name}: ZIP ${JSON.stringify(z.names)}`);
        exp.csv.forEach((c, i) => assert.equal(z.sha[`${stem}-table-${i + 1}.csv`], sha256(Buffer.from(c, 'utf8')), `${name}: table ${i + 1} in the ZIP`));
        await pg.check('input[name=hv-view][value=text]'); await pg.waitForSelector('.hv-flow:not([hidden]) .hv-csv[data-table="1"]');
        assert.ok(await pg.$eval('.hv-paper', (e) => e.hidden), `${name}: Text only hides the pages`);
        if (exp.heading) assert.deepEqual(await pg.$$eval('.hv-flow .hv-h1', (l) => l.map((e) => e.textContent)), [exp.heading], `${name}: Text only marks the large title only`);
        const [dl] = await Promise.all([pg.waitForEvent('download'), pg.click('.hv-csv[data-table="1"]')]);
        const f = path.join(tmp, dl.suggestedFilename()); await dl.saveAs(f);
        assert.equal(dl.suggestedFilename(), `${stem}-table-1.csv`);
        assert.equal(fs.readFileSync(f, 'utf8'), exp.csv[0], `${name}: Save as CSV of table 1`);
        const s2 = await pg.$eval('#status', (e) => e.textContent);
        assert.ok(s2.startsWith(`Table 1 saved as ${stem}-table-1.csv.`) && s2.includes('cells start with =, +, - or @, so they got an apostrophe in front'), `${name}: ${s2}`);
      }
      assert.deepEqual(reqs, [], `${name}: requests from choosing to saving`);
      await ctx.close();
    }
    out.push(`${Object.keys(EXP).length - 1} test files alone: the line after choosing, tables and cells drawn, text (HTML-like text as text, headers and the other branch left out), pictures, TXT, CSV of table 1 and the ZIP of all tables byte for byte, refusals in words, a ZIP of 2 documents, 0 requests`);
    { // Copy text puts the TXT on the clipboard; printing gives the document only; axe light and dark with a document
      const [ctx, pg] = await open({ permissions: ['clipboard-read', 'clipboard-write'] });
      await pg.setInputFiles('#file', path.join(HWP_DIR, 'tx-basic.hwpx')); await said(pg);
      assert.ok(/\bok\b/.test(await runIt(pg)));
      const txt = (await blobOf(pg, await pg.$eval('#output a.dl', (a) => a.href))).toString('utf8');
      const before = await pg.$eval('#status', (e) => e.textContent);
      await pg.click('#hv-copy');
      // (the status is set once the clipboard write has finished, after the click: waited for, then the same asserts)
      await WAIT.until(pg, (b) => document.getElementById('status').textContent !== b, 'the status after Copy text', 15000, before).catch(() => {});
      const st = await pg.$eval('#status', (e) => e.textContent);
      assert.equal(await pg.evaluate(() => navigator.clipboard.readText()), txt, 'Copy text = the TXT');
      assert.equal(st, `Copied the text (${[...txt].length.toLocaleString('en-US')} characters) to the clipboard.`, st);
      const axeSrc = fs.readFileSync(AXE, 'utf8');
      for (const scheme of ['light', 'dark']) {
        await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${scheme} hwp-viewer with a document: ${v.join(' | ')}`);
      }
      await pg.emulateMedia({ media: 'print', colorScheme: 'light' });
      const pdf = path.join(tmp, 'print.pdf'); await pg.pdf({ path: pdf, format: 'A4' });
      const printed = execFileSync('pdftotext', ['-enc', 'UTF-8', pdf, '-'], { encoding: 'utf8' });
      for (const x of ['Report title', 'Before the table', 'Tall A', 'Wide B+C', 'n1', 'The note text']) assert.ok(printed.includes(x), 'print lacks ' + x);
      for (const x of ['Open document', 'Save as CSV', 'Copy text', 'Choose a file', 'All tools by type', 'HWP Viewer']) assert.ok(!printed.includes(x), 'print has ' + x);
      const pr = await pg.evaluate(() => { const p = document.querySelector('.hv-page'), cs = getComputedStyle(p); return { page: [...document.adoptedStyleSheets].flatMap((x) => [...x.cssRules]).filter((r) => r instanceof CSSPageRule).map((r) => r.cssText), zoom: cs.zoom, shadow: cs.boxShadow, pad: cs.paddingTop, minH: cs.minHeight }; });
      assert.ok(pr.page.some((t) => /^@page \{ size: 210mm 297mm; margin: 35mm 30mm 30mm; \}$/.test(t)), 'print: @page of the default A4 paper (top margin + header 35 mm, bottom + footer 30 mm) ' + JSON.stringify(pr.page));
      assert.deepEqual([pr.zoom, pr.shadow, pr.pad, pr.minH], ['1', 'none', '0px', '0px'], 'print: sheets lose their screen size, zoom and shadow');
      await ctx.close();
      out.push('Copy text = TXT; axe 0 light/dark with a document; printed PDF holds the document only, on an @page of the paper, sheets without screen zoom or shadow');
    }
    { // keyboard only: Tab to the picker, Enter, choose; Tab to Open document, Enter; Tab reaches the TXT download
      const [ctx, pg] = await open(); const pk = pickers(pg);
      let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 40, 'keyboard: picker not reached');
      const [fc] = await Promise.all([pk.next(), pg.keyboard.press('Enter')]);
      await fc.setFiles([path.join(HWP_DIR, 'tz-forms.zip')]); await said(pg);
      const seen = [];
      tabs = 0; while (tabs++ < 20 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
      assert.ok(tabs < 20 && seen.includes('hv-doc'), 'keyboard: the document choice and Open document reached ' + seen);
      await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 10, 'keyboard: download not reached');
      await ctx.close();
      out.push('keyboard only: choose (Enter), the document in the ZIP, Open document (Enter), TXT reached by Tab');
    }
    for (const [w, h] of [[360, 740], [320, 640]]) { // phone widths: a wide table scrolls in its own box, which can be focused; no sideways page scroll; axe
      const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
      const long = 'a-very-long-document-name-without-spaces-from-a-public-portal-' + 'x'.repeat(120) + '.hwpx';
      await pg.setInputFiles('#file', [{ name: long, mimeType: '', buffer: fs.readFileSync(path.join(HWP_DIR, 'tx-wide.hwpx')) }]); await said(pg);
      assert.equal(await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth), 0, `hwp-viewer ${w} px after choosing`);
      await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await WAIT.settled(pg, () => document.scrollingElement.scrollWidth - document.documentElement.clientWidth, null, { minMs: 300 }), 0, `hwp-viewer ${w} px, pages`);
      await pg.tap('input[name=hv-view][value=text]'); await pg.waitForSelector('.hv-flow:not([hidden]) .hv-wrap');
      const m = await WAIT.settled(pg, () => { const wr = document.querySelector('.hv-flow .hv-wrap'); return { hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, wide: wr.scrollWidth > wr.clientWidth, tab: wr.getAttribute('tabindex'), name: wr.getAttribute('aria-label') }; }, null, { minMs: 300 });
      assert.deepEqual(m, { hscroll: 0, wide: true, tab: '0', name: 'Table 1' }, `hwp-viewer ${w} px after opening: ${JSON.stringify(m)}`);
      await pg.evaluate(fs.readFileSync(AXE, 'utf8'));
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe hwp-viewer ${w} px with a wide table: ${v.join(' | ')}`);
      await ctx.close();
    }
    out.push('360 and 320 px: pages and Text only without sideways page scroll; in Text only a wide table scrolls in a focusable box named Table 1 (long name, no type given: accepted by .hwpx), axe 0');
    await hwpPageChecks(open, said, runIt, out, blobOf);
    { // a file name and document text that look like HTML stay text
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(1)>.hwpx', mimeType: 'application/hwp+zip', buffer: fs.readFileSync(path.join(HWP_DIR, 'tx-basic.hwpx')) }]);
      assert.ok((await said(pg)).startsWith('<img src=x onerror=alert(1)>.hwpx: an HWPX document.'), 'file name as text');
      assert.ok(/\bok\b/.test(await runIt(pg)));
      assert.ok((await pg.$eval('.hv-summary', (e) => e.textContent)).startsWith('<img src=x onerror=alert(1)>.hwpx: HWPX document, '), 'summary: file name as text');
      assert.equal(await pg.$$eval('img:not(.hv-pic)', (l) => l.length), 0, 'file name or document text became markup');
      await ctx.close();
    }
    { // 400 tables, 6,000 paragraphs: all drawn, the page not blocked by one long task
      const [ctx, pg] = await open();
      await pg.evaluate(() => { window.__lt = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(e.duration); }).observe({ type: 'longtask' }); });
      await pg.setInputFiles('#file', path.join(HWP_DIR, 'big.hwpx')); await said(pg);
      const t0 = Date.now(); const st = await runIt(pg); const ms = Date.now() - t0;
      const m = await pg.evaluate(() => ({ tables: document.querySelectorAll('.hv-doc .hv-table').length - document.querySelectorAll('.hv-doc .hv-cont > .hv-table').length, tds: document.querySelectorAll('.hv-doc td').length - document.querySelectorAll('.hv-doc .hv-repeat td').length, lt: Math.round(Math.max(0, ...window.__lt)) }));
      assert.ok(/\bok\b/.test(st) && m.tables === 400 && m.tds === 38400, `big.hwpx: ${st} ${JSON.stringify(m)}`);
      assert.ok(m.lt < 500, `big.hwpx: a main-thread task of ${m.lt} ms while opening (all tables laid out at once?)`);
      await ctx.close();
      out.push(`400 tables / 38,400 cells drawn in ${ms} ms, longest task ${m.lt} ms`);
    }
    { // page text: the limit line, the sentence Hancom's terms ask for (in Korean, marked as Korean), buttons named as on the page
      const html = await (await fetch(`${base}/en/hwp-viewer/`)).text();
      const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
      assert.ok(html.includes('<p class="tool-limit">Shows pages with the paper size, margins, fonts and table lines the file gives, but lines and pages can break in other places than in Hangul, and equations show as their script.</p>'), 'hwp-viewer: one-line limit above the tool');
      const HANCOM = '본 제품은 한컴의 HWP 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.';
      assert.ok(html.includes(`<p class="credit"><span lang="ko">${HANCOM}</span>`), 'hwp-viewer: the Hancom sentence under the tool, marked lang="ko"');
      assert.ok(html.includes(`<span lang="ko">${HANCOM}</span>`) && html.split(HANCOM).length === 3, 'hwp-viewer: the Hancom sentence in the help text too');
      assert.ok((await (await fetch(`${base}/en/about/`)).text()).includes(`<span lang="ko">${HANCOM}</span>`), 'about page: the Hancom sentence');
      for (const f of ['src/hwp-read.js', 'src/tools/hwp-viewer.js']) assert.ok(fs.readFileSync(path.join(ROOT, f), 'utf8').includes(HANCOM), f + ': the Hancom sentence in the source');
      for (const must of ['Choose a file', 'Open document', 'Text (TXT)', 'All tables as CSV (ZIP)', 'Copy text', 'Print or save as PDF', 'Save as CSV', 'Document in the ZIP', 'Chromium 128', 'not made by Hancom', 'distribution documents', 'byte order mark'])
        assert.ok(text.includes(must), `hwp-viewer page: missing "${must}"`);
      const { UI: UU } = await import(path.join(ROOT, 'tools.mjs'));
      const me = TOOLS.find((x) => x.id === 'hwp-viewer');
      for (const k of ['hvTxt', 'hvAllCsv', 'hvCopy', 'hvPrint', 'hvCsv', 'hvDocLabel', 'hvViewPages', 'hvViewText']) assert.ok(text.includes(me.strings.en[k]), `page text names the button ${me.strings.en[k]}`);
      assert.ok(text.includes(me.run.en), 'page names Open document');
      const banned = /\b(never|always|best|guarantee[sd]?|safe(ly)?|100 ?%|only tool|the only|the first (tool|site|browser|way)|unique|unlimited|no (file )?size limit|popular|most people|everyone|official|partner)\b/i;
      const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<p class="tool-limit">([\s\S]*?)<\/p>/, /<p class="credit">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ');
      assert.ok(own.length > 3000, 'hwp-viewer: page text found');
      const strs = Object.values(me.strings.en).join(' ') + ' ' + [me.short.en, me.title.en, me.description.en, me.limit.en, me.credit.en].join(' ');
      assert.ok(!banned.test(own) && !banned.test(strs), 'hwp-viewer page: claim not backed by the tests: ' + ((own + ' ' + strs).match(banned) || [])[0]);
      void UU;
      out.push('page: limit line, Hancom sentence (lang="ko") under the tool, in the help, on the about page and in both scripts; button names; no banned words');
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    results.push('hwp-viewer: ' + out.join('; '));
  }

  // A file chosen while the page's scripts are still downloading (slow connection) must not be lost: on 2026-11-28 a test
  // found the choice dropped and Start never available on all 7 tools (scripts held 4 s). Here every
  // script is held until the file has been set, then the tool must list the file, offer Start and finish a run.
  async function earlyPickChecks() {
    assert.deepEqual(Object.keys(TOOL_TESTS).sort(), [...TOOL_IDS].sort(), 'early pick: every tool');
    // tools.mjs RESULTS preview: what must be on the screen in the tool box (section.tool) after one run; null for 'none'
    // (pictures and pages: at least 24 x 24 px, the size the 2026-12-01 result sweep counted). Counted inside an element
    // marked data-result-preview (src/result-preview.js and the tools' own previews of the result), so pictures of the
    // input (a file list's thumbnails) do not count. OLD_WAY: tools whose preview has no mark yet, still counted over the
    // whole tool box (review of 2026-12-01, item 5); this list may only get shorter.
    const OLD_WAY = ['merge-pdf', 'organize-pdf', 'split-long-pdf-page', 'crop-image', 'hwp-viewer'];
    async function previewShown(pg, id) {
      const want = RESULTS[id].preview;
      if (want === 'none') return null;
      const probe = () => pg.evaluate(([want, old]) => {
        const tool = document.querySelector('section.tool') || document.querySelector('main');
        const marked = [...tool.querySelectorAll('[data-result-preview]')].filter((e) => e.dataset.resultPreview === want);
        if (!old && want !== 'table') { if (!marked.length) return 0; }
        const box = old || want === 'table' ? tool : { querySelectorAll: (q) => marked.flatMap((m) => [...m.querySelectorAll(q)]) };
        const big = (e) => { const r = e.getBoundingClientRect(); return r.width >= 24 && r.height >= 24; };
        if (want === 'pages') return [...box.querySelectorAll('img, canvas, .hv-page')].filter(big).length;
        if (want === 'image') return [...box.querySelectorAll('img, canvas')].filter(big).length;
        if (want === 'table') return [...box.querySelectorAll('table')].filter((t) => t.rows.length >= 2 && big(t)).length;
        if (want === 'audio') return [...box.querySelectorAll('audio')].filter((a) => a.src || a.querySelector('source')).length + box.querySelectorAll('button.rp-play, button.wav-listen').length; // an <audio> with a source, src/result-preview.js's Play button (Web Audio), or Repair WAV's Listen button (an <audio> on the link's Blob once pressed; the CSP has media-src blob: since 2026-12-11)
        if (want === 'text') return [...box.querySelectorAll('#output pre, #output textarea')].filter((e) => (e.value || e.textContent).trim()).length;
        if (want === 'cards') return [...box.querySelectorAll('.rp-card')].filter(big).length; // contact cards read back from the vCard text (Excel to VCF)
        if (want === 'frame') return [...box.querySelectorAll('iframe[data-shown="1"]:not([hidden])')].filter((e) => big(e) && e.dataset.shown === '1').length; // the result drawn in its sandboxed frame (XML + XSLT Viewer, Email File Viewer)
        return -1;
      }, [want, OLD_WAY.includes(id)]);
      let n = 0;
      for (let t = Date.now(); Date.now() - t < 10000; await pg.waitForTimeout(100)) { n = await probe(); if (n !== 0) break; }
      assert.ok(n > 0, `${id}: tools.mjs RESULTS says preview '${want}', but after a run the tool box shows none (${n})`);
      return `${id} ${want} ${n}`;
    }
    const out = [], shown = [];
    for (const id of TOOL_IDS) { const files = toolFiles(id, 'early');
      if (!runsTool(id)) continue; // (a scope's tools only: E2E_SCOPE)
      const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`${id} early pick: ${e}`));
      pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${id} early pick: ${m.text()}`); });
      let release; const gate = new Promise((r) => { release = r; }); let held = 0, passed = 0;
      await ctx.route(/\.m?js(\?|$)/, async (r) => { held++; await gate; passed++; await r.continue(); });
      await pg.goto(`${base}/en/${id}/`, { waitUntil: 'commit' });
      await pg.waitForSelector('#file', { state: 'attached' });
      await pg.setInputFiles('#file', files);
      assert.equal(passed, 0, `${id}: a script ran before the file was chosen (the test would prove nothing)`);
      assert.equal(await pg.$$eval('#filelist li', (l) => l.length), 0, `${id}: list filled before the scripts loaded?`);
      release();
      // (a poll, not waitForFunction: the page's CSP has no 'unsafe-eval', which waitForFunction's predicate needs)
      const state = () => pg.evaluate(() => ({ list: document.querySelectorAll('#filelist li').length, off: document.getElementById('run').getAttribute('aria-disabled'), st: document.getElementById('status').textContent }));
      let s0; for (let t = Date.now(); Date.now() - t < 15000; await pg.waitForTimeout(100)) { s0 = await state(); if (s0.list === files.length && s0.off === null) break; }
      assert.ok(s0.list === files.length && s0.off === null, `${id}: file chosen before the scripts loaded was dropped (${JSON.stringify(s0)}, scripts held ${held}, let through ${passed})`);
      assert.ok(/^Files selected: \d+$/.test(await pg.$eval('#status', (e) => e.textContent)), id + ': status after the early pick');
      if (id === 'organize-pdf') await pg.waitForSelector('.pages > li:nth-child(3)', { timeout: 15000 });
      await toolSetup(pg, id);
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      const st = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
      assert.ok(/\bok\b/.test(st), `${id} early pick run: ${st}`);
      const pv = await previewShown(pg, id); if (pv) shown.push(pv);
      out.push(`${id} ${held} held`);
      await ctx.close();
    }
    results.push(`early pick (scripts held until the file was set): file kept, Start available, run done on ${out.length} tools (${out.join(', ')})`);
    for (const id of CALC_IDS.filter(runsTool)) { // a calculator shows its result when the page opens
      const ctx = await browser.newContext(); const pg = await ctx.newPage();
      await pg.goto(`${base}/en/${id}/`, { waitUntil: 'networkidle' });
      const pv = await previewShown(pg, id); if (pv) shown.push(pv);
      await ctx.close();
    }
    results.push(`result previews declared in tools.mjs RESULTS and on the screen after one run: ${shown.join(', ')}; none on ${TOOLS.filter((x) => RESULTS[x.id].preview === 'none').length} tools; counted without a data-result-preview mark: ${OLD_WAY.join(', ')}`);
  }

  // File types (src/common.js mimeOf: the type of a chosen, dropped or pasted file, from its extension when the browser
  // gives none or one it does not know; what a tool accepts and how it names its results follow from it). Every tool
  // page must name a file the same way: from src/common.js's own table and all lines of tools.mjs FILE_TYPES, which the
  // build puts into every tool page. OLD_EXT_TYPE is the whole table as src/common.js held it before the tools' lines
  // moved to tools.mjs (2026-12-02, with .car of master 95145b35): every one of those extensions must still give the same type. Also the form of
  // TOOL_TESTS (the per-tool data of the loops over every tool).
  async function fileTypeChecks() {
    const OLD_EXT_TYPE = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif', heic: 'image/heic', heif: 'image/heif', hif: 'image/heif', mov: 'video/quicktime', qt: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/mp4', wav: 'audio/wav', wave: 'audio/wav', bwf: 'audio/wav', zip: 'application/zip', csv: 'text/csv', tsv: 'text/tab-separated-values', txt: 'text/plain', hwp: 'application/x-hwp', hwpx: 'application/hwp+zip', vcf: 'text/vcard', vcard: 'text/vcard', tif: 'image/tiff', tiff: 'image/tiff', ics: 'text/calendar', ical: 'text/calendar', ifb: 'text/calendar', html: 'text/html', htm: 'text/html', json: 'application/json', jsonlz4: 'application/x-jsonlz4', plist: 'application/x-plist', sqlite: 'application/vnd.sqlite3', eml: 'message/rfc822', emlx: 'message/rfc822', msg: 'application/vnd.ms-outlook', mbox: 'application/mbox', mbx: 'application/mbox', xml: 'application/xml', xsl: 'application/xslt+xml', xslt: 'application/xslt+xml', rss: 'application/rss+xml', atom: 'application/atom+xml', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12', xls: 'application/vnd.ms-excel', mp3: 'audio/mpeg', m4a: 'audio/mp4', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg', aif: 'audio/aiff', aiff: 'audio/aiff', car: 'application/vnd.ipld.car' }; // (car: AT Protocol CAR to CSV, in src/common.js on master before it moved)
    { // TOOL_TESTS: a line for every file tool and nothing else, known fields and flags, files that are there
      assert.deepEqual(Object.keys(TOOL_TESTS).sort(), [...TOOL_IDS].sort(), 'TOOL_TESTS: one line for each of TOOL_IDS');
      for (const [id, t] of Object.entries(TOOL_TESTS)) {
        const extra = Object.keys(t).filter((k) => !['mobile', 'offline', 'early', 'samples', 'dev', 'setup', 'online', 'flags', 'notes', 'hostile', 'indep', 'heavy'].includes(k));
        assert.deepEqual(extra, [], `TOOL_TESTS ${id}: unknown fields`);
        assert.deepEqual((t.flags || []).filter((f) => !['options-after-file', 'one-result', 'several-results'].includes(f)), [], `TOOL_TESTS ${id}: unknown flags`);
        for (const w of ['mobile', 'offline', 'early']) for (const f of toolFiles(id, w)) assert.ok(fs.existsSync(f), `TOOL_TESTS ${id} ${w}: no file ${f}`);
      }
      // the shared checks every tool must declare itself to (or say why not): notes (each count of its reader said on the
      // page: tests/stats-notes.mjs, run here, it only reads source), hostile (its reader on the shared hostile inputs:
      // tests/hostile.mjs, section tool-harness) and indep (a check of its reader apart from its own samples and judges)
      const TT = await import(path.join(__dirname, 'tool-tests.mjs')), SN = await import(path.join(__dirname, 'stats-notes.mjs')), HO = await import(path.join(__dirname, 'hostile.mjs'));
      assert.deepEqual(TT.toolTests(), TOOL_TESTS, 'tests/tool-tests.mjs reads TOOL_TESTS as this file has it');
      const said = [];
      for (const [id, t] of Object.entries(TOOL_TESTS)) for (const p of [HO.checkDeclaration(id, t.hostile), TT.indepProblem(id, t.indep), TT.heavyProblem(id, t.heavy)]) if (p) said.push(p);
      const sn = SN.check(TOOL_TESTS);
      said.push(...sn.problems, ...await TT.exemptionProblems(TOOL_TESTS));
      assert.deepEqual(said, [], 'TOOL_TESTS: fields of the shared checks');
      results.push(`shared checks declared on ${Object.keys(TOOL_TESTS).length} tools: notes ${sn.rows.filter((r) => !r.none).length} (${sn.debts.length} known counts not said), hostile ${Object.values(TOOL_TESTS).filter((t) => typeof t.hostile === 'object').length}, indep ${Object.values(TOOL_TESTS).filter((t) => !/^none:/.test(t.indep)).length} with a check`);
      results.push(`none: reasons (tests/tool-exemptions.json): ${TT.noneReasons(TOOL_TESTS).join(' | ')}`);
      results.push(`heavy files: ${Object.values(TOOL_TESTS).filter((t) => typeof t.heavy === 'object').length} tools measured by tests/heavy-e2e.cjs, debt on ${TT.heavyDebts(TOOL_TESTS).length}: ${TT.heavyDebts(TOOL_TESTS).join(' | ')}`);
      results.push(`counts not said, confirmed by a judge: ${sn.debts.filter((d) => d.endsWith('(confirmed)')).join('; ')}; and ${SN.CONFIRMED_ELSEWHERE.join('; ')}`);
    }
    const { FILE_TYPES } = await import(path.join(ROOT, 'tools.mjs'));
    { // the build's checks of FILE_TYPES (scripts/file-types.mjs): what stops it
      const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'file-types.test.mjs')], { encoding: 'utf8', timeout: 120000 });
      assert.equal(r.status, 0, 'tests/file-types.test.mjs:\n' + r.stdout + r.stderr);
      results.push(r.stdout.trim().split('\n').pop());
    }
    const common = fs.readFileSync(path.join(ROOT, 'src/common.js'), 'utf8');
    const core = /^const EXT_TYPE = (\{[^{}]*\});/m.exec(common), labels = /^export const FORMAT_LABEL = \{([^{}]*)\};/m.exec(common);
    assert.ok(core && labels, 'src/common.js: EXT_TYPE and FORMAT_LABEL each on one line');
    const want = { ...Function(`"use strict"; return (${core[1]});`)() }, own = {};
    for (const t of Object.values(FILE_TYPES)) for (const [k, v] of Object.entries(t)) { assert.ok(!Object.hasOwn(want, k) && !Object.hasOwn(own, k), `FILE_TYPES: .${k} named twice`); own[k] = v; }
    Object.assign(want, own);
    for (const [k, v] of Object.entries(OLD_EXT_TYPE)) assert.equal(want[k], v, `.${k}: type changed from ${v}`);
    const LABEL = new Set([...labels[1].matchAll(/'([^']+)': '/g)].map((m) => m[1]));
    // names an Object has by default (x.constructor was once named by a function from the table's prototype): an unknown kind
    const PROTO = ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__', 'isPrototypeOf'];
    const exts = [...new Set([...Object.keys(want), 'foo', 'docx', 'svg', 'js', ...PROTO])];
    const names = [...exts.map((e) => 'a.' + e), ...exts.map((e) => 'B.' + e.toUpperCase()), 'noext', '', '.pdf', 'x.tar.gz', 'x.pdf.bak'];
    const types = ['', 'application/octet-stream', 'image/jpeg', 'application/pdf', 'application/x-pdf', 'text/plain', 'audio/mpeg', 'application/vnd.ms-excel'];
    // the rule of mimeOf: the browser's type when it is one of FORMAT_LABEL or the name gives none, else the name's
    const expect = {};
    for (const n of names) for (const t of types) { const m = /\.([a-z0-9]+)$/i.exec(n), e = m && m[1].toLowerCase(), byExt = (e && Object.hasOwn(want, e) && want[e]) || ''; expect[n + '|' + t] = t && (LABEL.has(t) || !byExt) ? t : byExt; }
    for (const p of PROTO) for (const t of types) assert.equal(expect[`a.${p}|${t}`], expect[`a.foo|${t}`], `a.${p} with type '${t}': named like an unknown extension`);
    const ctx = await browser.newContext(); const pg = await ctx.newPage(); let cells = 0; const without = [];
    pg.on('pageerror', (e) => errors.push(`file types: ${e}`));
    for (const id of PAGE_IDS) {
      await pg.goto(`${base}/en/${id}/`, { waitUntil: 'load' });
      // a page whose scripts load src/common.js has the list; one that does not (the calculator) has none
      await pg.waitForTimeout(200);
      const loads = await pg.evaluate(() => performance.getEntriesByType('resource').some((x) => /\/assets\/common(\.[0-9a-f]+\.h)?\.js$/.test(new URL(x.name).pathname)));
      const list = await pg.$('#file-types');
      if (!loads) { assert.equal(list, null, `${id}: no src/common.js, but the file types are on the page`); without.push(id); continue; }
      assert.ok(list, `${id}: src/common.js without the file types`);
      assert.deepEqual(JSON.parse(await list.evaluate((e) => e.textContent)), own, `${id}: the page's file types are not all of tools.mjs FILE_TYPES`);
      const got = await pg.evaluate(async ([names, types]) => {
        const { mimeOf } = await import('/assets/common.js'); const o = {};
        for (const n of names) for (const t of types) { const r = mimeOf({ name: n, type: t }); o[n + '|' + t] = typeof r === 'string' ? r : '<' + typeof r + '>'; }
        return o;
      }, [names, types]);
      assert.deepEqual(got, expect, `${id}: a file is named differently on this page`);
      cells += Object.keys(got).length;
    }
    assert.deepEqual(without, CALC_IDS, 'pages without src/common.js: the calculators only');
    await ctx.close();
    { // a list that cannot be read: the page goes on with src/common.js's own table (no page error, the tool still takes a file)
      const c2 = await browser.newContext(); const p2 = await c2.newPage(); const errs = [];
      p2.on('pageerror', (e) => errs.push(String(e)));
      await c2.route(/\/en\/fix-mp3-tag-encoding\/$/, async (r) => { const res = await r.fetch(); const body = (await res.text()).replace(/(<script id="file-types" type="application\/json">)[^<]*/, '$1{not json'); await r.fulfill({ response: res, body }); });
      await p2.goto(`${base}/en/fix-mp3-tag-encoding/`, { waitUntil: 'networkidle' });
      assert.equal(await p2.$eval('#file-types', (e) => e.textContent), '{not json', 'broken list put in');
      const r = await p2.evaluate(async () => { const { mimeOf } = await import('/assets/common.js'); return [mimeOf({ name: 'a.pdf', type: '' }), mimeOf({ name: 'a.mp3', type: '' }), mimeOf({ name: 'a.mp3', type: 'audio/mpeg' })]; });
      assert.deepEqual(r, ['application/pdf', '', 'audio/mpeg'], 'broken list: the table of src/common.js only');
      await p2.setInputFiles('#file', toolFiles('fix-mp3-tag-encoding', 'early'));
      await p2.waitForSelector('#filelist li', { timeout: 15000 });
      assert.deepEqual(errs, [], 'broken list: no page error');
      await c2.close();
    }
    results.push(`file types: ${Object.keys(OLD_EXT_TYPE).length} extensions of the old table unchanged, ${Object.keys(own).length} of them from tools.mjs FILE_TYPES; mimeOf on ${PAGE_IDS.length - without.length} pages x ${names.length} names x ${types.length} types (${cells} cells) as the rule says (${PROTO.length} Object names as unknown); no list on ${without.join(', ')}; a broken list leaves the table of src/common.js; TOOL_TESTS ${Object.keys(TOOL_TESTS).length} lines`);
  }

  // Layout shift when a tool's script draws its options after the first paint (live site 2026-11-30: Watermark PDF
  // CLS 0.094 on Lighthouse mobile). The tool script is held 600 ms so the first paint comes first; the space kept by
  // style.css (.options:empty) must keep the page below in place. Without JavaScript no space is kept.
  // 768 and 1920 px too (wide layout 2026-11-30): without its rules for wider tool boxes Split PDF moved 0.019 at 768 px
  async function clsChecks() {
    const out = [];
    for (const [w, h, mob] of [[360, 740, true], [768, 1024, false], [1280, 800, false], [1920, 1080, false]]) for (const id of PAGE_IDS) { // every tool page in every scope: the lists in the header menu, above every footer and on the home page change with any tool (review 2026-12-02)
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: mob, hasTouch: mob }); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`${id} cls: ${e}`));
      await ctx.route(/\/assets\/tools\/[a-z-]+(\.[0-9a-f]+\.h)?\.js$/, async (r) => { await new Promise((ok) => setTimeout(ok, 600)); await r.continue(); });
      await pg.addInitScript(() => { window.__ls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__ls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
      await pg.goto(`${base}/en/${id}/`, { waitUntil: 'load' });
      // (a poll, not waitForFunction: no 'unsafe-eval' in the CSP) until the held tool script has arrived, then time to run
      const arrived = () => pg.evaluate(() => performance.getEntriesByType('resource').some((x) => /\/assets\/tools\//.test(x.name)));
      for (let t = Date.now(); Date.now() - t < 10000 && !(await arrived()); await pg.waitForTimeout(100));
      assert.ok(await arrived(), id + ': tool script never arrived');
      await pg.waitForTimeout(500);
      if (CALC_IDS.includes(id)) await WAIT.until(pg, () => document.getElementById('cd-chart').dataset.ready === '1', 'the calculator script taking over', 10000).catch(() => {}); // the assert below
      // tools with the flag 'options-after-file' (TOOL_TESTS) draw no options, or draw theirs only once a file is chosen (no space is kept for them), so there is nothing to wait for
      // a calculator's form and chart are in the page from the start: its script must have taken over (chart redrawn)
      if (CALC_IDS.includes(id)) assert.equal(await pg.$eval('#cd-chart', (e) => e.dataset.ready), '1', id + ': script not run yet (the test would prove nothing)');
      else assert.ok(hasFlag(id, 'options-after-file') || await pg.$eval('#options', (e) => e.children.length > 0), id + ': options not drawn yet (the test would prove nothing)');
      const cls = await pg.evaluate(() => window.__ls);
      assert.ok(cls <= 0.01, `${id} at ${w} px: layout shift ${cls.toFixed(4)} while the options were drawn (want <= 0.01)`);
      out.push(cls);
      await ctx.close();
    }
    if (runsTool('compress-image')) { // a run longer than half a second that ends with a long line, on a 360 px phone (review 2026-11-30: Compress Image's
      // note that detail was lost gave 0.092): the text below the tool moves while it is out of view, and the results are
      // scrolled into view in a later frame (src/common.js run()). Each JPEG encoding is held 150 ms so the run is long
      // enough for the shift to count (shifts within 500 ms of the tap are not counted).
      const c2 = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true }); const p2 = await c2.newPage();
      p2.on('pageerror', (e) => errors.push(`compress-image cls after run: ${e}`));
      await p2.addInitScript(() => {
        const tb = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function (...a) { setTimeout(() => tb.apply(this, a), 150); };
        window.__ls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__ls += e.value; }).observe({ type: 'layout-shift', buffered: true });
      });
      await p2.goto(`${base}/en/compress-image/`, { waitUntil: 'networkidle' });
      const a10 = Math.floor(fs.statSync(path.join(FIX, 'a.jpg')).size / 1024 / 10);
      await p2.setInputFiles('#file', path.join(FIX, 'a.jpg')); await p2.fill('#target', String(a10));
      const before = await p2.evaluate(() => window.__ls), t0 = Date.now();
      await p2.tap('#run'); await p2.waitForSelector('#status.ok, #status.err', { timeout: 60000 }); const ms = Date.now() - t0; await p2.waitForTimeout(1000);
      const [ls, st] = await p2.evaluate(() => [window.__ls, document.getElementById('status').textContent]);
      assert.ok(/lost visible detail/.test(st) && ms > 700, `compress-image after-run shift test did not get its long note or long run (${ms} ms): ${st}`);
      assert.ok(ls - before <= 0.01, `compress-image at 360 px: layout shift ${(ls - before).toFixed(4)} after a ${ms} ms run with the lost-detail note (want <= 0.01)`);
      results.push(`layout shift after a ${ms} ms Compress Image run with the lost-detail note at 360 px: ${(ls - before).toFixed(4)}`);
      await c2.close();
    }
    { // Layout shift from choosing a file to the result when reading takes longer than half a second (a big file, a slow
      // phone): what a tool draws then is not within 500 ms of an input, so it counts. Review of 2026-12-11: the made-by
      // line, the measured line and the article under the tool box moved down in view at each step. src/common.js
      // holdBelow makes the box reach the bottom of the screen at the choice and at Start (style.css --hold). Here what
      // the file needs read (Blob, FileReader, createImageBitmap, a message to a worker) in the first 700 ms after the
      // choice or the press of Start waits until then (improve/data/2026-12-12-cls-after-file measure.cjs SLOW=700).
      // Per tool: the most counted shift (the measure after the change and 0.05 for a busy machine). And nothing under the
      // box is among the moved elements of a counted shift. src/common.js also keeps the results hidden while the task runs
      // and shows them with the final status line (style.css .output.in-run): drawn earlier, the status line growing above
      // them and the ZIP link put in first moved them.
      // (measured before -> after the change, 2026-12-11: remove-pdf-metadata 0.304 -> 0.024, organize-pdf 0.286 -> 0.094,
      // split-pdf 0.454 -> 0, zpl-viewer 0.570 -> 0.014, sms-backup-xml-to-excel 0.408 -> 0.055, fix-mp3-tag-encoding 0.283 -> 0.037)
      // repair-wav 0.0183 before and after its Listen buttons (2026-12-11), so 0.07
      // crop-image 0.371 -> 0 and crop-pdf 0.153 -> 0.0013 (2026-12-12): the room for the preview and the line under it
      // is kept from the choice (src/tools/crop-image.js, src/tools/crop-pdf.js), so 0.05 each
      const AFTER_FILE = { 'remove-pdf-metadata': 0.075, 'organize-pdf': 0.15, 'split-pdf': 0.05, 'zpl-viewer': 0.065, 'sms-backup-xml-to-excel': 0.1, 'fix-mp3-tag-encoding': 0.09, 'repair-wav': 0.07, 'crop-image': 0.05, 'crop-pdf': 0.05 };
      const seen = [];
      for (const [id, most] of Object.entries(AFTER_FILE)) { if (!runsTool(id)) continue;
        const c3 = await browser.newContext({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }); const p3 = await c3.newPage();
        p3.on('pageerror', (e) => errors.push(`${id} cls after a file: ${e}`));
        await p3.addInitScript((d) => { // (no clock read: a timer opens the gate; tests/harness.test.mjs)
          let open = true, h = 0; const waiting = []; window.__held = 0;
          const hold = () => { open = false; clearTimeout(h); h = setTimeout(() => { open = true; for (const f of waiting.splice(0)) f(); }, d); };
          addEventListener('change', (e) => { if (e.target.id === 'file') hold(); }, true);
          addEventListener('click', (e) => { if (e.target.closest && e.target.closest('#run')) hold(); }, true);
          for (const [o, n] of [[Blob.prototype, 'arrayBuffer'], [Blob.prototype, 'text'], [Blob.prototype, 'bytes'], [window, 'createImageBitmap']]) { const f = o[n]; if (!f) continue; o[n] = function (...a) { if (open) return f.apply(this, a); window.__held++; return new Promise((ok) => waiting.push(() => ok(f.apply(this, a)))); }; }
          for (const [o, n] of [...['readAsArrayBuffer', 'readAsText', 'readAsDataURL', 'readAsBinaryString'].map((x) => [FileReader.prototype, x]), [Worker.prototype, 'postMessage']]) { const f = o[n]; if (!f) continue; o[n] = function (...a) { if (open) return f.apply(this, a); window.__held++; waiting.push(() => f.apply(this, a)); }; }
          window.__ls = [];
          new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__ls.push([e.value, (e.sources || []).filter((x) => { const n = x.node && (x.node.nodeType === 1 ? x.node : x.node.parentElement); return n && n.isConnected && !n.closest('main > .tool') && n.closest('main'); }).map((x) => { const n = x.node.nodeType === 1 ? x.node : x.node.parentElement; return n.tagName.toLowerCase() + (n.className ? '.' + String(n.className).split(' ')[0] : ''); })]); }).observe({ type: 'layout-shift', buffered: true });
        }, 700);
        await p3.goto(`${base}/en/${id}/`, { waitUntil: 'networkidle' }); await p3.waitForTimeout(600);
        const n0 = await p3.evaluate(() => window.__ls.length);
        await p3.setInputFiles('#file', toolFiles(id, 'mobile')); await toolSetup(p3, id); await p3.waitForTimeout(1500);
        await p3.tap('#run'); await p3.waitForSelector('#status.ok', { timeout: 60000 }); await p3.waitForTimeout(1500);
        const r = await p3.evaluate((n) => ({ held: window.__held, es: window.__ls.slice(n) }), n0);
        await c3.close();
        const sum = r.es.reduce((s, [v]) => s + v, 0), under = [...new Set(r.es.flatMap(([, u]) => u))];
        assert.ok(r.held > 0, `${id} cls after a file: no read was held, the test proves nothing`);
        assert.deepEqual(under, [], `${id} at 360 px: what is under the tool box moved in view after a file or after Start`);
        assert.ok(sum <= most, `${id} at 360 px: layout shift ${sum.toFixed(4)} from choosing a file to the result with reading held 700 ms (want <= ${most})`);
        seen.push(`${id} ${sum.toFixed(4)}`);
      }
      if (seen.length) results.push(`layout shift from a file to the result with reading held 700 ms at 360 px, nothing under the tool box moved: ${seen.join(', ')}`);
    }
    const ctx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 360, height: 740 } }); const pg = await ctx.newPage();
    for (const id of TOOL_IDS) {
      await pg.goto(`${base}/en/${id}/`, { waitUntil: 'load' });
      assert.equal(await pg.$eval('#options', (e) => e.getBoundingClientRect().height), 0, id + ': without JavaScript no empty options space');
    }
    await ctx.close();
    scopeWork(out.length);
    results.push(`layout shift with the tool script held 600 ms: max ${out.length ? Math.max(...out).toFixed(4) : '-'} over ${out.length / 4} tools at 360, 768, 1280 and 1920 px; no kept space without JavaScript`);
  }

  // Korea Car Depreciation Chart (a calculator, not in the file runs): the first view drawn at build time is what the
  // script draws too; without JavaScript the rates are there; the worked examples in its text are what its code gives;
  // the address after # fills the form; wrong input is said; past a row's end no rate; the chart is read by keys, mouse
  // and touch with the same words as the table; CSV, copy and link work offline with 0 requests; 360 px and print.
  async function calcChecks() {
    const ID = 'car-depreciation', U = `${base}/en/${ID}/`;
    const C = await import(path.join(ROOT, 'src/car-residual.js'));
    const S = TOOLS.find((x) => x.id === ID).strings.en;
    const html = await (await fetch(U)).text();
    { // the worked examples in the text = the page's own code
      const t = html.match(/<caption id="tbl-\d+">Three examples[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/);
      assert.ok(t, 'car: examples table');
      const rows = [...t[1].matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((r) => [...r[1].matchAll(/<t[hd][^>]*>([^<]*)<\/t[hd]>/g)].map((c) => c[1].replace(/&#39;/g, "'")));
      assert.equal(rows.length, 3, 'car: three examples');
      const kindOf = Object.fromEntries(Object.entries(S.cdKinds).map(([k, v]) => [v, k]));
      for (const [label, price, reg, years, rate, amount, last, next] of rows) {
        const [mName, y] = reg.split(' '), i = { kind: kindOf[label], price: C.parsePrice(price), regYear: Number(y), regMonth: S.cdMonths.indexOf(mName) + 1, ref: '2026-11-30' };
        const v = C.compute(i);
        assert.deepEqual([String(v.years), v.points[v.now].rate, C.won(v.points[v.now].value), C.won(v.lastDrop), C.won(v.nextDrop)], [years, rate, amount, last, next], 'car example ' + label);
      }
      // the short answer's numbers are the first example's
      assert.ok(/^<p>Short answer:[^<]*0\.437[^<]*KRW 30,000,000[^<]*KRW 13,110,000/.test(html.match(/<article class="article">([\s\S]*?)<\/article>/)[1]), 'car: short answer numbers');
      assert.ok(html.includes('124 of 124 cells') && html.includes('7 of 7 rows'), 'car: the check results the text quotes');
      assert.ok(/<p class="tool-limit">Not the market price itself: [^<]*not the market price itself[^<]*Article 2/.test(html), 'car: the Article 2 sentence above the tool');
    }
    { // no JavaScript: form, chart and table of the first row are in the page; buttons hidden
      const ctx = await browser.newContext({ javaScriptEnabled: false }); const pg = await ctx.newPage();
      await pg.goto(U, { waitUntil: 'load' });
      assert.deepEqual(await pg.evaluate(() => [document.querySelectorAll('#cd-rows tr').length, document.querySelectorAll('#cd-svg rect.bar').length, document.querySelector('.cd-actions').getBoundingClientRect().height]), [21, 21, 0], 'car without JavaScript');
      await ctx.close();
    }
    const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 } }); await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    const pg = await ctx.newPage(); pg.on('pageerror', (e) => errors.push(`car: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`car: ${m.text()}`); });
    const ready = () => pg.waitForSelector('#cd-chart[data-ready="1"]');
    const parts = () => pg.evaluate(() => ['cd-sum', 'cd-cap', 'cd-rows'].map((id) => document.getElementById(id).innerHTML));
    { // the script's first view = the built one, and the address is left alone until something is changed
      const built = await (async () => { const c = await browser.newContext({ javaScriptEnabled: false }); const p = await c.newPage(); await p.goto(U); const r = await p.evaluate(() => ['cd-sum', 'cd-cap', 'cd-rows'].map((id) => document.getElementById(id).innerHTML)); await c.close(); return r; })();
      await pg.goto(U, { waitUntil: 'load' }); await ready();
      assert.deepEqual(await parts(), built, 'car: the script redraws the same first view');
      assert.equal(await pg.evaluate(() => location.hash), '', 'car: no # before an input changes');
      assert.equal(await pg.inputValue('#cd-date'), await pg.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }), 'car: date is today');
    }
    { // typed inputs, the address after #, the summary; bad input said; past the end of a row
      await pg.fill('#cd-price', '30,000,000'); await pg.fill('#cd-year', '2022'); await pg.selectOption('#cd-month', '3'); await pg.fill('#cd-date', '2026-11-30');
      assert.deepEqual(await pg.evaluate(() => ['cd-now', 'cd-last', 'cd-next'].map((id) => document.getElementById(id).textContent)), ['4 years since first registration: rate 0.437, KRW 13,110,000', 'KRW 2,430,000', 'KRW 2,070,000'], 'car: summary');
      assert.equal(await pg.evaluate(() => location.hash), '#k=car-kr&p=30000000&y=2022&m=3&d=2026-11-30', 'car: inputs after #');
      assert.equal(await pg.$eval('#cd-rows tr.now th', (e) => e.textContent), '4 years (now)', 'car: table marks now');
      assert.equal(await pg.$$eval('#cd-svg .bar.now', (l) => l.length), 1, 'car: one now bar'); assert.equal(await pg.$eval('#cd-svg .now-label', (e) => e.textContent), 'now', 'car: now said in words');
      await pg.fill('#cd-price', '30.5 million');
      assert.deepEqual([await pg.$eval('#status', (e) => e.className), await pg.$eval('#status', (e) => e.textContent), await pg.$eval('#cd-rows tr td:nth-child(3)', (e) => e.textContent)], ['status err', S.cdErrPrice, '—'], 'car: a price it cannot read is said, rates still shown');
      await pg.fill('#cd-price', '30000000'); assert.equal(await pg.$eval('#status', (e) => e.textContent), '', 'car: message gone once fixed');
      await pg.fill('#cd-year', '2005'); await pg.selectOption('#cd-month', '11');
      assert.ok(/^21 years since first registration: Table 15 has no rate past 20 years/.test(await pg.$eval('#cd-now', (e) => e.textContent)) && !(await pg.$('#cd-rows tr.now')), 'car: past the end of a row, no rate');
      await pg.selectOption('#cd-kind', 'moto'); await pg.fill('#cd-year', '2017'); await pg.selectOption('#cd-month', '6');
      assert.deepEqual(await pg.evaluate(() => ['cd-now', 'cd-next'].map((id) => document.getElementById(id).textContent)), ['9 years since first registration: rate 0.100, KRW 3,000,000', 'KRW 0'], 'car: a row that continues (same hereafter)');
      assert.equal(await pg.$eval('#cd-rows tr:last-child th', (e) => e.textContent), '6 years or more (now)', 'car: last column of a continuing row');
      // a shared address fills the form
      await pg.goto(U + '#k=car-im&p=50000000&y=2016&m=1&d=2026-11-30', { waitUntil: 'load' }); await ready();
      assert.deepEqual([await pg.inputValue('#cd-kind'), await pg.inputValue('#cd-price'), await pg.$eval('#cd-now', (e) => e.textContent)], ['car-im', '50,000,000', '10 years since first registration: rate 0.117, KRW 5,850,000'], 'car: address after # fills the form');
    }
    { // reading the chart: keys, mouse, touch; what it says = the visible line = the table row
      await pg.focus('#cd-chart'); await pg.keyboard.press('End');
      const said = () => pg.$eval('#cd-chart', (e) => [e.getAttribute('aria-valuenow'), e.getAttribute('aria-valuetext'), document.getElementById('cd-read').textContent]);
      let [now, text, vis] = await said(); assert.ok(now === '20' && text === vis && text.startsWith('20 years: rate 0.040 (4% of the base price), value KRW 2,000,000'), 'car: End reads the last year: ' + text);
      await pg.keyboard.press('Home'); await pg.keyboard.press('ArrowRight'); [now, text] = await said(); assert.ok(now === '1' && text.startsWith('1 year: rate 0.729'), 'car: Home, Right: ' + text);
      await pg.keyboard.press('PageUp'); assert.equal((await said())[0], '6', 'car: PageUp moves 5 years');
      const box = await pg.$eval('#cd-svg', (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; });
      const xOf = (i) => box[0] + 40 + (box[2] - 40 - 56) / 21 * (i + 0.5);
      await pg.mouse.move(xOf(3), box[1] + box[3] / 2); assert.equal((await said())[0], '3', 'car: mouse over a bar reads it');
      const vb = await pg.$eval('#cd-svg', (e) => [e.viewBox.baseVal.width, Math.round(e.getBoundingClientRect().width)]); assert.equal(vb[0], vb[1], 'car: chart drawn at its own width');
    }
    { // copy, CSV, link
      await pg.goto(U + '#k=car-kr&p=30000000&y=2022&m=3&d=2026-11-30', { waitUntil: 'load' }); await ready();
      await pg.click('#cd-copy'); await pg.waitForSelector('#status.ok');
      const clip = await pg.evaluate(() => navigator.clipboard.readText());
      assert.ok(clip.split('\n').length === 22 && clip.split('\n')[5] === '4 years (now)\t0.437\t13110000\t2430000', 'car: Copy values: ' + clip.split('\n')[5]);
      const [dl] = await Promise.all([pg.waitForEvent('download'), pg.click('#cd-csv')]);
      const csv = fs.readFileSync(await dl.path(), 'utf8');
      assert.ok(dl.suggestedFilename() === 'car-residual-car-kr-2026-11-30.csv' && csv.startsWith('\ufeff"Residual rates from Table 15') && csv.includes('\r\nBase price (KRW),30000000\r\n') && csv.includes('\r\n4 years (now),0.437,13110000,2430000\r\n'), 'car: CSV ' + dl.suggestedFilename());
      await pg.click('#cd-link'); await pg.waitForSelector('#status.ok');
      // (#status.ok is there from Copy values already: the link's clipboard write is waited for, then the same assert)
      await WAIT.until(pg, (u) => navigator.clipboard.readText().then((x) => x === u), 'the link on the clipboard', 15000, U + '#k=car-kr&p=30000000&y=2022&m=3&d=2026-11-30').catch(() => {});
      assert.equal(await pg.evaluate(() => navigator.clipboard.readText()), U + '#k=car-kr&p=30000000&y=2022&m=3&d=2026-11-30', 'car: Copy link');
      await pg.emulateMedia({ media: 'print' }); assert.equal(await pg.$eval('.cd-actions', (e) => e.getBoundingClientRect().height), 0, 'car: print hides the buttons'); await pg.emulateMedia({ media: 'screen' });
    }
    { // offline: every action, 0 requests tried
      await ctx.setOffline(true); const tried = [];
      await ctx.route('**/*', (r) => { if (/^https?:/.test(r.request().url())) tried.push(r.request().url()); r.abort('internetdisconnected'); });
      await pg.selectOption('#cd-kind', 'truck-biz'); await pg.fill('#cd-year', '2021');
      await pg.click('#cd-copy'); await Promise.all([pg.waitForEvent('download'), pg.click('#cd-csv')]); await pg.click('#cd-link');
      assert.ok(/^5 years since first registration: rate 0\.242/.test(await pg.$eval('#cd-now', (e) => e.textContent)), 'car offline: redrawn');
      assert.deepEqual(tried, [], 'car offline: requests tried'); await ctx.unroute('**/*'); await ctx.setOffline(false);
    }
    await ctx.close();
    { // 360 px phone: no sideways scroll, controls 48 px, a tap reads a bar
      const c = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true }); const p = await c.newPage();
      await p.goto(U + '#k=car-kr&p=30000000&y=2022&m=3&d=2026-11-30', { waitUntil: 'load' }); await p.waitForSelector('#cd-chart[data-ready="1"]');
      const m = await p.evaluate(() => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
        small: [...document.querySelectorAll('.cd-form select, .cd-form input, .cd-actions .btn')].map((e) => e.getBoundingClientRect()).filter((r) => r.height < 47.5 || r.width < 47.5).length }));
      assert.deepEqual(m, { hscroll: 0, small: 0 }, 'car at 360 px');
      const b = await p.$eval('#cd-svg', (e) => { const r = e.getBoundingClientRect(); e.scrollIntoView(); const r2 = e.getBoundingClientRect(); return [r2.left, r2.top, r.width, r2.height]; });
      await p.touchscreen.tap(b[0] + b[2] - 56 - 2, b[1] + b[3] / 2);
      assert.equal(await p.$eval('#cd-chart', (e) => e.getAttribute('aria-valuenow')), '20', 'car: a tap on the last bar reads it');
      await c.close();
    }
    results.push('car-depreciation: built first view = script view, rates without JavaScript, 3 worked examples = its code, # inputs, bad price said, no rate past a row, keys/mouse/touch read the chart as the table, Copy values / Save CSV / Copy link offline with 0 requests, 360 px, print');
  }

  // Wide layout (operator 2026-11-30: "it should follow phone and browser widths, not a fixed column"). One container
  // for the header's inside, main, the tool list and the footer at every width; home cards 1 to 4 columns; body text
  // lines at most --measure while the lead and the measured line take the whole width; the "On this page" list beside
  // the text from 1000 px (hidden on a phone and in print), its links going to this page's own h2; DOM order unchanged.
  async function wideLayoutChecks() {
    const out = [];
    const pages = ['/', '/en/compress-image/', '/en/merge-pdf/', '/en/guides/jpg-png-webp/', '/en/privacy/', '/en/guides/', '/en/how-we-measure/', '/en/car-depreciation/', '/en/split-pdf/', '/en/guides/wav-files-over-4-gb/'];
    for (const [w, mob, cols] of [[320, true, 1], [360, true, 1], [600, false, 2], [768, false, 3], [1024, false, 4], [1280, false, 4], [1920, false, 4], [2560, false, 4]]) {
      const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, isMobile: mob, hasTouch: mob }); const pg = await ctx.newPage();
      for (const u of pages) {
        await pg.goto(base + u, { waitUntil: 'load' });
        const m = await pg.evaluate(() => {
          const R = (e) => e.getBoundingClientRect(); const main = document.querySelector('main'), ms = getComputedStyle(main), top = document.querySelector('.top'), ts = getComputedStyle(top);
          const mL = R(main).left + parseFloat(ms.paddingLeft), mR = R(main).right - parseFloat(ms.paddingRight);
          const edges = [R(document.querySelector('.brand')).left, R(top).right - parseFloat(ts.paddingRight) - (mR - mL), R(document.querySelector('footer')).left + parseFloat(getComputedStyle(document.querySelector('footer')).paddingLeft)];
          const ti = document.querySelector('.tool-index'); if (ti) edges.push(R(ti).left);
          const cards = [...document.querySelectorAll('ul.cards:not(.guide-cards) > li')];
          const ps = [...document.querySelectorAll('.article p, .article li')].filter((p) => p.getClientRects().length);
          const toc = document.querySelector('.page-toc'); const h2 = document.querySelectorAll('.article h2').length;
          const lead = document.querySelector('main > .lead'), meas = document.querySelector('main > p.measured'), made = document.querySelector('main > p.meta'), homeNote = document.querySelector('main > .measured > p');
          return { hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, off: Math.max(...edges.map((x) => Math.abs(x - mL))), contW: mR - mL,
            cols: cards.length ? cards.filter((c) => Math.abs(R(c).top - R(cards[0]).top) < 2).length : null,
            widest: ps.length ? Math.max(...ps.map((p) => R(p).width)) : 0, measure: parseFloat(getComputedStyle(document.documentElement).fontSize) * 38,
            fullLead: lead ? Math.abs(R(lead).width - (mR - mL)) < 1 : null, greyW: Math.max(0, ...[meas, made, homeNote].filter(Boolean).map((e) => R(e).width)),
            h2, toc: toc ? { shown: toc.getClientRects().length > 0, wide: toc.parentElement.classList.contains('toc-wide'), right: R(toc).right - mR, links: [...toc.querySelectorAll('a')].map((a) => a.getAttribute('href')), ids: [...document.querySelectorAll('.article h2[id]')].map((h) => '#' + h.id), beforeArticle: !!(toc.compareDocumentPosition(document.querySelector('.article')) & Node.DOCUMENT_POSITION_FOLLOWING) } : null };
        });
        const at = `${u} at ${w} px`;
        assert.equal(m.hscroll, 0, at + ': sideways scroll');
        assert.ok(m.off < 1, `${at}: header, main, tool list and footer on one left line (off by ${m.off.toFixed(1)} px)`);
        assert.ok(m.contW <= 1200.5 && (w < 1280 || m.contW > 1199), `${at}: container ${m.contW} px (grows to 1200 px)`);
        if (u === '/') assert.equal(m.cols, cols, `${at}: ${cols} card columns`);
        assert.ok(m.widest <= m.measure + 0.5, `${at}: body text ${m.widest} px wide, over --measure ${m.measure} px`);
        if (m.fullLead !== null) assert.ok(m.fullLead, at + ': the lead takes the whole container');
        // the 14 px grey lines under the tool (measured line, made-by line) and the home's measured note at most --measure: at
        // 1440 px the measured line ran 155 characters a line over 1,200 px (2026-12-11, improve/data/2026-12-11-readability);
        // the home's note was not asked (a copy without its rule passed, review of 2026-12-11)
        assert.ok(m.greyW <= m.measure + 0.5, `${at}: measured, made-by line or the home's measured note ${m.greyW} px wide, over --measure ${m.measure} px`);
        if (m.h2 >= 3 && u !== '/') {
          assert.ok(m.toc, at + ': "On this page" list on a page with 3+ sections');
          assert.deepEqual(m.toc.links, m.toc.ids, at + ': the list links each h2 of the article, in order');
          assert.ok(m.toc.beforeArticle, at + ': the list comes before the article (reading and Tab order)');
          // a page with a table of 8 columns or more (build.mjs .toc-wide) from 1280 px: beside the list from 1000 px, its
          // table scrolled in the article's column up to 1200 px (2026-12-11, improve/data/2026-12-12-cls-after-file)
          assert.equal(m.toc.wide, TOC_WIDE.includes(u), `${at}: .toc-wide ${m.toc.wide}, the fixed list TOC_WIDE says ${TOC_WIDE.includes(u)}`);
          const from = TOC_WIDE.includes(u) ? 1280 : 1000;
          assert.equal(m.toc.shown, w >= from, `${at}: list ${w >= from ? 'beside the text' : 'hidden'}`);
          if (w >= from) assert.ok(Math.abs(m.toc.right) < 1, `${at}: list ends on the container's right line`);
        }
        // 2026-12-11 (improve/data/2026-12-11-readability), each against what was measured before the change:
        const r2 = await pg.evaluate(async () => {
          const R = (e) => e.getBoundingClientRect(); const main = document.querySelector('main'), tool = document.querySelector('main > .tool'), h1 = main.querySelector('h1');
          const measure = parseFloat(getComputedStyle(document.documentElement).fontSize) * 38;
          // the tool box comes right after the heading, the lead and the one-line limit (the made-by line went under it)
          const between = tool ? [...main.children].filter((c) => (h1.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) && (c.compareDocumentPosition(tool) & Node.DOCUMENT_POSITION_FOLLOWING)).map((c) => c.className) : null;
          const pick = document.querySelector('.picker');
          // tables: one wider than its box scrolls inside it with its row names kept in view and the edge shadow; one of 3
          // columns or fewer is no wider than the text
          const tables = [...document.querySelectorAll('.article .table-wrap')].map((w) => { const t = w.querySelector('table'), th = t.querySelector('tbody th[scope=row]'), cols = Math.max(...[...t.rows].map((r) => r.cells.length));
            return { over: w.scrollWidth - w.clientWidth, sticky: th ? getComputedStyle(th).position : null, shadow: /radial-gradient/.test(getComputedStyle(w).backgroundImage), narrow: cols <= 3 ? R(w).width <= measure + 0.5 : true }; });
          // the contents list from 1000 px: still on the screen once the article has scrolled by, and over no table
          let toc = null; const list = document.querySelector('.page-toc');
          if (list && list.getClientRects().length) {
            const art = document.querySelector('.article'); scrollTo(0, R(art).top + scrollY + R(art).height / 2 - innerHeight / 2);
            await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
            const t = R(list); const hit = [...document.querySelectorAll('.article .table-wrap, .article p, .related')].filter((e) => { const b = R(e); return b.width && b.left < t.right && b.right > t.left && b.top < t.bottom && b.bottom > t.top; }).length;
            toc = { inView: t.top >= 0 && t.top < innerHeight && t.bottom > 0, hit, sticky: getComputedStyle(list).position }; scrollTo(0, 0);
          }
          return { between, pickTop: pick ? R(pick).top + scrollY : null, tables, toc, tocShown: !!(list && list.getClientRects().length) };
        });
        if (r2.between) assert.deepEqual(r2.between.filter((c) => !/^(lead|tool-limit)$/.test(c)), [], at + ': only the lead and the limit line between the heading and the tool box');
        if (u === '/en/split-pdf/' && w === 360) assert.ok(r2.pickTop <= 288, `${at}: Choose a file at y ${r2.pickTop} (378 before the made-by line went under the tool box, 287 after; improve/data/2026-12-11-readability)`);
        for (const [i, t] of r2.tables.entries()) {
          assert.ok(t.over <= 0 || (t.sticky === 'sticky' && t.shadow), `${at}: table ${i + 1} is ${t.over} px wider than its box with no kept row names or no edge shadow`);
          assert.ok(t.narrow, `${at}: table ${i + 1} has 3 columns or fewer but is wider than the text`);
        }
        // with the contents list beside the article (from 1000 px), no table of the article scrolls sideways in its column
        if (r2.tocShown) assert.deepEqual(r2.tables.map((t) => t.over).filter((o) => o > 0), [], `${at}: tables wider than the article's column beside the contents list`);
        if (u === '/en/guides/wav-files-over-4-gb/' && w === 360) assert.ok(r2.tables.some((t) => t.over > 100), `${at}: the test meant a table wider than the phone (it was 139 px over), none is`);
        if (r2.toc) assert.deepEqual(r2.toc, { inView: true, hit: 0, sticky: 'sticky' }, `${at}: the contents list follows the scroll beside the article and covers nothing`);
      }
      if (w === 1280) {
        await pg.goto(base + '/en/guides/jpg-png-webp/', { waitUntil: 'load' });
        assert.equal(await pg.$eval('.page-toc', (n) => n.getAttribute('aria-label')), (await import(path.join(ROOT, 'tools.mjs'))).UI.en.onThisPage, 'list named by aria-label');
        await pg.emulateMedia({ media: 'print' });
        assert.deepEqual(await pg.evaluate(() => [document.querySelector('.page-toc').getClientRects().length, document.scrollingElement.scrollWidth - document.documentElement.clientWidth]), [0, 0], 'print: no contents list, no sideways scroll');
        await pg.emulateMedia({ media: 'screen' });
      }
      out.push(w);
      await ctx.close();
    }
    { // article tables of 5 columns or more on a 360 px phone: no body row taller than TALL_ROW px. The shared rule (style.css,
      // 7em row names, such a table at least 36em) still left rows of a word or two a line where the row names were long or
      // the last column was prose: Add Page Numbers 420 px (18 lines), Remove PDF Metadata 263 px, Crop PDF 151 px
      // (2026-12-12); their own rules made them wider instead. Every English page whose built HTML has such a table.
      const TALL_ROW = 210, five = [];
      const walk = (d, rel) => { for (const n of fs.readdirSync(d)) { const f = path.join(d, n); if (fs.statSync(f).isDirectory()) walk(f, rel + n + '/'); else if (n === 'index.html' && [...fs.readFileSync(f, 'utf8').matchAll(/<div class="table-wrap"[^>]*><table>([\s\S]*?)<\/table>/g)].some((m) => ((m[1].match(/<tr>([\s\S]*?)<\/tr>/) || ['', ''])[1].match(/<t[hd][\s>]/g) || []).length >= 5)) five.push('/' + rel); } };
      walk(path.join(DIST, 'en'), 'en/');
      const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }); const pg = await ctx.newPage();
      const seen = [];
      for (const u of five.sort()) {
        await pg.goto(base + u, { waitUntil: 'load' });
        const t = await pg.evaluate(() => [...document.querySelectorAll('.article .table-wrap table')].filter((t) => Math.max(...[...t.rows].map((r) => r.cells.length)) >= 5).map((t) => Math.round(Math.max(...[...t.tBodies].flatMap((b) => [...b.rows]).map((r) => r.getBoundingClientRect().height)))));
        assert.ok(t.length, `${u}: its HTML has a table of 5 columns or more, the page has none`);
        for (const [i, hgt] of t.entries()) { assert.ok(hgt <= TALL_ROW, `${u} at 360 px: a row of its ${i + 1}. table of 5 columns or more is ${hgt} px tall (want <= ${TALL_ROW})`); seen.push(hgt); }
      }
      // and the pages given their own rule for it (style.css): in their tables of 5 columns or more every cell of six words
      // or more holds WPL words a line or more on average (the shrink-photos guide's setting columns held 1.1: "median /
      // quality / 95; …", 2026-12-12)
      const WPL = 2.5, own = ['/en/guides/shrink-photos-for-upload-limits/'], thin = [];
      for (const u of own) {
        await pg.goto(base + u, { waitUntil: 'load' });
        const cells = await pg.evaluate(() => [...document.querySelectorAll('.article .table-wrap table')].filter((t) => Math.max(...[...t.rows].map((r) => r.cells.length)) >= 5).flatMap((t) => [...t.querySelectorAll('td, th')]).map((c) => { const words = c.textContent.trim().split(/\s+/).filter(Boolean).length, rg = document.createRange(); rg.selectNodeContents(c); return [c.textContent.trim().slice(0, 30), words, new Set([...rg.getClientRects()].map((x) => Math.round(x.top))).size]; }).filter(([, n]) => n >= 6));
        assert.ok(cells.length, `${u}: no table cell of six words or more found`);
        for (const [t, n, lines] of cells) if (n / lines < WPL) thin.push(`${u} "${t}": ${n} words in ${lines} lines`);
      }
      assert.deepEqual(thin, [], `at 360 px, table cells of fewer than ${WPL} words a line`);
      await ctx.close();
      assert.ok(five.includes('/en/add-page-numbers/') && five.length >= 10, `pages with a table of 5 columns or more: ${five.length} (${five.slice(0, 3).join(', ')}…), the search found too few`);
      out.push(`360 (${five.length} pages with a 5+ column table, tallest row ${Math.max(...seen)} px)`);
    }
    results.push(`wide layout: ${out.join(', ')} px, ${pages.length} pages: header, main, tool list and footer on one line, container up to 1200 px, home cards 1-4 columns, body text <= 38rem, lead full width, measured and made-by lines and the home's measured note <= 38rem, tool box right after the heading and lead, tables scroll in their box with row names kept and an edge shadow (3 columns or fewer no wider than the text), "On this page" beside the article from 1000 px (1280 px on a page with a table of 8 columns or more; no table scrolls beside it) and following the scroll over nothing, before the article, hidden in print`);
  }


  const ran = [], skipped = []; let scopeSaid = 'full', current = null;
  // the tools whose runs a scope asks for (E2E_SCOPE tools:<id>,…; pages: none; full: all): the per-tool loops of the
  // sections every scope runs ('@pages', '@smoke', '@all') run only these, so a change to one tool does not run the others
  // A section whose every per-tool run is outside the scope did nothing: it is counted as skipped, not ran (runOne).
  // scopeUse: how many runsTool() questions a section asked and how many were in scope; scopeWork(n): n runs it made
  // that do not depend on the scope (cls: every tool page)
  let onlyTools = null;
  const scopeUse = { asked: 0, kept: 0 };
  function runsTool(id) { const ok = !onlyTools || onlyTools.includes(id); scopeUse.asked++; if (ok) scopeUse.kept++; return ok; }
  function scopeWork(n) { scopeUse.kept += n; }
  try {
    // runs written in place before the section table existed; each is wrapped (not moved) so the table can name it
    async function basicRuns() {
    await tool('en', 'images-to-pdf', ['a.jpg', 'b.png', 'c.webp'], null, async (b) => { assert.equal(b.length, 1); assert.equal(await pdfPages(b[0].buf), 3); });
    await tool('en', 'images-to-pdf', ['a.jpg', 'b.png'], (pg) => pg.selectOption('#pagesize', 'a4'), async (b) => { const d = await PDFDocument.load(b[0].buf); assert.equal(d.getPageCount(), 2); assert.equal(Math.round(d.getPage(0).getWidth()), 595); });
    await tool('en', 'images-to-pdf', ['rot6.jpg'], null, async (b) => { const d = await PDFDocument.load(b[0].buf); const pg = d.getPage(0); assert.deepEqual([Math.round(pg.getWidth()), Math.round(pg.getHeight())], [600, 800], 'EXIF orientation 6 should become portrait'); });
    await tool('en', 'merge-pdf', ['three.pdf', 'two.pdf'], null, async (b) => assert.equal(await pdfPages(b[0].buf), 5));
    await tool('en', 'organize-pdf', ['three.pdf'], null, async (b) => assert.equal(await pdfPages(b[0].buf), 3)); // also a watched copyPages run
    await tool('en', 'split-pdf', ['three.pdf'], (pg) => pg.fill('#ranges', '1, 3'), async (b) => assert.equal(await pdfPages(b[0].buf), 2));
    await tool('en', 'split-pdf', ['three.pdf'], (pg) => pg.check('#each'), async (b) => { const pdfs = b.filter((x) => x.name.endsWith('.pdf')); assert.equal(pdfs.length, 3); assert.ok(b.some((x) => x.name.endsWith('.zip'))); for (const p of pdfs) assert.equal(await pdfPages(p.buf), 1); });
    await tool('en', 'pdf-to-images', ['two.pdf'], null, async (b) => { const pngs = b.filter((x) => x.name.endsWith('.png')); assert.equal(pngs.length, 2); assert.deepEqual(pngSize(pngs[0].buf), [800, 1000]); assert.ok(b.some((x) => x.name.endsWith('.zip'))); });
    await tool('en', 'compress-image', ['a.jpg', 'b.png'], (pg) => pg.fill('#quality', '50'), async (b) => { const imgs = b.filter((x) => !x.name.endsWith('.zip')); assert.equal(imgs.length, 2); assert.ok(imgs[0].buf.length <= fs.statSync(path.join(FIX, 'a.jpg')).size); assert.ok(imgs[1].name.endsWith('.webp')); });
    }
    async function moreRuns() {
    await tool('en', 'resize-image', ['a.jpg'], (pg) => pg.fill('#width', '150'), async (b) => { const jpgDim = (buf) => { let o = 2; while (o < buf.length) { const m = buf.readUInt16BE(o), l = buf.readUInt16BE(o + 2); if (m >= 0xffc0 && m <= 0xffc3) return [buf.readUInt16BE(o + 7), buf.readUInt16BE(o + 5)]; o += 2 + l; } }; assert.deepEqual(jpgDim(b[0].buf), [150, 113]); });
    await tool('en', 'resize-image', ['b.png'], (pg) => pg.fill('#width', '200'), async (b) => { assert.deepEqual(pngSize(b[0].buf), [200, 450]); });
    // ZIP made from Blob slices must unzip to exactly the single downloads
    const { unzipSync } = await import(path.join(ROOT, 'node_modules/fflate/esm/index.mjs')).catch(() => require(path.join(ROOT, 'node_modules/fflate')));
    const zipMatches = (b) => { const z = b.find((x) => x.name.endsWith('.zip')); const files = unzipSync(new Uint8Array(z.buf)); const rest = b.filter((x) => x !== z); assert.deepEqual(Object.keys(files).sort(), rest.map((x) => x.name).sort(), 'zip names'); for (const x of rest) assert.ok(Buffer.from(files[x.name]).equals(x.buf), 'zip content ' + x.name);
      const o = otherUnzip(z.buf); assert.equal(o.bad, null, 'zip CRC (python zipfile)'); assert.deepEqual(o.names.sort(), rest.map((x) => x.name).sort(), 'zip names (python zipfile)');
      for (const x of rest) assert.equal(o.sha[x.name], sha256(x.buf), 'zip content (python zipfile) ' + x.name); };
    await tool('en', 'split-pdf', ['three.pdf'], (pg) => pg.check('#each'), async (b) => zipMatches(b));
    { // split, ranges with ";": one PDF per part (in the typed order), each with exactly its pages (pdftotext per page),
      // plus a ZIP of them; a page in two parts is said; one part with ";" is the single extract as before; with the box
      // ticked ";" counts like ","; a part past the end stops with the sentence that quotes it
      const { execFileSync } = require('child_process');
      const texts = (buf) => { const f = path.join(require('os').tmpdir(), `split-groups-${process.pid}.pdf`); fs.writeFileSync(f, buf); try { return execFileSync('pdftotext', [f, '-'], { encoding: 'utf8' }).split('\f').map((t) => t.trim()).filter(Boolean); } finally { fs.rmSync(f, { force: true }); } };
      await tool('en', 'split-pdf', ['three.pdf'], (pg) => pg.fill('#ranges', '3; 1-2'), async (b, st) => {
        assert.deepEqual(b.map((x) => x.name), ['three-parts.zip', 'three-part1.pdf', 'three-part2.pdf']);
        assert.deepEqual(texts(b[1].buf), ['Three page 3']); assert.deepEqual(texts(b[2].buf), ['Three page 1', 'Three page 2']);
        zipMatches(b); assert.ok(!/more than one of the files/.test(st), st);
      });
      await tool('en', 'split-pdf', ['three.pdf'], (pg) => pg.fill('#ranges', '1-2; 2-3'), async (b, st) => {
        assert.deepEqual(b.map((x) => x.name), ['three-parts.zip', 'three-part1.pdf', 'three-part2.pdf']);
        assert.deepEqual([await pdfPages(b[1].buf), await pdfPages(b[2].buf)], [2, 2]);
        assert.ok(/notes/.test(st) && /Some pages are in more than one of the files, as the ranges ask: 2\./.test(st), st);
      });
      await tool('en', 'split-pdf', ['three.pdf'], (pg) => pg.fill('#ranges', ' 1, 3 ;; '), async (b) => { assert.deepEqual(b.map((x) => x.name), ['three-extract.pdf']); assert.deepEqual(texts(b[0].buf), ['Three page 1', 'Three page 3']); });
      await tool('en', 'split-pdf', ['three.pdf'], async (pg) => { await pg.fill('#ranges', '3; 1'); await pg.check('#each'); }, async (b) => assert.deepEqual(b.map((x) => x.name), ['three-pages.zip', 'three-p003.pdf', 'three-p001.pdf']));
      await toolErr('en', 'split-pdf', ['three.pdf'], (pg) => pg.fill('#ranges', '1; 4'), /^The task did not finish\. The page range "4" is outside this PDF, which has pages 1 to 3\.$/);
      await toolErr('en', 'split-pdf', ['three.pdf'], (pg) => pg.fill('#ranges', '1; 3-2'), /^The task did not finish\. The page range "3-2" is not valid\./);
      await toolErr('en', 'split-pdf', ['three.pdf'], (pg) => pg.fill('#ranges', ' ; ;'), /^The task did not finish\. The page list "; ;" names no pages\./);
      // the full-width semicolon of Korean and Japanese keyboards is a ";"; a comma keeps its meaning
      await tool('en', 'split-pdf', ['three.pdf'], (pg) => pg.fill('#ranges', '3；1, 2'), async (b) => { assert.deepEqual(b.map((x) => x.name), ['three-parts.zip', 'three-part1.pdf', 'three-part2.pdf']); assert.deepEqual(texts(b[2].buf), ['Three page 1', 'Three page 2']); });
      { // a list pasted one range per line becomes parts divided by "; " (a text field would join the lines);
        // "One file per range" fills three parts that fit the chosen file, unticks the box and moves the focus to
        // the field; it works from the keyboard; without a file it fills a general example
        const ctx = await browser.newContext(); const pg = await ctx.newPage();
        pg.on('pageerror', (e) => errors.push(`split-pdf per-range: ${e}`));
        await pg.goto(`${base}/en/split-pdf/`, { waitUntil: 'networkidle' });
        await pg.focus('#ranges');
        await pg.$eval('#ranges', (e) => { const d = new DataTransfer(); d.setData('text/plain', '1-2\r\n 3 \n'); e.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); });
        assert.equal(await pg.inputValue('#ranges'), '1-2; 3', 'pasted lines');
        await pg.fill('#ranges', '');
        assert.equal(await pg.getAttribute('#per-range', 'type'), 'button');
        assert.equal(await pg.textContent('#per-range'), 'One file per range');
        await pg.click('#per-range');
        for (let i = 0; i < 100 && !(await pg.inputValue('#ranges')); i++) await pg.waitForTimeout(20);
        assert.equal(await pg.inputValue('#ranges'), '1-3; 4-10; 11-', 'no file: general example');
        await pg.setInputFiles('#file', [path.join(FIX, 'three.pdf')]); await pg.check('#each'); await pg.fill('#ranges', '');
        await pg.focus('#per-range'); await pg.keyboard.press('Enter');
        for (let i = 0; i < 100 && !(await pg.inputValue('#ranges')); i++) await pg.waitForTimeout(20);
        assert.equal(await pg.inputValue('#ranges'), '1; 2; 3', '3 pages');
        assert.equal(await pg.isChecked('#each'), false, 'box unticked');
        assert.equal(await pg.$eval('#ranges', (e) => document.activeElement === e), true, 'focus on the field');
        await pg.click('#run');
        for (let i = 0; i < 500 && !/\b(ok|err)\b/.test(await pg.$eval('#status', (e) => e.className)); i++) await pg.waitForTimeout(20);
        assert.deepEqual(await pg.$$eval('#output a.dl', (as) => as.map((a) => a.getAttribute('download'))), ['three-parts.zip', 'three-part1.pdf', 'three-part2.pdf', 'three-part3.pdf']);
        await ctx.close();
        results.push('split: full-width semicolon, pasted lines, One file per range (mouse and keyboard)');
      }
    }
    await tool('en', 'pdf-to-images', ['three.pdf'], (pg) => pg.selectOption('#format', 'image/jpeg'), async (b) => { assert.equal(b.filter((x) => x.name.endsWith('.jpg')).length, 3); zipMatches(b); });
    // robustness: cut-off images finish (no freeze) and say so; broken EXIF is ignored; GIF/BMP accepted
    await tool('en', 'images-to-pdf', ['a.jpg', 'trunc.png', 'c.webp'], null, async (b, st) => { assert.equal(await pdfPages(b[0].buf), 3); assert.ok(/notes/.test(st) && /trunc\.png ends early/.test(st), st); });
    await tool('en', 'compress-image', ['trunc.jpg'], null, async (b, st) => { assert.equal(b.length, 1); assert.ok(/trunc\.jpg ends early/.test(st), st); });
    await tool('en', 'resize-image', ['trunc.png'], (pg) => pg.fill('#width', '100'), async (b, st) => { assert.deepEqual(pngSize(b[0].buf), [100, 225]); assert.ok(/trunc\.png ends early/.test(st), st); });
    await tool('en', 'images-to-pdf', ['bad-exif.jpg'], null, async (b, st) => { const p = (await PDFDocument.load(b[0].buf)).getPage(0); assert.deepEqual([p.getWidth(), p.getHeight()].map(Math.round), [800, 600]); assert.ok(!/notes/.test(st), st); });
    await tool('en', 'images-to-pdf', ['tiny.gif', 'pic.bmp'], null, async (b) => { const d = await PDFDocument.load(b[0].buf); assert.equal(d.getPageCount(), 2); assert.equal(Math.round(d.getPage(1).getWidth()), 64); });
    await tool('en', 'resize-image', ['pic.bmp'], (pg) => pg.fill('#width', '32'), async (b) => { assert.ok(b[0].name.endsWith('.png'), b[0].name); assert.deepEqual(pngSize(b[0].buf), [32, 24]); });
    await tool('en', 'compress-image', ['tiny.gif'], (pg) => pg.selectOption('#format', 'image/jpeg'), async (b, st) => { assert.ok(b[0].buf.equals(fs.readFileSync(path.join(FIX, 'tiny.gif'))), 'original returned'); assert.ok(/still GIF, not JPG/.test(st), st); assert.ok(!/animated/.test(st), 'a one-frame GIF is not called animated: ' + st); });
    // animated images: canvas tools keep the first frame and say so
    await tool('en', 'resize-image', ['anim.gif'], (pg) => pg.fill('#width', '1'), async (b, st) => { assert.ok(/anim\.gif is animated; only its first frame was used\./.test(st), st); });
    await tool('en', 'images-to-pdf', ['anim.gif', 'a.jpg'], null, async (b, st) => { assert.equal(await pdfPages(b[0].buf), 2); assert.ok(/anim\.gif is animated/.test(st) && !/a\.jpg is animated/.test(st), st); });
    // a cut-off JPG goes through the canvas (drawn like a viewer shows it) and is still a JPG inside the PDF
    await tool('en', 'images-to-pdf', ['trunc.jpg'], null, async (b, st) => { assert.ok(/trunc\.jpg ends early/.test(st), st); assert.ok(b[0].buf.includes(Buffer.from('/DCTDecode')), 'embedded as JPEG'); });
    { // a JPG that ends early: until 2026-12-22 its page was white all over (the canvas got nothing of it). Pages drawn
      // by Poppler at 24 dpi, compared with the page of the whole picture: mean difference per channel of the first sixth of
      // the rows, and of the last sixth from grey (128). The whole JPG beside it goes in with its own bytes.
      const os = require('os'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pdf-cut-')), read = (f) => fs.readFileSync(path.join(FIX, f)), said = [];
      const page = (buf, n) => {
        const f = path.join(dir, 'got.pdf'); fs.writeFileSync(f, buf);
        const b = require('child_process').spawnSync('pdftoppm', ['-r', '24', '-f', String(n), '-l', String(n), '-singlefile', f], { maxBuffer: 1 << 24 }).stdout; // (a PPM, written to stdout)
        const m = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(b.subarray(0, 40).toString('latin1')); assert.ok(m, 'pdftoppm drew page ' + n);
        return { row: m[1] * 3, h: +m[2], px: b.subarray(m[0].length) };
      };
      const mean = (p, from, to, of) => { let s = 0; for (let i = from * p.row; i < to * p.row; i++) s += Math.abs(p.px[i] - of(i)); return s / ((to - from) * p.row); };
      const ends = (cut, whole) => { const k = Math.floor(cut.h / 6); assert.deepEqual([cut.row, cut.h], [whole.row, whole.h], 'the same page size'); return { top: mean(cut, 0, k, (i) => whole.px[i]), bottom: mean(cut, cut.h - k, cut.h, () => 128) }; };
      // the picture in the list: drawn, not an empty canvas
      const listed = async (pg) => assert.equal(await WAIT.poll(pg, () => { const c = document.querySelector('#filelist li:first-child .fthumb canvas'); return c && c.getContext('2d').getImageData(c.width >> 1, 2, 1, 1).data[3] === 255 ? 'drawn' : null; }, null, 15000), 'drawn', 'cut JPG: its picture in the list');
      await tool('en', 'images-to-pdf', ['trunc.jpg', 'a.jpg'], listed, async (b, st) => {
        assert.ok(/trunc\.jpg ends early/.test(st) && !/a\.jpg ends early/.test(st), st);
        const r = ends(page(b[0].buf, 1), page(b[0].buf, 2));
        assert.ok(r.top <= 12 && r.bottom <= 12, `cut JPG: the top of its page as in the whole picture, the missing part grey: ${JSON.stringify(r)}`);
        assert.ok(b[0].buf.includes(read('a.jpg')), 'the whole JPG beside it: its own bytes in the PDF');
        said.push(`JPG drawn, top ${r.top.toFixed(1)} bottom ${r.bottom.toFixed(1)}`);
      });
      // a whole JPG turned by its Exif: the bytes the browser writes for the picture drawn on white at quality 0.92
      let want = null;
      await tool('en', 'images-to-pdf', ['rot6.jpg'], async (pg) => {
        want = Buffer.from(await pg.evaluate(async (b64) => {
          const img = new Image(), url = URL.createObjectURL(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
          await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url; }); URL.revokeObjectURL(url);
          const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
          const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0);
          const u = new Uint8Array(await (await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.92))).arrayBuffer()); let s = ''; for (const v of u) s += String.fromCharCode(v); return btoa(s);
        }, read('rot6.jpg').toString('base64')), 'base64');
      }, async (b, st) => { assert.ok(b[0].buf.includes(want), 'a whole turned JPG: the bytes as before'); assert.ok(!/ends early/.test(st), st); });
      // cut PNG: the part that is there; a WebP (Chromium draws nothing of it) and a JPG without picture data: refused by name, no file
      const how = {};
      const a = read('a.jpg'), c = read('c.webp'); let sos = 2; while (a[sos + 1] !== 0xda) sos += 2 + a.readUInt16BE(sos + 2);
      for (const [name, buf, whole] of [['half.png', read('trunc.png'), 'b.png'], ['half.webp', c.subarray(0, c.length >> 1), 'c.webp'], ['no-scan.jpg', a.subarray(0, sos), 'a.jpg']]) {
        fs.writeFileSync(path.join(dir, name), buf);
        const ctx = await browser.newContext(); const pg = await ctx.newPage();
        pg.on('pageerror', (e) => errors.push(`images-to-pdf cut ${name}: ${e}`));
        await pg.goto(`${base}/en/images-to-pdf/`, { waitUntil: 'networkidle' });
        await pg.setInputFiles('#file', [path.join(dir, name), path.join(FIX, whole)]); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
        const [cls, st, b64] = await pg.evaluate(async () => { const s = document.getElementById('status'), l = document.querySelector('#output a.dl'); let t = null; if (l) { t = ''; for (const v of new Uint8Array(await (await fetch(l.href)).arrayBuffer())) t += String.fromCharCode(v); t = btoa(t); } return [s.className, s.textContent, t]; });
        if (/\berr\b/.test(cls)) { assert.ok(st.includes(`${name} could not be read as an image.`), `${name}: refused by name: ${st}`); assert.ok(!/ends early/.test(st), `${name}: refused, nothing said of a page there is not: ${st}`); assert.equal(b64, null, `${name}: refused, no file`); how[name] = 'refused'; }
        else {
          how[name] = 'drawn'; const buf2 = Buffer.from(b64, 'base64'), r = ends(page(buf2, 1), page(buf2, 2));
          assert.ok(st.includes(`${name} ends early`), `${name}: the note: ${st}`); assert.ok(r.top <= 12, `${name}: the top of its page as in the whole picture: ${JSON.stringify(r)}`); said.push(`${name} drawn, top ${r.top.toFixed(1)}`);
        }
        await ctx.close();
      }
      assert.deepEqual(how, { 'half.png': 'drawn', 'half.webp': 'refused', 'no-scan.jpg': 'refused' }, 'what comes of each cut file');
      said.push('refused: ' + Object.keys(how).filter((k) => how[k] === 'refused').join(', '));
      fs.rmSync(dir, { recursive: true, force: true });
      results.push(`en/images-to-pdf: files that end early (${said.join('; ')}); whole JPGs with the same bytes as before`);
    }
    }
    async function errorAndListChecks() {
    // errors written for people, naming the file
    await toolErr('en', 'merge-pdf', ['two.pdf', 'enc.pdf'], null, /enc\.pdf is encrypted/);
    await toolErr('en', 'split-pdf', ['enc.pdf'], null, /enc\.pdf is encrypted/);
    await toolErr('en', 'organize-pdf', ['enc.pdf'], null, /enc\.pdf is encrypted/);
    await toolErr('en', 'watermark-pdf', ['enc.pdf'], null, /enc\.pdf is encrypted/);
    await toolErr('en', 'add-page-numbers', ['enc.pdf'], null, /enc\.pdf is encrypted/);
    await toolErr('en', 'merge-pdf', ['two.pdf', 'trunc.jpg'], null, /^The task did not finish\. Merging needs at least two PDF files\. Add another file, then press Start\.$/); // the .jpg is skipped at pick time
    await toolErr('en', 'split-pdf', ['three.pdf'], (pg) => pg.fill('#ranges', 'abc'), /^The task did not finish\. The page range "abc" is not valid\. Use page numbers and ranges such as 1-3, 5, with ; between files: 1-3; 4-10\.$/);
    await toolErr('en', 'split-pdf', ['three.pdf'], (pg) => pg.fill('#ranges', '2-9'), /The page range "2-9" is outside this PDF, which has pages 1 to 3\./);
    await toolErr('en', 'resize-image', ['a.jpg'], (pg) => pg.fill('#width', '0'), /^The task did not finish\. Enter a width of at least 1 pixel\.$/);
    await toolErr('en', 'images-to-pdf', ['zero.jpg'], null, /zero\.jpg is empty/);
    await toolErr('en', 'resize-image', ['a.jpg'], async (pg) => { await pg.uncheck('#noup'); await pg.fill('#width', '40000'); }, /40000 × 30000 pixels.*more than this browser can draw/);
    await toolErr('en', 'pdf-to-images', ['poster.pdf'], (pg) => pg.selectOption('#scale', '3'), /Page 1 would be 43200 × 43200 pixels at 216 dpi.*Choose 72 dpi/);
    { // the three PDF readers x broken, cut-off and page-less PDFs: one sentence with the file name each, never
      // "Something unexpected happened" and never a "Done." with nothing to download
      const want = {
        'corrupt.pdf': 'corrupt.pdf could not be read as a PDF. It may be damaged or cut off, or it may not be a PDF despite its name.',
        'half.pdf': 'half.pdf could not be read as a PDF. It may be damaged or cut off, or it may not be a PDF despite its name.',
        'nopages.pdf': 'nopages.pdf has no pages, so there is nothing to take from it.',
      };
      const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const table = [];
      for (const [f, text] of Object.entries(want)) {
        const re = new RegExp(`^The task did not finish\\. ${esc(text)}$`);
        // Watermark PDF says what it could not do with a page-less PDF in its own words (review 2026-11-30)
        const own = { 'watermark-pdf': { 'nopages.pdf': 'nopages.pdf has no pages, so there is nothing to put a watermark on.' }, 'add-page-numbers': { 'nopages.pdf': 'nopages.pdf has no pages, so there is nothing to number.' } };
        for (const [id, files, setup] of [['split-pdf', [f]], ['split-pdf', [f], (pg) => pg.fill('#ranges', '1')], ['merge-pdf', ['two.pdf', f]], ['pdf-to-images', [f]], ['organize-pdf', [f]], ['watermark-pdf', [f]], ['add-page-numbers', [f]], ['compress-pdf', [f]]]) {
          await toolErr('en', id, files, setup, own[id]?.[f] ? new RegExp(`^The task did not finish\\. ${esc(own[id][f])}$`) : re);
          table.push(`${id}${setup ? '(1)' : ''}×${f}`);
        }
      }
      results.push(`PDF readers x bad PDFs: ${table.length} cases, each the file-named sentence (${table.join(', ')})`);
    }
    { // PDF to Images stopped by its memory budget on page 2 of 3: the finished pages get a ZIP, saved at once
      const ctx = await browser.newContext({ acceptDownloads: true });
      await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => 0.0005 })); // budget about 64 KB
      const pg = await ctx.newPage(); const dls = []; pg.on('download', (d) => dls.push(d.suggestedFilename()));
      await pg.goto(`${base}/en/pdf-to-images/`, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', [path.join(FIX, 'uneven.pdf')]);
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      await WAIT.untilNode(() => dls.length, 'the ZIP download', 30000).catch(() => {}); await pg.waitForTimeout(1500); // the download event, then 1.5 s for any other
      const [cls, st] = await pg.$eval('#status', (e) => [e.className, e.textContent]);
      const links = await pg.$$eval('#output a.dl', (as) => as.map((a) => a.getAttribute('download')));
      assert.ok(/err/.test(cls) && /^The task did not finish\. Stopped after page 2 of 3: .* Your browser usually starts saving uneven-images\.zip now, one ZIP with all 2 files;/.test(st), 'stopped status: ' + st);
      assert.deepEqual(links, ['uneven-images.zip', 'uneven-001.png', 'uneven-002.png'], 'finished pages and their ZIP');
      assert.deepEqual(dls, ['uneven-images.zip'], 'the ZIP of the finished pages is saved at once');
      await ctx.close();
      results.push('pdf-to-images over its memory budget: stops at page 2 of 3, ZIP of the 2 finished pages saved automatically, links kept');
    }
    { // only files of the wrong type: the count and the reason on separate lines, the same sentence frame on PDF and image tools
      const ctx = await browser.newContext(); const pg = await ctx.newPage(); const got = [];
      for (const [id, file, want] of [
        ['split-pdf', 'a.jpg', 'Files selected: 0\nSkipped, not a PDF by its name or type: a.jpg. If it is a PDF, rename it to end in .pdf.'],
        ['compress-image', 'corrupt.pdf', 'Files selected: 0\nSkipped, not a JPG, PNG, WebP, GIF, BMP or AVIF image by its name or type: corrupt.pdf. If it is one, rename it to end in .jpg, .png, .webp, .gif, .bmp or .avif.']]) {
        await pg.goto(`${base}/en/${id}/`, { waitUntil: 'networkidle' });
        await pg.setInputFiles('#file', [path.join(FIX, file)]);
        assert.equal(await pg.$eval('#status', (e) => e.textContent), want, id + ': wrong file');
        const lines = await pg.$eval('#status', (e) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; });
        assert.ok(lines >= 2, `${id}: count and reason on separate lines (${lines})`);
        got.push(`${id} ${lines} lines`);
      }
      await ctx.close();
      results.push('wrong files only: "Files selected: 0" and the reason on their own lines, same frame on PDF and image tools (' + got.join(', ') + ')');
    }
    { // what the pages say a tool takes matches what it accepts: every format of an image tool's accept list is named
      const FORMAT_LABEL = { 'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WebP', 'image/gif': 'GIF', 'image/bmp': 'BMP', 'image/avif': 'AVIF', 'image/heic': 'HEIC', 'image/heif': 'HEIC', '.heic': 'HEIC', '.heif': 'HEIC', '.hif': 'HEIC', 'video/quicktime': 'MOV', '.mov': 'MOV', 'video/mp4': 'MP4', '.mp4': 'MP4', 'image/tiff': 'TIFF', '.tif': 'TIFF', '.tiff': 'TIFF', 'image/svg+xml': 'SVG' }; // MOV and MP4: Remove Location; TIFF: TIFF to PDF; HEIC, TIFF and SVG: Convert Image takes them to refuse them with a reason
      for (const t of TOOLS.filter((x) => x.accept.startsWith('image/'))) {
        for (const s of [t.description.en]) for (const m of t.accept.split(',')) assert.ok(new RegExp(`\\b${FORMAT_LABEL[m]}\\b`).test(s), `${t.id}: "${s}" does not name ${FORMAT_LABEL[m]}`);
      }
      const c = TOOLS.find((x) => x.id === 'compress-image');
      // its lead (also the home card) names what it writes: JPG or WebP (quality or a size in KB) and the two PNG formats
      // with the words of their menu labels
      const lbl = (k) => c.strings.en[k].replace(/^PNG, /, '');
      assert.ok(/JPG or WebP/.test(c.short.en) && /\bKB\b/.test(c.short.en) && /\bPNG\b/.test(c.short.en) && c.short.en.includes(lbl('pngSameLabel')) && c.short.en.includes(lbl('pngFewerLabel')), 'Compress Image: its lead names JPG or WebP, a size in KB and both PNG formats: ' + c.short.en);
      // Organize PDF Pages: before a file is chosen the page size choice is not shown, so its lead says it can resize pages
      const { UI: U } = await import(path.join(ROOT, 'tools.mjs'));
      const o = TOOLS.find((x) => x.id === 'organize-pdf');
      assert.ok(/\bresize\b/.test(o.short.en) && o.short.en.includes(U.en.a4) && o.short.en.includes(U.en.letter), 'Organize PDF Pages: its lead names resizing to A4 and US Letter: ' + o.short.en);
      results.push('format lists: image tools name every accepted format (JPG, PNG, WebP, GIF, BMP, AVIF; HEIC, MOV, MP4 on Remove Location); Compress Image lead: JPG or WebP, KB, both PNG formats; Organize lead: resize to A4, US Letter');
    }
    { // files of other types are named at pick time instead of vanishing
      const ctx = await browser.newContext(); const pg = await ctx.newPage();
      await pg.goto(`${base}/en/merge-pdf/`, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', [path.join(FIX, 'two.pdf'), path.join(FIX, 'two-pdf.txt')]);
      assert.equal(await pg.$$eval('#filelist li', (l) => l.length), 1);
      const st = await pg.$eval('#status', (e) => e.textContent);
      assert.ok(/Skipped.*two-pdf\.txt.*rename it to end in \.pdf/.test(st), st);
      await ctx.close();
      results.push('en/merge-pdf: skipped file named in status');
    }
    { // a .pdf whose browser-reported type is unusual (application/x-pdf, octet-stream) is still accepted
      const ctx = await browser.newContext(); const pg = await ctx.newPage();
      await pg.goto(`${base}/en/merge-pdf/`, { waitUntil: 'networkidle' });
      const buf = fs.readFileSync(path.join(FIX, 'two.pdf'));
      await pg.setInputFiles('#file', [{ name: 'a.pdf', mimeType: 'application/x-pdf', buffer: buf }, { name: 'b.pdf', mimeType: 'application/octet-stream', buffer: buf }]);
      assert.equal(await pg.$$eval('#filelist li', (l) => l.length), 2, 'odd PDF types accepted');
      await ctx.close();
      results.push('en/merge-pdf: .pdf with odd reported type accepted');
    }
    { // with a mouse on a wide screen (style.css, 2026-12-15 third pass; operator: "버튼 크기가 좀 너무 크고 좀 올드") what
      // is pressed or typed in a tool box is 40 px: between 39.5 and 40.5 there, so a rule left out or a query changed
      // fails; with touch (1440 px too) and on a phone each keeps its own size (48 px, 44 px where the tool made it 44).
      // Measured on copies of the tools' markup put in one tool box (most show only after a file of their tool); the
      // query is read back from style.css, so the one tried is the one the page uses
      const MQ = '(hover: hover) and (pointer: fine) and (min-width: 768px) and (not (any-pointer: coarse))';
      const PROBES = [ // [what, markup, measured element, its floor with touch, width too]
        ['a button in the options', '<div class="options"><button type="button" class="btn small">One file per range</button></div>', '.btn', 47.5],
        ['a label in the options', '<div class="options"><label><input type="checkbox"> a</label></div>', 'label', 47.5],
        ['a select in the options', '<div class="options"><label>a <select><option>b</option></select></label></div>', 'select', 47.5],
        ['a number field in the options', '<div class="options"><input type="number" aria-label="a"></div>', 'input', 47.5],
        ['a text field in the options', '<div class="options"><input type="text" aria-label="a"></div>', 'input', 47.5],
        ['a date field in the options', '<div class="options"><input type="date" aria-label="a"></div>', 'input', 47.5],
        ['a password field (Unlock, Protect PDF)', '<div class="options"><input type="password" aria-label="a"></div>', 'input', 47.5],
        ['a slider in the options', '<div class="options"><input type="range" aria-label="a"></div>', 'input', 47.5], // (44 px with touch until 2026-12-16)
        ['Crop Image round button', '<div class="options" data-tool="crop-image"><fieldset class="crop-fit"><legend>a</legend><label><input type="radio" name="pr1"> b</label></fieldset></div>', 'input', 47.5, true],
        ['Merge EPUB round button', '<div class="options"><div class="me-toc"><label><input type="radio" name="pr2"> b</label></div></div>', 'input', 47.5, true],
        ['Split Long PDF Page round button', '<div class="options" data-tool="split-long-pdf-page"><div class="lp-mode"><label><input type="radio" name="pr3"> b</label></div></div>', 'input', 47.5, true],
        ['Unmerge Cells round button', '<div class="options" data-tool="unmerge-cells-and-fill"><div class="um-modes"><label><input type="radio" name="pr4"> b</label></div></div>', 'input', 47.5, true],
        ['a pick-one round button', '<div class="options"><fieldset class="pick-one"><legend>a</legend><label><input type="radio" name="pr5"> b</label></fieldset></div>', 'input', 47.5, true],
        ['Edit EPUB Metadata area label', '<div class="options"><div class="em-book"><label class="em-area">a</label></div></div>', 'label', 47.5],
        ['MKV Default Track field', '<div class="options"><div class="mkt-table"><table><tbody><tr><td><input type="text" aria-label="a"></td></tr></tbody></table></div></div>', 'input', 47.5],
        ['MKV Default Track box', '<div class="options"><div class="mkt-table"><label class="mkt-hit"><input type="checkbox" aria-label="a"></label></div></div>', 'label', 47.5, true],
        ['MKV Default Track title field', '<div class="options"><div class="mkt-title"><label>a <input type="text"></label></div></div>', 'input', 47.5],
        ['MP3 Volume slider', '<div class="options"><fieldset class="mg-change"><legend>a</legend><input type="range" id="mg-range" aria-label="b"></fieldset></div>', 'input', 47.5],
        ['Fix MP3 Tag Encoding box', '<div class="mt-table"><table><tbody><tr><td><label class="mt-tick"><input type="checkbox" aria-label="a"></label></td></tr></tbody></table></div>', 'label', 47.5, true],
        ['Organize PDF page tool', '<div class="pg-acts"><button type="button" class="btn small">a</button></div>', '.btn', 43.5, true],
        ['Sign PDF made signature', '<div class="sg-made"><button type="button" class="sg-made-btn btn small">a</button></div>', '.btn', 47.5, true],
        ['HWP Viewer view choice', '<div class="output"><fieldset class="hv-view"><legend>a</legend><label><input type="radio" name="pr6"> b</label></fieldset></div>', 'label', 43.5],
        ['XLS to XLSX sheet menu', '<div class="xx-preview"><label>a <select><option>b</option></select></label></div>', 'select', 47.5],
        ['Webarchive Viewer menu', '<div class="wa-pick"><label for="pr7">a</label><select id="pr7"><option>b</option></select></div>', 'select', 47.5],
        ['Email File Viewer page field', '<form class="ev-goto"><label for="pr8">a</label><input id="pr8" type="number"></form>', 'input', 47.5],
      ];
      const got = [];
      for (const [w, mob, touch] of [[1440, false, false], [1440, false, true], [360, true, true]]) {
        const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, isMobile: mob, hasTouch: touch }); const pg = await ctx.newPage();
        await pg.goto(`${base}/en/merge-pdf/`, { waitUntil: 'load' });
        const r = await pg.evaluate(([MQ, PROBES]) => {
          const fine = matchMedia(MQ).matches, tool = document.querySelector('main .tool'), bad = [];
          const sheetMq = [...new Set([...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((x) => x instanceof CSSMediaRule && /pointer: fine/.test(x.conditionText)).map((x) => x.conditionText))];
          for (const [what, html, sel, floor, wide] of PROBES) {
            const box = document.createElement('div'); box.innerHTML = html; tool.append(box);
            const e = box.querySelector(sel), b = e.getBoundingClientRect(), dims = wide ? [b.height, b.width] : [b.height];
            if (dims.some((d) => (fine ? d < 39.5 || d > 40.5 : d < floor))) bad.push(`${what} ${Math.round(b.width * 10) / 10}x${Math.round(b.height * 10) / 10} (want ${fine ? '40' : '>= ' + (floor + 0.5)})`);
            box.remove();
          }
          return { fine, sheetMq, bad };
        }, [MQ, PROBES]);
        // and the folder buttons the scripts of two tools put in the drop box, in a row kept for them from the first paint
        // (none on a phone with a coarse pointer)
        for (const [id, sel] of [['rename-photos-by-date-taken', '.drop .rnp-folder'], ['search-multiple-pdfs', '.drop .smp-folder']]) {
          if (mob) continue;
          await pg.goto(`${base}/en/${id}/`, { waitUntil: 'load' });
          const h = await pg.locator(sel).evaluate((e) => e.getBoundingClientRect().height, null, { timeout: 15000 });
          if (r.fine ? h < 39.5 || h > 40.5 : h < 47.5) r.bad.push(`${id} folder button ${Math.round(h * 10) / 10} tall (want ${r.fine ? '40' : '>= 48'})`);
        }
        const at = `${w} px${touch ? ' touch' : ''}`;
        assert.deepEqual(r.sheetMq, [MQ], `${at}: style.css has its mouse-and-wide-screen rules under the query tried here`);
        assert.equal(r.fine, !touch, `${at}: the mouse-and-wide-screen query ${!touch ? 'matches' : 'does not match'} (so both sizes are tried)`);
        assert.deepEqual(r.bad, [], `${at}: controls of the tools not at their size: ${r.bad.join(' | ')}`);
        got.push(at);
        await ctx.close();
      }
      results.push(`controls of the tools (${PROBES.length} kinds, copies of their markup, and 2 folder buttons): 40 px with a mouse at 1440 px, their own 48 / 44 px with touch (${got.slice(1).join(', ')})`);
    }
    { // the edge of the mouse-and-wide-screen query (2026-12-16): with a mouse, a window 767 px wide keeps the 48 px of a
      // finger and one 768 px wide has the 40 px; the same for a button and a slider in a tool box and the home's short list
      const MQ = '(hover: hover) and (pointer: fine) and (min-width: 768px) and (not (any-pointer: coarse))';
      const seen = {};
      for (const w of [767, 768]) {
        const ctx = await browser.newContext({ viewport: { width: w, height: 900 } }); const pg = await ctx.newPage();
        await pg.goto(`${base}/en/merge-pdf/`, { waitUntil: 'load' });
        const tool = await pg.evaluate((MQ) => {
          const box = document.createElement('div');
          box.innerHTML = '<div class="options"><button type="button" class="btn small">a</button><input type="range" aria-label="b"><select aria-label="c"><option>d</option></select></div>';
          document.querySelector('main .tool').append(box);
          const h = (sel) => Math.round(box.querySelector(sel).getBoundingClientRect().height * 10) / 10;
          const r = { fine: matchMedia(MQ).matches, button: h('.btn'), slider: h('input[type=range]'), menu: h('select'), start: Math.round(document.querySelector('#run, .picker').getBoundingClientRect().height * 10) / 10 };
          box.remove();
          return r;
        }, MQ);
        await pg.goto(`${base}/en/`, { waitUntil: 'load' });
        // the lowest link: at 767 px a long name may wrap to two lines and be taller than the 48 px floor
        const home = await pg.$$eval('.home-start a', (l) => Math.min(...l.map((a) => Math.round(a.getBoundingClientRect().height * 10) / 10)));
        seen[w] = { ...tool, home };
        await ctx.close();
      }
      assert.deepEqual(seen, { 767: { fine: false, button: 48, slider: 48, menu: 48, start: 48, home: 48 }, 768: { fine: true, button: 40, slider: 40, menu: 40, start: 40, home: 40 } }, 'a mouse at 767 and 768 px: 48 then 40 px');
      results.push('a mouse at 767 px: buttons, sliders, menus, Start and the home short list 48 px; at 768 px: 40 px');
    }
    }
    // Korean pages (2026-12-03): the Korean home and the Korean page of each tool in KO_IDS. Each tool runs its 360 px
  // phone files (TOOL_TESTS mobile) on its Korean page at 360 and 320 px wide: a result, no sideways scroll, controls and
  // download links >= 48 px at 360, the header one row; axe with the result on screen. No English left on the page: no
  // value of the English page's strings (and of UI.en and the tools' English texts) appears in the Korean page's text,
  // labels, title or description, before or after the run, and no Korean string is the English one (KO_ENGLISH_OK:
  // names kept in English on purpose). The Korean home: its tool cards are the Korean pages, every other tool is a link
  // to its English page marked "(영어)", and the privacy and contact pages are reached from it.
  async function koPagesChecks() {
    const { UI: UU, TOOLS: TT } = await import(path.join(ROOT, 'tools.mjs'));
    assert.deepEqual(fs.readdirSync(path.join(ROOT, 'content/ko')).filter((f) => f.endsWith('.md') && !f.startsWith('_')).map((f) => f.slice(0, -3)).sort(), [...KO_IDS].sort(), 'content/ko tool pages = KO_IDS');
    // English that a Korean page may show (each with why): a paper size and a word of an English document title the page links, marked (영어)
    const KO_ENGLISH_OK = { 'US Letter': 'the paper size name', Opening: 'title of the Microsoft article "Opening CSV UTF-8 files correctly in Excel", linked as (영어) on the CSV page' };
    const strings = []; const walk = (v) => { if (typeof v === 'string') strings.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
    walk(UU.en); for (const t of TT) { for (const f of ['name', 'short', 'title', 'description', 'limit', 'run', 'runAgain', 'startDisabled']) if (t[f]?.en) strings.push(t[f].en); if (t.strings?.en) walk(t.strings.en); }
    // an English fragment: a piece between {placeholders} with a word of 4+ Latin letters and a small letter, several words or one capitalised word
    const frags = [...new Set(strings.flatMap((v) => v.split(/\{\w+\}/)).map((f) => f.replace(/^[\s.,:;()—–-]+|[\s.,:;()—–-]+$/g, '')).filter((x) => /[A-Za-z]{4,}/.test(x) && /[a-z]/.test(x) && (x.includes(' ') || /^[A-Z][a-z]{3,}$/.test(x)) && !(x in KO_ENGLISH_OK)))];
    const res = frags.map((f) => [f, new RegExp(`(^|[^A-Za-z0-9_])${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9_]|$)`)]);
    assert.ok(frags.length > 500, 'English fragments to look for: ' + frags.length);
    // (the file's own content is left out: table cells and the paragraphs of an HWP document hold what the test file says)
    const shown = (pg) => pg.evaluate(() => { const b = document.body.cloneNode(true); b.querySelectorAll('script, style, td, .hv-p').forEach((e) => e.remove()); return [document.title, document.querySelector('meta[name="description"]').content, b.textContent,
      ...[...document.querySelectorAll('[aria-label], [title], [alt], [placeholder], [aria-valuetext]')].flatMap((e) => ['aria-label', 'title', 'alt', 'placeholder', 'aria-valuetext'].map((a) => e.getAttribute(a)).filter(Boolean))].join('\n'); });
    const noEnglish = (text, where) => {
      const hits = res.filter(([, re]) => re.test(text)).map(([f]) => f);
      assert.deepEqual(hits, [], `${where}: English strings on a Korean page`);
      assert.ok(!/\bundefined\b|\{[a-z][A-Za-z]*\}/.test(text), `${where}: a missing string or an unfilled {placeholder}: ${(text.match(/.{0,40}(\bundefined\b|\{[a-z][A-Za-z]*\}).{0,40}/) || [''])[0]}`);
    };
    const axeSrc = fs.readFileSync(AXE, 'utf8');
    // header: one row (<= 60 px) at 360, as the header menu check asks of English pages; at 320 at most two rows: with the
    // language menu (EN · KO) the header of any page with two versions, English ones too, wraps there (79 px, 2026-12-03)
    const HEADER_MAX = { 360: 60, 320: 100 };
    let ran = 0;
    for (const [w, h] of [[360, 740], [320, 640]]) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true, deviceScaleFactor: 1, acceptDownloads: true });
      for (const id of KO_IDS) {
        const pg = await ctx.newPage();
        pg.on('pageerror', (e) => errors.push(`ko/${id} ${w}: ${e}`));
        pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
        await pg.goto(`${base}/ko/${id}/`, { waitUntil: 'networkidle' });
        const en = JSON.parse((await (await fetch(`${base}/en/${id}/`)).text()).match(/<script id="ui-strings" type="application\/json">([\s\S]*?)<\/script>/)[1]);
        const ko = JSON.parse(await pg.$eval('#ui-strings', (e) => e.textContent));
        const same = Object.keys(ko).filter((k) => !(k in en) || (ko[k] === en[k] && /[a-z]{4,}/.test(String(ko[k]).replace(/\{\w+\}/g, '')) && !Object.keys(KO_ENGLISH_OK).some((x) => ko[k] === x)));
        assert.deepEqual(same, [], `ko/${id}: strings the English page has the same (or does not have)`);
        if (w === 360) noEnglish(await shown(pg), `ko/${id} before a file`);
        await pg.setInputFiles('#file', toolFiles(id, 'mobile'));
        await toolSetup(pg, id);
        await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 60000 });
        await pg.waitForSelector('#output a.dl');
        const m = await pg.evaluate(() => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, header: Math.round(document.querySelector('header.top').getBoundingClientRect().height), links: document.querySelectorAll('#output a.dl').length,
          small: innerWidth > 340 ? [...document.querySelectorAll('.tools-nav a, .picker, #run, .options label, .options select, .options input:not([type=checkbox]):not([type=radio]):not([type=range]), .filelist button, #output a.dl')].filter((e) => e.getClientRects().length && e.checkVisibility()).map((e) => [(e.getAttribute('aria-label') || e.textContent).trim().slice(0, 25), e.getBoundingClientRect()]).filter(([, r]) => r.height < 47.5 || r.width < 47.5).map(([n, r]) => `${n} ${Math.round(r.width)}x${Math.round(r.height)}`) : [] }));
        assert.ok(m.hscroll === 0 && m.header <= HEADER_MAX[w] && m.links >= 1 && !m.small.length, `ko/${id} at ${w} px after the run: ${JSON.stringify(m)}`);
        noEnglish(await shown(pg), `ko/${id} at ${w} px after the run`);
        if (w === 360) {
          await pg.addScriptTag({ content: axeSrc }).catch(async () => pg.evaluate(axeSrc));
          const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target.join(' ')}`)));
          assert.deepEqual(v, [], `axe 360px ko/${id} with the result: ${v.join(' | ')}`);
        }
        ran++;
        await pg.close();
      }
      { // the Korean home at this width: no sideways scroll, header one row, no English strings
        const pg = await ctx.newPage(); await pg.goto(`${base}/ko/`, { waitUntil: 'load' });
        const m = await pg.evaluate(() => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, header: Math.round(document.querySelector('header.top').getBoundingClientRect().height) }));
        assert.ok(m.hscroll === 0 && m.header <= HEADER_MAX[w], `/ko/ at ${w} px: ${JSON.stringify(m)}`);
        noEnglish(await shown(pg), `/ko/ at ${w} px`);
        await pg.close();
      }
      await ctx.close();
    }
    { // the Korean home: cards = the Korean tool pages (TOOLS order); every other tool once, as its English page, marked;
      // the privacy policy and contact page reached from the footer (English pages, marked)
      const h = await (await fetch(`${base}/ko/`)).text();
      const cards = [...h.matchAll(/<li class="card"><a href="([^"]+)">/g)].map((x) => x[1]);
      assert.deepEqual(cards, TT.filter((x) => KO_IDS.includes(x.id)).map((x) => `/ko/${x.id}/`), '/ko/: cards are the Korean tool pages');
      const other = (h.match(/<section class="home-other"[\s\S]*?<\/section>/) || [''])[0];
      const links = [...other.matchAll(/<a href="([^"]+)" hreflang="en">([^<]+)<\/a>/g)];
      assert.deepEqual(links.map((x) => x[1]).sort(), PAGE_IDS.filter((id) => !KO_IDS.includes(id)).map((id) => `/en/${id}/`).sort(), '/ko/: every other tool once, as its English page');
      assert.ok(links.every((x) => x[2].endsWith(' (영어)')), '/ko/: links to English pages say (영어)');
      // every link from a Korean page to an English page (/en/… or /), the language menu's EN aside: hreflang="en" and "(영어)" at the end of its text
      let enLinked = 0;
      for (const p of KO_PAGES) for (const [, href, attrs, text] of (await (await fetch(base + p)).text()).replace(/<nav class="langs"[\s\S]*?<\/nav>/, '').matchAll(/<a href="(\/en\/[^"]*|\/)"([^>]*)>([^<]*)<\/a>/g)) { assert.ok(/hreflang="en"/.test(attrs) && /\(영어\)$/.test(text), `${p}: link to the English page ${href}: ${attrs} ${text}`); enLinked++; }
      assert.ok(enLinked > 100, 'links from Korean pages to English pages checked: ' + enLinked);
      for (const [slug, label] of [['privacy', UU.ko.privacyPolicy], ['contact', UU.ko.contact]]) for (const p of KO_PAGES) assert.ok((await (await fetch(base + p)).text()).includes(`<a href="/en/${slug}/" hreflang="en">${label} (영어)</a>`), `${p}: footer links the ${slug} page (English, marked)`);
    }
    results.push(`Korean pages: ${KO_PAGES.length} (${KO_PAGES.join(' ')}); ${ran} runs of the 360 px phone files at 360 and 320 px with a result, no sideways scroll, header one row (<= 60 px) at 360 and at most two rows (<= 100 px) at 320, controls >= 48 px at 360, axe 0 at 360 with the result; no English string (${res.length} fragments looked for, ${Object.keys(KO_ENGLISH_OK).length} allowed) and no missing string before or after the run; home cards, every link to an English page with hreflang="en" and (영어), privacy and contact from every Korean page`);
  }
  async function pageChecklistChecks() {
      // ---------- page checklist (bets/webtools/improve/2026-11-29-page-checklist.md, 25 items) ----------
      // The items a machine can judge that no other section covers, on every page of the built site:
      //   3  no empty page: <main> has text and a paragraph (word counts are recorded, not judged: no official minimum)
      //   4  7-gram overlap between tool and guide pages, limits A <= 10% and B <= 20% (tests/page-checklist.py)
      //   5  heading order similarity between pages of the same type <= 0.35 (tests/page-checklist.py)
      //   9  a title and a meta description on every page, none the same as another page's; one non-empty h1
      //  18  no person in the structured data (no Person, no author other than the site)
      //  21  structured data = what the page shows: WebPage name / Article headline = the h1, Article description = the
      //      meta description, each breadcrumb item a visible link with that name, the last one the h1
      //  22  every internal link of every page answers 200 (after at most one redirect to a page that does)
      //  13  no ad script on a dead-end screen (the 404 page) in ad mode (from the site section's ad-mode build)
      // Covered elsewhere (not repeated): 1 tool runs (tool sections), 7 guide raw data links (research-guides), 15 offline
      // and no other host (options-offline, the external list), 17 the made-by line (research-guides), 19 status,
      // noindex, canonical, sitemap (site), 20 narrow screens and axe (wide-layout, a11y), 23 hreflang (site),
      // 24 dates (site), Coming next names without link or date (research-guides), tool page title and description
      // lengths (site). The rest is for people (2, 6, 8, 11, 25) or for when ads are on (10, 12, 14).
      // A page that fails an item and cannot be fixed in the same change goes into PAGE_DEBTS with why; the run then
      // passes and says "page checklist debts: N" in its summary. A debt that no longer fails must leave the list.
      const PAGE_DEBTS = {
        // Tool pages and the guide list carry BreadcrumbList "Home > <page>" but show no breadcrumb line: their only link
        // to / is the brand "TabGarden" (guide pages show "Home > Guides"). Structured data guidelines: "Don't mark up
        // content that is not visible to readers of the page." The 2026-12-01 checklist run (improve/2026-12-01-page-
        // checklist-run.md) passed item 21; whether "Home" must be a visible link name is for the judging role.
        '21-breadcrumb-name tool pages': 'BreadcrumbList names "Home"; the page links / only as "TabGarden" (no breadcrumb line shown)',
        '21-breadcrumb-name other pages': 'the guide list: BreadcrumbList names "Home"; the page links / only as "TabGarden"',
      };
      const paths = builtPages(DIST).all;
      const read = (p) => fs.readFileSync(path.join(DIST, p, 'index.html'), 'utf8');
      const unesc = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
        .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, '\u00a0').replace(/&amp;/g, '&');
      const text = (h) => unesc(h.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      const fails = [], seen = { title: new Map(), desc: new Map() }, links = new Map(), crumbNames = {};
      const types = Object.fromEntries(paths.map((p) => [p, PAGE_IDS.some((id) => p === `/en/${id}/` || p === `/ko/${id}/`) ? 'tool' : /^\/en\/guides\/[^/]+\/$/.test(p) ? 'guide' : 'other']));
      const check = (item, p, ok, value) => { if (!ok) fails.push(`${item} ${p}: ${value}`); };
      let minWords = Infinity, minAt = '';
      for (const p of paths) {
        const html = read(p);
        const title = unesc((html.match(/<title>([^<]*)<\/title>/) || [, ''])[1]), desc = unesc((html.match(/<meta name="description" content="([^"]*)"/) || [, ''])[1]);
        check('9-title', p, title.length > 0, 'no title'); check('9-description', p, desc.length > 0, 'no meta description');
        for (const [k, v] of [['title', title], ['desc', desc]]) { if (seen[k].has(v)) fails.push(`9-${k === 'title' ? 'title' : 'description'} ${p}: the same as ${seen[k].get(v)}`); else seen[k].set(v, p); }
        const h1s = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)].map((m) => text(m[1]));
        check('9-h1', p, h1s.length === 1 && h1s[0].length > 0, `${h1s.length} h1 (${h1s.join(' | ')})`);
        const main = (html.match(/<main\b[^>]*>([\s\S]*)<\/main>/) || [, ''])[1].replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/g, '');
        const words = (text(main).match(KO_PAGES.includes(p) ? /[\p{L}\p{N}_]+/gu : /\w+/g) || []).length; // Korean pages: words of Unicode letters (\w is ASCII only)
        check('3-empty', p, words > 0 && /<p\b/.test(main), `${words} words in <main>`);
        if (words < minWords) { minWords = words; minAt = p; }
        const lds = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
        const flat = JSON.stringify(lds);
        check('18-person', p, !/"@type":"Person"/.test(flat) && lds.every((o) => !o.author || o.author['@type'] === 'Organization'), 'a person in the structured data');
        const page = lds.find((o) => o['@type'] === 'WebPage'), art = lds.find((o) => o['@type'] === 'Article'), crumbs = lds.find((o) => o['@type'] === 'BreadcrumbList');
        if (page) check('21-name', p, page.name === h1s[0], `WebPage name "${page.name}", h1 "${h1s[0]}"`);
        if (art) { check('21-headline', p, art.headline === h1s[0], `Article headline "${art.headline}", h1 "${h1s[0]}"`); check('21-description', p, art.description === desc, 'Article description is not the meta description'); }
        if (crumbs) {
          const items = crumbs.itemListElement;
          const visible = new Set([...html.replace(/<head>[\s\S]*?<\/head>/, '').matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => `${m[1]} ${text(m[2])}`));
          const linked = new Set([...visible].map((v) => v.split(' ')[0]));
          for (const it of items.slice(0, -1)) {
            const u = new URL(it.item).pathname;
            check('21-breadcrumb', p, linked.has(u), `${u} ("${it.name}") is not linked on the page`);
            // the same name on a visible link: gathered per page type below (one entry for all the pages of a type)
            if (linked.has(u) && !visible.has(`${u} ${it.name}`)) (crumbNames[types[p]] ||= []).push(`${p} "${it.name}"`);
          }
          check('21-breadcrumb', p, items.at(-1).name === h1s[0] && new URL(items.at(-1).item).pathname === p, `last breadcrumb "${items.at(-1).name}" ${new URL(items.at(-1).item).pathname}, h1 "${h1s[0]}"`);
        }
        for (const m of html.matchAll(/\shref="(\/(?!\/)[^"#?]*)(?:[?#][^"]*)?"/g)) if (!links.has(m[1])) links.set(m[1], p);
      }
      // 22: every internal address, as the server answers it (tests/serve.cjs: Pages rules, _redirects)
      const bad = [];
      for (const [u, from] of links) {
        let r = await fetch(base + u, { redirect: 'manual' });
        if (r.status >= 300 && r.status < 400) { const to = r.headers.get('location'); r = await fetch(new URL(to, base + u), { redirect: 'manual' }); }
        if (r.status !== 200) bad.push(`${u} (on ${from}): ${r.status}`);
        await r.arrayBuffer().catch(() => {});
      }
      for (const b of bad) fails.push('22-link ' + b);
      for (const [ty, list] of Object.entries(crumbNames)) fails.push(`21-breadcrumb-name ${ty} pages: ${list.length} breadcrumb items whose name is on no visible link to that address (${list.join(', ')})`);
      // 13: what the site-builds section found in its ad-mode build (it runs first, both run in every scope)
      assert.ok(adModeDeadEnds, 'page checklist item 13 needs the site-builds section\'s ad-mode build (site-builds runs before page-checklist)');
      fails.push(...adModeDeadEnds);
      // 4 and 5: the baseline scripts' measures (python3, as the other checks of this file)
      const tj = path.join(require('os').tmpdir(), `tg-pc-${process.pid}.json`);
      fs.writeFileSync(tj, JSON.stringify(TOOLS.map((t) => ({ id: t.id, name: t.name.en, ...(t.name.ko ? { name_ko: t.name.ko } : {}) }))));
      const pc = JSON.parse(require('child_process').execFileSync('python3', ['-I', path.join(__dirname, 'page-checklist.py'), DIST, tj], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 120000 }));
      fs.rmSync(tj, { force: true });
      assert.deepEqual(Object.keys(pc.pages), paths, 'page-checklist.py read every page');
      // the searchers' words in each English tool and guide page's head, read from the sources and from this build
      // (tests/head-terms.test.mjs, 2026-12-11)
      const ht = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'head-terms.test.mjs'), '--dist', DIST], { encoding: 'utf8', timeout: 120000 });
      assert.equal(ht.status, 0, 'tests/head-terms.test.mjs:\n' + ht.stdout + ht.stderr);
      results.push(ht.stdout.trim().split('\n').pop());
      for (const [k, item] of [['A', '4-overlap-A'], ['B', '4-overlap-B'], ['H', '5-headings']]) for (const [a, b, v] of pc.over[k]) fails.push(`${item} ${a} x ${b}: ${(k === 'H' ? v : (v * 100).toFixed(1) + '%')}`);
      // debts: a failure listed in PAGE_DEBTS passes with its reason; a listed debt that no longer fails is an error
      const key = (f) => f.replace(/: .*$/, '');
      const owed = fails.filter((f) => PAGE_DEBTS[key(f)]), fresh = fails.filter((f) => !PAGE_DEBTS[key(f)]);
      const stale = Object.keys(PAGE_DEBTS).filter((k) => !fails.some((f) => key(f) === k));
      assert.deepEqual(fresh, [], 'page checklist (bets/webtools/improve/2026-11-29-page-checklist.md): fix the page, or list it in PAGE_DEBTS with why. Failing: ' + fresh.slice(0, 20).join(' | '));
      assert.deepEqual(stale, [], 'PAGE_DEBTS entries that no longer fail: take them out: ' + stale.join(' | '));
      pageDebts = owed.map((f) => `${f} [${PAGE_DEBTS[key(f)]}]`);
      const t = pc.top;
      results.push(`page checklist on ${paths.length} pages: titles and descriptions present and unique, one h1 each, no empty <main> (fewest words ${minWords} on ${minAt}), no person in structured data, WebPage/Article/breadcrumbs = what the page shows, ${links.size} internal addresses all 200; 7-gram over ${pc.pairs} tool and guide pairs: A max ${(t.A[0] * 100).toFixed(1)}% (${t.A[1]} x ${t.A[2]}, limit 10%), B max ${(t.B[0] * 100).toFixed(1)}% (${t.B[1]} x ${t.B[2]}, limit 20%); headings max ${t.H[0]} (${t.H[1]} x ${t.H[2]}, limit 0.35); debts ${owed.length}`);
    }
    // the rules that pick the sections (tests/scope.mjs), on this checkout's tools.mjs and e2e.cjs
    async function scopeRuleChecks() {
      const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'scope.test.mjs')], { encoding: 'utf8' });
      assert.equal(r.status, 0, 'tests/scope.test.mjs:\n' + r.stdout + r.stderr);
      results.push(r.stdout.trim().split('\n').pop());
      // the parallel runner with made-up jobs: exit codes, a failed section, ends of process groups, E2E_JOBS values
      const j = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'e2e-jobs.test.cjs')], { encoding: 'utf8', timeout: 300000 });
      assert.equal(j.status, 0, 'tests/e2e-jobs.test.cjs:\n' + j.stdout + j.stderr);
      results.push(j.stdout.trim().split('\n').pop());
      // the machine slots every heavy test run takes (tests/machine-slots.cjs), with made-up work in a folder of its own
      const m = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'machine-slots.test.cjs')], { encoding: 'utf8', timeout: 300000 });
      assert.equal(m.status, 0, 'tests/machine-slots.test.cjs:\n' + m.stdout + m.stderr);
      results.push(m.stdout.trim().split('\n').pop());
      // one temporary root per run, gone however the run ends, and every test file inside it (tests/tmp-root.cjs); the
      // shared waits of the browser tests and no new copies of them (tests/wait.cjs); the time limit and one more try of
      // every test-file maker (tests/run-maker.cjs) and of every other python3 call (tests/python-again.cjs)
      for (const t of ['tmp-root.test.cjs', 'wait.test.cjs', 'run-maker.test.cjs', 'python-again.test.cjs']) {
        const w = require('child_process').spawnSync(process.execPath, [path.join(__dirname, t)], { encoding: 'utf8', timeout: 300000 });
        assert.equal(w.status, 0, `tests/${t}:\n` + w.stdout + w.stderr);
        results.push(w.stdout.trim().split('\n').pop());
      }
    }
    // ---------- sections: one table, one loop. E2E_SCOPE picks which run (tests/scope.mjs works it out from a diff) ----------
    // tools: the tool ids a section checks, '@pages' (scans the built site: pages, links, metadata, sitemap, headers,
    // layout, CLS, accessibility, private words), '@smoke' (every tool page loads, draws its options and finishes one run)
    // or '@all' (checks every tool). E2E_SCOPE=full (default) runs all; pages runs '@pages'; tools:<id>,<id> runs
    // '@pages', '@smoke', '@all' and the sections naming one of the ids. One entry per line, in this form (scope.mjs reads it).
    // A new tool adds its section here; a tool of tools.mjs that no section names fails every run.
    const SECTIONS = [ // SECTIONS-BEGIN
      { name: 'source', tools: ['@pages'], run: sourceChecks },
      { name: 'pdf-pages-node', tools: ['merge-pdf', 'split-pdf', 'organize-pdf', 'compress-pdf', 'split-long-pdf-page'], run: pdfPagesNodeChecks },
      { name: 'pdf-chains-node', tools: ['merge-pdf', 'split-pdf', 'organize-pdf', 'compress-pdf', 'split-long-pdf-page'], run: pdfChainsNodeChecks }, // tests/pdf-chains.mjs
      { name: 'watermark-node', tools: ['watermark-pdf'], run: watermarkNodeChecks },
      { name: 'page-numbers-node', tools: ['add-page-numbers'], run: pageNumbersNodeChecks },
      { name: 'page-size-node', tools: ['organize-pdf', 'split-long-pdf-page'], run: pageSizeNodeChecks },
      { name: 'long-page-node', tools: ['split-long-pdf-page'], run: longPageNodeChecks },
      { name: 'pdf-grid-node', tools: ['split-long-pdf-page'], run: pdfGridNodeChecks },
      { name: 'ssim-node', tools: ['compress-image'], run: ssimNodeChecks },
      { name: 'location-node', tools: ['remove-location'], run: locationNodeChecks },
      { name: 'exif-orientation-node', tools: ['images-to-pdf', 'heic-to-jpg', 'crop-image', 'resize-image', 'edit-epub-metadata'], run: exifOrientationNodeChecks },
      { name: 'wav-node', tools: ['repair-wav'], run: wavNodeChecks },
      { name: 'zip-names-node', tools: ['fix-zip-file-names'], run: zipNamesNodeChecks },
      { name: 'csv-node', tools: ['fix-csv-for-excel'], run: csvNodeChecks },
      { name: 'vcf-node', tools: ['vcf-to-excel'], run: vcardNodeChecks },
      { name: 'split-csv-node', tools: ['split-csv-for-excel'], run: splitCsvNodeChecks },
      { name: 'ics-node', tools: ['ics-to-csv'], run: icsNodeChecks },
      { name: 'bookmarks-node', tools: ['bookmarks-to-csv'], run: bookmarksNodeChecks },
      { name: 'car-csv-node', tools: ['atproto-car-to-csv'], run: carCsvNodeChecks },
      { name: 'word-comments-node', tools: ['word-comments-to-excel'], run: wordCommentsNodeChecks },
      { name: 'webarchive-viewer-node', tools: ['webarchive-viewer'], run: () => require('./webarchive-e2e.cjs').webarchiveNodeChecks({ results }) }, // Webarchive Viewer: tests/webarchive.mjs
      { name: 'word-tracked-changes-to-excel-node', tools: ['word-tracked-changes-to-excel'], run: () => require('./word-changes-e2e.cjs').wordChangesNodeChecks({ results }) }, // Word Tracked Changes to Excel: tests/word-changes.mjs
      { name: 'pdf-comments-to-excel-node', tools: ['pdf-comments-to-excel'], run: () => require('./pdf-comments-e2e.cjs').pdfCommentsNodeChecks({ results }) }, // PDF Comments to Excel: tests/pdf-comments.mjs
      { name: 'pdf-form-data-to-excel-node', tools: ['pdf-form-data-to-excel'], run: () => require('./pdf-forms-e2e.cjs').pdfFormsNodeChecks({ results }) }, // PDF Form Data to Excel: tests/pdf-forms.mjs
      { name: 'trello-json-to-excel-node', tools: ['trello-json-to-excel'], run: () => require('./trello-e2e.cjs').trelloNodeChecks({ results }) }, // Trello JSON to Excel: tests/trello.mjs
      { name: 'sms-backup-xml-to-excel-node', tools: ['sms-backup-xml-to-excel'], run: () => require('./sms-backup-e2e.cjs').smsBackupNodeChecks({ results }) }, // SMS Backup XML to Excel: tests/sms-backup.mjs
      { name: 'xlsx-to-csv-node', tools: ['xlsx-to-csv'], run: () => require('./xlsx-csv-e2e.cjs').xlsxCsvNodeChecks({ results }) }, // XLSX to CSV: tests/xlsx-csv.mjs
      { name: 'split-pdf-ways-node', tools: ['split-pdf', 'merge-pdf', 'organize-pdf'], run: () => require('./split-pdf-ways-e2e.cjs').splitWaysNodeChecks({ results }) }, // tests/pdf-used.mjs (src/pdf-pages.js: only what the pages use, the layers), tests/split-pdf-ways.mjs and tests/split-pdf-kinds.mjs
      { name: 'split-pdf-size-node', tools: ['split-pdf'], run: () => require('./split-pdf-size-e2e.cjs').splitSizeNodeChecks({ results }) }, // Split PDF by file size: tests/split-pdf-size.mjs
      { name: 'search-multiple-pdfs-node', tools: ['search-multiple-pdfs'], run: () => require('./pdf-search-e2e.cjs').pdfSearchNodeChecks({ results }) }, // Search Text in Multiple PDFs: tests/pdf-search.mjs
      { name: 'pdf-to-text-node', tools: ['pdf-to-text'], run: () => require('./pdf-text-e2e.cjs').pdfTextNodeChecks({ results }) }, // PDF to Text: tests/pdf-text.mjs
      { name: 'find-external-links-in-excel-node', tools: ['find-external-links-in-excel'], run: () => require('./xlsx-links-e2e.cjs').xlsxLinksNodeChecks({ results }) }, // Find External Links in Excel: tests/xlsx-links.mjs
      { name: 'merge-epub-node', tools: ['merge-epub'], run: () => require('./epub-e2e.cjs').epubNodeChecks({ results }) }, // Merge EPUB: tests/epub.mjs
      { name: 'edit-epub-metadata-node', tools: ['edit-epub-metadata'], run: () => require('./epub-edit-e2e.cjs').editNodeChecks({ results }) }, // Edit EPUB Metadata: tests/epub-edit.mjs
      { name: 'mkv-default-track-node', tools: ['mkv-default-track'], run: () => require('./mkv-e2e.cjs').mkvNodeChecks({ results }) }, // MKV Default Track: tests/mkv-tracks.mjs
      { name: 'mp3-volume-without-re-encoding-node', tools: ['mp3-volume-without-re-encoding'], run: () => require('./mp3-gain-e2e.cjs').mp3GainNodeChecks({ results }) }, // MP3 Volume Without Re-encoding: tests/mp3-gain.mjs
      { name: 'join-mp3-without-re-encoding-node', tools: ['join-mp3-without-re-encoding'], run: () => require('./mp3-join-e2e.cjs').mp3JoinNodeChecks({ results }) }, // Join MP3 Without Re-encoding: tests/mp3-join.mjs
      { name: 'raw-pcm-to-wav-node', tools: ['raw-pcm-to-wav'], run: () => require('./raw-pcm-e2e.cjs').rawPcmNodeChecks({ results }) }, // Raw PCM to WAV: tests/raw-pcm.mjs
      { name: 'whatsapp-chat-to-excel-node', tools: ['whatsapp-chat-to-excel'], run: () => require('./wa-chat-e2e.cjs').waChatNodeChecks({ results }) }, // WhatsApp Chat to Excel: tests/wa-chat.mjs
      { name: 'bibtex-to-csv-node', tools: ['bibtex-to-csv'], run: () => require('./bibtex-e2e.cjs').bibNodeChecks({ results }) }, // BibTeX to CSV or Excel: tests/bibtex.mjs
      { name: 'excel-to-markdown-node', tools: ['excel-to-markdown'], run: () => require('./xlsx-markdown-e2e.cjs').markdownNodeChecks({ results }) }, // Excel to Markdown Table: tests/xlsx-markdown.mjs
      { name: 'compare-excel-files-node', tools: ['compare-excel-files'], run: () => require('./xlsx-compare-e2e.cjs').compareNodeChecks({ results }) }, // Compare Two Excel Files: tests/xlsx-compare.mjs
      { name: 'mkv-to-mp4-node', tools: ['mkv-to-mp4'], run: () => require('./mkv-to-mp4-e2e.cjs').mkvMp4NodeChecks({ results }) }, // MKV to MP4: tests/mkv-mp4.mjs
      { name: 'unmerge-cells-and-fill-node', tools: ['unmerge-cells-and-fill'], run: () => require('./unmerge-e2e.cjs').unmergeNodeChecks({ results }) }, // Unmerge Cells and Fill: the Node test
      { name: 'export-excel-comments-node', tools: ['export-excel-comments'], run: () => require('./export-excel-comments-e2e.cjs').excelCommentsNodeChecks({ results }) }, // Export Excel Comments: tests/export-excel-comments.mjs
      { name: 'break-links-in-excel-node', tools: ['break-links-in-excel'], run: () => require('./xlsx-break-e2e.cjs').breakLinksNodeChecks({ results }) }, // Break Links in Excel: tests/xlsx-break.mjs
      { name: 'pdf-signature-check-node', tools: ['pdf-signature-check'], run: () => require('./pdf-sig-e2e.cjs').pdfSigNodeChecks({ results }) }, // PDF Signature Check: the Node test
      { name: 'extract-hyperlinks-from-excel-node', tools: ['extract-hyperlinks-from-excel'], run: () => require('./xlsx-hyperlinks-e2e.cjs').hyperlinksNodeChecks({ results }) }, // Extract Hyperlinks from Excel: the Node test
      { name: 'list-data-validation-rules-in-excel-node', tools: ['list-data-validation-rules-in-excel'], run: () => require('./xlsx-validation-e2e.cjs').validationNodeChecks({ results }) }, // List Data Validation Rules in Excel: tests/xlsx-validation.mjs
      { name: 'list-conditional-formatting-rules-in-excel-node', tools: ['list-conditional-formatting-rules-in-excel'], run: () => require('./xlsx-cfrules-e2e.cjs').cfrulesNodeChecks({ results }) }, // List Conditional Formatting Rules in Excel: tests/xlsx-cfrules.mjs
      { name: 'convert-image-node', tools: ['convert-image', 'heic-to-jpg'], run: () => require('./image-convert-e2e.cjs').convertImageNodeChecks({ results }) }, // Convert Image: tests/convert-image.mjs (also HEIC to JPG: its Exif and ICC writers are src/image-meta.js, checked there against the copy from before the move)
      { name: 'convert-excel-1904-date-system-to-1900-node', tools: ['convert-excel-1904-date-system-to-1900'], run: () => require('./xlsx-date-system-e2e.cjs').dateSystemNodeChecks({ results }) }, // Convert Excel 1904 Date System to 1900: tests/xlsx-date-system.mjs
      { name: 'remove-hyperlinks-from-excel-node', tools: ['remove-hyperlinks-from-excel'], run: () => require('./xlsx-hyperstrip-e2e.cjs').hyperstripNodeChecks({ results }) }, // Remove Hyperlinks from Excel: tests/xlsx-hyperstrip.mjs
      { name: 'pdf-sig-notice-node', tools: ['merge-pdf', 'split-pdf', 'organize-pdf', 'compress-pdf', 'watermark-pdf', 'add-page-numbers', 'split-long-pdf-page', 'crop-pdf', 'unlock-pdf', 'protect-pdf', 'remove-pdf-metadata'], run: () => require('./pdf-sig-notice-e2e.cjs').sigNoticeNodeChecks({ results }) }, // the look behind that line, in Node
      { name: 'vcs-to-ics-node', tools: ['vcs-to-ics'], run: () => require('./vcs-to-ics-e2e.cjs').vcsNodeChecks({ results }) }, // VCS to ICS: tests/vcs-to-ics.mjs
      { name: 'xml-to-excel-node', tools: ['xml-to-excel'], run: () => require('./xml-to-excel-e2e.cjs').xmlNodeChecks({ results }) }, // XML to Excel: tests/xml-to-excel.mjs
      { name: 'json-to-excel-node', tools: ['json-to-excel'], run: () => require('./json-to-excel-e2e.cjs').jsonNodeChecks({ results }) }, // JSON to Excel: tests/json-to-excel.mjs
      { name: 'zpl-viewer-node', tools: ['zpl-viewer'], run: () => require('./zpl-viewer-e2e.cjs').zplViewerNodeChecks({ results }) }, // ZPL Viewer: tests/zpl-viewer.mjs
      { name: 'mp3-tags-node', tools: ['fix-mp3-tag-encoding'], run: mp3TagsNodeChecks },
      { name: 'xslt-node', tools: ['xml-xslt-viewer', 'email-file-viewer'], run: xsltNodeChecks },
      { name: 'excel-vcf-node', tools: ['excel-to-vcf'], run: () => require('./excel-to-vcf-e2e.cjs').excelVcfNodeChecks({ results }) }, // Excel to VCF: tests/excel-to-vcf.mjs // (Email File Viewer too: tests/xslt-read.mjs compares the two engine files both tools use)
      { name: 'xls-xlsx-node', tools: ['xls-to-xlsx', 'excel-to-vcf'], run: () => require('./xls-xlsx-e2e.cjs').xlsXlsxNodeChecks({ results }) }, // XLS to XLSX: tests/xls-xlsx.mjs and the engine's tests (src/sheet-read is shared with Excel to VCF)
      { name: 'email-node', tools: ['email-file-viewer'], run: emailNodeChecks },
      { name: 'dates-node', tools: ['shift-photo-dates'], run: datesNodeChecks },
      { name: 'photo-date-node', tools: ['add-photo-date-from-filename'], run: () => require('./add-photo-date-from-filename-e2e.cjs').photoDateNodeChecks({ results }) }, // Photo Date from Filename: tests/name-dates.mjs
      { name: 'rename-photos-node', tools: ['rename-photos-by-date-taken'], run: () => require('./rename-photos-e2e.cjs').renameNodeChecks({ results }) }, // Rename Photos by Date Taken: tests/rename-photos.mjs
      { name: 'notices-node', tools: ['@pages'], run: noticesNodeChecks },
      { name: 'car-node', tools: ['car-depreciation'], run: carNodeChecks },
      { name: 'pdf-password-node', tools: ['unlock-pdf', 'protect-pdf'], run: pdfPasswordNodeChecks },
      { name: 'tiff-node', tools: ['tiff-to-pdf'], run: tiffNodeChecks },
      { name: 'crop-pdf-node', tools: ['crop-pdf'], run: cropPdfNodeChecks },
      { name: 'sign-node', tools: ['sign-pdf'], run: () => require('./sign-e2e.cjs').signNodeChecks({ results }) }, // Sign PDF: the engine copy is the engine; no storage
      { name: 'pdf-meta-node', tools: ['remove-pdf-metadata'], run: pdfMetaNodeChecks },
      { name: 'early-pick', tools: ['@smoke'], run: earlyPickChecks },
      { name: 'file-types', tools: ['@pages'], run: fileTypeChecks },
      { name: 'tool-harness', tools: ['@pages'], run: toolHarnessChecks },
      { name: 'cls', tools: ['@pages'], run: clsChecks },
      { name: 'wide-layout', tools: ['@pages'], run: wideLayoutChecks },
      { name: 'calc', tools: ['car-depreciation'], run: calcChecks },
      { name: 'basic-runs', tools: ['images-to-pdf', 'merge-pdf', 'organize-pdf', 'split-pdf', 'pdf-to-images', 'compress-image'], run: basicRuns },
      { name: 'compress-image-target', tools: ['compress-image'], run: targetChecks },
      { name: 'more-runs', tools: ['resize-image', 'split-pdf', 'pdf-to-images', 'images-to-pdf', 'compress-image'], run: moreRuns },
      { name: 'options-offline', tools: ['@all'], run: optionsOfflineChecks },
      { name: 'research-guides', tools: ['@pages', '@all'], run: researchGuideChecks },
      { name: 'shared-parts-node', tools: ['@pages'], run: () => require('./heavy-e2e.cjs').sharedNodeChecks({ results }) }, // src/safe-out.js and src/heavy.js in Node (tests/safe-out.mjs, tests/heavy.mjs)
      { name: 'heavy-files', tools: ['@all'], run: () => require('./heavy-e2e.cjs').heavyChecks({ browser, base, results, external, errors, TOOL_TESTS, runsTool }) }, // the four rules for heavy files on every tool of the scope that declares TOOL_TESTS heavy.big (tests/heavy-e2e.cjs)
      { name: 'isolation-assets', tools: ['@pages', 'images-to-pdf', 'pdf-to-images', 'merge-pdf', 'split-pdf', 'compress-image'], run: isolationAssetChecks },
      { name: 'errors-and-lists', tools: ['merge-pdf', 'split-pdf', 'organize-pdf', 'watermark-pdf', 'add-page-numbers', 'compress-pdf', 'pdf-to-images', 'images-to-pdf', 'compress-image', 'resize-image', 'crop-image', 'remove-location', 'shift-photo-dates'], run: errorAndListChecks },
      { name: 'merge-list', tools: ['merge-pdf'], run: mergeListChecks },
      { name: 'organize', tools: ['organize-pdf', 'split-pdf', 'merge-pdf'], run: orgChecks },
      { name: 'compress-pdf', tools: ['compress-pdf'], run: compressChecks },
      { name: 'pdf-jpeg-orientation', tools: ['pdf-to-images', 'organize-pdf'], run: () => require('./pdf-jpeg-orientation-e2e.cjs').pdfJpegOrientationChecks({ browser, base, results, external, errors }) }, // a camera JPEG in a PDF drawn as stored (tests/pdf-jpeg-orientation-e2e.cjs)
      { name: 'watermark', tools: ['watermark-pdf'], run: wmChecks },
      { name: 'page-numbers', tools: ['add-page-numbers'], run: () => require('./page-numbers-e2e.cjs').pageNumbersChecks({ browser, base, results, external, errors, axeJs: AXE, FIX }) }, // Add Page Numbers (tests/page-numbers-e2e.cjs)
      { name: 'long-page', tools: ['split-long-pdf-page'], run: lpChecks },
      { name: 'crop-pdf', tools: ['crop-pdf'], run: () => require('./crop-pdf-e2e.cjs').cropPdfChecks({ browser, base, results, external, errors, axeJs: AXE, fix: FIX }) }, // Crop PDF (tests/crop-pdf-e2e.cjs)
      { name: 'split-pdf-ways', tools: ['split-pdf'], run: () => require('./split-pdf-ways-e2e.cjs').splitWaysChecks({ browser, base, results, external, errors, axeJs: AXE, FIX }) }, // Split PDF's ways to split (tests/split-pdf-ways-e2e.cjs)
      { name: 'split-pdf-size', tools: ['split-pdf'], run: () => require('./split-pdf-size-e2e.cjs').splitSizeChecks({ browser, base, results, external, errors, axeJs: AXE, fix: FIX }) }, // Split PDF by file size (tests/split-pdf-size-e2e.cjs)
      { name: 'split-pdf-next', tools: ['split-pdf', 'merge-pdf'], run: () => require('./split-pdf-next-e2e.cjs').splitNextChecks({ browser, base, results, external, errors, axeJs: AXE, FIX, ROOT }) }, // the "Next:" line under Split PDF's results (tests/split-pdf-next-e2e.cjs)
      { name: 'status-lines', tools: ['whatsapp-chat-to-excel', 'merge-pdf', 'compress-image'], run: () => require('./status-lines-e2e.cjs').statusLineChecks({ browser, base, results, external, errors, FIX, ROOT }) }, // the status line at the end of a run: notes one per line, its text as before (tests/status-lines-e2e.cjs)
      { name: 'pdf-sig-notice', tools: ['merge-pdf', 'split-pdf', 'organize-pdf', 'compress-pdf', 'watermark-pdf', 'add-page-numbers', 'split-long-pdf-page', 'crop-pdf', 'unlock-pdf', 'protect-pdf', 'remove-pdf-metadata'], run: () => require('./pdf-sig-notice-e2e.cjs').sigNoticeChecks({ browser, base, results, external, errors, axeJs: AXE, runsTool }) }, // the line before Start about digital signatures in a chosen file
      { name: 'png', tools: ['compress-image'], run: () => require('./png-e2e.cjs').pngChecks({ browser, base, results, external, errors }) }, // Compress Image PNG formats
      { name: 'crop', tools: ['crop-image'], run: cropChecks },
      { name: 'resize-image', tools: ['resize-image'], run: () => require('./resize-image-e2e.cjs').resizeChecks({ browser, base, results, external, errors, fix: FIX, axeJs: AXE }) }, // Resize Image's size line before Start = the saved files (tests/resize-image-e2e.cjs)
      { name: 'location', tools: ['remove-location', 'compress-image', 'resize-image'], run: locChecks },
      { name: 'wav', tools: ['repair-wav'], run: wavChecks },
      { name: 'zip-names', tools: ['fix-zip-file-names'], run: zipNameChecks },
      { name: 'csv', tools: ['fix-csv-for-excel'], run: () => require('./csv-e2e.cjs').csvChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Fix CSV for Excel (tests/csv-e2e.cjs)
      { name: 'pdf-password', tools: ['unlock-pdf', 'protect-pdf', 'merge-pdf'], run: () => require('./pdf-password-e2e.cjs').pdfpwChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Unlock PDF and Protect PDF (tests/pdf-password-e2e.cjs); also Merge PDF's link to Unlock PDF
      { name: 'split-csv', tools: ['split-csv-for-excel'], run: () => require('./csv-split-e2e.cjs').splitCsvChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Split CSV for Excel (tests/csv-split-e2e.cjs)
      { name: 'dates', tools: ['shift-photo-dates'], run: datesChecks },
      { name: 'photo-date', tools: ['add-photo-date-from-filename'], run: () => require('./add-photo-date-from-filename-e2e.cjs').photoDateChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Photo Date from Filename (tests/add-photo-date-from-filename-e2e.cjs)
      { name: 'rename-photos', tools: ['rename-photos-by-date-taken'], run: () => require('./rename-photos-e2e.cjs').renameChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Rename Photos by Date Taken (tests/rename-photos-e2e.cjs)
      { name: 'heic', tools: ['heic-to-jpg', 'compress-image', 'resize-image', 'crop-image', 'images-to-pdf'], run: heicChecks }, // also: those tools' pages link HEIC to JPG
      { name: 'hwp', tools: ['hwp-viewer'], run: hwpChecks },
      { name: 'tiff', tools: ['tiff-to-pdf', 'compress-image', 'resize-image', 'crop-image', 'images-to-pdf'], run: () => require('./tiff-e2e.cjs').tiffChecks({ browser, base, results, external, errors, axeJs: AXE, dir: TIFF_DIR }) }, // TIFF to PDF (tests/tiff-e2e.cjs); also those tools' pages link TIFF to PDF
      { name: 'pdf-meta', tools: ['remove-pdf-metadata'], run: () => require('./pdf-meta-e2e.cjs').pdfMetaChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Remove PDF Metadata (tests/pdf-meta-e2e.cjs)
      { name: 'vcf', tools: ['vcf-to-excel'], run: () => require('./vcf-e2e.cjs').vcfChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // VCF to Excel (tests/vcf-e2e.cjs)
      { name: 'ics', tools: ['ics-to-csv'], run: () => require('./ics-e2e.cjs').icsChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // ICS to CSV & Excel (tests/ics-e2e.cjs)
      { name: 'merge-split-ics', tools: ['merge-split-ics'], run: () => require('./merge-split-ics-e2e.cjs').mergeIcsChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Merge & Split ICS: tests/ics-merge.mjs in Node, then the page (tests/merge-split-ics-e2e.cjs)
      { name: 'bookmarks', tools: ['bookmarks-to-csv'], run: () => require('./bookmarks-e2e.cjs').bookmarksChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Bookmarks to CSV & Excel (tests/bookmarks-e2e.cjs)
      { name: 'car-csv', tools: ['atproto-car-to-csv'], run: () => require('./car-e2e.cjs').carChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // AT Protocol CAR to CSV (tests/car-e2e.cjs)
      { name: 'word-comments', tools: ['word-comments-to-excel'], run: () => require('./word-comments-e2e.cjs').wordCommentsChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Word Comments to Excel (tests/word-comments-e2e.cjs)
      { name: 'word-tracked-changes-to-excel', tools: ['word-tracked-changes-to-excel'], run: () => require('./word-changes-e2e.cjs').wordChangesChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Word Tracked Changes to Excel (tests/word-changes-e2e.cjs)
      { name: 'pdf-comments-to-excel', tools: ['pdf-comments-to-excel'], run: () => require('./pdf-comments-e2e.cjs').pdfCommentsChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // PDF Comments to Excel (tests/pdf-comments-e2e.cjs)
      { name: 'pdf-form-data-to-excel', tools: ['pdf-form-data-to-excel'], run: () => require('./pdf-forms-e2e.cjs').pdfFormsChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // PDF Form Data to Excel (tests/pdf-forms-e2e.cjs)
      { name: 'trello-json-to-excel', tools: ['trello-json-to-excel'], run: () => require('./trello-e2e.cjs').trelloChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Trello JSON to Excel (tests/trello-e2e.cjs)
      { name: 'sms-backup-xml-to-excel', tools: ['sms-backup-xml-to-excel'], run: () => require('./sms-backup-e2e.cjs').smsBackupChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // SMS Backup XML to Excel (tests/sms-backup-e2e.cjs)
      { name: 'xlsx-to-csv', tools: ['xlsx-to-csv'], run: () => require('./xlsx-csv-e2e.cjs').xlsxCsvChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // XLSX to CSV (tests/xlsx-csv-e2e.cjs)
      { name: 'search-multiple-pdfs', tools: ['search-multiple-pdfs'], run: () => require('./pdf-search-e2e.cjs').pdfSearchChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Search Text in Multiple PDFs (tests/pdf-search-e2e.cjs)
      { name: 'pdf-to-text', tools: ['pdf-to-text'], run: () => require('./pdf-text-e2e.cjs').pdfTextChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // PDF to Text (tests/pdf-text-e2e.cjs)
      { name: 'find-external-links-in-excel', tools: ['find-external-links-in-excel'], run: () => require('./xlsx-links-e2e.cjs').xlsxLinksChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Find External Links in Excel (tests/xlsx-links-e2e.cjs)
      { name: 'merge-epub', tools: ['merge-epub'], run: () => require('./epub-e2e.cjs').epubChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Merge EPUB (tests/epub-e2e.cjs)
      { name: 'edit-epub-metadata', tools: ['edit-epub-metadata'], run: () => require('./epub-edit-e2e.cjs').editChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Edit EPUB Metadata (tests/epub-edit-e2e.cjs)
      { name: 'mkv-default-track', tools: ['mkv-default-track'], run: () => require('./mkv-e2e.cjs').mkvChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // MKV Default Track (tests/mkv-e2e.cjs)
      { name: 'mp3-volume-without-re-encoding', tools: ['mp3-volume-without-re-encoding'], run: () => require('./mp3-gain-e2e.cjs').mp3GainChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // MP3 Volume Without Re-encoding (tests/mp3-gain-e2e.cjs)
      { name: 'join-mp3-without-re-encoding', tools: ['join-mp3-without-re-encoding'], run: () => require('./mp3-join-e2e.cjs').mp3JoinChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Join MP3 Without Re-encoding
      { name: 'raw-pcm-to-wav', tools: ['raw-pcm-to-wav'], run: () => require('./raw-pcm-e2e.cjs').rawPcmChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Raw PCM to WAV
      { name: 'whatsapp-chat-to-excel', tools: ['whatsapp-chat-to-excel'], run: () => require('./wa-chat-e2e.cjs').waChatChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // WhatsApp Chat to Excel (tests/wa-chat-e2e.cjs)
      { name: 'bibtex-to-csv', tools: ['bibtex-to-csv'], run: () => require('./bibtex-e2e.cjs').bibChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // BibTeX to CSV or Excel (tests/bibtex-e2e.cjs)
      { name: 'excel-to-markdown', tools: ['excel-to-markdown'], run: () => require('./xlsx-markdown-e2e.cjs').markdownChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Excel to Markdown Table (tests/xlsx-markdown-e2e.cjs)
      { name: 'compare-excel-files', tools: ['compare-excel-files'], run: () => require('./xlsx-compare-e2e.cjs').compareChecks({ browser, base, results, external, errors }) }, // Compare Two Excel Files (tests/xlsx-compare-e2e.cjs)
      { name: 'mkv-to-mp4', tools: ['mkv-to-mp4'], run: () => require('./mkv-to-mp4-e2e.cjs').mkvMp4Checks({ browser, base, results, external, errors, axeJs: AXE }) }, // MKV to MP4
      { name: 'unmerge-cells-and-fill', tools: ['unmerge-cells-and-fill'], run: () => require('./unmerge-e2e.cjs').unmergeChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Unmerge Cells and Fill
      { name: 'export-excel-comments', tools: ['export-excel-comments'], run: () => require('./export-excel-comments-e2e.cjs').excelCommentsChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Export Excel Comments (tests/export-excel-comments-e2e.cjs)
      { name: 'break-links-in-excel', tools: ['break-links-in-excel'], run: () => require('./xlsx-break-e2e.cjs').breakLinksChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Break Links in Excel (tests/xlsx-break-e2e.cjs)
      { name: 'pdf-signature-check', tools: ['pdf-signature-check'], run: () => require('./pdf-sig-e2e.cjs').pdfSigChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // PDF Signature Check
      { name: 'extract-hyperlinks-from-excel', tools: ['extract-hyperlinks-from-excel'], run: () => require('./xlsx-hyperlinks-e2e.cjs').hyperlinksChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Extract Hyperlinks from Excel
      { name: 'list-data-validation-rules-in-excel', tools: ['list-data-validation-rules-in-excel'], run: () => require('./xlsx-validation-e2e.cjs').validationChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // List Data Validation Rules in Excel (tests/xlsx-validation-e2e.cjs)
      { name: 'list-conditional-formatting-rules-in-excel', tools: ['list-conditional-formatting-rules-in-excel'], run: () => require('./xlsx-cfrules-e2e.cjs').cfrulesChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // List Conditional Formatting Rules in Excel (tests/xlsx-cfrules-e2e.cjs)
      { name: 'convert-image', tools: ['convert-image'], run: () => require('./image-convert-e2e.cjs').convertImageChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Convert Image (tests/image-convert-e2e.cjs)
      { name: 'convert-excel-1904-date-system-to-1900', tools: ['convert-excel-1904-date-system-to-1900'], run: () => require('./xlsx-date-system-e2e.cjs').dateSystemChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Convert Excel 1904 Date System to 1900 (tests/xlsx-date-system-e2e.cjs)
      { name: 'remove-hyperlinks-from-excel', tools: ['remove-hyperlinks-from-excel'], run: () => require('./xlsx-hyperstrip-e2e.cjs').hyperstripChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Remove Hyperlinks from Excel (tests/xlsx-hyperstrip-e2e.cjs)
      { name: 'vcs-to-ics', tools: ['vcs-to-ics'], run: () => require('./vcs-to-ics-e2e.cjs').vcsChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // VCS to ICS (tests/vcs-to-ics-e2e.cjs)
      { name: 'xml-to-excel', tools: ['xml-to-excel'], run: () => require('./xml-to-excel-e2e.cjs').xmlChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // XML to Excel (tests/xml-to-excel-e2e.cjs)
      { name: 'json-to-excel', tools: ['json-to-excel'], run: () => require('./json-to-excel-e2e.cjs').jsonChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // JSON to Excel (tests/json-to-excel-e2e.cjs)
      { name: 'zpl-viewer', tools: ['zpl-viewer'], run: () => require('./zpl-viewer-e2e.cjs').zplViewerChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // ZPL Viewer (tests/zpl-viewer-e2e.cjs)
      { name: 'mp3-tags', tools: ['fix-mp3-tag-encoding'], run: () => require('./mp3-tags-e2e.cjs').mp3TagsChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Fix MP3 Tag Encoding (tests/mp3-tags-e2e.cjs)
      { name: 'result-preview', tools: ['pdf-to-images', 'heic-to-jpg', 'compress-image', 'images-to-pdf', 'watermark-pdf', 'split-pdf'], run: () => require('./result-preview-e2e.cjs').resultPreviewChecks({ browser, base, results, external, errors, FIX, HEIC_DIR: path.join(FIX, DEV['heic-to-jpg']), ROOT, axeJs: AXE }) }, // the result preview (tests/result-preview-e2e.cjs)
      { name: 'xslt', tools: ['xml-xslt-viewer'], run: () => require('./xslt-e2e.cjs').xsltChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // XML + XSLT Viewer (tests/xslt-e2e.cjs)
      { name: 'excel-vcf', tools: ['excel-to-vcf'], run: () => require('./excel-to-vcf-e2e.cjs').excelVcfChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Excel to VCF (tests/excel-to-vcf-e2e.cjs)
      { name: 'xls-xlsx', tools: ['xls-to-xlsx'], run: () => require('./xls-xlsx-e2e.cjs').xlsXlsxChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // XLS to XLSX (tests/xls-xlsx-e2e.cjs)
      { name: 'webarchive-viewer', tools: ['webarchive-viewer'], run: () => require('./webarchive-e2e.cjs').webarchiveChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Webarchive Viewer (tests/webarchive-e2e.cjs)
      { name: 'email', tools: ['email-file-viewer'], run: () => require('./eml-e2e.cjs').emlChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Email File Viewer (tests/eml-e2e.cjs)
      { name: 'sign', tools: ['sign-pdf'], run: () => require('./sign-e2e.cjs').signChecks({ browser, base, results, external, errors, axeJs: AXE }) }, // Sign PDF (tests/sign-e2e.cjs)
      { name: 'site', tools: ['@pages'], run: siteChecks },
      { name: 'site-builds', tools: ['@pages'], run: siteBuildChecks },
      { name: 'page-checklist', tools: ['@pages'], run: pageChecklistChecks },
      { name: 'ko-pages', tools: ['@pages', 'fix-zip-file-names', 'fix-mp3-tag-encoding', 'fix-csv-for-excel', 'hwp-viewer'], run: koPagesChecks }, // Korean pages (KO_IDS)
      { name: 'a11y', tools: ['@pages'], run: a11yChecks },
      { name: 'scope-rules', tools: ['@pages'], run: scopeRuleChecks },
    ]; // SECTIONS-END
    const ids = TOOLS.map((t) => t.id), named = new Set(SECTIONS.flatMap((s) => s.tools));
    const unnamed = ids.filter((id) => !named.has(id)), unknown = [...named].filter((t) => !t.startsWith('@') && !ids.includes(t));
    assert.deepEqual(unnamed, [], 'tools.mjs tools that no e2e section names (add the tool\'s section to SECTIONS)');
    assert.deepEqual(unknown, [], 'SECTIONS names tools that tools.mjs does not have');
    assert.equal(new Set(SECTIONS.map((s) => s.name)).size, SECTIONS.length, 'SECTIONS names are unique');
    const scope = process.env.E2E_SCOPE || 'full'; scopeSaid = scope;
    // full | pages | tools:<id>,<id>, the last two optionally with ;sections:<name>,<name> (sections asked for by name,
    // e.g. the lists over every tool for a new tool: tests/scope.mjs NEW_TOOL_SECTIONS)
    // or only:<section>,<section>[;tools:<id>,<id>]: a part run on a branch, not a gate (tests/scope.mjs partPlan)
    const part = PART ? PART.partPlan(scope, SECTIONS, ids) : null;
    if (part) assert.ok(!part.error, part.error);
    if (part && part.prep.length) console.log(`part run: ${part.prep.join(', ')} also run, before the sections that read what they leave (scope.mjs PART_PREP)`);
    const sm = /^(full|pages|tools:([a-z0-9-]+(?:,[a-z0-9-]+)*))(?:;sections:([a-z0-9-]+(?:,[a-z0-9-]+)*))?$/.exec(scope);
    const want = sm && sm[2] ? sm[2].split(',') : [], wantSections = sm && sm[3] ? sm[3].split(',') : [];
    assert.ok(part || (sm && !(sm[1] === 'full' && sm[3]) && want.every((id) => ids.includes(id)) && wantSections.every((n) => SECTIONS.some((s) => s.name === n))), `E2E_SCOPE=${scope}: use full, pages or tools:<id>,<id> with ids from tools.mjs, optionally ;sections:<name>,<name> with names from SECTIONS`);
    onlyTools = part ? (part.tools.length ? part.tools : null) : sm[1] === 'full' ? null : want;
    const picked = part ? (s) => part.picked.includes(s.name) : (s) => scope === 'full' || s.tools.includes('@pages') || wantSections.includes(s.name) || (want.length > 0 && s.tools.some((t) => t === '@smoke' || t === '@all' || want.includes(t)));
    console.log(`setup (server, browser, test files): ${process.uptime().toFixed(1)} s`);
    const runOne = async (s) => {
      const t0 = Date.now(), r0 = results.length; ran.push(s.name); current = s.name; scopeUse.asked = 0; scopeUse.kept = 0;
      await s.run();
      const secs = (Date.now() - t0) / 1000;
      const cut = scopeUse.asked > 0 && scopeUse.kept === 0;                       // none of its runs is in the scope
      if (cut) { ran.pop(); skipped.push(s.name); console.log(`section ${s.name}: skipped by the scope (0 of its ${scopeUse.asked} per-tool runs in E2E_SCOPE=${scope})`); }
      else console.log(`section ${s.name}: ${secs.toFixed(1)} s (at ${process.uptime().toFixed(0)} s)`);
      JOB.section(s.name, secs, results.slice(r0), cut);
      current = null;
    };
    // the sections its parent hands out, unit by unit (tests/e2e-jobs.cjs)
    JOB.hello(SECTIONS.filter(picked).map((s) => s.name));
    for (let u = await JOB.next(); u; u = await JOB.next()) for (const name of u) {
      const s = SECTIONS.find((x) => x.name === name);
      assert.ok(s && picked(s), `job ${process.env.E2E_JOB}: section ${name} is not picked by E2E_SCOPE=${scope}`);
      await runOne(s);
    }
    assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
    assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
    console.log(results.join('\n'));
    // the copyPages watch (each page-copying tool asked for has a checked run) and a part run's "some section ran": a job
    // sees only its own sections, so its parent adds up the jobs' counts and checks both (tests/e2e-jobs.cjs main)
    if (part) console.log(`copyPages at run time: ${copyPagesWatched} calls in checked runs (${Object.entries(copyPagesRuns).map(([k, v]) => `${k} ${v}`).join(', ')}); not checked per tool in a part run`);
    else console.log(`copyPages at run time: ${copyPagesWatched} calls in checked runs (${Object.entries(copyPagesRuns).map(([k, v]) => `${k} ${v}`).join(', ')}), each merge/split/organize run with at least one, all from src/pdf-pages.js`);
    console.log('external requests: 0 · page errors: 0');
    // tools.mjs RESULTS: tools whose page shows no result before or after saving (a known gap, not a failure)
    const noPreview = TOOLS.filter((x) => RESULTS[x.id].preview === 'none').map((x) => x.id);
    console.log(`no result preview (결과 미리보기 없음): ${noPreview.length}${noPreview.length ? ' — ' + noPreview.join(', ') : ''}`);
    if (pageDebts) console.log(`page checklist debts (빚): ${pageDebts.length}${pageDebts.length ? ' — ' + pageDebts.join(' | ') : ''}`);
    console.log(part ? PART.partOkLine(part) : 'E2E OK');
    await JOB.end({ ok: true, copyPagesRuns, copyPagesWatched, pageDebts });
  } catch (e) {
    console.log(results.join('\n'));
    console.error('E2E FAIL:', e.message);
    process.exitCode = 1;
    await JOB.end({ ok: false, section: current, message: e.message });
  } finally {
    console.log(`E2E SCOPE ${scopeSaid} · ran ${ran.length}: ${ran.join(' ') || '-'} · skipped ${skipped.length}: ${skipped.join(' ') || '-'} · total ${(process.uptime() / 60).toFixed(1)} min${require('./machine-slots.cjs').said()}`);
    await browser.close(); server.close();
  }
})();
