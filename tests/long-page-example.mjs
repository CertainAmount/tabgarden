// The example on Split Long PDF Page's page (content/en/split-long-pdf-page.md, the list under "One example"): the file,
// and the lines of that list written from what the tool made of it. tests/long-page-pieces.mjs (part example) makes them
// with the engine in Node, tests/e2e.cjs (section long-page) with the page itself in the browser; both must be the words
// on the page, so the list cannot say something the tool does not do.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const NAME = 'trip.pdf';
// page 7: 210 × 800 mm, 120 numbered lines, a picture where an A4 page would end, a link over the end of the second one;
// page 8: an ordinary A4 page; a bookmark to line 100
export async function makeExample(L) {
  const { PDFDocument, StandardFonts, PDFName, PDFString } = L, N = (s) => PDFName.of(s);
  const d = await PDFDocument.create({ updateMetadata: false }), font = await d.embedFont(StandardFonts.Helvetica), c = d.context;
  const H = 800 * (72 / 25.4), p = d.addPage([595.28, H]), at = (k) => H - 50 - (k - 1) * 16 - (k > 45 ? 250 : 0); // room for the picture after line 45
  for (let k = 1; k <= 120; k++) p.drawText(`Line ${k} of the trip`, { x: 60, y: at(k), size: 11, font });
  const px = c.register(c.flateStream(Uint8Array.from({ length: 160 * 220 * 3 }, (_, i) => 60 + ((i * 7 + Math.floor(i / 480) * 29) % 160)), { Type: 'XObject', Subtype: 'Image', Width: 160, Height: 220, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }));
  p.node.newXObject('Im', px);
  const name = p.node.Resources().lookup(N('XObject')).entries()[0][0].asString();
  p.node.addContentStream(c.register(c.flateStream(`q 320 0 0 220 60 ${(at(45) - 235).toFixed(2)} cm ${name} Do Q`)));
  const link = c.register(c.obj({ Type: 'Annot', Subtype: 'Link', Border: [0, 0, 0], Rect: [55, at(84) - 6, 200, at(81) + 12], A: { S: 'URI', URI: PDFString.of('https://example.com/') } }));
  p.node.set(N('Annots'), c.obj([link]));
  d.addPage([595.28, 841.89]).drawText('Notes', { x: 60, y: 760, size: 11, font });
  const item = c.register(c.obj({ Title: PDFString.of('Line 100'), Dest: [p.ref, 'XYZ', 0, at(100) + 12, 0] })), outlines = c.register(c.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  c.lookup(item).set(N('Parent'), outlines); d.catalog.set(N('Outlines'), outlines);
  d.catalog.set(N('PageLabels'), c.obj({ Nums: [0, { S: 'D', St: 7 }] }));
  return Buffer.from(await d.save());
}

// what a program reads back -> the lines of the list. pages: how many the new file has; labels: getPageLabels() of
// PDF.js; lines: per page, the numbers of the lines pdftotext reads there; cuts: in mm from the top, as the preview says
// them; pictures: per page, how many it holds (research/split-long-pdf-page/pieces.py); bookmark, link: the page they are
// on, from 1
export function exampleLines({ name, pages, labels, lines, cuts, pictures, bookmark, link }) {
  const run = (a) => `${a[0]} to ${a[a.length - 1]}`, cutPages = lines.filter((a) => a.length).length;
  return [
    `Page 7 became ${cutPages} A4 pages, named ${labels.slice(0, cutPages - 1).join(', ')} and ${labels[cutPages - 1]}. Page 8 is still page ${labels[cutPages]}, unchanged. The new file, \`${name}\`, has ${pages} pages.`,
    `The first cut is ${cuts[0]} mm from the top, not 297: a picture lies across that place, so the cut moved up to the gap above it.`,
    `The second cut is ${cuts[1]} mm from the top, not ${Math.round(cuts[0] + 297)}: it would have gone through a link over four lines, so it moved up too, and the link is whole on page ${labels[link - 1]}.`,
    `Lines ${lines.slice(0, cutPages).map(run).join(', ').replace(/, ([^,]*)$/, ' and $1')}: each line of text is on one page.`,
    `The picture shows on page ${labels[1]} only, but ${pictures.slice(0, cutPages).every((n) => n === 1) ? `all ${cutPages} pages hold it` : `the pages hold ${pictures.join(', ')}`}.`,
    `The bookmark to line 100 opens page ${labels[bookmark - 1]}.`,
  ];
}

// the list on the page, without its bullets
export function exampleOnPage() {
  const md = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../content/en/split-long-pdf-page.md'), 'utf8');
  const at = md.indexOf('`trip.pdf`');
  if (at < 0) throw new Error('no example (`trip.pdf`) on the page');
  return md.slice(at).split('\n').slice(1).filter((l, i, a) => l.startsWith('- ') && !a.slice(0, i).some((x, k) => k > 0 && x && !x.startsWith('- '))).map((l) => l.slice(2));
}
