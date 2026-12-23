"""What the scenes in the test box share (box.sh): the command, the mouse, the layout."""
import json, os, subprocess, sys, time

if not os.path.exists("/.dockerenv"):
    sys.exit("this drags the mouse and restarts Herdr: it runs in the test box only (box.sh)")
os.environ["HC_TERMINAL_ID"] = ""  # each call below names its own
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


def status():
    return json.loads(sh("herdr-app", "status").stdout)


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


def check(what, ok, more=""):
    global bad
    bad += not ok
    print("ok  " if ok else "FAIL", what, more, flush=True)


def shot(name):
    os.makedirs("/tmp/size-shots", exist_ok=True)
    out = sh("herdr-app", "shot", f"/tmp/size-shots/{name}.png")
    print("   picture", name if out.returncode == 0 else f"{name} FAILED: {out.stderr.strip()[-200:]}", flush=True)


def finish():
    print("FAILED" if bad else "all ok", bad or "")
    sys.exit(1 if bad else 0)


def part(name):
    print(f"\n== {name}", flush=True)


def stop(why):
    print("STOPPED:", why, flush=True)
    sys.exit(1)


# ---- the mouse ----

def mouse(*steps):
    return subprocess.Popen(["python3", f"{SRC}/tests/e2e/x11input.py", "sequence", json.dumps(steps)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


grab = None  # where the mouse takes the edge, from the panel's left side: find_edge tries


def drag(by, middle=None, must=True):
    """Drags the panel's left edge by `by` px, about 5 seconds without a rest; `middle` runs once the width has begun to
    change. Stops the whole run when the edge did not follow the mouse: what comes after it would mean nothing."""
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
            stop("the drag was over before what had to happen in the middle of it: this shows nothing")
    if p.wait():
        stop("the mouse could not be moved")
    time.sleep(1.5)
    now = width()
    if must and (now is None or abs(was - by - now) > 6):
        stop(f"the edge did not follow the mouse: {was} px, moved {by}, and now {now}")
    return now != was


def find_edge(between):
    """between: the px between the chat and the panel."""
    global grab
    for grab in dict.fromkeys((-max(1, round(between / 2)), 0, -1, 1, -2, 2, -3, 3, -4)):
        if drag(-40, must=False):
            break
    else:
        stop("the mouse finds no edge to drag")
    drag(40)
    print("   the mouse has hold of the edge", grab, "px from the panel: it follows 40 px back", flush=True)


# ---- the layout ----

def file():
    try:
        with open(f"{HOME}/data/panel/width.json") as f:
            return json.load(f)
    except OSError:
        return None


def show_panel(child="prs"):
    do("layout.show", id="panel")
    time.sleep(1)
    do("layout.select", stack="panel-body", child=child)
    time.sleep(1.5)


def layout(name):
    do("layout.switch", name=name)
    time.sleep(1.2)
    do("layout.show", id="panel")
    time.sleep(1)


def restart():
    sh("/opt/box/app.sh", "restart")
    for _ in range(20):
        do("layout.show", id="panel")
        time.sleep(1)
        if width():
            return
    stop("Herdr did not come back after a restart")


def node(n, i):
    return n if n.get("id") == i else next((r for r in (node(c, i) for c in n.get("children", [])) if r), None)


def parent(n, i):
    return n if any(c.get("id") == i for c in n.get("children", [])) else next((r for r in (parent(c, i) for c in n.get("children", [])) if r), None)


def mod(name, code):
    os.makedirs(f"{HOME}/mods/{name}", exist_ok=True)
    with open(f"{HOME}/mods/{name}/main.js", "w") as f:
        f.write(code)
    with open(f"{HOME}/mods/{name}/mod.json", "w") as f:
        f.write('{"place":"none"}')
