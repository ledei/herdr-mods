#!/bin/sh
# Installs one mod from this repository into a Herdr home. Never deletes your files.
set -eu

repo=$(cd "$(dirname "$0")" && pwd)
usage() { echo "usage: ./install.sh [--connect-agents|--no-connect] <mod> [--home DIR]   (mods: $(cd "$repo" && ls -d */mod 2>/dev/null | sed 's,/mod$,,' | tr '\n' ' ')panel chat swarm)" >&2; exit 2; }
fail() { echo "install.sh: $*" >&2; exit 1; }
sh_quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

# The quest pill floats over the chat tab block of your layouts. The panel step rebuilds "Herdr + mods" from Herdr's own
# main, so the pill is added after every panel run once quest-pill is installed.
quest_pill_layout() {
  [ -f "$home/mods/quest-pill/mod.json" ] && [ -f "$repo/quest-pill/install-layout.mjs" ] || return 0
  if command -v node >/dev/null 2>&1; then node "$repo/quest-pill/install-layout.mjs" "$home"
  else echo "Node not found: add the quest-pill floating block to your layout yourself (see quest-pill/README.md)."; fi
}

name=""
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
connect=""
enable_sessions_sidebar=no
while [ $# -gt 0 ]; do
  case "$1" in
    --home) [ $# -ge 2 ] || usage; home=$2; shift 2 ;;
    --connect-agents) connect=yes; shift ;;
    --no-connect) connect=no; shift ;;
    --enable-sessions-sidebar) enable_sessions_sidebar=yes; shift ;;
    -h|--help) usage ;;
    -*) usage ;;
    *) [ -z "$name" ] || usage; name=$1; shift ;;
  esac
done
case $name in ""|*[!a-z0-9-]*) usage ;; esac
if [ "$name" = chat ] || [ "$name" = herdr-chat ]; then
  [ -x "$repo/herdr-chat/install.sh" ] || fail "missing $repo/herdr-chat/install.sh"
  if [ "$connect" = no ]; then
    HERDR_APP_HOME="$home" exec "$repo/herdr-chat/install.sh" --no-connect
  elif [ "$connect" = yes ]; then
    HERDR_APP_HOME="$home" exec "$repo/herdr-chat/install.sh" --connect-mods
  else
    HERDR_APP_HOME="$home" exec "$repo/herdr-chat/install.sh"
  fi
fi
src="$repo/$name"
[ -d "$src/mod" ] || [ "$name" = panel ] || [ "$name" = swarm ] || fail "no mod named '$name' in $repo"

if [ -d "$src/helper" ]; then
  [ "$(uname -s)" = Darwin ] || fail "$name needs macOS."
  [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 15 ] || fail "$name needs macOS 15 or later (this is $(sw_vers -productVersion))."
  xcrun --find swift >/dev/null 2>&1 || fail "Swift not found. Install Xcode from the App Store, then run: sudo xcode-select -s /Applications/Xcode.app"
  # ios-sim shows iOS simulators (Xcode) and Android emulators (the Android SDK): one of them is enough.
  if ! xcrun simctl help >/dev/null 2>&1; then
    sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
    [ -d "$src/android" ] && [ -x "$sdk/emulator/emulator" ] || fail "xcrun simctl not found. Install Xcode (not only the Command Line Tools) and open it once."
    echo "No xcrun simctl (Xcode): only Android emulators will show. Install Xcode and open it once for iOS simulators."
  fi
  echo "Building the $name helper (the first build downloads its packages)..."
  xcrun swift build -c release --package-path "$src/helper" || fail "the helper build failed (see above)."
fi

# A Herdr build that ships this mod itself (the patched ios-sim fork) records it in installed.json:
# replacing it would swap that build's panel for the stock one, so only the helper is installed then.
shipped=no
grep -q "\"$name\": *{" "$home/installed.json" 2>/dev/null && shipped=yes
if [ $shipped = yes ]; then
  echo "Kept the mod: your Herdr ships its own $name mod (see $home/installed.json)."
