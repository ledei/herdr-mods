#!/usr/bin/env bash
# Scene: a chat's view is stopped while its tab stays (seen on macOS on 22 Dec 2026; what stops it isn't known, so
# the scene stops it itself, through a line it adds to the app's own copy of the mod). The person then sends a message:
# it is sent and answered. Before: "send: not connected to the host", until Herdr restarted.
#   tests/box/box scene <item> tests/box/scenes/chat-comes-back.sh --run after --seconds 60
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
D=$HERDR_APP_HOME/data/herdr-chat
sockets() { ss -Htn state established "( sport = :$(jq .wsPort "$D/chats/$1.json") )" | wc -l; }
case ${1:?setup, play, check or crop} in
  setup)
    python3 - "$HERDR_APP_HOME/mods/chat/main.js" <<'E'
import sys
p = sys.argv[1]; s = open(p).read(); a = "  tick(cx) {\n"
assert s.count(a) == 1
open(p, "w").write(s.replace(a, a + '    if (!this.sceneStop) { this.sceneStop = 1; cx.spawn(async (cx) => { while ((await readTextFile("/tmp/stop-chat")) === null) await cx.sleep(200); this.stopTasks(); }); }\n'))
E
    rm -f /tmp/stop-chat; sleep 3
    app chat tools first >/tmp/first
    until_ '[ "$(sockets "$(cat /tmp/first)")" -ge 1 ]' 200
    sleep 2
    ;;
  play)
    touch /tmp/stop-chat; sleep 3
    until_ '[ "$(sockets "$(cat /tmp/first)")" = 0 ]' 5 && echo "stopped, no link"
    app click 770 420; sleep 1
    app type "hello there"; app key Return; sleep 4
    app shot /home/box/out/back.png >/dev/null
    ;;
  check)
    [ "$(sockets "$(cat /tmp/first)")" = 1 ] || { echo "FAIL the chat on screen has no connection to its host: a message can't be sent"; exit 1; }
    [ "$(app dbg 'len(d["items"])')" -gt 1 ] || { echo "FAIL the message wasn't answered"; exit 1; }
    echo "ok: the chat connected again and the message was answered"
    ;;
  crop) ;;
esac
