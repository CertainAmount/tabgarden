// Webarchive Viewer: the sentences under a shown page, from the numbers the reader counted (src/webarchive/page.js,
// src/webarchive/read.js, safeHtml's blocked counts and the frame's refused fonts). Every number counted that can be
// above zero has a sentence here; tests/webarchive.mjs sets each one alone and checks that a sentence names it.
// What is missing or changed in what you see comes first, things to know after (the order of the list).
// S: the tool's strings (tools.mjs, webarchive-viewer strings.en); fmt: { key } -> text with {n} etc. filled in.
// forCopy: the list at the top of a saved copy (Save HTML), where there is no Show to choose a frame from: a sentence that
// has a form of its own for it (its key with Copy after it) is given in that form.

const num = (n) => Number(n).toLocaleString('en-US');

export function pageNotes(page, archiveNotices, S, fmt, forCopy = false) {
  const c = page.counts, b = page.blocked, first = [], after = [];
  const add = (list, key, v) => { if (S[key]) list.push({ key, text: fmt((forCopy && S[key + 'Copy']) || S[key], v) }); };
  // (c.pictures: those shown, SVG and AVIF ones among them)
  const pics = c.pictures + c.picturesMissing + c.picturesNotShown + c.picturesOverLimit;
  if (c.picturesMissing) add(first, 'waNoteMissing', { m: num(c.pictures), n: num(pics), k: num(c.picturesMissing) });
  if (c.picturesNotShown) add(first, 'waNoteKinds', { n: num(c.picturesNotShown), kinds: c.picturesNotShownKinds.join(', ') || '?' });
  if (c.cssMissing) add(first, 'waNoteCssMissing', { n: num(c.cssMissing) });
  if (b.picturesOverLimit + (c.picturesOverLimit || 0)) add(first, 'waNotePicLimit', { n: num(b.picturesOverLimit + (c.picturesOverLimit || 0)) });
  if (c.stylesMissing) add(first, 'waNoteStyles', { n: num(c.stylesMissing) });
  if (c.importsNotUsed) add(first, 'waNoteImports', { n: num(c.importsNotUsed) });
  if (c.fontsMissing) add(first, 'waNoteFontsMissing', { n: num(c.fontsMissing) });
  if (page.fontsFailed) add(first, 'waNoteFontsRefused', { n: num(page.fontsFailed) });
  if (c.fontsOverLimit) add(first, 'waNoteFontsLimit', { n: num(c.fontsOverLimit) });
  if (c.fontsBadName) add(first, 'waNoteFontsBadName', { n: num(c.fontsBadName) });
  if (page.savedFontsLeft) add(first, 'waNoteSavedFonts', { n: num(page.savedFontsLeft) });
  if (page.scriptMade) add(first, 'waNoteScriptMade', {});
  if (b.forms) add(first, 'waNoteForms', { n: num(b.forms) });
  if (c.leftOut + b.frames) add(first, 'waNoteEmbeds', { n: num(c.leftOut + b.frames), kinds: c.leftOut ? c.leftOutKinds.join(', ') : '?' });
  if (c.frames > c.framesMissing) add(first, 'waNoteFrames', { n: num(c.frames - c.framesMissing) });
  if (c.framesMissing) add(first, 'waNoteFramesMissing', { n: num(c.framesMissing) });
  const large = c.svg - c.svgShown - c.svgEmpty - c.svgMissing; // (svgEmpty: they only keep shapes for others, and showed nothing)
  if (c.svgMissing) add(first, 'waNoteSvgMissing', { n: num(c.svgMissing) });
  if (large > 0) add(first, 'waNoteSvgBig', { n: num(large) });
  if (c.unmatched) add(first, 'waNoteUnmatched', { n: num(c.unmatched) });
  if (page.truncated) add(first, 'waNoteTruncated', {});
  if (b.deep) add(first, 'waNoteDeep', { n: num(b.deep) });
  if (b.positions) add(first, 'waNotePositions', { n: num(b.positions) });
  if (b.styleRules) add(first, 'waNoteStyleRules', { n: num(b.styleRules) });
  const of = (codes) => (archiveNotices || []).reduce((n, x) => n + (codes.includes(x.code) ? x.count : 0), 0);
  const notRead = of(['resource-not-read', 'resource-without-data', 'frame-not-read']), tooDeep = of(['frames-too-deep']);
  const repeated = of(['resource-repeated', 'frame-repeated']), same = of(['same-data']);
  if (notRead) add(first, 'waNoteNotRead', { n: num(notRead) });
  if (tooDeep) add(first, 'waNoteFramesDeep', { n: num(tooDeep), max: num(archiveNotices.find((x) => x.code === 'frames-too-deep').max) });
  if ((archiveNotices || []).some((x) => x.code === 'mime-broken')) add(first, 'waNoteMime', {});
  if (repeated) add(after, 'waNoteRepeated', { n: num(repeated) });
  if (same) add(after, 'waNoteSameData', { n: num(same) });
  const overlap = of(['overlap-data']);
  if (overlap) add(first, 'waNoteOverlap', { n: num(overlap) });
  if (b.scripts + b.handlers) add(after, 'waNoteScripts', { n: num(b.scripts + b.handlers) });
  if (b.external) add(after, 'waNoteOutside', { n: num(b.external) }); // (an @import is in external too)
  if (b.refresh) add(after, 'waNoteRefresh', { n: num(b.refresh) });
  if (b.links) add(after, 'waNoteLinks', { n: num(b.links) });
  if (page.guessed) add(after, 'waNoteCharset', { charset: page.charset || '?' });
  if (c.vector) add(after, 'waNoteVector', { n: num(c.vector) });
  if (c.svgShown) add(after, 'waNoteSvg', { n: num(c.svgShown) });
  if (c.formulas) add(after, 'waNoteFormulas', { n: num(c.formulas) });
  if (c.fonts) add(after, 'waNoteFonts', { n: num(c.fonts) });
  return [...first, ...after];
}
