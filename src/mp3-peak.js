// MP3 Volume Without Re-encoding: the loudness check, around the WebAssembly decoder (src/mp3peak/mp3peak.wasm, built
// from research/mp3-volume-without-re-encoding/decoder/rust/lib.rs with nanomp3-core, a port of the minimp3 decoder). The worker (src/mp3-gain-worker.js)
// gives it the audio bytes of a file piece by piece; the Node tests (tests/mp3-gain.mjs) give it the same bytes from a
// file. Memory stays at the decoder's input buffer (256 KiB) and one frame of samples, plus the samples kept for
// listening when asked.
//   peakReader(instance)   { reset(keep), push(bytes, last), result(), kept() }
//     push(bytes, last)    decodes what it can; last: no more bytes come after these
//     result()             { peak, peakAt, frames, samples, bad, rate, channels, mixed, firstOver: Map(step -> samples) }
//                          peakAt: the offset (in the bytes pushed) of the piece the loudest sample was decoded from
//     kept()               { samples: Float32Array (interleaved), rate, channels } or null
export const LO = -64, HI = 64; // the steps the decoder counts samples over full scale for (rust/lib.rs LO, HI)

export function peakReader(instance) {
  const x = instance.exports;
  const cap = x.tg_cap();
  let have = 0;
  const mem = () => new Uint8Array(x.memory.buffer);
  function run(last) {
    const used = x.tg_decode(have, last ? 1 : 0);
    if (used > 0 && used < have) mem().copyWithin(x.tg_input(), x.tg_input() + used, x.tg_input() + have);
    have -= used;
    return used;
  }
  return {
    reset(keep = 0) { x.tg_reset(keep >>> 0); have = 0; },
    push(bytes, last = false) {
      let at = 0;
      while (at < bytes.length) {
        const n = Math.min(cap - have, bytes.length - at);
        mem().set(bytes.subarray(at, at + n), x.tg_input() + have);
        have += n; at += n;
        // a full buffer is decoded down to its last 16 KiB (the decoder looks ahead), then filled again
        if (have === cap && run(false) === 0) have = 0; // (nothing taken from a full buffer: never, but no endless loop)
      }
      if (last) { while (have > 0) { if (run(true) === 0) { have = 0; break; } } }
    },
    result() {
      const firstOver = new Map();
      for (let k = LO - 1; k <= HI; k++) { const n = x.tg_first_over(k); if (n) firstOver.set(k, n); }
      return { peak: x.tg_peak(), peakAt: x.tg_peak_at(), frames: x.tg_frames(), samples: x.tg_samples(), bad: x.tg_bad(), rate: x.tg_rate(), channels: x.tg_channels(), mixed: !!x.tg_mixed(), firstOver };
    },
    kept() {
      const n = x.tg_kept_len();
      if (!n) return null;
      return { samples: new Float32Array(x.memory.buffer, x.tg_kept(), n).slice(), rate: x.tg_kept_rate(), channels: x.tg_kept_channels() };
    },
  };
}

// samples that go over full scale at `steps` steps (firstOver of result()): those that first go over at that step or
// below it
export function overAt(firstOver, steps) {
  let n = 0;
  for (const [k, c] of firstOver) if (k <= steps) n += c;
  return n;
}
