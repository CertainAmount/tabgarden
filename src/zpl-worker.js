// ZPL Viewer: the drawing off the page's main thread (src/tools/zpl-viewer.js through src/heavy.js workerJobs), so a
// file of hundreds of labels, or one large label, does not hold the page. Stop ends this worker at once.
//
// Jobs (each answered with { id, … } at the end; progress as { id, progress } in between):
//   { kind: 'render', text, opts: { dpmm, width, height, fromUser, turn }, lib }
//       { what: 'parsed', labels }, then for each label { what: 'label', index, labels, png (bytes, transferred), width,
//       height, notes, size }; at the end { done } or { error: { code, info } } (src/zpl-engine.js ZplError)
//   { kind: 'pdf', pngs: [bytes], sizes: [{ width, height, dpmm }], leftOut, lib }
//       { what: 'pdf', index, labels } for each page, at the end { pdf (bytes, transferred) } (src/zpl-engine.js pdfFromPngs)
// lib: the addresses of this site's fflate and Liberation Sans (a worker has no import map: the page gives them).
// Text is drawn with Liberation Sans (Bold for the scalable fonts, Regular for the bitmap fonts A to H), which stands in
// for the printer's own fonts; a character it has no glyph for is not drawn (src/zpl-engine.js says which field).
import { parseZpl, session, pngBytes, pdfFromPngs, turn, inflateCapped, ZplError } from './zpl-engine.js';

// kept in each PNG and in the PDF: what the picture is (a drawing of the code, not a printer's output)
const ABOUT = 'A drawing of ZPL code made in a web browser. It is an approximation of the printed label, not a printer output.';
const leftOut = (notes) => notes.filter((n) => /^(font-missing|barcode|barcode-mode|barcode-data|unsupported|picture|picture-kind|picture-missing|field-long|field-big|fields-total|outside|off-label)$/.test(n.code)).length;

let libs = null;
function load(lib) {
  libs ||= (async () => {
    const [fflate, regular, bold] = await Promise.all([import(lib.fflate), bytesOf(lib.fonts + 'LiberationSans-Regular.ttf'), bytesOf(lib.fonts + 'LiberationSans-Bold.ttf')]);
    const faces = [new FontFace('ZplViewerSans', regular, { weight: '400' }), new FontFace('ZplViewerSans', bold, { weight: '700' })];
    for (const f of faces) { await f.load(); self.fonts.add(f); }
    return { fflate, covers: glyphSet(new Uint8Array(bold)) };
  })().catch((e) => { libs = null; throw e; });
  return libs;
}
async function bytesOf(url) { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); }
{
  const q = new URL(self.location.href).searchParams;
  if (q.get('fflate') && q.get('fonts')) load({ fflate: q.get('fflate'), fonts: q.get('fonts') }).catch(() => { /* said by the first job */ });
}

// the characters a TrueType font has glyphs for, from its cmap (formats 4 and 12, Windows Unicode)
function glyphSet(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), n = dv.getUint16(4);
  let cmap = -1;
  for (let i = 0; i < n; i++) if (String.fromCharCode(b[12 + 16 * i], b[13 + 16 * i], b[14 + 16 * i], b[15 + 16 * i]) === 'cmap') cmap = dv.getUint32(12 + 16 * i + 8);
  const ranges = [];
  if (cmap < 0) return () => false;
  const tables = dv.getUint16(cmap + 2);
  for (let t = 0; t < tables; t++) {
    const pid = dv.getUint16(cmap + 4 + 8 * t), eid = dv.getUint16(cmap + 6 + 8 * t), off = cmap + dv.getUint32(cmap + 8 + 8 * t), fmt = dv.getUint16(off);
    if (pid !== 3 || (eid !== 1 && eid !== 10)) continue;
    if (fmt === 4) {
      const segs = dv.getUint16(off + 6) / 2, ends = off + 14, starts = ends + segs * 2 + 2, deltas = starts + segs * 2, offs = deltas + segs * 2;
      for (let s = 0; s < segs; s++) {
        const end = dv.getUint16(ends + 2 * s), start = dv.getUint16(starts + 2 * s), delta = dv.getUint16(deltas + 2 * s), ro = dv.getUint16(offs + 2 * s);
        for (let c = start; c <= end && c !== 0xffff; c++) {
          let g;
          if (!ro) g = (c + delta) & 0xffff;
          else { const at = offs + 2 * s + ro + 2 * (c - start); g = dv.getUint16(at); if (g) g = (g + delta) & 0xffff; }
          if (g) ranges.push(c);
        }
      }
    } else if (fmt === 12) {
      const groups = dv.getUint32(off + 12);
      for (let k = 0; k < groups; k++) { const s = dv.getUint32(off + 16 + 12 * k), e = dv.getUint32(off + 20 + 12 * k); for (let c = s; c <= e && c - s < 65536; c++) ranges.push(c); }
    }
  }
  const set = new Set(ranges);
  return (cp) => cp === 32 || set.has(cp);
}

