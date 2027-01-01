"""Runs in the test box (box.sh): the real herdr-panel, panel-header and Herdr, with real mouse drags.
First that the mouse has hold of the edge (or it stops), then what Herdr itself does, the three cases, and the edges."""
import json, os, re, subprocess, sys, time
import drive
from drive import *


def person(px):
    """The person has the panel at `px`, and nothing of an agent's is left."""
    size("back", t=here)
    time.sleep(5)
    do("layout.resize", id="panel", px=px)
    time.sleep(1.5)
    if width() != px or (file() or {"owed": {}})["owed"].get("size-a"):
        stop(f"could not start from the person's own {px} px: {width()} {file()}")


# Notes each change of layout() with the time, and runs a command from a file, so that the time until it shows can be told.
PROBE = r"""import { View, div } from "gpui-kit";
import { layout, run, checking, writeTextFile, readTextFile, appHome } from "herdr";
const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean));
export default class Probe extends View {
  init(_p, cx) {
    if (checking()) return;
    this.lines = [];
    cx.timer.every(10, () => {
      const l = layout(), s = JSON.stringify({ main: find(l, "main")?.size, panel: find(l, "panel")?.size });
      if (s !== this.last) { this.last = s; this.lines.push(JSON.stringify({ t: Date.now(), ...JSON.parse(s) })); }
    });
    cx.timer.every(100, async () => {
      if (this.busy) return;
      this.busy = true;
      try {
        const t = await readTextFile(`${appHome()}/data/probe-in.json`).catch(() => null), f = `${appHome()}/data/probe-out.jsonl`;
        if (t && this.did !== undefined && t !== this.did) { this.lines.push(JSON.stringify({ t: Date.now(), ran: true })); run(...JSON.parse(t).run); }
        this.did = t;
        if (this.lines.length) {
          const more = this.lines.splice(0).join("\n") + "\n", was = await readTextFile(f).catch(() => null);
          await writeTextFile(f, (was ?? "") + more, was);
        }
      } catch {}
      this.busy = false;
    });
  }
  render() { return div().id("probe").size_full(); }
}
"""


def seen():
    time.sleep(0.5)
    try:
        with open(f"{HOME}/data/probe-out.jsonl") as f:
            return [json.loads(line) for line in f]
    except OSError:
        return []


def px(v):
    return (v or {}).get("px")


print(sh("herdr-app", "--version").stdout.strip())
with open(f"{HOME}/mods/panel-header/width.js") as f:
    DRAG_MS = int(re.search(r"^export const DRAG_MS = (\d+);", f.read(), re.M)[1])  # the limit is the code's own
with open(f"{HOME}/layouts/herdr-mods-main.json") as f:
    tree = json.load(f)
row, side = parent(tree, "panel"), next((c for c in tree["children"] if c.get("type") == "column"), None)
if not row or not row.get("id") or not side:
    stop("this layout has no row with an id that holds the panel, or no column beside it")
gap = row.get("gap", 0)
between = gap + (row.get("divider") or {}).get("width", 0)  # what the mouse can take hold of
mod("size-probe", PROBE)
side["children"].append({"id": "size-probe", "type": "block", "size": {"px": 1}, "content": {"mod": "size-probe"}})  # below the lists: no width changes
if not node(tree, "atelier"):  # a stand-in: only the mod's name decides who gets the room
    mod("atelier", 'import { View, div } from "gpui-kit";\nexport default class A extends View { render() { return div().size_full().child("canvas"); } }\n')
    node(tree, "panel-body")["children"].append({"id": "atelier", "type": "block", "content": {"mod": "atelier"}})
# Three layouts: as installed, one with a gap that an option sets, one where an option sets the panel's width.
for name, extra in (("size-a", {}), ("size-b", {"options": {"gaps": {"kind": "switch", "label": "Gaps", "default": True, "set": {"on": {row["id"]: {"gap": 40}}}}}}),
                    ("size-pin", {"options": {"pin": {"kind": "switch", "label": "Pin", "default": True, "set": {"on": {"panel": {"size": {"px": 333}}}}}}})):
    with open(f"{HOME}/layouts/{name}.json", "w") as f:
        json.dump({**tree, **extra}, f)

part("The mouse has hold of the edge")
do("app.zoom_reset")
layout("size-a")
here = do("tab.new", name="mine")["terminal"]
time.sleep(1)
show_panel()
do("layout.resize", id="panel", px=460)
time.sleep(1.5)
find_edge(between)
other = next(t["terminal"] for s in json.loads(sh("herdr-app", "ls").stdout)["spaces"] for tb in s["tabs"] for t in tb["terminals"] if t["terminal"] != here)
if not seen():
    stop("the probe says nothing")

part("What Herdr does (the open questions in the map)")


