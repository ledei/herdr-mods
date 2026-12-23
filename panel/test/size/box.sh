#!/usr/bin/env bash
# `herdr-panel size` in the real Herdr, in the Docker test box (herdr-chat/tests/box): never in a person's window.
#   panel/test/size/box.sh <item> [<folder for the pictures>]     a box of its own that is up, with its live app: box up <item> <repo>/herdr-chat; box app up <item>
# Copies this checkout's panel in, installs it with install.sh, and drives it: the command, the mouse, a restart. Prints a line
# for each check and exits 1 when one fails. The box's Herdr version is what counts: it is printed first.
set -euo pipefail
export HERDR_APP_HOME=/nonexistent HC_TERMINAL_ID= # nothing here may reach the Herdr this runs in; the box has its own
item=${1:?box item}; c=herdr-chat-box-$item; repo=$(cd "$(dirname "$0")/../../.." && pwd)
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
(cd "$repo" && git ls-files -z --cached --others --exclude-standard panel prs install.sh | COPYFILE_DISABLE=1 tar --no-xattrs --null -T - -cf "$tmp/repo.tar")
docker cp -q "$tmp/repo.tar" "$c:/tmp/size-repo.tar"
docker cp -q "$repo/panel/test/size/box.py" "$c:/tmp/size-box.py"
code=0
docker exec "$c" bash -c '
  set -e; rm -rf /tmp/size-shots; . /tmp/display.env; . /home/box/live/env; export XDG_RUNTIME_DIR=/tmp/xdg
  rm -rf ~/size-repo; mkdir ~/size-repo; tar xf /tmp/size-repo.tar -C ~/size-repo; cd ~/size-repo
  for m in prs panel; do HERDR_SKIP_SKILLS=1 ./install.sh $m --home "$HERDR_APP_HOME" >/tmp/size-install.log 2>&1 || { cat /tmp/size-install.log; exit 1; }; done
  herdr-app check "$HERDR_APP_HOME/mods/panel-header"
  exec python3 /tmp/size-box.py' || code=$?
if [ -n "${2:-}" ]; then mkdir -p "$2"; docker cp -q "$c:/tmp/size-shots/." "$2" || echo "no pictures"; fi
exit $code
