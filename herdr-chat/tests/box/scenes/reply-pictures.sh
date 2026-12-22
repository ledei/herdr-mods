#!/usr/bin/env bash
# Scene: an answer names pictures on this computer, one that's missing and one on the web. The pictures show
# where they were written, the missing one as its name and why, the web one as a link that nothing loads.
# A click enlarges one. The file then goes and the chat's host starts again: the picture is still there.
#   tests/box/box scene <item> tests/box/scenes/reply-pictures.sh --run after --seconds 90
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
OUT=/home/box/out
SCEN=$REPO/tests/fake-pi/scenarios/scene-pictures.json # written by setup, in the box's copy
WEB=/tmp/reply-pictures-web
blocks() { app dbg '" ".join(d["blocks"][-1]["types"]) if d["blocks"] else ""'; }
idle='[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]'
case ${1:?setup, play, check or crop} in
  setup)
    mkdir -p "$PROJ/my shots" "$WEB"
    convert -size 900x420 gradient:'#2a6f97-#e76f51' -font /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf -gravity center -pointsize 60 -fill white -annotate 0 'The rooms' "$PROJ/my shots/rooms.png"
    convert -size 300x560 gradient:'#264653-#2a9d8f' -font /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf -gravity center -pointsize 40 -fill white -annotate 0 'Phone' "$PROJ/my shots/phone.jpg"
    cp "$PROJ/my shots/rooms.png" "$WEB/logo.png"
    (cd "$WEB" && python3 -u -m http.server 8099 >"$WEB/log" 2>&1 &)
    jq -n --arg abs "$PROJ/my shots/rooms.png" '{prompts: [
      {match: "one", steps: [{assistant: {text: "Here is the office:\n\n![The rooms](\($abs))\n\nTell me what you think.", chunk: 6, every: 60}}]},
      {match: "several", steps: [{assistant: {text: "Two pictures:\n\n![The rooms, wide](my shots/rooms.png)\n\n![On a phone](my shots/phone.jpg)\n\nOne that is gone: ![Old plan](my shots/old plan.png)\n\nOne on the web: ![The logo](http://127.0.0.1:8099/logo.png)\n\nWritten in code it stays text: `![The rooms](rooms.png)`\n\nAs HTML: <img src=\"http://127.0.0.1:8099/html.png\"> and by name: ![Named][logo]\n\n[logo]: http://127.0.0.1:8099/named.png", chunk: 12, every: 40}}]}
    ]}' >"$SCEN"
    app chat scene-pictures pictures >/dev/null
    until_ "$idle" 200
    app do chat.focus >/dev/null; sleep 0.3
    app move 900 400 900 400
    ;;
  play)
    app type "show one"; app key Return
    until_ '[ "$(app dbg "len(d[\"blocks\"])")" = 1 ]' 100 || true
    until_ "$idle" 100 || true
    sleep 1; app shot "$OUT/one.png" >/dev/null; blocks >/tmp/one
    app click 700 400; sleep 1; app shot "$OUT/enlarged.png" >/dev/null
    app dbg 'd["enlarged"]' >/tmp/enlarged
    app key Escape; sleep 0.5
    app do chat.focus >/dev/null; sleep 0.3
    app type "show several"; app key Return
    until_ '[ "$(app dbg "len(d[\"blocks\"])")" = 2 ]' 100 || true
    until_ "$idle" 100 || true
    sleep 1; app shot "$OUT/several-end.png" >/dev/null; blocks >/tmp/several
    app scroll 760 400 5; sleep 0.8; app shot "$OUT/several.png" >/dev/null
    # Reopened: the originals are gone, and a new host reads the session.
    rm -r "$PROJ/my shots"
    reg=$HERDR_APP_HOME/data/herdr-chat/chats/$(app dbg 'd["chat"]').json
    old=$(jq .pid "$reg"); kill "$old"
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = stopped ]' 150 || true
    sleep 0.5; app shot "$OUT/stopped.png" >/dev/null
    app click 982 141 # the banner's Restart
    until_ 'new=$(jq ".pid // 0" "$reg"); [ "$new" != 0 ] && [ "$new" != "$old" ] && kill -0 "$new" 2>/dev/null' 150 && echo "$new" >/tmp/newpid || rm -f /tmp/newpid
    until_ "$idle" 150 && touch /tmp/reconnected || rm -f /tmp/reconnected
    sleep 2; app shot "$OUT/reopened-end.png" >/dev/null; blocks >/tmp/reopened
    app scroll 760 400 5; sleep 0.8; app shot "$OUT/reopened.png" >/dev/null
    ;;
  check)
    fail() { echo "FAIL $*"; exit 1; }
    [ "$(cat /tmp/one)" = "markdown image markdown" ] || fail "the answer's picture doesn't show: its parts are '$(cat /tmp/one)'"
    grep -q "/pictures/" /tmp/enlarged || fail "a click on the picture doesn't enlarge it"
    want="markdown image image markdown image! markdown"
    [ "$(cat /tmp/several)" = "$want" ] || fail "several pictures: '$(cat /tmp/several)', not '$want'"
    [ -s /tmp/newpid ] && [ -e /tmp/reconnected ] || fail "the chat's host never started again"
    [ "$(cat /tmp/reopened)" = "$want" ] || fail "reopened with the files gone: '$(cat /tmp/reopened)', not '$want'"
    ! grep -q GET "$WEB/log" || fail "the web picture was loaded: $(cat "$WEB/log")"
    echo "ok: pictures show, enlarge and outlive their files; nothing was loaded from the web"
    ;;
  crop) ;;
esac
