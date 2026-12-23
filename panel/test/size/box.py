"""Runs in the test box (box.sh): the real herdr-panel, panel-header and Herdr, with real mouse drags."""
import json, os, subprocess, sys, time

HOME = os.environ["HERDR_APP_HOME"]
SRC = "/home/box/live/src"
bad = 0


def sh(*a, env=None):
    return subprocess.run(a, capture_output=True, text=True, env={**os.environ, **(env or {})})


def do(cmd, **args):
    r = sh("herdr-app", "do", cmd, json.dumps(args))
    try:
        return json.loads(r.stdout)
    except ValueError:
        return {}


def size(*a, t):
    start = time.time()
    r = sh(f"{HOME}/bin/herdr-panel", "size", *map(str, a), env={"HC_TERMINAL_ID": t or ""})
    out = json.loads(r.stdout) if r.returncode == 0 else {"no": r.stderr.strip()}
    print("   size", *a, f"({t})", json.dumps(out), f"{time.time() - start:.1f} s", flush=True)
    return out


def place():
    """What panel-header says of the panel now: the drawn edge, in window pixels."""
    ref, at = os.urandom(8).hex(), int(time.time() * 1000)
    ask, out = f"{HOME}/data/panel/ask/{at:014d}-{ref}.json", f"{HOME}/data/panel/place/{ref}.json"
    with open(f"{HOME}/data/panel/ask/.{ref}", "w") as f:
        f.write(json.dumps({"op": "place", "ref": ref, "at": at}))
    os.rename(f"{HOME}/data/panel/ask/.{ref}", ask)
    for _ in range(400):
        try:
            with open(out) as f:
                return json.load(f)
        except (OSError, ValueError):
            time.sleep(0.02)
    return {}


def width():
    r = place().get("rect")
    return round(r["w"]) if r else None


