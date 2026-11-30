# TabGarden — browser engine

Source code of the tools on [tabgarden.com](https://tabgarden.com): images to PDF, PDF to images, merge PDF, split PDF, compress image and resize image.

Every tool runs in your browser. Files are read with the File API and processed on your device; the page code has no upload path. You can check this yourself:

- **Read the code.** `src/common.js` and `src/tools/*.js` are the only scripts the tool pages run besides the vendored libraries below and Cloudflare Web Analytics (cookieless page-view counting).
- **Compare it with what the site serves.** `./verify-live.sh` (needs `node` 18+ and `tar`) checks, and exits with 1 if any check fails:
  - every file in `src/` is served byte for byte under both its content-hashed name and its plain name, as listed in the site's `/assets/manifest.json`;
  - every vendored library file (both names, including PDF.js's character maps and fonts) equals the file in the npm package version pinned in `package-lock.json`, whose tarball it downloads from registry.npmjs.org and checks against the lock file's integrity hash;
  - every page in the sitemap, and the 404 page, loads only those hashed files: its import map points each name to the manifest's hashed file, and it has no other script except JSON data blocks and Cloudflare Web Analytics (added by Cloudflare at its edge; its code is not checked), no inline event handlers and no `javascript:` links.

  It cannot see what a browser extension or your network changes.
- **Try it offline.** Open a tool page, turn off your network, then run the tool.

## What is here

| Path | What it is |
|---|---|
| `src/` | Browser code and styles. The site publishes each file unchanged under a content-hashed name (for example `/assets/common.3f9a1c2b7d.h.js`, cached for a year) and under its plain path; pages map plain to hashed paths with an import map, so no import path inside a file is rewritten |
| `tools.mjs` | Tool list and interface strings |
| `build.mjs` | Static site builder (no framework) |
| `tests/` | End-to-end tests (Playwright + axe-core) |

The help articles and guides shown on the site are not in this repository; they remain © TabGarden, all rights reserved. Because `build.mjs` expects them in `content/`, a full site build needs your own `content/` folder.

## Libraries

Vendored at build time from npm: [pdf-lib](https://github.com/Hopding/pdf-lib) (MIT), [PDF.js](https://github.com/mozilla/pdf.js) `pdfjs-dist` (Apache-2.0), [fflate](https://github.com/101arrowz/fflate) (MIT). Their licenses are in `third_party/`.

## License

Code: MIT (see `LICENSE`). Site text, guides and measurement data: not covered by this license. The CSV files and measuring scripts behind the guides are published on the site itself (each guide links its files under `https://tabgarden.com/research/`), © TabGarden.
