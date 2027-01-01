"""Runs in the test box (box.sh <item> <pictures> <commit>): the panel of <commit> is in use, with a chat, a quest and a width
that was dragged by hand, and then this checkout is installed over it with install.sh, without restarting Herdr."""
import json, os, subprocess, threading, time
from drive import *

OLD, NEW = os.path.expanduser("~/size-old"), os.path.expanduser("~/size-repo")


def install(repo):
    for m in ("prs", "panel"):
        r = subprocess.run(["./install.sh", m, "--home", HOME], cwd=repo, capture_output=True, text=True, env={**os.environ, "HERDR_SKIP_SKILLS": "1"})
        if r.returncode:
            stop(f"install.sh {m} failed: {(r.stdout + r.stderr)[-600:]}")


def new_cli(*a, t):
    """This checkout's herdr-panel against the running Herdr, also before it is installed. {said, ok, took (s), at}"""
    at = time.time()
    r = sh("node", f"{NEW}/panel/bin/herdr-panel.mjs", *map(str, a), "--home", HOME, env={"HC_TERMINAL_ID": t})
    return {"ok": r.returncode == 0, "said": (r.stdout if r.returncode == 0 else r.stderr).strip(), "took": round(time.time() - at, 1), "at": at}


def cli(*a, t):
    r = sh(f"{HOME}/bin/herdr-panel", *map(str, a), env={"HC_TERMINAL_ID": t})
    print("  ", *a, f"({t})", (r.stdout if r.returncode == 0 else r.stderr).strip().replace("\n", " ")[:300], flush=True)
    return r.returncode == 0, r.stdout or r.stderr


def asks():
    return [n for n in os.listdir(f"{HOME}/data/panel/ask") if not n.startswith(".")]


def quest(when):
    """The quest from before: take, size and release by its agent."""
    ok, _ = cli("take", "prs", "--why", "to look at it", t=here)
    time.sleep(1.5)
    listed = cli("list", t=here)[1]
    check(f"{when}: take is recorded", ok and "dev" in listed and '"prs"' in listed)
    r = size(520, t=here)
    check(f"{when}: size, by an agent in the quest", r.get("width") == 520 and width() == 520, r)
    r = size("back", t=here)
    check(f"{when}: back gives the dragged width", r.get("ok") and width() == dragged, (r, width()))
    ok, _ = cli("release", "prs", t=here)
    time.sleep(1.5)
    check(f"{when}: release", ok and not status()["errors"], status()["errors"])


print(sh("herdr-app", "--version").stdout.strip())
part("Before: the old panel in use")
mod("atelier", 'import { View, div } from "gpui-kit";\nexport default class A extends View { render() { return div().size_full().child("canvas"); } }\n')
install(OLD)
if os.path.exists(f"{HOME}/mods/panel-header/width.js"):
    stop("the panel in the box is not the old one")
layout("herdr-mods-main")


def terminals():
    return [t["terminal"] for s in json.loads(sh("herdr-app", "ls").stdout)["spaces"] for tb in s["tabs"] for t in tb["terminals"]]


were = terminals()
sh("/opt/box/app.sh", "chat", "tools", "chat")
time.sleep(4)
here = next((t for t in terminals() if t not in were), None)
print("   open:", f"a real chat, {here}" if here else "NOT a chat (it would not start): a plain terminal")
here = here or do("tab.new", name="mine")["terminal"]
do("pane.focus", terminal=here)
time.sleep(1)
show_panel()
do("layout.resize", id="panel", px=460)
time.sleep(1.5)
find_edge(1)
show_panel("atelier")
drag(-50)
beside_atelier = width()
show_panel()
drag(-37)
dragged = width()
os.makedirs(f"{HOME}/data/herdr-swarm/old-quest", exist_ok=True)
with open(f"{HOME}/data/herdr-swarm/old-quest/members.json", "w") as f:
    json.dump({"coordinator": {"name": "coordinator", "terminal": "t998"}, "members": {"dev": {"name": "dev", "role": "worker", "provider": "claude", "terminal": here}}}, f)
ok, _ = cli("take", "prs", "--why", "from before", t=here)
time.sleep(1.5)
check("the old take is recorded", ok and "dev" in cli("list", t=here)[1])
print("   dragged by hand:", dragged, "and with Atelier shown:", beside_atelier)
shot("u1-old-panel")

part("The new command meets the old panel")
for a in ((), (520,), ("back",)):
    r = new_cli("size", *a, t=here)
    print("   size", *a, "->", r["said"], f"{r['took']} s")
    check("it says no in words, within 8 s, and leaves nothing", not r["ok"] and "Herdr did not answer" in r["said"] and r["took"] < 8 and not [n for n in asks() if n[:14] >= f"{int(r['at'] * 1000):014d}"])
check("the width did not move", width() == dragged, width())

part("The new panel is installed while the old one is open")
answers, going = [], True


def ask_on():
    while going:
        answers.append(new_cli("size", t=here))
        time.sleep(0.3)


askers = [threading.Thread(target=ask_on) for _ in range(3)]
for a in askers:
    a.start()
begin = time.time()
install(NEW)
done = time.time()
errors = status()["errors"]
shot("u2-right-after")
time.sleep(12)
going = False
for a in askers:
    a.join()
good = sorted(a["at"] + a["took"] for a in answers if a["ok"])
print(f"   install.sh took {done - begin:.1f} s; the first answer of the new code came {good[0] - done:+.1f} s from its end" if good else "   the new code never answered")
print("   every answer:", sorted({a["said"][:160] for a in answers}))
print("   app errors right after:", errors, "| later:", status()["errors"])
check("the open panel has the new code without a restart", bool(good) and good[0] - done < 10)
check("no error stays", not status()["errors"])
check("the dragged width is the same", width() == dragged, (width(), dragged))
do("layout.select", stack="panel-body", child="atelier")
time.sleep(1.5)
check("the open panel works: Atelier has the width it had", width() == beside_atelier, (width(), beside_atelier))
show_panel()
check("and the other panel too", width() == dragged, (width(), dragged))
check("the old take is still listed", "dev" in json.loads(cli("list", t=here)[1])["inUse"][0]["agent"])
shot("u3-new-panel")
cli("release", "prs", t=here)
time.sleep(1.5)
quest("after the install")

part("Installed once more while an agent sets the width")
sets, going = [], True


def set_on():
    while going:
        sets.append(new_cli("size", 520 if len(sets) % 2 else 470, t=here))


setter = threading.Thread(target=set_on)
setter.start()
time.sleep(1)
install(NEW)
time.sleep(4)
going = False
setter.join()
print("   ", [f"{s['took']} s: {s['said'][:90]}" for s in sets])
check("each request is answered, or says within 22 s that it is not known", all(s["took"] < 22 and (s["ok"] or "reloaded while" in s["said"] or "try once more" in s["said"]) for s in sets))
r = size(480, t=here)
check("the next one works", r.get("width") == 480 and width() == 480, r)
r = size("back", t=here)
time.sleep(1)
check("back still gives the dragged width", r.get("ok") and width() == dragged, (r, width(), dragged))

part("After a restart")
time.sleep(5)
restart()
show_panel()
check("the dragged width is the same", width() == dragged, (width(), dragged))
do("pane.focus", terminal=here)
time.sleep(1)
quest("after a restart")
shot("u4-after-a-restart")
finish()
