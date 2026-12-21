---
name: herdr-panel
description: Open Herdr's side panel for the person you are working with, and drive their panel tabs during a quest. Use whenever they ask to see, open or show Atelier, the Quest panel (a swarm), the Browser, PRs, the Simulator, Files or Changes, when your own work produced something that belongs there (a quest you just started, a design canvas, a web page, a pull request), and when a quest task needs you to use a tab the person is looking at.
---

# Open a Herdr side panel

The side panel beside the chat holds Atelier, Quest, Browser, PRs, Simulator, Files and Changes. You can open any of them for the person you are working with:

```sh
~/.config/herdr-app/bin/herdr-panel open <panel> [--canvas PATH] [--url URL] [--new]
```

| Panel | Name to pass | Extra |
|---|---|---|
| Quest (swarm) | `quest` (or `swarm`) | |
| Atelier (designs) | `atelier` | `--canvas <canvas folder>` opens that canvas |
| Browser | `browser` | `--url https://...` opens that page |
| Pull requests | `prs` (or `pr`) | |
| Simulator | `simulator` (or `sim`) | |
| Files, Changes | `files`, `changes` | |

- It targets the space of this chat (`$HC_TERMINAL_ID`, set for every Herdr terminal), and never the tab the person happens to be looking at. Pass `--terminal t12` to target another chat's space.
- It answers `{"ok":true,...}` at once; Herdr shows the panel within a few seconds. It does nothing when the panel is not in the person's layout.
- `--new` opens another Atelier or Browser tab instead of reusing the open one.
- `herdr-app status` and `herdr-app shot` show what is on screen when you need to confirm.

Open the panel without being asked when you start a quest (`/quest` does it for you), create or change a design canvas, or open a page for the person to look at. Do not open panels for your own checks: use the Browser and Atelier tools for that.

## Drive the person's tab during a quest

In a quest you may use the tab the person is looking at (default: allowed). It is always visible and always reversible:

```sh
~/.config/herdr-app/bin/herdr-panel take browser --why "checking the export page"   # or atelier, simulator
~/.config/herdr-app/bin/herdr-panel release browser:1                              # when you are done
~/.config/herdr-app/bin/herdr-panel list                                           # who uses which tab in this quest, as JSON
```

- A banner in the person's panel names you with a **Take back** button. Take back ends your drive at once. You then work in your **own** tab (`herdr-panel open browser --new`) and drive none of the person's tabs (browser, Atelier or Simulator) again this quest unless the person allows it from Quest Tabs.
- `take` is refused with a reason when the person turned agent drives off for the quest, took a tab back from you, or the panel's ownership map is missing. Do not retry: use your own tab.
- Reviewers and verifiers may drive the Simulator. The Atelier tools refuse them: they read the approved designs in the Plan tab (the frozen snapshots).
- The Simulator tools refuse a drive the map does not allow, with the same reasons, and file the take for you on your first action. `herdr-panel open browser --url` and `open atelier --canvas` act on the person's tab, so they count as a take too: when it is not allowed, or you are not in a quest, they open a tab of your own instead (the same one again while it is open) and the person's tab keeps its page.
- After `take browser`, the herdr-browser tools without a `tab` id (navigate, click, type, read_page, screenshot, ...) act on the person's tab; your name shows on their page as a cursor while you act. A `tab` id from browser_tabs is still one of yours; console and network read only yours. After Take back your next browser call is refused once ("Your drive ... ended"): read the page again in your own tab and carry on there.
- Opening a panel never moves focus while the person types: it is held until they stop.
