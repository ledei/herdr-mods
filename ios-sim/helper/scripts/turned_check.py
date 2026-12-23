"""One set of numbers on a turned device: a coloured corner of a test page lies at the same points in the screenshot and in
describe, a tap there reaches it, and the panel's helper that attaches to a turned device knows it. About half a minute.
Usage: python3 -I turned_check.py <herdr-sim> <udid> [evidence dir]
Turns the device (your own scratch simulator, booted) and puts it back upright. Prints PASS/FAIL lines; exit status = failures."""
import http.server, json, os, socket, struct, subprocess, sys, tempfile, threading, time

binary, udid = sys.argv[1:3]
out = sys.argv[3] if len(sys.argv) > 3 else tempfile.mkdtemp()
os.makedirs(out, exist_ok=True)
fails, taps, loads = 0, [], []
PAGE = b"""<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><style>body{margin:0;background:#fff}
button{position:fixed;left:0;top:0;width:150px;height:100px;border:0;border-radius:0;background:#f0f;-webkit-tap-highlight-color:transparent}</style>
<button aria-label=Corner onclick="fetch('/tap',{cache:'no-store'})"></button>"""


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        (taps if self.path == "/tap" else loads).append(self.path)
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *a):
        pass


def check(name, ok, detail=""):
    global fails
    print(("PASS " if ok else "FAIL ") + name + (f"  {detail}" if detail else ""), flush=True)
    fails += 0 if ok else 1


def sim(cmd, *a):
    return subprocess.run([binary, cmd, "--device", udid, *a], capture_output=True, text=True).stdout


def until(pred, timeout):
    end = time.time() + timeout
    while not pred() and time.time() < end:
        time.sleep(0.05)
    return pred()


def corner(png):
    """Where the picture has the page's magenta, in its own pixels: [left, top, width, height], and its size."""
    subprocess.run(["sips", "-s", "format", "bmp", png, "--out", png + ".bmp"], capture_output=True)
    with open(png + ".bmp", "rb") as f:
        b = f.read()
    os.remove(png + ".bmp")
    start, (w, h), n = struct.unpack_from("<I", b, 10)[0], struct.unpack_from("<ii", b, 18), struct.unpack_from("<H", b, 28)[0] // 8
    row, xs, ys = (w * n + 3) // 4 * 4, [], []
    for y in range(0, abs(h)):
        o = start + (y if h < 0 else h - 1 - y) * row
        hit = [x for x in range(0, w, 3) if b[o + x * n] > 200 and b[o + x * n + 1] < 90 and b[o + x * n + 2] > 200]
        if len(hit) > 20:  # not a stray pixel
            xs += [hit[0], hit[-1] + 3]
            ys.append(y)
    return [min(xs), min(ys), max(xs) - min(xs), max(ys) + 1 - min(ys)] if ys else None, (w, abs(h))


def frame():
    """The page's corner as describe gives it, in points."""
    try:
        todo = json.loads(sim("describe", "--point", "100", "150"))["elements"]
    except (ValueError, KeyError):
        return None
    while todo:
        e = todo.pop()
        if e.get("label") == "Corner":
            return [e["frame"][k] for k in ("x", "y", "width", "height")]
        todo += e.get("children") or []


def attached():
    """The rotation a new overlay helper gives for the device as it is now."""
    port = os.path.join(tempfile.mkdtemp(), "port")
    p = subprocess.Popen([binary, "overlay", "--herdr-pid", str(os.getpid()), "--port-file", port], stderr=subprocess.DEVNULL)
    try:
        until(lambda: os.path.exists(port), 5)
        with open(port) as f:
            at, token = f.read().split()
        with socket.create_connection(("127.0.0.1", int(at)), timeout=15) as s:
            for m in ({"op": "hello", "token": token}, {"op": "attach", "udid": udid}):
                s.sendall((json.dumps(m) + "\n").encode())
            for line in s.makefile():
                e = json.loads(line)
                if e["ev"] in ("rotation", "error"):
                    return e.get("value") or e
    finally:
        p.terminate()
        p.wait()


time.sleep(1.5)
sim("rotate", "portrait")  # a run that was cut off may have left it turned
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
threading.Thread(target=srv.serve_forever, daemon=True).start()
for _ in range(4):  # a simulator that just booted may not open it the first time
    try:
        subprocess.run(["xcrun", "simctl", "openurl", udid, f"http://127.0.0.1:{srv.server_address[1]}/"], capture_output=True, timeout=20)
    except subprocess.TimeoutExpired:
        continue
    if until(lambda: loads, 5):
        break
if not until(frame, 5):  # on a new simulator Safari's first-start tip lies over the page: a tap closes it
    sim("tap", "10", "69")
    until(frame, 5)
time.sleep(1)

try:
    for way in ("portrait", "landscapeRight", "landscapeLeft", "portraitUpsideDown"):  # an iPhone's Safari ignores the last
        told = sim("rotate", way)
        time.sleep(1.5)
        f, png = frame(), os.path.join(out, way + ".png")
        said = json.loads(sim("screenshot", "--json", png) or "{}")
        got, size = corner(png)
        at = got and [round(v / said["scale"], 1) for v in got]
        check(f"{way}-screenshot-is-describe", f and at and all(abs(a - b) <= 1.5 for a, b in zip(at, f)), f"{at} describe {f}")
        check(f"{way}-size", [said.get("pointWidth"), said.get("pointHeight")] == [v / said["scale"] for v in size], f"{said} {size}")
        taps.clear()
        if at:
            sim("tap", str(at[0] + 10), str(at[1] + 10))
        check(f"{way}-tap-lands", at and until(lambda: taps, 3))
        if way.startswith("landscape"):
            check(f"{way}-the-panel-knows", (r := attached()) in ("clockwise", "counterclockwise"), f"{r}; rotate said: {told.strip()[:300]}")
finally:
    time.sleep(1.5)  # a turn that comes during the last one is ignored
    sim("rotate", "portrait")
print("evidence in", out)
sys.exit(fails)
