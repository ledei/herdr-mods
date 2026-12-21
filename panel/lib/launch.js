// A key's launcher (keys.json "mod.open:panel-<id>", and the command palette): opened as an overlay, it shows or hides
// that panel (or, for panel-toggle, the panel) with Atelier's widths in the same batch, then closes itself. mod.open
// toggles, so it must always close, or the next press would only close it. install.sh copies this file into each panel mod.
import { View, div } from "gpui-kit";
import { layout, run, notify, closeOverlay, props, checking, shared } from "herdr";
import { toggle } from "./state.js";
import { withSizes } from "./sizes.js";
import { devlog } from "./devlog.js";

export const launcher = (id, label) => class extends View {
  init() {
    if (checking()) return;
    const log = devlog(`panel-${id}`);
    log("toggle");
    void log.flush(true);
    const tree = layout(), cmds = toggle(tree, id);
    if (cmds) for (const [name, args] of withSizes(tree, cmds, shared("panel.sizes") ?? {}).cmds) run(name, args);
    else notify({ title: `${label}: not in this layout`, body: "Run herdr-mods' ./install.sh again to add the side panel to your layout.", level: "warning" });
    if (props()?.overlay) closeOverlay(props().overlay);
  }
  render() { return div(); }
};
