"""Drives `herdr-sim overlay` with an Android emulator against a stand-in host window (overlay_host.swift).
Usage: python3 -I android_check.py <herdr-sim> <overlay_host binary> <emulator serial> [evidence dir]
herdr-sim must have herdr-android beside it (./install.sh ios-sim into a test home), and the emulator must have been
started with gRPC (herdr-android boot <avd>). Input reaches the panel only through the HERDR_SIM_TEST_INPUT hook; where a
touch lands on the device is read back with `adb shell getevent`, and in landscape by what the tap opens (Settings'
search). Rotation and annotate drive the device's Settings app and turn the device (and lock and free its auto-rotate):
use a scratch emulator. Prints PASS/FAIL lines and measurements; exit status = failures."""
import json, os, re, socket, subprocess, sys, tempfile, threading, time

binary, hostbin, serial = sys.argv[1:4]
out = sys.argv[4] if len(sys.argv) > 4 else tempfile.mkdtemp()
os.makedirs(out, exist_ok=True)
adb = os.path.join(os.environ.get("ANDROID_HOME") or os.path.expanduser("~/Library/Android/sdk"), "platform-tools/adb")
fails = 0


def check(name, ok, detail=""):
    global fails
    print(("PASS " if ok else "FAIL ") + name + (f"  {detail}" if detail else ""), flush=True)
    fails += 0 if ok else 1


def until(pred, timeout, step=0.02):
    end = time.time() + timeout
    while time.time() < end:
        v = pred()
        if v:
            return v
        time.sleep(step)
    return pred()


host = subprocess.Popen([hostbin], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)


def hcmd(s):
    host.stdin.write(s + "\n")
    host.stdin.flush()
    return json.loads(host.stdout.readline())


hpid = json.loads(host.stdout.readline())["pid"]
hcmd("frame 100 120 700 900")
tmp = tempfile.mkdtemp()
fifo, portfile, logfile = os.path.join(tmp, "input"), os.path.join(tmp, "port"), os.path.join(out, "helper.log")
os.mkfifo(fifo)
helper = subprocess.Popen([binary, "overlay", "--herdr-pid", str(hpid), "--port-file", portfile],
                          env={**os.environ, "HERDR_SIM_TEST_INPUT": fifo}, stderr=open(logfile, "w"))
until(lambda: os.path.exists(portfile), 5)
port_s, token = open(portfile).read().split()
feed = open(fifo, "w")


def inject(*lines, gap=0.0):
    for l in lines:
        feed.write(l + "\n")
        feed.flush()
        time.sleep(gap)


def log(pattern):
    return [m for m in re.finditer(pattern, open(logfile).read())]


s = socket.create_connection(("127.0.0.1", int(port_s)))
events = []


def reader():
    buf = b""
    while True:
        d = s.recv(65536)
        if not d:
            return
        buf += d
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            events.append((time.time(), json.loads(line)))


threading.Thread(target=reader, daemon=True).start()
send = lambda o: s.sendall((json.dumps(o) + "\n").encode())
wait = lambda ev, t=10, after=0: until(lambda: next((e for at, e in events if at >= after and e.get("ev") == ev), None), t)
send({"op": "hello", "token": token})

# The panel: 320 x 700 points at the host's right edge, 100 points from its top.
W, H, TOP = 320, 700, 100
leasing = threading.Event()
leasing.set()
threading.Thread(target=lambda: [(leasing.is_set() and send({"op": "lease", "tag": "a"}), time.sleep(0.25)) for _ in iter(int, 1)], daemon=True).start()
hw, hh = hcmd(f"where {helper.pid}")["host"][2:]
send({"op": "edges", "tag": "a", "seq": int(time.time() * 1e5), "left": [1, -W], "top": [0, TOP], "right": [1, 0], "bottom": [0, TOP + H], "radius": 16, "vw": hw, "vh": hh})


