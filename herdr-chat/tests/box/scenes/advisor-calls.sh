#!/usr/bin/env bash
# Scene: Claude asks its advisor three times: answered (encrypted), refused by an error, and never answered.
# Only the error is a failure. The same when the chat's host starts again and reads the session.
#   tests/box/box scene <item> tests/box/scenes/advisor-calls.sh --run after --seconds 60
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
OUT=/home/box/out
idle='[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]'
chat=$(cat /home/box/live/chat 2>/dev/null || true)
reg=$HERDR_APP_HOME/data/herdr-chat/chats/$chat.json
states() { app dbg '" ".join("no-result" if i.get("noResult") else i["status"] for i in d["items"] if i["kind"] == "tool")'; }
case ${1:?setup, play, check or crop} in
  setup)
    jq -n '{turns: [{match: "ask", steps: [
      {server: {name: "advisor", result: {type: "advisor_redacted_result", encrypted_content: "MADE-UP-CIPHERTEXT"}}}, {text: "The advisor agrees."},
      {server: {name: "advisor", result: {type: "advisor_tool_result_error", error_code: "overloaded"}}}, {text: "It was busy the second time."},
      {server: {name: "advisor"}}, {text: "And silent the third."}
    ]}]}' >"$REPO/tests/e2e/claude/scene-advisor.json"
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" openc scene-advisor claude >/dev/null
    until_ "$idle" 200; app do chat.focus >/dev/null; sleep 0.3
    ;;
  play)
    app type "ask the advisor"; app key Return
    until_ '[ "$(app dbg "len(d[\"blocks\"])")" = 3 ]' 150 || true
    until_ "$idle" 100 || true
    sleep 1; app shot "$OUT/live.png" >/dev/null; states >/tmp/live
    old=$(jq .pid "$reg"); kill "$old"
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = stopped ]' 150 || true
    sleep 0.5; app click 982 141 # the banner's Restart
    until_ 'new=$(jq ".pid // 0" "$reg"); [ "$new" != 0 ] && [ "$new" != "$old" ] && kill -0 "$new" 2>/dev/null' 150
    until_ "$idle" 150
    sleep 1; app shot "$OUT/reopened.png" >/dev/null; states >/tmp/reopened
    ;;
  check)
    for w in live reopened; do
      [ "$(cat /tmp/$w)" = "done error no-result" ] || { echo "FAIL $w: the calls show as '$(cat /tmp/$w)', not 'done error no-result'"; exit 1; }
    done
    echo "ok: answered = done, refused = failed, unanswered = no result; the same reopened"
    ;;
  crop) ;;
esac
