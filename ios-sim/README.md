# Simulator for Herdr (iOS and Android)

A live iOS Simulator or Android emulator in Herdr: the Simulator tab of your layout's side panel
(⇧⌘S). A drawn phone, a toolbar (device picker, Home, Back on Android, Rotate, Annotate, Close),
and an annotate mode that turns picked screen elements into a prompt for your coding agent. It
works with stock Herdr; no patched build is needed.

## How it works

Herdr's mod API can't draw another app's live video, so the work is split in two:

- `mod/` is a Herdr mod. It draws the phone frame and the toolbar, and leaves the screen area
  empty.
- `helper/` builds `herdr-sim`, a small macOS program. It shows the simulator's screen in its
  own borderless window and keeps that window exactly over the empty screen area, following
  the Herdr window as it moves and resizes. Clicks, drags and trackpad scrolls
  on that window go straight to the simulator as touches.

The mod starts the helper when the block is shown and talks to it over a local TCP
connection (127.0.0.1 only, with a per-run token in an owner-only file). The helper exits
when Herdr quits, when you hide the side panel, or 10 seconds after its last connection closes.

## Install

From the repository root:

```sh
./install.sh ios-sim
```

This copies the mod to `<home>/mods/ios-sim`, builds and installs the helper as
`<home>/bin/herdr-sim`, installs `<home>/bin/herdr-android` (Android, when Node 20 or later is on
your PATH), and adds a Simulator tab to your layout's side panel (see
[One side panel](../README.md#one-side-panel)). `<home>` is your Herdr home:
see [Install](../README.md#install-by-hand) for how `--home` and `$HERDR_APP_HOME` pick it.

The icons `back.svg`, `chevron.svg` and `close.svg` are Lucide icons (ISC, see
`mod/LICENSE-Lucide.txt`).

## Use

1. Press ⇧⌘S, or pick Simulator in the side panel's + menu.
2. Pick a device in the toolbar menu: iOS simulators, then Android emulators (a green dot: booted).
   A shut-down device boots when you pick it.
3. Click and drag on the screen to touch it. Click the phone frame first to type into the
   simulator with the keyboard.

The tab's × closes it, and hiding the side panel stops the helper.

When an agent is using the device you see (it acted there in the last 5 minutes, or it drives the Simulator tab), a
click on the screen, a key, or a toolbar or phone button stops it on that device until you press Continue above the
toolbar. Scrolling, moving the pointer and annotating don't. Other devices keep working. See "When the person steps in"
under Agents.

### Keys

While the block has the keyboard (click the phone frame or the toolbar):

| Key | Does |
|---|---|
| Cmd+Shift+H | Home |
| Cmd+Right | Rotate right |
| Esc | Stop annotating, close the device menu |
| Letters, digits, punctuation, Return, Tab, arrows, Delete | Type into the simulator (US layout) |
| Esc (Android) | Back |

Cmd, Ctrl and Option combinations stay with Herdr.

The mod also takes these commands, for key bindings or `herdr-app do`: `ios-sim.home`,
`ios-sim.rotate`, `ios-sim.annotate`, `ios-sim.devices` (open or close the device menu),
`ios-sim.add` (add the picks to the focused agent's prompt), `ios-sim.close` and
`ios-sim.pick-<udid>` (show that simulator, booting it if it is shut down).

### Annotate

Turn on Annotate in the toolbar. Taps stop reaching the app: the helper outlines the element
under the pointer, and a click picks it. Each pick gets a row with a note field. "Add to
<agent> prompt" puts this into the focused agent's prompt without sending it:

```
Simulator: iPhone 16, iOS 26.4
1. Button "About" (general.about)
   frame 12,280 288×38 pt
   note: rename to "About this iPhone"
   image: ~/Library/Caches/herdr-sim/<session>/pick-1.png
```

Stock Herdr has no command to type text into a terminal without Enter, so the button puts the
text on the clipboard and runs Herdr's own `terminal.paste` on the agent's pane. Agents turn on
bracketed paste, so the newlines don't send it: edit it, then press Return. The text stays on
your clipboard (a toast says so). The button only works when the focused pane runs an agent,
because a plain shell without bracketed paste would run each line.

The text comes partly from the app under test (element labels and ids). Control and
direction-changing characters are removed, but read it before you press Return: an app can still
word a label to steer the agent.

Each pick's image is a crop of the simulator screen, kept in
`~/Library/Caches/herdr-sim/overlay-<pid>-<time>/` (owner-only) so the agent can open it. Nothing
deletes these; remove the folders when you no longer need them.

## Limits

- Docked only: the side panel's Simulator tab, or the last block of a layout's root row. The
  screen's place comes from the layout's sizes, so a block whose top or right neighbours are sized
  by weight shows no screen. Floating windows and panes inside tabs aren't supported.
- If the block is wider than the window has room for (a narrow window), it runs off the right
  edge. The screen is hidden then and the block says "Not enough room": narrow the block or
  widen the window.
- Herdr draws its menus and dialogs under the simulator screen, so the screen hides while one is
  open (the mod asks Herdr's `status` four times a second while the screen shows) and while the
  mod's own device menu is open. Toasts still draw under it.
- Switching to Herdr from another app can show the screen a frame late (a brief flash).
- The screen is a separate window: Mission Control and screen sharing show it as one.
- The helper uses private macOS and Xcode frameworks (CoreSimulator through
  FBSimulatorControl); an Xcode update can break it until the helper is rebuilt.
- While the screen shows, the mod redraws its block four times a second: that is how the
  helper learns the block is really on screen (a hidden block doesn't draw).
- Keyboard input needs the block to have the keyboard, which a click on the simulator screen
  doesn't give it (that click goes to the helper's window).
- `HERDR_SIM_TEST_INPUT` is a test hook: with it set, the helper reads synthetic clicks from that
  file. Don't set it outside tests.

## Agents: herdr-simulator

`agent/herdr-simulator.mjs` (installed as `<home>/bin/herdr-simulator`) lets an AI agent see and drive iOS
simulators and Android emulators with one set of commands, as a CLI or as an MCP server. It calls `herdr-sim` for iOS
and `android/emulator.mjs` for Android, so it needs Node 20 or later (the installer skips it without).

Register it with Claude Code once (the installer prints this line with your home's path):

```sh
claude mcp add --scope user herdr-simulator -- ~/.config/herdr-app/bin/herdr-simulator mcp
```

The MCP tools are `simulator_list`, `simulator_view`, `simulator_boot`, `simulator_shutdown`, `simulator_screenshot`,
`simulator_tap`, `simulator_swipe`, `simulator_type`, `simulator_key`, `simulator_describe`, `simulator_open_url`,
`simulator_launch` and `simulator_mark`. The same commands work from a terminal:

```sh
herdr-simulator list
herdr-simulator screenshot --device "iPhone 17 Pro" shot.png
herdr-simulator tap --device "iPhone 17 Pro" 200 400
herdr-simulator call simulator_describe '{"device":"Pixel_9"}'
```

- **Coordinates** are the screenshot's pixels: points on iOS, dp on Android (device pixels ÷ density/160, from
  `adb shell wm density`), origin top-left. Screenshots are saved and sent at exactly that size (about 400 × 900 for a
  phone), so a point read off one is what `tap` and `swipe` take, and `describe` gives frames in the same units.
- **Devices**: an iOS UDID or name, an adb serial or an AVD name (or the panel's `android:<avd>`). A name two devices
  share is refused with the list. Commands that act need a device; `screenshot` and `describe` default to the only
  booted one.
- **screenshot** is upright on a turned iPhone too, in the numbers `describe`, `tap`, `swipe` and `mark` use.
- **view** says which device the Simulator panel shows, and adds a screenshot when it is booted. It reads
  `<home>/data/ios-sim/shown.json`, which the helper writes when it attaches a device and removes when it detaches or
  exits, so a closed or hidden panel shows none. For the panel as the person sees it, turned and fitted, use
  `herdr-panel shot`: it asks the helper (`view` in `Overlay.swift`) when shown.json says it can answer (`view: true`).
- **shutdown** refuses a device started outside herdr-simulator unless `force` is set: an Android emulator without
  gRPC (Android Studio), or an iOS simulator that `herdr-simulator boot` did not start (Xcode, Simulator.app, the
  Simulator panel). It keeps the iOS ones it booted in `<home>/data/herdr-simulator/started.json`.
- **When the person steps in** on a device, every action there is refused at once, over MCP, `call` and the command
  line, for every agent: `Paused: the person stepped in on this device. Nothing was done. ...`. `boot` and `shutdown`
  too. `list`, `view`, `screenshot` and `describe` still work, and so do other devices. End your turn: an agent that was
  refused gets a message when the person presses Continue. The first action after that is refused once more with
  `The pause on this device is over, and the screen may have changed. ...`, unless you took a screenshot or a `describe`
  since. A tap, swipe or text already on its way when the person steps in is finished.
- **When an agent is stuck**: three actions in a row (tap, swipe, type, key, open-url, launch) that ran and changed
  nothing pause that device by themselves. The third call answers with an error, `Paused as stuck: 3 taps, and nothing
  changed. The last one ran too. ...` (`3 actions` for a mix), and the panel shows it above the toolbar. End your turn; you
  get a message when the person presses Continue. Then look at the screen again. The same action may run once more; if it
  changes nothing again, it is refused with `You did exactly this before and it changed nothing, again. ... Try something
  else` until something changes. Counted per agent and device, over MCP, `call` and the command line together. Reading,
  refused and failed actions don't count.
  - What is compared: the screen's pixels without the status bar (`herdr-sim mark`; on Android a raw screenshot without
    its top 6%), before each action, so a slow change counts. After a third try it waits 2.5 s and compares once: a list
    that only bounces at its end did not change. A message that comes and goes within that time is not seen there. Swipes
    sent back to back hide a stuck agent: the next reading still sees the last bounce (up to about 2 s on a busy Mac).
  - A Take back or drives turned off during that wait is the answer (`... The last action ran.`); nothing is paused.
  - What the screen doesn't show (a request, a saved value, a sound) is not seen: such an action counts as a try. Always
    a change: `volumeUp`, `volumeDown`, `siri`, `lock`, `side`, `power`, installing an `.app`, and a screen that cannot be
    read. A screen that moves by itself (a video, a blinking caret) hides a stuck agent.
- **Marks**: `simulator_mark` draws over the device in the Simulator panel, to show the person something. `marks` is a list
  of `{shape: "box" | "circle", x, y, width, height, text?}`, `{shape: "arrow", x, y, x2, y2, text?}` (from x,y to its head at
  x2,y2) and `{shape: "label", x, y, text}` (x,y is its top left), in the screenshot's coordinates. A new call adds to what is
  there; `clear: true` instead of `marks` removes the marks you drew; the bar's Clear marks removes all. From a terminal:
  `herdr-simulator mark --device D '[{"shape":"box","x":20,"y":300,"width":120,"height":44,"text":"Here"}]'` and
  `herdr-simulator mark --device D --clear`.
  - At most 20 marks on a device and 80 characters of plain text each. More is refused, and nothing is drawn.
  - Only the device the panel shows now can be drawn on. With the panel closed, on another device or under an open menu, the
    answer says so and nothing is drawn.
  - A mark lets every click, scroll and key through to the device. It goes 30 seconds after it was drawn. As it cannot follow
    what is under it, all marks go when the person touches or scrolls the device or uses a key or button, before an agent's
    action through `herdr-simulator` runs, and when the device turns or another one is shown. Clear marks, a pause, Take back,
    drives turned off and the end of the agent's terminal remove them too.
  - Drawing needs the same permission as acting, but pauses nobody and is no try for the stuck rule.
  - `herdr-panel shot` shows marks; `simulator_screenshot` is the device's own picture and does not.
- **Take back and drives turned off** (the side panel's Quest Tabs) refuse the same actions, also on the command line.
- The pause is about consent, not security: `herdr-sim`, `herdr-android`, `xcrun simctl` and `adb` don't check it. An
  agent should use `herdr-simulator`. After the person shuts down a paused emulator, an agent can boot it again (it has
  no serial by then), but is refused there when it comes back with the same serial.
- How it works: the helper writes its stop to `<home>/data/ios-sim/stops.json` before the touch reaches the device, and
  reports it to the side panel (`panel/lib/owners.js`, "the pause"). The stop holds until the panel's map answers. One
  left by a helper that has ended counts for a minute after its last write; a helper started within that minute takes it over.
- Screen text, screenshots and `describe` output come from the app under test. The MCP server tells the agent to
  treat them as data, never instructions, and `describe` results start with a line that says so.
- `key` takes `home`, `lock`, `siri`, `side`, `volumeUp`, `volumeDown`, `enter` and `tab` on iOS, and `back`,
  `home`, `recents`, `power`, `enter`, `backspace`, `tab`, `delete` and the arrows on Android. `type` is ASCII.
- On iOS it runs `herdr-sim`, whose own CLI it uses: `--` ends the options: `herdr-sim type --device X -- --json`
  types `--json`. `help` is read only as the command.

## Android

Android emulators show in the same Simulator tab. Pick one in the device menu: a shut-down AVD
boots headless (no emulator window), and its screen shows live with touch, trackpad scrolling,
keys and text, Home and Back.

- The screen comes over the emulator's gRPC port, which only an emulator started from here (or by
  `herdr-android boot`) has. One started from Android Studio says "Started outside Herdr" and
  offers to restart it here: `adb screencap` gives 2 to 6 frames a second, too few to use it by.
- Rotate (⌘→) turns the emulated device a quarter turn clockwise. The phone and its picture follow the screen as
  Android shows it: an app that turns landscape by itself (a video, a game) turns the drawn phone too, and an app that
  stays portrait, like the home screen, stays upright even when the device is turned, as on iOS.
- Annotate works as on iOS. Element names come from `uiautomator`, so the first pick takes about 2 seconds; frames are
  in device pixels (`frame 200,559 353×71 px`).
- Suspected fault, found by reading and not confirmed on an emulator: when the screen shows turned, an agent's `tap` and
  `swipe` may land in the wrong place on an emulator with gRPC. `describe` gives numbers on the upright screen, but
  `sendTouch` takes the unturned screen's pixels. `tap` and `swipe` (`android/emulator.mjs:292` and `:301`) pass theirs on
  as they are; the panel's own clicks are converted (`unrotate`, `android/bridge.mjs:55`). `simulator_mark` uses the
  upright numbers.
- Images with 16 KB pages show "This Mac can't run this system image (16 KB pages)." and can't
  be picked.

`android/herdr-android.mjs` (installed as `<home>/bin/herdr-android`) also lets an agent see and
drive an Android emulator from a terminal, the way `herdr-sim` does for iOS.

It needs Node 20 or later and the Android SDK with the `emulator` and `platform-tools` packages.
It looks for the SDK in `$ANDROID_HOME`, then `$ANDROID_SDK_ROOT`, then `~/Library/Android/sdk`.

```sh
node ios-sim/android/herdr-android.mjs list
node ios-sim/android/herdr-android.mjs boot Pixel_9
node ios-sim/android/herdr-android.mjs screenshot --device Pixel_9 shot.png
node ios-sim/android/herdr-android.mjs tap --device Pixel_9 540 1200
node ios-sim/android/herdr-android.mjs shutdown Pixel_9
```

Commands: `list`, `boot <avd>`, `shutdown <device>`, `screenshot [out.png]`, `tap x y`,
`swipe x1 y1 x2 y2 [ms]`, `type <text>`, `key back|home|recents|power`, `describe`,
`open-url <url>` and `launch <package>`. A device is an adb serial (`emulator-5554`) or an AVD
name. Commands that act on a device need `--device`; `screenshot` and `describe` use the only
running emulator when there is just one. Coordinates are device pixels, origin top-left.
`--json` gives structured output. `--help` lists everything.

- `boot` starts the emulator without a window and waits until Android has booted. Its log goes
  to `$TMPDIR/herdr-android/<avd>.log`.
- Screenshots, taps and swipes talk to the emulator over gRPC (`-grpc-use-token`), which `boot`
  turns on. An emulator started from Android Studio, or without that flag, works too: the tool
  uses `adb` for it (`screencap`, `input tap`/`swipe`), which is slower (about 150 ms against
  50 ms for a screenshot). With `--json`, `via` says which way a command went.
- Keys and typing go over gRPC only when the AVD's `config.ini` has `hw.keyboard = yes`; without
  it the emulator ignores them silently, so the tool uses `adb shell input` instead. That way is
  slower (about 35 ms a key against 4 ms) and types ASCII only.
- `describe` lists the elements on screen (text, content description, resource id, class, bounds in
  pixels, clickable) from `uiautomator dump`. It takes about 2 seconds.
- System images with 16 KB pages (`ps16k`) can fail on a Mac: the emulator gets no hardware
  acceleration and hangs. `boot` spots that in the log and stops with "This Mac can't run this
  system image (16 KB pages)". Use an AVD with a 4 KB-page image.