def watch_drag(what, wrote, rest, by):
    n = len(seen())
    drag(by)
    new = [x for x in seen()[n:] if "ran" not in x]
    if not new:
        stop("the drag did not show in layout()")
    values, gaps = [px(x.get(wrote)) for x in new], [b["t"] - a["t"] for a, b in zip(new, new[1:])]
    print(f"   {what}: the drag writes px on '{wrote}'; '{rest}' has {json.dumps(new[-1].get(rest))}")
    print("   while the mouse moves (ms after the first: px):", ", ".join(f"{x['t'] - new[0]['t']}: {v}" for x, v in zip(new, values)))
    print("   between two values:", f"{min(gaps)} to {max(gaps)} ms" if gaps else "only one value")
    check(f"{what}: only '{wrote}' gets px", None not in values and all(px(x.get(rest)) is None for x in new))
    check(f"{what}: the values go one way", None not in values and values == sorted(values, reverse=values[0] > values[-1]))
    check(f"{what}: never {DRAG_MS} ms between two values, or the drag looks finished", not gaps or max(gaps) < DRAG_MS)


watch_drag("another panel shown", "panel", "main", -60)
show_panel("atelier")
watch_drag("Atelier shown", "main", "panel", -60)
do("layout.resize", id="main", px=400)
time.sleep(1.5)
room = 400 + width()  # measured without `size`: the chat has the px and the panel the rest
print("   the chat and the panel share", room, "px, with", between, "px between them")
show_panel()
late = []
for i, to in enumerate((500, 440, 520, 430, 400)):
    n = len(seen())
    with open(f"{HOME}/data/.probe-in", "w") as f:
        f.write(json.dumps({"n": f"{time.time()}-{i}", "run": ["layout.resize", {"id": "panel", "px": to}]}))
    os.rename(f"{HOME}/data/.probe-in", f"{HOME}/data/probe-in.json")
    time.sleep(1.5)
    new = seen()[n:]
    ran, shown = next((x["t"] for x in new if "ran" in x), None), next((x["t"] for x in new if px(x.get("panel")) == to), None)
    late.append(shown - ran if ran and shown else None)
print("   run() shows in layout() after (ms):", late)
check("run() shows within the 4 s that panel-header waits", None not in late and 0 <= min(late) and max(late) < 4000)


def window_width(to=None):
    code = """import sys
from Xlib import display
d = display.Display()
def find(w):
    try:
        if "Herdr" in str(w.get_wm_name() or ""): return w
    except Exception: return None
    return next((r for r in map(find, w.query_tree().children) if r), None)
w = find(d.screen().root)
print(w.get_geometry().width)
if len(sys.argv) > 1: w.configure(width=int(sys.argv[1])); d.sync()
"""
    r = sh("python3", "-c", code, *([str(to)] if to else []))
    if r.returncode:
        stop(f"the window's width cannot be read or set: {r.stderr[-200:]}")
    time.sleep(2)
    return int(r.stdout)


wide, was, n = window_width(), width(), len(seen())
window_width(wide - 300)
print(f"   the window {wide} -> {window_width()} px wide: the panel is drawn {was} -> {width()}, and layout() says", seen()[n:] or "nothing new")
check("a narrower window changes nothing in layout()", len(seen()) == n)
window_width(wide)
check("and wide again the panel is as it was", width() == was, width())

part("s1.11 An agent sets a width, and back restores the person's, also after a restart")
person(400)
r = size(520, t=here)
check("the agent's width is drawn", r.get("width") == 520 and width() == 520, width())
shot("1-agent-520")
check("the person's is on disk", file()["owed"]["size-a"]["panel"]["own"] == 400)
r = size("back", t=here)
check("back: the person's width", r.get("ok") and width() == 400, width())
shot("2-back-400")
person(400)
size(520, t=here)
restart()
check("after a restart the agent's width is still there", width() == 520, width())
check("back after a restart: the person's width", size("back", t=here).get("ok") and width() == 400, width())
time.sleep(5)
restart()
check("and it stays, also after one more", width() == 400, width())

part("s1.12 An agent whose chat is not open is refused")
r = size(520, t=other)
check("refused, with the reason, and nothing moves", "chat open" in r.get("no", "") and width() == 400, (r, width()))
shot("3-refused-still-400")

part("s1.13 A width the person dragged stays when an agent runs an old back")
person(400)
size(520, t=here)
shot("4-before-the-drag-520")
drag(-60, middle=lambda: shot("5-in-the-middle-of-the-drag"))
w = width()
check("the drag is the person's", abs(w - 580) <= 6, w)
shot("6-after-the-drag")
r = size("back", t=here)
check("back leaves it", r.get("ok") and width() == w, (r, width()))
shot("7-old-back-leaves-the-drag")
r = size("back", t=other)
time.sleep(5)
check("also from another chat, and later", width() == w, (r, width()))
restart()
size("back", t=here)
check("also after a restart", width() == w, width())