def panel():
    w = hcmd(f"where {helper.pid}")["windows"]
    return w[0] if w else None


t0 = time.time()
send({"op": "attach", "udid": "android:test", "android": serial, "name": "Scratch phone"})
att = wait("attached", 15)
check("attach", att and att["udid"] == "android:test" and att["width"] > 0 and att["scale"] == 1, f"{att}")
shown = os.path.join(tmp, "shown.json")  # beside the port file: what the panel shows, for agents
sj = until(lambda: os.path.exists(shown) and json.load(open(shown)), 2)
check("shown-json-on-attach", sj and {k: sj[k] for k in ("platform", "device", "serial", "name")} == {"platform": "android", "device": "android:test", "serial": serial, "name": "Scratch phone"}
      and sj["at"] > 0 and os.stat(shown).st_mode & 0o777 == 0o600, f"{sj}")
dev_w, dev_h = att["width"], att["height"]
p = until(panel, 5)
first = log(r"test frame (\d+)x(\d+)")
check("first-frame-then-panel", p and first, f"panel after {(time.time() - t0) * 1000:.0f} ms, first frame {first[0].group(1)}x{first[0].group(2) if first else '-'}")
# The stream is asked at the panel's pixel size: the device's aspect fitted into 320 x 700 points, times the backing scale.
fw, fh = int(first[0].group(1)), int(first[0].group(2))
k = min(W / dev_w, H / dev_h)
scale = round(fw / (dev_w * k))  # the panel's backing scale: the stream is asked in its pixels
check("stream-at-panel-size", abs(fh / fw - dev_h / dev_w) < 0.01 and fw <= dev_w and fw >= W * k * 0.9 * 1, f"{fw}x{fh} for {dev_w}x{dev_h}")
subprocess.run(["screencapture", "-x", "-l", str(p["id"]), os.path.join(out, "panel.png")])
with open(os.path.join(out, "device.png"), "wb") as f:
    f.write(subprocess.run([adb, "-s", serial, "exec-out", "screencap", "-p"], capture_output=True).stdout)

# Where a tap lands: getevent's 0..32767 positions scaled to device px.
ge = subprocess.Popen([adb, "-s", serial, "shell", "getevent", "-l"], stdout=subprocess.PIPE, text=True)
xs, ys = [], []
threading.Thread(target=lambda: [((m := re.search(r"ABS_MT_POSITION_([XY])\s+([0-9a-f]+)", l)) and (xs if m.group(1) == "X" else ys).append(int(m.group(2), 16) * (dev_w if m.group(1) == "X" else dev_h) / 32768)) for l in ge.stdout], daemon=True).start()
time.sleep(0.5)
sw, sh = dev_w * k, dev_h * k  # the screen in the panel, centred
ox, oy = (W - sw) / 2, (H - sh) / 2
px, py = ox + sw * 0.9, oy + sh * 0.1  # near the top-right corner: 90% across, 10% down
inject(f"down {px} {py}", f"up {px} {py}", gap=0.05)
until(lambda: xs and ys, 3)
check("tap-lands-in-device-px", xs and ys and abs(xs[0] - dev_w * 0.9) <= dev_w * 0.01 and abs(ys[0] - dev_h * 0.1) <= dev_h * 0.01,
      f"landed {xs[:1]},{ys[:1]} want {dev_w * 0.9:.0f},{dev_h * 0.1:.0f}")
ge.kill()
time.sleep(0.5)

# fps and latency while a finger drags the home screen up and down for 3 s.
mark = len(log(r"test frame"))
t = time.time()
for i in range(6):
    y1, y2 = (oy + sh * 0.8, oy + sh * 0.3) if i % 2 == 0 else (oy + sh * 0.3, oy + sh * 0.8)
    inject(f"down {W / 2} {y1}")
    for j in range(1, 16):
        inject(f"drag {W / 2} {y1 + (y2 - y1) * j / 15}", gap=0.016)
    inject(f"up {W / 2} {y2}")
    time.sleep(0.24)
