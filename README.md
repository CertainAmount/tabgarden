# TabGarden — browser engine

Source code of the tools on [tabgarden.com](https://tabgarden.com): images to PDF, PDF to images, merge PDF, split PDF, compress image and resize image.

Every tool runs in your browser. Files are read with the File API and processed on your device; the page code has no upload path. You can check this yourself:

- **Read the code.** `src/common.js` and `src/tools/*.js` are the only scripts the tool pages run besides the vendored libraries below and Cloudflare Web Analytics (cookieless page-view counting).
- **Compare it with what the site serves.** `./verify-live.sh` downloads the scripts from tabgarden.com and compares their SHA-256 with the files here.
- **Try it offline.** Open a tool page, turn off your network, then run the tool.

## What is here

| Path | What it is |
|---|---|
| `src/` | Browser code and styles (copied unchanged to `/assets/` on the site) |
| `tools.mjs` | Tool list and interface strings |
| `build.mjs` | Static site builder (no framework) |
| `tests/` | End-to-end tests (Playwright + axe-core) |

The help articles and guides shown on the site are not in this repository; they remain © TabGarden, all rights reserved. Because `build.mjs` expects them in `content/`, a full site build needs your own `content/` folder.

## Libraries

Vendored at build time from npm: [pdf-lib](https://github.com/Hopding/pdf-lib) (MIT), [PDF.js](https://github.com/mozilla/pdf.js) `pdfjs-dist` (Apache-2.0), [fflate](https://github.com/101arrowz/fflate) (MIT). Their licenses are in `third_party/`.

## License

Code: MIT (see `LICENSE`). Site text, guides and measurement data: not covered by this license. The CSV files and measuring scripts behind the guides are published on the site itself (each guide links its files under `https://tabgarden.com/research/`), © TabGarden.
