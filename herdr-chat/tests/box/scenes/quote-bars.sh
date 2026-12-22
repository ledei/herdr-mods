#!/usr/bin/env bash
# Scene: quotes (`> `) in the prompt box have a bar beside them. Two quotes and a few lines fit: a bar each.
# More lines than it shows: it scrolls to the last one, the first quote is out of view, and the only bar
# left is the other quote's, on its own row.
#   tests/box/box scene <item> tests/box/scenes/quote-bars.sh --run after
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
OUT=/home/box/out
line() { app type "$1"; app key Return Shift_L; sleep 0.1; }
# The middle of each unbroken run of ink at least `tall` px high, column by column: file, x, y, width, height, tall.
runs() {
  convert "$1" -crop "$4x$5+$2+$3" +repage -colorspace Gray -threshold 40% txt:- |
    awk -F'[,: ]' -v y0="$3" -v h="$5" -v tall="$6" '/#FFFFFF|gray\(255\)|white/ {on[$1","$2]=1; if ($1>w) w=$1}
      END {for (x=0;x<=w;x++) {n=0; for (y=0;y<=h;y++) if (on[x","y]) n++; else {if (n>=tall) print int(y-n/2)+y0; n=0}}}' | sort -nu
}
# Rows a few px apart are one line's.
lines() { awk '{if (!NR || $1>last+8) printf "%s%d", (last ? " " : ""), $1; last=$1}'; }
# file, y, height of the text: each quote's bar (taller than a letter) is on its text's row, and there is no other.
beside() {
  local bars quotes
  bars=$(runs "$1" 410 "$2" 23 "$3" 15 | lines); quotes=$(runs "$1" 480 "$2" 140 "$3" 4 | lines)
  echo "$(basename "$1" .png): bars at '$bars', quotes at '$quotes'"
  [ -n "$quotes" ] && awk -v b="$bars" -v q="$quotes" 'BEGIN {n=split(b,B," "); if (n!=split(q,Q," ")) exit 1; for (i=1;i<=n;i++) if ((B[i]-Q[i])^2>64) exit 1}'
}
case ${1:?setup, play, check or crop} in
  setup)
    app chat tools quotes >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]' 300
    app do chat.focus >/dev/null; sleep 0.3
    ;;
  play)
    line "> first quote"; app key Return Shift_L
    line a; line b; line c; line d
    app type "end"; sleep 0.8; app shot "$OUT/fits.png" >/dev/null
    for _ in 1 2 3; do app key BackSpace; done
    line "> the quote in the middle of it all"; app key Return Shift_L
    line e; line f; line g; app type h
    app move 700 200 700 200; sleep 0.8; app shot "$OUT/scrolled.png" >/dev/null
    ;;
  check)
    beside "$OUT/fits.png" 325 160 || { echo "FAIL short text: a bar isn't beside its quote"; exit 1; }
    beside "$OUT/scrolled.png" 295 230 || { echo "FAIL scrolled text: a bar isn't beside its quote"; exit 1; }
    echo "ok: each quote has its bar, scrolled or not"
    ;;
  crop) ;;
esac
