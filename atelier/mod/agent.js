// The agent the canvas context goes to: the picker over agents(). From herdr-figcraft-atelier (T5).
// Nothing is sent from here: the picked agent's address goes into view-state targetSession, and atelier-hook gives that
// terminal the view context (selection, new comments, the tray's items as `attached`) with the user's next prompt.
// `setup(app)` adds:
//   app.agent.list()            every agent terminal in the shown space: [{key (its address), name, address, status}]
//   app.agent.target()          the one the person picked (settings.json), else the focused one, else the first; null when none
//   app.agent.pick(key, cx)     picks and saves
import { agents, spaces, checking } from "herdr";
import { readSettings, updateSettings } from "./settings.js";

export function setup(app) {
  const spaceAgents = () => {
    const space = spaces().find((s) => s.active);
    return space ? agents().filter((a) => a.space === space.id) : [];
  };
  const saved = { key: null }; // an address; a program key saved before ("claude") matches none and falls back
  if (!checking()) readSettings().then((s) => { saved.key = s.agent ?? null; }).catch(() => {});

  const list = () => {
    const all = spaceAgents();
    const twice = new Set(all.filter((a, i) => all.findIndex((b) => b.program.key === a.program.key) !== i).map((a) => a.program.key));
    return all.map((a) => ({
      key: a.address,
      name: twice.has(a.program.key) ? `${a.program.name} · ${a.tab_name || a.address}` : a.program.name, // two Claudes: which one
      address: a.address, status: a.status, focused: !!a.focused,
    }));
  };
  const target = () => {
    const all = list();
    return all.find((a) => a.key === saved.key) ?? all.find((a) => a.focused) ?? all[0] ?? null;
  };
  const pick = async (key, cx) => {
    saved.key = key;
    await updateSettings({ agent: key });
    cx?.notify();
  };
  app.agent = { list, target, pick };
}
