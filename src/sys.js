// What differs between Windows, Mac and Linux, in one place. Nothing in here starts a program.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const WIN = process.platform === 'win32';

// A program on the PATH, or null. Looked up here and not by spawn: a shell function with that name does not count, and Windows would take
// one lying in the current folder first, so a strange repo could bring its own rg.exe.
function which(name, ok = () => true) {
  for (const d of (process.env.PATH || process.env.Path || '').split(path.delimiter)) { const dir = d.replace(/^"|"$/g, ''); if (!path.isAbsolute(dir)) continue;
    const f = path.join(dir, WIN ? name + '.exe' : name);
    try { if (!fs.statSync(f).isFile()) continue; if (!WIN) fs.accessSync(f, fs.constants.X_OK); if (ok(f)) return f; } catch { /* not here */ } }
  return null;
}
// The shell for `kr run` and `kr cache`, called with -c. On Windows a plain `bash` outside Git Bash is often WSL, which is another computer
// with other files. Elsewhere bash where there is one, because agents write bash; Alpine has only sh.
function shell() {
  if (process.env.KR_SHELL) return process.env.KR_SHELL;
  if (!WIN) return which('bash') || '/bin/sh';
  const set = process.env.CLAUDE_CODE_GIT_BASH_PATH; if (set && fs.existsSync(set)) return set; // Claude Code's own setting
  const real = (f) => !/\\(System32|Sysnative|WindowsApps)\\/i.test(f); if (process.env.MSYSTEM) { const b = which('bash', real); if (b) return b; }
  const git = which('git'), up = git ? [path.resolve(git, '../..'), path.resolve(git, '../../..')] : [], { ProgramFiles: P, LOCALAPPDATA: L } = process.env; if (P) up.push(path.join(P, 'Git')); if (L) up.push(path.join(L, 'Programs', 'Git'));
  return up.map((d) => path.join(d, 'bin', 'bash.exe')).find((f) => fs.existsSync(f)) || which('bash', real) || 'bash';
}
// Bytes as text. Windows PowerShell 5.1 writes UTF-16 with `>`, which read as UTF-8 has a NUL between all letters.
function decode(b) {
  if (b[0] === 0xff && b[1] === 0xfe) return b.toString('utf16le', 2);
  if (b[0] === 0xfe && b[1] === 0xff) return Buffer.from(b.subarray(2, b.length & ~1)).swap16().toString('utf16le');
  return b.toString('utf8', b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0);
}
const text = (file) => decode(fs.readFileSync(file));
// All of stdin. readFileSync(0) throws EAGAIN when another program made the pipe non-blocking (npm does), and EOF on Windows.
function stdin() {
  const parts = [], b = Buffer.alloc(65536), nap = new Int32Array(new SharedArrayBuffer(4));
  for (;;) { let n; try { n = fs.readSync(0, b, 0, b.length, null); } catch (e) { if (e.code === 'EAGAIN') { Atomics.wait(nap, 0, 0, 20); continue; } if (e.code === 'EOF') break; throw e; }
    if (!n) break; parts.push(Buffer.from(b.subarray(0, n))); }
  return decode(Buffer.concat(parts));
}
// The folder kr keeps its state in. Installed where the user may not write (or a home that is read-only), it moves to the temp folder.
// Only the user may open it: it holds saved output, and /tmp and many home folders can be read by everyone on the computer.
function stateDir(home) {
  const own = process.env.KR_STATE || path.join(home, 'state');
  try { fs.mkdirSync(own, { recursive: true, mode: 0o700 }); fs.accessSync(own, fs.constants.W_OK); return own; } catch { /* read-only */ }
  const tmp = path.join(os.tmpdir(), 'kr-state' + (WIN ? '' : '-' + process.getuid()));
  try { fs.mkdirSync(tmp, { recursive: true, mode: 0o700 }); const s = fs.lstatSync(tmp); if (s.isDirectory() && (WIN || (s.uid === process.getuid() && !(s.mode & 0o077)))) return tmp; } catch { /* taken */ }
  try { return fs.mkdtempSync(tmp + '-'); } catch { return own; } // somebody else owns that name: a folder for this one call
}
// Git Bash turns an argument that looks like a path into a Windows path before node sees it: `kr grep "/api/users"` arrives as
// "C:/Program Files/Git/api/users". This gives the pattern back. A path that exists stays.
function unmsys(a) {
  if (!process.env.MSYSTEM || fs.existsSync(a)) return a;
  const exe = process.env.EXEPATH || which('git') || '', root = exe.replace(/\\/g, '/').replace(/\/(cmd|bin|mingw\d+|usr)(\/.*)?$/i, ''); if (!/^[a-z]:\/./i.test(root)) return a;
  return a.split(root + '/').join('/');
}
// The exit code a shell gives: 128 + the signal's number for a program that was killed (143 for SIGTERM).
// Git Bash on Windows gives the signal times 256 (3840), of which a shell sees the last 8 bits: 0, a success.
const code = (r) => { const s = os.constants.signals[r.signal] || (r.status > 255 && !(r.status & 255) ? r.status >> 8 & 127 : 0); return s ? 128 + s : r.status ?? 1; };
module.exports = { WIN, which, shell, decode, text, stdin, stateDir, unmsys, code };