dt = time.time() - t
frames = [float(m.group(1)) for m in log(r"test frame \d+x\d+ ([\d.]+)")][mark:]
gaps = sorted(b - a for a, b in zip(frames, frames[1:]))
print(f"MEASURE drag: {len(frames)} frames in {dt:.1f} s = {len(frames) / dt:.1f} fps, median gap {gaps[len(gaps) // 2] * 1000:.1f} ms", flush=True)
# Frames come only when the screen changes, so the count depends on what is on screen; the cadence while they flow doesn't.
check("drag-frame-cadence-60hz", gaps and gaps[len(gaps) // 2] <= 0.020, f"median gap {gaps[len(gaps) // 2] * 1000:.1f} ms")

# Latency from a still screen: a finger moves (the overlay hands it on) until the first frame that shows it arrives.
lat = []
for _ in range(5):
    time.sleep(1.2)
    inject(f"down {W / 2} {oy + sh * 0.7}", gap=0.05)
    inject(f"drag {W / 2} {oy + sh * 0.5}")
    time.sleep(0.4)
    moved = float(log(r"test touch move\(.*?\) ([\d.]+)")[-1].group(1))
    after = [float(m.group(1)) for m in log(r"test frame \d+x\d+ ([\d.]+)") if float(m.group(1)) > moved]
    lat.append((after[0] - moved) * 1000 if after else 9999)
    inject(f"up {W / 2} {oy + sh * 0.5}")
lat.sort()
print(f"MEASURE move -> first frame from a still screen: median {lat[2]:.0f} ms, min {lat[0]:.0f}, max {lat[-1]:.0f}", flush=True)

# Hidden: the stream stops (no frames while the screen moves), and comes back when shown.
send({"op": "hide", "tag": "a"})
leasing.clear()
check("hide", until(lambda: panel() is None, 1))
time.sleep(0.4)
mark = len(log(r"test frame"))
subprocess.run([adb, "-s", serial, "shell", "input", "swipe", "540", "1800", "540", "600", "300"])
time.sleep(0.6)
check("hidden-stream-stopped", len(log(r"test frame")) == mark, f"{len(log(r'test frame')) - mark} frames while hidden")
leasing.set()
send({"op": "edges", "tag": "a", "seq": int(time.time() * 1e5), "left": [1, -W], "top": [0, TOP], "right": [1, 0], "bottom": [0, TOP + H], "radius": 16, "vw": hw, "vh": hh})
check("shown-again", until(panel, 2) and until(lambda: len(log(r"test frame")) > mark, 2))

# A narrower panel: once its size holds, the stream comes again at the new size.
send({"op": "edges", "tag": "a", "seq": int(time.time() * 1e5), "left": [1, -240], "top": [0, TOP], "right": [1, 0], "bottom": [0, TOP + H], "radius": 16, "vw": hw, "vh": hh})
want = round(dev_w * min(240 / dev_w, H / dev_h) * scale)
resized = until(lambda: [m for m in log(r"test frame (\d+)x\d+") if abs(int(m.group(1)) - want) <= 2], 3)
check("resize-restarts-stream", resized, f"want ~{want} px wide (backing scale {scale})")

# ---- rotation: the panel shows the screen upright (the display's rotation), whatever turn the frames come with ----
def sh(*a):
    return subprocess.run([adb, "-s", serial, *a], capture_output=True, text=True).stdout


def resumed():
    m = re.search(r"topResumedActivity=\S+ \S+ (\S+)", sh("shell", "dumpsys", "activity", "activities"))
    return m.group(1) if m else ""


def place(pw, ph):  # what the mod does when the rotation event comes: edges for the turned phone's screen
    send({"op": "edges", "tag": "a", "seq": int(time.time() * 1e5), "left": [1, -pw], "top": [0, TOP], "right": [1, 0], "bottom": [0, TOP + ph], "radius": 16, "vw": hw, "vh": hh})


def at(x, y, on, pw, ph):  # an on-screen device px -> panel points (the screen fitted, centred)
    kk = min(pw / on[0], ph / on[1])
    return (pw - on[0] * kk) / 2 + x * kk, (ph - on[1] * kk) / 2 + y * kk


def search_bar():  # Settings' search bar in the display's px, from uiautomator (independent of the helper)
    xml = sh("exec-out", "uiautomator", "dump", "/dev/tty")
    m = re.search(r'text="Search settings"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', xml)
    return [int(v) for v in m.groups()] if m else None


def rotation_is(value, since, t=6):
    return until(lambda: [e for when, e in events if when >= since and e.get("ev") == "rotation"][-1:] == [{"ev": "rotation", "value": value}], t)


def frames_like(fw_, fh_, since_mark, t=4):  # a frame of about that size came after the mark
    return until(lambda: [m for m in log(r"test frame (\d+)x(\d+)")[since_mark:] if abs(int(m.group(1)) - fw_) <= 3 and abs(int(m.group(2)) - fh_) <= 3], t)


def shoot(name):  # a window capture right after the panel changes size can still have the old size: wait for the new one
    for _ in range(6):
        p = panel()
        subprocess.run(["screencapture", "-x", "-l", str(p["id"]), os.path.join(out, name)])
        with open(os.path.join(out, name), "rb") as f:
            if int.from_bytes(f.read(24)[16:20], "big") == p["bounds"][2] * scale:
                return
        time.sleep(0.5)


def settings_home():  # Settings' home page in front (Back closes the keyboard first, then search)
    for _ in range(3):
        if until(lambda: "SettingsHomepage" in resumed(), 2):
            return True
        sh("shell", "input", "keyevent", "4")
    sh("shell", "am", "start", "-W", "-a", "android.settings.SETTINGS")
    return until(lambda: "SettingsHomepage" in resumed(), 4)


def tap_opens_search(name, on, pw, ph, shot):
    if not settings_home():
        return check(name, False, f"Settings' home page is not in front: {resumed()}")
    b = until(search_bar, 6)
    if not b:
        return check(name, False, "no search bar in the dump")
    x, y = at((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, on, pw, ph)
    shoot(shot)
    inject(f"down {x:.1f} {y:.1f}", f"up {x:.1f} {y:.1f}", gap=0.05)
    ok = until(lambda: "SearchActivity" in resumed(), 5)
    check(name, ok, f"tapped panel ({x:.0f}, {y:.0f}) for the bar at {b}; resumed {resumed()}; panel {panel()}, shot {shot}")
    settings_home()


sh("shell", "cmd", "window", "user-rotation", "free")
sh("shell", "am", "start", "-W", "-a", "android.settings.SETTINGS")
place(W, H)
time.sleep(1.5)
land = (dev_h, dev_w)  # the screen shown landscape
LW, LH = 640, round(640 * dev_w / dev_h)  # the landscape panel the mod draws
kl = min(LW / land[0], LH / land[1]) * scale

# Rotate right: the device turns clockwise; Settings follows, so the display does too (ROTATION_270).
t = time.time(); mark = len(log(r"test frame"))
send({"op": "rotate", "dir": "right"})
check("rotate-right-display-follows", rotation_is("clockwise", t), f"{[e for when, e in events if when >= t]}")
place(LW, LH)
check("landscape-stream-at-panel-size", frames_like(round(land[0] * kl), round(land[1] * kl), mark),
      f"want ~{round(land[0] * kl)}x{round(land[1] * kl)}, got {[m.group(0) for m in log(r'test frame \d+x\d+')][-1:]}")
time.sleep(1)
tap_opens_search("landscape-tap-opens-search (turned and shown clockwise)", land, LW, LH, "land-turned.png")

# Rotate right again: upside down, which Settings ignores: the display stays landscape and the frames (turned 180) are
# turned the rest of the way here.
t = time.time(); mark = len(log(r"test frame"))
send({"op": "rotate", "dir": "right"})
check("upside-down-frames", frames_like(round(dev_w * kl), round(dev_h * kl), mark), f"want ~{round(dev_w * kl)}x{round(dev_h * kl)} (portrait-shaped frames)")
time.sleep(1)
check("upside-down-ignored-display-stays", rotation_is("clockwise", 0, 1))
tap_opens_search("landscape-tap-opens-search (device upside down, display landscape)", land, LW, LH, "land-upside-down.png")

# Two more: counterclockwise landscape, then upright again.
t = time.time()
send({"op": "rotate", "dir": "right"})
check("rotate-to-counterclockwise", rotation_is("counterclockwise", t))
t = time.time(); mark = len(log(r"test frame"))
send({"op": "rotate", "dir": "right"})
check("rotate-back-upright", rotation_is("upright", t))
place(W, H)
check("portrait-stream-again", frames_like(fw, fh, mark), f"want {fw}x{fh}")

# An app forcing landscape with the device upright (here: rotation locked to 90): frames stay portrait with the
# content sideways; the panel shows it upright, turned counterclockwise.
t = time.time(); mark = len(log(r"test frame"))
sh("shell", "cmd", "window", "user-rotation", "lock", "1")
check("forced-landscape-followed", rotation_is("counterclockwise", t))
place(LW, LH)
check("forced-landscape-stream", frames_like(round(dev_w * kl), round(dev_h * kl), mark), f"want ~{round(dev_w * kl)}x{round(dev_h * kl)}")
time.sleep(1)
tap_opens_search("landscape-tap-opens-search (forced by the app)", land, LW, LH, "land-forced.png")

# ---- annotate, in that forced landscape: a pick names the element under the click, in the display's px ----
settings_home()
send({"op": "annotate", "on": True})
b = until(search_bar, 6)
x, y = at((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, land, LW, LH)
t = time.time()
inject(f"move {x:.1f} {y:.1f}")
time.sleep(3)  # the first uiautomator dump takes ~2 s
inject(f"down {x:.1f} {y:.1f}", f"up {x:.1f} {y:.1f}", gap=0.05)
pick = wait("pick", 8, t)
check("annotate-pick", pick and pick.get("label") == "Search settings" and pick.get("frame") == [b[0], b[1], b[2] - b[0], b[3] - b[1]], f"{pick} bar {b}")
img = pick and pick.get("imagePath")
size = None
if img and os.path.exists(img):
    with open(img, "rb") as f:
        head = f.read(24)
    size = [int.from_bytes(head[16:20], "big"), int.from_bytes(head[20:24], "big")]
check("annotate-pick-image", size == (pick["frame"][2:] if pick else None), f"{img} {size}")
check("annotate-taps-dont-reach-app", "SearchActivity" not in resumed(), resumed())
shoot("annotate.png")
send({"op": "annotate", "on": False})
sh("shell", "cmd", "window", "user-rotation", "free")
t = time.time()
check("free-rotation-upright-again", rotation_is("upright", t))
place(W, H)

# Keys and Home go to the bridge; detach ends the bridge.
send({"op": "button", "name": "home"})
send({"op": "key", "name": "back"})
time.sleep(0.5)
errs = [e for _, e in events if e.get("ev") == "error"]
check("keys-no-error", not errs, f"{errs}")
send({"op": "detach"})
time.sleep(0.5)
bridges = subprocess.run(["pgrep", "-f", "herdr-android.mjs bridge"], capture_output=True, text=True).stdout.split()
check("detach-ends-bridge", not bridges, f"{bridges}")
check("shown-json-gone-on-detach", not os.path.exists(shown))
send({"op": "quit"})
helper.wait(5)
check("quit-exits", helper.returncode == 0)
host.stdin.write("quit\n")
host.stdin.flush()
print(f"evidence: {out}")
sys.exit(fails)
