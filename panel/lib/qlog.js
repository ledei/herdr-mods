// The one place the side panel reports ownership events (take, release, take_back, allow/deny drives) to the quest debug
// log (step 4). No-op until a sink exists: the quest logger sets globalThis.__herdrQuestLog = (event) => ... . Never throws.
export function questLog(event, sink = globalThis.__herdrQuestLog) {
  try { if (typeof sink === "function") sink(event); } catch { /* the log must never break the panel */ }
}

// data/panel/events.jsonl: the panel's ownership events for `herdr-swarm logs`. Same switch and limits as the quest
// log (quest.log): written only while the dev log is on (data/devlog/on, or HERDR_QUEST_LOG=1 in Herdr's
// environment), created 0600 (an older looser file is tightened), rotated at 5 MB to events.jsonl.1.
export const EVENTS_MAX_BYTES = 5 * 1024 * 1024;
const EVENTS_SH = [
  'f="$2/data/panel/events.jsonl"',
  '[ "$HERDR_QUEST_LOG" = 1 ] || [ -e "$2/data/devlog/on" ] || exit 0',
  "umask 077",
  'mkdir -p "$2/data/panel" || exit 1',
  `if [ -f "$f" ] && [ "$(wc -c < "$f")" -ge ${EVENTS_MAX_BYTES} ]; then mv -f "$f" "$f.1"; fi`,
  'printf "%s\\n" "$1" >> "$f" && chmod 600 "$f"',
].join("\n");
/** [file, args] for exec: append one event line. The event goes in as an argument, never into the script. */
export const eventsCommand = (appHome, event) => ["/bin/sh", ["-c", EVENTS_SH, "sh", JSON.stringify(event), appHome]];
