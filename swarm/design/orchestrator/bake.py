"""Bakes the approved orchestrator's room and castles (boards OrchestratorRoom and SideQuests) the way
design/guild-house/bake.py bakes the house, and with its tiles: the room is one picture with its furniture, pillars and
shadows in the Keep's format (mod/assets/house/room-orchestrator.png), every art pixel 3 pixels wide. The furniture is
also written on its own (to stand in front of people), and one castle per state (mod/assets/hall/orchestrator/). The
pictures and scripts in room/, castles/ and keep/ are the board's own, unchanged. Positions: MAP_KEEP in mod/side-view.js.
Usage: python3 swarm/design/orchestrator/bake.py [out-dir, in place of mod/assets]"""
import json, os, re, sys
sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'hall-rooms'))
from pixlib import Canvas, load_png

MOD = os.path.join(HERE, '..', '..', 'mod')
ASSETS = sys.argv[1] if len(sys.argv) > 1 else os.path.join(MOD, 'assets')
OUT, HOUSE = os.path.join(ASSETS, 'hall', 'orchestrator'), os.path.join(ASSETS, 'house')
ROOM = json.loads(re.search(r'export const MAP_KEEP = (\{.*\});', open(os.path.join(MOD, 'side-view.js')).read()).group(1))
LEFT, RIGHT, K, FRONT_H = 12, 16, 3, 6   # as the house bakes the Keep

def art(name):
    return load_png(os.path.join(HERE, 'keep' if name.startswith('keep-') else 'room', name))
def tile(n): return load_png(os.path.join(HERE, '..', 'guild-house', 'tiles', n + '.png'))

def draw(c, src, x, y, k=1, w=None, h=None, sh=None):
    """src with its corner on (x, y), k canvas pixels per art pixel; w and h (art px) repeat or crop it; sh squeezes its height."""
    w, H = w or src.W, h or sh or src.H
    for j in range(round(H * k)):
        sy = int(j / k * (src.H / sh if sh else 1)) % src.H
        for i in range(round(w * k)):
            r, g, b, a = src.buf[sy][int(i / k) % src.W]
            if a: c.P(round(x * k) + i, round(y * k) + j, (r, g, b), a / 255)

def alone(src, name):
    c = Canvas(src.W * K, src.H * K)
    draw(c, src, 0, 0, K)
    c.save(os.path.join(OUT, name))

def room():
    w, door = ROOM['w'], ROOM['doorX']
    c = Canvas((LEFT + w + RIGHT) * K, 160 * K)
    at = lambda n, x, y, **o: draw(c, tile(n), LEFT + x, y, K, **o)
    pics = [('base.png', 0, 0, w, 160, -1)] + ROOM['furn']
    for f, x, y, _w, _h, _z in sorted(pics, key=lambda p: p[5]): draw(c, art(f), LEFT + x, y, K)
    at('shade-top', 0, 0, w=w); at('shade-left', 0, 0, h=160); at('shade-right', w - 3, 0, h=160)
    at('front', 0, 160 - FRONT_H, w=door - 16, sh=FRONT_H); at('front', door + 16, 160 - FRONT_H, w=w - door - 16, sh=FRONT_H)
    for x in (-8, w): at('post', x, 0, h=160)
    at('shade-left', w + 8, 0, h=160)
    for x in (-12, w - 4): at('bracket', x, 0)
    c.save(os.path.join(HOUSE, 'room-orchestrator.png'))

os.makedirs(OUT, exist_ok=True)
os.makedirs(HOUSE, exist_ok=True)
room()
for f in sorted({f[0] for f in ROOM['furn']}): alone(art(f), f)
for n in ('working-1', 'working-2', 'waiting', 'needs', 'done'): alone(load_png(os.path.join(HERE, 'castles', n + '.png')), n + '.png')
