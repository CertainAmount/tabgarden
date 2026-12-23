# TabGarden — browser engine

Source code of the tools on [tabgarden.com](https://tabgarden.com): PDF, image, spreadsheet and contact, document, mail and archive tools. The list of tools is `tools.mjs`; the site shows the same list at [tabgarden.com/en/sitemap/](https://tabgarden.com/en/sitemap/). This file does not repeat it, so it cannot fall behind.

Every tool runs in your browser. Files are read with the File API and processed on your device; the page code has no upload path. You can check this yourself:

- **Read the code.** `src/common.js` and `src/tools/*.js` are the only scripts the tool pages run besides the vendored libraries below and Cloudflare Web Analytics (cookieless page-view counting).
- **Compare it with what the site serves.** `./verify-live.sh` (needs `node` 18+ and `tar`) checks, and exits with 1 if any check fails:
  - every file in `src/` is served byte for byte under both its content-hashed name and its plain name, as listed in the site's `/assets/manifest.json`;
  - every vendored library file (both names, including PDF.js's character maps and fonts) equals the file in the npm package version pinned in `package-lock.json`, whose tarball it downloads from registry.npmjs.org and checks against the lock file's integrity hash, except the four Liberation Sans fonts, which the site serves in version 2.1.5 (SIL Open Font License 1.1) from `fonts/` instead of the 1.07.4 files in pdfjs-dist, and which must equal those files;
  - every page the manifest lists (the sitemap leaves out the ones kept out of search results), and the 404 page, loads only those hashed files: its import map points each name to the manifest's hashed file, and it has no other script except JSON data blocks and Cloudflare Web Analytics (added by Cloudflare at its edge; its code is not checked), no inline event handlers and no `javascript:` links.

  It cannot see what a browser extension or your network changes.
- **Try it offline.** Open a tool page, turn off your network, then run the tool.

## What is here

| Path | What it is |
|---|---|
| `src/` | Browser code and styles. The site publishes each file unchanged under a content-hashed name (for example `/assets/common.3f9a1c2b7d.h.js`, cached for a year) and under its plain path; pages map plain to hashed paths with an import map, so no import path inside a file is rewritten |
| `tools.mjs` | Tool list and interface strings |
| `build.mjs` | Static site builder (no framework) |
| `tests/` | End-to-end tests (Playwright + axe-core) |

To run the tests: `node build.mjs`, then `node tests/e2e.cjs` (exit code 0 = passed). Playwright and axe-core are not in `package.json`; the tests take them from three environment variables, and without them look in the folders named in `tests/paths.cjs`:
`PW_CORE=/path/to/playwright-core CHROME_BIN=/path/to/chrome AXE_JS=/path/to/axe.min.js node tests/e2e.cjs`.

The help articles and guides shown on the site are not in this repository; they remain © TabGarden, all rights reserved. Because `build.mjs` expects them in `content/`, a full site build needs your own `content/` folder.

## File readers written here

Besides the libraries below, the tools read these formats with code in this repository, written from the published format descriptions. None of it needs a DOM or the network, so the same modules run in a browser, in a Worker and in Node (the tests in `tests/` call them directly).

| Path in `src/` | What it reads or writes |
|---|---|
| `sheet-read/` | `.xlsx` and `.xls` workbooks: cells as a spreadsheet program shows them (number formats, dates, merged ranges, hidden rows and sheets) |
| `docx/` | Word documents (`.docx`, `.docm`, `.dotx`, `.dotm`) |
| `mail/` | saved mail: `.eml`, `.emlx`, mbox, `.msg` (headers without broken characters, bodies, attachments) |
| `hwp-read.js` | HWP 5.x (`.hwp`) and HWPX (`.hwpx`) documents: text, tables, pictures, equation scripts |
| `tiff-read.js` | TIFF and BigTIFF, including fax (ITU-T T.4) and JPEG compression |
| `id3/` | ID3 tags of MP3 files: finds text stored in the wrong encoding and rewrites the tag without touching the audio bytes |
| `wav-repair.js` | WAV headers whose length fields are wrong; the audio bytes are copied as they are |
| `pdf-append/` | adds images, pen strokes and text to PDF pages as an incremental update (ISO 32000-1, 7.5.6), leaving the original bytes unchanged |
| `vcard.js`, `icalendar-read.js` | vCard 2.1, 3.0, 4.0 contacts and iCalendar (RFC 5545) events, laid out as table rows |
| `bookmarks/` | browser bookmark exports (`bookmarks.html`, the Netscape Bookmark File format) |
| `webarchive/` | saved web pages: `.webarchive`, `.mht`, `.mhtml` |
| `car-read.js` | AT Protocol repository exports (CAR v1) |

A broken file is meant to end in an error with a reason, not in a hang.

## Libraries

Vendored at build time from npm: [pdf-lib](https://github.com/Hopding/pdf-lib) (MIT), [PDF.js](https://github.com/mozilla/pdf.js) `pdfjs-dist` (Apache-2.0), [fflate](https://github.com/101arrowz/fflate) (MIT). The code and data inside them (pako, UPNG.js, @pdf-lib/standard-fonts, tslib, OpenJPEG, Adobe CMap resources, Foxit and Liberation Sans fonts), and what is compiled into the WebAssembly modules in `src/` (Rust crates and the Rust standard library in `src/png/`, IJG libjpeg and wasi-libc in `src/jpegtran/`), are listed with versions and licenses in `third_party/NOTICES.txt`, next to each license text; `third-party.json` is the declaration the build checks against what it serves (`scripts/notices.mjs`).

## License

Code: MIT (see `LICENSE`). Site text, guides and measurement data: not covered by this license. The CSV files and measuring scripts behind the guides are published on the site itself (each guide links its files under `https://tabgarden.com/research/`), © TabGarden.
