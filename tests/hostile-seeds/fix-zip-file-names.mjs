// Hostile seed of fix-zip-file-names (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { zip } from './common.mjs';
// ZIP: one entry per 200 bytes of the body, the bytes as its name
export function zipNames(body) {
  const entries = [];
  for (let i = 0; i < Math.max(1, body.length); i += 200) entries.push({ name: body.subarray(i, i + 200), data: 'x' });
  return zip(entries);
}
