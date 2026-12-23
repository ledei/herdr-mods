#!/usr/bin/env bash
# Scene: the Pinned card over a long chat. The wheel on any part of the card or its tab scrolls the card,
# never the chat under it, and a press on the card doesn't open the chat's row under it. A press on text
# leaves it readable: it can be marked, and the copy holds only the card's text; a drag from the chat takes
# none of it, and either side can be marked right after the other. A press on a box checks it. The Edit
# button opens the editor.
#   tests/box/box scene <item> tests/box/scenes/pinned-scroll.sh --run after --seconds 500
# On the person's app: `box build --app 0.1.21`, then `box up <item> <worktree> --image herdr-chat-box:app0.1.21-core0.1.21`.
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
OUT=/home/box/out
SEEN=/tmp/pinned-seen # what `play` saw, for `check`
op() { "$REPO/bin/herdr-chat-host" op --chat "$CHAT" --state-dir "$HERDR_APP_HOME/data/herdr-chat" "$@" >/dev/null; }
poster() { jq -r .poster "$HERDR_APP_HOME/data/herdr-chat/pins/$(cat /tmp/pinned-chat).json"; }
crop() { app shot "$OUT/$1.png" >/dev/null; convert "$OUT/$1.png" -crop "$2" +repage -format '%#' info:; }
away() { app move 600 400 600 700 >/dev/null; sleep 0.5; }
chat() { away; crop chat 480x440+290+130; } # left of the card and its tab
list() { away; crop "list-$1" 270x110+945+300; } # the card's lines, without its scroll bar
# The chat half-way, where the wheel can take it both ways.
mid() { app scroll 600 400 -80 >/dev/null; sleep 0.4; app scroll 600 400 4 >/dev/null; sleep 0.6; }
wheel() { # name x y notches: did the chat move under the card?
  mid; local before; before=$(chat)
  app move 600 700 "$2" "$3" >/dev/null; sleep 0.4; app scroll "$2" "$3" "$4" >/dev/null; sleep 0.6
  [ "$before" = "$(chat)" ] || echo "the wheel over the $1 scrolls the chat under it" >>"$SEEN/fail"
}
# What a drag then copies, on one line. The pointer arrives before it presses, as a hand does.
drag() { app clip set NOTHING >/dev/null; app move "$1" "$2" "$1" "$2" >/dev/null; sleep 1.5; app drag "$@" >/dev/null; sleep 0.5; app key c Control_L >/dev/null; sleep 0.5; app clip get | tr '\n' ' '; }
case ${1:?setup, play, check or crop} in
  setup)
    app chat tools pins >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]'
    # A chat long enough to scroll.
    app do chat.focus >/dev/null; sleep 0.3
    for i in 1 2 3 4 5; do app type "look around $i"; app key Return; sleep 4; done
    until_ '[ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "len(d[\"items\"])")" -gt 12 ]'
    until_ 'CHAT=$(app dbg "d[\"chat\"]"); [ -n "$CHAT" ]' # (the dump can read empty while it is written)
    echo "$CHAT" >/tmp/pinned-chat
    op pin_poster "$(jq -n '{rev: 0, text: ("## Goal\n" + ([range(1; 61) | "- [ ] step number \(.) of the plan"] | join("\n")))}')"
    for i in $(seq 8); do op pin_message "$(jq -n --arg t "note number $i" '{text: $t}')"; done
    sleep 1
    mid
    app click 1256 295 # the Pinned tab
    sleep 0.8
    ;;
  play)
    rm -rf "$SEEN"; mkdir -p "$SEEN"; : >"$SEEN/fail"
    # Heights of a line of the chat's text, its failed tool row and the card's footer: Herdr 0.1.21 draws
    # them 28 px lower than 0.1.16, the box's own.
    case $(herdr-app --version) in *" 0.1.16") text=355 row=319 foot=501 ;; *) text=383 row=347 foot=529 ;; esac
    # The check below means something only if this wheel moves the chat where no card is.
    mid; before=$(chat); app scroll 600 400 -3 >/dev/null; sleep 0.6
    [ "$before" != "$(chat)" ] || echo "the chat can't scroll here, so nothing is proven" >>"$SEEN/fail"

    top=$(list top)
    wheel "header" 1090 150 -3
    wheel "segments" 1090 210 3
    wheel "poster" 1090 380 -5
    [ "$top" != "$(list down)" ] || echo "the poster stays on its first lines when the wheel turns over it" >>"$SEEN/fail"
    for _ in 1 2 3; do app scroll 1090 380 -80 >/dev/null; done; sleep 0.4
    wheel "poster at its end" 1090 380 -3
    for _ in 1 2 3; do app scroll 1090 380 80 >/dev/null; done; sleep 0.4
    wheel "poster at its top" 1090 380 3
    wheel "footer" 1090 $foot -3
    wheel "tab" 905 250 3

    # A press on the card's own padding, where one of the chat's tool rows runs under it.
    mid; before=$(chat); app click 928 $row >/dev/null; sleep 1
    [ "$before" = "$(chat)" ] || echo "a press on the card opens the chat's row under it" >>"$SEEN/fail"

    mid; before=$(list reading); app click 1100 372 >/dev/null; sleep 0.8
    [ "$before" = "$(list pressed)" ] || echo "a press on the poster's text opens the editor" >>"$SEEN/fail"

    echo "$(drag 975 357 1100 432)" >"$SEEN/card-drag"
    app shot "$OUT/marked.png" >/dev/null
    echo "$(drag 400 $text 700 $((text + 34)))" >"$SEEN/chat-drag" # right after: no press in between
    echo "$(drag 975 357 1100 432)" >"$SEEN/card-again"
    echo "$(drag 400 $text 1100 432)" >"$SEEN/chat-into-card"
    app key Escape >/dev/null; sleep 0.8
    echo "$(drag 400 $text 700 $text)" >"$SEEN/chat-after"

    app click 1256 295 >/dev/null; sleep 0.8 # open again (Esc closed it)
    app click 954 347 >/dev/null; sleep 1.2
    app shot "$OUT/checked.png" >/dev/null
    poster >"$SEEN/after-box"

    app click 1218 $foot >/dev/null; sleep 0.8 # Edit
    app type "EDITED"; sleep 1.2
    app shot "$OUT/editing.png" >/dev/null
    poster >"$SEEN/after-edit"

    app click 1165 210 >/dev/null; sleep 0.6 # the Messages tab
    messages=$(list messages)
    wheel "pinned messages" 1090 380 -5
    [ "$messages" != "$(list messages-down)" ] || echo "the pinned messages stay on the first ones when the wheel turns over them" >>"$SEEN/fail"
    ;;
  check)
    for f in card-drag card-again; do
      grep -q "step number" "$SEEN/$f" || echo "$f: the card's text can't be marked and copied" >>"$SEEN/fail"
      [ -z "$(sed 's/step number [0-9]* of the p[lan]*//g' "$SEEN/$f" | tr -d ' ')" ] || echo "$f: a marking in the card copies more than the card's text" >>"$SEEN/fail"
    done
    for f in chat-drag chat-into-card chat-after; do
      grep -q "listed the files\|failed, as expected" "$SEEN/$f" || echo "$f: the chat's text can't be marked" >>"$SEEN/fail"
      grep -q "step number" "$SEEN/$f" && echo "$f: a marking from the chat copies the card's lines" >>"$SEEN/fail"
    done
    grep -q '^- \[x\] step number' "$SEEN/after-box" || echo "a press on a box doesn't check it" >>"$SEEN/fail"
    grep -q "EDITED" "$SEEN/after-edit" || echo "the Edit button doesn't open the editor" >>"$SEEN/fail"
    if [ -s "$SEEN/fail" ]; then sed 's/^/FAIL /' "$SEEN/fail"; exit 1; fi
    echo "ok: the card scrolls and keeps the mouse, its text copies, a box checks, Edit edits"
    ;;
  crop) ;;
esac
