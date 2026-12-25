#!/bin/sh
# Installs Atelier's non-mod parts into a Herdr home: the atelier-web helper (a native WebKit view, needs swiftc) in
# <home>/bin, and in <home>/atelier the server (atelierd, started by the mod), the canvas UI, the MCP tool list and the
# board runtime. Called by ../install.sh as: install-helpers.sh <home>. Each part is replaced by rename, so a running
# helper or server keeps the files it has open.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
home=$1
lib=$home/atelier
mkdir -p "$home/bin" "$lib/bin" "$lib/vendor/runtime"

command -v node >/dev/null 2>&1 || { echo "install-helpers: node not found. Atelier's server needs Node 22 or later." >&2; exit 1; }
xcrun --find swiftc >/dev/null 2>&1 || { echo "install-helpers: swiftc not found. Install Xcode or the Command Line Tools (xcode-select --install)." >&2; exit 1; }
echo "Building atelier-web (the native canvas view)..."
log=$(mktemp)
if ! xcrun swiftc -swift-version 5 -O "$here/helpers/web/main.swift" -o "$home/bin/.atelier-web.new" >"$log" 2>&1; then
  cat "$log" >&2; rm -f "$log"
  echo "install-helpers: the atelier-web build failed (the compiler output is above)." >&2
  exit 1
fi
rm -f "$log"
mv -f "$home/bin/.atelier-web.new" "$home/bin/atelier-web"
echo "Installed the canvas view helper: $home/bin/atelier-web"

put() { rm -rf "$2.new" && cp -R "$1" "$2.new" && rm -rf "$2" && mv "$2.new" "$2"; }
put "$here/server" "$lib/server"
put "$here/shell" "$lib/shell"
put "$here/bin/tools" "$lib/bin/tools"
cp "$here/bin/atelier-mcp.mjs" "$lib/bin/atelier-mcp.mjs"
cp "$here/bin/atelier-hook.mjs" "$lib/bin/atelier-hook.mjs"
echo "Installed the server and canvas UI: $lib"

# The board runtime is Claude Design's dc-runtime.js. It is not ours to ship: bring your own copy.
runtime=${ATELIER_RUNTIME:-$here/vendor/runtime/support.js}
if [ -f "$runtime" ]; then
  cp "$runtime" "$lib/vendor/runtime/support.js"
  echo "Installed the board runtime: $lib/vendor/runtime/support.js"
elif [ -f "$lib/vendor/runtime/support.js" ]; then
  echo "Kept the board runtime you installed before: $lib/vendor/runtime/support.js"
else
  echo "No board runtime yet: boards will not render until you add one. Run again with ATELIER_RUNTIME=/path/to/dc-runtime.js ./install.sh atelier (see atelier/README.md)."
fi

# An atelierd from before this install would go on serving the new view (pictures of the view and moving it fail) and
# writing the old design pages. Stop the one that this home's port file names, and only when it takes that file's token
# and no other, and its process runs this home's server script: the file alone can be a copy, a link or out of date.
# A server started from elsewhere (a clone) is left alone. SIGTERM only; the mod starts the new one. Never fails the install.
node - "$home" <<'JS' || true
const fs = require('node:fs'), path = require('node:path'), { execFileSync } = require('node:child_process');
const home = process.argv[2], file = path.join(home, 'data', 'atelier', 'run', 'atelierd.json');
const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return e.code === 'ENOENT' ? null : {}; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// Does the process run this home's server script? As the mod and the MCP server start it: node, then the script's full path.
// Both may hold spaces, so every " /" is tried as the start of the path, and paths are compared as real ones: a home can
// be reached through a link. ps needs a UTF-8 locale, else it garbles letters such as å.
const runsOurs = (pid) => {
  try {
    const mine = fs.realpathSync(path.join(home, 'atelier', 'server', 'atelierd.mjs'));
    const args = execFileSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000, env: { ...process.env, LC_ALL: 'en_US.UTF-8' } }).replace(/\n$/, '');
    return [...args.matchAll(/ (?=\/)/g)].some(({ index }) => {
      try { return /(^|\/)node[^/]*$/.test(args.slice(0, index)) && fs.realpathSync(args.slice(index + 1)) === mine; } catch { return false; }
    });
  } catch { return false; }
};
const get = (url, token) => fetch(url, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(2000), redirect: 'manual' });
const left = (why) => console.log(`${why} Nothing was stopped. If Atelier was open, close every canvas (popped-out ones too) for a minute: an old server then leaves by itself.`);
(async () => {
  const pf = read();
  if (!pf) return; // not running
  const { ui, token, pid } = pf;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(ui) || typeof token !== 'string' || !Number.isInteger(pid) || pid < 2) return left(`The Atelier server's port file (${file}) can't be read.`);
  let ours = false;
  try {
    ours = (await (await get(`${ui}/__atelier/ping`)).json()).app === 'atelierd'
      && (await get(`${ui}/__atelier/canvases`, token)).status === 200
      && (await get(`${ui}/__atelier/canvases`, 'x'.repeat(token.length))).status === 401;
  } catch {
    if (!alive(pid)) return; // a port file left behind: not running
  }
  if (!ours || !runsOurs(pid)) return left(`No Atelier server of ${home} answers as its port file says.`);
  process.kill(pid, 'SIGTERM');
  const gone = () => !alive(pid) || read()?.token !== token; // it removes its port file when it has closed
  for (let i = 0; i < 50 && !gone(); i++) await new Promise((r) => setTimeout(r, 100));
  console.log(gone() ? 'Stopped the old Atelier server: open canvases load again.' : `The old Atelier server (process ${pid}) did not end within 5 seconds. Close Atelier and end that process, then open Atelier again.`);
})().catch((e) => left(`Could not look for an old Atelier server (${e.message}).`));
JS
