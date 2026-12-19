// Runs one test-file maker for tests/run-maker.cjs: node tests/maker-leash.cjs <command> [args…]
// run-maker starts this file as the leader of a new process group (spawnSync detached), so the maker and whatever it
// starts share that group and run-maker can take the whole group away (SIGKILL to -pid) after a time limit or any end.
// The maker gets this process's stdin, stdout and stderr as they are. Its end is passed on: the same exit code, or the
// same signal. Once every 0.5 s this process checks its parent (the process that called runMaker); when the parent is
// gone (an e2e job killed with SIGKILL: its own group kill no longer reaches this group), the whole group ends here.
'use strict';
const { spawn } = require('child_process');
const [cmd, ...args] = process.argv.slice(2);
const parent = process.ppid;
const c = spawn(cmd, args, { stdio: 'inherit' });
const watch = setInterval(() => {
  if (process.ppid !== parent) try { process.kill(-process.pid, 'SIGKILL'); } catch { process.exit(137); }
}, 500);
c.on('error', (e) => { clearInterval(watch); process.stderr.write(`maker-leash: ${cmd}: ${e.message}\n`); process.exit(127); });
c.on('exit', (code, signal) => {
  clearInterval(watch);
  if (signal) { process.removeAllListeners(signal); process.kill(process.pid, signal); } else process.exit(code);
});
// a signal to this process alone (not the group) is passed to the maker; its end then ends this one
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { try { c.kill(sig); } catch { /* gone */ } });
