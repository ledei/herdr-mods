---
name: herdr-panel
description: Open Herdr's side panel for the person you are working with, and drive their panel tabs during a quest. Use whenever they ask to see, open or show Atelier, the Quest panel (a swarm), the Browser, PRs, the Simulator, Files or Changes, when your own work produced something that belongs there (a quest you just started, a design canvas, a web page, a pull request), when a quest task needs you to use a tab the person is looking at, when a browser, simulator or Atelier tool answers "Paused", when you need a picture of the panel as the person sees it, when the panel should be wider or narrower (a phone width, half and half, a number), and when you want to draw on it to point something out.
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
- `herdr-app status` says what is open; `herdr-panel shot` (below) shows it, page included.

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

## Set the panel's width

```sh
~/.config/herdr-app/bin/herdr-panel size          # the width now, and the saved one
~/.config/herdr-app/bin/herdr-panel size phone    # 390; or half, or a number: always the panel's width, in points
~/.config/herdr-app/bin/herdr-panel size back     # the person's own width again
```

Use it when what you show needs another width: a page at phone width, a wide board. **Run `size back` when you are done.** Until then your width stays for every chat, also in another layout.

- The panel keeps at least 280 and the chat 360. The answer's `width` is what is drawn; a `note` says when that is not what you asked for. With Atelier shown the chat's width changes and Atelier takes the rest.
- It is refused, with the reason, when the person does not have your chat open, when the panel is hidden, and when you have no tab of your own (a helper, a worker in a quest): ask the agent whose tab it is. In a quest also after Take back, with agent drives off and during a pause. Do not retry: carry on at the width there is.
- The person can always drag the edge, and that width is then their own. A request of yours that still waits or is on its way is then dropped, and outside a quest you are refused after that, also when you ran `size back` before. Add `--asked` only when the person has asked you for a width since; it lifts this refusal and no other.
- It waits up to 10 seconds while the person types in a chat, `size back` too. Typing in a plain terminal cannot be seen from here, so do not change the width while the person works in one.
- `size back` works from any chat, also after a restart or a drag (then there is nothing to put back). It corrects the layout on screen at once, and another layout that got your width when that one is next shown. When its `note` says that the width did not change, run it again later.

## When a tool answers "Paused"

This holds for every agent, in a quest or not, in your own tabs too. The pause covers one browser tab, one device or one canvas, and it is the person's to end, with **Continue** (closing the tab ends it too; so does Take back, but on a device or canvas only for the agent that drove it).

- **The person stepped in** (they clicked, typed, went back or reloaded there, or changed or played something on the canvas): finish only work that does not need that tab, device or canvas, then end your turn and say what you were doing. Doing the same thing through another tab or a shell command is working around the pause.
- **You are stuck** (three actions in a row changed nothing): end your turn the same way, and say what you tried and what you expected. After Continue, try something else: the same action runs once more, then is refused until something changes.
- **After Continue** you get a message if you were refused or stuck. Read the page, screen or canvas again with that panel's own tools before you act: your first action may be refused until you do, and `herdr-panel shot` does not count. In Atelier `atelier_shot` without `steps`, `atelier_tree`, `atelier_canvas` and `atelier_resolve` count, `atelier_view` does not.
- A check that was running when the pause came has no result: run it again from the start.

Reading and screenshots work during a pause (in Atelier: `atelier_shot` with `runner: "headless"`).

## See the panel as the person sees it

```sh
~/.config/herdr-app/bin/herdr-panel shot
```

It prints the `path` of a PNG of the side panel with the Browser, Simulator or Atelier page in place; `herdr-app shot` leaves that page out. Use it to check what the person sees: the bar above the page, how the page fits, which tab is open. To read or test the page itself, use that panel's own tools.

- Read `missing` first: it says what the picture leaves out, such as a Browser tab the person has not shared. The Quest panel is often covered, because it can list such tabs. Say so instead of guessing what was there.
- `--window` takes the whole Herdr window, the person's other chats included. Use it only when the side panel is not enough.

## Point something out on the page

`browser_mark`, `simulator_mark` and `atelier_mark` draw a `box`, `circle`, `arrow` or `label` over the page for 30 seconds. Use them to show the person which part you mean, not as evidence.

- Mark by `ref` (Browser) or `id` (Atelier) when you can: the mark then follows the element, but nothing scrolls to it: scroll first, and check `offscreen` (Browser) or `outOfView` (Atelier) in the answer. The Simulator takes only numbers from its screenshot, and any action there removes the marks: act first, draw last.
- `browser_mark` draws on your own tab unless you drive the person's (`take browser`, only in a quest; `herdr-panel list` shows when you do). `shown: false` in the answer means the person does not see that tab now: ask them to pick your tab in the Browser panel, then draw again (no command does it). The other two draw nothing then and say so.
- In the Browser and the Simulator, a click by the person on what you marked is stepping in: it pauses you and the marks go. So your message must make sense without them. `clear: true` removes only yours.
- To see your marks, use `herdr-panel shot`. It shows a Browser tab of the person's only when it is a localhost page or they shared it with Select, also while you drive it. Else `missing` says it is not shared, and you cannot check your marks. `browser_screenshot`, `simulator_screenshot` and `atelier_shot` without `view: true` leave them out.
