#!/usr/bin/env bash
# Scene: Claude sends the person a picture and a text file (its SendUserFile tool). The picture is drawn in the
# conversation, with the caption above it and a link to the other file below.
#   tests/box/box scene <item> tests/box/scenes/claude-sent-files.sh --run after
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-150}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
idle='[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]'
case ${1:?setup, play, check or crop} in
  setup)
    convert -size 900x420 gradient:'#2a6f97-#e76f51' -font /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf -gravity center -pointsize 60 -fill white -annotate 0 'Your Herdr' "$PROJ/shot.png"
    echo hello >"$PROJ/notes.txt"
    jq -n --arg p "$PROJ/shot.png" --arg n "$PROJ/notes.txt" '{turns: [{match: "show", steps: [
      {tool: "SendUserFile", ask: false, input: {files: [$p, $n], caption: "Your Herdr right now"}, result: {content: "2 files delivered to user.",
        tool_use_result: {caption: "Your Herdr right now", attachments: [{path: $p, isImage: true}, {path: $n, isImage: false}]}}},
      {text: "That is how it looks."}]}]}' >"$REPO/tests/e2e/claude/scene-sent.json"
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" openc scene-sent claude >/dev/null
    until_ "$idle" 200
    app do chat.focus >/dev/null; sleep 0.5
    ;;
  play)
    app type "show me"; app key Return
    until_ 'app dbg "[b[\"types\"] for b in d[\"blocks\"]]" | grep -q markdown' || true
    until_ "$idle" || true
    sleep 1.2; app shot /home/box/out/sent.png >/dev/null
    ;;
  check)
    types=$(app dbg '" | ".join(b["types"] if isinstance(b["types"], str) else " ".join(b["types"]) for b in d["blocks"])')
    [[ "$types" == "markdown image markdown | "* ]] || { echo "FAIL the picture Claude sent isn't in the conversation: its replies are '$types'"; exit 1; }
    echo "ok: $types"
    ;;
  crop) ;;
esac