part("The edges")
check("--asked, because of that drag", size(500, "--asked", t=here).get("width") == 500)
person(400)
r = size(t=here)
check("size prints the width", r.get("width") == 400 and r.get("saved") == 400, r)
r = size("phone", t=here)
check("a drag stops the agent, also with a back in between", "dragged" in r.get("no", "") and width() == 400, (r, width()))
check("phone", size("phone", "--asked", t=here).get("width") == 390 and width() == 390)
r = size("half", "--asked", t=here)
check("half of what they share", abs(r.get("width", 0) - room / 2) <= 0.5 and abs(width() - room / 2) <= 1, (r, room))
r = size(5000, "--asked", t=here)
check("the chat keeps 360", r.get("width") == room - 360 and "note" in r and width() == room - 360, (r, room))
check("no tab of its own is refused", "no tab" in size(520, t="t999").get("no", ""))
r = size("back", t=other)
check("back, from another chat", r.get("ok") and width() == 400, width())

size(520, t=here)
drag(-60)
w = width()
r = size(500, t=here)
check("after a drag the agent is refused, and told to ask", "Ask the person" in r.get("no", "") and width() == w, r)
restart()
check("the width holds after a restart", width() == w, width())
check("so does the refusal", "Ask the person" in size(500, t=here).get("no", ""))
check("--asked", size(500, "--asked", t=here).get("width") == 500)
restart()
check("back after a restart: the dragged width", size("back", t=here).get("ok") and width() == w, width())

result = {}
drag(80, middle=lambda: result.update(size(420, "--asked", t=here)))
w2 = width()
check("a request in the middle of a drag: the drag stays", "dragged" in result.get("no", ""), result)



def at_the_start(what, by):
    """An agent asks as soon as the drawn edge moves; from then on every drawn width is looked at."""
    n, got = len(seen()), {}

    def ask():
        got["at"] = int(time.time() * 1000)
        got["agent"] = subprocess.Popen([f"{HOME}/bin/herdr-panel", "size", *what], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env={**os.environ, "HC_TERMINAL_ID": here})
        got["drawn"] = []
        while time.time() * 1000 - got["at"] < 2500:
            got["drawn"].append(width())
    was = width()
    drag(by, middle=ask)
    out, err = got["agent"].communicate()
    first, drawn = next((x["t"] - got["at"] for x in seen()[n:] if "ran" not in x), None), got["drawn"]
    print("   asked", *what, "at the start: layout()'s first value came", first, "ms after that; drawn:", list(dict.fromkeys(drawn)), "the agent got:", (err or out).strip())
    if first is None or first <= 0:
        print("   layout() was first this time, so this does not show the moment before it")
    check(f"{what[0]} at the start of a drag: the edge only goes where the hand goes", None not in drawn and drawn == sorted(drawn, reverse=by > 0), drawn[:5])
    check("and the width they let go at stays", abs(width() - (was - by)) <= 6, width())
    time.sleep(DRAG_MS / 1000)


at_the_start(["420", "--asked"], 60)
size(560, "--asked", t=here)
at_the_start(["back"], -60)

# The person holds the edge still for 2 seconds, an agent asks, and they drag on.
person(400)
n, x = len(seen()), round(place()["rect"]["x"]) + drive.grab
p = mouse(["move", x - 30, 400, x, 400, 6], ["sleep", 0.2], ["press"], ["move", x, 400, x - 40, 400, 20], ["sleep", 2.3], ["move", x - 40, 400, x - 80, 400, 40], ["sleep", 0.3], ["lift"])
while width() < 436:
    if p.poll() is not None:
        stop("the drag missed the edge")
time.sleep(1.5)
asked = int(time.time() * 1000)
agent = subprocess.Popen([f"{HOME}/bin/herdr-panel", "size", "360", "--asked"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env={**os.environ, "HC_TERMINAL_ID": here})
drawn = []
while p.poll() is None or agent.poll() is None:
    drawn.append(width())
said = agent.stderr.read().strip() or agent.stdout.read().strip()
time.sleep(1.5)
new = [(line["t"] - asked, px(line.get("panel"))) for line in seen()[n:]]
print("   layout() (ms from the request: px):", new, "drawn from then on:", list(dict.fromkeys(drawn)), "the agent got:", said)
quiet, after = [-t for t, _ in new if t < 0], [t for t, _ in new if t >= 0]
if not quiet or min(quiet) < 1100 or not after:
    stop("the request did not come while the edge was held still: this shows nothing")
check("held still for 2 s: the edge does not move under the hand", drawn == sorted(drawn) and min(drawn) >= 436, drawn[:3])
w2 = width()
check("the agent is refused, and the width they let go at is theirs", "dragged" in said and abs(w2 - 480) <= 6, (w2, said))
time.sleep(DRAG_MS / 1000)

size(450, "--asked", t=here)
show_panel("atelier")
r = size(560, "--asked", t=here)
check("with Atelier shown the panel gets what was asked", r.get("width") == 560 and width() == 560, width())
size("back", t=here)
show_panel()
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
check("a width that a layout option sets is refused before Herdr shows an error", "option" in r.get("no", "") and not status()["overlays"], r)
layout("size-a")
for _ in range(2):
    do("app.zoom_in")
time.sleep(1)
r = size(420, "--asked", t=here)
z = status()["zoom"]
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
check("no errors in the app", not status()["errors"])
finish()
