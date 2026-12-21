---
name: herdr-panel
description: Open Herdr's side panel for the person you are working with. Use whenever they ask to see, open or show Atelier, the Quest panel (a swarm), the Browser, PRs, the Simulator, Files or Changes, and when your own work produced something that belongs there: a quest you just started, a design canvas, a web page, a pull request.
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
