// Raw PCM to WAV: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// research/raw-pcm-to-wav/make_samples.mjs --heavy: 60,000,000 bytes of 16-bit big-endian stereo, drawn whole when chosen
// (counted in MB, with Stop), then saved as a WAV whose samples have their bytes put in the other order (counted in MB,
// with Stop); a small file for after; and a sample rate over the most the box takes, typed in after a file is chosen.
const fs = require('fs'), path = require('path');
const { samples } = require('./raw-pcm-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'raw-pcm-to-wav', kind: 'worker', big: [H('big-s16be-stereo-48k.raw')], done: '#pcm-wave.drawn, #pcm-error',
    counted: /^Drawing the whole file: ([\d,]+) of ([\d,]+) MB/,
    progress: '#pcm-progress', stop: '#pcm-stop', stoppedAt: '#pcm-wave-say', stopped: /^Drawing stopped/,
    next: [H('after-16k.raw')], ready: '#pcm-wave.drawn:not(.stopped)',
    over: [H('after-16k.raw')], overSetup: async (pg) => { await pg.waitForSelector('#pcm-rate'); await pg.fill('#pcm-rate', '800000'); await pg.$eval('#pcm-rate', (e) => e.dispatchEvent(new Event('change', { bubbles: true }))); },
    limit: '768,000', overAt: '#pcm-bad',
    slow: 1, gapSlow: 4,
    stages: [['draw', /^Drawing the whole file: ([\d,]+) of ([\d,]+) MB/], ['write', /^Writing the WAV: ([\d,]+) of ([\d,]+) MB/]], run: '#run', runDone: '#pcm-result',
    zipStop: ['#status', /Saving stopped: no WAV was made/],
    engineAt: '#pcm-error', engineSaid: /The reader of this page could not be started/, workerScript: '**/raw-pcm-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