elif [ -d "$src/mod" ]; then
  mkdir -p "$home/mods/$name"
  (cd "$src/mod" && find . -type f) | while read -r f; do
    if [ -e "$home/mods/$name/$f" ] && ! cmp -s "$src/mod/$f" "$home/mods/$name/$f"; then
      echo "Replaced $home/mods/$name/${f#./} (it differed from this version)."
    fi
  done
  cp -R "$src/mod/." "$home/mods/$name/"
  echo "Installed the mod: $home/mods/$name"
fi

# Extra mods that ship with this one (the browser's sign-in dialog, the side panel's mods): each goes in <home>/mods/<id>.
if [ -d "$src/mods" ] && [ $shipped = no ]; then
  for m in "$src/mods"/*/; do
    id=$(basename "$m")
    mkdir -p "$home/mods/$id"
    cp -R "$m." "$home/mods/$id/"
    echo "Installed the mod: $home/mods/$id"
  done
fi

# Helpers built by the mod's own script (no Swift package): ./install.sh browser
if [ -x "$src/install-helpers.sh" ]; then
  "$src/install-helpers.sh" "$home" || fail "the $name helpers failed to install (see above)."
fi

if [ -d "$src/helper" ]; then
  out="$src/helper/.build/release"
  mkdir -p "$home/bin"
  # The helper loads these stub frameworks from beside itself. A changed one goes in as a new folder,
  # renamed into place like the helper below: a running helper keeps the files it has open.
  for f in "$out"/*.framework; do
    [ -e "$f" ] || continue
    base=$(basename "$f") dest="$home/bin/$(basename "$f")"
    diff -rq "$f" "$dest" >/dev/null 2>&1 && continue
    rm -rf "$home/bin/.$base.new" "$home/bin/.$base.old"
    cp -R "$f" "$home/bin/.$base.new"
    if [ -e "$dest" ]; then mv "$dest" "$home/bin/.$base.old"; fi
    mv "$home/bin/.$base.new" "$dest"
  done
  # A new file, renamed into place: overwriting a running binary in place can get it killed (code signature).
  cp "$out/herdr-sim" "$home/bin/.herdr-sim.new"
  mv -f "$home/bin/.herdr-sim.new" "$home/bin/herdr-sim"
  echo "Installed the helper: $home/bin/herdr-sim"
fi

# Android emulators (ios-sim): the herdr-android CLI and the overlay's bridge, run by the Node found now (a Herdr
# started from the Dock has no shell PATH).
if [ -d "$src/android" ]; then
  node=$(command -v node || true)
  if [ -n "$node" ] && "$node" -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)'; then
    mkdir -p "$home/bin/android"
    for f in "$src/android"/*.mjs; do case $f in *.test.mjs) ;; *) cp "$f" "$home/bin/android/" ;; esac; done
    printf '#!/bin/sh\n# Installed by herdr-mods install.sh: see and drive Android emulators (--help).\nexec "%s" "$(dirname "$0")/android/herdr-android.mjs" "$@"\n' "$node" > "$home/bin/.herdr-android.new"
    chmod 755 "$home/bin/.herdr-android.new"
    mv -f "$home/bin/.herdr-android.new" "$home/bin/herdr-android"
    echo "Installed Android support: $home/bin/herdr-android (Node: $node)"
    # The agents' CLI and MCP server for both platforms; it imports ../android/emulator.mjs.
    mkdir -p "$home/bin/agent"
    cp "$src/agent/herdr-simulator.mjs" "$home/bin/agent/"
    printf '#!/bin/sh\n# Installed by herdr-mods install.sh: agents see and drive iOS simulators and Android emulators (--help).\nHERDR_APP_HOME="${HERDR_APP_HOME:-%s}" exec "%s" "$(dirname "$0")/agent/herdr-simulator.mjs" "$@"\n' "$home" "$node" > "$home/bin/.herdr-simulator.new"
    chmod 755 "$home/bin/.herdr-simulator.new"
    mv -f "$home/bin/.herdr-simulator.new" "$home/bin/herdr-simulator"
    echo "Installed the agent tools: $home/bin/herdr-simulator. To give Claude Code its MCP tools, run:"
    echo "  claude mcp add --scope user herdr-simulator -- \"$home/bin/herdr-simulator\" mcp"
  else
    echo "Skipped Android support and herdr-simulator (the agent tools): they need Node 20 or later (${node:-node not found}). iOS simulators work without it."
  fi
fi

# The side panel (panel/): its mods, each with the shared files in panel/lib (a mod can't import another's files), the
# keys (a key you use for something else is asked), and your layouts: the panel joins each one (panel/layout.mjs).
if [ "$name" = panel ]; then
  for m in "$src/mods"/*/; do cp "$src/lib/"*.js "$home/mods/$(basename "$m")/"; done
  if command -v node >/dev/null 2>&1; then
    node=$(command -v node)
    mkdir -p "$home/bin"
    if [ -f "$src/bin/herdr-panel.mjs" ]; then
      # The CLI imports ../lib (owners.js, guard.mjs, shot.mjs and what draws its picture): $home/lib beside $home/bin. The Simulator and Atelier MCP servers find
      # guard.mjs there too (../../lib from their own folders).
      mkdir -p "$home/lib"
      for f in "$src/lib/owners.js" "$src/lib/guard.mjs" "$src/lib/shot.mjs" "$src/lib/shot-draw.jxa"; do cp "$f" "$home/lib/"; done
      cp "$src/bin/herdr-panel.mjs" "$home/bin/.herdr-panel.mjs.new"
      chmod 755 "$home/bin/.herdr-panel.mjs.new"
      mv -f "$home/bin/.herdr-panel.mjs.new" "$home/bin/herdr-panel.mjs"
      printf '#!/bin/sh\n# Installed by herdr-mods install.sh: session-targeted side panel launcher (--help).\nHERDR_APP_HOME="${HERDR_APP_HOME:-%s}" exec "%s" "$(dirname "$0")/herdr-panel.mjs" "$@"\n' "$home" "$node" > "$home/bin/.herdr-panel.new"
      chmod 755 "$home/bin/.herdr-panel.new"
      mv -f "$home/bin/.herdr-panel.new" "$home/bin/herdr-panel"
      echo "Installed CLI tool: $home/bin/herdr-panel"
    fi
    # The skill that tells agents the CLI exists (same placement as the /quest skill).
    if [ -z "${HERDR_SKIP_SKILLS:-}" ] && [ "$home" = "$HOME/.config/herdr-app" ] && [ -f "$src/skill/herdr-panel/SKILL.md" ]; then
      mkdir -p "$HOME/.agents/skills/herdr-panel"
      cp "$src/skill/herdr-panel/SKILL.md" "$HOME/.agents/skills/herdr-panel/SKILL.md"
      # Each skills folder links to ~/.agents/skills with as many ../ as it is deep below $HOME (agy's is one deeper).
      for entry in ".claude/skills:../.." ".codex/skills:../.." ".gemini/config/skills:../../.."; do
        target_skills="$HOME/${entry%%:*}"; up="${entry##*:}"
        if [ -d "$target_skills" ] && [ ! -d "$target_skills/herdr-panel" -o -L "$target_skills/herdr-panel" ]; then
          ln -sfn "$up/.agents/skills/herdr-panel" "$target_skills/herdr-panel"
        fi
      done
      echo "Installed the herdr-panel skill in ~/.agents/skills/herdr-panel (and linked for Claude, Codex and Antigravity)"
    fi
    "$node" "$src/keys.mjs" "$home/keys.json" "$src/keys.json"
    if [ "$enable_sessions_sidebar" = yes ]; then
      "$node" "$src/layout.mjs" "$home" "$repo" --enable-sessions-sidebar
    else
      "$node" "$src/layout.mjs" "$home" "$repo"
    fi
  else echo "Node not found: add the keys in $src/keys.json to $home/keys.json, and the panel to your layout, yourself (see README.md)."; fi
  quest_pill_layout
  echo "Done. Restart Herdr (or reload its mods). Your mods open in your layout's side panel (see README.md, One side panel)."
  exit 0
