// The agent the canvas context goes to: the picker over agents(). From herdr-figcraft-atelier (T5).
// Nothing is sent from here: the picked agent's address goes into view-state targetSession, and atelier-hook gives that
// terminal the view context (selection, new comments, the tray's items as `attached`) with the user's next prompt.
// `setup(app)` adds:
//   app.agent.list()            every agent terminal in the shown space: [{key (its address), name, address, status}]
//   app.agent.target()          the one the person picked (settings.json), else the focused one, else the first; null when none
//   app.agent.pick(key, cx)     picks and saves
import { agents, spaces, panes, focused, shared, checking } from "herdr";
import { readSettings, updateSettings } from "./settings.js";

export function setup(app) {
  const space = () => spaces().find((s) => s.active) ?? null;
  const saved = { key: null }; // an address; a program key saved before ("claude") matches none and falls back
  if (!checking()) readSettings().then((s) => { saved.key = s.agent ?? null; }).catch(() => {});

  const list = () => {
    const sp = space();
    if (!sp) return [];
    const all = agents().filter((a) => a.space === sp.id);
    const spaceTabs = new Set((sp.tabs ?? []).map((t) => t.id));
    const tabById = new Map((sp.tabs ?? []).map((t) => [t.id, t]));
    const allPanes = panes();
    const f = focused();
    const chatPanes = shared("herdr-chat.panes");

    const entries = [];
    const claimed = new Set();

    if (chatPanes && typeof chatPanes === "object") {
      for (const [paneId, cp] of Object.entries(chatPanes)) {
        if (!cp || typeof cp !== "object") continue;
        const paneInfo = allPanes.find((p) => p.pane === paneId);
        if (!paneInfo || !spaceTabs.has(paneInfo.tab)) continue;
        const host = cp.terminal ? all.find((a) => a.address === cp.terminal) : null;
        if (host) claimed.add(host.address);
        const key = cp.terminal || `chat:${paneId}`;
        entries.push({
          key,
          baseName: cp.name || host?.program?.name || cp.provider || "Chat",
          tabName: tabById.get(paneInfo.tab)?.name || host?.tab_name || "",
          address: key,
          status: host?.status ?? "idle",
          focused: Boolean(paneInfo.focused || f?.pane === paneId || host?.focused),
          isChat: true,
          pane: paneId,
          chat: cp.chat ?? null,
          terminal: cp.terminal ?? null,
          progKey: cp.provider || host?.program?.key || "chat",
        });
      }
    }

    for (const a of all) {
      if (claimed.has(a.address)) continue;
      entries.push({
        key: a.address,
        baseName: a.program.name,
        tabName: a.tab_name || "",
        address: a.address,
        status: a.status,
        focused: !!a.focused,
        isChat: false,
        progKey: a.program.key,
      });
    }

    const twice = new Set(entries.filter((a, i) => entries.findIndex((b) => b.progKey === a.progKey) !== i).map((a) => a.progKey));
    return entries.map(({ baseName, tabName, progKey, ...rest }) => ({
      ...rest,
      name: twice.has(progKey) ? `${baseName} · ${tabName || rest.address}` : baseName,
    }));
  };
  const target = () => {
    const all = list();
    return (
      all.find((a) => a.key === saved.key || (a.pane && `chat:${a.pane}` === saved.key)) ??
      all.find((a) => a.focused) ??
      all[0] ??
      null
    );
  };
  const pick = async (key, cx) => {
    saved.key = key;
    await updateSettings({ agent: key });
    cx?.notify();
  };
  app.agent = { list, target, pick };
}
