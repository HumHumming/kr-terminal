// The hook for Claude Code on the web. `node install.js --project <repo>` puts it into a repo, because a cloud session reads the repo's
// settings, not yours. On your own computer it ends at once: there the normal install does the work, and two hooks would fold twice.
'use strict';
if (process.env.CLAUDE_CODE_REMOTE === 'true') {
  const fs = require('fs'), os = require('os'), path = require('path');
  process.env.KR_STATE = process.env.KR_STATE || path.join(os.homedir(), '.kr-state'); // outside the repo, so it is never committed
  const env = process.env.CLAUDE_ENV_FILE; // only a SessionStart hook gets it: what is written there holds for the Bash commands that follow
  if (env) try {
    const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`, add = `export KR_STATE=${q(process.env.KR_STATE)} PATH=${q(path.join(__dirname, '..', 'bin'))}:"$PATH"\n`;
    if (!fs.existsSync(env) || !fs.readFileSync(env, 'utf8').includes(add)) fs.appendFileSync(env, add); // a resumed session has it already
  } catch { /* kr still works by its full path */ }
  require('./hook.js');
}
