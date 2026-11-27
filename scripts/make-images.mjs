// Renders the hand-drawn SVGs in src/icons/ into the PNG/ICO files the site serves.
// Run after editing icon.svg or og.svg:  node scripts/make-images.mjs   (outputs are committed)
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const DIR = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'src', 'icons');
const icon = fs.readFileSync(path.join(DIR, 'icon.svg'));
const png = (size) => sharp(icon, { density: 72 * size / 64 * 4 }).resize(size, size).png({ compressionLevel: 9 }).toBuffer();

for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) fs.writeFileSync(path.join(DIR, name), await png(size));

// favicon.ico: 16, 32 and 48 px PNG images in one ICO container
const sizes = [16, 32, 48];
const imgs = await Promise.all(sizes.map(png));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let offset = head.length;
sizes.forEach((s, i) => {
  const o = 6 + 16 * i;
  head.writeUInt8(s, o); head.writeUInt8(s, o + 1); head.writeUInt8(0, o + 2); head.writeUInt8(0, o + 3);
  head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(imgs[i].length, o + 8); head.writeUInt32LE(offset, o + 12);
  offset += imgs[i].length;
});
fs.writeFileSync(path.join(DIR, 'favicon.ico'), Buffer.concat([head, ...imgs]));

// 1200x630 share image
fs.writeFileSync(path.join(DIR, 'og.png'), await sharp(fs.readFileSync(path.join(DIR, 'og.svg'))).png({ compressionLevel: 9 }).toBuffer());
console.log('icons written to', DIR);
