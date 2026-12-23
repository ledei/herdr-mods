#!/usr/bin/env bash
# Scene: a chat has a sub-agent that rests, and a new herdr-chat is installed. The person types /reload: the chat
# restarts on the install at once, in its own terminal. The sub-agent lives on, its next report arrives, and the
# conversation is still there.
#   tests/box/box scene <item> tests/box/scenes/restart-keeps-agents.sh --run after --seconds 60
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
SCEN=$REPO/tests/fake-pi/scenarios/scene-restart.json # written by setup, in the box's copy
CFG=$HERDR_APP_HOME/mods/chat/config.json
reg() { jq -r "$1" "$HERDR_APP_HOME/data/herdr-chat/chats/$(app dbg 'd["chat"]').json"; }
live() { app hc get "$1" --json | jq -e '.state == "live"' >/dev/null 2>&1; }
idle='[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]'
case ${1:?setup, play, check or crop} in
  setup)
    echo '{"prompts": [{"match": "report", "steps": [{"assistant": {"text": "The report arrived."}}]}, {"match": ".", "steps": [{"assistant": {"text": "The helper is waiting for work."}}]}]}' >"$SCEN"
    app chat scene-restart restart >/dev/null
    until_ "$idle" 200
    app do chat.focus >/dev/null; sleep 0.3
    app type "start a helper"; app key Return
    until_ '[ "$(app dbg "len(d[\"blocks\"])")" = 1 ]' 100
    until_ "$idle" 100
    reg .terminal >/tmp/host; reg .pid >/tmp/pid; reg .token >/tmp/token
    app hc run --bg --json --no-notify --parent "$(cat /tmp/host)" --name helper -- sleep 900 | jq -r .address >/tmp/helper
    live "$(cat /tmp/helper)"
    jq ".build = \"newinstall00\" | .installedAt = $(date +%s%3N)" "$CFG" >/tmp/cfg && cat /tmp/cfg >"$CFG"
    printf '\n// installed\n' >>"$HERDR_APP_HOME/mods/chat/main.js" # an install reloads the mods
    until_ '[ "$(app dbg "d[\"update\"][\"canRestart\"]")" = true ]' 200
    app do chat.focus >/dev/null; sleep 0.5
    ;;
  play)
    sleep 0.5; app type "/reload"; sleep 0.4; app key Escape; app key Return
    until_ '[ "$(reg .token)" != "$(cat /tmp/token)" ] && [ "$(reg .port)" != null ]' 150 || true
    until_ "$idle" 100 || true
    sleep 1; app shot /home/box/out/restarted.png >/dev/null
    app hc send "$(reg .terminal)" "report from the helper" >/dev/null || true
    until_ '[ "$(app dbg "len(d[\"blocks\"])")" = 2 ]' 80 || true
    sleep 1; app shot /home/box/out/report.png >/dev/null
    ;;
  check)
    fail() { echo "FAIL $*"; exit 1; }
    [ "$(reg .token)" != "$(cat /tmp/token)" ] || fail "the chat did not restart: it waits for the resting sub-agent"
    live "$(cat /tmp/helper)" || fail "the sub-agent ended with the restart"
    [ "$(reg .terminal)" = "$(cat /tmp/host)" ] && [ "$(reg .pid)" = "$(cat /tmp/pid)" ] || fail "the chat moved to another terminal"
    [ "$(app dbg 'd["update"]["canRestart"]')" = false ] || fail "the chat still asks for the update"
    [ "$(app dbg 'len(d["blocks"])')" = 2 ] || fail "the conversation or the helper's report is missing"
    echo "ok: restarted in place; the sub-agent lives, its report arrived"
    ;;
  crop) ;;
esac
