// The one place the side panel reports ownership events (take, release, take_back, allow/deny drives) to the quest debug
// log (step 4). No-op until a sink exists: the quest logger sets globalThis.__herdrQuestLog = (event) => ... . Never throws.
export function questLog(event, sink = globalThis.__herdrQuestLog) {
  try { if (typeof sink === "function") sink(event); } catch { /* the log must never break the panel */ }
}
