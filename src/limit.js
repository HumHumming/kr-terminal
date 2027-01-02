// A time limit for patterns that come from the user. JavaScript tries every way to match, so (a+)+$ on a line of 40 a's would never end.
// Node stops the whole work inside vm, a running pattern too. One call costs about 0.3 ms: put a whole loop in it, not one line.
'use strict';
const vm = require('vm'), SECONDS = 5; let job = null;
function timed(pattern, work, seconds = SECONDS) {
  let v; job = () => { v = work(); }; globalThis.__krJob = () => job();
  try { vm.runInThisContext('__krJob()', { timeout: seconds * 1000 }); } catch (e) {
    if (e.code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw e;
    throw Object.assign(new Error(`the pattern ${pattern} took over ${seconds} s and was stopped. A repeat inside a repeat, as in (a+)+, does that: write a+ instead, or use -F for plain text`), { slow: true });
  } finally { delete globalThis.__krJob; } return v;
}
module.exports = { timed };
