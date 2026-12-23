# browser

A browser panel for Herdr. The `herdr-web` helper shows a real WebKit view in its own borderless window, kept
exactly over the panel's page area. Scrolling, clicks and keys go straight to it, so it feels like any Mac
app. The mod keeps the toolbar and tabs.

AI agents drive their own tabs in the same view through `herdr-browser`, an MCP server and CLI that talks to
`herdr-web` (see `herdr-browser --help`). You watch live and can still click and type. Each agent terminal
gets its own tab group; the panel shows the group of the agent in the Herdr tab you look at.

## Install

```sh
./install.sh browser
```

It installs the `browser` and `browser-import` mods, builds `herdr-web` (needs `swiftc`,
from Xcode or the Command Line Tools) and, if `cargo` is installed, `herdr-browser` (the agent tools and Sign-ins), then
adds a Browser tab to your layout's side panel (see [One side panel](../README.md#one-side-panel)).

## Use

- **Open and close** with ⇧⌘B, the side panel's + menu, or the palette's "Show or hide the Browser panel". Hiding the
  side panel ends the browser and its tabs.
- The first time in a layout, move the pointer over the page once: the mod learns where the page area is from a
  mouse event, then remembers it for that layout.
- **Localhost links** (`localhost`, `127.0.0.1`, `0.0.0.0`, `[::1]`) that you Cmd-click in a terminal open in
  the panel, in a new tab unless the active one is empty. Other links go to your usual browser.
- Address bar, back, forward, reload and tabs are in the panel. Shortcuts while the page has the
  keyboard: cmd-R and shift-cmd-R (reload, ignoring the cache), cmd-[ and cmd-] (history), cmd-T, cmd-W,
  cmd-L and cmd-1 to cmd-9; cmd-C, V, X, A and Z work in the page.
- **Select** picks elements on the page. Each one is pasted as XML (tag, box, text, styles, ancestors, HTML and a
  screenshot path) into the focused terminal when an agent runs there, without Enter, and Select stays on: pick several, then write
  your message to the agent and send it. Esc or Select again stops. With any other terminal focused, the element is
  only copied.
- The page hides while Herdr shows its command palette, Settings, help or a menu (notifications aside).
- **Sign-ins** copies the sign-ins of sites you pick from one of your Chrome profiles into the view. It
  reads Chrome's cookie file and needs its Keychain key: macOS asks once (choose Always Allow to stop the
  prompt). It needs `herdr-browser` (`cargo`) and Chrome, and only for importing.

## Agents see what you point at

`browser_view` gives an agent a screenshot of the tab the Browser panel shows, with its URL, title and the element
you last picked there with **Select**. Picking something in a tab lets agents see that tab for 15 minutes (a new
pick renews it); the address bar then says **Agents see this tab**. It ends when the tab goes to another site,
closes, the panel closes or hides, the time is up, or you click that label. Localhost pages are always visible. An
agent sees your tabs or its own, never another agent's, and it cannot click or type in your tab.
`herdr-panel shot` follows the same rule: in its picture of the side panel, a tab agents may not see is a plain box.

To hand Claude Code the page with every prompt, add the hook to `~/.claude/settings.json` (it prints nothing for
a tab agents may not see, and gives up after 200 ms):

```json
"hooks": { "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "~/.config/herdr-app/bin/herdr-browser hook" }] }] }
```

## Agents can point things out

With `browser_mark` an agent draws a box, a circle, an arrow or a label on a page, in its own tab or in yours while it
drives. The marks lie over the page: you click and scroll right through them, and they follow what they mark. A mark on
an element goes when the element goes, and stays through an address change within the page if the element is still
there. Each goes away after 30 seconds. All of them go on a new page, when you step in, take the tab back or turn drives
off, when the agent ends, and with **Clear marks** in the line above the toolbar. `herdr-panel shot` shows them; an
agent's own `browser_screenshot` does not.

## Trade-offs

The native view is a separate window over a hole the panel leaves, as in [ios-sim](../ios-sim/README.md):

- Herdr's menus, popups and toasts draw under the page where they overlap it. The Sign-ins dialog hides the
  page while it is open.
- A window of another app that covers a whole edge strip of the page trims the page; a window over a corner
  or the middle sits above it.
- The native view has its own cookie store, kept between runs. Sign-ins copied from Chrome land there. Each
  agent's tab group gets its own cookie jar, kept until the group closes or the helper exits. A new jar starts with
  a copy of your cookies for every site except `localhost`, `127.0.0.1` and `*.localhost`, so agents keep your
  other sign-ins, but a localhost login (the same cookie names on every port) is per agent and never touches yours.
- Click or type in a tab an agent is using (its own, or yours while it drives) and the agent stops in that tab until you
  press Continue in the line above the toolbar. Scrolling and moving the pointer don't stop it.
- When three things an agent does in a row change nothing (clicks, keys, scrolls, typing, scripts, page loads), its tab
  pauses by itself. The line above the toolbar says what it tried, and Continue lets it go on. It looks at the page again
  first, and an action that did nothing before runs only once more. Limits: three quick clicks in a tab of yours that
  an agent drives, when they only start slow requests, and the same address loaded three times, count as stuck too.
- Docked only: floating windows and panes inside tabs are not supported.

## How it works

`herdr-web` (`helpers/web/`, protocol in `helpers/web/PROTOCOL.md`) listens on 127.0.0.1 and writes `<home>/data/herdr-web/port-<pid>`
(`<port>\n<token>`, mode 0600), one per Herdr process. The first line from the mod is
`{"op":"hello","token":…,"v":2,"role":"panel"}`; lines are JSON. Agents connect the same way with
`role:"agent"` (the `herdr-browser` front) and the cookie import with `role:"cookies"`. The mod sends `rect` (the page area in window units plus the
window size) and `lease` every 250 ms while the panel is open (from the layout, so a skipped frame does not count as closed): without a lease for 3 s the window hides. It also sends
`tab`, `select`, `close`, `go`, `back`, `forward`, `reload`, `reloadHard`, `pick`, `theme` and `cookies`.
The helper answers with `tab` (url, title, loading, history state, active), `key` (shortcuts it took),
`picked` and `cookies`. It places its window above Herdr's with
`order(.above, relativeTo:)` and follows Herdr's window from `CGWindowListCopyWindowInfo`. It exits when
Herdr does, when you close the side panel (nothing starts until the panel is first shown; a running agent request finishes first; agents' tabs close too, and their next tool call
starts it again), and after
10 minutes with no panel and no request.
