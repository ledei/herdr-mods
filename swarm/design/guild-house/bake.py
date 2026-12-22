"""Bakes the approved guild house (Atelier board GuildHouse.dc.html) into the few pictures the Hall draws, in
swarm/mod/assets/house/. GPUI cannot repeat a tile and smooths small pictures when it enlarges them, so tiles become
long strips that the mod crops, a room becomes one picture with its furniture, pillars and shadows, and every art pixel
is written 2 or 3 pixels wide. tiles/ holds the board's own pictures, unchanged.
Usage: python3 swarm/design/guild-house/bake.py"""
import json, os, re, sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'hall-rooms'))
from pixlib import Canvas, load_png

MOD = os.path.join(HERE, '..', '..', 'mod')
ROOMS, OUT = os.path.join(HERE, '..', 'guild-hall-bento'), os.path.join(MOD, 'assets', 'house')
HALL = json.loads(re.search(r'export const HALL = (\{.*\});', open(os.path.join(MOD, 'hall-data.js')).read()).group(1))
_tiles = {}
def tile(n):
    if n not in _tiles: _tiles[n] = load_png(os.path.join(HERE, 'tiles', n + '.png'))
    return _tiles[n]

def draw(c, src, x, y, k=1, w=None, h=None, sh=None):
    """src with its corner on (x, y), k canvas pixels per art pixel; w and h (art px) repeat or crop it; sh squeezes its height."""
    w, H = w or src.W, h or sh or src.H
    for j in range(round(H * k)):
        sy = int(j / k * (src.H / sh if sh else 1)) % src.H
        for i in range(round(w * k)):
            r, g, b, a = src.buf[sy][int(i / k) % src.W]
            if a: c.P(round(x * k) + i, round(y * k) + j, (r, g, b), a / 255)

def save(c, name, k=1):
    big = c
    if k > 1:
        big = Canvas(c.W * k, c.H * k)
        big.buf = [row for r in c.buf for row in [[p for p in r for _ in range(k)]] * k]
    big.save(os.path.join(OUT, name + '.png'))
    print(name, big.W, 'x', big.H)

# A room and both its pillars, from 12 art px left of the room (pillar and bracket) to 16 right of it (pillar and its
# shadow on whatever comes next). The next room covers what sticks out, so neighbours share one pillar without a seam.
LEFT, RIGHT, K = 12, 16, 3
def room(kind, d):
    w, c = d['w'], Canvas((LEFT + d['w'] + RIGHT) * K, 160 * K)
    at = lambda n, x, y, **o: draw(c, tile(n), LEFT + x, y, K, **o)
    pics = [('base.png', 0, 0, w, 160, -1)] + d['furn']
    for f, x, y, _w, _h, _z in sorted(pics, key=lambda p: p[5]): draw(c, load_png(os.path.join(ROOMS, kind, f)), LEFT + x, y, K)
    at('shade-top', 0, 0, w=w); at('shade-left', 0, 0, h=160); at('shade-right', w - 3, 0, h=160)
    fh = 6 if kind in ('keep', 'hearth') else 9
    at('front', 0, 160 - fh, w=d['doorX'] - 16, sh=fh); at('front', d['doorX'] + 16, 160 - fh, w=w - d['doorX'] - 16, sh=fh)
    for x in (-8, w): at('post', x, 0, h=160)
    at('shade-left', w + 8, 0, h=160)
    for x in (-12, w - 4): at('bracket', x, 0)
    save(c, 'room-' + kind)

def strip(name, tiles, w, h, k=2):
    c = Canvas(w, h)
    for t, x, y, o in tiles: draw(c, tile(t), x, y, 1, **o)
    save(c, name, k)

os.makedirs(OUT, exist_ok=True)
for kind, d in HALL.items(): room(kind, d)
LONG = 2048
strip('roof', [('roof', 0, 0, dict(w=LONG)), ('shade-top', 0, 8, dict(w=LONG, h=5))], LONG, 13)
strip('base', [('stone', 0, 0, dict(w=LONG))], LONG, 6)
strip('wall', [('stone', 0, 0, dict(w=8, h=LONG))], 8, LONG)
strip('beam', [('beam', 0, 0, dict(w=LONG))], LONG, 16)
way = ('hallway', 0, 0, dict(w=LONG))
strip('way', [way], LONG, 24)
for name, corner in (('one', 'end-left'), ('top', 'meet-top'), ('mid', 'meet-mid'), ('end', 'meet-end')): strip('way-' + name, [way, (corner, 0, 0, {})], LONG, 24)
strip('way-right', [('end-right', 0, 0, {})], 16, 24, 3)
strip('passage', [('passage', 0, 0, dict(h=224))], 32, 224, 3)
# Unused space: 16 things 84 art px apart (window, crates, window, bench), a whole number of floor tiles wide.
def gallery(name, w, things):
    out = [('gallery', 0, 0, dict(w=w))]
    for n in range(things):
        x = 44 + 84 * n
        if n % 2 == 0: out += [('window', x - 14, 9, {}), ('daylight', x - 14, 66, {})]
        else: out += [('lamp-light', x - 36, -4, {}), ('sconce', x - 5, 26, {}), ('crates', x - 17, 72, {}) if n % 4 == 1 else ('bench', x - 22, 78, {})]
    strip(name, out + [('front', 0, 151, dict(w=w)), ('shade-top', 0, 0, dict(w=w))], w, 160)
gallery('gallery', 1344, 16)
gallery('gallery-plain', 320, 0)
for n in ('door-light', 'talk', 'drink-beer', 'drink-cider', 'drink-tea'): strip(n, [(n, 0, 0, {})], tile(n).W, tile(n).H, 3)
# The mark on a stopped screen: a question for the team, or a cross when the agent itself has stopped.
for name, col, rows in (('stuck', '#f2dc7d', '01110 10001 00001 00110 00100 00000 00100'), ('crashed', '#ff7d72', '10001 11011 01110 00100 01110 11011 10001')):
    c = Canvas(5, 7)
    for y, r in enumerate(rows.split()):
        for x, v in enumerate(r):
            if v == '1': c.P(x, y, col)
    save(c, 'mark-' + name, 12)
