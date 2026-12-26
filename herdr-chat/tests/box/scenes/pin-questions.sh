#!/usr/bin/env bash
# Scene: the pin's questions, the whole way, with the real host. The agent asks and waits, and leaves one
# more with `pin ask` (which the host takes only from a screen whose mod.json says `pin_questions`). The
# card's cross closes it in the chat only; both are then answered in the pin with one press. The agent gets
# its own answer, the other goes into the chat as one message.
#   tests/box/box scene <item> tests/box/scenes/pin-questions.sh --run after
# The clicks are measured on Herdr 0.1.21: `box up <item> <worktree> --image herdr-chat-box:app0.1.21-core0.1.21`.
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
OUT=/home/box/out
SEEN=/tmp/pin-questions-seen # what `play` saw, for `check`
op() { "$REPO/bin/herdr-chat-host" op --chat "$(cat /tmp/pin-questions-chat)" --state-dir "$HERDR_APP_HOME/data/herdr-chat" "$@"; }
questions() { jq -c "$1" "$HERDR_APP_HOME/data/herdr-chat/pins/$(cat /tmp/pin-questions-chat).json"; }
case ${1:?setup, play, check or crop} in
  setup)
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" openc e2e claude >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ]' 200
    until_ 'CHAT=$(app dbg "d[\"chat\"]"); [ -n "$CHAT" ]' # (the dump can read empty while it is written)
    echo "$CHAT" >/tmp/pin-questions-chat
    app do chat.focus >/dev/null; sleep 0.3
    app type "ask me"; app key Return
    until_ '[ "$(app dbg "(d[\"dialog\"] or {}).get(\"method\")")" = questions ]' 200
    ;;
  play)
    rm -rf "$SEEN"; mkdir -p "$SEEN"; : >"$SEEN/fail"
    op pin_ask '{"questions":[{"question":"Should the help text mention the shortcut?","options":["Yes","No"]}]}' >"$SEEN/ask" 2>&1 \
      || echo "the host refuses pin ask: $(tr '\n' ' ' <"$SEEN/ask" | head -c 200)" >>"$SEEN/fail"
    sleep 5 # the toast that the agent needs you goes away
    app do chat.click:dialog:cancel >/dev/null; sleep 1.5
    questions '[.questions[] | select(.asked == "wait") | [.state, .closed]]' >"$SEEN/after-cross"
    app do chat.shortcut:pins >/dev/null; sleep 1.5
    app shot "$OUT/open.png" >/dev/null
    app click 961 396 >/dev/null; sleep 0.6 # Postgres
    app scroll 1080 420 -5 >/dev/null; sleep 0.8
    app click 961 268 >/dev/null; sleep 0.6 # Unit tests, the second question asked at once
    app scroll 1080 420 -40 >/dev/null; sleep 0.8
    app click 1050 488 >/dev/null; sleep 0.5 # "Other…" of the one left
    app type "Only on a Mac"; sleep 0.8
    app shot "$OUT/filled.png" >/dev/null
    app click 1088 573 >/dev/null; sleep 4 # Send
    app shot "$OUT/sent.png" >/dev/null
    ;;
  check)
    grep -q '^\[\["waiting",true\]\]$' "$SEEN/after-cross" || echo "after the card's cross the agent's question is $(cat "$SEEN/after-cross")" >>"$SEEN/fail"
    got=$(questions '[.questions[] | select(.asked == "wait") | [.state, .delivery, .answer.answers]]')
    [ "$got" = '[["answered","delivered",{"q0":"Postgres","q1":["Unit tests"]}]]' ] || echo "the waiting agent's question is $got" >>"$SEEN/fail"
    got=$(questions '[.questions[] | select(.asked == "pin") | [.state, .answer.answers]]')
    [ "$got" = '[["answered",{"q0":"Only on a Mac"}]]' ] || echo "the one left is $got" >>"$SEEN/fail"
    got=$(app dbg 'sum(i.get("text","").count("Only on a Mac") for i in d["items"] if i.get("kind") == "user")')
    [ "$got" = 1 ] || echo "the left one's answer stands $got times in the chat" >>"$SEEN/fail"
    if [ -s "$SEEN/fail" ]; then sed 's/^/FAIL /' "$SEEN/fail"; exit 1; fi
    echo "ok: the cross never says no, one press sends both, each to its place, once"
    ;;
  crop) ;;
esac