// text drawn on an OffscreenCanvas and turned into dots (a dot is dark where the glyph covers half of it or more)
const MAX_TEXT_DOTS = 16000000;
function canvasFonts(covers) {
  const probe = new OffscreenCanvas(1, 1).getContext('2d');
  const metrics = new Map();
  const fontOf = (s, px) => `${s.bold ? 700 : 400} ${px}px ZplViewerSans`;
  // font size giving ascent + descent = the character's height, the baseline, and the horizontal scale
  const setup = (s) => {
    const key = `${s.bold}|${s.mono}|${s.cellH}|${s.cellW}`;
    if (metrics.has(key)) return metrics.get(key);
    probe.font = fontOf(s, 100);
    const m = probe.measureText('Hg'), asc = m.fontBoundingBoxAscent || 90.5, desc = m.fontBoundingBoxDescent || 21.2;
    const px = (s.cellH * 100) / (asc + desc), base = (asc * px) / 100;
    probe.font = fontOf(s, px);
    const sx = s.mono ? Math.min(1.6, s.cellW / Math.max(1, probe.measureText('N').width)) : s.cellW / s.cellH;
    const out = { px, base, sx };
    metrics.set(key, out);
    return out;
  };
  const measure = (text, s) => { const k = setup(s); if (s.mono) return s.advance * [...text].length; probe.font = fontOf(s, k.px); return Math.ceil(probe.measureText(text).width * k.sx); };
  return {
    covers,
    measure,
    draw(text, s) {
      const k = setup(s), chars = [...text];
      const w = Math.max(1, s.mono ? s.advance * chars.length : measure(text, s) + 2), h = Math.max(1, Math.ceil(s.cellH));
      if (w * h > MAX_TEXT_DOTS) return null;
      const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
      g.font = fontOf(s, k.px); g.fillStyle = '#000'; g.textBaseline = 'alphabetic';
      if (s.mono) chars.forEach((ch, i) => { g.save(); g.translate(i * s.advance + s.cellW / 2, k.base); g.scale(k.sx, 1); g.textAlign = 'center'; g.fillText(ch, 0, 0); g.restore(); });
      else { g.save(); g.translate(0, k.base); g.scale(k.sx, 1); g.fillText(text, 0, 0); g.restore(); }
      const px = g.getImageData(0, 0, w, h).data, d = new Uint8Array(w * h);
      for (let i = 0; i < d.length; i++) d[i] = px[i * 4 + 3] >= 128 ? 1 : 0;
      return { w, h, d, ax: 0, ay: Math.round(k.base) };
    },
  };
}

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress, transfer = []) => self.postMessage({ id, progress }, transfer);
  let L;
  try { L = await load(job.lib); } catch { self.postMessage({ id, error: { code: 'engine' } }); return; }
  try {
    if (job.kind === 'render') {
      const parsed = parseZpl(job.text);
      const s = session(parsed, { fonts: canvasFonts(L.covers), inflate: (b, cap) => inflateCapped(L.fflate, b, cap) });
      tell({ what: 'parsed', labels: s.count });
      for (let i = 0; i < s.count; i++) {
        const lab = turn(s.render(i, job.opts), job.opts.turn || 0);
        const k = leftOut(lab.notes);
        const png = pngBytes(lab, L.fflate.zlibSync, lab.dpmm, ABOUT + (k ? ` ${k} parts of this label were left out or cut off in this drawing (the page lists them).` : ''));
        tell({ what: 'label', index: i + 1, labels: s.count, png, width: lab.width, height: lab.height, notes: lab.notes, size: lab.size, dpmm: lab.dpmm }, [png.buffer]);
      }
      self.postMessage({ id, done: s.count });
      return;
    }
    if (job.kind === 'pdf') {
      const n = job.pngs.length, dpi = { 6: 152, 8: 203, 12: 300, 24: 600 };
      const k = Math.max(0, Math.floor(Number(job.leftOut) || 0)); // the notes about parts left out or cut off (the page's count)
      const pdf = pdfFromPngs(job.pngs, job.sizes.map((x) => dpi[x.dpmm] || 203), ABOUT + (k ? ` ${k} notes on the page were about parts left out or cut off in this drawing.` : ''), (k2) => tell({ what: 'pdf', index: k2, labels: n }));
      self.postMessage({ id, pdf }, [pdf.buffer]);
    }
  } catch (err) {
    if (err instanceof ZplError) self.postMessage({ id, error: { code: err.code, info: err.info } });
    else self.postMessage({ id, error: { code: 'failed', why: String(err && err.message || err).slice(0, 200) } });
  }
};
