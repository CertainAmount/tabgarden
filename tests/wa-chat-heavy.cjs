// WhatsApp Chat to Excel: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made
// by research/whatsapp-chat-to-excel/make_samples.mjs --heavy: a chat of 400,000 messages (about 25 MB) read twice in
// the tool's worker when chosen (counted in MB, with Stop), then written again as an .xlsx by its second worker (counted
// in MB, with Stop); a small chat for after; and a chat of 10,001 senders, over the 10,000 read from one chat.
const fs = require('fs'), path = require('path');
const { samples } = require('./wa-chat-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'whatsapp-chat-to-excel', kind: 'worker', big: [H('h-big.txt')], done: '#wh-table, #wh-error',
    counted: /: ([\d,.]+) of ([\d,.]+) MB \(it is read twice/,
    progress: '#wh-progress', stop: '#wh-stop', stoppedAt: '#wh-error', stopped: /^Reading stopped\./,
    next: [H('after.txt')], ready: '#wh-table',
    over: [H('h-senders-10001.txt')], limit: '10,000', overAt: '#wh-error',
    slow: 1, gapSlow: 4,
    stages: [['read', /: ([\d,.]+) of ([\d,.]+) MB \(it is read twice/], ['save', /^Saving: ([\d,.]+) of ([\d,.]+) MB read again/]],
    run: '#run', runDone: '#status.ok, #status.err', zipStop: ['#status', /Saving stopped; nothing was saved\./],
    engineAt: '#wh-error', engineSaid: /The reader of this page could not be started/, workerScript: '**/wa-chat-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