def mouse(*steps):
    return subprocess.Popen(["python3", f"{SRC}/tests/e2e/x11input.py", "sequence", json.dumps(steps)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def stop(why):
    print("STOPPED:", why, flush=True)
    sys.exit(1)


grab = None  # where the mouse takes the edge, from the panel's left side: find_edge tries


def drag(by, middle=None, must=True):
    """Drags the panel's left edge by `by` px with the mouse, about 4 seconds without a rest; `middle` runs once the width has begun to change."""
    was, x = width(), round(place()["rect"]["x"]) + grab
    way = [x + round(by * i / 40) for i in range(41)]
    p = mouse(["move", x - 30, 400, x, 400, 6], ["sleep", 0.2], ["press"],
              *(s for a, b in zip(way, way[1:]) for s in (["move", a, 400, b, 400, 1], ["sleep", 0.1])), ["sleep", 0.3], ["lift"])
    if middle:
        while width() == was:
            if p.poll() is not None:
                stop("the drag missed the edge")
        middle()
        if p.poll() is not None:
            stop("the drag was over before the request was answered: this shows nothing")
    if p.wait():
        stop("the mouse could not be moved")
    time.sleep(1.5)
    if must and width() == was:
        stop("the drag missed the edge")
    return width() != was


def find_edge():
    global grab
    for grab in dict.fromkeys((-max(1, round(between / 2)), 0, -1, 1, -2, 2, -3, 3, -4)):
        if drag(-40, must=False):
            print("   the mouse takes the edge at", grab, "px from the panel", flush=True)
            return
    stop("the mouse finds no edge to drag")


def check(what, ok, more=""):
    global bad
    bad += not ok
    print("ok  " if ok else "FAIL", what, more, flush=True)


def file():
    try:
        with open(f"{HOME}/data/panel/width.json") as f:
            return json.load(f)
    except OSError:
        return None


def layout(name):
    do("layout.switch", name=name)
    time.sleep(1.2)
    do("layout.show", id="panel")
    time.sleep(1)


print(sh("herdr-app", "--version").stdout.strip())
# Two layouts, the second with a width of its own and gaps that an option sets.
with open(f"{HOME}/layouts/herdr-mods-main.json") as f:
    tree = json.load(f)


def node(n, i):
    return n if n.get("id") == i else next((r for r in (node(c, i) for c in n.get("children", [])) if r), None)


def parent(n, i):
    return n if any(c.get("id") == i for c in n.get("children", [])) else next((r for r in (parent(c, i) for c in n.get("children", [])) if r), None)


row = parent(tree, "panel")  # the chat and the panel side by side
if not row or not row.get("id"):
    stop("this layout has no row with an id that holds the panel")
gap = row.get("gap", 0)
between = gap + (row.get("divider") or {}).get("width", 0)  # what the mouse can take hold of
kids = node(tree, "panel-body")["children"]
if not node(tree, "atelier"):  # a stand-in: only the mod's name decides who gets the room
    os.makedirs(f"{HOME}/mods/atelier", exist_ok=True)
    if not os.path.exists(f"{HOME}/mods/atelier/main.js"):
        with open(f"{HOME}/mods/atelier/main.js", "w") as f:
            f.write('import { View, div } from "gpui-kit";\nexport default class A extends View { render() { return div().size_full().child("canvas"); } }\n')
        with open(f"{HOME}/mods/atelier/mod.json", "w") as f:
            f.write('{"place":"none"}')
    kids.append({"id": "atelier", "type": "block", "content": {"mod": "atelier"}})
for name, extra in (("size-a", {}), ("size-b", {"options": {"gaps": {"kind": "switch", "label": "Gaps", "default": True, "set": {"on": {row["id"]: {"gap": 40}}}}}}),
                    ("size-pin", {"options": {"pin": {"kind": "switch", "label": "Pin", "default": True, "set": {"on": {"panel": {"size": {"px": 333}}}}}}})):
    with open(f"{HOME}/layouts/{name}.json", "w") as f:
        json.dump({**tree, **extra}, f)

do("app.zoom_reset")
layout("size-a")
# What the chat and the panel share, measured without `size`: with Atelier shown the chat has the px and the panel the rest.
do("layout.select", stack="panel-body", child="atelier")
time.sleep(1.5)
do("layout.resize", id="main", px=400)
time.sleep(1.5)
room = 400 + width()
print("   the chat and the panel share", room, "px, with", between, "px between them")
do("layout.select", stack="panel-body", child="prs")
time.sleep(1.5)
find_edge()
do("layout.resize", id="panel", px=400)
time.sleep(1)
here = do("tab.new", name="mine")["terminal"]
time.sleep(1)
do("layout.show", id="panel")
time.sleep(1)
other = next(t["terminal"] for s in json.loads(sh("herdr-app", "ls").stdout)["spaces"] for tb in s["tabs"] for t in tb["terminals"] if t["terminal"] != here)
start = width()
check("the person's width at the start", start == 400, start)

r = size(t=here)
check("size prints the width", r.get("width") == 400 and r.get("saved") == 400)
check("nothing is written for that", file() is None or not file()["owed"])
r = size(520, t=here)
check("a number", r.get("width") == 520 and width() == 520, width())
check("the person's width is on disk", file()["owed"]["size-a"]["panel"]["own"] == 400)
check("phone", size("phone", t=here).get("width") == 390 and width() == 390)
r = size("half", t=here)
check("half of what they share", abs(r.get("width", 0) - room / 2) <= 0.5 and abs(width() - room / 2) <= 1, (r, room))
r = size(5000, t=here)
check("the chat keeps 360", r.get("width") == room - 360 and "note" in r and width() == room - 360, (r, room))
check("a chat that is not open is refused", "chat open" in size(520, t=other).get("no", "") and width() == room - 360)
check("no tab of its own is refused", "no tab" in size(520, t="t999").get("no", ""))
r = size("back", t=other)
check("back, from another chat", r.get("ok") and width() == 400, width())

size(520, t=here)
drag(-60)
w = width()
check("a real drag moves the edge", w is not None and abs(w - 580) <= 6, w)
r = size(500, t=here)
check("after a drag the agent is refused, and told to ask", "Ask the person" in r.get("no", "") and width() == w)
sh("/opt/box/app.sh", "restart")
time.sleep(3)
do("layout.show", id="panel")
time.sleep(1)
check("the width holds after a restart", width() == w, width())
check("so does the refusal", "Ask the person" in size(500, t=here).get("no", ""))
check("--asked", size(500, "--asked", t=here).get("width") == 500)
sh("/opt/box/app.sh", "restart")
time.sleep(3)
do("layout.show", id="panel")
check("back after a restart: the dragged width", size("back", t=here).get("ok") and width() == w, width())

result = {}
drag(80, middle=lambda: result.update(size(420, "--asked", t=here)))
w2 = width()
check("a request in the middle of a drag: the drag stays", "dragged" in result.get("no", "") and w2 is not None and abs(w2 - (w - 80)) <= 6, (w2, w - 80))

size(450, "--asked", t=here)
do("layout.select", stack="panel-body", child="atelier")
time.sleep(1.5)
r = size(560, "--asked", t=here)
check("with Atelier shown the panel gets what was asked", r.get("width") == 560 and width() == 560, width())
size("back", t=here)
do("layout.select", stack="panel-body", child="prs")
time.sleep(1.5)
check("back with Atelier shown, then another panel: the person's", width() == w2, width())

size(450, "--asked", t=here)
layout("size-b")
r = size("back", t=here)
print("   in b:", width(), json.dumps(r))
layout("size-a")
check("back in another layout, then home: the person's", width() == w2, width())
layout("size-b")
r = size("half", "--asked", t=here)
check("half counts the gap that a layout option sets", abs(r.get("width", 0) - (room - 40 + gap) / 2) <= 0.5, (r, room))
size("back", t=here)
layout("size-pin")
r = size(500, "--asked", t=here)
check("a width that a layout option sets is refused before Herdr shows an error", "option" in r.get("no", "") and not json.loads(sh("herdr-app", "status").stdout)["overlays"], r)
layout("size-a")
for _ in range(2):
    do("app.zoom_in")
time.sleep(1)
r = size(420, "--asked", t=here)
z = json.loads(sh("herdr-app", "status").stdout)["zoom"]
check("zoomed in: points, not pixels", r.get("width") == 420 and abs(width() - 420 * z) <= 2, (width(), z))
do("app.zoom_reset")
size("back", t=here)
time.sleep(5)
do("layout.hide", id="panel")
time.sleep(1)
r = size(t=here)
check("hidden: only the saved width", r.get("shown") is False and "width" not in r and r.get("saved") == w2, r)
check("hidden: refused", "hidden" in size(500, "--asked", t=here).get("no", ""))
before = os.stat(f"{HOME}/data/panel/width.json").st_mtime_ns
time.sleep(6)
check("at rest nothing is written", os.stat(f"{HOME}/data/panel/width.json").st_mtime_ns == before)
check("no errors in the app", not json.loads(sh("herdr-app", "status").stdout)["errors"])
print("FAILED" if bad else "all ok", bad or "")
sys.exit(1 if bad else 0)
