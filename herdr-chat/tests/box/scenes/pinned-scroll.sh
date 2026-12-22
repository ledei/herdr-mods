#!/usr/bin/env bash
# Scene: the Pinned card holds more lines than it shows. The person turns the wheel over the poster
# without editing it: the later lines come into view. Same for the Messages tab. A click still edits.
#   tests/box/box scene <item> tests/box/scenes/pinned-scroll.sh --run after
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
OUT=/home/box/out
op() { "$REPO/bin/herdr-chat-host" op --chat "$(app dbg 'd["chat"]')" --state-dir "$HERDR_APP_HOME/data/herdr-chat" "$@" >/dev/null; }
# The list's first lines: not its scroll bar, nor the tooltip at the pointer.
list() { app shot "$OUT/$1.png" >/dev/null; convert "$OUT/$1.png" -crop 270x110+945+250 +repage -format '%#' info:; }
case ${1:?setup, play, check or crop} in
  setup)
    app chat tools pins >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]'
    # One turn first: an empty chat puts the Pinned tab lower.
    app do chat.focus >/dev/null; sleep 0.3
    app type "look around"; app key Return
    until_ '[ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "len(d[\"items\"])")" -gt 3 ]'
    op pin_poster "$(jq -n '{rev: 0, text: ("## Goal\n" + ([range(1; 61) | "- [ ] step number \(.) of the plan"] | join("\n")))}')"
    for i in $(seq 8); do op pin_message "$(jq -n --arg t "note number $i" '{text: $t}')"; done
    sleep 1
    app click 1256 295 # the Pinned tab
    sleep 0.8
    ;;
  play)
    app move 900 600 1050 400
    sleep 0.4; list poster-top >/tmp/poster-top
    app scroll 1050 400 -5
    sleep 0.6; list poster-down >/tmp/poster-down
    app click 1165 210 # the Messages tab
    sleep 0.6; app move 1165 210 1050 400; sleep 0.3; list messages-top >/tmp/messages-top
    app scroll 1050 400 -5
    sleep 0.6; list messages-down >/tmp/messages-down
    app click 1013 210; sleep 0.4
    ;;
  check)
    cmp -s /tmp/poster-down /tmp/messages-top && { echo "FAIL the Pinned card never opened"; exit 1; }
    cmp -s /tmp/poster-top /tmp/poster-down && { echo "FAIL the poster stays on its first lines when the wheel turns over it"; exit 1; }
    cmp -s /tmp/messages-top /tmp/messages-down && { echo "FAIL the pinned messages stay on the first ones when the wheel turns over them"; exit 1; }
    app move 1050 400 900 650; sleep 0.8; list reading >/tmp/reading
    app click 1050 400; app move 1050 400 900 650; sleep 0.8; list editing >/tmp/editing
    cmp -s /tmp/reading /tmp/editing && { echo "FAIL a click on the poster no longer opens its editor"; exit 1; }
    echo "ok: the poster and the messages scroll, and a click edits it"
    ;;
  crop) ;;
esac
