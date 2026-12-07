# Simulator for Herdr (iOS and Android)

A live iOS Simulator or Android emulator in Herdr: the Simulator tab of the shared side panel
(the `herdr-mods` layout, ⇧⌘S), or a block docked on the right in the older `ios-sim` layout. A
drawn phone, a toolbar (device picker, Home, Back on Android, Rotate and Annotate on iOS, Close),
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
when Herdr quits, when you close the block, or 10 seconds after its last connection closes.

## Install

From the repository root:

```sh
./install.sh ios-sim
```

This copies the mod to `<home>/mods/ios-sim`, builds and installs the helper as
`<home>/bin/herdr-sim`, installs `<home>/bin/herdr-android` (Android, when Node 20 or later is on
your PATH), and adds the `ios-sim` layout (Herdr's main layout with the simulator
docked on the right). It never replaces a layout you already have. `<home>` is your Herdr home:
see [Install](../README.md#install-by-hand) for how `--home` and `$HERDR_APP_HOME` pick it.

`layouts/ios-sim.json` is adapted from Herdr 0.1.16's `defaults/layouts/main.json` (Apache-2.0),
with the ios-sim block added. It is a snapshot: later changes to Herdr's main layout don't reach
it. The icons `back.svg`, `chevron.svg` and `close.svg` are Lucide icons (ISC, see
`mod/LICENSE-Lucide.txt`).

## Use

1. In the `herdr-mods` layout press ⇧⌘S, or pick Simulator in the side panel's + menu. In the
   `ios-sim` layout (Cmd+Shift+L until it shows, or Settings) the simulator block is on the right.
2. Pick a device in the toolbar menu: iOS simulators, then Android emulators (a green dot: booted).
   A shut-down device boots when you pick it.
3. Click and drag on the screen to touch it. Click the phone frame first to type into the
   simulator with the keyboard.

In the side panel, the tab's × closes it, and hiding the panel stops the helper. In the `ios-sim`
layout, Close hides the block and stops the helper. To show it again, run `layout.toggle` with id
`ios-sim` from the command palette, or bind a key in `<home>/keys.json`:

```json
"layout:ios-sim": {
  "cmd-shift-i": { "command": "layout.toggle", "args": { "id": "ios-sim" } }
}
```

Editing `keys.json` makes it yours: Herdr stops upgrading its default shortcuts in that file.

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

## Android

Android emulators show in the same Simulator tab. Pick one in the device menu: a shut-down AVD
boots headless (no emulator window), and its screen shows live with touch, trackpad scrolling,
keys and text, Home and Back.

- The screen comes over the emulator's gRPC port, which only an emulator started from here (or by
  `herdr-android boot`) has. One started from Android Studio says "Started outside Herdr" and
  offers to restart it here: `adb screencap` gives 2 to 6 frames a second, too few to use it by.
- Rotate and Annotate are iOS only.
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
- `describe` lists the elements on screen (text, content description, resource id, bounds in
  pixels, clickable) from `uiautomator dump`. It takes about 2 seconds.
- System images with 16 KB pages (`ps16k`) can fail on a Mac: the emulator gets no hardware
  acceleration and hangs. `boot` spots that in the log and stops with "This Mac can't run this
  system image (16 KB pages)". Use an AVD with a 4 KB-page image.