fi

# Handoff CLI binaries and hc co-worker templates.
if [ "$name" = handoff ]; then
  mkdir -p "$home/bin"
  for f in herdr-handoff.mjs setup-agents.mjs agy-preinvocation-hook.mjs; do
    [ -f "$src/bin/$f" ] || fail "missing $src/bin/$f"
    cp "$src/bin/$f" "$home/bin/.$f.new"
    chmod 755 "$home/bin/.$f.new"
    mv -f "$home/bin/.$f.new" "$home/bin/$f"
  done
  node=$(command -v node || true)
  if [ -n "$node" ]; then
    printf '#!/bin/sh\n# Installed by herdr-mods install.sh: checkpoint & coworker launcher.\nHERDR_APP_HOME="${HERDR_APP_HOME:-%s}" exec "%s" "$(dirname "$0")/herdr-handoff.mjs" "$@"\n' "$home" "$node" > "$home/bin/.herdr-handoff.new"
  else
    printf '#!/bin/sh\n# Installed by herdr-mods install.sh: checkpoint & coworker launcher.\nHERDR_APP_HOME="${HERDR_APP_HOME:-%s}" exec "$(dirname "$0")/herdr-handoff.mjs" "$@"\n' "$home" > "$home/bin/.herdr-handoff.new"
  fi
  chmod 755 "$home/bin/.herdr-handoff.new"
  mv -f "$home/bin/.herdr-handoff.new" "$home/bin/herdr-handoff"
  echo "Installed CLI tools: $home/bin/herdr-handoff"

  core_cfg="${HERDR_CORE_CONFIG:-$HOME/.config/herdr-core}"
  tpl_dir="$core_cfg/templates"
  mkdir -p "$tpl_dir"
  for f in "$src/templates"/*.md; do
    [ -f "$f" ] || continue
    base=$(basename "$f")
    dest="$tpl_dir/$base"
    if [ ! -e "$dest" ]; then
      cp "$f" "$tpl_dir/.$base.new"
      mv -f "$tpl_dir/.$base.new" "$dest"
      echo "Installed template: $dest"
    elif ! cmp -s "$f" "$dest"; then
      echo "Kept customized template: $dest (differs from $f)"
    fi
  done
fi

# Cross-provider Swarm MCP server + CLI + /quest skill (without touching panel mods).
if [ "$name" = swarm ]; then
  node=$(command -v node || true)
  [ -n "$node" ] && "$node" -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)' ||
    fail "Node 20 or later is required to install swarm."
  mkdir -p "$home/bin/swarm/bin" "$home/bin/swarm/lib"
  rm -f "$home/bin/swarm/herdr-swarm.mjs"
  cp "$src/bin/herdr-swarm.mjs" "$home/bin/swarm/bin/herdr-swarm.mjs"
  # Every lib module ships: the CLI imports several (store, gate, designs, questlog) and a missing one kills it.
  for f in "$src/lib"/*.mjs; do
    cp "$f" "$home/bin/swarm/lib/$(basename "$f")"
  done
  # lib/diagram/ goes whole: the drawing's code, styles, pictures and the licence of the controller in it. It replaces the
  # old folder, so a file that is no longer shipped goes too.
  rm -rf "$home/bin/swarm/lib/diagram"
  cp -R "$src/lib/diagram" "$home/bin/swarm/lib/diagram"
  printf '#!/bin/sh\n# Installed by herdr-mods install.sh: cross-provider Swarm MCP + CLI.\nHERDR_APP_HOME="${HERDR_APP_HOME:-%s}" exec "%s" "$(dirname "$0")/swarm/bin/herdr-swarm.mjs" "$@"\n' "$home" "$node" > "$home/bin/.herdr-swarm.new"
  chmod 755 "$home/bin/.herdr-swarm.new"
  mv -f "$home/bin/.herdr-swarm.new" "$home/bin/herdr-swarm"
  echo "Installed swarm MCP + CLI: $home/bin/herdr-swarm (Node: $node)"

  if [ -z "${HERDR_SKIP_SKILLS:-}" ] && [ "$home" = "$HOME/.config/herdr-app" ] && [ -f "$src/skill/quest/SKILL.md" ]; then
    skill="$HOME/.agents/skills/quest"
    # Whether $skill/$1 is a place of our own: not reached through a link, which could lead to the person's own files.
    own_place() {
      p=$1
      while :; do
        if [ -L "$skill/$p" ]; then echo "Left $skill/$1 as it is: ${p##*/} is a link."; return 1; fi
        case $p in */*) p=${p%/*} ;; *) return 0 ;; esac
      done
    }
    if [ -L "$skill" ]; then
      echo "Left $skill as it is: it is a link to $(readlink "$skill"). The /quest skill was not updated."
    else
      mkdir -p "$skill"
      # .shipped lists the files this installer put here: one that is no longer in the repo goes, the person's own stay.
      ours=$(cd "$src/skill/quest" && find . -type f ! -name '.*' | sed 's|^\./||' | sort)
      if [ -f "$skill/.shipped" ] && [ ! -L "$skill/.shipped" ]; then
        while IFS= read -r f || [ -n "$f" ]; do
          case "/$f/" in //*|*/../*) continue ;; esac
          if [ -f "$src/skill/quest/$f" ]; then continue; fi
          if own_place "$f" && [ -f "$skill/$f" ]; then rm -f "$skill/$f"; fi
        done < "$skill/.shipped"
      fi
      printf '%s\n' "$ours" | while IFS= read -r f; do
        own_place "$f" || continue
        if [ -d "$skill/$f" ]; then echo "Left $skill/$f as it is: it is a folder."; continue; fi
        if [ -e "$skill/$f" ] && ! cmp -s "$src/skill/quest/$f" "$skill/$f"; then echo "Replaced $skill/$f (it differed from this version)."; fi
        mkdir -p "$(dirname "$skill/$f")"
        cp -f "$src/skill/quest/$f" "$skill/$f"
      done
      if own_place .shipped; then printf '%s\n' "$ours" > "$skill/.shipped"; fi
    fi
    for target_skills in "$HOME/.claude/skills" "$HOME/.codex/skills"; do
      if [ -d "$target_skills" ] && [ ! -d "$target_skills/quest" -o -L "$target_skills/quest" ]; then
        ln -sfn ../../.agents/skills/quest "$target_skills/quest"
      fi
      # The skill was called /team before: drop only the link this installer made.
      if [ -L "$target_skills/team" ] && [ "$(readlink "$target_skills/team")" = "../../.agents/skills/team" ]; then rm "$target_skills/team"; fi
    done
    rm -rf "$HOME/.agents/skills/team"
    [ -L "$skill" ] || echo "Installed /quest skill in ~/.agents/skills/quest (and linked for Claude/Codex)"
  fi
fi

# PRs CLI and MCP server (Node 20+ required; pinned to the Node found now since Dock-launched Herdr has no shell PATH).
if [ "$name" = prs ]; then
  node=$(command -v node || true)
  if [ -z "$node" ] || ! "$node" -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)'; then
    fail "prs needs Node 20 or later (${node:-node not found})."
  fi
  [ -f "$src/bin/herdr-prs.mjs" ] || fail "missing $src/bin/herdr-prs.mjs"
  mkdir -p "$home/bin/prs/lib"
  cp "$src/bin/herdr-prs.mjs" "$home/bin/prs/.herdr-prs.mjs.new"
  chmod 755 "$home/bin/prs/.herdr-prs.mjs.new"
  mv -f "$home/bin/prs/.herdr-prs.mjs.new" "$home/bin/prs/herdr-prs.mjs"
  for f in "$src/bin/lib"/*.mjs; do
    [ -f "$f" ] || continue
    base=$(basename "$f")
    cp "$f" "$home/bin/prs/lib/.$base.new"
    mv -f "$home/bin/prs/lib/.$base.new" "$home/bin/prs/lib/$base"
  done
  gh=$(command -v gh || true)
  extra_path="/opt/homebrew/bin:/usr/local/bin"
  if [ -n "$gh" ]; then
    gh_dir=$(dirname "$gh")
    case ":$extra_path:" in *":$gh_dir:"*) ;; *) extra_path="$gh_dir:$extra_path" ;; esac
  fi
  printf '#!/bin/sh\n# Installed by herdr-mods install.sh: GitHub PRs CLI and MCP server (--help).\nexport PATH="${PATH:+$PATH:}%s"\nHERDR_APP_HOME="${HERDR_APP_HOME:-%s}" exec "%s" "$(dirname "$0")/prs/herdr-prs.mjs" "$@"\n' "$extra_path" "$home" "$node" > "$home/bin/.herdr-prs.new"
  chmod 755 "$home/bin/.herdr-prs.new"
  mv -f "$home/bin/.herdr-prs.new" "$home/bin/herdr-prs"
  echo "Installed CLI & MCP tools: $home/bin/herdr-prs"
fi

# Sessions sidebar CLI and indexer (Node 20+ required; pinned to the Node found now since Dock-launched Herdr has no shell PATH).
if [ "$name" = sessions-sidebar ]; then
  node=$(command -v node || true)
  if [ -z "$node" ] || ! "$node" -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)'; then
    fail "sessions-sidebar needs Node 20 or later (${node:-node not found})."
  fi
  [ -f "$src/bin/herdr-sessions.mjs" ] || fail "missing $src/bin/herdr-sessions.mjs"
  mkdir -p "$home/bin/sessions-sidebar/lib"
  cp "$src/bin/herdr-sessions.mjs" "$home/bin/sessions-sidebar/.herdr-sessions.mjs.new"
  chmod 755 "$home/bin/sessions-sidebar/.herdr-sessions.mjs.new"
  mv -f "$home/bin/sessions-sidebar/.herdr-sessions.mjs.new" "$home/bin/sessions-sidebar/herdr-sessions.mjs"
  for f in "$src/bin/lib"/*.mjs; do
    [ -f "$f" ] || continue
    base=$(basename "$f")
    cp "$f" "$home/bin/sessions-sidebar/lib/.$base.new"
    mv -f "$home/bin/sessions-sidebar/lib/.$base.new" "$home/bin/sessions-sidebar/lib/$base"
  done
  git=$(command -v git || true)
  extra_path="/opt/homebrew/bin:/usr/local/bin"
  if [ -n "$git" ]; then
    git_dir=$(dirname "$git")
    case ":$extra_path:" in *":$git_dir:"*) ;; *) extra_path="$git_dir:$extra_path" ;; esac
  fi
  q_extra_path=$(sh_quote "$extra_path")
  q_home=$(sh_quote "$home")
  q_node=$(sh_quote "$node")
  printf '#!/bin/sh\n# Installed by herdr-mods install.sh: sessions sidebar CLI and indexer (--help).\nexport PATH="${PATH:+$PATH:}"%s\n[ -n "${HERDR_APP_HOME:-}" ] || HERDR_APP_HOME=%s\nexport HERDR_APP_HOME\nexec %s "$(dirname "$0")/sessions-sidebar/herdr-sessions.mjs" "$@"\n' "$q_extra_path" "$q_home" "$q_node" > "$home/bin/.herdr-sessions.new"
  chmod 755 "$home/bin/.herdr-sessions.new"
  mv -f "$home/bin/.herdr-sessions.new" "$home/bin/herdr-sessions"
  echo "Installed CLI tool: $home/bin/herdr-sessions"
fi

# Bidirectional opt-in agent MCP/hook wiring (--connect-agents or interactive TTY 'y'; --no-connect/non-TTY skips).
case "$name" in
  browser|ios-sim|atelier|handoff|prs|swarm)
    if [ -f "$repo/handoff/bin/setup-agents.mjs" ]; then
      do_connect=no
      if [ "$connect" = yes ]; then
        do_connect=yes
      elif [ -z "$connect" ] && [ -t 0 ] && [ -t 1 ]; then
        printf "Connect Claude, Codex, and Antigravity MCPs/hooks to %s? [y/N] " "$home"
        read -r ans || ans=""
        case "$ans" in y|Y|yes|YES) do_connect=yes ;; esac
      fi
      if [ "$do_connect" = yes ]; then
        node=$(command -v node || true)
        [ -n "$node" ] || fail "node is required to connect agents (--connect-agents)."
        "$node" "$repo/handoff/bin/setup-agents.mjs" install --app-home "$home" --real || fail "setup-agents failed (see above)."
      else
        echo "Skipped agent MCP/hooks setup. To connect Claude, Codex, and Antigravity manually, run:"
        echo "  node \"$repo/handoff/bin/setup-agents.mjs\" install --app-home \"$home\" --real"
      fi
    fi
    ;;
esac

echo "Done. Restart Herdr (or reload its mods), then see $name/README.md for how to open and use it."
if [ "$name" = swarm ]; then exit 0; fi
# Every mod lives in the side panel of your own layout: install or update the panel too.
if [ "$name" = sessions-sidebar ]; then
  "$repo/install.sh" panel --home "$home" --enable-sessions-sidebar
else
  "$repo/install.sh" panel --home "$home"
fi
quest_pill_layout
